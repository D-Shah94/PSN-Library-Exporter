import { str } from './redact.js';

/**
 * Universal currency symbol / ISO mapping across global PlayStation Store regions.
 */
export const ISO_CURRENCY: Record<string, string> = {
  '£': 'GBP',
  GBP: 'GBP',
  $: 'USD',
  US$: 'USD',
  USD: 'USD',
  TL: 'TRY',
  '₺': 'TRY',
  TRY: 'TRY',
  '€': 'EUR',
  EUR: 'EUR',
  CA$: 'CAD',
  CAD: 'CAD',
  A$: 'AUD',
  AU$: 'AUD',
  AUD: 'AUD',
  NZ$: 'NZD',
  NZD: 'NZD',
  '¥': 'JPY',
  '￥': 'JPY',
  JPY: 'JPY',
  R$: 'BRL',
  BRL: 'BRL',
  'zł': 'PLN',
  ZL: 'PLN',
  PLN: 'PLN',
  CHF: 'CHF',
  HK$: 'HKD',
  HKD: 'HKD',
  '₩': 'KRW',
  KRW: 'KRW',
  '₹': 'INR',
  INR: 'INR',
  S$: 'SGD',
  SGD: 'SGD',
  NT$: 'TWD',
  TWD: 'TWD',
  MX$: 'MXN',
  MXN: 'MXN',
  ZAR: 'ZAR',
  R: 'ZAR',
  SEK: 'SEK',
  NOK: 'NOK',
  DKK: 'DKK',
  CZK: 'CZK',
  'Kč': 'CZK',
  HUF: 'HUF',
  Ft: 'HUF',
};

export const CURRENCY_REGION: Record<string, string> = {
  GBP: 'UK',
  TRY: 'TR',
  USD: 'US',
  EUR: 'EU',
  CAD: 'CA',
  AUD: 'AU',
  NZD: 'NZ',
  JPY: 'JP',
  BRL: 'BR',
  PLN: 'PL',
  CHF: 'CH',
  HKD: 'HK',
  KRW: 'KR',
  INR: 'IN',
  SGD: 'SG',
  TWD: 'TW',
  MXN: 'MX',
  ZAR: 'ZA',
  SEK: 'SE',
  NOK: 'NO',
  DKK: 'DK',
  CZK: 'CZ',
  HUF: 'HU',
};

export const REGION_CURRENCY: Record<string, string> = {
  UK: 'GBP',
  GB: 'GBP',
  TR: 'TRY',
  US: 'USD',
  EU: 'EUR',
  DE: 'EUR',
  FR: 'EUR',
  ES: 'EUR',
  IT: 'EUR',
  NL: 'EUR',
  BE: 'EUR',
  AT: 'EUR',
  IE: 'EUR',
  PT: 'EUR',
  FI: 'EUR',
  GR: 'EUR',
  CA: 'CAD',
  AU: 'AUD',
  NZ: 'NZD',
  JP: 'JPY',
  BR: 'BRL',
  PL: 'PLN',
  CH: 'CHF',
  HK: 'HKD',
  KR: 'KRW',
  IN: 'INR',
  SG: 'SGD',
  TW: 'TWD',
  MX: 'MXN',
  ZA: 'ZAR',
  SE: 'SEK',
  NO: 'NOK',
  DK: 'DKK',
  CZ: 'CZK',
  HU: 'HUF',
};

export const REGION_LOCALE: Record<string, string> = {
  UK: 'en-gb',
  TR: 'en-tr',
  US: 'en-us',
  CA: 'en-ca',
  AU: 'en-au',
  NZ: 'en-nz',
  DE: 'de-de',
  FR: 'fr-fr',
  ES: 'es-es',
  IT: 'it-it',
  JP: 'ja-jp',
  BR: 'pt-br',
  PL: 'pl-pl',
  HK: 'en-hk',
  SG: 'en-sg',
  IN: 'en-in',
};

export const CURRENCY_SYMBOL: Record<string, string> = {
  GBP: '£',
  USD: '$',
  TRY: 'TL ',
  EUR: '€',
  CAD: 'CA$',
  AUD: 'A$',
  NZD: 'NZ$',
  JPY: '¥',
  BRL: 'R$',
  PLN: 'zł ',
  CHF: 'CHF ',
  HKD: 'HK$',
  KRW: '₩',
  INR: '₹',
  SGD: 'S$',
  TWD: 'NT$',
  MXN: 'MX$',
  ZAR: 'R ',
  SEK: 'kr ',
  NOK: 'kr ',
  DKK: 'kr ',
};

/** Currencies uniquely tied to a single PSN region */
export const STRONG_CURRENCIES = new Set(['GBP', 'TRY', 'JPY', 'BRL', 'PLN', 'KRW', 'INR']);

const REGION_FIX: Record<string, string> = { GB: 'UK' };

const PLATFORM_WORDS_RE = /\b(ps4|ps5)\b(\s*(&|and|\/|\+)\s*\b(ps4|ps5)\b)?/gi;

const EDITION_WORDS = new Set([
  'digital',
  'deluxe',
  'standard',
  'ultimate',
  'premium',
  'collector',
  'collectors',
  'gold',
  'complete',
  'definitive',
  'goty',
  'game',
  'of',
  'the',
  'year',
  'edition',
  'legendary',
  'launch',
  'anniversary',
  'director',
  'directors',
  'cut',
  'enhanced',
  'special',
  'bundle',
  'version',
  'and',
  'ps4',
  'ps5',
  'upgrade',
  'cross',
  'gen',
  'crossgen',
]);

// NOTE: "remake" is deliberately NOT here so originals and remakes remain distinct
const SOFT_EDITION = new Set([
  'remastered',
  'remaster',
  'hd',
  'redux',
  'reloaded',
  'collection',
  'trilogy',
]);

// NOT "pack": "... Content Pack" is DLC, not the base game
const TAIL_KEYWORDS = new Set(['edition', 'bundle', 'version', 'cut', 'collection']);

const PUBLISHER_PREFIXES: readonly string[][] = [['ea', 'sports'], ['ea']];

const NUMBER_WORDS: Record<string, string> = {
  zero: '0',
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
  ten: '10',
  ii: '2',
  iii: '3',
  iv: '4',
  v: '5',
  vi: '6',
  vii: '7',
  viii: '8',
  ix: '9',
};

export function cleanName(input: string): string {
  let n = str(input).replace(/[\u2122\u00ae\u00a9]/g, '');
  n = n
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\u00a0/g, ' ');
  n = n.replace(/\[[^\]]*\]/g, ' ');
  n = n.replace(/[\u2018\u2019']/g, '');
  n = n.replace(/&/g, ' and ');
  return n.replace(PLATFORM_WORDS_RE, ' ');
}

export function wordsOf(name: string): string[] {
  return cleanName(name).match(/[a-z0-9]+/g) ?? [];
}

export function norm(name: string): string {
  return cleanName(name).replace(/[^a-z0-9]+/g, '');
}

export function baseKey(name: string): string {
  const w = [...wordsOf(name)];
  while (w.length > 1 && EDITION_WORDS.has(w[w.length - 1]!)) {
    w.pop();
  }
  return w.join('');
}

export function looseKey(name: string): string {
  let txt = cleanName(name).replace(/\s*[-:]\s*(episode|chapter)\s*\d+.*$/i, '');
  txt = txt.replace(/\s*[-:]?\s*(playstation\s*plus|ps\s*plus)\s+edition\b/gi, ' ');
  txt = txt.replace(/\b(f2p|free to play|free access|free experience|free edition)\b/gi, ' ');
  let w: string[] = txt.match(/[a-z0-9]+/g) ?? [];
  if (w.length > 1) {
    w = w.map((x) => NUMBER_WORDS[x] ?? x);
  }
  while (w.length > 1 && (EDITION_WORDS.has(w[w.length - 1]!) || SOFT_EDITION.has(w[w.length - 1]!))) {
    w.pop();
  }
  if (w.length > 1 && w[0] === 'the') {
    w = w.slice(1);
  }
  return w.join('');
}

/**
 * Generic suffix/prefix rules:
 * 'EA SPORTS FIFA 23 Standard Edition' -> 'fifa23'
 * 'Jotun: Valhalla Edition' -> 'jotun'
 * Only ever used when the result identifies exactly ONE library game.
 */
export function weakKeys(name: string): Set<string> {
  const w = wordsOf(name);
  const cands: string[][] = [w];
  for (const p of PUBLISHER_PREFIXES) {
    if (w.length > p.length && p.every((word, idx) => w[idx] === word)) {
      cands.push(w.slice(p.length));
    }
  }
  const out = new Set<string>();
  for (const c of cands) {
    out.add(baseKey(c.join(' ')));
    if (c.length > 0 && TAIL_KEYWORDS.has(c[c.length - 1]!)) {
      for (let k = 2; k < 6; k++) {
        if (c.length - k >= 1) {
          out.add(c.slice(0, c.length - k).join(''));
        }
      }
    }
  }
  const filtered = new Set<string>();
  for (const k of out) {
    if (k.length >= 5) filtered.add(k);
  }
  return filtered;
}

export function keysOf(name: string): Set<string> {
  const s = new Set<string>();
  const b = baseKey(name);
  const l = looseKey(name);
  if (b) s.add(b);
  if (l) s.add(l);
  return s;
}

export function collKey(name: string): string {
  return norm(name).replace(/^the/, '');
}

/**
 * Splits multi-platform strings regardless of delimiter ('/', '+', ',').
 * Fixes the v8 bug where 'PS4/PS5' wasn't split on '/'.
 */
export function splitPlatforms(raw: string): string[] {
  return str(raw)
    .split(/[/+,|]+/)
    .map((p) => p.trim().toUpperCase())
    .filter(Boolean);
}

export function normalizeRegion(code: string): string {
  const u = str(code).toUpperCase();
  return REGION_FIX[u] ?? u;
}

export function regionFromUrl(url: string, fallback = ''): string {
  const m = /\/([a-z]{2})-([a-z]{2})\//i.exec(str(url));
  return m ? normalizeRegion(m[2]!) : fallback;
}

export function regionFromLocale(loc: string): string {
  const m = /([a-z]{2})[-_]([a-z]{2})/i.exec(str(loc));
  return m ? normalizeRegion(m[2]!) : '';
}

export function linkForRegion(url: string, region: string): string {
  const loc = REGION_LOCALE[normalizeRegion(region)];
  if (!loc || !url) return url;
  return url.replace(/\/[a-z]{2}-[a-z]{2}\//i, `/${loc}/`);
}

export function platformFromId(tid: string): string {
  const u = str(tid).toUpperCase();
  if (u.startsWith('PPSA')) return 'PS5';
  if (u.startsWith('CUSA')) return 'PS4';
  if (u.startsWith('NPUB') || u.startsWith('NPEB') || u.startsWith('BLUS') || u.startsWith('BLES')) return 'PS3';
  if (u.startsWith('PCSE') || u.startsWith('PCSB')) return 'PS VITA';
  return '';
}

export function titleNumber(tid: string): number | null {
  const m = /^(?:CUSA|PPSA)(\d+)/i.exec(str(tid));
  return m ? parseInt(m[1]!, 10) : null;
}

export function acctLabel(region: string, account: string): string {
  const r = normalizeRegion(region);
  const a = str(account);
  return a ? `${r} · ${a}` : r;
}

export function isOnlineId(a: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_-]{1,15}$/.test(str(a));
}

export function parseOrderId(v: unknown): string {
  const t = str(v);
  if (/^[\d.]+e\+\d+$/i.test(t)) {
    return String(Math.round(Number(t)));
  }
  return t;
}

export function inferDayFirst(values: string[], locale = ''): boolean {
  let dFirst = false;
  let mFirst = false;
  for (const v of values) {
    const m = /^\s*(\d{1,2})[/.-](\d{1,2})[/.-]\d{4}/.exec(str(v));
    if (m) {
      const a = parseInt(m[1]!, 10);
      const b = parseInt(m[2]!, 10);
      if (a > 12) dFirst = true;
      if (b > 12) mFirst = true;
    }
  }
  if (dFirst && !mFirst) return true;
  if (mFirst && !dFirst) return false;
  return !str(locale).toLowerCase().startsWith('en-us');
}

export function parseDate(raw: unknown, dayFirst = true): string {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString().slice(0, 10);
  }
  const t = str(raw);
  if (!t) return '';
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;

  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/.exec(t);
  if (dmy) {
    const a = parseInt(dmy[1]!, 10);
    const b = parseInt(dmy[2]!, 10);
    const y = parseInt(dmy[3]!, 10);
    const day = dayFirst ? a : b;
    const month = dayFirst ? b : a;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${String(y).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  const parsed = Date.parse(t);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toISOString().slice(0, 10);
  }
  return '';
}

export function parseAmount(raw: unknown): [string, number | null] {
  const t = str(raw).replace(/\u00a0/g, ' ');
  if (!t) return ['', null];
  const sym = t.replace(/[\d\s.,\-+()\u2212]/g, '').trim();
  const cur = ISO_CURRENCY[sym] ?? ISO_CURRENCY[sym.toUpperCase()] ?? sym.toUpperCase();

  let num = t.replace(/[^\d.,]/g, '');
  if (!num) return [cur, null];

  if (num.includes(',') && num.includes('.')) {
    const dec = num.lastIndexOf(',') > num.lastIndexOf('.') ? ',' : '.';
    num = num.replace(dec === ',' ? /\./g : /,/g, '').replace(dec, '.');
  } else if (num.includes(',')) {
    const idx = num.lastIndexOf(',');
    const head = num.slice(0, idx);
    const tail = num.slice(idx + 1);
    num = tail.length === 1 || tail.length === 2 ? `${head.replace(/,/g, '')}.${tail}` : num.replace(/,/g, '');
  }

  let val = Number.parseFloat(num);
  if (Number.isNaN(val)) return [cur, null];
  if (/^[(\-\u2212]/.test(t.trim())) val = -val;
  return [cur, val];
}

export function txRegion(cur: string, csvRegion: string): string {
  if (STRONG_CURRENCIES.has(cur)) return CURRENCY_REGION[cur] ?? csvRegion;
  return normalizeRegion(csvRegion) || CURRENCY_REGION[cur] || '';
}

/**
 * Python difflib.SequenceMatcher-style similarity ratio (2 * M / T)
 * using longest common contiguous matching blocks recursively.
 */
export function similarityRatio(aRaw: string, bRaw: string): number {
  const a = aRaw;
  const b = bRaw;
  if (!a || !b) return 0;
  if (a === b) return 1;

  function matchedChars(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
    let bestLen = 0;
    let bestA = aStart;
    let bestB = bStart;
    const prev = new Int32Array(bEnd - bStart + 1);
    const curr = new Int32Array(bEnd - bStart + 1);

    for (let i = aStart; i < aEnd; i++) {
      const ca = a.charCodeAt(i);
      for (let j = bStart; j < bEnd; j++) {
        const idx = j - bStart + 1;
        if (ca === b.charCodeAt(j)) {
          const v = prev[idx - 1]! + 1;
          curr[idx] = v;
          if (v > bestLen) {
            bestLen = v;
            bestA = i - v + 1;
            bestB = j - v + 1;
          }
        } else {
          curr[idx] = 0;
        }
      }
      prev.set(curr);
      curr.fill(0);
    }

    if (bestLen === 0) return 0;
    let total = bestLen;
    if (bestA > aStart && bestB > bStart) {
      total += matchedChars(aStart, bestA, bStart, bestB);
    }
    if (bestA + bestLen < aEnd && bestB + bestLen < bEnd) {
      total += matchedChars(bestA + bestLen, aEnd, bestB + bestLen, bEnd);
    }
    return total;
  }

  const m = matchedChars(0, a.length, 0, b.length);
  return (2 * m) / (a.length + b.length);
}

export function formatMoney(amount: number | null | undefined, currency: string): string {
  if (amount === null || amount === undefined || Number.isNaN(amount)) return '—';
  const sym = CURRENCY_SYMBOL[currency] ?? `${currency} `;
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(amount).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${sign}${sym}${abs}`;
}
