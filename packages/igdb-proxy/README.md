# PSNLX IGDB Metadata Proxy (Cloudflare Worker)

A stateless, read-only edge proxy that gives every PSNLX user **zero-config IGDB critic & user ratings** without needing a Twitch Developer account.

- **Cost:** \$0/month on Cloudflare Workers free tier (100,000 requests/day).
- **Privacy:** Accepts only public game titles (`/search?q=...`) or numeric IGDB IDs (`/game/:id`). Never receives or logs PSN online IDs, purchase history, or personal data.
- **Speed:** Caches responses at the Cloudflare edge for 30 days.

## 3-Minute Deployment

1. Create a free Twitch app at [dev.twitch.tv/console/apps](https://dev.twitch.tv/console/apps) to get a `Client ID` and `Client Secret`.
2. From `packages/igdb-proxy`, log in to Cloudflare and upload your two secrets:

```bash
pnpm dlx wrangler login
pnpm dlx wrangler secret put TWITCH_CLIENT_ID
pnpm dlx wrangler secret put TWITCH_CLIENT_SECRET
pnpm deploy
```

3. Paste your deployed `https://psnlx-igdb-proxy.<your-subdomain>.workers.dev` URL into **PSNLX → Export & Settings → IGDB Ratings Proxy URL** (or set it as the default in `packages/core/src/reconcile.ts`).
