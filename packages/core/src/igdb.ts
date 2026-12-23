import type {
  IgdbCacheEntry,
  IgdbCandidate,
  IgdbReviewItem,
  LibraryGame,
  PersistedWorkspace,
} from './types.js';
import { similarityRatio, splitPlatforms } from './normalize.js';

export const IGDB_CACHE_DAYS = 45;
const IGDB_CACHE_MS = IGDB_CACHE_DAYS * 86_400_000;

/**
 * Default read-only IGDB metadata proxy URL (deployed from `packages/igdb-proxy`).
 * Leave empty until deployed; once populated, both new and existing workspaces fall back to it automatically.
 */
export const DEFAULT_IGDB_PROXY_URL = '';

export function resolveIgdbProxyUrl(
  explicitUrl?: string,
  workspaceUrl?: string,
  defaultUrl: string = DEFAULT_IGDB_PROXY_URL,
): string {
  return (explicitUrl?.trim() || workspaceUrl?.trim() || defaultUrl.trim()).replace(/\/+$/, '');
}


export const IGDB_PLATFORM_IDS: Record<string, number> = {
  PS3: 9,
  PS4: 48,
  PS5: 167,
  'PS VITA': 46,
  VITA: 46,
  PSP: 38,
  VR: 165,
  PSVR: 165,
  PSVR2: 390,
};

export const IGDB_TYPE_NAMES: Record<number, string> = {
  0: 'Main Game',
  1: 'DLC',
  2: 'Expansion',
  3: 'Bundle',
  4: 'Standalone Expansion',
  5: 'Mod',
  6: 'Episode',
  7: 'Season',
  8: 'Remake',
  9: 'Remaster',
  10: 'Expanded Game',
  11: 'Port',
  12: 'Fork',
  13: 'Pack / Addon',
  14: 'Update',
};

const EDITION_RE =
  /\b(standard|deluxe|digital deluxe|ultimate|gold|complete|definitive|game of the year|goty|premium|special|collector'?s|anniversary|launch|day one|enhanced|director'?s cut|legacy)\s+edition\b|\b(ps4|ps5|ps4 & ps5|ps4 and ps5|playstation ?[45])\b/gi;

export function igdbClean(name: string): string {
  let t = String(name || '')
    .normalize('NFKD')
    .replace(/[\u00ae\u2122\u00a9]/g, '');
  t = t.replace(/\(\s*(19|20)\d\d\s*\)/g, ' ');
  t = t.replace(EDITION_RE, ' ');
  return t.replace(/\s+/g, ' ').replace(/^[\s\-:\u2013]+|[\s\-:\u2013]+$/g, '');
}

export function igdbNorm(name: string): string {
  const t = igdbClean(name)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x00-\x7f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ');
  return t.replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function igdbSim(a: string, b: string): number {
  const na = igdbNorm(a);
  const nb = igdbNorm(b);
  if (!na || !nb) return 0;
  return na === nb ? 1 : similarityRatio(na, nb);
}

export function igdbYearHint(name: string): number | null {
  const m = /\(\s*((?:19|20)\d\d)\s*\)/.exec(String(name || ''));
  return m ? Number.parseInt(m[1]!, 10) : null;
}

export function igdbPlatIds(platforms: string): Set<number> {
  const out = new Set<number>();
  for (const p of splitPlatforms(platforms)) {
    const id = IGDB_PLATFORM_IDS[p];
    if (id !== undefined) out.add(id);
  }
  return out;
}

export interface IgdbChoice {
  best: IgdbCandidate | null;
  label: 'OK' | 'Check' | 'No match';
  similarity: number;
  why: string;
  others: IgdbCandidate[];
}

export function chooseIgdbCandidate(
  candidates: IgdbCandidate[] | null | undefined,
  name: string,
  platforms: string,
): IgdbChoice {
  const want = igdbPlatIds(platforms);
  const yh = igdbYearHint(name);
  const scored: Array<{ total: number; sim: number; cand: IgdbCandidate }> = [];

  for (const c of candidates ?? []) {
    const sm = igdbSim(name, c.name || '');
    let bonus = 0;
    if (want.size > 0 && c.platforms && c.platforms.length > 0) {
      let overlap = 0;
      for (const p of c.platforms) {
        if (want.has(p)) overlap++;
      }
      bonus += (0.05 * overlap) / want.size;
    }
    if (yh && c.first_release_date) {
      const year = new Date(c.first_release_date * 1000).getUTCFullYear();
      if (year === yh) bonus += 0.05;
    }
    // Prefer canonical base games over edition sub-entries (version_parent != null)
    if (c.version_parent == null) bonus += 0.012;
    // Slight preference for entries carrying critic or user ratings over empty stubs
    if (c.aggregated_rating != null || c.rating != null) bonus += 0.008;
    scored.push({ total: sm + bonus, sim: sm, cand: c });
  }

  scored.sort((a, b) => b.total - a.total);
  if (scored.length === 0 || scored[0]!.sim < 0.75) {
    return {
      best: null,
      label: 'No match',
      similarity: scored[0]?.sim ?? 0,
      why: 'no candidate with a similar name',
      others: scored.slice(0, 3).map((x) => x.cand),
    };
  }

  const best = scored[0]!;
  const ties = scored
    .slice(1)
    .filter(
      (x) => x.sim >= 0.9 && x.cand.id !== best.cand.id && best.total - x.total < 0.02,
    );

  if (best.sim < 0.9) {
    return {
      best: best.cand,
      label: 'Check',
      similarity: best.sim,
      why: 'name only loosely similar',
      others: scored.slice(1, 4).map((x) => x.cand),
    };
  }

  if (ties.length > 0) {
    const kinds = [
      ...new Set([best, ...ties].map((x) => IGDB_TYPE_NAMES[x.cand.game_type ?? -1] ?? '?')),
    ]
      .sort()
      .join(' / ');
    return {
      best: best.cand,
      label: 'Check',
      similarity: best.sim,
      why: `same name, several IGDB games (${kinds}) — pick the right one in Review & Fix`,
      others: ties.slice(0, 3).map((x) => x.cand),
    };
  }

  return {
    best: best.cand,
    label: 'OK',
    similarity: best.sim,
    why: '',
    others: scored.slice(1, 3).map((x) => x.cand),
  };
}

function getCached(cache: Record<string, IgdbCacheEntry>, key: string): IgdbCandidate[] | null {
  const entry = cache[key];
  if (!entry) return null;
  if (Date.now() - entry.t > IGDB_CACHE_MS) return null;
  return entry.r;
}

export interface IgdbProxyHealth {
  ok: boolean;
  configured: boolean;
  status: number;
  message: string;
}

/**
 * Verifies that an IGDB proxy URL is reachable and has Twitch credentials configured.
 */
export async function checkIgdbProxyHealth(
  proxyUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<IgdbProxyHealth> {
  const proxy = resolveIgdbProxyUrl(proxyUrl);
  if (!proxy) {
    return { ok: false, configured: false, status: 0, message: 'No IGDB Proxy URL configured.' };
  }
  try {
    const res = await fetchFn(`${proxy}/health`);
    if (!res.ok) {
      return {
        ok: false,
        configured: false,
        status: res.status,
        message: `Proxy responded with HTTP ${res.status}.`,
      };
    }
    const data = (await res.json()) as { ok?: boolean; configured?: boolean; service?: string };
    const ok = Boolean(data.ok);
    const configured = Boolean(data.configured);
    return {
      ok,
      configured,
      status: res.status,
      message:
        ok && configured
          ? 'IGDB proxy is online and Twitch credentials are active!'
          : ok
            ? 'Proxy is reachable, but TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET are not configured yet.'
            : 'Unexpected response from proxy /health endpoint.',
    };
  } catch (err) {
    return {
      ok: false,
      configured: false,
      status: 0,
      message: `Could not reach proxy: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export interface EnrichIgdbOptions {
  proxyUrl?: string;
  offlineOnly?: boolean;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
  /** Minimum delay between upstream (non-cached) IGDB proxy requests to respect IGDB's 4 req/s limit. */
  minMissIntervalMs?: number;
  onProgress?: (done: number, total: number, title: string) => void;
}

const DEFAULT_MISS_INTERVAL_MS = 260;

/**
 * Enriches library games with IGDB critic/user scores, release year, game type, and URL.
 * Uses local 45-day cache first, batch-prefetches pinned IDs via `/games?ids=...`,
 * and adaptively paces upstream misses to stay within IGDB's 4 req/s rate limit.
 */
export async function enrichLibraryWithIgdb(
  ws: PersistedWorkspace,
  library: LibraryGame[],
  options: EnrichIgdbOptions = {},
): Promise<{
  enriched: LibraryGame[];
  review: IgdbReviewItem[];
  newLookups: number;
  aborted?: boolean;
  abortedReason?: string;
}> {
  const proxy = resolveIgdbProxyUrl(options.proxyUrl, ws.igdbProxyUrl);
  const offline = Boolean(options.offlineOnly || !proxy);
  const fetchFn = options.fetchFn ?? fetch;
  const minMissGap = options.minMissIntervalMs ?? DEFAULT_MISS_INTERVAL_MS;
  const review: IgdbReviewItem[] = [];
  let newLookups = 0;
  let lastUpstreamMissAt = 0;
  let consecutiveFailures = 0;
  let aborted = false;
  let abortedReason: string | undefined;

  const paceUpstream = async () => {
    if (minMissGap <= 0 || lastUpstreamMissAt === 0) return;
    const wait = minMissGap - (Date.now() - lastUpstreamMissAt);
    if (wait > 0) {
      await new Promise((r) => setTimeout(r, wait));
    }
  };

  const recordCacheHeader = (res: Response) => {
    if (res.headers.get('X-Cache')?.toUpperCase() !== 'HIT') {
      lastUpstreamMissAt = Date.now();
    }
  };

  // Batch-prefetch all uncached pinned override IDs in chunks of 50 via /games?ids=...
  if (!offline && !options.signal?.aborted) {
    const missingIds = new Set<number>();
    for (const game of library) {
      const primaryRegion = (game.regions.split(',')[0]?.trim() || '*').toUpperCase();
      const normTitle = igdbNorm(game.name);
      const forcedId =
        ws.overrides.igdbOverrides[`${primaryRegion}|${normTitle}`] ??
        ws.overrides.igdbOverrides[`*|${normTitle}`];
      if (forcedId && getCached(ws.igdbCache, `id|${forcedId}`) === null) {
        missingIds.add(forcedId);
      }
    }
    const idList = [...missingIds];
    for (let start = 0; start < idList.length; start += 50) {
      if (options.signal?.aborted) break;
      const chunk = idList.slice(start, start + 50);
      try {
        await paceUpstream();
        const res = await fetchFn(`${proxy}/games?ids=${chunk.join(',')}`, {
          signal: options.signal,
        });
        recordCacheHeader(res);
        if (res.ok) {
          const data = (await res.json()) as { results?: IgdbCandidate[] };
          const byId = new Map<number, IgdbCandidate>();
          for (const item of Array.isArray(data.results) ? data.results : []) {
            if (typeof item?.id === 'number') byId.set(item.id, item);
          }
          const now = Date.now();
          for (const id of chunk) {
            const found = byId.get(id);
            ws.igdbCache[`id|${id}`] = { t: now, r: found ? [found] : [] };
          }
          newLookups++;
          consecutiveFailures = 0;
        }
      } catch {
        // Fall back to individual lookup below if batch endpoint is unavailable
      }
    }
  }

  const searchRemote = async (term: string): Promise<IgdbCandidate[] | null> => {
    const key = `q|${igdbNorm(term)}`;
    const cached = getCached(ws.igdbCache, key);
    if (cached !== null || offline) return cached;
    await paceUpstream();
    const url = `${proxy}/search?q=${encodeURIComponent(igdbClean(term))}`;
    const res = await fetchFn(url, { signal: options.signal });
    recordCacheHeader(res);
    if (!res.ok) throw new Error(`IGDB proxy HTTP ${res.status}`);
    const data = (await res.json()) as { results?: IgdbCandidate[] };
    const results = Array.isArray(data.results) ? data.results : [];
    ws.igdbCache[key] = { t: Date.now(), r: results };
    newLookups++;
    consecutiveFailures = 0;
    return results;
  };

  const fetchById = async (id: number): Promise<IgdbCandidate | null> => {
    const key = `id|${id}`;
    const cached = getCached(ws.igdbCache, key);
    if (cached !== null || offline) return cached?.[0] ?? null;
    await paceUpstream();
    const url = `${proxy}/game/${id}`;
    const res = await fetchFn(url, { signal: options.signal });
    recordCacheHeader(res);
    if (!res.ok) throw new Error(`IGDB proxy HTTP ${res.status}`);
    const data = (await res.json()) as { game?: IgdbCandidate | null };
    const arr = data.game ? [data.game] : [];
    ws.igdbCache[key] = { t: Date.now(), r: arr };
    newLookups++;
    consecutiveFailures = 0;
    return data.game ?? null;
  };

  const enriched: LibraryGame[] = [];
  for (let i = 0; i < library.length; i++) {
    const game = { ...library[i]! };

    if (options.signal?.aborted) {
      aborted = true;
      abortedReason = 'Cancelled by user';
      enriched.push(game);
      continue;
    }

    if (aborted) {
      enriched.push(game);
      continue;
    }

    const primaryRegion = (game.regions.split(',')[0]?.trim() || '*').toUpperCase();
    const normTitle = igdbNorm(game.name);
    const forcedId =
      ws.overrides.igdbOverrides[`${primaryRegion}|${normTitle}`] ??
      ws.overrides.igdbOverrides[`*|${normTitle}`];

    let best: IgdbCandidate | null = null;
    let label = '';
    let simScore = 0;
    let why = '';
    let others: IgdbCandidate[] = [];

    try {
      if (forcedId) {
        best = await fetchById(forcedId);
        if (best) {
          label = 'Override';
          simScore = 1;
          why = 'Pinned by user';
        } else {
          label = 'No match';
          why = `Override ID ${forcedId} not found`;
        }
      } else {
        const cands = await searchRemote(game.name);
        if (cands === null) {
          label = offline ? '' : 'Not looked up';
          why = offline ? '' : 'No cached result and no IGDB proxy configured';
        } else {
          const choice = chooseIgdbCandidate(cands, game.name, game.platforms);
          best = choice.best;
          label = choice.label;
          simScore = choice.similarity;
          why = choice.why;
          others = choice.others;
        }
      }
    } catch (err) {
      if (options.signal?.aborted) {
        aborted = true;
        abortedReason = 'Cancelled by user';
        enriched.push(game);
        continue;
      }
      consecutiveFailures++;
      label = 'Error';
      why = String(err instanceof Error ? err.message : err).slice(0, 120);
      if (consecutiveFailures >= 3 && newLookups === 0) {
        aborted = true;
        abortedReason = `Stopped after 3 consecutive proxy errors (${why}). Check your IGDB Proxy URL & Worker secrets.`;
      }
    }

    if (best) {
      game.criticIgdb =
        best.aggregated_rating !== undefined ? Math.round(best.aggregated_rating * 10) / 10 : null;
      game.usersIgdb = best.rating !== undefined ? Math.round(best.rating * 10) / 10 : null;
      game.igdbType = IGDB_TYPE_NAMES[best.game_type ?? -1] ?? '';
      game.year = best.first_release_date
        ? new Date(best.first_release_date * 1000).getUTCFullYear()
        : null;
      game.igdbMatch = label;
      game.igdbUrl = best.slug ? `https://www.igdb.com/games/${best.slug}` : '';
    } else if (label) {
      game.igdbMatch = label;
    }

    if (label && label !== 'OK' && label !== 'Override') {
      review.push({
        libraryGame: game.name,
        bestGuess: best?.name ?? '',
        igdbType: best ? (IGDB_TYPE_NAMES[best.game_type ?? -1] ?? '') : '',
        igdbId: best?.id ?? '',
        result: label,
        similarity: Math.round(simScore * 100) / 100,
        why,
        otherCandidates: others.slice(0, 3).map((c) => ({
          id: c.id,
          name: c.name,
          type: IGDB_TYPE_NAMES[c.game_type ?? -1] ?? '?',
          year: c.first_release_date
            ? new Date(c.first_release_date * 1000).getUTCFullYear()
            : undefined,
        })),
      });
    }

    enriched.push(game);
    options.onProgress?.(i + 1, library.length, game.name);
  }

  return { enriched, review, newLookups, aborted, abortedReason };
}
