import type { FxRateCache, TransactionRecord } from './types.js';
import { REGION_CURRENCY } from './normalize.js';

const FRANKFURTER_HOSTS = ['https://api.frankfurter.dev/v1', 'https://api.frankfurter.app'] as const;

export function fxKey(from: string, to: string, date: string): string {
  return `${from.toUpperCase()}|${to.toUpperCase()}|${date}`;
}

/**
 * Looks up a cached FX rate with up to 7 days prior fallback (weekends/holidays)
 * or nearest known date for that currency pair.
 */
export function lookupFxRate(
  cache: FxRateCache,
  fromCurrency: string,
  toCurrency: string,
  dateIso: string,
): number | null {
  const from = fromCurrency.toUpperCase();
  const to = toCurrency.toUpperCase();
  if (!from || !to) return null;
  if (from === to) return 1;

  const exact = cache.rates[fxKey(from, to, dateIso)];
  if (exact !== undefined) return exact;

  // Try up to 7 previous calendar days for weekends/bank holidays (e.g. Easter / New Year)
  const baseTime = Date.parse(dateIso);
  if (!Number.isNaN(baseTime)) {
    for (let offset = 1; offset <= 7; offset++) {
      const prev = new Date(baseTime - offset * 86_400_000).toISOString().slice(0, 10);
      const hit = cache.rates[fxKey(from, to, prev)];
      if (hit !== undefined) return hit;
    }
  }
  return null;
}

/**
 * Collects unique (currency, date) pairs needed to convert all transactions to baseCurrency.
 */
export function collectNeededFxPairs(
  transactions: TransactionRecord[],
  baseCurrency: string,
): Array<{ currency: string; date: string }> {
  const base = baseCurrency.toUpperCase();
  const seen = new Set<string>();
  const out: Array<{ currency: string; date: string }> = [];

  for (const t of transactions) {
    const cur = (t.currency || REGION_CURRENCY[t.region] || base).toUpperCase();
    if (!cur || cur === base || !t.amount || !t.date) continue;
    const k = `${cur}|${t.date}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push({ currency: cur, date: t.date });
    }
  }
  return out.sort((a, b) => a.currency.localeCompare(b.currency) || a.date.localeCompare(b.date));
}

/**
 * Fetches historical FX rates in efficient date-range batches from Frankfurter (free ECB API, CORS-enabled, zero API keys).
 * Falls back cleanly across Frankfurter mirror hosts or on network failures.
 */
export async function hydrateFxRates(
  cache: FxRateCache,
  transactions: TransactionRecord[],
  baseCurrency: string,
  fetchFn: typeof fetch = fetch,
  onProgress?: (msg: string) => void,
): Promise<{ fetched: number; missing: number }> {
  const base = baseCurrency.toUpperCase();
  const pairs = collectNeededFxPairs(transactions, base);
  const missingByCurrency = new Map<string, string[]>();

  for (const p of pairs) {
    if (lookupFxRate(cache, p.currency, base, p.date) === null) {
      const list = missingByCurrency.get(p.currency) ?? [];
      list.push(p.date);
      missingByCurrency.set(p.currency, list);
    }
  }

  let fetched = 0;
  for (const [from, dates] of missingByCurrency) {
    dates.sort();
    const minDate = dates[0]!;
    const maxDate = dates[dates.length - 1]!;
    onProgress?.(`Fetching ${from} → ${base} rates (${minDate} to ${maxDate})…`);

    // Shift start back 7 days to guarantee weekend/holiday coverage for earliest date
    const startTs = Date.parse(minDate);
    const queryStart = Number.isNaN(startTs)
      ? minDate
      : new Date(startTs - 7 * 86_400_000).toISOString().slice(0, 10);

    let series: Record<string, Record<string, number>> | null = null;
    for (const host of FRANKFURTER_HOSTS) {
      try {
        const param = host.includes('frankfurter.dev') ? 'base' : 'from';
        const symParam = host.includes('frankfurter.dev') ? 'symbols' : 'to';
        const url = `${host}/${queryStart}..${maxDate}?${param}=${encodeURIComponent(from)}&${symParam}=${encodeURIComponent(base)}`;
        const res = await fetchFn(url);
        if (!res.ok) continue;
        const json = (await res.json()) as { rates?: Record<string, Record<string, number>> };
        if (json.rates && Object.keys(json.rates).length > 0) {
          series = json.rates;
          break;
        }
      } catch {
        // Try next mirror host
      }
    }
    if (!series) continue;

    const sortedDates = Object.keys(series).sort();
    for (const d of sortedDates) {
      const rate = series[d]?.[base];
      if (typeof rate === 'number' && rate > 0) {
        cache.rates[fxKey(from, base, d)] = rate;
      }
    }

    // Backfill exact requested dates from nearest preceding ECB business day
    for (const wanted of dates) {
      if (lookupFxRate(cache, from, base, wanted) !== null) {
        fetched++;
        continue;
      }
      let nearest: number | null = null;
      for (let i = sortedDates.length - 1; i >= 0; i--) {
        if (sortedDates[i]! <= wanted) {
          nearest = series[sortedDates[i]!]?.[base] ?? null;
          break;
        }
      }
      if (nearest !== null) {
        cache.rates[fxKey(from, base, wanted)] = nearest;
        fetched++;
      }
    }
  }

  let missing = 0;
  for (const p of pairs) {
    if (lookupFxRate(cache, p.currency, base, p.date) === null) missing++;
  }
  return { fetched, missing };
}
