import {
  acctLabel,
  cleanOrderDetails,
  CURRENCY_REGION,
  normalizeRegion,
  parseAmount,
  regionFromLocale,
  STRONG_CURRENCIES,
  type TransactionScanRow,
} from '@psnlx/core/lite';
import {
  STORAGE_KEYS,
  storageGet,
  storageSet,
  type AccountIdentity,
  type LiveScanStatus,
  type RegionSource,
  type StoredScanSummary,
} from '../shared/browserApi.js';
import { I18N_PATTERNS, TX_SELECTORS } from '../shared/selectors.js';
import { readOwnIdentity, rememberIdentity } from './libraryScraper.js';
import { ScanWakeLock } from './wakeLock.js';

const CFG = {
  patienceMs: 6000,
  patienceStepMs: 3500,
  stagnantLimit: 5,
  maxRounds: 3000,
  fastMinMs: 60,
  fastMaxMs: 150,
  detailMinMs: 450,
  detailMaxMs: 900,
  quickStopOverlap: 5,
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rnd = (a: number, b: number) => a + Math.random() * (b - a);

async function waitFor(fn: () => boolean, ms: number, step = 60): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (fn()) return true;
    await sleep(step);
  }
  return false;
}

function pageTextExcludingHud(): string {
  return [...document.body.children]
    .filter((c) => !c.hasAttribute('data-psnlx') && !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(c.tagName))
    .map((c) => (c as HTMLElement).innerText || '')
    .join('\n');
}

export class TransactionScraper {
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
    while (this.paused && !this.stopRequested) await sleep(300);
  }

  private async publishStatus(message: string, progress: number | null, accountLabel: string) {
    this.callbacks.onStatus(message, progress);
    await storageSet(STORAGE_KEYS.scanStatus, {
      kind: this.running ? 'tx' : 'idle',
      running: this.running,
      paused: this.paused,
      message,
      progress,
      accountLabel,
      updatedAt: Date.now(),
    } satisfies LiveScanStatus);
  }

  private cards(): NodeListOf<Element> {
    return document.querySelectorAll(TX_SELECTORS.card);
  }

  private fieldsOf(card: Element): string[] {
    return [...card.querySelectorAll(TX_SELECTORS.fields)].map((x) => (x.textContent ?? '').trim());
  }

  private atEnd(): boolean {
    if (document.querySelector(TX_SELECTORS.endBanner)) return true;
    return I18N_PATTERNS.noMoreTx.test(pageTextExcludingHud());
  }

  private hasError(): boolean {
    return I18N_PATTERNS.siteError.test(pageTextExcludingHud());
  }

  detectNarrowDateFilter(): string | null {
    const match = I18N_PATTERNS.narrowDateFilter.exec(pageTextExcludingHud());
    return match ? match[0] : null;
  }

  private wrapEl(): Element {
    return document.querySelector(TX_SELECTORS.wrap) ?? document.scrollingElement ?? document.documentElement;
  }

  private guessRegionFromCards(): { region: string; currency: string; strong: boolean } {
    const list = [...this.cards()].slice(0, 15);
    for (const card of list) {
      const amt = this.fieldsOf(card)[1] ?? '';
      const [cur] = parseAmount(amt);
      if (cur && CURRENCY_REGION[cur]) {
        return {
          region: normalizeRegion(CURRENCY_REGION[cur]!),
          currency: cur,
          strong: STRONG_CURRENCIES.has(cur),
        };
      }
    }
    return { region: '', currency: '', strong: false };
  }

  async resolveContext(regionOverride?: string): Promise<{
    region: string;
    account: string;
    regionSource: RegionSource;
  }> {
    const own = readOwnIdentity();
    const fromCards = this.guessRegionFromCards();
    const localeReg = regionFromLocale(document.documentElement.lang);
    const shared = await storageGet<AccountIdentity | null>(STORAGE_KEYS.ident, null);
    const byReg = await storageGet<Record<string, AccountIdentity>>(STORAGE_KEYS.identByRegion, {});
    const overrides = await storageGet<Record<string, string>>(STORAGE_KEYS.regionOverrides, {});
    const sharedFresh = Boolean(shared?.account && Date.now() - Date.parse(shared.at) < 120 * 60 * 1000);

    // 1. Explicit manual HUD selection wins
    if (regionOverride) {
      const reg = normalizeRegion(regionOverride);
      const acct =
        own.account ||
        (sharedFresh && shared && (!shared.region || shared.region === reg) ? shared.account : '') ||
        byReg[reg]?.account ||
        '';
      return { region: reg, account: acct, regionSource: 'override' };
    }

    // 2. If page itself exposes an onlineId, respect per-account override, strong currency, or session country
    if (own.account) {
      if (overrides[own.account]) {
        return { region: normalizeRegion(overrides[own.account]!), account: own.account, regionSource: 'override' };
      }
      if (fromCards.strong && fromCards.region) {
        return { region: fromCards.region, account: own.account, regionSource: 'currency' };
      }
      if (own.region && own.regionSource === 'account') {
        return { region: own.region, account: own.account, regionSource: 'account' };
      }
      const reg = normalizeRegion(fromCards.region || own.region || localeReg);
      return {
        region: reg,
        account: own.account,
        regionSource: fromCards.region ? 'currency' : own.regionSource,
      };
    }

    // 3. In the checkout iframe (no own.account): NEVER let a stale shared identity from Account A
    //    override a conflicting currency on Account B!
    if (fromCards.region) {
      const sharedMatchesRegion =
        sharedFresh &&
        shared?.account &&
        (!shared.region ||
          normalizeRegion(shared.region) === fromCards.region ||
          shared.regionSource === 'locale');
      const regAccount = sharedMatchesRegion ? shared!.account : byReg[fromCards.region]?.account ?? '';
      return { region: fromCards.region, account: regAccount, regionSource: 'currency' };
    }

    if (sharedFresh && shared?.account) {
      const reg = normalizeRegion(overrides[shared.account] || shared.region || localeReg);
      return { region: reg, account: shared.account, regionSource: shared.regionSource ?? 'locale' };
    }

    const reg = normalizeRegion(localeReg);
    return { region: reg, account: '', regionSource: reg ? 'locale' : 'none' };
  }

  private keyOf(region: string, account: string, card: Element) {
    const f = this.fieldsOf(card);
    const idEl = card.querySelector(TX_SELECTORS.idEl);
    const orderId = idEl?.id ? idEl.id.split('-')[0] ?? '' : '';
    const key = [region, account, orderId, f[2] ?? '', f[1] ?? '', f[0] ?? ''].join('|');
    return { key, f, orderId };
  }

  async run(options: { quick: boolean; expandPaid: boolean; regionOverride?: string }): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.paused = false;
    this.stopRequested = false;
    await this.wakeLock.acquire();

    let acctText = '';
    try {
      const ctx = await this.resolveContext(options.regionOverride);
      if (!ctx.region) {
        await this.publishStatus('Waiting for transactions to appear — pick a region above or reload, then tap Start.', null, '');
        return;
      }
      if (ctx.account) {
        await rememberIdentity({ account: ctx.account, region: ctx.region, regionSource: ctx.regionSource });
      }
      acctText = acctLabel(ctx.region, ctx.account);
      this.callbacks.onIdentity(acctText || ctx.region);

      const stored = await storageGet<Record<string, TransactionScanRow>>(STORAGE_KEYS.tx, {});
      const knownOrderIds = new Set(
        Object.values(stored)
          .filter((t) => t.region === ctx.region && (t.account || '') === ctx.account && t.orderId)
          .map((t) => t.orderId),
      );

      let lastCount = this.cards().length;
      if (lastCount === 0) {
        await this.publishStatus('No transactions visible yet — wait for the list to appear and tap Start.', null, acctText);
        return;
      }

      let stagnant = 0;
      let round = 0;
      let errors = 0;
      let reachedEnd = false;
      let hitQuickStop = false;
      const t0 = Date.now();

      await this.publishStatus(
        `${options.quick ? 'Quick Syncing' : 'Loading'} order history (${lastCount} visible)…`,
        null,
        acctText,
      );

      while (!this.stopRequested && round < CFG.maxRounds) {
        round++;
        await this.tick();
        if (this.atEnd()) {
          reachedEnd = true;
          break;
        }
        if (stagnant >= CFG.stagnantLimit) break;

        if (document.hidden) {
          await this.publishStatus('Paused while tab is in background — bring tab back to continue.', null, acctText);
          await waitFor(() => !document.hidden || this.stopRequested, 3_600_000, 500);
          if (this.stopRequested) break;
        }

        // Smart Incremental Quick Sync: stop once we see 5 consecutive already-captured Order IDs
        if (options.quick && knownOrderIds.size > 0) {
          const cardList = [...this.cards()];
          let consecutiveKnown = 0;
          for (let i = cardList.length - 1; i >= 0; i--) {
            const { orderId } = this.keyOf(ctx.region, ctx.account, cardList[i]!);
            if (orderId && knownOrderIds.has(orderId)) consecutiveKnown++;
            else break;
          }
          if (consecutiveKnown >= CFG.quickStopOverlap) {
            hitQuickStop = true;
            break;
          }
        }

        if (this.hasError()) {
          errors++;
          if (errors > 3) {
            await this.publishStatus(`PlayStation showed repeated errors at ${this.cards().length} orders. Reopen Order History to continue.`, null, acctText);
            break;
          }
          await this.publishStatus(`PlayStation rate-limited — pausing 25s (retry ${errors}/3)…`, null, acctText);
          await sleep(25_000);
          const w2 = this.wrapEl();
          w2.scrollTo({ top: Math.max(0, w2.scrollHeight - 1400) });
          await sleep(1500);
          continue;
        }

        const w = this.wrapEl();
        if (stagnant === 0) w.scrollTop = w.scrollHeight;
        else w.scrollTo({ top: w.scrollHeight, behavior: 'smooth' });

        const more = [...document.querySelectorAll('button')].find((b) =>
          I18N_PATTERNS.loadMoreBtn.test((b.textContent ?? '').trim()),
        );
        more?.click();

        const patience = CFG.patienceMs + stagnant * CFG.patienceStepMs;
        const secs = Math.max(1, Math.round((Date.now() - t0) / 1000));
        const oldest = this.cards().length > 0 ? this.fieldsOf(this.cards()[this.cards().length - 1]!)[0] ?? '?' : '-';
        await this.publishStatus(
          `${options.quick ? 'Quick Sync' : 'Loading'}: ${this.cards().length} orders (back to ${oldest}, ${secs}s)…`,
          null,
          acctText,
        );

        const grew = await waitFor(
          () => this.cards().length > lastCount || this.atEnd() || this.stopRequested,
          patience,
          60,
        );
        if (this.atEnd()) {
          reachedEnd = true;
          break;
        }
        if (grew && this.cards().length > lastCount) {
          lastCount = this.cards().length;
          stagnant = 0;
          await sleep(rnd(CFG.fastMinMs, CFG.fastMaxMs));
        } else {
          stagnant++;
          if (!more && !this.hasError() && w.scrollHeight <= w.clientHeight + 48 && stagnant >= 2) {
            reachedEnd = true;
            break;
          }
          w.scrollTo({ top: Math.max(0, w.scrollHeight - 700) });
          if (stagnant === 2 && this.cards().length > 0) {
            this.cards()[this.cards().length - 1]!.scrollIntoView({ block: 'end' });
          }
          await sleep(750);
        }
      }

      // Save all visible cards
      const locale = (document.documentElement.lang || '').trim();
      for (const card of this.cards()) {
        const { key, f, orderId } = this.keyOf(ctx.region, ctx.account, card);
        if (f.length < 3) continue;
        stored[key] = {
          ...(stored[key] ?? {}),
          dateRaw: f[0]!,
          amountRaw: f[1]!,
          name: f[2]!,
          orderId,
          locale,
          region: ctx.region,
          account: ctx.account,
          details: stored[key]?.details ?? '',
          scannedAt: new Date().toISOString(),
        };
      }
      await storageSet(STORAGE_KEYS.tx, stored);

      // Expand paid orders without cached details to capture itemized prices & wallet charges
      let expandedCount = 0;
      if (options.expandPaid && !this.stopRequested) {
        const todo = [...this.cards()].filter((card) => {
          const { key, f } = this.keyOf(ctx.region, ctx.account, card);
          if (f.length < 3) return false;
          const [, amt] = parseAmount(f[1]!);
          if (amt === null || amt <= 0) return false;
          if (!f[2]!.includes(', ') && I18N_PATTERNS.walletFunding.test(f[2]!)) return false;
          return !stored[key]?.details;
        });

        let dirty = 0;
        for (let i = 0; i < todo.length && !this.stopRequested; i++) {
          await this.tick();
          const card = todo[i]!;
          await this.publishStatus(
            `Reading itemized prices (${i + 1} of ${todo.length})…`,
            (i + 1) / todo.length,
            acctText,
          );
          const btn = card.querySelector<HTMLButtonElement>(TX_SELECTORS.expandBtn) ?? card.querySelector('button');
          if (!btn) continue;
          card.scrollIntoView({ block: 'center' });
          await sleep(140);
          if (btn.getAttribute('aria-expanded') !== 'true') btn.click();
          if (!(await waitFor(() => btn.getAttribute('aria-expanded') === 'true', 4000, 80))) continue;
          await sleep(rnd(220, 420));
          const { key } = this.keyOf(ctx.region, ctx.account, card);
          if (stored[key]) {
            stored[key]!.details = cleanOrderDetails((card as HTMLElement).innerText || '');
            dirty++;
            expandedCount++;
          }
          if (dirty >= 10) {
            await storageSet(STORAGE_KEYS.tx, stored);
            dirty = 0;
          }
          if (btn.getAttribute('aria-expanded') === 'true') btn.click();
          await sleep(rnd(CFG.detailMinMs, CFG.detailMaxMs));
        }
        if (dirty > 0) await storageSet(STORAGE_KEYS.tx, stored);
      }

      const acctRows = Object.values(stored).filter(
        (t) => t.region === ctx.region && (t.account || '') === ctx.account,
      );
      const scans = await storageGet<Record<string, StoredScanSummary>>(STORAGE_KEYS.scans, {});
      scans[`tx|${ctx.region}|${ctx.account}|`] = {
        at: new Date().toISOString(),
        rows: acctRows.length,
        oldest: this.cards().length > 0 ? this.fieldsOf(this.cards()[this.cards().length - 1]!)[0] ?? '' : '',
        details: acctRows.filter((t) => Boolean(t.details)).length,
        complete: reachedEnd || hitQuickStop || this.atEnd(),
      };
      await storageSet(STORAGE_KEYS.scans, scans);

      await this.publishStatus(
        `Done! Stored ${acctRows.length} orders${expandedCount ? ` (+${expandedCount} itemized)` : ''}. Open Dashboard to view!`,
        1,
        acctText,
      );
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
