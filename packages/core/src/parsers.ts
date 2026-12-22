import {
  PURCHASED_TAB,
  type LibraryScanRow,
  type TransactionScanRow,
  type TrophyEntry,
} from './types.js';
import { redactPii, safeCellText, str } from './redact.js';
import {
  normalizeRegion,
  parseAmount,
  platformFromId,
  regionFromUrl,
} from './normalize.js';

/**
 * RFC 4180 CSV parser with UTF-8 BOM handling.
 */
export function parseCsv(text: string): Record<string, string>[] {
  const clean = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(field);
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell !== '')) rows.push(row);
  }
  if (rows.length === 0) return [];
  const headers = rows[0]!.map((h) => h.trim());
  const out: Record<string, string>[] = [];
  for (let r = 1; r < rows.length; r++) {
    const vals = rows[r]!;
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const h = headers[c];
      if (h) obj[h] = vals[c] ?? '';
    }
    out.push(obj);
  }
  return out;
}

export function toCsv(columns: Array<[string, string]>, rows: Record<string, unknown>[]): string {
  const escCell = (v: unknown): string => {
    const raw = v === undefined || v === null ? '' : String(v);
    const safe = safeCellText(raw);
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const header = columns.map(([label]) => escCell(label)).join(',');
  const body = rows.map((r) => columns.map(([, key]) => escCell(r[key])).join(','));
  return [header, ...body].join('\r\n');
}

function colGetter(row: Record<string, string>): (...keys: string[]) => string {
  const low: Record<string, string> = {};
  for (const [k, v] of Object.entries(row)) {
    low[k.toLowerCase().replace(/[\s_]+/g, '')] = v;
  }
  return (...keys: string[]) => {
    for (const k of keys) {
      if (k in low) return str(low[k]);
    }
    return '';
  };
}

export function detectCsvKind(
  filename: string,
  csvText: string,
): 'library' | 'transactions' | 'trophies' | 'override' | 'unknown' {
  const base = filename.split(/[/\\]/).pop()?.toLowerCase() ?? '';
  if (
    [
      'collections.csv',
      'type_overrides.csv',
      'aliases.csv',
      'trophy_aliases.csv',
      'igdb_overrides.csv',
    ].includes(base)
  ) {
    return 'override';
  }
  if (base.includes('transaction')) return 'transactions';
  if (base.includes('troph')) return 'trophies';

  const firstLine = csvText.replace(/^\uFEFF/, '').split(/\r?\n/)[0]?.toLowerCase() ?? '';
  if (firstLine.includes('orderid') || (firstLine.includes('amount') && firstLine.includes('date'))) {
    return 'transactions';
  }
  if (firstLine.includes('platinum') || firstLine.includes('progress') || firstLine.includes('completion')) {
    return 'trophies';
  }
  if (firstLine.includes('titleid') || firstLine.includes('productid') || firstLine.includes('storeurl')) {
    return 'library';
  }
  return 'unknown';
}

export function parseLibraryCsv(csvText: string): LibraryScanRow[] {
  const records = parseCsv(csvText);
  const today = new Date().toISOString().slice(0, 10);
  const out: LibraryScanRow[] = [];

  for (const row of records) {
    const g = colGetter(row);
    const name = g('name', 'title', 'titlename').replace(/\u00a0/g, ' ').trim();
    if (!name) continue;
    const titleId = g('titleid');
    const storeUrl = g('storeurl', 'url');
    const platform = g('platform') || platformFromId(titleId);
    const region = normalizeRegion(g('region')) || regionFromUrl(storeUrl, 'UNKNOWN');
    out.push({
      name,
      platform,
      titleId,
      productId: g('productid'),
      conceptId: g('conceptid'),
      subscription: g('subscription') || 'NONE',
      storeUrl,
      image: g('image', 'imageurl'),
      region,
      account: g('account'),
      locale: g('locale'),
      tab: g('tab') || PURCHASED_TAB,
      reportedTotal: g('reportedtotal'),
      scannedAt: g('scannedat') || today,
    });
  }
  return out;
}

export function parseTransactionsCsv(csvText: string): TransactionScanRow[] {
  const records = parseCsv(csvText);
  const out: TransactionScanRow[] = [];
  for (const row of records) {
    const g = colGetter(row);
    const name = g('name');
    const dateRaw = g('date');
    const amountRaw = g('amount');
    if (!name && !dateRaw && !amountRaw) continue;
    out.push({
      dateRaw,
      name,
      amountRaw,
      orderId: g('orderid'),
      locale: g('locale'),
      region: normalizeRegion(g('region')),
      account: g('account'),
      details: redactPii(g('details')),
      scannedAt: g('scannedat'),
    });
  }
  return out;
}

function truthy(v: unknown): boolean {
  return ['true', '1', '1.0', 'yes', 'y'].includes(str(v).toLowerCase());
}

export function parseTrophyCsv(csvText: string): TrophyEntry[] {
  const records = parseCsv(csvText);
  const out: TrophyEntry[] = [];
  for (const row of records) {
    const g = colGetter(row);
    const label = g('name', 'game', 'title', 'gamename', 'gametitle');
    if (!label) continue;
    const progRaw = g('progress', 'completion', 'percent', 'percentage', 'complete');
    const m = /[\d.]+/.exec(progRaw);
    const platRaw = g('platinum', 'platinumearned', 'hasplatinum', 'plat');
    out.push({
      label,
      progress: m ? Number.parseFloat(m[0]!) : null,
      platinum: truthy(platRaw),
    });
  }
  return out;
}

/**
 * Parses a saved PSNProfiles HTML profile page using native browser DOMParser
 * when available, or a deterministic HTML regex fallback in non-DOM environments.
 */
export function parsePsnpHtml(html: string): TrophyEntry[] {
  const out: TrophyEntry[] = [];
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const rows = doc.querySelectorAll('#gamesTable tr');
    rows.forEach((tr) => {
      const a = tr.querySelector('a.title');
      if (!a) return;
      const label = (a.textContent ?? '').trim();
      if (!label || /^show \d+ more/i.test(label)) return;
      const pg = tr.querySelector('.progress-bar span');
      const m = pg ? /[\d.]+/.exec(pg.textContent ?? '') : null;
      const platinum =
        tr.querySelector('img.platinum-18.earned, .icon-sprite.platinum-18.earned') !== null;
      out.push({
        label,
        progress: m ? Number.parseFloat(m[0]!) : null,
        platinum,
      });
    });
    return out;
  }

  const tableMatch = /<table[^>]*id=["']gamesTable["'][^>]*>([\s\S]*?)<\/table>/i.exec(html);
  const scope = tableMatch ? tableMatch[1]! : html;
  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let trMatch: RegExpExecArray | null;
  while ((trMatch = trRe.exec(scope)) !== null) {
    const rowHtml = trMatch[1]!;
    const titleMatch = /<a[^>]*class=["'][^"']*\btitle\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i.exec(rowHtml);
    if (!titleMatch) continue;
    const label = titleMatch[1]!.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!label || /^show \d+ more/i.test(label)) continue;
    const progMatch = /class=["'][^"']*progress-bar[^"']*["'][\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/i.exec(
      rowHtml,
    );
    const numMatch = progMatch ? /[\d.]+/.exec(progMatch[1]!) : null;
    const platinum = /platinum-18[^"']*earned|earned[^"']*platinum-18/i.test(rowHtml);
    out.push({
      label,
      progress: numMatch ? Number.parseFloat(numMatch[0]!) : null,
      platinum,
    });
  }
  return out;
}

// ---- Order breakdown ("Details") parser ------------------------------------------------
const PRICE_RE =
  /^[+\-\u2212]?\s*[^\d\s]{0,4}\s?\d[\d.,]*\s?(?:TL|\u20ba|GBP|USD|EUR|CAD|AUD|JPY|BRL|PLN|CHF|HKD|KRW|INR|kr|zł)?$/i;
const STOP_RE =
  /^(discount|total\b|subtotal\b|tax\b|wallet balance\b|payment method\b|charge\b|request refund\b|refund\b)/i;
const LABELS_RE =
  /^(date|amount|description|type|account|order( number| date)?|transaction( id| amount| date)?|total|subtotal|discount|payment( method)?|items?|price|quantity|qty|details?|refund|request refund)\b/i;

export function parseOrderDetails(
  raw: string,
  orderAmount: number | null,
): Array<[string, number]> {
  const toks = redactPii(raw)
    .replace(/\|/g, '\n')
    .split(/\r?\n/)
    .map((x) => x.replace(/\u00a0/g, ' ').trim())
    .filter(Boolean);

  const detIdx = toks.findIndex((x) => x.toUpperCase() === 'DETAILS');
  const sub = detIdx >= 0 ? toks.slice(detIdx + 1) : toks;
  const items: Array<[string, number]> = [];
  let disc = 0;

  let i = 0;
  while (i < sub.length) {
    const tok = sub[i]!;
    if (STOP_RE.test(tok)) {
      if (/^discount/i.test(tok) && i + 1 < sub.length && PRICE_RE.test(sub[i + 1]!)) {
        disc = Math.abs(parseAmount(sub[i + 1]!)[1] ?? 0);
      }
      break;
    }
    if (
      i + 1 < sub.length &&
      PRICE_RE.test(sub[i + 1]!) &&
      !PRICE_RE.test(tok) &&
      !LABELS_RE.test(tok)
    ) {
      const val = parseAmount(sub[i + 1]!)[1];
      if (val !== null && val >= 0) {
        items.push([tok, val]);
        i += 2;
        continue;
      }
    }
    i += 1;
  }

  if (items.length === 0 || orderAmount === null) return [];
  const total = items.reduce((acc, [, v]) => acc + v, 0);
  const amt = Math.abs(orderAmount);
  if (Math.abs(total - amt) < 0.05) return items;
  if (disc > 0 && Math.abs(total - disc - amt) < 0.05 && total > 0) {
    return items.map(([n, v]) => [n, (v * amt) / total]);
  }
  return [];
}
