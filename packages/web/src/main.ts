import './styles.css';
import {
  ALL_TYPES,
  baseKey,
  checkIgdbProxyHealth,
  collectNeededFxPairs,
  collKey,
  createEmptyWorkspace,
  CURRENCY_SYMBOL,
  DEFAULT_IGDB_PROXY_URL,
  detectCsvKind,
  enrichLibraryWithIgdb,
  formatMoney,
  hydrateFxRates,
  igdbNorm,
  lookupFxRate,
  mergeLibraryScan,
  mergeTransactions,
  norm,
  parseLibraryCsv,
  parsePsnpHtml,
  parseTransactionsCsv,
  parseTrophyCsv,
  parseWorkspaceBackup,
  PRIORITIES,
  reassignAccountRegion,
  reconcileWorkspace,
  REGION_CURRENCY,
  resolveIgdbProxyUrl,
  serializeWorkspaceBackup,
  STATUSES,
  toCsv,
  type ItemType,
  type LibraryGame,
  type PersistedWorkspace,
  type PlayStatus,
  type Priority,
  type ReconcileResult,
} from '@psnlx/core';
import type { WorkbookMode } from '@psnlx/core/excel';
import {
  isRunningInExtension,
  loadWorkspace,
  reassignCapturedRegionInExtension,
  resetAllData,
  saveWorkspace,
  watchExtensionCaptures,
} from './bridge.js';
import { buildSampleWorkspace } from './demoData.js';

type TabId = 'library' | 'spend' | 'review' | 'import' | 'export';
type FilterId = 'all' | 'purchased' | 'psplus' | 'backlog' | 'playing' | 'finished' | 'platinum';
type SortId = 'name' | 'acquired' | 'price' | 'trophy' | 'igdb';
type ThemePref = 'system' | 'light' | 'dark';

const COMMON_REGIONS = [
  'UK',
  'US',
  'TR',
  'EU',
  'CA',
  'AU',
  'NZ',
  'JP',
  'IN',
  'BR',
  'PL',
  'DE',
  'FR',
  'ES',
  'IT',
  'HK',
  'SG',
  'KR',
  'MX',
  'ZA',
  'CH',
  'SE',
  'NO',
  'DK',
];

const COMMON_CURRENCIES = [
  'GBP',
  'USD',
  'EUR',
  'CAD',
  'AUD',
  'TRY',
  'JPY',
  'BRL',
  'PLN',
  'CHF',
  'NZD',
  'HKD',
  'INR',
  'KRW',
  'SEK',
  'NOK',
  'DKK',
  'SGD',
  'MXN',
  'ZAR',
];

let workspace: PersistedWorkspace = createEmptyWorkspace();
let reconciled: ReconcileResult = reconcileWorkspace(workspace);
let activeTab: TabId = 'library';
let libraryFilter: FilterId = 'all';
let libraryPlatformFilter = 'all';
let libraryRegionFilter = 'all';
let librarySort: SortId = 'name';
let libraryViewMode: 'grid' | 'table' = 'grid';
let searchQuery = '';
let txSearchQuery = '';
let txCategoryFilter = 'all';
let themePref: ThemePref = (localStorage.getItem('psnlx_theme') as ThemePref) || 'system';
let busyMessage = '';
let igdbAbortController: AbortController | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;

function applyTheme(pref: ThemePref) {
  themePref = pref;
  try {
    localStorage.setItem('psnlx_theme', pref);
  } catch {
    // Ignore storage errors
  }
  const root = document.documentElement;
  if (pref === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', pref);
}

function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => {
    const map: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return map[c] ?? c;
  });
}

function showToast(msg: string) {
  let el = document.getElementById('psnlx-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'psnlx-toast';
    el.className = 'toast';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el?.classList.remove('show'), 4200);
}

function downloadBlob(filename: string, content: BlobPart, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2500);
}

function attachDialogLightDismiss(dialog: HTMLDialogElement) {
  if ('closedBy' in HTMLDialogElement.prototype) return;
  const outside = (e: PointerEvent) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  dialog.addEventListener('pointerdown', (e) => {
    pressedOutside = outside(e);
  });
  dialog.addEventListener('pointerup', (e) => {
    if (pressedOutside && outside(e)) dialog.close();
  });
}

async function recomputeAndSave(persist = true) {
  reconciled = reconcileWorkspace(workspace);
  // Apply cached IGDB matches immediately offline so ratings never disappear after a filter/edit
  if (Object.keys(workspace.igdbCache).length > 0 || Object.keys(workspace.overrides.igdbOverrides).length > 0) {
    const { enriched, review } = await enrichLibraryWithIgdb(workspace, reconciled.library, {
      offlineOnly: true,
    });
    reconciled.library = enriched;
    reconciled.igdbReview = review;
  }
  if (persist) {
    await saveWorkspace(workspace);
  }
  render();
}

function getFilteredGames(): LibraryGame[] {
  const q = searchQuery.trim().toLowerCase();
  const list = reconciled.library.filter((g) => {
    if (q) {
      const hay = `${g.name} ${g.platforms} ${g.regions} ${g.notes} ${g.access}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (libraryPlatformFilter !== 'all') {
      const plats = g.platforms.split('+').map((p) => p.trim().toUpperCase());
      if (!plats.includes(libraryPlatformFilter)) return false;
    }
    if (libraryRegionFilter !== 'all') {
      const regs = g.regions.split(',').map((r) => r.trim().toUpperCase());
      if (!regs.includes(libraryRegionFilter)) return false;
    }
    switch (libraryFilter) {
      case 'purchased':
        return g.access === 'Purchased';
      case 'psplus':
        return g.access === 'PS Plus';
      case 'backlog':
        return !g.played && (g.status === '' || g.status === 'Backlog');
      case 'playing':
        return g.status === 'Playing';
      case 'finished':
        return g.completed;
      case 'platinum':
        return g.platinum;
      default:
        return true;
    }
  });

  list.sort((a, b) => {
    switch (librarySort) {
      case 'acquired':
        return (b.acquired || '').localeCompare(a.acquired || '') || a.name.localeCompare(b.name);
      case 'price':
        return (b.pricePaidBase ?? -1) - (a.pricePaidBase ?? -1) || a.name.localeCompare(b.name);
      case 'trophy':
        return (b.trophyPct ?? -1) - (a.trophyPct ?? -1) || a.name.localeCompare(b.name);
      case 'igdb':
        return (b.criticIgdb ?? b.usersIgdb ?? -1) - (a.criticIgdb ?? a.usersIgdb ?? -1) || a.name.localeCompare(b.name);
      default:
        return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    }
  });
  return list;
}

function computeTotalSpendBase(): {
  total: number;
  subs: number;
  topUps: number;
  missingFx: number;
  byYear: Array<{ year: string; amount: number }>;
  byAccount: Array<{ label: string; amount: number }>;
  byCategory: Array<{ category: string; amount: number }>;
} {
  const base = reconciled.baseCurrency;
  let total = 0;
  let subs = 0;
  let topUps = 0;
  let missingFx = 0;
  const yearMap = new Map<string, number>();
  const acctMap = new Map<string, number>();
  const catMap = new Map<string, number>();

  for (const t of reconciled.transactions) {
    if (t.amount === null) continue;
    const cur = (t.currency || REGION_CURRENCY[t.region] || base).toUpperCase();
    let valBase: number | null = null;
    if (t.amount === 0) valBase = 0;
    else if (cur === base) valBase = t.amount;
    else {
      const rate = lookupFxRate(workspace.fxCache, cur, base, t.date);
      if (rate !== null) valBase = t.amount * rate;
      else missingFx++;
    }
    if (valBase === null) continue;

    if (t.category === 'Wallet top-up') {
      topUps += valBase;
      continue;
    }
    total += valBase;
    if (t.category === 'Subscription') subs += valBase;
    const yr = t.date.slice(0, 4);
    if (/^\d{4}$/.test(yr)) yearMap.set(yr, (yearMap.get(yr) ?? 0) + valBase);
    const label = t.account ? `${t.region} · ${t.account}` : t.region || 'Unknown';
    acctMap.set(label, (acctMap.get(label) ?? 0) + valBase);
    const cat = t.category || 'Other';
    catMap.set(cat, (catMap.get(cat) ?? 0) + valBase);
  }

  return {
    total: Math.round(total * 100) / 100,
    subs: Math.round(subs * 100) / 100,
    topUps: Math.round(topUps * 100) / 100,
    missingFx,
    byYear: [...yearMap.entries()]
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([year, amount]) => ({ year, amount: Math.round(amount * 100) / 100 })),
    byAccount: [...acctMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([label, amount]) => ({ label, amount: Math.round(amount * 100) / 100 })),
    byCategory: [...catMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([category, amount]) => ({ category, amount: Math.round(amount * 100) / 100 })),
  };
}

// ---- File Import Handler ---------------------------------------------------------------

async function handleImportedFiles(files: FileList | File[]) {
  const list = [...files];
  if (list.length === 0) return;

  let libCount = 0;
  let txCount = 0;
  let trophyCount = 0;
  let wbCount = 0;
  let backupLoaded = false;

  for (const file of list) {
    const lower = file.name.toLowerCase();
    try {
      if (lower.endsWith('.json')) {
        const text = await file.text();
        workspace = parseWorkspaceBackup(text);
        backupLoaded = true;
      } else if (lower.endsWith('.xlsx') || lower.endsWith('.xlsm')) {
        const buf = await file.arrayBuffer();
        const { importPreviousWorkbook } = await import('@psnlx/core/excel');
        const prev = await importPreviousWorkbook(buf);
        if (prev.baseCurrency && !workspace.baseCurrency) workspace.baseCurrency = prev.baseCurrency;
        if (prev.editions.length > 0 && workspace.editions.length === 0) {
          workspace.editions = prev.editions;
        } else {
          for (const e of prev.editions) {
            if (!workspace.editions.some((x) => x.titleId && x.titleId === e.titleId && x.region === e.region)) {
              workspace.editions.push(e);
            }
          }
        }
        for (const t of prev.transactions) workspace.transactions.push(t);
        for (const lt of prev.legacyTransactions) workspace.legacyTransactions.push(lt);
        for (const s of prev.scans) workspace.scans.push(s);
        for (const c of prev.changes) workspace.changes.push(c);
        workspace.userMeta = { ...prev.userMeta, ...workspace.userMeta };
        wbCount++;
      } else if (lower.endsWith('.html') || lower.endsWith('.htm')) {
        const text = await file.text();
        const trophies = parsePsnpHtml(text);
        workspace.trophies = [...workspace.trophies, ...trophies];
        trophyCount += trophies.length;
      } else if (lower.endsWith('.csv')) {
        const text = await file.text();
        const kind = detectCsvKind(file.name, text);
        if (kind === 'transactions') {
          const rows = parseTransactionsCsv(text);
          mergeTransactions(workspace, rows);
          txCount += rows.length;
        } else if (kind === 'trophies') {
          const rows = parseTrophyCsv(text);
          workspace.trophies = [...workspace.trophies, ...rows];
          trophyCount += rows.length;
        } else if (kind === 'library' || kind === 'unknown') {
          const rows = parseLibraryCsv(text);
          if (rows.length > 0) {
            mergeLibraryScan(workspace, rows, file.name, false);
            libCount += rows.length;
          }
        }
      }
    } catch (err) {
      showToast(`Could not read ${file.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  await recomputeAndSave(true);

  if (backupLoaded) {
    showToast(`Restored backup (${reconciled.library.length} games).`);
  } else {
    const parts = [
      libCount ? `${libCount} library rows` : '',
      txCount ? `${txCount} transactions` : '',
      trophyCount ? `${trophyCount} trophy entries` : '',
      wbCount ? `${wbCount} previous workbook` : '',
    ].filter(Boolean);
    showToast(parts.length ? `Imported ${parts.join(', ')}.` : 'No recognized rows found.');
  }

  // Automatically hydrate FX rates in the background if multi-currency transactions exist
  void refreshFx(true);
  if (reconciled.library.length > 0 && activeTab === 'import') {
    activeTab = 'library';
    render();
  }
}

function hasMissingFxRates(): boolean {
  const base = reconciled.baseCurrency;
  const pairs = collectNeededFxPairs(reconciled.transactions, base);
  return pairs.some((p) => lookupFxRate(workspace.fxCache, p.currency, base, p.date) === null);
}

async function refreshFx(silent = false) {
  const base = reconciled.baseCurrency;
  if (!silent) {
    busyMessage = `Fetching ECB historical FX rates to ${base}…`;
    render();
  }
  const res = await hydrateFxRates(workspace.fxCache, reconciled.transactions, base);
  busyMessage = '';
  if (res.fetched > 0 || !silent) {
    await recomputeAndSave(true);
  }
  if (!silent) {
    showToast(
      res.missing === 0
        ? `All currency rates updated to ${base} (${res.fetched} fetched).`
        : `Fetched ${res.fetched} rates; ${res.missing} dates still missing.`,
    );
  }
}

async function testIgdbProxy() {
  const proxyInp = document.getElementById('s-igdb-proxy') as HTMLInputElement | null;
  const candidate = proxyInp ? proxyInp.value.trim() : workspace.igdbProxyUrl;
  const effectiveProxy = resolveIgdbProxyUrl(candidate);
  if (!effectiveProxy) {
    showToast('Enter an IGDB Proxy URL first.');
    return;
  }
  showToast('Testing IGDB Proxy…');
  const health = await checkIgdbProxyHealth(effectiveProxy);
  showToast(health.ok && health.configured ? `✓ ${health.message}` : `⚠ ${health.message}`);
}

async function runIgdbSync() {
  const effectiveProxy = resolveIgdbProxyUrl(workspace.igdbProxyUrl);
  if (!effectiveProxy) {
    showToast('Add your IGDB Proxy URL in Export & Settings first.');
    activeTab = 'export';
    render();
    return;
  }
  if (igdbAbortController) return;
  igdbAbortController = new AbortController();
  busyMessage = 'Fetching IGDB critic & user ratings…';
  render();
  try {
    const { enriched, review, newLookups, aborted, abortedReason } = await enrichLibraryWithIgdb(
      workspace,
      reconciled.library,
      {
        proxyUrl: effectiveProxy,
        signal: igdbAbortController.signal,
        onProgress: (done, total, title) => {
          if (done % 3 === 0 || done === total) {
            busyMessage = `IGDB ratings: ${done}/${total} (${title})`;
            const bannerText = document.getElementById('busy-banner-text');
            if (bannerText) bannerText.textContent = `⏳ ${busyMessage}`;
          }
        },
      },
    );
    reconciled.library = enriched;
    reconciled.igdbReview = review;
    await saveWorkspace(workspace);
    showToast(
      aborted
        ? `${abortedReason ?? 'IGDB sync stopped'} (${newLookups} lookups cached).`
        : `IGDB sync finished (${newLookups} new lookups, ${review.length} to review).`,
    );
  } finally {
    igdbAbortController = null;
    busyMessage = '';
    render();
  }
}

async function exportWorkbook(mode: WorkbookMode) {
  try {
    if (hasMissingFxRates()) {
      busyMessage = `Fetching historical ECB exchange rates to ${reconciled.baseCurrency}…`;
      render();
      const fxRes = await hydrateFxRates(workspace.fxCache, reconciled.transactions, reconciled.baseCurrency);
      if (fxRes.fetched > 0) {
        await recomputeAndSave(true);
      }
    }
    busyMessage = 'Building your Excel workbook…';
    render();
    const { buildWorkbookBuffer } = await import('@psnlx/core/excel');
    const bytes = await buildWorkbookBuffer(workspace, reconciled, { mode });
    const today = new Date().toISOString().slice(0, 10);
    const suffix = mode === 'google-sheets' ? '_GoogleSheets' : '';
    downloadBlob(
      `PlayStation-Game-Collection_${today}${suffix}.xlsx`,
      bytes as unknown as BlobPart,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    showToast(`Downloaded Excel workbook (${mode === 'universal' ? 'Works in Excel, Numbers & Sheets' : 'Google Sheets live formulas'}).`);
  } catch (err) {
    showToast(`Export error: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    busyMessage = '';
    render();
  }
}

// ---- Native <dialog> Modals ------------------------------------------------------------

function openRandomPickDialog() {
  const existing = document.getElementById('random-pick-dialog') as HTMLDialogElement | null;
  existing?.remove();

  const visible = getFilteredGames();
  const backlogPool = visible.filter((g) => !g.played && (g.status === '' || g.status === 'Backlog'));
  const pool = backlogPool.length > 0 ? backlogPool : visible;
  if (pool.length === 0) {
    showToast('No games available in the current filter.');
    return;
  }

  let picked = pool[Math.floor(Math.random() * pool.length)]!;
  const dialog = document.createElement('dialog');
  dialog.id = 'random-pick-dialog';
  dialog.setAttribute('closedby', 'any');
  dialog.setAttribute('aria-labelledby', 'pick-title');

  const draw = () => {
    const initials = picked.name.slice(0, 2).toUpperCase();
    dialog.innerHTML = `
      <div class="dialog-head">
        <h1 id="pick-title" style="font-size:1.1rem">🎲 Next Game to Play</h1>
        <button type="button" class="btn btn-sm" id="pick-close" aria-label="Close">✕</button>
      </div>
      <div class="dialog-body">
        <div style="display:flex;gap:0.9rem;align-items:center">
          ${
            picked.imageUrl
              ? `<img class="cover-thumb" src="${esc(picked.imageUrl)}" alt="" />`
              : `<div class="cover-thumb" aria-hidden="true">${esc(initials)}</div>`
          }
          <div style="min-inline-size:0">
            <div style="font-size:1.1rem;font-weight:800">${esc(picked.name)}</div>
            <div class="pill-row">
              ${picked.platforms ? `<span class="pill">${esc(picked.platforms)}</span>` : ''}
              <span class="pill">${esc(picked.access)}</span>
              ${picked.regions ? `<span class="pill">${esc(picked.regions)}</span>` : ''}
              ${picked.criticIgdb != null ? `<span class="pill">IGDB ${picked.criticIgdb}</span>` : ''}
            </div>
          </div>
        </div>
        <p class="small muted" style="margin:0">Picked randomly from ${pool.length} ${backlogPool.length > 0 ? 'unplayed backlog' : 'filtered'} game${pool.length === 1 ? '' : 's'}.</p>
      </div>
      <div class="dialog-foot">
        <button type="button" class="btn" id="pick-again">🎲 Pick Another</button>
        <button type="button" class="btn btn-primary" id="pick-play" autofocus>▶ Mark as Playing</button>
      </div>
    `;
    dialog.querySelector('#pick-close')?.addEventListener('click', () => dialog.close());
    dialog.querySelector('#pick-again')?.addEventListener('click', () => {
      if (pool.length > 1) {
        const nextCandidates = pool.filter((g) => g.key !== picked.key);
        picked = nextCandidates[Math.floor(Math.random() * nextCandidates.length)]!;
      }
      draw();
    });
    dialog.querySelector('#pick-play')?.addEventListener('click', async () => {
      const k = norm(picked.name);
      workspace.userMeta[k] = { ...workspace.userMeta[k], status: 'Playing' };
      dialog.close();
      await recomputeAndSave(true);
      showToast(`Marked "${picked.name}" as Playing — have fun!`);
    });
  };

  document.body.appendChild(dialog);
  attachDialogLightDismiss(dialog);
  draw();
  dialog.showModal();
}

function openGameModal(game: LibraryGame) {
  const existing = document.getElementById('game-edit-dialog') as HTMLDialogElement | null;
  existing?.remove();

  const currentType =
    workspace.overrides.typeOverrides[norm(game.name)] ??
    workspace.editions.find((e) => norm(e.name) === norm(game.name))?.type ??
    'Game';

  const dialog = document.createElement('dialog');
  dialog.id = 'game-edit-dialog';
  dialog.setAttribute('closedby', 'any');
  dialog.setAttribute('aria-labelledby', 'game-edit-title');
  dialog.innerHTML = `
    <div class="dialog-head">
      <h1 id="game-edit-title" style="font-size:1.1rem">${esc(game.name)}</h1>
      <button type="button" class="btn btn-sm" id="dlg-close" aria-label="Close">✕</button>
    </div>
    <form method="dialog" id="game-edit-form">
      <div class="dialog-body">
        <div class="pill-row">
          <span class="pill">${esc(game.platforms || 'PlayStation')}</span>
          <span class="pill">${esc(game.access)}</span>
          ${game.regions ? `<span class="pill">${esc(game.regions)}</span>` : ''}
          ${game.acquired ? `<span class="pill">Acquired ${esc(game.acquired)}</span>` : ''}
          ${game.pricePaidBase !== null ? `<span class="pill">${esc(formatMoney(game.pricePaidBase, reconciled.baseCurrency))}</span>` : ''}
        </div>
        <div class="grid-2">
          <div class="field-group">
            <label for="f-status">Play Status</label>
            <select id="f-status" class="select">
              <option value="">Not set</option>
              ${STATUSES.map((s) => `<option value="${esc(s)}" ${game.status === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
            </select>
          </div>
          <div class="field-group">
            <label for="f-priority">Backlog Priority</label>
            <select id="f-priority" class="select">
              <option value="">Not set</option>
              ${PRIORITIES.map((p) => `<option value="${esc(p)}" ${game.priority === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}
            </select>
          </div>
          <div class="field-group">
            <label for="f-rating">Personal Rating (0–10)</label>
            <input id="f-rating" class="input" type="number" min="0" max="10" step="0.5" value="${game.rating ?? ''}" placeholder="e.g. 8.5" />
          </div>
          <div class="field-group">
            <label for="f-type">Item Category</label>
            <select id="f-type" class="select">
              ${ALL_TYPES.map((t) => `<option value="${esc(t)}" ${currentType === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="field-group">
          <label for="f-notes">Personal Notes</label>
          <textarea id="f-notes" class="textarea" rows="3" placeholder="DLC owned, co-op notes, thoughts…">${esc(game.notes)}</textarea>
        </div>
        <div style="display:flex;gap:0.8rem;flex-wrap:wrap;font-size:0.85rem">
          ${game.storeLink ? `<a href="${esc(game.storeLink)}" target="_blank" rel="noopener">Open in PlayStation Store ↗</a>` : ''}
          ${game.igdbUrl ? `<a href="${esc(game.igdbUrl)}" target="_blank" rel="noopener">View on IGDB ↗</a>` : ''}
        </div>
      </div>
      <div class="dialog-foot">
        <button type="button" class="btn" id="dlg-cancel">Cancel</button>
        <button type="submit" class="btn btn-primary" autofocus>Save Changes</button>
      </div>
    </form>
  `;

  document.body.appendChild(dialog);
  attachDialogLightDismiss(dialog);

  dialog.querySelector('#dlg-close')?.addEventListener('click', () => dialog.close());
  dialog.querySelector('#dlg-cancel')?.addEventListener('click', () => dialog.close());
  dialog.querySelector('#game-edit-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const status = (dialog.querySelector('#f-status') as HTMLSelectElement).value as PlayStatus;
    const priority = (dialog.querySelector('#f-priority') as HTMLSelectElement).value as Priority;
    const ratingStr = (dialog.querySelector('#f-rating') as HTMLInputElement).value.trim();
    const rating = ratingStr ? Math.max(0, Math.min(10, Number.parseFloat(ratingStr))) : null;
    const type = (dialog.querySelector('#f-type') as HTMLSelectElement).value as ItemType;
    const notes = (dialog.querySelector('#f-notes') as HTMLTextAreaElement).value.trim();

    const k = norm(game.name);
    workspace.userMeta[k] = {
      ...workspace.userMeta[k],
      status,
      priority,
      rating: rating !== null && !Number.isNaN(rating) ? rating : null,
      notes,
    };
    if (type !== currentType) {
      workspace.overrides.typeOverrides[k] = type;
    }
    dialog.close();
    await recomputeAndSave(true);
    showToast(`Saved changes for ${game.name}.`);
  });

  dialog.showModal();
}

function openConfirmResetDialog() {
  const existing = document.getElementById('confirm-reset-dialog') as HTMLDialogElement | null;
  existing?.remove();

  const dialog = document.createElement('dialog');
  dialog.id = 'confirm-reset-dialog';
  dialog.setAttribute('aria-labelledby', 'reset-title');
  dialog.innerHTML = `
    <div class="dialog-head">
      <h1 id="reset-title" style="font-size:1.1rem">Clear All Local PSNLX Data?</h1>
    </div>
    <div class="dialog-body">
      <p>This removes all locally stored games, transactions, notes, and overrides from this browser. Your PlayStation account is never affected.</p>
    </div>
    <div class="dialog-foot">
      <button type="button" class="btn" id="reset-cancel" autofocus>Cancel</button>
      <button type="button" class="btn btn-danger" id="reset-confirm">Clear Everything</button>
    </div>
  `;
  document.body.appendChild(dialog);
  dialog.querySelector('#reset-cancel')?.addEventListener('click', () => dialog.close());
  dialog.querySelector('#reset-confirm')?.addEventListener('click', async () => {
    dialog.close();
    await resetAllData();
    workspace = createEmptyWorkspace();
    await recomputeAndSave(false);
    showToast('All local data cleared.');
  });
  dialog.showModal();
}

// ---- Tab Views -------------------------------------------------------------------------

function statusPillClass(status: string): string {
  if (status === 'Playing') return 'pill-playing';
  if (status === 'Finished') return 'pill-finished';
  if (status === 'Dropped') return 'pill-dropped';
  return '';
}

function scorePillClass(score: number): string {
  if (score >= 80) return 'pill-score-high';
  if (score >= 60) return 'pill-score-mid';
  return '';
}

function renderWelcomeHero(): string {
  const inExt = isRunningInExtension();
  return `
    <section class="hero">
      <div class="hero-badge">🔒 100% Local-First · Zero Passwords or Sony Tokens</div>
      <div>
        <img src="./icons/icon-128.png" alt="PSNLX logo" width="68" height="68" style="border-radius:16px;margin-bottom:0.7rem;box-shadow:0 8px 24px rgba(0,87,217,0.25)" />
      </div>
      <h1>Your PlayStation Library, Organized Privately</h1>
      <p>
        Track every game across regional PSN accounts, see your real lifetime spend with historical exchange rates, conquer your backlog, and export an executive-grade Excel workbook — completely inside your browser.
      </p>
      <div class="hero-actions">
        <button type="button" class="btn btn-primary" id="btn-load-sample">✨ Try with Sample Library</button>
        <button type="button" class="btn" id="btn-goto-import">📂 Import Files (CSV / Excel / Backup)</button>
      </div>

      <div class="quickstart-grid">
        <div class="quickstart-step">
          <span class="step-badge">1</span>
          <h3>Capture or Import</h3>
          <p>${
            inExt
              ? 'Click the PSNLX icon in your browser toolbar on PlayStation.com to scan your Library and Transaction History.'
              : 'Use the free PSNLX Extension (Chrome, Edge, Firefox Desktop & Android) or drag-and-drop CSV/Excel files here.'
          }</p>
        </div>
        <div class="quickstart-step">
          <span class="step-badge">2</span>
          <h3>Explore &amp; Track</h3>
          <p>Filter your backlog, log personal ratings &amp; notes, verify wallet balances, and review bundle or remake matches visually.</p>
        </div>
        <div class="quickstart-step">
          <span class="step-badge">3</span>
          <h3>Export Anywhere</h3>
          <p>Download a styled Excel workbook (.xlsx), Google Sheets edition with live cover art, or portable JSON backup in 1 click.</p>
        </div>
      </div>

      <div class="trust-pills">
        <span class="pill">🛡️ Runs offline in IndexedDB</span>
        <span class="pill">🌍 Multi-region ECB currency conversion</span>
        <span class="pill">📱 Desktop &amp; Firefox Android ready</span>
      </div>
    </section>
  `;
}

function renderLibraryTab(): string {
  if (reconciled.library.length === 0) return renderWelcomeHero();

  const spend = computeTotalSpendBase();
  const base = reconciled.baseCurrency;
  const filtered = getFilteredGames();
  const backlogCount = reconciled.library.filter(
    (g) => !g.played && (g.status === '' || g.status === 'Backlog'),
  ).length;
  const playingCount = reconciled.library.filter((g) => g.status === 'Playing').length;
  const completedCount = reconciled.library.filter((g) => g.completed).length;
  const platCount = reconciled.library.filter((g) => g.platinum).length;
  const hasActiveFilter =
    Boolean(searchQuery.trim()) ||
    libraryFilter !== 'all' ||
    libraryPlatformFilter !== 'all' ||
    libraryRegionFilter !== 'all';

  const filters: Array<[FilterId, string]> = [
    ['all', `All (${reconciled.library.length})`],
    ['purchased', `Purchased (${reconciled.library.filter((g) => g.access === 'Purchased').length})`],
    ['psplus', `PS Plus (${reconciled.library.filter((g) => g.access === 'PS Plus').length})`],
    ['backlog', `Backlog (${backlogCount})`],
    ['playing', `Playing (${playingCount})`],
    ['finished', `Finished (${completedCount})`],
    ['platinum', `Platinum (${platCount})`],
  ];

  const cardsHtml = filtered
    .map((g) => {
      const initials = g.name.slice(0, 2).toUpperCase();
      const accessClass =
        g.access === 'Purchased' ? 'pill-purchased' : g.access === 'PS Plus' ? 'pill-plus' : '';
      const paidStr =
        g.pricePaidBase !== null
          ? formatMoney(g.pricePaidBase, base)
          : g.pricePaidOriginal !== null
            ? formatMoney(g.pricePaidOriginal, g.priceCurrency)
            : '—';
      const scoreHtml =
        g.rating !== null
          ? `<span class="pill ${scorePillClass(g.rating * 10)}">★ ${g.rating}/10</span>`
          : g.criticIgdb != null
            ? `<span class="pill ${scorePillClass(g.criticIgdb)}">IGDB ${Math.round(g.criticIgdb)}</span>`
            : '—';
      return `
        <article class="game-card" data-card-game="${esc(g.key)}">
          <div class="game-card-top">
            ${
              g.imageUrl
                ? `<img class="cover-thumb" src="${esc(g.imageUrl)}" alt="" loading="lazy" />`
                : `<div class="cover-thumb" aria-hidden="true">${esc(initials)}</div>`
            }
            <div class="game-meta">
              <div class="game-name" title="${esc(g.name)}">${esc(g.name)}</div>
              <div class="pill-row">
                ${g.platforms ? `<span class="pill">${esc(g.platforms)}</span>` : ''}
                <span class="pill ${accessClass}">${esc(g.access)}</span>
                ${g.platinum ? `<span class="pill pill-plat">🏆 Plat</span>` : ''}
                ${g.status ? `<span class="pill ${statusPillClass(g.status)}">${esc(g.status)}</span>` : ''}
              </div>
            </div>
          </div>
          <div class="game-card-body">
            <div>Paid: <strong class="tabular">${esc(paidStr)}</strong></div>
            <div>Score: ${scoreHtml}</div>
            <div>Regions: <strong>${esc(g.regions || '—')}</strong></div>
            <div>Priority: <strong>${esc(g.priority || '—')}</strong></div>
            ${
              g.trophyPct !== null
                ? `
              <div class="trophy-strip">
                <span class="small muted">Trophies</span>
                <div class="trophy-track"><div class="trophy-fill ${g.platinum ? 'plat' : ''}" style="width:${Math.min(100, Math.max(0, Math.round(g.trophyPct)))}%"></div></div>
                <strong class="small tabular">${Math.round(g.trophyPct)}%</strong>
              </div>
            `
                : ''
            }
          </div>
          <div class="game-card-footer">
            <span class="small muted tabular">${esc(g.acquired || 'Date unknown')}</span>
            <div class="card-footer-actions">
              ${
                g.storeLink
                  ? `<a class="btn btn-sm btn-ghost" href="${esc(g.storeLink)}" target="_blank" rel="noopener" data-stop-card="1" title="Open in PlayStation Store">Store ↗</a>`
                  : ''
              }
              <button type="button" class="btn btn-sm" data-edit-game="${esc(g.key)}">Edit</button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  const tableHtml = `
    <div class="table-wrapper" tabindex="0" role="region" aria-label="PlayStation game library">
      <table class="data-table">
        <caption>PlayStation Game Library (${filtered.length} games)</caption>
        <thead>
          <tr>
            <th>Game</th>
            <th>Platforms</th>
            <th>Access</th>
            <th>Status</th>
            <th>Trophy %</th>
            <th>Paid (${esc(base)})</th>
            <th>Rating</th>
            <th>Acquired</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          ${filtered
            .map(
              (g) => `
            <tr>
              <th>${esc(g.name)}</th>
              <td data-label="Platforms">${esc(g.platforms || '—')}</td>
              <td data-label="Access"><span class="pill ${g.access === 'Purchased' ? 'pill-purchased' : g.access === 'PS Plus' ? 'pill-plus' : ''}">${esc(g.access)}</span></td>
              <td data-label="Status">${g.status ? `<span class="pill ${statusPillClass(g.status)}">${esc(g.status)}</span>` : '—'}</td>
              <td data-label="Trophy %" class="tabular">${g.trophyPct !== null ? `${g.trophyPct}%${g.platinum ? ' 🏆' : ''}` : '—'}</td>
              <td data-label="Paid" class="tabular">${esc(g.pricePaidBase !== null ? formatMoney(g.pricePaidBase, base) : '—')}</td>
              <td data-label="Rating" class="tabular">${g.rating !== null ? `★ ${g.rating}/10` : g.criticIgdb != null ? `IGDB ${Math.round(g.criticIgdb)}` : '—'}</td>
              <td data-label="Acquired" class="tabular">${esc(g.acquired || '—')}</td>
              <td data-label="Actions"><button type="button" class="btn btn-sm" data-edit-game="${esc(g.key)}">Edit</button></td>
            </tr>
          `,
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;

  const allPlatforms = [
    ...new Set(
      reconciled.library
        .flatMap((g) => g.platforms.split('+').map((p) => p.trim().toUpperCase()))
        .filter(Boolean),
    ),
  ].sort();
  const allRegions = [
    ...new Set(
      reconciled.library
        .flatMap((g) => g.regions.split(',').map((r) => r.trim().toUpperCase()))
        .filter(Boolean),
    ),
  ].sort();

  return `
    <div class="kpi-grid">
      <button type="button" class="kpi-card" data-kpi-action="all" title="Show all games">
        <div class="kpi-label"><span>Games Owned</span><span aria-hidden="true">🎮</span></div>
        <div class="kpi-value">${reconciled.library.length}</div>
        <div class="kpi-sub">${reconciled.mergedEditions.filter((e) => e.type !== 'Game').length} non-game items hidden</div>
      </button>
      <button type="button" class="kpi-card accent-emerald" data-kpi-action="spend" title="Open Spend & Wallet breakdown">
        <div class="kpi-label"><span>Total Spent (${esc(base)})</span><span aria-hidden="true">💷</span></div>
        <div class="kpi-value">${esc(formatMoney(spend.total, base))}</div>
        <div class="kpi-sub">${reconciled.transactions.length} transactions · View details →</div>
      </button>
      <button type="button" class="kpi-card accent-amber" data-kpi-action="backlog" title="Filter to unplayed backlog">
        <div class="kpi-label"><span>Unplayed Backlog</span><span aria-hidden="true">📚</span></div>
        <div class="kpi-value">${backlogCount}</div>
        <div class="kpi-sub">${playingCount} playing now · Tap to filter</div>
      </button>
      <button type="button" class="kpi-card accent-gold" data-kpi-action="platinum" title="Filter to Platinum games">
        <div class="kpi-label"><span>Platinums</span><span aria-hidden="true">🏆</span></div>
        <div class="kpi-value">${platCount}</div>
        <div class="kpi-sub">${completedCount} completed (${reconciled.library.length ? Math.round((completedCount / reconciled.library.length) * 100) : 0}%)</div>
      </button>
    </div>

    <div class="toolbar">
      <div class="search-wrap">
        <input id="lib-search" class="input search-box" type="search" placeholder="Search games, platforms, regions, notes…" value="${esc(searchQuery)}" aria-label="Search library" />
        <span class="kbd-hint" aria-hidden="true">/</span>
      </div>
      ${
        allPlatforms.length > 1
          ? `<select id="lib-platform" class="select" aria-label="Filter by platform">
              <option value="all" ${libraryPlatformFilter === 'all' ? 'selected' : ''}>All Platforms</option>
              ${allPlatforms.map((p) => `<option value="${esc(p)}" ${libraryPlatformFilter === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}
            </select>`
          : ''
      }
      ${
        allRegions.length > 1
          ? `<select id="lib-region" class="select" aria-label="Filter by region">
              <option value="all" ${libraryRegionFilter === 'all' ? 'selected' : ''}>All Regions</option>
              ${allRegions.map((r) => `<option value="${esc(r)}" ${libraryRegionFilter === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}
            </select>`
          : ''
      }
      <select id="lib-sort" class="select" aria-label="Sort library">
        <option value="name" ${librarySort === 'name' ? 'selected' : ''}>Sort: A → Z</option>
        <option value="acquired" ${librarySort === 'acquired' ? 'selected' : ''}>Sort: Newest Acquired</option>
        <option value="price" ${librarySort === 'price' ? 'selected' : ''}>Sort: Highest Price</option>
        <option value="trophy" ${librarySort === 'trophy' ? 'selected' : ''}>Sort: Trophy %</option>
        <option value="igdb" ${librarySort === 'igdb' ? 'selected' : ''}>Sort: IGDB / Rating</option>
      </select>
      <button type="button" class="btn" id="btn-random-pick" title="Pick a random game from your backlog">🎲 Pick</button>
      <button type="button" class="btn" id="toggle-view" aria-label="Switch view mode">
        ${libraryViewMode === 'grid' ? '☰ Table' : '⊞ Cards'}
      </button>
    </div>

    <div class="filter-meta">
      <div class="chip-row" role="group" aria-label="Filter library">
        ${filters
          .map(
            ([id, label]) =>
              `<button type="button" class="chip" data-filter="${id}" aria-pressed="${libraryFilter === id ? 'true' : 'false'}">${esc(label)}</button>`,
          )
          .join('')}
      </div>
      <div style="display:flex;align-items:center;gap:0.5rem">
        <span class="small muted tabular">Showing <strong>${filtered.length}</strong> of ${reconciled.library.length}</span>
        ${hasActiveFilter ? `<button type="button" class="btn btn-sm btn-ghost" id="btn-reset-filters">✕ Reset</button>` : ''}
      </div>
    </div>

    <div class="games-container">
      ${
        filtered.length === 0
          ? `<div class="card" style="text-align:center;padding:2rem 1rem">
              <h3 style="margin-bottom:0.35rem">No Matching Games</h3>
              <p class="small muted" style="margin:0 0 0.85rem">Try clearing your search or switching back to All games.</p>
              <button type="button" class="btn btn-primary btn-sm" id="btn-reset-filters-empty">Reset All Filters</button>
            </div>`
          : libraryViewMode === 'grid'
            ? `<div class="game-grid">${cardsHtml}</div>`
            : tableHtml
      }
    </div>
  `;
}

function renderSpendTab(): string {
  if (reconciled.transactions.length === 0) {
    return `
      <div class="page-head">
        <div>
          <h1>Spend &amp; Wallet Analytics</h1>
          <p>See your real PlayStation spend across regions, years, categories, and wallet balances.</p>
        </div>
      </div>
      <div class="card" style="text-align:center;padding:2rem 1.25rem">
        <h2 style="margin-bottom:0.4rem">No Transactions Captured Yet</h2>
        <p class="muted" style="max-inline-size:52ch;margin:0 auto 1rem">
          Open PlayStation Store → <strong>Profile Icon → Transaction History</strong> and run the PSNLX extension, or import a <code>psn-transactions_*.csv</code> file.
        </p>
        <button type="button" class="btn btn-primary" id="btn-goto-import">📂 Go to Import &amp; Sync</button>
      </div>
    `;
  }

  const spend = computeTotalSpendBase();
  const base = reconciled.baseCurrency;
  const maxYear = Math.max(1, ...spend.byYear.map((x) => Math.abs(x.amount)));
  const maxAcct = Math.max(1, ...spend.byAccount.map((x) => Math.abs(x.amount)));
  const maxCat = Math.max(1, ...spend.byCategory.map((x) => Math.abs(x.amount)));
  const hasForeignCurrency = reconciled.transactions.some((t) => {
    const cur = (t.currency || REGION_CURRENCY[t.region] || base).toUpperCase();
    return cur !== base;
  });

  return `
    <div class="page-head">
      <div>
        <h1>Spend &amp; Wallet Analytics</h1>
        <p>All multi-region totals converted to <strong>${esc(base)}</strong> using historical European Central Bank rates.</p>
      </div>
      <button type="button" class="btn btn-sm" id="btn-refresh-fx">↻ Refresh ECB FX Rates</button>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card accent-emerald">
        <div class="kpi-label"><span>All-Time Spend (${esc(base)})</span><span aria-hidden="true">💷</span></div>
        <div class="kpi-value">${esc(formatMoney(spend.total, base))}</div>
        <div class="kpi-sub">Excludes wallet top-ups</div>
      </div>
      <div class="kpi-card accent-gold">
        <div class="kpi-label"><span>PS Plus Subscriptions</span><span aria-hidden="true">➕</span></div>
        <div class="kpi-value">${esc(formatMoney(spend.subs, base))}</div>
        <div class="kpi-sub">${spend.total > 0 ? `${Math.round((spend.subs / spend.total) * 100)}% of total spend` : 'Included in total spend'}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label"><span>Wallet Top-ups</span><span aria-hidden="true">💳</span></div>
        <div class="kpi-value">${esc(formatMoney(spend.topUps, base))}</div>
        <div class="kpi-sub">Tracked separately for ledger</div>
      </div>
      <div class="kpi-card ${spend.missingFx === 0 ? 'accent-emerald' : 'accent-amber'}">
        <div class="kpi-label"><span>FX Conversion</span><span aria-hidden="true">🌍</span></div>
        <div class="kpi-value">${spend.missingFx === 0 ? '✓ Ready' : `${spend.missingFx} missing`}</div>
        <div class="kpi-sub">${spend.missingFx === 0 ? 'All dates converted cleanly' : 'Tap Refresh FX above'}</div>
      </div>
    </div>

    <div class="grid-3">
      <section class="card">
        <div class="card-head">
          <h2>Spend by Year (${esc(base)})</h2>
        </div>
        ${spend.byYear
          .map(
            (y) => `
          <div class="bar-row">
            <div class="bar-meta">
              <strong class="bar-label tabular">${esc(y.year)}</strong>
              <span class="bar-val tabular">${esc(formatMoney(y.amount, base))}</span>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, Math.round((Math.abs(y.amount) / maxYear) * 100))}%"></div></div>
          </div>
        `,
          )
          .join('')}
      </section>

      <section class="card">
        <div class="card-head">
          <h2>Spend by Category</h2>
        </div>
        ${spend.byCategory
          .map(
            (c) => `
          <div class="bar-row">
            <div class="bar-meta">
              <strong class="bar-label">${esc(c.category)}</strong>
              <span class="bar-val tabular">${esc(formatMoney(c.amount, base))}</span>
            </div>
            <div class="bar-track"><div class="bar-fill emerald" style="width:${Math.min(100, Math.round((Math.abs(c.amount) / maxCat) * 100))}%"></div></div>
          </div>
        `,
          )
          .join('')}
      </section>

      <section class="card">
        <div class="card-head">
          <h2>Spend by Account</h2>
        </div>
        ${spend.byAccount
          .map(
            (a) => `
          <div class="bar-row">
            <div class="bar-meta">
              <strong class="bar-label">${esc(a.label)}</strong>
              <span class="bar-val tabular">${esc(formatMoney(a.amount, base))}</span>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, Math.round((Math.abs(a.amount) / maxAcct) * 100))}%"></div></div>
          </div>
        `,
          )
          .join('')}
      </section>
    </div>

    ${
      reconciled.walletSummaries.length > 0
        ? `
      <section class="card" style="margin-top:1rem">
        <h2 style="margin-bottom:0.3rem">Wallet Balance Checker</h2>
        <p class="small muted" style="margin:0 0 0.85rem">Enter the current wallet balance PlayStation shows for each account to confirm your transaction history is complete (Difference should be 0.00).</p>
        <div class="grid-2">
          ${reconciled.walletSummaries
            .map((w) => {
              const rep = workspace.walletBalancesReported[w.wallet];
              const diff = rep !== undefined ? Math.round((w.calculatedBalance - rep) * 100) / 100 : null;
              return `
                <div class="review-card">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem">
                    <strong>${esc(w.wallet)}</strong>
                    <span class="pill">${esc(w.currency)}</span>
                  </div>
                  <div class="small tabular">Top-ups: <strong>${esc(formatMoney(w.topUps, w.currency))}</strong> · Spent: <strong>${esc(formatMoney(w.spent, w.currency))}</strong></div>
                  <div class="small tabular">Calculated balance: <strong>${esc(formatMoney(w.calculatedBalance, w.currency))}</strong></div>
                  <div class="field-group">
                    <label>Balance shown by PSN:</label>
                    <input class="input wallet-reported-input" type="number" step="0.01" data-wallet="${esc(w.wallet)}" value="${rep ?? ''}" placeholder="e.g. 12.50" />
                  </div>
                  ${
                    diff !== null
                      ? `<div class="small tabular" style="color:${Math.abs(diff) < 0.01 ? 'var(--success)' : 'var(--warn)'}"><strong>${Math.abs(diff) < 0.01 ? '✓ Matches PSN!' : `Difference: ${diff >= 0 ? '+' : ''}${diff.toFixed(2)} ${esc(w.currency)}`}</strong></div>`
                      : ''
                  }
                </div>
              `;
            })
            .join('')}
        </div>
      </section>
    `
        : ''
    }

    <section class="card" style="margin-top:1rem">
      <div class="toolbar" style="margin-bottom:0.75rem">
        <h2 style="margin-right:auto">Transaction History (${reconciled.transactions.length})</h2>
        <div class="search-wrap" style="flex:1 1 200px;max-width:300px">
          <input id="tx-search" class="input search-box" type="search" placeholder="Search title, order ID, account…" value="${esc(txSearchQuery)}" aria-label="Search transactions" />
          <span class="kbd-hint" aria-hidden="true">/</span>
        </div>
        <select id="tx-cat-filter" class="select" aria-label="Filter transaction category">
          <option value="all" ${txCategoryFilter === 'all' ? 'selected' : ''}>All Categories</option>
          ${[...new Set(reconciled.transactions.map((t) => t.category || 'Other'))]
            .sort()
            .map((cat) => `<option value="${esc(cat)}" ${txCategoryFilter === cat ? 'selected' : ''}>${esc(cat)}</option>`)
            .join('')}
        </select>
      </div>
      ${(() => {
        const q = txSearchQuery.trim().toLowerCase();
        const filteredTx = reconciled.transactions.filter((t) => {
          if (txCategoryFilter !== 'all' && (t.category || 'Other') !== txCategoryFilter) return false;
          if (q) {
            const hay = `${t.name} ${t.orderId} ${t.account} ${t.region} ${t.category ?? ''}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });
        if (filteredTx.length === 0) {
          return `<p class="small muted">No transactions match that filter.</p>`;
        }
        return `
          <div class="table-wrapper" tabindex="0" role="region" aria-label="Transaction history">
            <table class="data-table">
              <caption>PlayStation Transaction History (${filteredTx.length} shown)</caption>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Description</th>
                  <th>Category</th>
                  <th>Account</th>
                  <th>Amount</th>
                  ${hasForeignCurrency ? `<th>In ${esc(base)}</th>` : ''}
                  <th>Order ID</th>
                </tr>
              </thead>
              <tbody>
                ${filteredTx
                  .slice(0, 150)
                  .map((t) => {
                    const cur = (t.currency || REGION_CURRENCY[t.region] || base).toUpperCase();
                    const amtStr = t.amount !== null ? formatMoney(t.amount, cur) : '—';
                    let baseStr = '—';
                    if (t.amount === 0) baseStr = formatMoney(0, base);
                    else if (t.amount !== null) {
                      const rate = cur === base ? 1 : lookupFxRate(workspace.fxCache, cur, base, t.date);
                      baseStr = rate !== null ? formatMoney(t.amount * rate, base) : 'FX?';
                    }
                    return `
                      <tr>
                        <th class="tabular" style="white-space:nowrap">${esc(t.date || '—')}</th>
                        <td data-label="Description">${esc(t.name)}</td>
                        <td data-label="Category"><span class="pill">${esc(t.category || 'Other')}</span></td>
                        <td data-label="Account">${esc(t.account ? `${t.region} · ${t.account}` : t.region || '—')}</td>
                        <td data-label="Amount" class="tabular" style="white-space:nowrap">${esc(amtStr)}</td>
                        ${hasForeignCurrency ? `<td data-label="In ${esc(base)}" class="tabular" style="white-space:nowrap">${esc(baseStr)}</td>` : ''}
                        <td data-label="Order ID" class="small muted tabular">${esc(t.orderId || '—')}</td>
                      </tr>
                    `;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>
          ${filteredTx.length > 150 ? `<p class="small muted" style="margin-top:0.5rem">Showing first 150 of ${filteredTx.length} matching transactions — narrow your search or export Excel for all rows.</p>` : ''}
        `;
      })()}
    </section>
  `;
}

function renderReviewTab(): string {
  const collisions = reconciled.matchReview.filter((r) => r.kind === 'collision');
  const otherReviews = reconciled.matchReview.filter((r) => r.kind !== 'collision');
  const igdbReviews = reconciled.igdbReview;
  const unmatchedTrophies = reconciled.unmatchedTrophies;
  const hiddenNonGames = reconciled.mergedEditions.filter((e) => e.type !== 'Game');
  const totalIssues =
    collisions.length + otherReviews.length + igdbReviews.length + unmatchedTrophies.length;

  const hiddenSection =
    hiddenNonGames.length > 0
      ? `
      <section class="card" style="margin-top:1rem">
        <details>
          <summary style="cursor:pointer;font-weight:700">Hidden Non-Game Items (${hiddenNonGames.length} demos, apps, soundtracks, add-ons)</summary>
          <p class="small muted" style="margin:0.5rem 0 0.75rem">Automatically hidden from your main Games list so your library stays tidy. If a real game was misclassified, click <strong>Move to Games</strong>.</p>
          ${hiddenNonGames
            .slice(0, 60)
            .map(
              (ed) => `
            <div class="review-card" style="flex-direction:row;align-items:center;justify-content:space-between;flex-wrap:wrap">
              <div>
                <strong>${esc(ed.name)}</strong>
                <span class="pill" style="margin-left:0.4rem">${esc(ed.type)}</span>
                ${ed.platform ? `<span class="pill">${esc(ed.platform)}</span>` : ''}
              </div>
              <button type="button" class="btn btn-sm btn-restore-game" data-restore-name="${esc(ed.name)}">Move to Games</button>
            </div>
          `,
            )
            .join('')}
        </details>
      </section>
    `
      : '';

  if (totalIssues === 0) {
    return `
      <div class="page-head">
        <div>
          <h1>Review &amp; Fix</h1>
          <p>Split remakes, link bundle purchases, confirm IGDB scores, or attach unmatched trophies in 1 click.</p>
        </div>
      </div>
      <div class="card" style="text-align:center;padding:2rem 1.25rem">
        <h2 style="color:var(--success);margin-bottom:0.35rem">✓ Everything Looks Clean!</h2>
        <p class="muted" style="margin:0">No ambiguous transactions, duplicate remakes, IGDB mismatches, or unmatched trophies need attention right now.</p>
      </div>
      ${hiddenSection}
    `;
  }

  return `
    <div class="page-head">
      <div>
        <h1>Review &amp; Fix (${totalIssues})</h1>
        <p>Everything here is optional — tap any button to split remakes, link bundles, confirm IGDB ratings, or attach trophies.</p>
      </div>
    </div>

    ${
      collisions.length > 0
        ? `
      <section class="card">
        <h2 style="margin-bottom:0.25rem">Possible Same-Name Remakes / Originals (${collisions.length})</h2>
        <p class="small muted" style="margin:0 0 0.75rem">Two different PlayStation Title IDs share the same name. Give one a distinct label (e.g. "(2005)" or "(PS5)") to track them separately.</p>
        ${collisions
          .map(
            (c, idx) => `
          <div class="review-card">
            <strong>${esc(c.libraryGame)}</strong>
            <div class="small muted">${esc(c.accountOrIds)} — ${esc(c.why)}</div>
            <div style="display:flex;gap:0.5rem;flex-wrap:wrap">
              ${(c.meta?.editions ?? [])
                .map(
                  (ed, edIdx) => `
                <button type="button" class="btn btn-sm btn-split-collision" data-col-idx="${idx}" data-ed-idx="${edIdx}">
                  Rename ${esc(ed.region)} (${esc(ed.titleId)})…
                </button>
              `,
                )
                .join('')}
            </div>
          </div>
        `,
          )
          .join('')}
      </section>
    `
        : ''
    }

    ${
      otherReviews.length > 0
        ? `
      <section class="card">
        <h2 style="margin-bottom:0.25rem">Suggested Transaction &amp; Bundle Matches (${otherReviews.length})</h2>
        <p class="small muted" style="margin:0 0 0.75rem">Link a bundle or multi-game purchase to its library games so PSNLX splits the price cleanly across them.</p>
        ${otherReviews
          .slice(0, 30)
          .map(
            (r, idx) => `
          <div class="review-card">
            <div><strong>${esc(r.libraryGame)}</strong> ← <code>${esc(r.transactionItem)}</code></div>
            <div class="small muted">${esc(r.date)} · ${esc(r.amount !== null ? formatMoney(r.amount, r.currency) : '')} · ${esc(r.why)}</div>
            ${
              r.kind === 'suggestion'
                ? `<div><button type="button" class="btn btn-sm btn-primary btn-link-bundle" data-rev-idx="${idx}">Link "${esc(r.transactionItem)}" → "${esc(r.libraryGame)}"</button></div>`
                : ''
            }
          </div>
        `,
          )
          .join('')}
      </section>
    `
        : ''
    }

    ${
      igdbReviews.length > 0
        ? `
      <section class="card">
        <h2 style="margin-bottom:0.25rem">IGDB Rating Matches to Confirm (${igdbReviews.length})</h2>
        <p class="small muted" style="margin:0 0 0.75rem">Pin the right IGDB entry once and PSNLX will remember your choice permanently.</p>
        ${igdbReviews
          .slice(0, 25)
          .map(
            (ir) => `
          <div class="review-card">
            <strong>${esc(ir.libraryGame)}</strong>
            <div class="small muted">${esc(ir.result)} — ${esc(ir.why)}</div>
            <div style="display:flex;gap:0.4rem;flex-wrap:wrap">
              ${
                ir.bestGuess && ir.igdbId
                  ? `<button type="button" class="btn btn-sm btn-primary btn-pin-igdb" data-game="${esc(ir.libraryGame)}" data-igdb-id="${ir.igdbId}">✓ Confirm: ${esc(ir.bestGuess)} (${esc(ir.igdbType || 'Game')})</button>`
                  : ''
              }
              ${ir.otherCandidates
                .map(
                  (cand) => `
                <button type="button" class="btn btn-sm btn-pin-igdb" data-game="${esc(ir.libraryGame)}" data-igdb-id="${cand.id}">
                  Use: ${esc(cand.name)} (${esc(cand.type)}${cand.year ? ` ${cand.year}` : ''})
                </button>
              `,
                )
                .join('')}
            </div>
          </div>
        `,
          )
          .join('')}
      </section>
    `
        : ''
    }

    ${
      unmatchedTrophies.length > 0
        ? `
      <section class="card">
        <h2 style="margin-bottom:0.25rem">Unmatched Trophy Lists (${unmatchedTrophies.length})</h2>
        <p class="small muted" style="margin:0 0 0.75rem">Some PSNProfiles titles use slightly different names than the PlayStation Store — attach them once here.</p>
        ${unmatchedTrophies
          .slice(0, 25)
          .map(
            (ut) => `
          <div class="review-card">
            <strong>${esc(ut.label)}</strong>
            <div class="small muted">${esc(ut.reason)}</div>
            <div style="display:flex;gap:0.5rem;flex-wrap:wrap;align-items:center">
              <select class="select trophy-target-select" data-trophy="${esc(ut.label)}">
                <option value="">Pick matching library game…</option>
                ${reconciled.library.map((g) => `<option value="${esc(g.name)}">${esc(g.name)}</option>`).join('')}
              </select>
              <button type="button" class="btn btn-sm btn-primary btn-attach-trophy" data-trophy="${esc(ut.label)}">Attach</button>
            </div>
          </div>
        `,
          )
          .join('')}
      </section>
    `
        : ''
    }
    ${hiddenSection}
  `;
}

function renderImportTab(): string {
  const inExt = isRunningInExtension();

  const acctMap = new Map<string, { region: string; account: string; games: number; txs: number }>();
  for (const e of workspace.editions) {
    const k = `${e.region || 'UNKNOWN'}|${e.account || ''}`;
    const cur = acctMap.get(k) ?? { region: e.region || 'UNKNOWN', account: e.account || '', games: 0, txs: 0 };
    cur.games++;
    acctMap.set(k, cur);
  }
  for (const t of workspace.transactions) {
    const k = `${t.region || 'UNKNOWN'}|${t.account || ''}`;
    const cur = acctMap.get(k) ?? { region: t.region || 'UNKNOWN', account: t.account || '', games: 0, txs: 0 };
    cur.txs++;
    acctMap.set(k, cur);
  }
  const accountsList = [...acctMap.values()].sort(
    (a, b) => a.region.localeCompare(b.region) || a.account.localeCompare(b.account),
  );

  return `
    <div class="page-head">
      <div>
        <h1>Import &amp; Sync</h1>
        <p>Everything is processed privately inside your browser — nothing is ever uploaded to a server.</p>
      </div>
      <div style="display:flex;gap:0.5rem;flex-wrap:wrap">
        ${inExt ? `<button type="button" class="btn btn-sm" id="btn-sync-ext">↻ Sync Extension</button>` : ''}
        <button type="button" class="btn btn-primary btn-sm" id="btn-load-sample">✨ Sample Library</button>
      </div>
    </div>

    <div class="card">
      <div class="dropzone" id="file-dropzone" tabindex="0" role="button" aria-label="Drop or select files to import">
        <p style="font-size:1.15rem;font-weight:750;margin:0 0 0.35rem">📂 Drop PlayStation files here or tap to browse</p>
        <p class="small muted" style="margin:0">
          Drop multiple files at once — PSNLX automatically detects each file type and merges cleanly.
        </p>
        <div class="format-pills">
          <span class="pill">Library CSV</span>
          <span class="pill">Transactions CSV</span>
          <span class="pill">Previous Excel (.xlsx)</span>
          <span class="pill">PSNProfiles HTML</span>
          <span class="pill">Backup (.psnlx.json)</span>
        </div>
        <input type="file" id="file-input" multiple accept=".csv,.xlsx,.xlsm,.html,.htm,.json" hidden />
      </div>
    </div>

    ${
      accountsList.length > 0
        ? `
      <section class="card" style="margin-top:1rem">
        <h2 style="margin-bottom:0.25rem">Accounts &amp; Regions (${accountsList.length})</h2>
        <p class="small muted" style="margin:0 0 0.75rem">
          If a secondary account was scanned under your browser's local region (e.g. UK instead of US/TR), reassign it here in 1 click — PSNLX will remember it for future scans.
        </p>
        <div style="display:flex;flex-direction:column;gap:0.55rem">
          ${accountsList
            .map((a, idx) => {
              const regionChoices = COMMON_REGIONS.includes(a.region)
                ? COMMON_REGIONS
                : [a.region, ...COMMON_REGIONS];
              return `
                <div class="review-card" style="flex-direction:row;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:0.6rem">
                  <div>
                    <span class="pill" style="margin-right:0.4rem">${esc(a.region)}</span>
                    <strong>${esc(a.account || '(Unnamed account)')}</strong>
                    <div class="small muted tabular" style="margin-top:0.2rem">${a.games} library items · ${a.txs} transactions</div>
                  </div>
                  <div style="display:flex;gap:0.45rem;align-items:center;flex-wrap:wrap">
                    <select class="select acct-region-select" data-acct-idx="${idx}" aria-label="New region for ${esc(a.account || a.region)}">
                      ${regionChoices.map((r) => `<option value="${esc(r)}" ${r === a.region ? 'selected' : ''}>${esc(r)}</option>`).join('')}
                    </select>
                    <button type="button" class="btn btn-sm btn-reassign-region" data-acct-idx="${idx}" data-from-region="${esc(a.region)}" data-account="${esc(a.account)}">
                      Change Region
                    </button>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      </section>
    `
        : ''
    }

    <div class="grid-2" style="margin-top:1rem">
      <section class="card">
        <h2 style="margin-bottom:0.45rem">1-Click Browser Capture</h2>
        <ol class="small" style="padding-left:1.25rem;margin:0;display:flex;flex-direction:column;gap:0.35rem">
          <li>Install the <strong>PSNLX Extension</strong> on Chrome, Edge, Firefox Desktop, or <strong>Firefox for Android</strong>.</li>
          <li>Sign in to PlayStation.com in your normal browser (PSNLX never sees passwords or tokens).</li>
          <li>Tap the PSNLX icon and follow the 2-step wizard (<strong>Library</strong> + <strong>Profile → Transaction History</strong>) — your dashboard updates automatically!</li>
        </ol>
      </section>

      <section class="card">
        <h2 style="margin-bottom:0.45rem">Recent Scans (${workspace.scans.length})</h2>
        ${
          workspace.scans.length === 0
            ? `<p class="small muted" style="margin:0">No scans recorded yet.</p>`
            : `<ul class="small" style="padding-left:1.1rem;margin:0;display:flex;flex-direction:column;gap:0.3rem">
                ${workspace.scans
                  .slice(-8)
                  .reverse()
                  .map(
                    (s) =>
                      `<li><strong>${esc(s.region)}${s.account ? ` · ${esc(s.account)}` : ''}</strong> — <span class="tabular">${s.rowsCaptured}</span> rows (${esc(s.scanDate)}, <span class="pill ${s.complete === 'Yes' ? 'pill-finished' : 'pill-score-mid'}">${s.complete === 'Yes' ? 'Complete' : 'Partial'}</span>)</li>`,
                  )
                  .join('')}
              </ul>`
        }
      </section>
    </div>
  `;
}

function renderExportTab(): string {
  const base = reconciled.baseCurrency;
  const effectiveProxy = resolveIgdbProxyUrl(workspace.igdbProxyUrl);
  const proxyBadge = workspace.igdbProxyUrl.trim()
    ? `<span class="pill pill-finished">Custom Proxy Set</span>`
    : DEFAULT_IGDB_PROXY_URL
      ? `<span class="pill pill-finished">Built-in Proxy Active</span>`
      : `<span class="pill">Not Configured</span>`;

  return `
    <div class="page-head">
      <div>
        <h1>Export &amp; Settings</h1>
        <p>Download a styled Excel or Google Sheets workbook, save a portable backup, or customize currency &amp; IGDB ratings.</p>
      </div>
    </div>

    <div class="grid-2">
      <section class="card">
        <h2 style="margin-bottom:0.75rem">Export Your Collection</h2>
        <div style="display:flex;flex-direction:column;gap:0.75rem">
          <div class="export-option recommended">
            <div class="export-option-head">
              <strong>📊 Excel Workbook (.xlsx)</strong>
              <span class="pill pill-playing">Recommended</span>
            </div>
            <p class="small muted" style="margin:0">
              Executive Summary dashboard, color-coded tabs, live formulas, and offline historical ECB FX rates. Opens cleanly in Microsoft Excel, Apple Numbers, LibreOffice &amp; Google Sheets.
            </p>
            <div>
              <button type="button" class="btn btn-primary" id="btn-exp-excel" ${reconciled.library.length === 0 ? 'disabled' : ''}>
                ⬇ Download Excel Workbook (.xlsx)
              </button>
            </div>
          </div>

          <div class="export-option">
            <div class="export-option-head">
              <strong>📗 Google Sheets Edition (.xlsx)</strong>
              <span class="pill pill-finished">Live Formulas</span>
            </div>
            <p class="small muted" style="margin:0">
              Adds live <code>GOOGLEFINANCE</code> exchange lookups and <code>=IMAGE()</code> box artwork thumbnails when uploaded to Google Drive.
            </p>
            <div>
              <button type="button" class="btn" id="btn-exp-gsheets" ${reconciled.library.length === 0 ? 'disabled' : ''}>
                ⬇ Download for Google Sheets
              </button>
            </div>
          </div>

          <div class="export-option">
            <div class="export-option-head">
              <strong>💾 Portable Backup &amp; Raw CSV</strong>
              <span class="pill">Move Devices</span>
            </div>
            <p class="small muted" style="margin:0">
              Save a complete <code>.psnlx.json</code> backup (including notes, ratings &amp; overrides) to move between desktop and mobile, or export raw CSV tables.
            </p>
            <div style="display:flex;gap:0.5rem;flex-wrap:wrap">
              <button type="button" class="btn btn-sm" id="btn-exp-backup" ${reconciled.library.length === 0 && reconciled.transactions.length === 0 ? 'disabled' : ''}>
                💾 Save .psnlx.json
              </button>
              <button type="button" class="btn btn-sm" id="btn-exp-csv-lib" ${reconciled.library.length === 0 ? 'disabled' : ''}>CSV: Library</button>
              <button type="button" class="btn btn-sm" id="btn-exp-csv-tx" ${reconciled.transactions.length === 0 ? 'disabled' : ''}>CSV: Transactions</button>
            </div>
          </div>
        </div>
      </section>

      <section class="card">
        <h2 style="margin-bottom:0.75rem">Settings &amp; Enrichment</h2>
        <div class="grid-2" style="gap:0.75rem">
          <div class="field-group">
            <label for="s-theme">Appearance</label>
            <select id="s-theme" class="select">
              <option value="system" ${themePref === 'system' ? 'selected' : ''}>Match System Theme</option>
              <option value="light" ${themePref === 'light' ? 'selected' : ''}>Light Mode</option>
              <option value="dark" ${themePref === 'dark' ? 'selected' : ''}>Dark Mode</option>
            </select>
          </div>

          <div class="field-group">
            <label for="s-base-currency">Base Currency</label>
            <div style="display:flex;gap:0.45rem">
              <select id="s-base-currency" class="select" style="flex:1">
                ${COMMON_CURRENCIES.map((c) => `<option value="${c}" ${base === c ? 'selected' : ''}>${c} (${CURRENCY_SYMBOL[c] ?? c})</option>`).join('')}
              </select>
              <button type="button" class="btn btn-sm" id="btn-refresh-fx-settings" title="Fetch historical ECB exchange rates">↻ FX</button>
            </div>
          </div>
        </div>

        <div class="field-group" style="margin-top:1.1rem">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap">
            <label for="s-igdb-proxy">IGDB Critic &amp; User Ratings Proxy</label>
            ${proxyBadge}
          </div>
          <input id="s-igdb-proxy" class="input" type="url" value="${esc(workspace.igdbProxyUrl)}" placeholder="${esc(DEFAULT_IGDB_PROXY_URL || 'https://psnlx-igdb-proxy.your-subdomain.workers.dev')}" />
          <span class="small muted">${
            DEFAULT_IGDB_PROXY_URL
              ? 'Built-in zero-config IGDB proxy is active by default. Leave blank to use it, or enter your own Cloudflare Worker URL to override.'
              : 'Optional: paste your deployed <code>packages/igdb-proxy</code> Cloudflare Worker URL for instant critic &amp; user scores.'
          }</span>
          <div style="margin-top:0.45rem;display:flex;gap:0.5rem;flex-wrap:wrap">
            <button type="button" class="btn btn-primary btn-sm" id="btn-sync-igdb" ${reconciled.library.length === 0 ? 'disabled' : ''}>★ Enrich with IGDB Ratings</button>
            <button type="button" class="btn btn-sm" id="btn-test-igdb" ${!effectiveProxy ? 'title="Enter a proxy URL above first"' : ''}>🩺 Test Proxy</button>
          </div>
        </div>

        <div class="danger-zone">
          <div>
            <strong style="color:var(--danger)">Danger Zone</strong>
            <div class="small muted">Permanently delete locally stored PSNLX games, transactions &amp; notes from this browser.</div>
          </div>
          <button type="button" class="btn btn-danger btn-sm" id="btn-clear-all">🗑 Clear Local Data</button>
        </div>
      </section>
    </div>
  `;
}

// ---- Render & Wire Events --------------------------------------------------------------

function themeIcon(pref: ThemePref): string {
  if (pref === 'light') return '☀';
  if (pref === 'dark') return '🌙';
  return '◐';
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;

  const reviewCount =
    reconciled.matchReview.length +
    reconciled.igdbReview.length +
    reconciled.unmatchedTrophies.length;

  const navItems: Array<{ id: TabId; icon: string; label: string; badge?: number; warn?: boolean }> = [
    { id: 'library', icon: '🎮', label: 'Library', badge: reconciled.library.length || undefined },
    { id: 'spend', icon: '💷', label: 'Spend' },
    { id: 'review', icon: '✓', label: 'Review', badge: reviewCount || undefined, warn: reviewCount > 0 },
    { id: 'import', icon: '📂', label: 'Import' },
    { id: 'export', icon: '⬇', label: 'Export' },
  ];

  const navButtons = (compact: boolean) =>
    navItems
      .map(
        (n) => `
      <button type="button" class="nav-btn" data-tab="${n.id}" aria-current="${activeTab === n.id ? 'page' : 'false'}">
        <span aria-hidden="true">${n.icon}</span>
        <span>${n.label}</span>
        ${!compact && n.badge ? `<span class="nav-badge ${n.warn ? 'warn' : ''}">${n.badge}</span>` : ''}
        ${compact && n.warn ? `<span class="nav-dot" aria-hidden="true"></span>` : ''}
      </button>
    `,
      )
      .join('');

  let bodyHtml = '';
  switch (activeTab) {
    case 'library':
      bodyHtml = renderLibraryTab();
      break;
    case 'spend':
      bodyHtml = renderSpendTab();
      break;
    case 'review':
      bodyHtml = renderReviewTab();
      break;
    case 'import':
      bodyHtml = renderImportTab();
      break;
    case 'export':
      bodyHtml = renderExportTab();
      break;
  }

  root.innerHTML = `
    <div class="app-shell">
      <header class="top-header">
        <div class="header-inner">
          <div class="brand" id="hdr-brand" role="button" tabindex="0" aria-label="Go to Library">
            <img src="./icons/icon-48.png" alt="PSNLX icon" width="34" height="34" />
            <div>
              <div class="brand-title">PSNLX</div>
              <div class="brand-sub">Local-First PlayStation Library</div>
            </div>
          </div>
          <nav class="desktop-nav" aria-label="Main navigation">
            ${navButtons(false)}
          </nav>
          <div class="header-actions">
            <button type="button" class="btn btn-icon btn-ghost" id="hdr-theme-toggle" title="Theme: ${esc(themePref)} (click to cycle)" aria-label="Switch color theme">${themeIcon(themePref)}</button>
            ${
              reconciled.library.length > 0
                ? `<button type="button" class="btn btn-primary btn-sm" id="hdr-quick-export">⬇ Excel</button>`
                : ''
            }
          </div>
        </div>
      </header>

      <main class="main-content">
        ${
          busyMessage
            ? `<div id="busy-banner" class="card busy-banner"><span id="busy-banner-text">⏳ ${esc(busyMessage)}</span>${
                igdbAbortController
                  ? `<button type="button" class="btn btn-danger btn-sm" id="btn-cancel-busy">⏹ Cancel</button>`
                  : ''
              }</div>`
            : ''
        }
        ${bodyHtml}
      </main>

      <nav class="mobile-nav" aria-label="Mobile navigation">
        ${navButtons(true)}
      </nav>
    </div>
  `;

  wireEvents();
}

function wireEvents() {
  const goLibrary = () => {
    activeTab = 'library';
    window.scrollTo({ top: 0 });
    render();
  };
  document.getElementById('hdr-brand')?.addEventListener('click', goLibrary);
  document.getElementById('hdr-brand')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      goLibrary();
    }
  });

  document.getElementById('hdr-theme-toggle')?.addEventListener('click', () => {
    const order: ThemePref[] = ['system', 'light', 'dark'];
    const next = order[(order.indexOf(themePref) + 1) % order.length]!;
    applyTheme(next);
    render();
    showToast(`Theme: ${next === 'system' ? 'Match System' : next === 'light' ? 'Light Mode' : 'Dark Mode'}`);
  });

  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab as TabId;
      window.scrollTo({ top: 0 });
      render();
    });
  });

  document.getElementById('hdr-quick-export')?.addEventListener('click', () => {
    void exportWorkbook('universal');
  });

  document.getElementById('btn-load-sample')?.addEventListener('click', async () => {
    workspace = buildSampleWorkspace();
    activeTab = 'library';
    await recomputeAndSave(true);
    showToast('Loaded sample PlayStation library! Try filtering, editing games, or exporting Excel.');
  });

  document.getElementById('btn-goto-import')?.addEventListener('click', () => {
    activeTab = 'import';
    render();
  });

  // Interactive KPI card shortcuts
  document.querySelectorAll<HTMLButtonElement>('[data-kpi-action]').forEach((card) => {
    card.addEventListener('click', () => {
      const act = card.dataset.kpiAction;
      if (act === 'spend') {
        activeTab = 'spend';
        window.scrollTo({ top: 0 });
      } else if (act === 'all' || act === 'backlog' || act === 'platinum') {
        libraryFilter = act;
      }
      render();
    });
  });

  // Library controls
  const searchEl = document.getElementById('lib-search') as HTMLInputElement | null;
  searchEl?.addEventListener('input', () => {
    searchQuery = searchEl.value;
    const caret = searchEl.selectionStart ?? searchQuery.length;
    render();
    const next = document.getElementById('lib-search') as HTMLInputElement | null;
    if (next) {
      next.focus();
      next.setSelectionRange(caret, caret);
    }
  });

  const resetFilters = () => {
    searchQuery = '';
    libraryFilter = 'all';
    libraryPlatformFilter = 'all';
    libraryRegionFilter = 'all';
    render();
  };
  document.getElementById('btn-reset-filters')?.addEventListener('click', resetFilters);
  document.getElementById('btn-reset-filters-empty')?.addEventListener('click', resetFilters);

  const platEl = document.getElementById('lib-platform') as HTMLSelectElement | null;
  platEl?.addEventListener('change', () => {
    libraryPlatformFilter = platEl.value;
    render();
  });

  const regEl = document.getElementById('lib-region') as HTMLSelectElement | null;
  regEl?.addEventListener('change', () => {
    libraryRegionFilter = regEl.value;
    render();
  });

  const sortEl = document.getElementById('lib-sort') as HTMLSelectElement | null;
  sortEl?.addEventListener('change', () => {
    librarySort = sortEl.value as SortId;
    render();
  });

  document.getElementById('btn-random-pick')?.addEventListener('click', () => openRandomPickDialog());

  document.getElementById('toggle-view')?.addEventListener('click', () => {
    libraryViewMode = libraryViewMode === 'grid' ? 'table' : 'grid';
    render();
  });

  document.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach((chip) => {
    chip.addEventListener('click', () => {
      libraryFilter = chip.dataset.filter as FilterId;
      render();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-card-game]').forEach((card) => {
    card.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-stop-card], button, a')) return;
      const g = reconciled.library.find((x) => x.key === card.dataset.cardGame);
      if (g) openGameModal(g);
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-edit-game]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const g = reconciled.library.find((x) => x.key === btn.dataset.editGame);
      if (g) openGameModal(g);
    });
  });

  // Spend & Wallet controls
  document.getElementById('btn-refresh-fx')?.addEventListener('click', () => void refreshFx(false));
  document.getElementById('btn-refresh-fx-settings')?.addEventListener('click', () => void refreshFx(false));

  const txSearchEl = document.getElementById('tx-search') as HTMLInputElement | null;
  txSearchEl?.addEventListener('input', () => {
    txSearchQuery = txSearchEl.value;
    const caret = txSearchEl.selectionStart ?? txSearchQuery.length;
    render();
    const next = document.getElementById('tx-search') as HTMLInputElement | null;
    if (next) {
      next.focus();
      next.setSelectionRange(caret, caret);
    }
  });

  const txCatEl = document.getElementById('tx-cat-filter') as HTMLSelectElement | null;
  txCatEl?.addEventListener('change', () => {
    txCategoryFilter = txCatEl.value;
    render();
  });

  document.querySelectorAll<HTMLInputElement>('.wallet-reported-input').forEach((inp) => {
    inp.addEventListener('change', async () => {
      const w = inp.dataset.wallet;
      if (!w) return;
      const v = Number.parseFloat(inp.value);
      if (Number.isNaN(v)) delete workspace.walletBalancesReported[w];
      else workspace.walletBalancesReported[w] = v;
      await saveWorkspace(workspace);
      render();
    });
  });

  // Review & Fix controls
  document.querySelectorAll<HTMLButtonElement>('.btn-restore-game').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nm = btn.dataset.restoreName;
      if (!nm) return;
      workspace.overrides.typeOverrides[norm(nm)] = 'Game';
      await recomputeAndSave(true);
      showToast(`Moved "${nm}" into your Games library.`);
    });
  });
  const collisions = reconciled.matchReview.filter((r) => r.kind === 'collision');
  document.querySelectorAll<HTMLButtonElement>('.btn-split-collision').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const col = collisions[Number(btn.dataset.colIdx)];
      const ed = col?.meta?.editions?.[Number(btn.dataset.edIdx)];
      if (!col || !ed) return;
      const nextName = window.prompt(
        `Enter a distinct display name for ${ed.region} (${ed.titleId})`,
        `${ed.name} (${ed.titleId.startsWith('PPSA') ? 'PS5' : 'Remake / Edition'})`,
      );
      if (!nextName?.trim()) return;
      workspace.overrides.aliases[`${ed.region.toUpperCase()}|${norm(ed.name)}`] = nextName.trim();
      await recomputeAndSave(true);
      showToast(`Split "${ed.name}" (${ed.region}) → "${nextName.trim()}".`);
    });
  });

  const nonCollisions = reconciled.matchReview.filter((r) => r.kind !== 'collision');
  document.querySelectorAll<HTMLButtonElement>('.btn-link-bundle').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const rev = nonCollisions[Number(btn.dataset.revIdx)];
      if (!rev) return;
      const ck = collKey(rev.transactionItem);
      const existing = workspace.overrides.collections[ck] ?? [];
      const bk = baseKey(rev.libraryGame);
      if (!existing.includes(bk)) existing.push(bk);
      workspace.overrides.collections[ck] = existing;
      await recomputeAndSave(true);
      showToast(`Linked "${rev.transactionItem}" to "${rev.libraryGame}".`);
    });
  });

  document.querySelectorAll<HTMLButtonElement>('.btn-pin-igdb').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const gameName = btn.dataset.game;
      const id = Number(btn.dataset.igdbId);
      if (!gameName || !id) return;
      workspace.overrides.igdbOverrides[`*|${igdbNorm(gameName)}`] = id;
      await recomputeAndSave(true);
      showToast(`Pinned IGDB #${id} for ${gameName}.`);
    });
  });

  document.querySelectorAll<HTMLButtonElement>('.btn-attach-trophy').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const label = btn.dataset.trophy;
      if (!label) return;
      const sel = document.querySelector<HTMLSelectElement>(
        `.trophy-target-select[data-trophy="${CSS.escape(label)}"]`,
      );
      const target = sel?.value;
      if (!target) {
        showToast('Pick a library game from the dropdown first.');
        return;
      }
      workspace.overrides.trophyAliases[norm(label)] = target;
      await recomputeAndSave(true);
      showToast(`Attached trophy list "${label}" → "${target}".`);
    });
  });

  // Import dropzone
  const dz = document.getElementById('file-dropzone');
  const fileInput = document.getElementById('file-input') as HTMLInputElement | null;
  if (dz && fileInput) {
    dz.addEventListener('click', () => fileInput.click());
    dz.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fileInput.click();
      }
    });
    dz.addEventListener('dragover', (e) => {
      e.preventDefault();
      dz.classList.add('drag-over');
    });
    dz.addEventListener('dragleave', () => dz.classList.remove('drag-over'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('drag-over');
      if (e.dataTransfer?.files) void handleImportedFiles(e.dataTransfer.files);
    });
    fileInput.addEventListener('change', () => {
      if (fileInput.files) void handleImportedFiles(fileInput.files);
      fileInput.value = '';
    });
  }

  document.getElementById('btn-sync-ext')?.addEventListener('click', async () => {
    const res = await loadWorkspace();
    workspace = res.workspace;
    await recomputeAndSave(false);
    showToast(
      res.syncedNew > 0
        ? `Synced ${res.syncedNew} new items from the extension.`
        : 'Already up to date with extension captures.',
    );
  });

  document.querySelectorAll<HTMLButtonElement>('.btn-reassign-region').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = btn.dataset.acctIdx;
      const fromReg = btn.dataset.fromRegion ?? '';
      const account = btn.dataset.account ?? '';
      const sel = document.querySelector<HTMLSelectElement>(`.acct-region-select[data-acct-idx="${idx}"]`);
      const toReg = sel?.value ?? '';
      if (!toReg || toReg === fromReg) {
        showToast('Pick a different target region first.');
        return;
      }
      const moved = reassignAccountRegion(workspace, fromReg, account, toReg);
      await reassignCapturedRegionInExtension(fromReg, account, toReg);
      await recomputeAndSave(true);
      showToast(
        `Moved ${account || 'account'} from ${fromReg} → ${toReg} (${moved.editionsMoved} library items, ${moved.transactionsMoved} transactions).`,
      );
    });
  });

  // Export & Settings
  document.getElementById('btn-exp-excel')?.addEventListener('click', () => void exportWorkbook('universal'));
  document.getElementById('btn-exp-gsheets')?.addEventListener('click', () => void exportWorkbook('google-sheets'));
  document.getElementById('btn-exp-backup')?.addEventListener('click', () => {
    const today = new Date().toISOString().slice(0, 10);
    downloadBlob(
      `psnlx-backup_${today}.psnlx.json`,
      serializeWorkspaceBackup(workspace),
      'application/json;charset=utf-8',
    );
    showToast('Saved portable .psnlx.json backup.');
  });
  document.getElementById('btn-exp-csv-lib')?.addEventListener('click', () => {
    const today = new Date().toISOString().slice(0, 10);
    const csv = toCsv(
      [
        ['Name', 'name'],
        ['Platforms', 'platforms'],
        ['Access', 'access'],
        ['Status', 'status'],
        ['Priority', 'priority'],
        ['Trophy %', 'trophyPct'],
        ['Platinum', 'platinum'],
        ['Rating', 'rating'],
        ['Acquired', 'acquired'],
        [`Price (${reconciled.baseCurrency})`, 'pricePaidBase'],
        ['Regions', 'regions'],
        ['Notes', 'notes'],
      ],
      reconciled.library as unknown as Record<string, unknown>[],
    );
    downloadBlob(`psnlx-library_${today}.csv`, '\ufeff' + csv, 'text/csv;charset=utf-8');
  });
  document.getElementById('btn-exp-csv-tx')?.addEventListener('click', () => {
    const today = new Date().toISOString().slice(0, 10);
    const csv = toCsv(
      [
        ['Date', 'date'],
        ['Name', 'name'],
        ['Amount', 'amount'],
        ['Currency', 'currency'],
        ['Category', 'category'],
        ['Region', 'region'],
        ['Account', 'account'],
        ['Order ID', 'orderId'],
      ],
      reconciled.transactions as unknown as Record<string, unknown>[],
    );
    downloadBlob(`psnlx-transactions_${today}.csv`, '\ufeff' + csv, 'text/csv;charset=utf-8');
  });

  const themeSel = document.getElementById('s-theme') as HTMLSelectElement | null;
  themeSel?.addEventListener('change', () => {
    applyTheme(themeSel.value as ThemePref);
    render();
    showToast(`Theme set to ${themePref === 'system' ? 'Match System Theme' : themePref === 'light' ? 'Light Mode' : 'Dark Mode'}.`);
  });

  const baseSel = document.getElementById('s-base-currency') as HTMLSelectElement | null;
  baseSel?.addEventListener('change', async () => {
    workspace.baseCurrency = baseSel.value;
    await recomputeAndSave(true);
    void refreshFx(false);
  });

  const proxyInp = document.getElementById('s-igdb-proxy') as HTMLInputElement | null;
  proxyInp?.addEventListener('change', async () => {
    workspace.igdbProxyUrl = proxyInp.value.trim();
    await saveWorkspace(workspace);
    render();
    showToast('Saved IGDB Proxy URL.');
  });

  document.getElementById('btn-sync-igdb')?.addEventListener('click', () => void runIgdbSync());
  document.getElementById('btn-test-igdb')?.addEventListener('click', () => void testIgdbProxy());
  document.getElementById('btn-cancel-busy')?.addEventListener('click', () => {
    igdbAbortController?.abort();
  });
  document.getElementById('btn-clear-all')?.addEventListener('click', () => openConfirmResetDialog());
}

// ---- Bootstrap -------------------------------------------------------------------------

async function boot() {
  applyTheme(themePref);
  if ('serviceWorker' in navigator && !isRunningInExtension() && location.protocol === 'https:') {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // Global "/" shortcut focuses the active tab's search box
  window.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (e.target as HTMLElement | null)?.tagName ?? '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (document.querySelector('dialog[open]')) return;
    const search = (document.getElementById('lib-search') ??
      document.getElementById('tx-search')) as HTMLInputElement | null;
    if (search) {
      e.preventDefault();
      search.focus();
      search.select();
    }
  });

  const { workspace: loaded, syncedNew } = await loadWorkspace();
  workspace = loaded;
  await recomputeAndSave(false);
  if (syncedNew > 0) {
    showToast(`Synced ${syncedNew} new items from your PlayStation scan!`);
  }
  if (hasMissingFxRates()) {
    void refreshFx(true);
  }

  watchExtensionCaptures(async () => {
    const res = await loadWorkspace();
    workspace = res.workspace;
    await recomputeAndSave(false);
    if (res.syncedNew > 0) showToast(`Synced ${res.syncedNew} new items from PlayStation!`);
    if (hasMissingFxRates()) {
      void refreshFx(true);
    }
  });
}

void boot();
