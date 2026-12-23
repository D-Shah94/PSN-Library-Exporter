# Chrome Web Store & Firefox Add-ons Listing — PSNLX

> Last Updated: 2026-12-21

## Store Listing

**Extension Name** [REQUIRED]
PSNLX — Unofficial PlayStation Library Exporter

**Short Description** [REQUIRED]
Export your PlayStation game library and order history privately into an interactive tracker and Excel workbook. No passwords needed.

**Detailed Description** [REQUIRED]
Organize your entire PlayStation game library, track your backlog, and see what you actually spent across multiple regional accounts — directly inside your browser with zero passwords, tokens, or external accounts.

Key features:
Guided 2-step capture for your PlayStation Purchased Library and Order History
Fast incremental Quick Sync that captures newly bought games and orders in seconds
Multi-region and multi-account support with automatic historical currency conversion
Interactive dashboard with search, backlog filters, cover artwork, personal ratings, and notes
Visual Review & Fix screen to split same-name remakes, link game bundles, and verify wallet balances
One-click export to offline-ready Excel workbooks (.xlsx), Google Sheets live-formula workbooks, CSV, or portable JSON backups
Optional one-click trophy progress sync when viewing your public PSNProfiles page
Works on Chrome, Edge, Firefox Desktop, and Firefox for Android

How to use it:
1. Sign in to PlayStation.com in your normal browser.
2. Click the PSNLX icon and press Open Purchased Library, then start a Quick Sync or Full Scan.
3. Open your PlayStation Profile Menu -> Transaction History and scan your orders to attach exact item prices.
4. Click Open Interactive Dashboard to browse your collection, check spend analytics, or download your Excel workbook.

Privacy first:
PSNLX only reads PlayStation pages you already opened after you press Start. It never reads passwords, cookies, or login tokens. Email addresses and masked payment card digits are stripped before anything is saved locally on your device.

Unofficial community tool — not affiliated with Sony Interactive Entertainment. Support and source code: https://github.com/D-Shah94/PSN-Library-Exporter

**Category** [REQUIRED]
Productivity

**Single Purpose** [REQUIRED]
Captures the user's open PlayStation library and order history pages locally and exports them to an interactive collection tracker and Excel workbook.

**Primary Language** [REQUIRED]
English

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon [REQUIRED] | 128×128 PNG | ✅ Ready | `packages/extension/public/icons/icon-128.png` |
| Toolbar Icon | 48×48 PNG | ✅ Ready | `packages/extension/public/icons/icon-48.png` |
| Small Icon | 16×16 PNG | ✅ Ready | `packages/extension/public/icons/icon-16.png` |
| Screenshot 1 [REQUIRED] | 1280×800 | ⬜ Capture from live dashboard | — |
| Screenshot 2 [RECOMMENDED] | 1280×800 | ⬜ Capture Spend & Wallet view | — |
| Screenshot 3 [RECOMMENDED] | 1280×800 | ⬜ Capture guided side panel on PlayStation | — |
| Small Promo Tile [RECOMMENDED] | 440×280 | ⬜ Create before publishing | — |

## Permissions Justification

| Permission | Type | Justification |
|------------|------|---------------|
| `storage` | permissions | Saves captured game titles, redacted order history, scan checkpoints, and dashboard preferences locally on the user's device. |
| `unlimitedStorage` | permissions | Allows users with large multi-region PlayStation libraries (1,000+ games and thousands of historical transactions) to store their collection locally without hitting the standard 5 MB quota. |
| `sidePanel` | permissions | Displays the guided 3-step export wizard alongside PlayStation pages in Chrome without covering the page content. |
| `tabs` | permissions | Allows the guided wizard buttons to open or switch to the user's PlayStation Library tab or the built-in Dashboard tab, and send start/pause/stop commands to the active PlayStation tab. |
| `https://library.playstation.com/*` | host_permissions | Reads game titles, platforms, and store links on the user's open PlayStation Purchased Library page when the user clicks Start. |
| `https://store.playstation.com/*` | host_permissions | Reads only the user's public PSN Online ID and store region from their open PlayStation Store page so the embedded Transaction History drawer knows which account is being scanned. |
| `https://checkout.playstation.com/*` | host_permissions | Reads dates, item names, amounts, and PII-redacted order breakdowns on the user's open PlayStation Transaction History drawer, Order History, and Order Details pages when the user clicks Start. |
| `scripting` | optional_permissions | Requested only if the user explicitly clicks "Enable 1-Click PSNProfiles Trophy Sync" to register the trophy sync button on psnprofiles.com. |
| `https://psnprofiles.com/*` | optional_host_permissions | Requested only if the user opts into 1-click trophy sync so PSNLX can read completion percentages and platinum status from their open public profile page. |

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** No (all captured PlayStation data remains exclusively in local device storage and is never transmitted to developer servers).

| Data Type | Collected? | Transmitted Off-Device? | Purpose | Shared with Third Parties? |
|-----------|-----------|------------------------|---------|---------------------------|
| Personally identifiable info | No (emails & card digits stripped) | No | N/A | No |
| Health info | No | No | N/A | No |
| Financial info | Stored locally only (PlayStation order amounts) | No | Local spend summary & Excel export | No |
| Authentication info | No | No | N/A | No |
| Personal communications | No | No | N/A | No |
| Location | No | No | N/A | No |
| Web history | No | No | N/A | No |
| User activity | No | No | N/A | No |
| Website content | Stored locally only (user's open PlayStation library & transaction pages) | No | Local game library tracker & Excel export | No |

### Data Use Certification
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

## Privacy Policy

**Privacy Policy URL** [REQUIRED]
`https://github.com/D-Shah94/PSN-Library-Exporter/blob/main/PRIVACY.md`

**Homepage URL** [RECOMMENDED]
`https://d-shah94.github.io/PSN-Library-Exporter/`

**Support URL** [RECOMMENDED]
`https://github.com/D-Shah94/PSN-Library-Exporter/issues`

## Distribution

**Visibility**: Public
**Regions**: All regions
**Targets**:
- Chrome Web Store (`release/psnlx-chrome-v9.4.0.zip`)
- Firefox Add-ons / AMO for Desktop & Firefox Android (`release/psnlx-firefox-v9.4.0.xpi`)

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 9.4.0 | 2026-12-23 | Auto-hydrated historical ECB FX rates on extension sync and right before Excel export (eliminating "FX?" cells on multi-currency libraries), added Frankfurter mirror fallback & ECB fallback inside Google Sheets GOOGLEFINANCE formulas, split "Bundle: A + B" items inside itemized order breakdowns, prevented Add-on/DLC/In-game-pack weak matches from hijacking base games, resolved "PlayStation Plus Edition" suffixes, added Naruto Storm Legacy to built-in collections, removed trailing empty rows on Excel Library/Editions sheets, and fixed duplicate "PSNLX · PSNLX" mobile pill label. | Draft |
| 9.3.0 | 2026-12-23 | Fixed multi-account / multi-region switching: prioritized authoritative PSN session country & transaction currency over browser/tile locale, prevented stale cross-account identity leaks, fixed single-page and Sony header-count mismatch "Partial" scan flags, fixed dashboard bridge sync to watch & persist scan completion updates, isolated DD/MM vs MM/DD transaction date parsing per locale, added an in-HUD Region selector (saved per account), and added a 1-click Accounts & Regions reassignment tool in the Dashboard. | Draft |
| 9.2.0 | 2026-12-22 | Lazy-loaded ExcelJS for ~90% smaller dashboard startup bundle, Order History -> Transaction History orderId deduplication, incomplete-scan guard preventing false Missing flags, resilient PSN identity & first-run full scan detection, Backlog Roulette ("Pick a game"), Platform/Region filters, searchable Transaction History explorer, Hidden Non-Games restore in Review tab, and Light/Dark/System theme switcher. | Draft |
| 9.1.0 | 2026-12-22 | Added Order History & Order Details support (with clear guidance to Transaction History for full prices), PlayStation Store identity sharing, "Last 3 Months" date filter alert, and improved Firefox Android mobile HUD (bottom-left draggable pill, swipe-down bottom sheet, header Dashboard shortcut). | Draft |
| 9.0.0 | 2026-12-21 | Initial Manifest V3 release for Chrome/Edge, Firefox Desktop, and Firefox Android with built-in interactive dashboard, universal offline Excel export, incremental Quick Sync, and mobile bottom-sheet UI. | Draft |
