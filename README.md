# PSNLX — PlayStation Library Exporter

A **zero-password, 100% local** browser extension and interactive web app that turns your PlayStation Store library and purchase history across any number of regional accounts into a clean backlog tracker, spending analyzer, and formatted Excel workbook — **no Python, no terminal, no Tampermonkey, and no Sony tokens required**.

- **Live Web App & Mobile PWA:** [https://d-shah94.github.io/PSN-Library-Exporter/](https://d-shah94.github.io/PSN-Library-Exporter/) *(try it instantly with the built-in Sample Library or drag-and-drop CSV / Excel / PSNProfiles files)*
- **Extension Downloads (Chrome/Edge `.zip` & Firefox Desktop/Android `.xpi`):** [GitHub Releases](https://github.com/D-Shah94/PSN-Library-Exporter/releases)
- **Supported Platforms:** **Chrome / Edge / Brave (Desktop)**, **Firefox Desktop**, **Firefox for Android**, and any mobile/desktop browser via the installable **PWA**.

---

## How It Works (For Everyone — 3 Simple Steps)

1. **Install the Extension** (Chrome, Edge, Firefox Desktop, or **Firefox for Android**):
   - Download the latest extension package from [GitHub Releases](https://github.com/D-Shah94/PSN-Library-Exporter/releases) (or install from the browser store once published).
   - Or open the [PSNLX Web App](https://d-shah94.github.io/PSN-Library-Exporter/) directly in any desktop or mobile browser to browse a portable backup, import CSV/Excel files, or try the sample library.
2. **Capture Your PlayStation Library & Transactions**:
   - Sign in to PlayStation.com in your normal browser.
   - Click the **PSNLX** icon → **Open Purchased Library** → **⚡ Quick Sync** (or **▶ Full Scan** on first run).
   - Tap **Open PlayStation Store** → **Profile icon → Transaction History** *(use **Transaction History**, not Order History — Sony hides prices on Order History)* and tap **⚡ Quick Sync** or **▶ Full History** *(change Sony's "Last 3 Months" filter if you want all-time history)*.
   - Future refreshes use **Incremental Quick Sync** and finish in seconds.
3. **Explore & Export**:
   - Tap **📊 Open Interactive Dashboard** to search and filter games by platform/region/status, roll **🎲 Pick** (Backlog Roulette), track personal ratings & notes, browse a searchable **Transaction History** explorer with spend charts, verify wallet balances, restore hidden non-game items, reassign account regions in 1 click, switch Light/Dark/System themes, and resolve duplicates/bundles visually.
   - Tap **⬇ Download Excel Workbook (`.xlsx`)** for a formatted spreadsheet with historical ECB currency conversion that works offline in **Microsoft Excel, Apple Numbers, LibreOffice, and Google Sheets** — or choose **Google Sheets Live Formulas** (`GOOGLEFINANCE` + `=IMAGE()`).

---

## Testing on Firefox for Android (Right Now, No Laptop Required)

### Option A — Instant Web App / PWA (Regular Firefox for Android)
1. Open [https://d-shah94.github.io/PSN-Library-Exporter/](https://d-shah94.github.io/PSN-Library-Exporter/) in Firefox on your Android phone.
2. Tap **✨ Try with Sample Library** (or import your existing CSV / `.xlsx` / `.psnlx.json` files).
3. Tap the Firefox **⋮** menu → **Install** (Add to Home screen) to use it like a native app.

### Option B — Full PlayStation Extension on Android (Before AMO Store Submission)
Standard Firefox for Android (Release) only allows Mozilla-signed `.xpi` files. To test the unsigned pre-release `.xpi` directly on your phone today without a PC:
1. Install **Firefox Nightly for Developers** from the Google Play Store.
2. On your phone, download `psnlx-firefox-v9.4.0.xpi` from the latest [GitHub Release](https://github.com/D-Shah94/PSN-Library-Exporter/releases).
3. In Firefox Nightly, navigate to `about:config`, search for `xpinstall.signatures.required`, and toggle it to **`false`**.
4. Open **Settings → About Firefox Nightly** and tap the **Firefox logo 5 times** to unlock the Debug menu.
5. Go back to **Settings** → tap **Install extension from file** → pick `psnlx-firefox-v9.4.0.xpi` → tap **Add**.
6. Visit `https://library.playstation.com/recently-purchased`, sign in, and use the bottom-left pill / bottom sheet (including the Region dropdown if scanning a secondary-region account) or tap **⋮ → Extensions → PSNLX**.

*(Once signed on Firefox Add-ons / AMO—either public or self-distributed unlisted—the signed `.xpi` installs directly on regular Firefox for Android too.)*

---

## Privacy by Design

- **Zero credentials or tokens:** Never touches passwords, cookies, or NPSSO tokens.
- **Minimal identity capture:** Keeps only your public PSN Online ID and store region; emails, real names, and internal account IDs are ignored.
- **Double-pass PII redaction:** Email addresses and masked payment card digits are stripped before data is saved locally and stripped again before Excel export.
- **100% local storage:** Your collection lives in your browser's local storage (`IndexedDB` / extension storage). Nothing is sent to any developer server.
- See [PRIVACY.md](PRIVACY.md) for the full plain-English policy.

---

## Monorepo Architecture (Single TypeScript Engine)

```text
packages/
├── core/        @psnlx/core        Single TypeScript ETL, ambiguity-guarded entity resolution,
│                                   built-in bundle catalog, ECB FX cache, IGDB matcher,
│                                   ExcelJS workbook builder/importer, IndexedDB storage
├── web/         @psnlx/web         Interactive Dashboard & installable offline PWA
├── extension/   @psnlx/extension   Unified Manifest V3 extension for Chrome/Edge, Firefox Desktop,
│                                   and Firefox for Android (embeds @psnlx/web as dashboard/)
└── igdb-proxy/  @psnlx/igdb-proxy  Deployable free-tier Cloudflare Worker for zero-config IGDB ratings
```

> *Note: The legacy v8 Python (`build_spreadsheet.py`, `igdb_enrich.py`) and Tampermonkey (`PSNLX-8.6.0.user.js`) files were retired in favor of this single TypeScript engine. They remain accessible anytime in git history (`git show feb59e9`).*

---

## Developer Quick Start

Requires **Node.js 22+** and **pnpm**:

```bash
pnpm install
pnpm test          # Run unit & round-trip workbook tests (@psnlx/core + @psnlx/igdb-proxy)
pnpm build         # Build core, web PWA, Chrome MV3, Firefox Desktop/Android MV3, and proxy
pnpm package:ext   # Output store-ready archives in release/ (Chrome .zip + Firefox .xpi)
```

### Run the Web Dashboard Locally
```bash
pnpm dev:web
```

### Load the Extension Locally on Desktop
- **Chrome / Edge:** Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `packages/extension/dist/chrome`.
- **Firefox Desktop:** Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…**, and select `packages/extension/dist/firefox/manifest.json`.

### Automated Deployments & Store Publishing
- **Web Dashboard PWA (GitHub Pages):** Deployed automatically via `.github/workflows/deploy-web.yml` on push to `main`.
- **Zero-Config IGDB Ratings Proxy (Cloudflare Workers):** See [packages/igdb-proxy/README.md](packages/igdb-proxy/README.md) or add `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `TWITCH_CLIENT_ID`, and `TWITCH_CLIENT_SECRET` to GitHub Actions Secrets for automatic deploys via `.github/workflows/deploy-igdb-proxy.yml`.
- **Extension Release Archives:** Tagging `v*` triggers `.github/workflows/release-extension.yml` to build and attach Chrome `.zip` and Firefox `.xpi` files to the GitHub Release.
- **Store Listing & Submission Checklist:** See [CHROMEWEBSTORE.md](CHROMEWEBSTORE.md).
