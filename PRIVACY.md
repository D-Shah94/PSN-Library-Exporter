# Privacy Policy — PSNLX (Unofficial PlayStation Library Exporter)

**Last updated:** 2026-12-21

PSNLX is designed from the ground up to keep your PlayStation data strictly on your own device.

## What PSNLX Does NOT Collect
- **No passwords, cookies, or authentication tokens:** PSNLX never reads your login credentials, session cookies, or Sony NPSSO tokens.
- **No personal identifiers:** Email addresses, real names, street addresses, internal Sony account IDs, and payment card digits are ignored or automatically stripped before data is stored or exported.
- **No tracking or analytics:** PSNLX contains zero analytics, telemetry, advertising, or third-party tracking scripts.
- **No developer servers holding your library:** Your game library, purchase history, notes, ratings, and spreadsheets stay inside your browser's local storage on your device.

## What Data Is Stored Locally On Your Device
When you explicitly click a **Sync** or **Scan** button on PlayStation pages you already have open, PSNLX saves the following locally in your browser:
- Your public PlayStation Online ID (gamertag) and store region (e.g., `UK`, `US`, `TR`).
- Your owned game titles, platforms, store links, cover image URLs, and PlayStation Plus labels.
- Your order dates, item names, amounts, order numbers, and PII-redacted item breakdowns (email addresses and masked card numbers are removed before saving).
- Optional trophy completion percentages (only if you explicitly enable PSNProfiles sync or import an HTML/CSV file).
- Any personal backlog status, priority, ratings, or notes you enter in the dashboard.

You can export or permanently delete all locally stored data at any time from **Export & Settings → Clear All Local Data**.

## Optional External Requests (Only When Triggered by You)
1. **Historical Currency Conversion (Frankfurter / European Central Bank):** When converting multi-currency totals, your browser requests public historical exchange rates (currency codes and date ranges only — no account or purchase info is sent).
2. **Optional IGDB Ratings Lookup:** If you choose to enrich games with critic/user ratings via the read-only IGDB proxy, only public game title names (e.g., `"Hades"`) are queried to retrieve public IGDB ratings and release years. No account IDs, prices, or user info are ever sent.

## Contact
Questions or privacy concerns? Open an issue at https://github.com/D-Shah94/PSN-Library-Exporter/issues.
