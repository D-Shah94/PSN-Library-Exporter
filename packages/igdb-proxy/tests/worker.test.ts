import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleRequest, resetTokenCacheForTests, type Env } from '../src/worker.js';

const mockEnv: Env = {
  TWITCH_CLIENT_ID: 'test-id',
  TWITCH_CLIENT_SECRET: 'test-secret',
};

describe('igdb-proxy Cloudflare Worker', () => {
  beforeEach(() => {
    resetTokenCacheForTests();
  });

  it('responds to /health and CORS preflight OPTIONS', async () => {
    const preflight = await handleRequest(new Request('https://proxy.example/search', { method: 'OPTIONS' }), mockEnv);
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const health = await handleRequest(new Request('https://proxy.example/health'), mockEnv);
    expect(health.status).toBe(200);
    const data = (await health.json()) as { ok: boolean; configured: boolean };
    expect(data.ok).toBe(true);
    expect(data.configured).toBe(true);
  });

  it('validates search query and proxies IGDB search cleanly', async () => {
    const bad = await handleRequest(new Request('https://proxy.example/search?q='), mockEnv);
    expect(bad.status).toBe(400);

    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('id.twitch.tv')) {
        return new Response(JSON.stringify({ access_token: 'tok123', expires_in: 3600 }), { status: 200 });
      }
      return new Response(JSON.stringify([{ id: 113112, name: 'Hades', aggregated_rating: 93.4 }]), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    const res = await handleRequest(
      new Request('https://proxy.example/search?q=Hades'),
      mockEnv,
      undefined,
      mockFetch,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { results: Array<{ id: number; name: string }> };
    expect(json.results).toHaveLength(1);
    expect(json.results[0]!.name).toBe('Hades');
  });

  it('fetches a game by numeric ID and rejects invalid paths', async () => {
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('id.twitch.tv')) {
        return new Response(JSON.stringify({ access_token: 'tok123', expires_in: 3600 }), { status: 200 });
      }
      return new Response(JSON.stringify([{ id: 20065, name: 'Resident Evil 4' }]), { status: 200 });
    }) as unknown as typeof fetch;

    const res = await handleRequest(
      new Request('https://proxy.example/game/20065'),
      mockEnv,
      undefined,
      mockFetch,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { game: { id: number; name: string } };
    expect(json.game.id).toBe(20065);

    const notFound = await handleRequest(new Request('https://proxy.example/game/abc'), mockEnv);
    expect(notFound.status).toBe(404);

    const batch = await handleRequest(
      new Request('https://proxy.example/games?ids=20065,113112'),
      mockEnv,
      undefined,
      mockFetch,
    );
    expect(batch.status).toBe(200);
    const batchJson = (await batch.json()) as { results: Array<{ id: number }> };
    expect(batchJson.results).toHaveLength(1);
  });

  it('supports comma-separated ALLOWED_ORIGIN allowlists including extension wildcard prefixes', async () => {
    const restrictedEnv: Env = {
      ...mockEnv,
      ALLOWED_ORIGIN: 'https://d-shah94.github.io, chrome-extension://*, moz-extension://*',
    };

    const allowedWeb = await handleRequest(
      new Request('https://proxy.example/health', {
        headers: { Origin: 'https://d-shah94.github.io' },
      }),
      restrictedEnv,
    );
    expect(allowedWeb.headers.get('Access-Control-Allow-Origin')).toBe('https://d-shah94.github.io');
    expect(allowedWeb.headers.get('Vary')).toBe('Origin');

    const allowedExt = await handleRequest(
      new Request('https://proxy.example/search', {
        method: 'OPTIONS',
        headers: { Origin: 'moz-extension://1234-5678' },
      }),
      restrictedEnv,
    );
    expect(allowedExt.status).toBe(204);
    expect(allowedExt.headers.get('Access-Control-Allow-Origin')).toBe('moz-extension://1234-5678');

    const denied = await handleRequest(
      new Request('https://proxy.example/health', {
        headers: { Origin: 'https://evil.example' },
      }),
      restrictedEnv,
    );
    expect(denied.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(denied.headers.get('Vary')).toBe('Origin');
  });
});

