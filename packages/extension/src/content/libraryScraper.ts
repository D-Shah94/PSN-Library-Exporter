import {
  acctLabel,
  normalizeRegion,
  PURCHASED_TAB,
  regionFromLocale,
  regionFromUrl,
  type LibraryScanRow,
  type TransactionScanRow,
} from '@psnlx/core/lite';
import {
  STORAGE_KEYS,
  storageGet,
  storageSet,
  type AccountIdentity,
  type LiveScanStatus,
  type RegionSource,
  type ScanCheckpoint,
  type StoredScanSummary,
} from '../shared/browserApi.js';
import { I18N_PATTERNS, LIB_SELECTORS } from '../shared/selectors.js';
import { ScanWakeLock } from './wakeLock.js';

export const COMMON_PSN_REGIONS = [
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
] as const;

const CFG = {
  minDelayMs: 1800,
  maxDelayMs: 3200,
  pageTimeoutMs: 25000,
  controlWaitMs: 8000,
  maxPages: 300,
  checkpointMaxAgeMs: 24 * 60 * 60 * 1000,
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rnd = (a: number, b: number) => a + Math.random() * (b - a);

async function waitFor(fn: () => boolean, ms: number, step = 200): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (fn()) return true;
    await sleep(step);
  }
  return false;
}

function extractCountryCode(rec: Record<string, unknown>): string {
  for (const key of ['country', 'countryCode', 'accountCountry', 'country_code', 'region']) {
    const val = rec[key];
    if (typeof val === 'string' && /^[a-z]{2}$/i.test(val.trim())) {
      return val.trim();
    }
  }
  return '';
}

function findUserDataRecursive(
  obj: unknown,
  depth = 0,
): { onlineId?: string; country?: string } | null {
  if (!obj || typeof obj !== 'object' || depth > 12) return null;
  const rec = obj as Record<string, unknown>;
  if (typeof rec.onlineId === 'string' && rec.onlineId.trim()) {
    return {
      onlineId: rec.onlineId.trim(),
      country: extractCountryCode(rec) || undefined,
    };
  }
  for (const val of Object.values(rec)) {
    if (val && typeof val === 'object') {
      const hit = findUserDataRecursive(val, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function findSessionCountryRecursive(obj: unknown, depth = 0): string {
  if (!obj || typeof obj !== 'object' || depth > 10) return '';
  const rec = obj as Record<string, unknown>;
  for (const [k, v] of Object.entries(rec)) {
    if (v && typeof v === 'object' && /^(userData|session|account|accountInfo|profile|user)$/i.test(k)) {
      const code = extractCountryCode(v as Record<string, unknown>);
      if (code) return code;
    }
  }
  for (const val of Object.values(rec)) {
    if (val && typeof val === 'object') {
      const hit = findSessionCountryRecursive(val, depth + 1);
      if (hit) return hit;
    }
  }
  return '';
}

export interface DetectedIdentity {
  account: string;
  region: string;
  regionSource: RegionSource;
}

export function readOwnIdentity(): DetectedIdentity {
  let account = '';
  let region = '';
  let regionSource: RegionSource = 'none';
  try {
    const el = document.getElementById('__NEXT_DATA__');
    if (el?.textContent) {
      const parsed = JSON.parse(el.textContent) as {
        props?: { appProps?: { session?: { userData?: Record<string, unknown> } } };
      };
      const direct = parsed.props?.appProps?.session?.userData;
      const u =
        direct && typeof direct.onlineId === 'string' && direct.onlineId.trim()
          ? { onlineId: direct.onlineId.trim(), country: extractCountryCode(direct) }
          : findUserDataRecursive(parsed);
      account = String(u?.onlineId ?? '').trim();
      const rawCountry = String(u?.country ?? '') || findSessionCountryRecursive(parsed);
      if (rawCountry) {
        region = normalizeRegion(rawCountry);
        if (region) regionSource = 'account';
      }
    }
  } catch {
    // Ignore malformed script tag
  }
  if (!account) {
    const hdr = document.querySelector(LIB_SELECTORS.headerOnlineId);
    if (hdr?.textContent) account = hdr.textContent.trim();
  }
  if (!region && location.hostname === 'store.playstation.com') {
    const urlReg = regionFromUrl(location.href);
    if (urlReg) {
      region = urlReg;
      regionSource = 'url';
    }
  }
  if (!region) {
    const locReg = regionFromLocale(document.documentElement.lang);
    if (locReg) {
      region = locReg;
      regionSource = 'locale';
    }
  }
  return { account, region, regionSource };
}

export async function setAccountRegionOverride(account: string, region: string): Promise<void> {
  const normReg = normalizeRegion(region);
  if (!normReg) return;
  if (account) {
    const overrides = await storageGet<Record<string, string>>(STORAGE_KEYS.regionOverrides, {});
    overrides[account] = normReg;
    await storageSet(STORAGE_KEYS.regionOverrides, overrides);
  }
  await rememberIdentity({ account, region: normReg, regionSource: 'override' });
}

export async function rememberIdentity(id: {
  account: string;
  region: string;
  regionSource?: RegionSource;
}): Promise<void> {
  if (!id.account) return;
  const normReg = normalizeRegion(id.region);
  const nowIso = new Date().toISOString();
  const cur = await storageGet<AccountIdentity | null>(STORAGE_KEYS.ident, null);
  const authoritative =
    id.regionSource === 'override' ||
    id.regionSource === 'account' ||
    id.regionSource === 'currency' ||
    id.regionSource === 'url';

  if (
    !cur ||
    cur.account !== id.account ||
    (normReg && cur.region !== normReg && (authoritative || cur.regionSource === 'locale')) ||
    Date.now() - Date.parse(cur.at) > 60_000
  ) {
    await storageSet(STORAGE_KEYS.ident, {
      account: id.account,
      region: normReg,
      regionSource: id.regionSource ?? 'locale',
      at: nowIso,
    } satisfies AccountIdentity);
  }

  // Only index identByRegion when the region is authoritative (never pollute a region with a browser-locale guess!)
  if (normReg && authoritative) {
    const byReg = await storageGet<Record<string, AccountIdentity>>(STORAGE_KEYS.identByRegion, {});
    const existing = byReg[normReg];
    if (!existing || existing.account !== id.account || Date.now() - Date.parse(existing.at) > 60_000) {
      byReg[normReg] = {
        account: id.account,
        region: normReg,
        regionSource: id.regionSource,
        at: nowIso,
      };
      await storageSet(STORAGE_KEYS.identByRegion, byReg);
    }
  }
}

/**
 * Resolves the active PSN account & store region on library.playstation.com with strict precedence:
 * 1. Explicit manual HUD override for this tab or saved per-account region override
 * 2. Authoritative account country from Sony's __NEXT_DATA__ session userData
 * 3. Unambiguous region already captured in Transaction History for this exact account
 * 4. Storefront/tile/browser locale fallback (marked regionSource='locale' so HUD prompts user to verify)
 */
export async function resolveLibraryIdentity(
  tileRegionFallback: string,
  manualRegion?: string,
): Promise<DetectedIdentity> {
  const own = readOwnIdentity();
  const account = own.account;

  if (manualRegion) {
    return { account, region: normalizeRegion(manualRegion), regionSource: 'override' };
  }

  if (account) {
    const overrides = await storageGet<Record<string, string>>(STORAGE_KEYS.regionOverrides, {});
    if (overrides[account]) {
      return { account, region: normalizeRegion(overrides[account]!), regionSource: 'override' };
    }
  }

  // Authoritative session country ALWAYS beats tile/browser UI locale (e.g. /en-gb/ when logged into TR/US!)
  if (own.region && own.regionSource === 'account') {
    return { account, region: own.region, regionSource: 'account' };
  }

  // If we already have transactions for this exact account in a single region, use that strong signal
  if (account) {
    const txMap = await storageGet<Record<string, TransactionScanRow>>(STORAGE_KEYS.tx, {});
    const regs = new Set(
      Object.values(txMap)
        .filter((t) => t.account === account && t.region)
        .map((t) => normalizeRegion(t.region)),
    );
    if (regs.size === 1) {
      return { account, region: [...regs][0]!, regionSource: 'currency' };
    }
  }

  const fallbackReg = normalizeRegion(own.region || tileRegionFallback);
  return {
    account,
    region: fallbackReg,
    regionSource: fallbackReg ? 'locale' : 'none',
  };
}

export class LibraryScraper {
  running = false;
  paused = false;
  stopRequested = false;
  private wakeLock = new ScanWakeLock();

  constructor(
    private callbacks: {
      onStatus: (msg: string, progress: number | null) => void;
      onIdentity: (label: string) => void;
    },
  ) {}

  private async tick(): Promise<void> {
    while (this.paused && !this.stopRequested) {
      await sleep(300);
    }
  }

  private async publishStatus(message: string, progress: number | null, accountLabel: string) {
    this.callbacks.onStatus(message, progress);
    const status: LiveScanStatus = {
      kind: this.running ? 'lib' : 'idle',
      running: this.running,
      paused: this.paused,
      message,
      progress,
      accountLabel,
      updatedAt: Date.now(),
    };
    await storageSet(STORAGE_KEYS.scanStatus, status);
  }

  private tiles(): NodeListOf<Element> {
    return document.querySelectorAll(LIB_SELECTORS.tile);
  }

  private reportedTotal(): number | null {
    for (const h of document.querySelectorAll('h1, h2')) {
      const txt = h.textContent ?? '';
      for (const re of I18N_PATTERNS.reportedTotal) {
        const m = re.exec(txt);
        if (m?.[1]) {
          const digits = m[1].replace(/[^\d]/g, '');
          const n = Number.parseInt(digits, 10);
          if (!Number.isNaN(n) && n > 0) return n;
        }
      }
    }
    return null;
  }

  private totalPages(): number {
    const nums = [...document.querySelectorAll<HTMLButtonElement>(LIB_SELECTORS.pageBtns)]
      .map((b) => Number.parseInt(b.value, 10))
      .filter((n) => !Number.isNaN(n));
    return nums.length > 0 ? Math.max(...nums) : 1;
  }

  private currentPageNo(): number {
    const c = document.querySelector(LIB_SELECTORS.currentPage);
    return c ? Number.parseInt(c.textContent ?? '1', 10) || 1 : 1;
  }

  private signature(): string {
    return [...this.tiles()]
      .map((t) => t.querySelector(LIB_SELECTORS.link)?.getAttribute('data-telemetry-meta') ?? '')
      .join('|');
  }

  private usable(b: Element | null): b is HTMLButtonElement {
    return (
      b instanceof HTMLButtonElement &&
      !b.disabled &&
      b.getAttribute('aria-disabled') !== 'true'
    );
  }

  private parseTile(tile: Element, pageNo: number, account: string): LibraryScanRow | null {
    const a = tile.querySelector(LIB_SELECTORS.link);
    if (!a) return null;
    let meta: { titleName?: string; titleId?: string; productId?: string; conceptId?: string } = {};
    try {
      meta = JSON.parse(a.getAttribute('data-telemetry-meta') ?? '{}') as typeof meta;
    } catch {
      // Ignore parse error
    }
    const name = (meta.titleName ?? tile.querySelector(LIB_SELECTORS.title)?.textContent ?? '').trim();
    if (!name) return null;
    const href = (a.getAttribute('href') ?? '').split('?')[0] ?? '';
    const loc = (/\/([a-z]{2}-[a-z]{2})\//i.exec(href) ?? [])[1] ?? '';
    const img = tile.querySelector<HTMLImageElement>(LIB_SELECTORS.image);
    const rawImg = img ? img.currentSrc || img.src || '' : '';
    const image = /^https?:/i.test(rawImg) ? rawImg.split('?')[0]! : '';

    return {
      name,
      platform: [...tile.querySelectorAll(LIB_SELECTORS.platform)]
        .map((s) => (s.textContent ?? '').trim())
        .filter(Boolean)
        .join('/'),
      titleId: meta.titleId ?? '',
      productId: meta.productId ?? '',
      conceptId: meta.conceptId ?? '',
      subscription: /ps\s*plus/i.test(tile.querySelector(LIB_SELECTORS.service)?.textContent ?? '')
        ? 'PS_PLUS'
        : 'NONE',
      storeUrl: href,
      image,
      locale: loc.toLowerCase(),
      region: regionFromLocale(loc),
      account,
      tab: PURCHASED_TAB,
      reportedTotal: '',
      page: pageNo,
      scannedAt: new Date().toISOString(),
    };
  }

  private async gentleScroll(): Promise<void> {
    const needsArt = [...this.tiles()].some((t) => {
      const img = t.querySelector<HTMLImageElement>(LIB_SELECTORS.image);
      return img && !/^https?:/i.test(img.currentSrc || img.src || '');
    });
    if (!needsArt) return;
    const h = document.documentElement.scrollHeight;
    for (let y = 0; y < h; y += 900) {
      window.scrollTo(0, y);
      await this.tick();
      if (this.stopRequested) return;
      await sleep(70);
    }
    await sleep(300);
    window.scrollTo(0, 0);
  }

  private async settle(): Promise<boolean> {
    let last = '';
    let stable = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < CFG.pageTimeoutMs && !this.stopRequested) {
      await this.tick();
      await sleep(200);
      const sig = this.signature();
      if (sig && sig === last) {
        if (++stable >= 4) return true;
      } else {
        last = sig;
        stable = 0;
      }
    }
    return false;
  }

  private atLastPage(capturedForAcct: number): boolean {
    const nav = document.querySelector(LIB_SELECTORS.paginationNav);
    const nums = [...document.querySelectorAll<HTMLButtonElement>(LIB_SELECTORS.pageBtns)]
      .map((b) => Number(b.value))
      .filter(Number.isFinite);
    const nextBtn = document.querySelector(LIB_SELECTORS.next);
    if (!nav || nums.length === 0) {
      // Single-page library (no pagination controls rendered and no usable Next button)
      if (!this.usable(nextBtn)) return true;
      const total = this.reportedTotal();
      return Boolean(total && capturedForAcct >= total);
    }
    return this.currentPageNo() >= Math.max(...nums) && !this.usable(nextBtn);
  }

  private async stepPage(dir: 1 | -1, capturedForAcct: number, acctText: string): Promise<'moved' | 'end' | 'stopped' | 'stuck'> {
    const from = this.currentPageNo();
    const want = from + dir;
    const sigBefore = this.signature();
    const moved = () => this.currentPageNo() === want && Boolean(this.signature()) && this.signature() !== sigBefore;
    const edge = () => document.querySelector(dir > 0 ? LIB_SELECTORS.next : LIB_SELECTORS.prev);
    const findBtn = (): HTMLButtonElement | null => {
      const num = document.querySelector(`nav[data-qa="pagination"] ol button[value="${want}"]`);
      if (this.usable(num)) return num;
      const e = edge();
      return this.usable(e) ? e : null;
    };

    for (let attempt = 1; attempt <= 4 && !this.stopRequested; attempt++) {
      await this.tick();
      if (moved()) return (await this.settle()) ? 'moved' : 'stuck';
      if (dir > 0 && this.atLastPage(capturedForAcct)) return 'end';
      if (dir < 0 && from <= 1) return 'end';

      await this.publishStatus(`Waiting for page ${want} (try ${attempt}/4)…`, null, acctText);
      await waitFor(() => this.stopRequested || moved() || findBtn() !== null, CFG.controlWaitMs, 150);
      if (this.stopRequested) return 'stopped';
      if (moved()) return (await this.settle()) ? 'moved' : 'stuck';

      const btn = findBtn();
      if (!btn) continue;
      btn.scrollIntoView({ block: 'center' });
      await sleep(180);
      await this.tick();
      if (this.stopRequested) return 'stopped';
      if (moved()) return (await this.settle()) ? 'moved' : 'stuck';
      findBtn()?.click();

      if (await waitFor(() => this.stopRequested || moved(), CFG.pageTimeoutMs, 150)) {
        return this.stopRequested ? 'stopped' : (await this.settle()) ? 'moved' : 'stuck';
      }
    }
    return this.stopRequested ? 'stopped' : 'stuck';
  }

  private async gotoPage(target: number, capturedForAcct: number, acctText: string): Promise<boolean> {
    let guard = 0;
    while (!this.stopRequested && this.currentPageNo() !== target && guard++ < 400) {
      const cur = this.currentPageNo();
      if (target === 1 && cur > 2) {
        const p1 = document.querySelector(LIB_SELECTORS.page1);
        if (this.usable(p1)) {
          const sig = this.signature();
          p1.click();
          if (await waitFor(() => this.currentPageNo() === 1 && Boolean(this.signature()) && this.signature() !== sig, CFG.pageTimeoutMs)) {
            await this.settle();
            continue;
          }
        }
      }
      await this.publishStatus(
        `Moving to page ${target} (currently ${cur})…`,
        Math.min(cur, target) / Math.max(cur, target, 1),
        acctText,
      );
      const res = await this.stepPage(target > cur ? 1 : -1, capturedForAcct, acctText);
      if (res !== 'moved') return false;
      await sleep(rnd(300, 650));
    }
    return this.currentPageNo() === target;
  }

  async run(options: { quick: boolean; regionOverride?: string }): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.paused = false;
    this.stopRequested = false;
    await this.wakeLock.acquire();

    let acctText = '';
    try {
      const tab = location.pathname.split('/')[1] ?? '';
      if (tab !== PURCHASED_TAB) {
        await this.publishStatus('Open your Purchased tab (library.playstation.com/recently-purchased) first.', null, '');
        return;
      }

      await this.publishStatus('Looking for your game tiles…', null, '');
      if (!(await waitFor(() => this.tiles().length > 0, CFG.pageTimeoutMs))) {
        await this.publishStatus('No game tiles found yet — make sure you are signed in and reload.', null, '');
        return;
      }

      const firstTile = this.tiles()[0];
      const tileRegion = firstTile ? this.parseTile(firstTile, 1, '')?.region ?? '' : '';
      const resolved = await resolveLibraryIdentity(tileRegion, options.regionOverride);
      const region = resolved.region;
      let account = resolved.account;

      // Only borrow a cached online ID if we have an authoritative region that matches it (never hijack
      // Account 1's ID when switching to Account 2 on a browser-locale /en-gb/ page!)
      if (!account && region && resolved.regionSource !== 'locale') {
        const byReg = await storageGet<Record<string, AccountIdentity>>(STORAGE_KEYS.identByRegion, {});
        const matched = byReg[region];
        if (matched?.account && Date.now() - Date.parse(matched.at) < 15 * 60 * 1000) {
          account = matched.account;
        }
      }

      if (!region) {
        await this.publishStatus('Region not detected yet — pick a region above, then tap Start.', null, '');
        return;
      }
      if (account) {
        await rememberIdentity({ account, region, regionSource: resolved.regionSource });
      }
      acctText = acctLabel(region, account);
      this.callbacks.onIdentity(acctText || region);

      const items = await storageGet<Record<string, LibraryScanRow>>(STORAGE_KEYS.lib, {});
      const checkpoints = await storageGet<Record<string, ScanCheckpoint>>(STORAGE_KEYS.checkpoint, {});
      const scans = await storageGet<Record<string, StoredScanSummary>>(STORAGE_KEYS.scans, {});
      const acctKey = `${region}|${account}`;
      const scanKey = `lib|${region}|${account}|${PURCHASED_TAB}`;
      const prevScan = scans[scanKey];
      const countFor = () =>
        Object.values(items).filter((r) => r.region === region && (r.account || '') === account).length;
      const total = this.reportedTotal();

      // If no games are stored yet for this account, treat Quick Sync as a checkpointed first full scan!
      const effectiveQuick = options.quick && countFor() > 0;

      let cp: ScanCheckpoint | null = null;
      if (!effectiveQuick) {
        const rawCp = checkpoints[acctKey];
        if (
          rawCp &&
          Date.now() - Date.parse(rawCp.at) < CFG.checkpointMaxAgeMs &&
          rawCp.page > 1 &&
          countFor() > 0 &&
          (!rawCp.total || !total || rawCp.total === total)
        ) {
          cp = rawCp;
        } else if (!options.quick) {
          // Clear stale checkpoint, but do NOT delete existing items until the fresh full scan completes
          delete checkpoints[acctKey];
          await storageSet(STORAGE_KEYS.checkpoint, checkpoints);
        }
      }

      const targetPage = cp ? cp.page : 1;
      if (this.currentPageNo() !== targetPage) {
        const reached = await this.gotoPage(targetPage, countFor(), acctText);
        if (!reached) {
          await this.publishStatus(
            this.stopRequested ? 'Stopped.' : `Could not reach page ${targetPage}. Tap Start to retry.`,
            null,
            acctText,
          );
          return;
        }
      }

      const startedFromPage1 = targetPage === 1 && !cp;
      const seenKeysThisRun = new Set<string>();
      let pages = 0;
      let quickAddedTotal = 0;
      let reachedEnd = false;
      let finalMessage = '';

      while (!this.stopRequested && pages < CFG.maxPages) {
        await this.tick();
        if (document.hidden) {
          await this.publishStatus('Paused while tab is in background — bring tab back to continue.', null, acctText);
          await waitFor(() => !document.hidden || this.stopRequested, 3_600_000, 500);
          if (this.stopRequested) break;
        }

        const n = this.currentPageNo();
        const pagesTotal = this.totalPages();
        await this.publishStatus(
          `${effectiveQuick ? 'Quick Sync' : 'Scanning'} page ${n} of ${pagesTotal} (${countFor()}${total ? `/${total}` : ''} games)…`,
          n / pagesTotal,
          acctText,
        );

        const settled = await this.settle();
        if (this.stopRequested) break;
        if (!settled) {
          finalMessage = `Page ${n} timed out. Saved progress — tap Start to resume.`;
          await this.publishStatus(finalMessage, null, acctText);
          return;
        }

        await this.gentleScroll();
        let addedOnPage = 0;
        for (const tile of this.tiles()) {
          const rec = this.parseTile(tile, n, account);
          if (!rec) continue;
          rec.region = region;
          rec.reportedTotal = total ? String(total) : '';
          const stableId = rec.titleId || rec.productId || rec.storeUrl || rec.name;
          const rowKey = [region, account, stableId, rec.productId].join('|');
          seenKeysThisRun.add(rowKey);
          if (!items[rowKey]) addedOnPage++;
          items[rowKey] = { ...(items[rowKey] ?? {}), ...rec };
        }
        quickAddedTotal += addedOnPage;
        await storageSet(STORAGE_KEYS.lib, items);
        pages++;

        if (!effectiveQuick) {
          checkpoints[acctKey] = { page: n, rows: countFor(), total, at: new Date().toISOString() };
          await storageSet(STORAGE_KEYS.checkpoint, checkpoints);
        }

        const isAtLast = this.atLastPage(countFor());

        if (effectiveQuick && addedOnPage === 0) {
          const gotNow = countFor();
          const quickComplete = Boolean(
            prevScan?.complete ||
              isAtLast ||
              total === null ||
              gotNow >= Math.max(1, Math.floor(total * 0.9)),
          );
          scans[scanKey] = {
            at: new Date().toISOString(),
            rows: gotNow,
            total,
            complete: quickComplete,
          };
          await storageSet(STORAGE_KEYS.scans, scans);
          finalMessage = `Quick Sync complete! Found ${quickAddedTotal} new game${quickAddedTotal === 1 ? '' : 's'} (${gotNow} total stored).`;
          await this.publishStatus(finalMessage, 1, acctText);
          return;
        }

        // Only write in-progress complete=false if more pages remain (avoids transient Partial flash on 1-page libraries)
        if (!isAtLast) {
          scans[scanKey] = {
            at: new Date().toISOString(),
            rows: countFor(),
            total,
            complete: Boolean(effectiveQuick && prevScan?.complete),
          };
          await storageSet(STORAGE_KEYS.scans, scans);
        }

        if (isAtLast) {
          reachedEnd = true;
          break;
        }
        await sleep(rnd(CFG.minDelayMs, CFG.maxDelayMs));
        await this.tick();
        if (this.stopRequested) break;

        const r = await this.stepPage(1, countFor(), acctText);
        if (r === 'end') {
          reachedEnd = true;
          break;
        }
        if (r === 'stopped') break;
        if (r === 'stuck') {
          finalMessage = `Paused at page ${n} — tap Start to resume from here.`;
          await this.publishStatus(finalMessage, null, acctText);
          return;
        }
      }

      // If we started a fresh full scan from page 1 and reached the last page, prune any tiles that were
      // removed from this account's library so Missing detection stays accurate.
      if (!this.stopRequested && reachedEnd && startedFromPage1 && seenKeysThisRun.size > 0) {
        let pruned = false;
        for (const k of Object.keys(items)) {
          if (items[k]?.region === region && (items[k]?.account || '') === account && !seenKeysThisRun.has(k)) {
            delete items[k];
            pruned = true;
          }
        }
        if (pruned) await storageSet(STORAGE_KEYS.lib, items);
      }

      const got = countFor();
      const complete =
        !this.stopRequested &&
        (reachedEnd || Boolean(!total || got >= Math.max(1, Math.floor(total * 0.9))));
      if (complete) {
        delete checkpoints[acctKey];
        await storageSet(STORAGE_KEYS.checkpoint, checkpoints);
      }
      scans[scanKey] = {
        at: new Date().toISOString(),
        rows: got,
        total,
        complete,
      };
      await storageSet(STORAGE_KEYS.scans, scans);

      finalMessage = complete
        ? `Done! Captured ${got}${total ? `/${total}` : ''} games for ${acctText}. Open Dashboard to view!`
        : `Saved ${got} games (${this.stopRequested ? 'Stopped' : 'Partial'}). Tap Start anytime to resume.`;
      await this.publishStatus(finalMessage, complete ? 1 : null, acctText);
    } catch (err) {
      await this.publishStatus(`Error: ${err instanceof Error ? err.message : String(err)}`, null, acctText);
    } finally {
      this.running = false;
      this.paused = false;
      await this.wakeLock.release();
      const prev = await storageGet<LiveScanStatus | null>(STORAGE_KEYS.scanStatus, null);
      await storageSet(STORAGE_KEYS.scanStatus, {
        kind: 'idle',
        running: false,
        paused: false,
        message: prev?.message ?? 'Idle',
        progress: prev?.progress === 1 ? 1 : null,
        accountLabel: acctText,
        updatedAt: Date.now(),
      } satisfies LiveScanStatus);
    }
  }
}
