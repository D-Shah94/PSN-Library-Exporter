# PSNLX IGDB Metadata Proxy (Cloudflare Worker)

A stateless, read-only edge proxy that gives every PSNLX user **zero-config IGDB critic & user ratings** without needing a Twitch Developer account.

- **Cost:** $0/month on Cloudflare Workers free tier (100,000 requests/day).
- **Privacy:** Accepts only public game titles (`/search?q=...`) or numeric IGDB IDs (`/game/:id`, `/games?ids=...`). Never receives or logs PSN online IDs, purchase history, or personal data.
- **Speed:** Caches responses at the Cloudflare edge for 30 days.

## Option A: Automated Deploy via GitHub Actions (No Local Terminal Required)

1. **Create a Twitch Developer app** at [dev.twitch.tv/console/apps](https://dev.twitch.tv/console/apps) (requires 2FA on your Twitch account):
   - **OAuth Redirect URL:** `http://localhost` (unused for `client_credentials`, required by Twitch's form).
   - **Category:** `Application Integration` (or `Website Integration`).
   - **Client Type:** `Confidential` (so Twitch gives you a `Client Secret`).
   - Save your **Client ID** and **Client Secret**.

2. **Initialize your Cloudflare Workers subdomain** (one-time) & create an API Token:
   - In the Cloudflare dashboard, open **Workers & Pages** and claim your free `<subdomain>.workers.dev` subdomain if you haven't already.
   - Copy your 32-character **Account ID** from the Workers & Pages overview sidebar.
   - Go to **My Profile → API Tokens → Create Token → Edit Cloudflare Workers** template:
     - Keep **Account → Workers Scripts → Edit** (scoped to your account).
     - Remove the extra **Zone** policy if you do not have a custom domain on Cloudflare.

3. **Add 4 repository secrets** in GitHub under **Settings → Secrets and variables → Actions → New repository secret**:
   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_ACCOUNT_ID`
   - `TWITCH_CLIENT_ID`
   - `TWITCH_CLIENT_SECRET`

4. **Run the workflow:** Open **Actions → Deploy IGDB Proxy (Cloudflare Workers) → Run workflow** (or push a change under `packages/igdb-proxy/`). Your Worker deploys to `https://psnlx-igdb-proxy.<your-subdomain>.workers.dev`.

5. **Smoke-test the live endpoints:**
   ```bash
   curl https://psnlx-igdb-proxy.<your-subdomain>.workers.dev/health
   # Expect: {"ok":true,"service":"psnlx-igdb-proxy","configured":true,...}

   curl "https://psnlx-igdb-proxy.<your-subdomain>.workers.dev/search?q=Hades"
   # Expect: {"results":[...],"attribution":"IGDB.com"}
   ```

6. **Enable in PSNLX:**
   - **For yourself:** Paste the Worker URL into **PSNLX → Export & Settings → IGDB Ratings Proxy URL**.
   - **For all users by default:** Set `DEFAULT_IGDB_PROXY_URL` in `packages/core/src/igdb.ts` and push to `main` (existing IndexedDB workspaces fall back to it automatically).

## Option B: Manual Deploy from Local CLI

```bash
cd packages/igdb-proxy
pnpm dlx wrangler login
pnpm dlx wrangler secret put TWITCH_CLIENT_ID
pnpm dlx wrangler secret put TWITCH_CLIENT_SECRET
pnpm deploy
```

## Optional: Restricting CORS (`ALLOWED_ORIGIN`)

By default the proxy returns `Access-Control-Allow-Origin: *` so the GitHub Pages PWA, Chrome extension, Firefox extension, and local dev server all work without friction.

If you want to restrict browser origins, set an `ALLOWED_ORIGIN` variable in Cloudflare Worker settings with a comma-separated list (prefix wildcards supported):

```text
https://d-shah94.github.io,chrome-extension://*,moz-extension://*
```

