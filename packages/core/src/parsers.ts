import ExcelJS from 'exceljs';
import {
  ALL_TYPES,
  PURCHASED_TAB,
  type ChangeLogEntry,
  type EditionRecord,
  type ItemType,
  type LibraryScanRow,
  type PlayStatus,
  type Priority,
  type ScanLogEntry,
  type TransactionRecord,
  type TransactionScanRow,
  type TrophyEntry,
  type UserGameMeta,
} from './types.js';
import { redactPii, safeCellText, str } from './redact.js';
import {
  ISO_CURRENCY,
  linkForRegion,
  norm,
  normalizeRegion,
  parseAmount,
  parseDate,
  parseOrderId,
  platformFromId,
  regionFromUrl,
  txRegion,
} from './normalize.js';
import { classifyLibrary } from './classify.js';

/**
 * RFC 4180 CSV parser with UTF-8 BOM handling and auto-delimiter detection for override files.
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

  // Fallback parser for Node / headless tests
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

/**
 * Extracts itemized prices from the DETAILS section of an expanded order.
 * Handles both net item prices and list-price + discount pro-rating.
 */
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

// ---- Previous .xlsx workbook importer (supports v8 Python & v9 TypeScript workbooks) ----

export interface ImportedWorkbookData {
  baseCurrency: string;
  editions: EditionRecord[];
  transactions: TransactionRecord[];
  legacyTransactions: TransactionRecord[];
  scans: ScanLogEntry[];
  changes: ChangeLogEntry[];
  userMeta: Record<string, UserGameMeta>;
}

function unwrapExcelVal(val: ExcelJS.CellValue): unknown {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    if (val instanceof Date) return val;
    if ('result' in val && val.result !== undefined) return val.result;
    if ('text' in val && typeof val.text === 'string') return val.text;
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((r) => r.text).join('');
    }
    if ('hyperlink' in val && typeof val.hyperlink === 'string') return val.hyperlink;
  }
  return val;
}

function findSheetByHeaders(
  wb: ExcelJS.Workbook,
  must: string[],
  forbid: string[] = [],
): { ws: ExcelJS.Worksheet; headers: string[] } | null {
  for (const ws of wb.worksheets) {
    if (ws.rowCount === 0) continue;
    const row1 = ws.getRow(1);
    const headers: string[] = [];
    for (let c = 1; c <= row1.cellCount; c++) {
      headers.push(str(unwrapExcelVal(row1.getCell(c).value)));
    }
    const hasAll = must.every((m) => headers.includes(m));
    const hasForbidden = forbid.some((f) => headers.includes(f));
    if (hasAll && !hasForbidden) return { ws, headers };
  }
  return null;
}

function sheetRows(ws: ExcelJS.Worksheet, headers: string[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const rec: Record<string, unknown> = {};
    let anyVal = false;
    for (let c = 0; c < headers.length; c++) {
      const h = headers[c];
      if (!h) continue;
      const v = unwrapExcelVal(row.getCell(c + 1).value);
      rec[h] = v;
      if (str(v)) anyVal = true;
    }
    if (anyVal) out.push(rec);
  }
  return out;
}

function flt(v: unknown): number | null {
  const t = str(v);
  if (!t) return null;
  const n = Number(t);
  return Number.isNaN(n) ? null : n;
}

function asItemType(v: unknown, fallbackName: string): ItemType {
  const t = str(v) as ItemType;
  return (ALL_TYPES as readonly string[]).includes(t) ? t : classifyLibrary(fallbackName);
}

export async function importPreviousWorkbook(buffer: ArrayBuffer | Uint8Array): Promise<ImportedWorkbookData> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);

  const out: ImportedWorkbookData = {
    baseCurrency: '',
    editions: [],
    transactions: [],
    legacyTransactions: [],
    scans: [],
    changes: [],
    userMeta: {},
  };

  const stSheet = findSheetByHeaders(wb, ['Setting', 'Value']);
  if (stSheet) {
    for (const d of sheetRows(stSheet.ws, stSheet.headers)) {
      if (str(d['Setting']).toLowerCase().startsWith('base currency')) {
        out.baseCurrency = str(d['Value']).toUpperCase();
      }
    }
  }

  const edSheet = findSheetByHeaders(wb, ['Title ID', 'Product ID', 'First seen']);
  let libSheet = findSheetByHeaders(wb, ['Name'], ['Title ID']);
  if (
    libSheet &&
    !['Played?', 'Status', 'Played'].some((h) => libSheet!.headers.includes(h))
  ) {
    libSheet = null;
  }

  if (libSheet) {
    for (const d of sheetRows(libSheet.ws, libSheet.headers)) {
      const nm = str(d['Name']);
      if (!nm) continue;
      const u: UserGameMeta = {};
      const stVal = str(d['Status']) as PlayStatus;
      if (stVal) u.status = stVal;
      const priVal = str(d['Priority']) as Priority;
      if (priVal) u.priority = priVal;
      if (str(d['Notes'])) u.notes = str(d['Notes']);
      if (str(d['Platinum']).toLowerCase() === 'yes') u.platinum = true;
      const trophy = flt(d['Trophy %']);
      if (trophy !== null) u.trophy = trophy;
      const ratingCol = libSheet.headers.find((h) => h.startsWith('Rating'));
      if (ratingCol) {
        const rat = flt(d[ratingCol]);
        if (rat !== null) u.rating = rat;
      }
      if (truthy(d["Platinum'd?"])) u.platinum = true;
      if (truthy(d['Completed?']) || truthy(d["Platinum'd?"])) {
        u.status ??= 'Finished';
      } else if (truthy(d['Played?'])) {
        u.status ??= 'Playing';
      }
      if (Object.keys(u).length > 0) {
        out.userMeta[norm(nm)] = u;
      }
      if (!edSheet) {
        const sub = str(d['Subscription']);
        const auto = classifyLibrary(nm);
        out.editions.push({
          region: normalizeRegion(str(d['Region'])) || 'UNKNOWN',
          account: '',
          platform: str(d['Platform']),
          name: nm,
          type: auto,
          titleId: '',
          productId: '',
          conceptId: '',
          accessTile: sub.toUpperCase() === 'PS_PLUS' ? 'PS_PLUS' : 'NONE',
          storeLink: '',
          imageUrl: str(d['Image']) || str(d['Image URL']),
          firstSeen: 'legacy',
          lastSeen: 'legacy',
          status: 'Present',
          autoType: auto,
        });
      }
    }
  }

  if (edSheet) {
    for (const d of sheetRows(edSheet.ws, edSheet.headers)) {
      const name = str(d['Name']);
      if (!name) continue;
      const type = asItemType(d['Type'], name);
      const autoType = asItemType(d['Auto type'], name);
      const base: EditionRecord = {
        region: normalizeRegion(str(d['Region'])),
        account: str(d['Account']),
        platform: str(d['Platform']),
        name,
        type,
        titleId: str(d['Title ID']),
        productId: str(d['Product ID']),
        conceptId: str(d['Concept ID']),
        accessTile: str(d['Access (tile)']) || 'NONE',
        storeLink: str(d['Store link']),
        imageUrl: str(d['Image URL']),
        firstSeen: parseDate(d['First seen']) || str(d['First seen']),
        lastSeen: parseDate(d['Last seen']) || str(d['Last seen']),
        status: str(d['Status']) === 'Missing' ? 'Missing' : 'Present',
        autoType,
      };
      if (edSheet.headers.includes('Regions')) {
        const present = str(d['Regions'])
          .split(',')
          .map((r) => normalizeRegion(r))
          .filter(Boolean);
        const missing = str(d['Missing from'])
          .split(',')
          .map((r) => normalizeRegion(r))
          .filter(Boolean);
        const accts: Record<string, string[]> = {};
        for (const part of str(d['Accounts'])
          .split(';')
          .map((p) => p.trim())
          .filter(Boolean)) {
          const colon = part.indexOf(':');
          const rg = normalizeRegion(colon >= 0 ? part.slice(0, colon) : part);
          const an = colon >= 0 ? part.slice(colon + 1).trim() : '';
          (accts[rg] ??= []).push(an);
        }
        for (const reg of [...present, ...missing]) {
          for (const an of accts[reg] ?? ['']) {
            out.editions.push({
              ...base,
              region: reg,
              account: an,
              status: present.includes(reg) ? 'Present' : 'Missing',
              storeLink: linkForRegion(base.storeLink, reg),
            });
          }
        }
      } else {
        out.editions.push(base);
      }
    }
  }

  const txSheet = findSheetByHeaders(wb, ['Date', 'Name', 'Order ID', 'Category']);
  if (txSheet) {
    const amtCol = txSheet.headers.includes('Amount (original)') ? 'Amount (original)' : 'Amount';
    for (const d of sheetRows(txSheet.ws, txSheet.headers)) {
      const rawCur = str(d['Currency']);
      const cur = ISO_CURRENCY[rawCur] ?? rawCur.toUpperCase();
      out.transactions.push({
        date: parseDate(d['Date']),
        name: str(d['Name']),
        amount: flt(d[amtCol]),
        currency: cur,
        orderId: parseOrderId(d['Order ID']),
        region: txRegion(cur, str(d['Region'])),
        account: str(d['Account']),
        details: redactPii(d['Details (raw, redacted)'] ?? d['Details (raw)']),
      });
    }
  }

  const oldTxSheet = findSheetByHeaders(wb, ['Name', 'Amount', 'Currency', 'Subscription']);
  if (oldTxSheet) {
    for (const d of sheetRows(oldTxSheet.ws, oldTxSheet.headers)) {
      const name = str(d['Name']);
      if (!name || name === 'Name') continue;
      const rawCur = str(d['Currency']);
      out.legacyTransactions.push({
        date: '',
        name,
        amount: flt(d['Amount']),
        currency: ISO_CURRENCY[rawCur] ?? rawCur.toUpperCase(),
        orderId: '',
        region: '',
        account: '',
        details: '',
      });
    }
  }

  const scSheet = findSheetByHeaders(wb, ['Scan date', 'Region', 'Complete?']);
  if (scSheet) {
    for (const d of sheetRows(scSheet.ws, scSheet.headers)) {
      out.scans.push({
        scanDate: parseDate(d['Scan date']) || str(d['Scan date']),
        region: normalizeRegion(str(d['Region'])),
        account: str(d['Account']),
        tab: str(d['Tab']),
        rowsCaptured: Number(d['Rows captured']) || 0,
        reportedTotal: str(d['Reported total']),
        complete: str(d['Complete?']).toLowerCase() === 'yes' ? 'Yes' : 'No',
        sourceFile: str(d['Source file']),
      });
    }
  }

  const chSheet = findSheetByHeaders(wb, ['Run date', 'Change', 'Name']);
  if (chSheet) {
    for (const d of sheetRows(chSheet.ws, chSheet.headers)) {
      out.changes.push({
        runDate: parseDate(d['Run date']) || str(d['Run date']),
        change: (str(d['Change']) || 'Added') as ChangeLogEntry['change'],
        name: str(d['Name']),
        platform: str(d['Platform']),
        region: normalizeRegion(str(d['Region'])),
        account: str(d['Account']),
        access: str(d['Access']),
        titleId: str(d['Title ID']),
      });
    }
  }

  return out;
}
