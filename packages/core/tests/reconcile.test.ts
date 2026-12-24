import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import {
  checkIgdbProxyHealth,
  chooseIgdbCandidate,
  createEmptyWorkspace,
  detectCsvKind,
  enrichLibraryWithIgdb,
  mergeLibraryScan,
  mergeTransactions,
  parseOrderDetails,
  parsePsnpHtml,
  reassignAccountRegion,
  reconcileWorkspace,
  resolveIgdbProxyUrl,
} from '../src/index.js';
import { buildWorkbookBuffer, importPreviousWorkbook } from '../src/excel.js';

describe('reconcile, parsers & workbook round-trip', () => {
  it('detects igdb_overrides.csv as an override file rather than a scan', () => {
    expect(detectCsvKind('igdb_overrides.csv', 'Name;IgdbID\nResident Evil 4;20065')).toBe('override');
    expect(detectCsvKind('psn-library_UK_2026.csv', 'Name,Platform,TitleID\nHades,PS5,PPSA01')).toBe('library');
    expect(detectCsvKind('psn-transactions_UK_2026.csv', 'Date,Name,Amount,OrderID\n01/01/2026,Hades,£19.99,123')).toBe('transactions');
  });

  it('parses itemized order details including list-price discount pro-rating', () => {
    const exact = 'Payment Method | Charge wallet | £30.00 | DETAILS | Hades | £10.00 | Returnal | £20.00 | Total | £30.00';
    expect(parseOrderDetails(exact, 30)).toEqual([
      ['Hades', 10],
      ['Returnal', 20],
    ]);

    const discounted = 'DETAILS | Game A | £20.00 | Game B | £20.00 | Discount | £10.00 | Total | £30.00';
    expect(parseOrderDetails(discounted, 30)).toEqual([
      ['Game A', 15],
      ['Game B', 15],
    ]);
  });

  it('reconciles multi-region library, basket splits, collections, collisions, wallet, and trophies', async () => {
    const ws = createEmptyWorkspace();
    ws.baseCurrency = 'GBP';
    ws.fxCache.rates['TRY|GBP|2026-01-15'] = 0.02;

    mergeLibraryScan(
      ws,
      [
        {
          name: 'Hades',
          platform: 'PS4/PS5',
          titleId: 'PPSA03355',
          productId: 'EP2125-PPSA03355',
          conceptId: '10002648',
          subscription: 'NONE',
          storeUrl: 'https://store.playstation.com/en-gb/product/EP2125-PPSA03355',
          image: 'https://image.api.playstation.com/hades.png',
          region: 'UK',
          account: 'GamerOne',
          locale: 'en-gb',
          tab: 'recently-purchased',
          reportedTotal: '5',
          scannedAt: '2026-11-20T10:00:00Z',
        },
        {
          name: 'Hades',
          platform: 'PS5',
          titleId: 'PPSA03355',
          productId: 'EP2125-PPSA03355',
          conceptId: '10002648',
          subscription: 'NONE',
          storeUrl: 'https://store.playstation.com/en-tr/product/EP2125-PPSA03355',
          image: '',
          region: 'TR',
          account: 'GamerTR',
          locale: 'en-tr',
          tab: 'recently-purchased',
          reportedTotal: '2',
          scannedAt: '2026-11-20T10:00:00Z',
        },
        {
          name: 'Yakuza 3',
          platform: 'PS4',
          titleId: 'CUSA15325',
          productId: 'EP0177-CUSA15325',
          conceptId: '1',
          subscription: 'NONE',
          storeUrl: '',
          image: '',
          region: 'UK',
          account: 'GamerOne',
          locale: 'en-gb',
          tab: 'recently-purchased',
          reportedTotal: '5',
          scannedAt: '2026-11-20T10:00:00Z',
        },
        {
          name: 'Yakuza 4',
          platform: 'PS4',
          titleId: 'CUSA15326',
          productId: 'EP0177-CUSA15326',
          conceptId: '2',
          subscription: 'NONE',
          storeUrl: '',
          image: '',
          region: 'UK',
          account: 'GamerOne',
          locale: 'en-gb',
          tab: 'recently-purchased',
          reportedTotal: '5',
          scannedAt: '2026-11-20T10:00:00Z',
        },
        // Remake collision test: same name, title numbers > 15,000 apart
        {
          name: 'Resident Evil 4',
          platform: 'PS4',
          titleId: 'CUSA04885',
          productId: 'EP0102-CUSA04885',
          conceptId: '3',
          subscription: 'NONE',
          storeUrl: '',
          image: '',
          region: 'UK',
          account: 'GamerOne',
          locale: 'en-gb',
          tab: 'recently-purchased',
          reportedTotal: '5',
          scannedAt: '2026-11-20T10:00:00Z',
        },
        {
          name: 'Resident Evil 4',
          platform: 'PS4',
          titleId: 'CUSA33388',
          productId: 'EP0102-CUSA33388',
          conceptId: '4',
          subscription: 'NONE',
          storeUrl: '',
          image: '',
          region: 'TR',
          account: 'GamerTR',
          locale: 'en-tr',
          tab: 'recently-purchased',
          reportedTotal: '2',
          scannedAt: '2026-11-20T10:00:00Z',
        },
      ],
      'test-scan.csv',
    );

    mergeTransactions(ws, [
      {
        dateRaw: '10/01/2026',
        name: 'Wallet Funding',
        amountRaw: '£50.00',
        orderId: '1001',
        locale: 'en-gb',
        region: 'UK',
        account: 'GamerOne',
        details: '',
      },
      {
        dateRaw: '15/01/2026',
        name: 'Hades',
        amountRaw: '500,00 TL',
        orderId: '1002',
        locale: 'en-tr',
        region: 'TR',
        account: 'GamerTR',
        details: 'Payment Method | Charge wallet | 500,00 TL | DETAILS | Hades | 500,00 TL | Total | 500,00 TL',
      },
      {
        dateRaw: '16/01/2026',
        name: 'Yakuza Remastered Collection',
        amountRaw: '£15.00',
        orderId: '1003',
        locale: 'en-gb',
        region: 'UK',
        account: 'GamerOne',
        details: 'Payment Method | Charge wallet | £15.00 | DETAILS | Yakuza Remastered Collection | £15.00 | Total | £15.00',
      },
    ]);

    ws.trophies = parsePsnpHtml(`
      <table id="gamesTable">
        <tr>
          <td><a class="title">Hades</a></td>
          <td><div class="progress-bar"><span>100%</span></div></td>
          <td><img class="platinum-18 earned" /></td>
        </tr>
      </table>
    `);

    const result = reconcileWorkspace(ws);
    const hades = result.library.find((g) => g.name === 'Hades')!;
    expect(hades).toBeDefined();
    expect(hades.platforms).toBe('PS4 + PS5'); // verifies '/' split bug fix!
    expect(hades.access).toBe('Purchased');
    expect(hades.pricePaidBase).toBe(10); // 500 TRY * 0.02
    expect(hades.trophyPct).toBe(100);
    expect(hades.platinum).toBe(true);
    expect(hades.completed).toBe(true);

    // Collection split check: Yakuza Remastered Collection (£15 / 3 components = £5 each)
    const y3 = result.library.find((g) => g.name === 'Yakuza 3')!;
    expect(y3.pricePaidBase).toBe(5);
    expect(y3.priceBasis).toBe('Collection split');

    // Collision detection check
    expect(result.matchReview.some((r) => r.kind === 'collision' && r.libraryGame === 'Resident Evil 4')).toBe(true);

    // Wallet reconciliation check (UK: £50 top-up - £15 spend = £35)
    const ukWallet = result.walletSummaries.find((w) => w.wallet === 'UK · GamerOne')!;
    expect(ukWallet.calculatedBalance).toBe(35);

    // Workbook export + re-import round-trip (Universal offline Excel mode!)
    ws.userMeta['hades'] = { status: 'Finished', priority: 'High', rating: 9.5, notes: 'Masterpiece' };
    const reconciledWithMeta = reconcileWorkspace(ws);
    const xlsxBuf = await buildWorkbookBuffer(ws, reconciledWithMeta, { mode: 'universal' });
    expect(xlsxBuf.byteLength).toBeGreaterThan(5000);

    // Inspect redesigned workbook formatting & executive dashboard structure
    const inspectWb = new ExcelJS.Workbook();
    await inspectWb.xlsx.load(xlsxBuf.buffer.slice(xlsxBuf.byteOffset, xlsxBuf.byteOffset + xlsxBuf.byteLength) as ArrayBuffer);
    const summaryWs = inspectWb.getWorksheet('Summary');
    const libraryWs = inspectWb.getWorksheet('Library');
    expect(summaryWs).toBeDefined();
    expect(libraryWs).toBeDefined();
    expect(summaryWs!.views[0]?.showGridLines).toBe(false);
    expect(summaryWs!.properties.tabColor?.argb).toBe('FF0B1E3A');
    expect(libraryWs!.properties.tabColor?.argb).toBe('FF0057D9');
    expect(String(summaryWs!.getCell('A1').value)).toContain('PlayStation Library & Spend Dashboard');

    // KPI card live formulas + precomputed results
    const kpiGames = summaryWs!.getCell('A5').value as ExcelJS.CellFormulaValue;
    const kpiSpend = summaryWs!.getCell('B5').value as ExcelJS.CellFormulaValue;
    const kpiAvg = summaryWs!.getCell('E5').value as ExcelJS.CellFormulaValue;
    const kpiComp = summaryWs!.getCell('F5').value as ExcelJS.CellFormulaValue;
    expect(kpiGames.formula).toContain('COUNTA(');
    expect(kpiGames.result).toBe(reconciledWithMeta.library.length);
    expect(kpiSpend.formula).toContain('SUMIFS(');
    expect(kpiAvg.formula).toContain('IFERROR(');
    expect(kpiComp.formula).toContain('COUNTIF(');

    // Quick Sheet Guide has clickable internal HYPERLINK formulas
    let hasSheetJumpLink = false;
    summaryWs!.eachRow((row) => {
      const val = row.getCell(2).value;
      if (val && typeof val === 'object' && 'formula' in val && String(val.formula).includes("HYPERLINK(\"#'Library'!A1\"")) {
        hasSheetJumpLink = true;
      }
    });
    expect(hasSheetJumpLink).toBe(true);

    // Library formatting & Trophy % (col 9) / Rating (col 11) number formats
    const hadesRowIdx = Array.from({ length: libraryWs!.rowCount - 1 }, (_, i) => i + 2).find(
      (r) => String(libraryWs!.getCell(r, 2).value) === 'Hades',
    );
    expect(hadesRowIdx).toBeDefined();
    expect(libraryWs!.getCell(hadesRowIdx!, 9).numFmt).toBe('0"%"');
    expect(libraryWs!.getCell(hadesRowIdx!, 11).numFmt).toBe('0.0');

    const reimported = await importPreviousWorkbook(xlsxBuf);
    expect(reimported.baseCurrency).toBe('GBP');
    expect(reimported.userMeta['hades']?.status).toBe('Finished');
    expect(reimported.userMeta['hades']?.rating).toBe(9.5);
    expect(reimported.userMeta['hades']?.notes).toBe('Masterpiece');
  });

  it('scores IGDB candidates using title similarity, platform overlap, and year hints', () => {
    const cands = [
      { id: 100, name: 'Resident Evil 4', game_type: 0, first_release_date: Date.UTC(2005, 0, 11) / 1000, platforms: [48] },
      { id: 200, name: 'Resident Evil 4', game_type: 8, first_release_date: Date.UTC(2023, 2, 24) / 1000, platforms: [48, 167] },
    ];
    const withHint = chooseIgdbCandidate(cands, 'Resident Evil 4 (2005)', 'PS4');
    expect(withHint.best?.id).toBe(100);
    expect(withHint.label).toBe('OK');

    const withoutHint = chooseIgdbCandidate(cands, 'Resident Evil 4', 'PS4');
    expect(withoutHint.label).toBe('Check');

    // Empty-string persisted workspace URL must still fall back to defaultUrl cleanly
    expect(resolveIgdbProxyUrl('', '', 'https://psnlx-igdb-proxy.example.workers.dev/')).toBe(
      'https://psnlx-igdb-proxy.example.workers.dev',
    );
    expect(resolveIgdbProxyUrl('   ', 'https://custom.workers.dev/', 'https://default.workers.dev')).toBe(
      'https://custom.workers.dev',
    );

    // Base game (version_parent: null + ratings) beats scoreless edition duplicate
    const edChoice = chooseIgdbCandidate(
      [
        { id: 1, name: 'Elden Ring', game_type: 0, version_parent: 2, platforms: [167] },
        { id: 2, name: 'Elden Ring', game_type: 0, version_parent: null, aggregated_rating: 96, platforms: [167] },
      ],
      'Elden Ring',
      'PS5',
    );
    expect(edChoice.best?.id).toBe(2);
    expect(edChoice.label).toBe('OK');
  });

  it('batch-prefetches pinned IGDB overrides, checks proxy health, and trips circuit breaker on dead proxy', async () => {
    const ws = createEmptyWorkspace();
    ws.overrides.igdbOverrides['*|hades'] = 113112;
    ws.overrides.igdbOverrides['*|returnal'] = 134582;
    mergeLibraryScan(ws, [
      { name: 'Hades', platform: 'PS5', titleId: 'PPSA01', productId: 'P1', conceptId: '', subscription: 'NONE', storeUrl: '', image: '', region: 'UK', account: 'A', locale: 'en-gb', tab: 'recently-purchased', reportedTotal: '', scannedAt: '2026-12-23' },
      { name: 'Returnal', platform: 'PS5', titleId: 'PPSA02', productId: 'P2', conceptId: '', subscription: 'NONE', storeUrl: '', image: '', region: 'UK', account: 'A', locale: 'en-gb', tab: 'recently-purchased', reportedTotal: '', scannedAt: '2026-12-23' },
    ]);
    const rec = reconcileWorkspace(ws);

    const requestedUrls: string[] = [];
    const mockFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith('/health')) {
        return new Response(JSON.stringify({ ok: true, configured: true }), { status: 200 });
      }
      if (url.includes('/games?ids=')) {
        return new Response(
          JSON.stringify({
            results: [
              { id: 113112, name: 'Hades', slug: 'hades', aggregated_rating: 93.4, game_type: 0 },
              { id: 134582, name: 'Returnal', slug: 'returnal', aggregated_rating: 86.2, game_type: 0 },
            ],
          }),
          { status: 200, headers: { 'X-Cache': 'HIT' } },
        );
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;

    const health = await checkIgdbProxyHealth('https://proxy.example/', mockFetch);
    expect(health.ok).toBe(true);
    expect(health.configured).toBe(true);

    const res = await enrichLibraryWithIgdb(ws, rec.library, {
      proxyUrl: 'https://proxy.example',
      fetchFn: mockFetch,
      minMissIntervalMs: 0,
    });
    // Both pinned IDs resolved via a single batch /games?ids= call (no per-game /game/:id calls!)
    expect(requestedUrls.filter((u) => u.includes('/games?ids='))).toHaveLength(1);
    expect(requestedUrls.filter((u) => u.includes('/game/'))).toHaveLength(0);
    expect(res.enriched.find((g) => g.name === 'Hades')?.criticIgdb).toBe(93.4);
    expect(res.enriched.find((g) => g.name === 'Returnal')?.criticIgdb).toBe(86.2);

    // Dead proxy trips circuit breaker after 3 consecutive errors instead of calling all 5
    const ws2 = createEmptyWorkspace();
    mergeLibraryScan(
      ws2,
      ['G1', 'G2', 'G3', 'G4', 'G5'].map((name, i) => ({
        name,
        platform: 'PS5',
        titleId: `PPSA0${i}`,
        productId: `PR${i}`,
        conceptId: '',
        subscription: 'NONE',
        storeUrl: '',
        image: '',
        region: 'UK',
        account: 'A',
        locale: 'en-gb',
        tab: 'recently-purchased',
        reportedTotal: '',
        scannedAt: '2026-12-23',
      })),
    );
    const rec2 = reconcileWorkspace(ws2);
    let failCalls = 0;
    const deadFetch = (async () => {
      failCalls++;
      return new Response('Service Unavailable', { status: 503 });
    }) as unknown as typeof fetch;
    const deadRes = await enrichLibraryWithIgdb(ws2, rec2.library, {
      proxyUrl: 'https://dead.example',
      fetchFn: deadFetch,
      minMissIntervalMs: 0,
    });
    expect(failCalls).toBe(3);
    expect(deadRes.aborted).toBe(true);
    expect(deadRes.abortedReason).toContain('3 consecutive');
  });

  it('upgrades unpriced Order History placeholders when priced Transaction History arrives for the same Order ID', () => {
    const ws = createEmptyWorkspace();
    // 1. User scans Order History first (no price)
    mergeTransactions(ws, [
      {
        dateRaw: '5 December 2026',
        name: 'Amnesia: The Bunker',
        amountRaw: '',
        orderId: '787097964925852',
        locale: 'en-gb',
        region: 'UK',
        account: 'GamerOne',
        details: '',
      },
    ]);
    expect(ws.transactions).toHaveLength(1);
    expect(ws.transactions[0]!.amount).toBeNull();

    // 2. User later scans Transaction History (has real price)
    mergeTransactions(ws, [
      {
        dateRaw: '05/12/2026',
        name: 'Amnesia: The Bunker',
        amountRaw: '£19.99',
        orderId: '787097964925852',
        locale: 'en-gb',
        region: 'UK',
        account: 'GamerOne',
        details: 'Payment Method | Charge wallet | £19.99 | DETAILS | Amnesia: The Bunker | £19.99 | Total | £19.99',
      },
    ]);
    expect(ws.transactions).toHaveLength(1);
    expect(ws.transactions[0]!.amount).toBe(19.99);

    // 3. Re-scanning Order History again never duplicates the priced record
    mergeTransactions(ws, [
      {
        dateRaw: '5 December 2026',
        name: 'Amnesia: The Bunker',
        amountRaw: '',
        orderId: '787097964925852',
        locale: 'en-gb',
        region: 'UK',
        account: 'GamerOne',
        details: '',
      },
    ]);
    expect(ws.transactions).toHaveLength(1);
    expect(ws.transactions[0]!.amount).toBe(19.99);
  });

  it('parses UK (DD/MM/YYYY) and US (MM/DD/YYYY) transaction dates independently in the same batch', () => {
    const ws = createEmptyWorkspace();
    mergeTransactions(ws, [
      {
        dateRaw: '04/09/2026', // 4 September 2026 in en-gb
        name: 'UK Game',
        amountRaw: '£10.00',
        orderId: '5001',
        locale: 'en-gb',
        region: 'UK',
        account: 'GamerUK',
        details: '',
      },
      {
        dateRaw: '04/09/2026', // April 9, 2026 in en-us
        name: 'US Game',
        amountRaw: '$10.00',
        orderId: '5002',
        locale: 'en-us',
        region: 'US',
        account: 'GamerUS',
        details: '',
      },
    ]);
    const uk = ws.transactions.find((t) => t.orderId === '5001')!;
    const us = ws.transactions.find((t) => t.orderId === '5002')!;
    expect(uk.date).toBe('2026-09-04');
    expect(us.date).toBe('2026-04-09');
  });

  it('marks a full library scan complete when Sony reportedTotal slightly exceeds rendered tiles, and supports reassignAccountRegion', () => {
    const ws = createEmptyWorkspace();
    // Simulate a 20-game account where Sony reports 21 in the header
    const rows = Array.from({ length: 20 }, (_, i) => ({
      name: `Game ${i + 1}`,
      platform: 'PS5',
      titleId: `PPSA${String(10000 + i)}`,
      productId: `UP0001-PPSA${String(10000 + i)}`,
      conceptId: '',
      subscription: 'NONE',
      storeUrl: `https://store.playstation.com/en-gb/product/UP0001-PPSA${String(10000 + i)}`,
      image: '',
      region: 'UK', // Initially mis-allocated to UK due to browser locale
      account: 'SecondAccount',
      locale: 'en-gb',
      tab: 'recently-purchased',
      reportedTotal: '21',
      scannedAt: '2026-12-22T12:00:00Z',
    }));

    mergeLibraryScan(ws, rows, 'extension-capture', false);
    expect(ws.scans).toHaveLength(1);
    expect(ws.scans[0]!.complete).toBe('Yes');

    // Reassign SecondAccount from UK -> US
    const moved = reassignAccountRegion(ws, 'UK', 'SecondAccount', 'US');
    expect(moved.editionsMoved).toBe(20);
    expect(moved.scansMoved).toBe(1);
    expect(ws.editions.every((e) => e.region === 'US')).toBe(true);
    expect(ws.editions[0]!.storeLink).toContain('/en-us/');
    expect(ws.scans[0]!.region).toBe('US');
  });

  it('splits Bundle: A + B inside itemized order details, blocks Add-on bundles from hijacking base games, and resolves PlayStation Plus Editions', () => {
    const ws = createEmptyWorkspace();
    mergeLibraryScan(
      ws,
      [
        {
          name: 'South Park™: The Stick of Truth™',
          platform: 'PS4',
          titleId: 'CUSA04768',
          productId: 'EP0001-CUSA04768',
          conceptId: '',
          subscription: 'NONE',
          storeUrl: '',
          image: '',
          region: 'UK',
          account: 'GamerUK',
          locale: 'en-gb',
          tab: 'recently-purchased',
          reportedTotal: '4',
          scannedAt: '2026-12-23T00:00:00Z',
        },
        {
          name: 'South Park™: The Fractured But Whole™',
          platform: 'PS4',
          titleId: 'CUSA04323',
          productId: 'EP0001-CUSA04323',
          conceptId: '',
          subscription: 'NONE',
          storeUrl: '',
          image: '',
          region: 'UK',
          account: 'GamerUK',
          locale: 'en-gb',
          tab: 'recently-purchased',
          reportedTotal: '4',
          scannedAt: '2026-12-23T00:00:00Z',
        },
        {
          name: 'Mortal Kombat 11',
          platform: 'PS5',
          titleId: 'PPSA01618',
          productId: 'EP1018-PPSA01618',
          conceptId: '',
          subscription: 'PS_PLUS',
          storeUrl: '',
          image: '',
          region: 'TR',
          account: 'GamerTR',
          locale: 'en-tr',
          tab: 'recently-purchased',
          reportedTotal: '1',
          scannedAt: '2026-12-23T00:00:00Z',
        },
        {
          name: 'Call of Duty®: Black Ops 4',
          platform: 'PS4',
          titleId: 'CUSA12443',
          productId: 'EP0002-CUSA12443',
          conceptId: '',
          subscription: 'PS_PLUS',
          storeUrl: '',
          image: '',
          region: 'UK',
          account: 'GamerUK',
          locale: 'en-gb',
          tab: 'recently-purchased',
          reportedTotal: '4',
          scannedAt: '2026-12-23T00:00:00Z',
        },
      ],
      'test.csv',
    );

    mergeTransactions(ws, [
      {
        dateRaw: '23/06/2021',
        name: 'Bundle: South Park™ : The Stick of Truth™ + The Fractured but Whole™',
        amountRaw: '£14.99',
        orderId: '9001',
        locale: 'en-gb',
        region: 'UK',
        account: 'GamerUK',
        details:
          'DETAILS | Bundle: South Park™ : The Stick of Truth™ + The Fractured but Whole™ | £14.99 | Total | £14.99',
      },
      {
        dateRaw: '28/09/2022',
        name: 'Mortal Kombat 11 Ultimate Add-On Bundle',
        amountRaw: '115,17 TL',
        orderId: '9002',
        locale: 'en-tr',
        region: 'TR',
        account: 'GamerTR',
        details: 'DETAILS | Mortal Kombat 11 Ultimate Add-On Bundle | 115,17 TL | Total | 115,17 TL',
      },
      {
        dateRaw: '06/07/2021',
        name: 'Call of Duty®: Black Ops 4 - PlayStation®Plus Edition',
        amountRaw: '£0.00',
        orderId: '9003',
        locale: 'en-gb',
        region: 'UK',
        account: 'GamerUK',
        details: '',
      },
    ]);

    const res = reconcileWorkspace(ws);
    const sot = res.library.find((g) => g.name.includes('Stick of Truth'))!;
    const fbw = res.library.find((g) => g.name.includes('Fractured'))!;
    expect(sot.access).toBe('Purchased');
    expect(fbw.access).toBe('Purchased');
    expect(sot.pricePaidOriginal).toBe(7.5);
    expect(fbw.pricePaidOriginal).toBe(7.5);

    const mk11 = res.library.find((g) => g.name === 'Mortal Kombat 11')!;
    expect(mk11.access).toBe('PS Plus');
    expect(mk11.pricePaidOriginal).toBeNull();

    const bo4 = res.library.find((g) => g.name.includes('Black Ops 4'))!;
    expect(bo4.acquired).toBe('2021-07-06');
    expect(res.matchReview.filter((r) => r.kind === 'ambiguous')).toHaveLength(0);
  });
});
