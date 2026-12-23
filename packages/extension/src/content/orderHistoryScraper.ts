import {
  acctLabel,
  cleanOrderDetails,
  normalizeRegion,
  regionFromLocale,
  type TransactionScanRow,
} from '@psnlx/core/lite';
import {
  STORAGE_KEYS,
  storageGet,
  storageSet,
  type AccountIdentity,
  type LiveScanStatus,
  type StoredScanSummary,
} from '../shared/browserApi.js';
import {
  I18N_PATTERNS,
  ORDER_DETAILS_SELECTORS,
  ORDER_HISTORY_SELECTORS,
} from '../shared/selectors.js';
import { readOwnIdentity } from './libraryScraper.js';
import { ScanWakeLock } from './wakeLock.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn: () => boolean, ms: number, step = 100): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (fn()) return true;
    await sleep(step);
  }
  return false;
}

function isVisible(el: Element): boolean {
  if (el.classList.contains('sf-hidden')) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 || rect.height > 0;
}

async function resolveIdentity(regionOverride?: string): Promise<{ region: string; account: string }> {
  const own = readOwnIdentity();
  const localeReg = regionFromLocale(document.documentElement.lang);
  const overrides = await storageGet<Record<string, string>>(STORAGE_KEYS.regionOverrides, {});
  const byReg = await storageGet<Record<string, AccountIdentity>>(STORAGE_KEYS.identByRegion, {});

  if (regionOverride) {
    const reg = normalizeRegion(regionOverride);
    return { region: reg, account: own.account || byReg[reg]?.account || '' };
  }
  if (own.account) {
    const reg = normalizeRegion(
      overrides[own.account] || (own.regionSource === 'account' ? own.region : '') || own.region || localeReg,
    );
    return { region: reg, account: own.account };
  }
  const shared = await storageGet<AccountIdentity | null>(STORAGE_KEYS.ident, null);
  if (shared?.account && Date.now() - Date.parse(shared.at) < 120 * 60 * 1000) {
    const reg = normalizeRegion(overrides[shared.account] || shared.region || localeReg);
    return { region: reg, account: shared.account };
  }
  return { region: normalizeRegion(localeReg), account: '' };
}

/**
 * Fallback scraper for Sony's newer `/post-purchase/order-history` page.
 * Note: Sony omits prices and wallet top-ups on Order History cards; Transaction History
 * remains the primary source for exact prices & wallet balances.
 */
export class OrderHistoryScraper {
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

  private visibleCards(): Element[] {
    const all = [...document.querySelectorAll(ORDER_HISTORY_SELECTORS.card)];
    const visible = all.filter(isVisible);
    return visible.length > 0 ? visible : all;
  }

  private parseCard(card: Element): { orderId: string; dateRaw: string; names: string[] } | null {
    const orderId = (card.querySelector(ORDER_HISTORY_SELECTORS.orderIdValue)?.textContent ?? '').trim();
    const dateRaw = (card.querySelector(ORDER_HISTORY_SELECTORS.dateValue)?.textContent ?? '').trim();
    const hrefId =
      /\/order-details\/(\d+)/.exec(
        card.querySelector(ORDER_HISTORY_SELECTORS.detailsLink)?.getAttribute('href') ?? '',
      )?.[1] ?? '';
    const finalOrderId = orderId || hrefId;
    const names = [
      ...new Set(
        [...card.querySelectorAll<HTMLImageElement>(ORDER_HISTORY_SELECTORS.itemImage)]
          .map((img) => (img.getAttribute('alt') ?? '').trim())
          .filter(Boolean),
      ),
    ];
    if (!finalOrderId && names.length === 0) return null;
    return { orderId: finalOrderId, dateRaw, names };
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

  async run(options: { quick: boolean; regionOverride?: string }): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.paused = false;
    this.stopRequested = false;
    await this.wakeLock.acquire();

    let acctText = '';
    try {
      const ctx = await resolveIdentity(options.regionOverride);
      acctText = acctLabel(ctx.region, ctx.account);
      if (acctText) this.callbacks.onIdentity(acctText);

      const stored = await storageGet<Record<string, TransactionScanRow>>(STORAGE_KEYS.tx, {});
      const knownOrderIds = new Set(
        Object.values(stored)
          .filter((t) => (!ctx.region || t.region === ctx.region) && t.orderId)
          .map((t) => t.orderId),
      );

      let stagnant = 0;
      let rounds = 0;
      let lastCount = this.visibleCards().length;

      while (!this.stopRequested && rounds < 400 && stagnant < 3) {
        rounds++;
        while (this.paused && !this.stopRequested) await sleep(250);
        if (this.stopRequested) break;

        if (options.quick && knownOrderIds.size > 0) {
          const cards = this.visibleCards();
          let tailKnown = 0;
          for (let i = cards.length - 1; i >= 0; i--) {
            const parsed = this.parseCard(cards[i]!);
            if (parsed?.orderId && knownOrderIds.has(parsed.orderId)) tailKnown++;
            else break;
          }
          if (tailKnown >= 5) break;
        }

        const btn =
          document.querySelector<HTMLButtonElement>(ORDER_HISTORY_SELECTORS.loadMoreBtn) ??
          [...document.querySelectorAll('button')].find((b) =>
            I18N_PATTERNS.loadMoreBtn.test((b.textContent ?? '').trim()),
          );

        if (!btn || btn.disabled) break;
        await this.publishStatus(`Loading orders (${lastCount} visible)…`, null, acctText);
        btn.scrollIntoView({ block: 'center' });
        await sleep(180);
        btn.click();

        const grew = await waitFor(() => this.visibleCards().length > lastCount || this.stopRequested, 10_000, 120);
        if (grew && this.visibleCards().length > lastCount) {
          lastCount = this.visibleCards().length;
          stagnant = 0;
          await sleep(300);
        } else {
          stagnant++;
        }
      }

      const locale = (document.documentElement.lang || '').trim();
      let saved = 0;
      for (const card of this.visibleCards()) {
        const parsed = this.parseCard(card);
        if (!parsed) continue;
        const name = parsed.names.join(', ');
        // Do not overwrite richer Transaction History records that already carry an amount for this OrderID!
        const hasPricedEntry =
          Boolean(parsed.orderId) &&
          Object.values(stored).some((t) => t.orderId === parsed.orderId && Boolean(t.amountRaw));
        if (hasPricedEntry) continue;

        const key = [ctx.region, ctx.account, parsed.orderId, name, '', parsed.dateRaw].join('|');
        stored[key] = {
          ...(stored[key] ?? {}),
          dateRaw: parsed.dateRaw,
          amountRaw: stored[key]?.amountRaw ?? '',
          name,
          orderId: parsed.orderId,
          locale,
          region: ctx.region,
          account: ctx.account,
          details: stored[key]?.details ?? '',
          scannedAt: new Date().toISOString(),
        };
        saved++;
      }

      await storageSet(STORAGE_KEYS.tx, stored);
      const scans = await storageGet<Record<string, StoredScanSummary>>(STORAGE_KEYS.scans, {});
      const txScanKey = `tx|${ctx.region}|${ctx.account}|`;
      scans[txScanKey] = {
        at: new Date().toISOString(),
        rows: Object.values(stored).filter((t) => t.region === ctx.region && (t.account || '') === ctx.account).length,
        complete: Boolean(scans[txScanKey]?.complete),
      };
      await storageSet(STORAGE_KEYS.scans, scans);

      await this.publishStatus(
        `Saved ${saved} orders (dates & titles only — Sony hides prices here). Open Transaction History for prices!`,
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

/**
 * Captures an individual `/post-purchase/order-details/:orderId` page with full
 * itemized prices, subtotal, discount, total, and PII-redacted payment info.
 */
export async function captureSingleOrderDetails(): Promise<{ saved: boolean; summary: string }> {
  const ctx = await resolveIdentity();
  const orderIdFromUrl = /\/order-details\/(\d+)/.exec(location.pathname)?.[1] ?? '';

  let orderId = orderIdFromUrl;
  let dateRaw = '';
  for (const line of document.querySelectorAll(ORDER_DETAILS_SELECTORS.summaryItem)) {
    const label = (line.querySelector(ORDER_DETAILS_SELECTORS.summaryLabel)?.textContent ?? '').toLowerCase();
    const val = (line.querySelector(ORDER_DETAILS_SELECTORS.summaryValue)?.textContent ?? '').trim();
    if (/order\s*number|num[eé]ro|bestellnummer/.test(label) && val) orderId = val;
    if (/order\s*date|date|fecha|datum/.test(label) && val) dateRaw = val;
  }

  const items: Array<{ name: string; price: string }> = [];
  for (const el of document.querySelectorAll(ORDER_DETAILS_SELECTORS.digitalItem)) {
    const link = el.querySelector(ORDER_DETAILS_SELECTORS.itemLink);
    const titleEl = el.querySelector(ORDER_DETAILS_SELECTORS.itemTitle);
    const name = (titleEl?.textContent ?? link?.getAttribute('aria-label') ?? '').trim();
    const price = (el.querySelector(ORDER_DETAILS_SELECTORS.itemPrice)?.textContent ?? '').trim();
    if (name) items.push({ name, price });
  }

  let totalRaw = '';
  const ledgerLines: string[] = ['DETAILS'];
  for (const item of items) {
    ledgerLines.push(item.name);
    if (item.price) ledgerLines.push(item.price);
  }

  for (const row of document.querySelectorAll(ORDER_DETAILS_SELECTORS.ledgerRow)) {
    const spans = [...row.querySelectorAll('span')].map((s) => (s.textContent ?? '').trim()).filter(Boolean);
    if (spans.length >= 2) {
      const lbl = spans[0]!;
      const val = spans[spans.length - 1]!;
      if (row.matches(ORDER_DETAILS_SELECTORS.ledgerTotal) || /^total/i.test(lbl)) {
        totalRaw = val;
      }
      ledgerLines.push(lbl, val);
    }
  }

  if (!orderId && items.length === 0) {
    return { saved: false, summary: 'Could not read order details on this page.' };
  }

  const name = items.map((i) => i.name).join(', ') || `Order ${orderId}`;
  const stored = await storageGet<Record<string, TransactionScanRow>>(STORAGE_KEYS.tx, {});
  const key = [ctx.region, ctx.account, orderId, name, totalRaw, dateRaw].join('|');
  stored[key] = {
    dateRaw,
    amountRaw: totalRaw,
    name,
    orderId,
    locale: (document.documentElement.lang || '').trim(),
    region: ctx.region,
    account: ctx.account,
    details: cleanOrderDetails(ledgerLines.join('\n')),
    scannedAt: new Date().toISOString(),
  };
  await storageSet(STORAGE_KEYS.tx, stored);

  return {
    saved: true,
    summary: `Saved order ${orderId || ''} (${name}${totalRaw ? ` · ${totalRaw}` : ''}).`,
  };
}
