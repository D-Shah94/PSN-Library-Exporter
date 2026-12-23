/**
 * PSNLX Read-Only IGDB Metadata Edge Proxy (Cloudflare Worker)
 *
 * Privacy guarantee:
 * - Stateless & read-only: only accepts public game titles (/search?q=...) or numeric IDs (/game/:id).
 * - Never receives or logs PSN online IDs, purchase history, emails, or cookies.
 * - Keeps Twitch developer credentials strictly server-side so end users need zero setup.
 * - Uses Cloudflare Edge Cache (30-day TTL) so popular PlayStation titles resolve in <20ms.
 */

export interface Env {
  TWITCH_CLIENT_ID: string;
  TWITCH_CLIENT_SECRET: string;
  ALLOWED_ORIGIN?: string;
}

const KEEP_TYPES = '0,4,8,9,10,11'; // Main Game, Standalone Expansion, Remake, Remaster, Expanded Game, Port
const FIELDS =
  'name,slug,game_type,version_parent,aggregated_rating,aggregated_rating_count,rating,rating_count,total_rating,total_rating_count,first_release_date,platforms';
const CACHE_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
const UPSTREAM_TIMEOUT_MS = 10_000;

let cachedToken: { token: string; expiresAt: number } | null = null;

function upstreamSignal(): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
    : undefined;
}

function isOriginAllowed(origin: string, allowedList: string[]): boolean {
  for (const raw of allowedList) {
    const entry = raw.trim().replace(/\/+$/, '');
    if (!entry) continue;
    if (entry === '*' || entry === origin) return true;
    if (entry.endsWith('*') && origin.startsWith(entry.slice(0, -1))) return true;
  }
  return false;
}

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const base: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Expose-Headers': 'X-Cache',
    'X-Content-Type-Options': 'nosniff',
  };
  const configured = (env.ALLOWED_ORIGIN ?? '').trim();
  if (!configured || configured === '*') {
    return { 'Access-Control-Allow-Origin': '*', ...base };
  }
  const reqOrigin = (request.headers.get('Origin') ?? '').trim().replace(/\/+$/, '');
  const allowedList = configured.split(',');
  if (reqOrigin && isOriginAllowed(reqOrigin, allowedList)) {
    return { 'Access-Control-Allow-Origin': reqOrigin, Vary: 'Origin', ...base };
  }
  return { Vary: 'Origin', ...base };
}

function jsonResponse(
  body: unknown,
  status: number,
  request: Request,
  env: Env,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(request, env),
      ...extraHeaders,
    },
  });
}

async function getTwitchToken(env: Env, fetchFn: typeof fetch): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt - 60_000) {
    return cachedToken.token;
  }
  const params = new URLSearchParams({
    client_id: env.TWITCH_CLIENT_ID,
    client_secret: env.TWITCH_CLIENT_SECRET,
    grant_type: 'client_credentials',
  });
  const res = await fetchFn('https://id.twitch.tv/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
    signal: upstreamSignal(),
  });
  if (!res.ok) {
    throw new Error(`Twitch OAuth failed (HTTP ${res.status})`);
  }
  const data = (await res.json()) as { access_token: string; expires_in?: number };
  cachedToken = {
    token: data.access_token,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
  };
  return cachedToken.token;
}

function retryDelayMs(res: Response, attempt: number): number {
  const retryAfter = res.headers.get('Retry-After');
  if (retryAfter) {
    const secs = Number(retryAfter);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.min(5000, Math.round(secs * 1000));
    }
  }
  const base = 300 * 2 ** attempt;
  return Math.min(4000, base + Math.round(Math.random() * 150));
}

async function queryIgdb(
  env: Env,
  apicalypseBody: string,
  fetchFn: typeof fetch,
): Promise<unknown[]> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const token = await getTwitchToken(env, fetchFn);
    const res = await fetchFn('https://api.igdb.com/v4/games', {
      method: 'POST',
      headers: {
        'Client-ID': env.TWITCH_CLIENT_ID,
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'text/plain',
      },
      body: apicalypseBody,
      signal: upstreamSignal(),
    });
    if (res.status === 401 || res.status === 403) {
      cachedToken = null;
      continue;
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      await new Promise((r) => setTimeout(r, retryDelayMs(res, attempt)));
      continue;
    }
    if (!res.ok) {
      throw new Error(`IGDB upstream HTTP ${res.status}`);
    }
    return (await res.json()) as unknown[];
  }
  throw new Error('IGDB authentication or rate-limit failure');
}

export async function handleRequest(
  request: Request,
  env: Env,
  ctx?: ExecutionContext,
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request, env) });
  }
  if (request.method !== 'GET') {
    return jsonResponse({ error: 'Method not allowed' }, 405, request, env);
  }

  const url = new URL(request.url);
  if (url.pathname === '/' || url.pathname === '/health') {
    return jsonResponse(
      {
        ok: true,
        service: 'psnlx-igdb-proxy',
        configured: Boolean(env.TWITCH_CLIENT_ID && env.TWITCH_CLIENT_SECRET),
        attribution: 'Game ratings and metadata provided by IGDB.com',
      },
      200,
      request,
      env,
    );
  }

  if (!env.TWITCH_CLIENT_ID || !env.TWITCH_CLIENT_SECRET) {
    return jsonResponse({ error: 'Proxy credentials not configured' }, 503, request, env);
  }

  const edgeCache = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
  const cacheKey = new Request(url.toString(), { method: 'GET' });
  if (edgeCache) {
    const cached = await edgeCache.match(cacheKey);
    if (cached) {
      const headers = new Headers(cached.headers);
      headers.delete('Access-Control-Allow-Origin');
      headers.delete('Vary');
      for (const [k, v] of Object.entries(corsHeaders(request, env))) {
        headers.set(k, v);
      }
      headers.set('X-Cache', 'HIT');
      return new Response(cached.body, {
        status: cached.status,
        statusText: cached.statusText,
        headers,
      });
    }
  }

  try {
    let response: Response;

    if (url.pathname === '/search') {
      const rawQ = (url.searchParams.get('q') ?? '').trim();
      if (!rawQ || rawQ.length > 120) {
        return jsonResponse({ error: 'Query parameter "q" must be 1–120 characters' }, 400, request, env);
      }
      const safe = rawQ.replace(/[\\";]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!safe) {
        return jsonResponse({ error: 'Query parameter "q" must contain searchable text' }, 400, request, env);
      }
      const body = `search "${safe}"; fields ${FIELDS}; where game_type = (${KEEP_TYPES}); limit 15;`;
      const results = await queryIgdb(env, body, fetchFn);
      response = jsonResponse(
        { results, attribution: 'IGDB.com' },
        200,
        request,
        env,
        {
          'Cache-Control': `public, max-age=${CACHE_TTL_SECONDS}`,
          'X-Cache': 'MISS',
        },
      );
    } else if (url.pathname === '/games') {
      const rawIds = (url.searchParams.get('ids') ?? '').trim();
      const ids = [
        ...new Set(
          rawIds
            .split(',')
            .map((s) => Number.parseInt(s.trim(), 10))
            .filter((n) => Number.isSafeInteger(n) && n > 0),
        ),
      ].slice(0, 50);
      if (ids.length === 0) {
        return jsonResponse({ error: 'Provide 1–50 positive integer IDs via ?ids=1,2,3' }, 400, request, env);
      }
      const results = await queryIgdb(env, `fields ${FIELDS}; where id = (${ids.join(',')}); limit ${ids.length};`, fetchFn);
      response = jsonResponse(
        { results, attribution: 'IGDB.com' },
        200,
        request,
        env,
        {
          'Cache-Control': `public, max-age=${CACHE_TTL_SECONDS}`,
          'X-Cache': 'MISS',
        },
      );
    } else if (/^\/game\/\d+$/.test(url.pathname)) {
      const id = Number.parseInt(url.pathname.slice('/game/'.length), 10);
      if (!Number.isSafeInteger(id) || id <= 0) {
        return jsonResponse({ error: 'Invalid IGDB game ID' }, 400, request, env);
      }
      const rows = await queryIgdb(env, `fields ${FIELDS}; where id = ${id}; limit 1;`, fetchFn);
      response = jsonResponse(
        { game: rows[0] ?? null, attribution: 'IGDB.com' },
        200,
        request,
        env,
        {
          'Cache-Control': `public, max-age=${CACHE_TTL_SECONDS}`,
          'X-Cache': 'MISS',
        },
      );
    } else {
      return jsonResponse({ error: 'Not found' }, 404, request, env);
    }

    if (edgeCache && response.status === 200) {
      const putPromise = edgeCache.put(cacheKey, response.clone());
      if (ctx) ctx.waitUntil(putPromise);
      else await putPromise;
    }
    return response;
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : 'Upstream error' },
      502,
      request,
      env,
    );
  }
}

export function resetTokenCacheForTests(): void {
  cachedToken = null;
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handleRequest(request, env, ctx);
  },
};
