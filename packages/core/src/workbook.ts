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

const HEAD_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FF0B1E3A' },
};

const HEAD_FONT: Partial<ExcelJS.Font> = {
  bold: true,
  color: { argb: 'FFFFFFFF' },
};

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

function styleHeader(ws: ExcelJS.Worksheet, widths: number[], freeze?: { xSplit?: number; ySplit?: number }) {
  const row1 = ws.getRow(1);
  row1.height = 28;
  row1.eachCell((cell) => {
    cell.font = HEAD_FONT;
    cell.fill = HEAD_FILL;
    cell.alignment = { wrapText: true, vertical: 'middle' };
  });
  widths.forEach((w, i) => {
    ws.getColumn(i + 1).width = w;
  });
  ws.views = [
    {
      state: 'frozen',
      xSplit: freeze?.xSplit ?? 0,
      ySplit: freeze?.ySplit ?? 1,
    },
  ];
}

/**
 * Generates a formatted multi-sheet Excel workbook (.xlsx) as a Uint8Array (works in both browser & Node!).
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
  wb.creator = 'PSN Library Exporter (PSNLX v9)';
  wb.created = new Date();

  const sm = wb.addWorksheet('Summary');
  const libWs = wb.addWorksheet('Library');
  const txWs = wb.addWorksheet('Transactions');
  const fxWs = wb.addWorksheet('FX');
  const edWs = wb.addWorksheet('Editions');
  const rvWs = wb.addWorksheet('Match review');

  // ---- Settings sheet ---------------------------------------------------------------
  const stgWs = wb.addWorksheet('Settings');
  stgWs.addRow(['Setting', 'Value', 'Notes']);
  stgWs.addRow([
    'Base currency',
    base,
    'All money totals are converted to this currency. Change in the PSNLX dashboard anytime.',
  ]);
  stgWs.addRow(['Workbook mode', mode, mode === 'universal' ? 'Offline-ready for Excel, Numbers, LibreOffice & Sheets' : 'Google Sheets live formulas (GOOGLEFINANCE + IMAGE)']);
  stgWs.addRow(['Built on', today, 'Generated locally by PSNLX (zero credentials sent anywhere)']);
  styleHeader(stgWs, [22, 16, 85]);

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
    if (typeof val === 'number') row.getCell(4).numFmt = '0.000000';
  });
  styleHeader(fxWs, [12, 13, 18, 42]);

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
      t.amount === null ? undefined : t.amount === 0 ? 0 : rate !== null ? Math.round(t.amount * rate * 100) / 100 : undefined;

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
    row.getCell(4).numFmt = moneyFmt;
    row.getCell(11).numFmt = '@';
  });
  styleHeader(txWs, [12, 7, 50, 14, 22, 8, 16, 38, 38, 38, 18, 13, 9, 22]);
  txWs.autoFilter = `A1:${colLetter(txHeaders.length)}${result.transactions.length + 1}`;
  txWs.getColumn(12).hidden = true;
  txWs.getColumn(13).hidden = true;
  txWs.getColumn(14).hidden = true;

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
    row.height = mode === 'google-sheets' ? 46 : 22;
    row.getCell(12).numFmt = 'yyyy-mm-dd';
    row.getCell(13).numFmt = moneyFmt;
  });

  styleHeader(
    libWs,
    [
      10, 40, 12, 16, 12, 10, 8, 10, 9, 9, 11, 12, 13, 20, 30, 11, 8, 20,
      ...(hasIgdb ? [11, 11, 14, 7, 12, 8] : []),
    ],
    { xSplit: 2, ySplit: 1 },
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
    ref: `E2:E${libLast}`,
    rules: [
      {
        type: 'expression',
        priority: 1,
        formulae: ['E2="Finished"'],
        style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFC6EFCE' } } },
      },
      {
        type: 'expression',
        priority: 2,
        formulae: ['E2="Playing"'],
        style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFBDD7EE' } } },
      },
      {
        type: 'expression',
        priority: 3,
        formulae: ['E2="Dropped"'],
        style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFF8CBAD' } } },
      },
    ],
  });
  libWs.addConditionalFormatting({
    ref: `J2:J${libLast}`,
    rules: [
      {
        type: 'expression',
        priority: 4,
        formulae: ['J2="Yes"'],
        style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFFE699' } } },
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
  styleHeader(edWs, [11, 40, 11, 15, 38, 12, 12, 13, 24, 13, 40, 24, 12, 12, 11], {
    xSplit: 2,
    ySplit: 1,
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
  }
  styleHeader(rvWs, [34, 16, 48, 12, 14, 10, 26, 10, 56]);

  // ---- IGDB review sheet (if any) ---------------------------------------------------
  if (result.igdbReview.length > 0) {
    const irWs = wb.addWorksheet('IGDB review');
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
      irWs.addRow([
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
    }
    styleHeader(irWs, [34, 34, 14, 10, 12, 10, 48, 66]);
  }

  // ---- Wallet sheet (if any) --------------------------------------------------------
  if (result.walletLedger.length > 0) {
    const wWs = wb.addWorksheet('Wallet');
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
      c.alignment = { wrapText: true, vertical: 'middle' };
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
      wWs.getCell(y, 15).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFFF2CC' },
      };
      wWs.getCell(y, 16).value = {
        formula: `IF(O${y}="","",ROUND(N${y}-O${y},2))`,
        result: reported !== undefined ? Math.round((w.calculatedBalance - reported) * 100) / 100 : '',
      };
      wWs.getCell(y, 17).value = w.lowestRunningBalance;
      for (const col of [12, 13, 14, 15, 16, 17]) {
        wWs.getCell(y, col).numFmt = '#,##0.00';
      }
    });

    const widths = [20, 12, 9, 44, 11, 14, 9, 20, 2, 20, 9, 11, 15, 15, 17, 11, 16];
    widths.forEach((w, i) => {
      wWs.getColumn(i + 1).width = w;
    });
    wWs.getRow(1).height = 30;
    for (let c = 1; c <= 8; c++) {
      const cell = wWs.getCell(1, c);
      cell.font = HEAD_FONT;
      cell.fill = HEAD_FILL;
      cell.alignment = { wrapText: true, vertical: 'middle' };
    }
    wWs.views = [{ state: 'frozen', ySplit: 1 }];
    wWs.autoFilter = `A1:H${n}`;
  }

  // ---- Scans & Changes sheets -------------------------------------------------------
  const scWs = wb.addWorksheet('Scans');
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
  for (const s of [...wsState.scans].sort((a, b) => b.scanDate.localeCompare(a.scanDate))) {
    scWs.addRow([
      s.scanDate,
      s.region,
      s.account,
      s.tab,
      s.rowsCaptured,
      s.reportedTotal,
      s.complete,
      s.sourceFile,
    ]);
  }
  styleHeader(scWs, [12, 8, 18, 20, 14, 14, 11, 38]);

  const chWs = wb.addWorksheet('Changes');
  chWs.addRow(['Run date', 'Change', 'Name', 'Platform', 'Region', 'Account', 'Access', 'Title ID']);
  for (const c of [...wsState.changes].sort((a, b) => b.runDate.localeCompare(a.runDate))) {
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
  styleHeader(chWs, [12, 14, 44, 10, 8, 18, 18, 15]);

  // ---- Summary sheet ----------------------------------------------------------------
  const edLast = Math.max(result.mergedEditions.length + 500, 2000);
  const txLast = Math.max(result.transactions.length + 500, 2000);
  const LL = (col: string) => `Library!$${col}$2:$${col}$${libLast}`;
  const TXC = (col: string) => `Transactions!$${col}$2:$${col}$${txLast}`;

  const summaryRows: Array<[string, ExcelJS.CellValue, boolean?]> = [
    ['PlayStation Library Tracker (PSNLX)', null, true],
    ['Built on', today],
    ['', null],
    ['COLLECTION', null, true],
    ['Games in library', { formula: `COUNTA(${LL('B')})`, result: result.library.length }],
    [
      'Non-game items on Editions (demos, apps, soundtracks…)',
      {
        formula: `COUNTIF(Editions!$C$2:$C$${edLast},"<>Game")-COUNTBLANK(Editions!$C$2:$C$${edLast})`,
        result: result.mergedEditions.filter((e) => e.type !== 'Game').length,
      },
    ],
    [
      'Games on PS5 (incl. both)',
      {
        formula: `COUNTIF(${LL('C')},"*PS5*")`,
        result: result.library.filter((g) => g.platforms.includes('PS5')).length,
      },
    ],
    [
      'Games on PS4 (incl. both)',
      {
        formula: `COUNTIF(${LL('C')},"*PS4*")`,
        result: result.library.filter((g) => g.platforms.includes('PS4')).length,
      },
    ],
    [
      'Access: Purchased',
      {
        formula: `COUNTIF(${LL('D')},"Purchased")`,
        result: result.library.filter((g) => g.access === 'Purchased').length,
      },
    ],
    [
      'Access: PS Plus (tile label)',
      {
        formula: `COUNTIF(${LL('D')},"PS Plus")`,
        result: result.library.filter((g) => g.access === 'PS Plus').length,
      },
    ],
    [
      'Access: Free / claimed',
      {
        formula: `COUNTIF(${LL('D')},"Free / claimed")`,
        result: result.library.filter((g) => g.access === 'Free / claimed').length,
      },
    ],
    [
      'Access: Free (assumed)',
      {
        formula: `COUNTIF(${LL('D')},"Free (assumed)")`,
        result: result.library.filter((g) => g.access === 'Free (assumed)').length,
      },
    ],
    ['', null],
    ['PROGRESS', null, true],
    [
      'Played',
      { formula: `COUNTIF(${LL('G')},"Yes")`, result: result.library.filter((g) => g.played).length },
    ],
    [
      'Finished / 100% trophies',
      {
        formula: `COUNTIF(${LL('H')},"Yes")`,
        result: result.library.filter((g) => g.completed).length,
      },
    ],
    [
      'Platinum',
      {
        formula: `COUNTIF(${LL('J')},"Yes")`,
        result: result.library.filter((g) => g.platinum).length,
      },
    ],
    [
      'Playing now',
      {
        formula: `COUNTIF(${LL('E')},"Playing")`,
        result: result.library.filter((g) => g.status === 'Playing').length,
      },
    ],
    [
      'Backlog (unplayed)',
      {
        formula: `COUNTIFS(${LL('G')},"",${LL('E')},"")+COUNTIFS(${LL('G')},"",${LL('E')},"Backlog")`,
        result: result.library.filter((g) => !g.played && (g.status === '' || g.status === 'Backlog'))
          .length,
      },
    ],
  ];

  let r = 1;
  for (const [label, val, bold] of summaryRows) {
    sm.getCell(r, 1).value = label;
    if (val !== null) sm.getCell(r, 2).value = val;
    if (bold) sm.getCell(r, 1).font = { bold: true, size: r === 1 ? 14 : 11 };
    r++;
  }

  r++;
  sm.getCell(r, 1).value = `SPEND IN ${base} (excludes wallet top-ups)`;
  sm.getCell(r, 1).font = { bold: true, size: 11 };
  r++;

  const AM = TXC('D');
  const CAT = TXC('E');
  const RG = TXC('F');
  const AC = TXC('G');
  const YR = TXC('B');

  sm.getCell(r, 1).value = 'Total spent, all accounts, all time';
  sm.getCell(r, 2).value = { formula: `SUMIFS(${AM},${CAT},"<>Wallet top-up")` };
  sm.getCell(r, 2).numFmt = moneyFmt;
  r++;

  const accountKeys = new Set<string>();
  for (const t of result.transactions) if (t.region) accountKeys.add(`${t.region}|${t.account}`);
  for (const e of wsState.editions) if (e.region) accountKeys.add(`${e.region}|${e.account}`);
  const accounts = [...accountKeys].sort().map((k) => {
    const [reg, acc] = k.split('|');
    return { reg: reg!, acc: acc ?? '' };
  });

  for (const { reg, acc } of accounts) {
    const crit = `${RG},"${reg}"${acc ? `,${AC},"${escapeFormulaString(acc)}"` : ''}`;
    sm.getCell(r, 1).value = `  ${acctLabel(reg, acc)}`;
    sm.getCell(r, 2).value = { formula: `SUMIFS(${AM},${crit},${CAT},"<>Wallet top-up")` };
    sm.getCell(r, 2).numFmt = moneyFmt;
    r++;
  }

  sm.getCell(r, 1).value = '  of which PS Plus subscriptions';
  sm.getCell(r, 2).value = { formula: `SUMIFS(${AM},${CAT},"Subscription")` };
  sm.getCell(r, 2).numFmt = moneyFmt;
  r++;

  sm.getCell(r, 1).value = '  wallet top-ups (for reference)';
  sm.getCell(r, 2).value = { formula: `SUMIFS(${AM},${CAT},"Wallet top-up")` };
  sm.getCell(r, 2).numFmt = moneyFmt;
  r++;

  sm.getCell(r, 1).value = '  rows still missing an FX rate';
  sm.getCell(r, 2).value = { formula: `COUNTIF(${AM},"FX?")` };
  r++;

  const years = [
    ...new Set(result.transactions.map((t) => t.date.slice(0, 4)).filter((y) => /^\d{4}$/.test(y))),
  ]
    .map(Number)
    .sort((a, b) => b - a);
  const regions = [...new Set(accounts.map((a) => a.reg))].sort();

  if (years.length > 0) {
    r++;
    sm.getCell(r, 1).value = `Spend per year (${base})`;
    sm.getCell(r, 1).font = { bold: true };
    sm.getCell(r, 2).value = 'All';
    sm.getCell(r, 2).font = { bold: true };
    regions.forEach((reg, j) => {
      sm.getCell(r, 3 + j).value = reg;
      sm.getCell(r, 3 + j).font = { bold: true };
    });
    const firstYearRow = r + 1;
    r++;
    for (const y of years) {
      sm.getCell(r, 1).value = y;
      sm.getCell(r, 2).value = { formula: `SUMIFS(${AM},${YR},${y},${CAT},"<>Wallet top-up")` };
      sm.getCell(r, 2).numFmt = moneyFmt;
      regions.forEach((reg, j) => {
        sm.getCell(r, 3 + j).value = {
          formula: `SUMIFS(${AM},${YR},${y},${RG},"${reg}",${CAT},"<>Wallet top-up")`,
        };
        sm.getCell(r, 3 + j).numFmt = moneyFmt;
      });
      r++;
    }
    sm.getCell(r, 1).value = 'Total';
    sm.getCell(r, 1).font = { bold: true };
    for (let c = 2; c < 3 + regions.length; c++) {
      const L = colLetter(c);
      sm.getCell(r, c).value = { formula: `SUM(${L}${firstYearRow}:${L}${r - 1})` };
      sm.getCell(r, c).numFmt = moneyFmt;
      sm.getCell(r, c).font = { bold: true };
    }
  }

  sm.getColumn(1).width = 54;
  for (let c = 2; c <= 6; c++) sm.getColumn(c).width = 15;

  const raw = await wb.xlsx.writeBuffer();
  return new Uint8Array(raw as ArrayBuffer);
}
