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
});
