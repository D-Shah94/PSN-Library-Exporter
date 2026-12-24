import ExcelJS from 'exceljs';
import {
  ALL_TYPES,
  PRIORITIES,
  STATUSES,
  type PersistedWorkspace,
  type ReconcileResult,
} from './types.js';
import { acctLabel, CURRENCY_SYMBOL, REGION_CURRENCY } from './normalize.js';
import { collectNeededFxPairs, lookupFxRate } from './fx.js';
import { escapeFormulaString, redactPii, safeCellText } from './redact.js';
import { txDedupeKey } from './reconcile.js';

export type WorkbookMode = 'universal' | 'google-sheets';

export interface BuildWorkbookOptions {
  /**
   * 'universal' (default): embeds fetched ECB historical FX rates as numbers and avoids
   * Google-Sheets-only functions so the workbook opens cleanly in Excel, Numbers, LibreOffice, and Sheets.
   * 'google-sheets': uses GOOGLEFINANCE(...) and IMAGE(url, 1) live formulas.
   */
  mode?: WorkbookMode;
}

// ---- Unified PlayStation-Inspired Spreadsheet Design System ---------------------------
const FONT_FAMILY = 'Calibri';

const COLOR = {
  navy: 'FF0B1E3A',
  sectionBg: 'FF16325C',
  cobalt: 'FF0057D9',
  kpiBg: 'FFEEF4FB',
  kpiBorder: 'FFC5D8F2',
  zebra: 'FFF7FAFD',
  white: 'FFFFFFFF',
  borderLight: 'FFD8E2EF',
  borderMed: 'FF9FB4CE',
  textDark: 'FF0F172A',
  textMuted: 'FF475569',
  totalBg: 'FFE7EFFA',
  inputYellow: 'FFFFF7D6',
  okBg: 'FFD9F5E5',
  okText: 'FF116538',
  warnBg: 'FFFEF3C7',
  warnText: 'FF92400E',
  errBg: 'FFFEE2E2',
  errText: 'FF991B1B',
  infoBg: 'FFDBEAFE',
  infoText: 'FF1E40AF',
  goldBg: 'FFFEF08A',
  goldText: 'FF854D0E',
  slateBg: 'FFF1F5F9',
  slateText: 'FF334155',
} as const;

const TAB_COLORS = {
  summary: 'FF0B1E3A',
  library: 'FF0057D9',
  finance: 'FF137A43',
  review: 'FFD97706',
  reference: 'FF64748B',
} as const;

const HEAD_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: COLOR.navy },
};

const SECTION_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: COLOR.sectionBg },
};

const ZEBRA_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: COLOR.zebra },
};

const TOTAL_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: COLOR.totalBg },
};

const KPI_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: COLOR.kpiBg },
};

const HEAD_FONT: Partial<ExcelJS.Font> = {
  name: FONT_FAMILY,
  size: 10,
  bold: true,
  color: { argb: COLOR.white },
};

const BODY_FONT: Partial<ExcelJS.Font> = {
  name: FONT_FAMILY,
  size: 10,
  color: { argb: COLOR.textDark },
};

const LINK_FONT: Partial<ExcelJS.Font> = {
  name: FONT_FAMILY,
  size: 10,
  color: { argb: COLOR.cobalt },
  underline: true,
};

const CELL_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: COLOR.borderLight } },
  bottom: { style: 'thin', color: { argb: COLOR.borderLight } },
  left: { style: 'thin', color: { argb: COLOR.borderLight } },
  right: { style: 'thin', color: { argb: COLOR.borderLight } },
};

const HEADER_BORDER: Partial<ExcelJS.Borders> = {
  bottom: { style: 'medium', color: { argb: COLOR.cobalt } },
  right: { style: 'thin', color: { argb: 'FF1E3A5F' } },
};

const TOTAL_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: COLOR.navy } },
  bottom: { style: 'double', color: { argb: COLOR.navy } },
  left: { style: 'thin', color: { argb: COLOR.borderLight } },
  right: { style: 'thin', color: { argb: COLOR.borderLight } },
};

type HAlign = 'left' | 'center' | 'right';

function colLetter(n: number): string {
  let s = '';
  let x = n;
  while (x > 0) {
    const r = (x - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    x = Math.floor((x - 1) / 26);
  }
  return s;
}

function asExcelDate(iso: string): Date | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!));
}

function styleDataTable(
  ws: ExcelJS.Worksheet,
  widths: number[],
  opts: {
    freeze?: { xSplit?: number; ySplit?: number };
    alignments?: Record<number, HAlign>;
    wrapCols?: number[];
    rowHeight?: number;
    dataRowCount?: number;
    startCol?: number;
    endCol?: number;
    tabColor?: string;
    skipViewReset?: boolean;
  } = {},
) {
  const startCol = opts.startCol ?? 1;
  const endCol = opts.endCol ?? widths.length;
  const wrapSet = new Set(opts.wrapCols ?? []);

  if (opts.tabColor) {
    ws.properties.tabColor = { argb: opts.tabColor };
  }

  const row1 = ws.getRow(1);
  row1.height = 30;
  for (let c = startCol; c <= endCol; c++) {
    const cell = row1.getCell(c);
    cell.font = HEAD_FONT;
    cell.fill = HEAD_FILL;
    cell.border = HEADER_BORDER;
    const align = opts.alignments?.[c] ?? 'left';
    cell.alignment = { horizontal: align, vertical: 'middle', wrapText: true };
  }

  widths.forEach((w, i) => {
    ws.getColumn(i + 1).width = w;
  });

  const lastRow = opts.dataRowCount !== undefined ? opts.dataRowCount + 1 : ws.rowCount;
  for (let r = 2; r <= lastRow; r++) {
    const row = ws.getRow(r);
    if (opts.rowHeight && !row.height) row.height = opts.rowHeight;
    else if (!row.height) row.height = 21;
    const isZebra = r % 2 === 1;
    for (let c = startCol; c <= endCol; c++) {
      const cell = row.getCell(c);
      if (!cell.font || !cell.font.name) {
        cell.font = { ...BODY_FONT, ...(cell.font ?? {}) };
      }
      if (isZebra && (!cell.fill || cell.fill.type !== 'pattern')) {
        cell.fill = ZEBRA_FILL;
      }
      cell.border = CELL_BORDER;
      const align = opts.alignments?.[c] ?? 'left';
      cell.alignment = {
        horizontal: align,
        vertical: 'middle',
        wrapText: wrapSet.has(c),
      };
    }
  }

  if (!opts.skipViewReset) {
    ws.views = [
      {
        state: 'frozen',
        xSplit: opts.freeze?.xSplit ?? 0,
        ySplit: opts.freeze?.ySplit ?? 1,
        showGridLines: true,
      },
    ];
  }

  ws.pageSetup = {
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    printTitlesRow: '1:1',
  };
}

/**
 * Generates a formatted, print-ready multi-sheet Excel workbook (.xlsx) as a Uint8Array
 * (works in both browser & Node, and round-trips cleanly with importPreviousWorkbook).
 */
export async function buildWorkbookBuffer(
  wsState: PersistedWorkspace,
  result: ReconcileResult,
  options: BuildWorkbookOptions = {},
): Promise<Uint8Array> {
  const mode: WorkbookMode = options.mode ?? 'universal';
  const today = new Date().toISOString().slice(0, 10);
  const base = result.baseCurrency;
  const sym = CURRENCY_SYMBOL[base] ?? `${base} `;
  const moneyFmt = `"${sym.replace(/"/g, '')}"#,##0.00`;

  const wb = new ExcelJS.Workbook();
  wb.creator = 'PSN Library Exporter (PSNLX)';
  wb.created = new Date();
  wb.modified = new Date();

  const sm = wb.addWorksheet('Summary', { properties: { tabColor: { argb: TAB_COLORS.summary } } });
  const libWs = wb.addWorksheet('Library', { properties: { tabColor: { argb: TAB_COLORS.library } } });
  const txWs = wb.addWorksheet('Transactions', { properties: { tabColor: { argb: TAB_COLORS.finance } } });
  const fxWs = wb.addWorksheet('FX', { properties: { tabColor: { argb: TAB_COLORS.reference } } });
  const edWs = wb.addWorksheet('Editions', { properties: { tabColor: { argb: TAB_COLORS.reference } } });
  const rvWs = wb.addWorksheet('Match review', { properties: { tabColor: { argb: TAB_COLORS.review } } });

  // ---- Settings sheet ---------------------------------------------------------------
  const stgWs = wb.addWorksheet('Settings', { properties: { tabColor: { argb: TAB_COLORS.reference } } });
  stgWs.addRow(['Setting', 'Value', 'Notes']);
  stgWs.addRow([
    'Base currency',
    base,
    'All money totals are converted to this currency. Change in the PSNLX dashboard anytime.',
  ]);
  stgWs.addRow([
    'Workbook mode',
    mode,
    mode === 'universal'
      ? 'Offline-ready for Microsoft Excel, Apple Numbers, LibreOffice & Google Sheets'
      : 'Google Sheets live formulas (GOOGLEFINANCE + IMAGE cover artwork)',
  ]);
  stgWs.addRow(['Built on', today, 'Generated locally by PSNLX (zero passwords or credentials transmitted)']);
  stgWs.addRow(['Total games', result.library.length, 'Unique PlayStation games in your Library sheet']);
  stgWs.addRow(['Total transactions', result.transactions.length, 'Captured PlayStation orders and wallet top-ups']);
  styleDataTable(stgWs, [22, 18, 80], {
    alignments: { 1: 'left', 2: 'center', 3: 'left' },
    wrapCols: [3],
    rowHeight: 24,
    dataRowCount: 5,
  });
  for (let r = 2; r <= 6; r++) {
    stgWs.getCell(r, 1).font = { ...BODY_FONT, bold: true };
  }

  // ---- FX sheet ---------------------------------------------------------------------
  const fxPairs = collectNeededFxPairs(result.transactions, base);
  const fxRowLimit = Math.max(fxPairs.length + 10, 500);
  fxWs.addRow([
    'Currency',
    'Date',
    'Key',
    mode === 'google-sheets'
      ? `Rate to ${base} (GOOGLEFINANCE, falls back up to 3 days)`
      : `Rate to ${base} (ECB Historical FX)`,
  ]);
  fxPairs.forEach((p, idx) => {
    const r = idx + 2;
    const rate = lookupFxRate(wsState.fxCache, p.currency, base, p.date);
    let val: ExcelJS.CellValue;
    if (mode === 'google-sheets') {
      const pair = `"CURRENCY:${p.currency}${base}"`;
      const day3 = `INDEX(GOOGLEFINANCE(${pair},"price",B${r}-3),2,2)`;
      const tail = rate !== null ? `IFERROR(${day3},${rate})` : day3;
      val = {
        formula:
          `IFERROR(INDEX(GOOGLEFINANCE(${pair},"price",B${r}-0),2,2),` +
          `IFERROR(INDEX(GOOGLEFINANCE(${pair},"price",B${r}-1),2,2),` +
          `IFERROR(INDEX(GOOGLEFINANCE(${pair},"price",B${r}-2),2,2),${tail})))`,
        result: rate ?? undefined,
      };
    } else {
      val = rate !== null ? rate : 'FX?';
    }
    const row = fxWs.addRow([p.currency, asExcelDate(p.date), `${p.currency}|${p.date}`, val]);
    row.getCell(2).numFmt = 'yyyy-mm-dd';
    if (typeof val === 'number' || (typeof val === 'object' && val !== null && 'formula' in val)) {
      row.getCell(4).numFmt = '0.000000';
    }
  });
  styleDataTable(fxWs, [12, 13, 20, 44], {
    alignments: { 1: 'center', 2: 'center', 3: 'center', 4: 'right' },
    dataRowCount: fxPairs.length,
  });

  // ---- Transactions sheet -----------------------------------------------------------
  const txHeaders = [
    'Date',
    'Year',
    'Name',
    `Amount (${base})`,
    'Category',
    'Region',
    'Account',
    'Items in order',
    'Item prices (from breakdown)',
    'Matched library games',
    'Order ID',
    'Amount (original)',
    'Currency',
    'Details (raw, redacted)',
  ];
  txWs.addRow(txHeaders);
  const txRowByKey = new Map<string, number>();

  result.transactions.forEach((t, idx) => {
    const r = idx + 2;
    txRowByKey.set(txDedupeKey(t), r);
    const d = asExcelDate(t.date);
    const cur = (t.currency || REGION_CURRENCY[t.region] || base).toUpperCase();
    const rate = cur === base ? 1 : lookupFxRate(wsState.fxCache, cur, base, t.date);
    const computedBase =
      t.amount === null
        ? undefined
        : t.amount === 0
          ? 0
          : rate !== null
            ? Math.round(t.amount * rate * 100) / 100
            : undefined;

    const amtFormula: ExcelJS.CellFormulaValue = {
      formula: `IF(L${r}="","",IF(L${r}=0,0,IF(M${r}="${base}",L${r},IFERROR(L${r}*VLOOKUP(M${r}&"|"&TEXT(A${r},"yyyy-mm-dd"),FX!$C$2:$D$${fxRowLimit},2,FALSE),"FX?"))))`,
      result: computedBase,
    };

    const row = txWs.addRow([
      d,
      d ? d.getUTCFullYear() : null,
      safeCellText(t.name),
      amtFormula,
      t.category ?? '',
      t.region || null,
      t.account || null,
      t.basket && t.items ? safeCellText(t.items.join(' | ')) : null,
      t.breakdown && t.breakdown.length > 0
        ? safeCellText(t.breakdown.map(([n, v]) => `${n}: ${v.toFixed(2)}`).join(' | '))
        : null,
      t.matched && t.matched.length > 0 ? safeCellText(t.matched.join(' | ')) : null,
      t.orderId || null,
      t.amount,
      cur,
      redactPii(t.details) || null,
    ]);
    row.getCell(1).numFmt = 'yyyy-mm-dd';
    row.getCell(2).numFmt = '0';
    row.getCell(4).numFmt = moneyFmt;
    row.getCell(11).numFmt = '@';
    row.getCell(12).numFmt = '#,##0.00';
  });

  styleDataTable(txWs, [12, 7, 46, 15, 19, 8, 16, 36, 36, 36, 19, 14, 9, 24], {
    freeze: { xSplit: 3, ySplit: 1 },
    alignments: {
      1: 'center',
      2: 'center',
      3: 'left',
      4: 'right',
      5: 'center',
      6: 'center',
      7: 'left',
      11: 'center',
      12: 'right',
      13: 'center',
    },
    dataRowCount: result.transactions.length,
  });
  txWs.autoFilter = `A1:${colLetter(txHeaders.length)}${result.transactions.length + 1}`;
  txWs.getColumn(12).hidden = true;
  txWs.getColumn(13).hidden = true;
  txWs.getColumn(14).hidden = true;

  if (result.transactions.length > 0) {
    txWs.addConditionalFormatting({
      ref: `D2:D${result.transactions.length + 1}`,
      rules: [
        {
          type: 'expression',
          priority: 1,
          formulae: ['D2="FX?"'],
          style: {
            fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: COLOR.errBg } },
            font: { bold: true, color: { argb: COLOR.errText } },
          },
        },
      ],
    });
    txWs.addConditionalFormatting({
      ref: `E2:E${result.transactions.length + 1}`,
      rules: [
        {
          type: 'expression',
          priority: 2,
          formulae: ['E2="Subscription"'],
          style: {
            fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: COLOR.goldBg } },
            font: { color: { argb: COLOR.goldText } },
          },
        },
        {
          type: 'expression',
          priority: 3,
          formulae: ['E2="Wallet top-up"'],
          style: {
            fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: COLOR.slateBg } },
            font: { color: { argb: COLOR.slateText } },
          },
        },
      ],
    });
  }

  // ---- Library sheet ----------------------------------------------------------------
  const hasIgdb = result.library.some(
    (g) => g.igdbMatch || g.criticIgdb != null || g.usersIgdb != null || g.igdbUrl,
  );
  const libHeaders = [
    'Artwork',
    'Name',
    'Platforms',
    'Access',
    'Status',
    'Priority',
    'Played',
    'Completed',
    'Trophy %',
    'Platinum',
    'Rating (0-10)',
    'Acquired',
    `Price paid (${base})`,
    'Price basis',
    'Notes',
    'Regions',
    'Store',
    'Image URL',
    ...(hasIgdb
      ? ['Critic (IGDB)', 'Users (IGDB)', 'IGDB type', 'Year', 'IGDB match', 'IGDB']
      : []),
  ];
  libWs.addRow(libHeaders);

  const libCount = result.library.length;
  const libLast = libCount + 500;

  result.library.forEach((g, idx) => {
    const x = idx + 2;
    const txRow = g.priceTxKey ? txRowByKey.get(g.priceTxKey) : undefined;
    const priceCell: ExcelJS.CellValue =
      txRow && g.priceFraction
        ? {
            formula: `IFERROR(Transactions!$D$${txRow}*${g.priceFraction.toFixed(6)},"")`,
            result: g.pricePaidBase ?? undefined,
          }
        : g.pricePaidBase ?? null;

    const artCell: ExcelJS.CellValue =
      mode === 'google-sheets'
        ? { formula: `IF(R${x}="","",IMAGE(R${x},1))` }
        : g.imageUrl
          ? { text: 'Cover', hyperlink: g.imageUrl }
          : null;

    const storeCell: ExcelJS.CellValue = g.storeLink
      ? {
          formula: `HYPERLINK("${escapeFormulaString(g.storeLink)}","Store")`,
          result: 'Store',
        }
      : null;

    const baseRow: ExcelJS.CellValue[] = [
      artCell,
      safeCellText(g.name),
      g.platforms,
      g.access,
      g.status || null,
      g.priority || null,
      {
        formula: `IF(OR(N(I${x})>0,E${x}="Playing",E${x}="Finished",E${x}="Dropped"),"Yes","")`,
        result: g.played ? 'Yes' : '',
      },
      {
        formula: `IF(OR(E${x}="Finished",N(I${x})>=100),"Yes","")`,
        result: g.completed ? 'Yes' : '',
      },
      g.trophyPct,
      g.platinum ? 'Yes' : null,
      g.rating,
      asExcelDate(g.acquired),
      priceCell,
      g.priceBasis || null,
      g.notes ? safeCellText(g.notes) : null,
      g.regions,
      storeCell,
      g.imageUrl || null,
    ];

    if (hasIgdb) {
      baseRow.push(
        g.criticIgdb ?? null,
        g.usersIgdb ?? null,
        g.igdbType || null,
        g.year ?? null,
        g.igdbMatch || null,
        g.igdbUrl
          ? {
              formula: `HYPERLINK("${escapeFormulaString(g.igdbUrl)}","IGDB")`,
              result: 'IGDB',
            }
          : null,
      );
    }

    const row = libWs.addRow(baseRow);
    row.height = mode === 'google-sheets' ? 48 : 23;
    row.getCell(2).font = { ...BODY_FONT, bold: true };
    if (mode !== 'google-sheets' && g.imageUrl) row.getCell(1).font = LINK_FONT;
    if (g.storeLink) row.getCell(17).font = LINK_FONT;
    if (g.trophyPct !== null) row.getCell(9).numFmt = '0"%"';
    if (g.rating !== null) row.getCell(11).numFmt = '0.0';
    row.getCell(12).numFmt = 'yyyy-mm-dd';
    row.getCell(13).numFmt = moneyFmt;
    if (hasIgdb) {
      if (g.criticIgdb != null) row.getCell(19).numFmt = '0.0';
      if (g.usersIgdb != null) row.getCell(20).numFmt = '0.0';
      if (g.year != null) row.getCell(22).numFmt = '0';
      if (g.igdbUrl) row.getCell(24).font = LINK_FONT;
    }
  });

  styleDataTable(
    libWs,
    [
      10, 42, 12, 16, 12, 10, 8, 10, 10, 9, 12, 12, 14, 21, 32, 11, 8, 20,
      ...(hasIgdb ? [12, 12, 14, 7, 12, 8] : []),
    ],
    {
      freeze: { xSplit: 2, ySplit: 1 },
      alignments: {
        1: 'center',
        2: 'left',
        3: 'center',
        4: 'center',
        5: 'center',
        6: 'center',
        7: 'center',
        8: 'center',
        9: 'right',
        10: 'center',
        11: 'right',
        12: 'center',
        13: 'right',
        14: 'left',
        15: 'left',
        16: 'center',
        17: 'center',
        19: 'right',
        20: 'right',
        21: 'center',
        22: 'center',
        23: 'center',
        24: 'center',
      },
      wrapCols: [15],
      rowHeight: mode === 'google-sheets' ? 48 : 23,
      dataRowCount: libCount,
    },
  );
  libWs.getColumn(18).hidden = true;
  libWs.autoFilter = `A1:${colLetter(libHeaders.length)}${libCount + 1}`;

  // Data validations on Library
  const addListDv = (ws: ExcelJS.Worksheet, col: string, maxRow: number, values: readonly string[]) => {
    const formula = `"${values.join(',')}"`;
    for (let r = 2; r <= maxRow; r++) {
      ws.getCell(`${col}${r}`).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: [formula],
      };
    }
  };
  const dvEnd = libCount + 1;
  if (dvEnd >= 2) {
    addListDv(libWs, 'E', dvEnd, STATUSES);
    addListDv(libWs, 'F', dvEnd, PRIORITIES);
    addListDv(libWs, 'J', dvEnd, ['Yes']);
  }

  libWs.addConditionalFormatting({
    ref: `D2:D${libLast}`,
    rules: [
      {
        type: 'expression',
        priority: 1,
        formulae: ['D2="Purchased"'],
        style: {
          fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: COLOR.okBg } },
          font: { color: { argb: COLOR.okText } },
        },
      },
      {
        type: 'expression',
        priority: 2,
        formulae: ['D2="PS Plus"'],
        style: {
          fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: COLOR.goldBg } },
          font: { color: { argb: COLOR.goldText } },
        },
      },
    ],
  });
  libWs.addConditionalFormatting({
    ref: `E2:E${libLast}`,
    rules: [
      {
        type: 'expression',
        priority: 3,
        formulae: ['E2="Finished"'],
        style: {
          fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: COLOR.okBg } },
          font: { bold: true, color: { argb: COLOR.okText } },
        },
      },
      {
        type: 'expression',
        priority: 4,
        formulae: ['E2="Playing"'],
        style: {
          fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: COLOR.infoBg } },
          font: { bold: true, color: { argb: COLOR.infoText } },
        },
      },
      {
        type: 'expression',
        priority: 5,
        formulae: ['E2="Dropped"'],
        style: {
          fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: COLOR.errBg } },
          font: { color: { argb: COLOR.errText } },
        },
      },
      {
        type: 'expression',
        priority: 6,
        formulae: ['E2="Backlog"'],
        style: {
          fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: COLOR.slateBg } },
          font: { color: { argb: COLOR.slateText } },
        },
      },
    ],
  });
  libWs.addConditionalFormatting({
    ref: `F2:F${libLast}`,
    rules: [
      {
        type: 'expression',
        priority: 7,
        formulae: ['F2="High"'],
        style: {
          fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: COLOR.warnBg } },
          font: { bold: true, color: { argb: COLOR.warnText } },
        },
      },
      {
        type: 'expression',
        priority: 8,
        formulae: ['F2="Medium"'],
        style: {
          fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: COLOR.infoBg } },
          font: { color: { argb: COLOR.infoText } },
        },
      },
    ],
  });
  libWs.addConditionalFormatting({
    ref: `J2:J${libLast}`,
    rules: [
      {
        type: 'expression',
        priority: 9,
        formulae: ['J2="Yes"'],
        style: {
          fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: COLOR.goldBg } },
          font: { bold: true, color: { argb: COLOR.goldText } },
        },
      },
    ],
  });

  // ---- Editions sheet ---------------------------------------------------------------
  const edHeaders = [
    'Platform',
    'Name',
    'Type',
    'Title ID',
    'Product ID',
    'Concept ID',
    'Regions',
    'Missing from',
    'Accounts',
    'Access (tile)',
    'Store link',
    'Image URL',
    'First seen',
    'Last seen',
    'Auto type',
  ];
  edWs.addRow(edHeaders);
  for (const r of result.mergedEditions) {
    const row = edWs.addRow([
      r.platform,
      safeCellText(r.name),
      r.type,
      r.titleId || null,
      r.productId || null,
      r.conceptId || null,
      r.regions || null,
      r.missingFrom || null,
      r.accounts || null,
      r.accessTile,
      r.storeLink || null,
      r.imageUrl || null,
      asExcelDate(r.firstSeen) ?? (r.firstSeen || null),
      asExcelDate(r.lastSeen) ?? (r.lastSeen || null),
      r.autoType,
    ]);
    row.getCell(13).numFmt = 'yyyy-mm-dd';
    row.getCell(14).numFmt = 'yyyy-mm-dd';
  }
  styleDataTable(edWs, [11, 40, 12, 15, 38, 12, 12, 13, 24, 13, 40, 24, 12, 12, 11], {
    freeze: { xSplit: 2, ySplit: 1 },
    alignments: {
      1: 'center',
      3: 'center',
      4: 'center',
      7: 'center',
      8: 'center',
      10: 'center',
      13: 'center',
      14: 'center',
    },
    dataRowCount: result.mergedEditions.length,
  });
  edWs.getColumn(12).hidden = true;
  edWs.getColumn(15).hidden = true;
  edWs.autoFilter = `A1:O${result.mergedEditions.length + 1}`;
  if (result.mergedEditions.length > 0) {
    addListDv(edWs, 'C', result.mergedEditions.length + 1, ALL_TYPES);
  }

  // ---- Match review sheet -----------------------------------------------------------
  rvWs.addRow([
    'Library game',
    'Access now',
    'Transaction item / detail',
    'Date',
    'Amount (original)',
    'Currency',
    'Account / IDs',
    'Similarity',
    'Why',
  ]);
  for (const row of result.matchReview) {
    const r = rvWs.addRow([
      safeCellText(row.libraryGame),
      row.accessNow,
      safeCellText(row.transactionItem),
      asExcelDate(row.date),
      row.amount,
      row.currency || null,
      row.accountOrIds,
      row.similarity,
      row.why,
    ]);
    r.getCell(4).numFmt = 'yyyy-mm-dd';
    if (row.amount !== null) r.getCell(5).numFmt = '#,##0.00';
    if (row.similarity !== null) r.getCell(8).numFmt = '0%';
  }
  styleDataTable(rvWs, [34, 16, 46, 12, 16, 10, 26, 11, 54], {
    alignments: { 2: 'center', 4: 'center', 5: 'right', 6: 'center', 8: 'right' },
    wrapCols: [9],
    dataRowCount: result.matchReview.length,
  });

  // ---- IGDB review sheet (if any) ---------------------------------------------------
  const hasIgdbReview = result.igdbReview.length > 0;
  if (hasIgdbReview) {
    const irWs = wb.addWorksheet('IGDB review', { properties: { tabColor: { argb: TAB_COLORS.review } } });
    irWs.addRow([
      'Library game',
      'Best IGDB guess',
      'IGDB type',
      'IGDB id',
      'Result',
      'Similarity',
      'Why',
      'Other candidates',
    ]);
    for (const row of result.igdbReview) {
      const added = irWs.addRow([
        safeCellText(row.libraryGame),
        row.bestGuess,
        row.igdbType,
        row.igdbId,
        row.result,
        row.similarity,
        row.why,
        row.otherCandidates
          .map((c) => `${c.name} [${c.type}${c.year ? ` ${c.year}` : ''}, id ${c.id}]`)
          .join('; '),
      ]);
      added.getCell(6).numFmt = '0%';
    }
    styleDataTable(irWs, [34, 34, 15, 10, 12, 11, 46, 62], {
      alignments: { 3: 'center', 4: 'center', 5: 'center', 6: 'right' },
      wrapCols: [7, 8],
      dataRowCount: result.igdbReview.length,
    });
  }

  // ---- Wallet sheet (if any) --------------------------------------------------------
  const hasWallet = result.walletLedger.length > 0;
  if (hasWallet) {
    const wWs = wb.addWorksheet('Wallet', { properties: { tabColor: { argb: TAB_COLORS.finance } } });
    wWs.addRow([
      'Wallet',
      'Date',
      'Type',
      'Description',
      'Amount',
      'Running balance',
      'Currency',
      'Order ID',
    ]);
    result.walletLedger.forEach((r, idx) => {
      const x = idx + 2;
      const row = wWs.addRow([
        r.wallet,
        asExcelDate(r.date),
        r.type,
        safeCellText(r.description),
        r.amount,
        { formula: `IF(A${x}=A${x - 1},F${x - 1},0)+E${x}`, result: r.runningBalance },
        r.currency,
        r.orderId || null,
      ]);
      row.getCell(2).numFmt = 'yyyy-mm-dd';
      row.getCell(5).numFmt = '#,##0.00';
      row.getCell(6).numFmt = '#,##0.00';
      row.getCell(8).numFmt = '@';
    });

    const n = result.walletLedger.length + 1;
    const sumHeaders = [
      'Wallet',
      'Currency',
      'Top-ups',
      'Spent from wallet',
      'Calculated balance',
      'Balance shown by PSN',
      'Difference',
      'Lowest running balance',
    ];
    sumHeaders.forEach((h, j) => {
      const c = wWs.getCell(1, 10 + j);
      c.value = h;
      c.font = HEAD_FONT;
      c.fill = HEAD_FILL;
      c.border = HEADER_BORDER;
      c.alignment = { horizontal: j >= 2 ? 'right' : 'center', vertical: 'middle', wrapText: true };
    });

    result.walletSummaries.forEach((w, k) => {
      const y = k + 2;
      wWs.getCell(y, 10).value = w.wallet;
      wWs.getCell(y, 11).value = w.currency;
      wWs.getCell(y, 12).value = {
        formula: `SUMIFS($E$2:$E$${n},$A$2:$A$${n},J${y},$C$2:$C$${n},"Top-up")`,
        result: w.topUps,
      };
      wWs.getCell(y, 13).value = {
        formula: `-SUMIFS($E$2:$E$${n},$A$2:$A$${n},J${y},$C$2:$C$${n},"Spend")`,
        result: w.spent,
      };
      wWs.getCell(y, 14).value = { formula: `L${y}-M${y}`, result: w.calculatedBalance };
      const reported = wsState.walletBalancesReported[w.wallet];
      wWs.getCell(y, 15).value = reported !== undefined ? reported : null;
      wWs.getCell(y, 16).value = {
        formula: `IF(O${y}="","",ROUND(N${y}-O${y},2))`,
        result:
          reported !== undefined ? Math.round((w.calculatedBalance - reported) * 100) / 100 : '',
      };
      wWs.getCell(y, 17).value = w.lowestRunningBalance;

      for (let col = 10; col <= 17; col++) {
        const cell = wWs.getCell(y, col);
        cell.font = col === 10 || col === 14 ? { ...BODY_FONT, bold: true } : BODY_FONT;
        cell.border = CELL_BORDER;
        cell.alignment = { horizontal: col >= 12 ? 'right' : 'center', vertical: 'middle' };
        if (col === 15) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR.inputYellow } };
        } else if (y % 2 === 1) {
          cell.fill = ZEBRA_FILL;
        }
        if (col >= 12) cell.numFmt = '#,##0.00';
      }
    });

    const widths = [20, 12, 10, 44, 12, 15, 9, 20, 3, 20, 9, 12, 16, 16, 18, 12, 16];
    styleDataTable(wWs, widths, {
      startCol: 1,
      endCol: 8,
      alignments: {
        1: 'left',
        2: 'center',
        3: 'center',
        4: 'left',
        5: 'right',
        6: 'right',
        7: 'center',
        8: 'center',
      },
      dataRowCount: result.walletLedger.length,
    });
    wWs.autoFilter = `A1:H${n}`;

    if (result.walletSummaries.length > 0) {
      wWs.addConditionalFormatting({
        ref: `P2:P${result.walletSummaries.length + 1}`,
        rules: [
          {
            type: 'expression',
            priority: 1,
            formulae: ['AND(O2<>"",ABS(P2)<0.01)'],
            style: {
              fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: COLOR.okBg } },
              font: { bold: true, color: { argb: COLOR.okText } },
            },
          },
          {
            type: 'expression',
            priority: 2,
            formulae: ['AND(O2<>"",ABS(P2)>=0.01)'],
            style: {
              fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: COLOR.warnBg } },
              font: { bold: true, color: { argb: COLOR.warnText } },
            },
          },
        ],
      });
    }
  }

  // ---- Scans & Changes sheets -------------------------------------------------------
  const scWs = wb.addWorksheet('Scans', { properties: { tabColor: { argb: TAB_COLORS.reference } } });
  scWs.addRow([
    'Scan date',
    'Region',
    'Account',
    'Tab',
    'Rows captured',
    'Reported total',
    'Complete?',
    'Source file',
  ]);
  const sortedScans = [...wsState.scans].sort((a, b) => b.scanDate.localeCompare(a.scanDate));
  for (const s of sortedScans) {
    const row = scWs.addRow([
      s.scanDate,
      s.region,
      s.account,
      s.tab,
      s.rowsCaptured,
      s.reportedTotal,
      s.complete,
      s.sourceFile,
    ]);
    row.getCell(5).numFmt = '#,##0';
  }
  styleDataTable(scWs, [13, 9, 18, 22, 14, 15, 11, 38], {
    alignments: { 1: 'center', 2: 'center', 4: 'center', 5: 'right', 6: 'right', 7: 'center' },
    dataRowCount: sortedScans.length,
  });
  if (sortedScans.length > 0) {
    scWs.addConditionalFormatting({
      ref: `G2:G${sortedScans.length + 1}`,
      rules: [
        {
          type: 'expression',
          priority: 1,
          formulae: ['G2="Yes"'],
          style: {
            fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: COLOR.okBg } },
            font: { bold: true, color: { argb: COLOR.okText } },
          },
        },
        {
          type: 'expression',
          priority: 2,
          formulae: ['G2="No"'],
          style: {
            fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: COLOR.warnBg } },
            font: { bold: true, color: { argb: COLOR.warnText } },
          },
        },
      ],
    });
  }

  const chWs = wb.addWorksheet('Changes', { properties: { tabColor: { argb: TAB_COLORS.reference } } });
  chWs.addRow(['Run date', 'Change', 'Name', 'Platform', 'Region', 'Account', 'Access', 'Title ID']);
  const sortedChanges = [...wsState.changes].sort((a, b) => b.runDate.localeCompare(a.runDate));
  for (const c of sortedChanges) {
    chWs.addRow([
      c.runDate,
      c.change,
      safeCellText(c.name),
      c.platform,
      c.region,
      c.account,
      c.access,
      c.titleId,
    ]);
  }
  styleDataTable(chWs, [13, 14, 44, 11, 9, 18, 18, 16], {
    alignments: { 1: 'center', 2: 'center', 4: 'center', 5: 'center', 7: 'center', 8: 'center' },
    dataRowCount: sortedChanges.length,
  });

  // ---- Executive Summary Dashboard Sheet --------------------------------------------
  const edLast = Math.max(result.mergedEditions.length + 500, 2000);
  const txLast = Math.max(result.transactions.length + 500, 2000);
  const LL = (col: string) => `Library!$${col}$2:$${col}$${libLast}`;
  const TXC = (col: string) => `Transactions!$${col}$2:$${col}$${txLast}`;

  const AM = TXC('D');
  const CAT = TXC('E');
  const RG = TXC('F');
  const AC = TXC('G');
  const YR = TXC('B');

  // Precomputed JS fallbacks so non-recalculating spreadsheet viewers show accurate numbers immediately
  const totalGames = result.library.length;
  const purchasedCount = result.library.filter((g) => g.access === 'Purchased').length;
  const psPlusCount = result.library.filter((g) => g.access === 'PS Plus').length;
  const freeClaimedCount = result.library.filter((g) => g.access === 'Free / claimed').length;
  const freeAssumedCount = result.library.filter((g) => g.access === 'Free (assumed)').length;
  const ps5Count = result.library.filter((g) => g.platforms.includes('PS5')).length;
  const ps4Count = result.library.filter((g) => g.platforms.includes('PS4')).length;
  const nonGamesCount = result.mergedEditions.filter((e) => e.type !== 'Game').length;
  const playedCount = result.library.filter((g) => g.played).length;
  const completedCount = result.library.filter((g) => g.completed).length;
  const platCount = result.library.filter((g) => g.platinum).length;
  const playingCount = result.library.filter((g) => g.status === 'Playing').length;
  const backlogCount = result.library.filter(
    (g) => !g.played && (g.status === '' || g.status === 'Backlog'),
  ).length;
  const ratings = result.library.map((g) => g.rating).filter((v): v is number => v !== null);
  const avgPersonalRating =
    ratings.length > 0 ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10 : undefined;
  const criticScores = result.library.map((g) => g.criticIgdb).filter((v): v is number => v != null);
  const avgCriticScore =
    criticScores.length > 0
      ? Math.round((criticScores.reduce((a, b) => a + b, 0) / criticScores.length) * 10) / 10
      : undefined;

  const txBaseAmount = (t: (typeof result.transactions)[number]): number | null => {
    if (t.amount === null) return null;
    if (t.amount === 0) return 0;
    const cur = (t.currency || REGION_CURRENCY[t.region] || base).toUpperCase();
    const rate = cur === base ? 1 : lookupFxRate(wsState.fxCache, cur, base, t.date);
    return rate !== null ? Math.round(t.amount * rate * 100) / 100 : null;
  };
  let totalSpentVal = 0;
  let totalSubVal = 0;
  let totalTopUpVal = 0;
  let totalGameSpendVal = 0;
  let missingFxCount = 0;
  for (const t of result.transactions) {
    const val = txBaseAmount(t);
    if (val === null) {
      if (t.amount !== null && t.amount !== 0) missingFxCount++;
      continue;
    }
    if (t.category === 'Wallet top-up') totalTopUpVal += val;
    else {
      totalSpentVal += val;
      if (t.category === 'Subscription') totalSubVal += val;
      if (t.category === 'Game') totalGameSpendVal += val;
    }
  }
  totalSpentVal = Math.round(totalSpentVal * 100) / 100;
  totalSubVal = Math.round(totalSubVal * 100) / 100;
  totalTopUpVal = Math.round(totalTopUpVal * 100) / 100;
  totalGameSpendVal = Math.round(totalGameSpendVal * 100) / 100;
  const avgPerPurchased =
    purchasedCount > 0 ? Math.round((totalGameSpendVal / purchasedCount) * 100) / 100 : 0;
  const completionRate = totalGames > 0 ? completedCount / totalGames : 0;

  const accountKeys = new Set<string>();
  for (const t of result.transactions) if (t.region) accountKeys.add(`${t.region}|${t.account}`);
  for (const e of wsState.editions) if (e.region) accountKeys.add(`${e.region}|${e.account}`);
  const accounts = [...accountKeys].sort().map((k) => {
    const [reg, acc] = k.split('|');
    return { reg: reg!, acc: acc ?? '' };
  });
  const regions = [...new Set(accounts.map((a) => a.reg))].sort();
  const lastDashCol = Math.max(8, 6 + regions.length);

  // Hero Banner (Rows 1–2)
  sm.mergeCells(1, 1, 1, lastDashCol);
  sm.mergeCells(2, 1, 2, lastDashCol);
  sm.getRow(1).height = 30;
  sm.getRow(2).height = 20;
  sm.getRow(3).height = 10;

  const titleCell = sm.getCell(1, 1);
  titleCell.value = 'PlayStation Library & Spend Dashboard';
  titleCell.font = { name: FONT_FAMILY, size: 16, bold: true, color: { argb: COLOR.white } };
  titleCell.fill = HEAD_FILL;
  titleCell.alignment = { horizontal: 'left', vertical: 'bottom', indent: 1 };

  const subCell = sm.getCell(2, 1);
  subCell.value = `Generated ${today}   ·   Base Currency: ${base}   ·   Mode: ${mode === 'universal' ? 'Universal Offline (.xlsx)' : 'Google Sheets Live'}   ·   Local-First PSNLX`;
  subCell.font = { name: FONT_FAMILY, size: 9.5, color: { argb: 'FFB7D2F7' } };
  subCell.fill = HEAD_FILL;
  subCell.alignment = { horizontal: 'left', vertical: 'top', indent: 1 };

  // 4 Executive KPI Cards (Rows 4–6)
  sm.getRow(4).height = 18;
  sm.getRow(5).height = 28;
  sm.getRow(6).height = 18;
  sm.getRow(7).height = 12;

  const drawKpiCard = (
    c1: number,
    c2: number,
    label: string,
    val: ExcelJS.CellValue,
    numFmt: string,
    sub: string,
  ) => {
    if (c2 > c1) {
      sm.mergeCells(4, c1, 4, c2);
      sm.mergeCells(5, c1, 5, c2);
      sm.mergeCells(6, c1, 6, c2);
    }
    const lbl = sm.getCell(4, c1);
    lbl.value = label;
    lbl.font = { name: FONT_FAMILY, size: 8.5, bold: true, color: { argb: COLOR.cobalt } };
    lbl.alignment = { horizontal: 'left', vertical: 'bottom', indent: 1 };

    const big = sm.getCell(5, c1);
    big.value = val;
    big.numFmt = numFmt;
    big.font = { name: FONT_FAMILY, size: 17, bold: true, color: { argb: COLOR.navy } };
    big.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };

    const note = sm.getCell(6, c1);
    note.value = sub;
    note.font = { name: FONT_FAMILY, size: 8.5, color: { argb: COLOR.textMuted } };
    note.alignment = { horizontal: 'left', vertical: 'top', indent: 1 };

    for (let rr = 4; rr <= 6; rr++) {
      for (let cc = c1; cc <= c2; cc++) {
        const cell = sm.getCell(rr, cc);
        cell.fill = KPI_FILL;
        cell.border = {
          top: rr === 4 ? { style: 'medium', color: { argb: COLOR.cobalt } } : undefined,
          bottom: rr === 6 ? { style: 'thin', color: { argb: COLOR.kpiBorder } } : undefined,
          left: cc === c1 ? { style: 'thin', color: { argb: COLOR.kpiBorder } } : undefined,
          right: cc === c2 ? { style: 'thin', color: { argb: COLOR.kpiBorder } } : undefined,
        };
      }
    }
  };

  drawKpiCard(
    1,
    1,
    'GAMES IN LIBRARY',
    { formula: `COUNTA(${LL('B')})`, result: totalGames },
    '#,##0',
    `${purchasedCount} Purchased · ${psPlusCount} PS Plus`,
  );
  drawKpiCard(
    2,
    3,
    `ALL-TIME SPEND (${base})`,
    { formula: `SUMIFS(${AM},${CAT},"<>Wallet top-up")`, result: totalSpentVal },
    moneyFmt,
    `${result.transactions.length} transactions (excl. top-ups)`,
  );
  drawKpiCard(
    5,
    5,
    `AVG PER PURCHASED GAME`,
    {
      formula: `IFERROR(SUMIFS(${AM},${CAT},"Game")/COUNTIF(${LL('D')},"Purchased"),0)`,
      result: avgPerPurchased,
    },
    moneyFmt,
    `Game spend ÷ ${purchasedCount} purchased titles`,
  );
  drawKpiCard(
    6,
    lastDashCol,
    'COMPLETION & PLATINUMS',
    {
      formula: `IFERROR(COUNTIF(${LL('H')},"Yes")/COUNTA(${LL('B')}),0)`,
      result: completionRate,
    },
    '0.0%',
    `${completedCount} Finished · ${platCount} Platinums · ${playingCount} Playing`,
  );

  // Helpers for Left (`A..C`) and Right (`E..lastDashCol`) Dashboard Panels
  const writeSectionHeader = (
    rowIdx: number,
    c1: number,
    c2: number,
    titles: Array<{ col: number; text: string; align?: HAlign }>,
  ) => {
    sm.getRow(rowIdx).height = 24;
    for (let c = c1; c <= c2; c++) {
      const cell = sm.getCell(rowIdx, c);
      cell.fill = SECTION_FILL;
      cell.font = HEAD_FONT;
      cell.border = HEADER_BORDER;
      cell.alignment = { horizontal: 'left', vertical: 'middle' };
    }
    for (const t of titles) {
      const cell = sm.getCell(rowIdx, t.col);
      cell.value = t.text;
      cell.alignment = { horizontal: t.align ?? 'left', vertical: 'middle', indent: t.align === 'left' || !t.align ? 1 : 0 };
    }
  };

  const stylePanelRow = (
    rowIdx: number,
    c1: number,
    c2: number,
    idxInTable: number,
    opts: { bold?: boolean; isTotal?: boolean } = {},
  ) => {
    if (!sm.getRow(rowIdx).height || sm.getRow(rowIdx).height! < 21) {
      sm.getRow(rowIdx).height = 21;
    }
    for (let c = c1; c <= c2; c++) {
      const cell = sm.getCell(rowIdx, c);
      cell.font = { ...BODY_FONT, bold: Boolean(opts.bold || opts.isTotal), ...(cell.font ?? {}) };
      if (opts.isTotal) {
        cell.fill = TOTAL_FILL;
        cell.border = TOTAL_BORDER;
      } else {
        if (idxInTable % 2 === 1) cell.fill = ZEBRA_FILL;
        cell.border = CELL_BORDER;
      }
    }
  };

  // ---- Left Panel: COLLECTION BREAKDOWN ---------------------------------------------
  let lr = 8;
  writeSectionHeader(lr, 1, 3, [
    { col: 1, text: 'COLLECTION BREAKDOWN', align: 'left' },
    { col: 2, text: 'Count', align: 'right' },
    { col: 3, text: 'Share', align: 'right' },
  ]);
  const gamesRowRef = `$B$${lr + 1}`;
  lr++;

  const collectionItems: Array<{ label: string; formula: string; result: number; shareable?: boolean }> = [
    { label: 'Games in library', formula: `COUNTA(${LL('B')})`, result: totalGames, shareable: false },
    {
      label: 'Non-game items hidden (demos, apps, DLC…)',
      formula: `COUNTIF(Editions!$C$2:$C$${edLast},"<>Game")-COUNTBLANK(Editions!$C$2:$C$${edLast})`,
      result: nonGamesCount,
      shareable: false,
    },
    { label: 'Playable on PS5 (incl. PS4/PS5)', formula: `COUNTIF(${LL('C')},"*PS5*")`, result: ps5Count, shareable: true },
    { label: 'Playable on PS4 (incl. PS4/PS5)', formula: `COUNTIF(${LL('C')},"*PS4*")`, result: ps4Count, shareable: true },
    { label: 'Access: Purchased', formula: `COUNTIF(${LL('D')},"Purchased")`, result: purchasedCount, shareable: true },
    { label: 'Access: PS Plus', formula: `COUNTIF(${LL('D')},"PS Plus")`, result: psPlusCount, shareable: true },
    { label: 'Access: Free / claimed', formula: `COUNTIF(${LL('D')},"Free / claimed")`, result: freeClaimedCount, shareable: true },
    { label: 'Access: Free (assumed)', formula: `COUNTIF(${LL('D')},"Free (assumed)")`, result: freeAssumedCount, shareable: true },
  ];

  collectionItems.forEach((item, idx) => {
    sm.getCell(lr, 1).value = item.label;
    sm.getCell(lr, 1).alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
    sm.getCell(lr, 2).value = { formula: item.formula, result: item.result };
    sm.getCell(lr, 2).numFmt = '#,##0';
    sm.getCell(lr, 2).alignment = { horizontal: 'right', vertical: 'middle' };
    if (item.shareable) {
      sm.getCell(lr, 3).value = {
        formula: `IFERROR(B${lr}/${gamesRowRef},0)`,
        result: totalGames > 0 ? item.result / totalGames : 0,
      };
      sm.getCell(lr, 3).numFmt = '0%';
      sm.getCell(lr, 3).alignment = { horizontal: 'right', vertical: 'middle' };
    } else {
      sm.getCell(lr, 3).value = '—';
      sm.getCell(lr, 3).alignment = { horizontal: 'right', vertical: 'middle' };
      sm.getCell(lr, 3).font = { ...BODY_FONT, color: { argb: COLOR.textMuted } };
    }
    stylePanelRow(lr, 1, 3, idx, { bold: idx === 0 });
    lr++;
  });

  // ---- Left Panel: PROGRESS & RATINGS -----------------------------------------------
  lr++;
  writeSectionHeader(lr, 1, 3, [
    { col: 1, text: 'PROGRESS & RATINGS', align: 'left' },
    { col: 2, text: 'Value', align: 'right' },
    { col: 3, text: 'Share', align: 'right' },
  ]);
  lr++;

  const progressItems: Array<{
    label: string;
    formula: string;
    result: number | string | undefined;
    numFmt: string;
    shareResult?: number;
  }> = [
    { label: 'Played', formula: `COUNTIF(${LL('G')},"Yes")`, result: playedCount, numFmt: '#,##0', shareResult: totalGames ? playedCount / totalGames : 0 },
    { label: 'Finished / 100% trophies', formula: `COUNTIF(${LL('H')},"Yes")`, result: completedCount, numFmt: '#,##0', shareResult: totalGames ? completedCount / totalGames : 0 },
    { label: 'Platinums earned', formula: `COUNTIF(${LL('J')},"Yes")`, result: platCount, numFmt: '#,##0', shareResult: totalGames ? platCount / totalGames : 0 },
    { label: 'Playing now', formula: `COUNTIF(${LL('E')},"Playing")`, result: playingCount, numFmt: '#,##0', shareResult: totalGames ? playingCount / totalGames : 0 },
    {
      label: 'Backlog (unplayed)',
      formula: `COUNTIFS(${LL('G')},"",${LL('E')},"")+COUNTIFS(${LL('G')},"",${LL('E')},"Backlog")`,
      result: backlogCount,
      numFmt: '#,##0',
      shareResult: totalGames ? backlogCount / totalGames : 0,
    },
    {
      label: 'Average personal rating (0–10)',
      formula: `IFERROR(AVERAGE(${LL('K')}),"—")`,
      result: avgPersonalRating ?? '—',
      numFmt: '0.0',
    },
  ];
  if (hasIgdb) {
    progressItems.push({
      label: 'Average IGDB critic score',
      formula: `IFERROR(AVERAGE(${LL('S')}),"—")`,
      result: avgCriticScore ?? '—',
      numFmt: '0.0',
    });
  }

  progressItems.forEach((item, idx) => {
    sm.getCell(lr, 1).value = item.label;
    sm.getCell(lr, 1).alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
    sm.getCell(lr, 2).value = { formula: item.formula, result: item.result };
    sm.getCell(lr, 2).numFmt = item.numFmt;
    sm.getCell(lr, 2).alignment = { horizontal: 'right', vertical: 'middle' };
    if (item.shareResult !== undefined) {
      sm.getCell(lr, 3).value = {
        formula: `IFERROR(B${lr}/${gamesRowRef},0)`,
        result: item.shareResult,
      };
      sm.getCell(lr, 3).numFmt = '0%';
      sm.getCell(lr, 3).alignment = { horizontal: 'right', vertical: 'middle' };
    } else {
      sm.getCell(lr, 3).value = '—';
      sm.getCell(lr, 3).alignment = { horizontal: 'right', vertical: 'middle' };
      sm.getCell(lr, 3).font = { ...BODY_FONT, color: { argb: COLOR.textMuted } };
    }
    stylePanelRow(lr, 1, 3, idx);
    lr++;
  });

  // ---- Left Panel: QUICK SHEET NAVIGATION -------------------------------------------
  lr++;
  writeSectionHeader(lr, 1, 3, [
    { col: 1, text: 'QUICK SHEET GUIDE', align: 'left' },
    { col: 2, text: 'Jump', align: 'center' },
    { col: 3, text: 'Rows', align: 'right' },
  ]);
  lr++;

  const navSheets: Array<{ sheet: string; desc: string; count: number }> = [
    { sheet: 'Library', desc: 'Your games, status, ratings & prices', count: totalGames },
    { sheet: 'Transactions', desc: 'All orders & historical FX totals', count: result.transactions.length },
    ...(hasWallet ? [{ sheet: 'Wallet', desc: 'Wallet top-up & balance ledger', count: result.walletLedger.length }] : []),
    { sheet: 'Match review', desc: 'Suggestions & remakes to check', count: result.matchReview.length },
    ...(hasIgdbReview ? [{ sheet: 'IGDB review', desc: 'IGDB rating matches to confirm', count: result.igdbReview.length }] : []),
    { sheet: 'Editions', desc: 'Raw editions & hidden non-games', count: result.mergedEditions.length },
  ];
  navSheets.forEach((nav, idx) => {
    sm.getCell(lr, 1).value = nav.desc;
    sm.getCell(lr, 1).alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
    const jump = sm.getCell(lr, 2);
    jump.value = {
      formula: `HYPERLINK("#'${escapeFormulaString(nav.sheet)}'!A1","${escapeFormulaString(nav.sheet)} →")`,
      result: `${nav.sheet} →`,
    };
    jump.font = LINK_FONT;
    jump.alignment = { horizontal: 'center', vertical: 'middle' };
    sm.getCell(lr, 3).value = nav.count;
    sm.getCell(lr, 3).numFmt = '#,##0';
    sm.getCell(lr, 3).alignment = { horizontal: 'right', vertical: 'middle' };
    stylePanelRow(lr, 1, 3, idx);
    lr++;
  });

  // ---- Right Panel: SPEND SUMMARY ---------------------------------------------------
  let rr = 8;
  writeSectionHeader(rr, 5, lastDashCol, [
    { col: 5, text: `SPEND SUMMARY (${base})`, align: 'left' },
    { col: 6, text: 'Amount', align: 'right' },
    { col: 7, text: 'Share', align: 'right' },
  ]);
  const totalSpendRowRef = `$F$${rr + 1}`;
  rr++;

  let spendIdx = 0;
  const writeSpendRow = (
    label: string,
    formula: string,
    resultVal: number,
    opts: { bold?: boolean; numFmt?: string; showShare?: boolean; indent?: number; warnIfPositive?: boolean } = {},
  ) => {
    const lblCell = sm.getCell(rr, 5);
    lblCell.value = label;
    lblCell.alignment = { horizontal: 'left', vertical: 'middle', indent: opts.indent ?? 1 };
    const valCell = sm.getCell(rr, 6);
    valCell.value = { formula, result: resultVal };
    valCell.numFmt = opts.numFmt ?? moneyFmt;
    valCell.alignment = { horizontal: 'right', vertical: 'middle' };

    const shareCell = sm.getCell(rr, 7);
    if (opts.showShare) {
      shareCell.value = {
        formula: `IFERROR(F${rr}/${totalSpendRowRef},0)`,
        result: totalSpentVal > 0 ? resultVal / totalSpentVal : 0,
      };
      shareCell.numFmt = '0%';
      shareCell.alignment = { horizontal: 'right', vertical: 'middle' };
    } else {
      shareCell.value = '';
    }
    stylePanelRow(rr, 5, lastDashCol, spendIdx++, { bold: opts.bold });
    if (opts.warnIfPositive && resultVal > 0) {
      valCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR.errBg } };
      valCell.font = { ...BODY_FONT, bold: true, color: { argb: COLOR.errText } };
    }
    rr++;
  };

  writeSpendRow(
    'Total spent (all accounts, excl. top-ups)',
    `SUMIFS(${AM},${CAT},"<>Wallet top-up")`,
    totalSpentVal,
    { bold: true },
  );
  for (const { reg, acc } of accounts) {
    const crit = `${RG},"${reg}"${acc ? `,${AC},"${escapeFormulaString(acc)}"` : ''}`;
    const acctTotal = Math.round(
      result.transactions
        .filter((t) => t.region === reg && (acc ? t.account === acc : true) && t.category !== 'Wallet top-up')
        .reduce((sum, t) => sum + (txBaseAmount(t) ?? 0), 0) * 100,
    ) / 100;
    writeSpendRow(acctLabel(reg, acc), `SUMIFS(${AM},${crit},${CAT},"<>Wallet top-up")`, acctTotal, {
      showShare: true,
      indent: 2,
    });
  }
  writeSpendRow('Of which PS Plus subscriptions', `SUMIFS(${AM},${CAT},"Subscription")`, totalSubVal, {
    showShare: true,
    indent: 1,
  });
  writeSpendRow('Wallet top-ups (tracked separately)', `SUMIFS(${AM},${CAT},"Wallet top-up")`, totalTopUpVal, {
    indent: 1,
  });
  writeSpendRow('Transactions missing an FX rate', `COUNTIF(${AM},"FX?")`, missingFxCount, {
    numFmt: '#,##0',
    warnIfPositive: true,
    indent: 1,
  });

  // ---- Right Panel: SPEND BY CATEGORY -----------------------------------------------
  const categoryTotals = new Map<string, number>();
  for (const t of result.transactions) {
    if (!t.category || t.category === 'Wallet top-up') continue;
    const val = txBaseAmount(t);
    if (val === null) continue;
    categoryTotals.set(t.category, (categoryTotals.get(t.category) ?? 0) + val);
  }
  const sortedCategories = [...categoryTotals.entries()]
    .map(([cat, amount]) => [cat, Math.round(amount * 100) / 100] as const)
    .sort((a, b) => b[1] - a[1]);

  if (sortedCategories.length > 0) {
    rr++;
    writeSectionHeader(rr, 5, lastDashCol, [
      { col: 5, text: `SPEND BY CATEGORY (${base})`, align: 'left' },
      { col: 6, text: 'Amount', align: 'right' },
      { col: 7, text: 'Share', align: 'right' },
    ]);
    rr++;
    sortedCategories.forEach(([cat, amt], idx) => {
      sm.getCell(rr, 5).value = cat;
      sm.getCell(rr, 5).alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
      sm.getCell(rr, 6).value = {
        formula: `SUMIFS(${AM},${CAT},"${escapeFormulaString(cat)}")`,
        result: amt,
      };
      sm.getCell(rr, 6).numFmt = moneyFmt;
      sm.getCell(rr, 6).alignment = { horizontal: 'right', vertical: 'middle' };
      sm.getCell(rr, 7).value = {
        formula: `IFERROR(F${rr}/${totalSpendRowRef},0)`,
        result: totalSpentVal > 0 ? amt / totalSpentVal : 0,
      };
      sm.getCell(rr, 7).numFmt = '0%';
      sm.getCell(rr, 7).alignment = { horizontal: 'right', vertical: 'middle' };
      stylePanelRow(rr, 5, lastDashCol, idx);
      rr++;
    });
  }

  // ---- Right Panel: SPEND PER YEAR BY REGION ----------------------------------------
  const years = [
    ...new Set(result.transactions.map((t) => t.date.slice(0, 4)).filter((y) => /^\d{4}$/.test(y))),
  ]
    .map(Number)
    .sort((a, b) => b - a);

  if (years.length > 0) {
    rr++;
    writeSectionHeader(rr, 5, lastDashCol, [
      { col: 5, text: `SPEND BY YEAR (${base})`, align: 'left' },
      { col: 6, text: 'All', align: 'right' },
      ...regions.map((reg, j) => ({ col: 7 + j, text: reg, align: 'right' as HAlign })),
    ]);
    const firstYearRow = rr + 1;
    rr++;

    years.forEach((y, idx) => {
      const yearStr = String(y);
      const yrAll =
        Math.round(
          result.transactions
            .filter((t) => t.date.startsWith(yearStr) && t.category !== 'Wallet top-up')
            .reduce((sum, t) => sum + (txBaseAmount(t) ?? 0), 0) * 100,
        ) / 100;
      sm.getCell(rr, 5).value = y;
      sm.getCell(rr, 5).numFmt = '0';
      sm.getCell(rr, 5).alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
      sm.getCell(rr, 6).value = {
        formula: `SUMIFS(${AM},${YR},${y},${CAT},"<>Wallet top-up")`,
        result: yrAll,
      };
      sm.getCell(rr, 6).numFmt = moneyFmt;
      sm.getCell(rr, 6).alignment = { horizontal: 'right', vertical: 'middle' };

      regions.forEach((reg, j) => {
        const yrReg =
          Math.round(
            result.transactions
              .filter((t) => t.date.startsWith(yearStr) && t.region === reg && t.category !== 'Wallet top-up')
              .reduce((sum, t) => sum + (txBaseAmount(t) ?? 0), 0) * 100,
          ) / 100;
        const c = sm.getCell(rr, 7 + j);
        c.value = {
          formula: `SUMIFS(${AM},${YR},${y},${RG},"${reg}",${CAT},"<>Wallet top-up")`,
          result: yrReg,
        };
        c.numFmt = moneyFmt;
        c.alignment = { horizontal: 'right', vertical: 'middle' };
      });
      stylePanelRow(rr, 5, lastDashCol, idx);
      rr++;
    });

    sm.getCell(rr, 5).value = 'Total';
    sm.getCell(rr, 5).alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
    for (let c = 6; c < 7 + regions.length; c++) {
      const L = colLetter(c);
      const cell = sm.getCell(rr, c);
      cell.value = { formula: `SUM(${L}${firstYearRow}:${L}${rr - 1})` };
      cell.numFmt = moneyFmt;
      cell.alignment = { horizontal: 'right', vertical: 'middle' };
    }
    stylePanelRow(rr, 5, lastDashCol, 0, { isTotal: true });
  }

  // Summary column widths, hidden gridlines, and crisp print layout
  sm.getColumn(1).width = 36;
  sm.getColumn(2).width = 14;
  sm.getColumn(3).width = 11;
  sm.getColumn(4).width = 3;
  sm.getColumn(5).width = 32;
  sm.getColumn(6).width = 15;
  for (let c = 7; c <= lastDashCol; c++) {
    sm.getColumn(c).width = 13;
  }
  sm.views = [{ showGridLines: false }];
  sm.pageSetup = {
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 1,
  };

  const raw = await wb.xlsx.writeBuffer();
  return new Uint8Array(raw as ArrayBuffer);
}
