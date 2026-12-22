import ExcelJS from 'exceljs';
import {
  ALL_TYPES,
  type ChangeLogEntry,
  type EditionRecord,
  type ItemType,
  type PlayStatus,
  type Priority,
  type ScanLogEntry,
  type TransactionRecord,
  type UserGameMeta,
} from './types.js';
import { redactPii, str } from './redact.js';
import {
  ISO_CURRENCY,
  linkForRegion,
  norm,
  normalizeRegion,
  parseDate,
  parseOrderId,
  txRegion,
} from './normalize.js';
import { classifyLibrary } from './classify.js';
export { buildWorkbookBuffer, type BuildWorkbookOptions, type WorkbookMode } from './workbook.js';

export interface ImportedWorkbookData {
  baseCurrency: string;
  editions: EditionRecord[];
  transactions: TransactionRecord[];
  legacyTransactions: TransactionRecord[];
  scans: ScanLogEntry[];
  changes: ChangeLogEntry[];
  userMeta: Record<string, UserGameMeta>;
}

function truthy(v: unknown): boolean {
  return ['true', '1', '1.0', 'yes', 'y'].includes(str(v).toLowerCase());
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

/**
 * Imports a previous .xlsx workbook (created by either v8 Python or v9 TypeScript)
 * preserving personal Status, Priority, Rating, Notes, Trophies, scans, and change logs.
 */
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
  if (libSheet && !['Played?', 'Status', 'Played'].some((h) => libSheet!.headers.includes(h))) {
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
