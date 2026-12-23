import {
  GAME_TYPES,
  PURCHASED_TAB,
  type AccessKind,
  type EditionRecord,
  type LibraryGame,
  type LibraryScanRow,
  type MatchReviewItem,
  type MergedEdition,
  type PersistedWorkspace,
  type ReconcileResult,
  type TransactionRecord,
  type TransactionScanRow,
  type TrophyEntry,
  type UserGameMeta,
  type UserOverrides,
  type WalletLedgerRow,
  type WalletSummary,
} from './types.js';
import { classifyLibrary, classifyTxName } from './classify.js';
import { getBuiltinCollections } from './collections.js';
import {
  acctLabel,
  baseKey,
  collKey,
  CURRENCY_REGION,
  inferDayFirst,
  isOnlineId,
  keysOf,
  linkForRegion,
  looseKey,
  norm,
  normalizeRegion,
  parseAmount,
  parseDate,
  parseOrderId,
  REGION_CURRENCY,
  regionFromLocale,
  similarityRatio,
  splitPlatforms,
  titleNumber,
  txRegion,
  weakKeys,
} from './normalize.js';
import { parseOrderDetails } from './parsers.js';
import { redactPii, str } from './redact.js';
import { lookupFxRate } from './fx.js';
import { DEFAULT_IGDB_PROXY_URL } from './igdb.js';

export function emptyOverrides(): UserOverrides {
  return {
    aliases: {},
    collections: {},
    trophyAliases: {},
    typeOverrides: {},
    igdbOverrides: {},
  };
}

export function createEmptyWorkspace(): PersistedWorkspace {
  return {
    version: 9,
    updatedAt: new Date().toISOString(),
    baseCurrency: '',
    igdbProxyUrl: DEFAULT_IGDB_PROXY_URL,
    editions: [],
    transactions: [],
    legacyTransactions: [],
    trophies: [],
    scans: [],
    changes: [],
    userMeta: {},
    overrides: emptyOverrides(),
    walletBalancesReported: {},
    fxCache: { rates: {} },
    igdbCache: {},
  };
}

function findEdition(
  editions: EditionRecord[],
  r: LibraryScanRow,
  allowBlankMatch: boolean,
): EditionRecord | undefined {
  const same = (e: EditionRecord) =>
    e.region === r.region &&
    (e.account === r.account || (allowBlankMatch && (e.account === '' || r.account === '')));

  for (const e of editions) {
    if (same(e) && r.productId && e.productId === r.productId && e.titleId === r.titleId) {
      return e;
    }
  }
  if (r.titleId) {
    for (const e of editions) {
      if (same(e) && e.titleId === r.titleId) return e;
    }
  }
  for (const e of editions) {
    if (
      same(e) &&
      !e.titleId &&
      norm(e.name) === norm(r.name) &&
      (!e.platform || !r.platform || e.platform === r.platform)
    ) {
      return e;
    }
  }
  for (const e of editions) {
    if (
      (e.region === 'UNKNOWN' || e.region === '') &&
      !e.titleId &&
      norm(e.name) === norm(r.name) &&
      e.platform === r.platform
    ) {
      e.region = r.region;
      return e;
    }
  }
  return undefined;
}

/**
 * Merges a batch of library scan rows (potentially spanning multiple accounts) into workspace.
 */
export function mergeLibraryScan(
  ws: PersistedWorkspace,
  rows: LibraryScanRow[],
  source: string,
  partial = false,
): { added: number; missing: number; accounts: string[] } {
  const today = new Date().toISOString().slice(0, 10);
  const grouped = new Map<string, LibraryScanRow[]>();
  for (const r of rows) {
    const tab = r.tab || PURCHASED_TAB;
    if (tab !== PURCHASED_TAB) continue;
    const region = normalizeRegion(r.region) || 'UNKNOWN';
    const account = str(r.account);
    const key = `${region}|${account}|${tab}`;
    const list = grouped.get(key) ?? [];
    list.push({ ...r, region, account, tab });
    grouped.set(key, list);
  }

  let totalAdded = 0;
  let totalMissing = 0;
  const accounts: string[] = [];

  for (const [, part] of grouped) {
    const first = part[0]!;
    const region = first.region;
    const account = first.account;
    const tab = first.tab;
    accounts.push(acctLabel(region, account));

    const repRaw = part.find((x) => /^\d+$/.test(str(x.reportedTotal)))?.reportedTotal;
    const reportedTotal = repRaw ? Number.parseInt(repRaw, 10) : null;
    const date = str(first.scannedAt).slice(0, 10) || today;
    // Sony's header counter occasionally exceeds rendered unique tiles by a few hidden/duplicate entitlements.
    // When the caller confirms a non-partial full scan, treat >=90% of reportedTotal as complete while still
    // flagging genuinely truncated exports.
    const complete =
      !partial &&
      (reportedTotal === null ||
        part.length >= reportedTotal ||
        part.length >= Math.max(1, Math.floor(reportedTotal * 0.9)));

    ws.scans = ws.scans.filter(
      (x) =>
        !(
          x.scanDate === date &&
          x.region === region &&
          x.account === account &&
          x.tab === tab &&
          x.sourceFile === source
        ),
    );
    ws.scans.push({
      scanDate: date,
      region,
      account,
      tab,
      rowsCaptured: part.length,
      reportedTotal: reportedTotal ?? '',
      complete: complete ? 'Yes' : 'No',
      sourceFile: source,
    });

    // Only allow matching blank-account editions if there isn't another distinct named account in this region
    const otherNamedInRegion = ws.editions.some(
      (e) => e.region === region && e.account !== '' && e.account !== account,
    );
    const allowBlankMatch = !otherNamedInRegion;

    const hadAny = ws.editions.some(
      (e) =>
        e.region === region &&
        (e.account === account || (allowBlankMatch && e.account === '')),
    );
    const seen = new Set<EditionRecord>();
    const addedRows: LibraryScanRow[] = [];

    for (const r of part) {
      let e = findEdition(ws.editions, r, allowBlankMatch);
      if (!e) {
        const auto = classifyLibrary(r.name);
        e = {
          region,
          account,
          platform: r.platform,
          name: r.name,
          type: auto,
          titleId: r.titleId,
          productId: r.productId,
          conceptId: r.conceptId,
          accessTile: r.subscription || 'NONE',
          storeLink: r.storeUrl,
          imageUrl: r.image,
          firstSeen: date,
          lastSeen: date,
          status: 'Present',
          autoType: auto,
        };
        ws.editions.push(e);
        addedRows.push(r);
      } else {
        if (e.status === 'Missing') {
          ws.changes.push({
            runDate: date,
            change: 'Returned',
            name: r.name,
            platform: r.platform,
            region,
            account,
            access: e.accessTile,
            titleId: r.titleId,
          });
        }
        if (!e.type) {
          const auto = classifyLibrary(r.name);
          e.type = auto;
          e.autoType = auto;
        }
        e.region = region;
        e.account = account || e.account;
        e.platform = r.platform || e.platform;
        e.name = r.name;
        e.titleId = r.titleId || e.titleId;
        e.productId = r.productId || e.productId;
        e.conceptId = r.conceptId || e.conceptId;
        e.accessTile = r.subscription || e.accessTile;
        e.storeLink = r.storeUrl || e.storeLink;
        e.imageUrl = r.image || e.imageUrl;
        e.lastSeen = date;
        e.status = 'Present';
      }
      seen.add(e);
    }

    if (hadAny || addedRows.length < 25) {
      for (const r of addedRows) {
        ws.changes.push({
          runDate: date,
          change: 'Added',
          name: r.name,
          platform: r.platform,
          region,
          account,
          access: '',
          titleId: r.titleId,
        });
      }
    } else if (addedRows.length > 0) {
      ws.changes.push({
        runDate: date,
        change: 'Initial import',
        name: `${addedRows.length} titles`,
        platform: '',
        region,
        account,
        access: '',
        titleId: '',
      });
    }

    let missing = 0;
    if (complete) {
      for (const e of ws.editions) {
        if (
          e.region === region &&
          (e.account === account || (allowBlankMatch && e.account === '')) &&
          !seen.has(e) &&
          e.status !== 'Missing'
        ) {
          e.status = 'Missing';
          missing++;
          ws.changes.push({
            runDate: date,
            change: 'Missing',
            name: e.name,
            platform: e.platform,
            region,
            account,
            access: e.accessTile,
            titleId: e.titleId,
          });
        }
      }
    }

    totalAdded += addedRows.length;
    totalMissing += missing;
  }

  ws.updatedAt = new Date().toISOString();
  return { added: totalAdded, missing: totalMissing, accounts };
}

export function txDedupeKey(
  t: Pick<TransactionRecord, 'date' | 'region' | 'account' | 'name' | 'amount' | 'orderId'>,
): string {
  return [
    t.date,
    normalizeRegion(t.region),
    t.account,
    norm(t.name),
    Math.abs(t.amount ?? 0).toFixed(2),
    t.orderId,
  ].join('|');
}

export function mergeTransactions(
  ws: PersistedWorkspace,
  rows: TransactionScanRow[],
): { total: number; added: number } {
  const book = new Map<string, TransactionRecord>();
  const unpricedByOrder = new Map<string, string>();
  for (const t of ws.transactions) {
    const k = txDedupeKey(t);
    book.set(k, t);
    if (t.orderId && t.amount === null) {
      unpricedByOrder.set(`${normalizeRegion(t.region)}|${t.orderId}`, k);
    }
  }

  // Group by region+account+locale before inferring DD/MM vs MM/DD so UK and US batches never corrupt each other
  const byLocaleGroup = new Map<string, TransactionScanRow[]>();
  for (const r of rows) {
    const reg = normalizeRegion(r.region) || regionFromLocale(r.locale);
    const gk = `${reg}|${str(r.account)}|${str(r.locale).toLowerCase()}`;
    const list = byLocaleGroup.get(gk) ?? [];
    list.push(r);
    byLocaleGroup.set(gk, list);
  }

  let added = 0;
  for (const groupRows of byLocaleGroup.values()) {
    const groupLocale = groupRows.find((r) => r.locale)?.locale ?? '';
    const dayFirst = inferDayFirst(
      groupRows.map((r) => r.dateRaw),
      groupLocale,
    );

    for (const r of groupRows) {
      const [rawCur, amt] = parseAmount(r.amountRaw);
      const reg = normalizeRegion(r.region) || regionFromLocale(r.locale);
      const cur = rawCur || (amt !== null ? REGION_CURRENCY[reg] ?? '' : '');
      const rec: TransactionRecord = {
        date: parseDate(r.dateRaw, dayFirst),
        name: str(r.name),
        amount: amt,
        currency: cur,
        orderId: parseOrderId(r.orderId),
        region: txRegion(cur, reg),
        account: str(r.account),
        details: redactPii(r.details),
      };

      // If an unpriced Order History placeholder exists for this Order ID, upgrade it instead of duplicating
      const orderTag = rec.orderId ? `${normalizeRegion(rec.region)}|${rec.orderId}` : '';
      if (orderTag && rec.amount !== null && unpricedByOrder.has(orderTag)) {
        const oldKey = unpricedByOrder.get(orderTag)!;
        const oldRec = book.get(oldKey);
        if (oldRec && !rec.details && oldRec.details) rec.details = oldRec.details;
        book.delete(oldKey);
        unpricedByOrder.delete(orderTag);
      }

      // Conversely, never let an unpriced Order History row duplicate an already-priced Transaction History row
      if (rec.orderId && rec.amount === null) {
        const alreadyPriced = [...book.values()].some(
          (t) =>
            t.orderId === rec.orderId &&
            (!rec.region || normalizeRegion(t.region) === normalizeRegion(rec.region)) &&
            t.amount !== null,
        );
        if (alreadyPriced) continue;
      }

      const key = txDedupeKey(rec);
      const existing = book.get(key);
      if (!existing) {
        added++;
        book.set(key, rec);
        if (orderTag && rec.amount === null) unpricedByOrder.set(orderTag, key);
      } else {
        if (!rec.details && existing.details) rec.details = existing.details;
        book.set(key, rec);
      }
    }
  }

  ws.transactions = [...book.values()];
  ws.updatedAt = new Date().toISOString();
  return { total: rows.length, added };
}

function deduplicateWorkspaceRecords(ws: PersistedWorkspace): void {
  // Deduplicate editions by (region, account, titleId/productId or normalized name+platform)
  const edMap = new Map<string, EditionRecord>();
  for (const e of ws.editions) {
    const idPart = e.titleId || e.productId ? `${e.titleId}|${e.productId}` : `${norm(e.name)}|${e.platform}`;
    const k = `${normalizeRegion(e.region)}|${str(e.account)}|${idPart}`;
    const prev = edMap.get(k);
    if (!prev) {
      edMap.set(k, e);
    } else {
      edMap.set(k, {
        ...prev,
        ...e,
        status: prev.status === 'Present' || e.status === 'Present' ? 'Present' : 'Missing',
        firstSeen:
          prev.firstSeen && e.firstSeen
            ? prev.firstSeen < e.firstSeen
              ? prev.firstSeen
              : e.firstSeen
            : prev.firstSeen || e.firstSeen,
        lastSeen:
          prev.lastSeen && e.lastSeen
            ? prev.lastSeen > e.lastSeen
              ? prev.lastSeen
              : e.lastSeen
            : prev.lastSeen || e.lastSeen,
        imageUrl: e.imageUrl || prev.imageUrl,
        storeLink: e.storeLink || prev.storeLink,
        conceptId: e.conceptId || prev.conceptId,
      });
    }
  }
  ws.editions = [...edMap.values()];

  // Deduplicate transactions by txDedupeKey (keeping richer details)
  const txMap = new Map<string, TransactionRecord>();
  for (const t of ws.transactions) {
    const k = txDedupeKey(t);
    const prev = txMap.get(k);
    if (!prev) {
      txMap.set(k, t);
    } else {
      txMap.set(k, {
        ...prev,
        ...t,
        details: t.details || prev.details,
      });
    }
  }
  ws.transactions = [...txMap.values()];

  // Deduplicate scans on exact (scanDate, region, account, tab, sourceFile)
  const scanMap = new Map<string, (typeof ws.scans)[number]>();
  for (const s of ws.scans) {
    const k = `${s.scanDate}|${normalizeRegion(s.region)}|${str(s.account)}|${s.tab}|${s.sourceFile}`;
    const prev = scanMap.get(k);
    if (!prev) {
      scanMap.set(k, s);
    } else {
      scanMap.set(k, {
        ...prev,
        ...s,
        rowsCaptured: Math.max(prev.rowsCaptured, s.rowsCaptured),
        complete: prev.complete === 'Yes' || s.complete === 'Yes' ? 'Yes' : 'No',
      });
    }
  }
  ws.scans = [...scanMap.values()];
}

/**
 * Unifies blank / legacy free-text account labels with PSN online IDs per region.
 */
export function unifyAccountLabels(ws: PersistedWorkspace): void {
  const seen = new Map<string, { online: Set<string>; legacy: Set<string> }>();
  const note = (region: string, acc: string) => {
    const r = normalizeRegion(region);
    if (!r || r === 'UNKNOWN') return;
    let bucket = seen.get(r);
    if (!bucket) {
      bucket = { online: new Set(), legacy: new Set() };
      seen.set(r, bucket);
    }
    const a = str(acc);
    if (isOnlineId(a)) bucket.online.add(a);
    else bucket.legacy.add(a);
  };

  for (const e of ws.editions) note(e.region, e.account);
  for (const t of ws.transactions) note(t.region, t.account);
  for (const s of ws.scans) note(s.region, s.account);

  const mapping = new Map<string, string>();
  for (const [region, { online, legacy }] of seen) {
    if (online.size === 1 && legacy.size > 0) {
      const target = [...online][0]!;
      for (const old of legacy) mapping.set(`${region}|${old}`, target);
    } else if (online.size === 0) {
      const named = [...legacy].filter(Boolean);
      const main = named.filter((a) => !a.toLowerCase().endsWith('transactions'));
      if (main.length === 1) {
        for (const old of legacy) {
          if (old !== main[0]) mapping.set(`${region}|${old}`, main[0]!);
        }
      }
    }
  }

  if (mapping.size === 0) return;
  const remap = (region: string, account: string) =>
    mapping.get(`${normalizeRegion(region)}|${str(account)}`) ?? account;

  for (const e of ws.editions) e.account = remap(e.region, e.account);
  for (const t of ws.transactions) t.account = remap(t.region, t.account);
  for (const s of ws.scans) s.account = remap(s.region, s.account);
  for (const c of ws.changes) c.account = remap(c.region, c.account);
  deduplicateWorkspaceRecords(ws);
}

/**
 * Reassigns all workspace records (editions, transactions, scans, changes) for a specific
 * (fromRegion, account) pair to a corrected region and deduplicates cleanly.
 */
export function reassignAccountRegion(
  ws: PersistedWorkspace,
  fromRegion: string,
  account: string,
  toRegion: string,
): { editionsMoved: number; transactionsMoved: number; scansMoved: number } {
  const srcReg = normalizeRegion(fromRegion);
  const dstReg = normalizeRegion(toRegion);
  const acct = str(account);
  if (!dstReg || srcReg === dstReg) {
    return { editionsMoved: 0, transactionsMoved: 0, scansMoved: 0 };
  }

  let editionsMoved = 0;
  let transactionsMoved = 0;
  let scansMoved = 0;

  for (const e of ws.editions) {
    if (normalizeRegion(e.region) === srcReg && str(e.account) === acct) {
      e.region = dstReg;
      if (e.storeLink) e.storeLink = linkForRegion(e.storeLink, dstReg);
      editionsMoved++;
    }
  }
  for (const t of ws.transactions) {
    if (normalizeRegion(t.region) === srcReg && str(t.account) === acct) {
      t.region = dstReg;
      transactionsMoved++;
    }
  }
  for (const s of ws.scans) {
    if (normalizeRegion(s.region) === srcReg && str(s.account) === acct) {
      s.region = dstReg;
      scansMoved++;
    }
  }
  for (const c of ws.changes) {
    if (normalizeRegion(c.region) === srcReg && str(c.account) === acct) {
      c.region = dstReg;
    }
  }

  deduplicateWorkspaceRecords(ws);
  ws.updatedAt = new Date().toISOString();
  return { editionsMoved, transactionsMoved, scansMoved };
}

// ---- Matching Engine with Ambiguity Guard -----------------------------------------------

function splitItem(text: string): string[] {
  const t = str(text).replace(/^\s*bundle\s*:\s*/i, '');
  let parts = t
    .split(/\s\+\s/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length > 1 && parts[0]!.includes(':')) {
    const prefix = parts[0]!.split(':')[0]!.trim();
    parts = [parts[0]!, ...parts.slice(1).map((p) => (p.includes(':') ? p : `${prefix}: ${p}`))];
  }
  return parts.length > 0 ? parts : [t];
}

function splitBasket(name: string, known: Set<string>): string[] {
  const parts = str(name)
    .split(', ')
    .map((p) => p.trim());
  const items: string[] = [];
  let i = 0;
  while (i < parts.length) {
    for (let j = parts.length; j > i; j--) {
      const cand = parts.slice(i, j).join(', ');
      const candKeys = keysOf(cand);
      let hit = false;
      for (const k of candKeys) {
        if (known.has(k)) {
          hit = true;
          break;
        }
      }
      if (j - i === 1 || hit) {
        items.push(...splitItem(cand));
        i = j;
        break;
      }
    }
  }
  return items;
}

export class EntityIndex {
  readonly owner = new Map<string, Set<string>>();
  readonly regions = new Map<string, Set<string>>();
  readonly names = new Map<string, string>();
  readonly known: Set<string>;

  constructor(groups: Map<string, EditionRecord[]>, disp: (e: EditionRecord) => string) {
    for (const [gid, eds] of groups) {
      const presentRegs = new Set(eds.filter((e) => e.status !== 'Missing').map((e) => e.region));
      this.regions.set(gid, presentRegs.size > 0 ? presentRegs : new Set(eds.map((e) => e.region)));
      for (const e of eds) {
        for (const n of [e.name, disp(e)]) {
          for (const k of keysOf(n)) {
            let set = this.owner.get(k);
            if (!set) {
              set = new Set();
              this.owner.set(k, set);
            }
            set.add(gid);
          }
        }
      }
      this.names.set(gid, disp(eds[0]!));
    }
    this.known = new Set(this.owner.keys());
  }

  resolve(
    name: string,
    region?: string,
  ): { gid: string | null; how: 'exact' | 'loose' | 'weak' | 'ambiguous' | 'none' } {
    const tiers: Array<['exact' | 'loose' | 'weak', Set<string>]> = [
      ['exact', new Set([baseKey(name)])],
      ['loose', new Set([looseKey(name)])],
      ['weak', weakKeys(name)],
    ];

    for (const [kind, keys] of tiers) {
      const gids = new Set<string>();
      for (const k of keys) {
        if (!k) continue;
        const set = this.owner.get(k);
        if (set) {
          for (const g of set) gids.add(g);
        }
      }
      if (gids.size === 0) continue;
      const filtered = region
        ? [...gids].filter((g) => this.regions.get(g)?.has(region))
        : [...gids];
      const use = filtered.length > 0 ? filtered : [...gids];
      return use.length === 1 ? { gid: use[0]!, how: kind } : { gid: null, how: 'ambiguous' };
    }
    return { gid: null, how: 'none' };
  }
}

interface EvidenceEntry {
  tx: TransactionRecord;
  frac: number;
  basis: string;
}

function resolveDisplayName(e: EditionRecord, aliases: Record<string, string>): string {
  const n = norm(e.name);
  return aliases[`${e.region.toUpperCase()}|${n}`] ?? aliases[`*|${n}`] ?? e.name;
}

function chooseBaseCurrency(ws: PersistedWorkspace): string {
  if (ws.baseCurrency) return ws.baseCurrency.toUpperCase();
  const counts = new Map<string, number>();
  for (const t of ws.transactions) {
    if (t.currency) counts.set(t.currency, (counts.get(t.currency) ?? 0) + 1);
  }
  let best = 'USD';
  let bestCount = -1;
  for (const [c, n] of counts) {
    if (n > bestCount) {
      best = c;
      bestCount = n;
    }
  }
  if (bestCount <= 0) {
    // Fall back to most common edition region
    const regCounts = new Map<string, number>();
    for (const e of ws.editions) {
      const cur = REGION_CURRENCY[e.region];
      if (cur) regCounts.set(cur, (regCounts.get(cur) ?? 0) + 1);
    }
    for (const [c, n] of regCounts) {
      if (n > bestCount) {
        best = c;
        bestCount = n;
      }
    }
  }
  return best;
}

function preferredRegionForBase(baseCurrency: string, presentRegions: string[]): string {
  const mapped = CURRENCY_REGION[baseCurrency];
  if (mapped && presentRegions.includes(mapped)) return mapped;
  return presentRegions[0] ?? '';
}

function findCollisions(
  editions: EditionRecord[],
  aliases: Record<string, string>,
): Array<{
  name: string;
  platform: string;
  idsLabel: string;
  entries: Array<{ region: string; titleId: string; name: string }>;
}> {
  const by = new Map<
    string,
    Array<{ num: number; titleId: string; region: string; name: string; platform: string }>
  >();

  for (const e of editions) {
    const num = titleNumber(e.titleId);
    if (num === null || !e.platform) continue;
    const plats = splitPlatforms(e.platform);
    const primaryPlat = plats[0] ?? e.platform;
    const k = `${norm(e.name)}|${primaryPlat}`;
    const list = by.get(k) ?? [];
    if (!list.some((x) => x.titleId === e.titleId && x.region === e.region)) {
      list.push({ num, titleId: e.titleId, region: e.region, name: e.name, platform: primaryPlat });
    }
    by.set(k, list);
  }

  const out: Array<{
    name: string;
    platform: string;
    idsLabel: string;
    entries: Array<{ region: string; titleId: string; name: string }>;
  }> = [];

  for (const [key, list] of by) {
    const normName = key.split('|')[0]!;
    const nums = [...new Set(list.map((x) => x.num))].sort((a, b) => a - b);
    if (nums.length < 2) continue;
    if (nums[nums.length - 1]! - nums[0]! <= 15000) continue;
    const alreadyAliased = list.some(
      (x) => `${x.region.toUpperCase()}|${normName}` in aliases || `*|${normName}` in aliases,
    );
    if (alreadyAliased) continue;
    const sorted = [...list].sort((a, b) => a.num - b.num);
    out.push({
      name: sorted[0]!.name,
      platform: sorted[0]!.platform,
      idsLabel: sorted.map((x) => `${x.region}:${x.titleId}`).join(', '),
      entries: sorted.map((x) => ({ region: x.region, titleId: x.titleId, name: x.name })),
    });
  }
  return out;
}

export function buildMergedEditions(
  editions: EditionRecord[],
  baseCurrency: string,
): MergedEdition[] {
  const groups = new Map<string, EditionRecord[]>();
  for (const e of editions) {
    const k =
      e.titleId && e.productId
        ? `${e.titleId}|${e.productId}`
        : `${e.region}|${e.account}|${norm(e.name)}|${e.platform}`;
    const list = groups.get(k) ?? [];
    list.push(e);
    groups.set(k, list);
  }

  const prefReg = CURRENCY_REGION[baseCurrency] ?? '';
  const rows: MergedEdition[] = [];

  for (const eds of groups.values()) {
    const present = [...new Set(eds.filter((e) => e.status !== 'Missing').map((e) => e.region))].sort();
    const presentSet = new Set(present);
    const missing = [
      ...new Set(eds.filter((e) => e.status === 'Missing').map((e) => e.region)),
    ]
      .filter((r) => !presentSet.has(r))
      .sort();

    const sorted = [...eds].sort((a, b) => {
      const aPref = a.region === prefReg ? 0 : 1;
      const bPref = b.region === prefReg ? 0 : 1;
      if (aPref !== bPref) return aPref - bPref;
      const aMiss = a.status === 'Missing' ? 1 : 0;
      const bMiss = b.status === 'Missing' ? 1 : 0;
      return aMiss - bMiss;
    });
    const f = sorted[0]!;
    const allRegs = [...present, ...missing];
    const targetReg = preferredRegionForBase(baseCurrency, allRegs);
    const link = f.storeLink && targetReg ? linkForRegion(f.storeLink, targetReg) : f.storeLink;
    const accts = [...new Set(eds.filter((e) => e.account).map((e) => `${e.region}:${e.account}`))].sort();
    const firstDates = eds.map((e) => e.firstSeen).filter(Boolean).sort();
    const lastDates = eds.map((e) => e.lastSeen).filter(Boolean).sort();

    rows.push({
      platform: [...new Set(eds.flatMap((e) => splitPlatforms(e.platform)))].sort().join(' + ') || f.platform,
      name: f.name,
      type: f.type,
      titleId: f.titleId,
      productId: f.productId,
      conceptId: eds.find((e) => e.conceptId)?.conceptId ?? '',
      regions: present.join(', '),
      missingFrom: missing.join(', '),
      accounts: accts.join('; '),
      accessTile: eds.some((e) => e.accessTile === 'PS_PLUS') ? 'PS_PLUS' : 'NONE',
      storeLink: link,
      imageUrl: eds.find((e) => e.imageUrl)?.imageUrl ?? '',
      firstSeen: firstDates[0] ?? '',
      lastSeen: lastDates[lastDates.length - 1] ?? '',
      autoType: f.autoType,
    });
  }

  return rows.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.platform.localeCompare(b.platform));
}

export function buildWalletLedger(
  transactions: TransactionRecord[],
): { ledger: WalletLedgerRow[]; summaries: WalletSummary[] } {
  const rawRows: Array<Omit<WalletLedgerRow, 'runningBalance'>> = [];

  for (const t of transactions) {
    if (!t.date) continue;
    const name = str(t.name);
    const det = str(t.details);
    const cur = t.currency || REGION_CURRENCY[t.region] || '';

    if (/^wallet funding/i.test(name) && (t.amount ?? 0) > 0) {
      rawRows.push({
        wallet: acctLabel(t.region, t.account),
        date: t.date,
        order: 0,
        type: 'Top-up',
        description: name,
        amount: Math.abs(t.amount!),
        currency: cur,
        orderId: t.orderId,
      });
    }

    const m = /Charge wallet\s*\|\s*([^|]+)/i.exec(det);
    if (m) {
      const [c2, v] = parseAmount(m[1]!);
      if (v) {
        rawRows.push({
          wallet: acctLabel(t.region, t.account),
          date: t.date,
          order: 1,
          type: 'Spend',
          description: name.slice(0, 80),
          amount: -Math.abs(v),
          currency: c2 || cur,
          orderId: t.orderId,
        });
      }
    }
  }

  rawRows.sort(
    (a, b) =>
      a.wallet.localeCompare(b.wallet) ||
      a.date.localeCompare(b.date) ||
      a.order - b.order ||
      a.description.localeCompare(b.description),
  );

  const ledger: WalletLedgerRow[] = [];
  const summaryMap = new Map<string, WalletSummary>();
  let prevWallet = '';
  let running = 0;

  for (const r of rawRows) {
    if (r.wallet !== prevWallet) {
      prevWallet = r.wallet;
      running = 0;
    }
    running = Math.round((running + r.amount) * 100) / 100;
    ledger.push({ ...r, runningBalance: running });

    let sum = summaryMap.get(r.wallet);
    if (!sum) {
      sum = {
        wallet: r.wallet,
        currency: r.currency,
        topUps: 0,
        spent: 0,
        calculatedBalance: 0,
        lowestRunningBalance: running,
      };
      summaryMap.set(r.wallet, sum);
    }
    if (r.type === 'Top-up') sum.topUps = Math.round((sum.topUps + r.amount) * 100) / 100;
    else sum.spent = Math.round((sum.spent + Math.abs(r.amount)) * 100) / 100;
    sum.calculatedBalance = Math.round((sum.topUps - sum.spent) * 100) / 100;
    if (running < sum.lowestRunningBalance) sum.lowestRunningBalance = running;
  }

  return {
    ledger,
    summaries: [...summaryMap.values()].sort((a, b) => a.wallet.localeCompare(b.wallet)),
  };
}

/**
 * Full deterministic reconciliation pipeline (replaces build_spreadsheet.py).
 */
export function reconcileWorkspace(ws: PersistedWorkspace): ReconcileResult {
  unifyAccountLabels(ws);
  const baseCurrency = chooseBaseCurrency(ws);
  const prefReg = CURRENCY_REGION[baseCurrency] ?? '';
  const warnings: string[] = [];

  // Refresh types respecting user overrides
  for (const e of ws.editions) {
    const auto = classifyLibrary(e.name);
    const ov = ws.overrides.typeOverrides[norm(e.name)];
    if (ov) e.type = ov;
    else if (!e.type || e.type === e.autoType) e.type = auto;
    e.autoType = auto;
  }

  const disp = (e: EditionRecord) => resolveDisplayName(e, ws.overrides.aliases);

  // Merge legacy transactions not already present
  const allTx: TransactionRecord[] = ws.transactions.map((t) => ({ ...t }));
  const haveTx = new Set(allTx.map((t) => `${norm(t.name)}|${Math.abs(t.amount ?? 0).toFixed(2)}`));
  for (const lt of ws.legacyTransactions) {
    const k = `${norm(lt.name)}|${Math.abs(lt.amount ?? 0).toFixed(2)}`;
    if (!haveTx.has(k)) allTx.push({ ...lt });
  }

  // Group editions into canonical games
  const groups = new Map<string, EditionRecord[]>();
  for (const e of ws.editions) {
    if (!e.name) continue;
    const dName = disp(e);
    const gid = baseKey(dName) || norm(dName);
    const list = groups.get(gid) ?? [];
    list.push(e);
    groups.set(gid, list);
  }

  const userOf = (eds: EditionRecord[]): UserGameMeta | undefined => {
    for (const e of eds) {
      const k1 = norm(e.name);
      const k2 = norm(disp(e));
      if (ws.userMeta[k1]) return ws.userMeta[k1];
      if (ws.userMeta[k2]) return ws.userMeta[k2];
    }
    return undefined;
  };

  const libGids = [...groups.entries()]
    .filter(([, eds]) => eds.some((e) => GAME_TYPES.has(e.type)) || Boolean(userOf(eds)))
    .map(([gid]) => gid);

  const idx = new EntityIndex(groups, disp);
  const typeByGid = new Map<string, string>();
  for (const [gid, eds] of groups) {
    typeByGid.set(gid, eds[0]!.type);
  }

  const collections: Record<string, string[]> = {
    ...getBuiltinCollections(),
    ...ws.overrides.collections,
  };

  const evidence = new Map<string, EvidenceEntry[]>();
  const ambiguous: Array<{ itemName: string; tx: TransactionRecord; why: string }> = [];

  const nonGameTxCats = new Set([
    'Subscription',
    'Wallet top-up',
    'Add-on',
    'In-game item / pack',
    'Theme',
    'Avatar',
    'Soundtrack',
    'Demo',
    'Extra',
  ]);

  for (const t of allTx) {
    t.refund = /^refund for\s/i.test(str(t.name));
    const eff = str(t.name).replace(/^refund for\s+/i, '');
    t.breakdown = t.details ? parseOrderDetails(t.details, t.amount) : [];
    let rawItems: Array<[string, number | null]>;
    if (t.breakdown.length > 0) {
      rawItems = [];
      for (const [n, v] of t.breakdown) {
        const ck0 = collKey(n);
        if (!(ck0 in collections) && idx.resolve(n, t.region).gid === null) {
          const split = splitItem(n);
          if (split.length > 1) {
            const share = v / split.length;
            for (const p of split) rawItems.push([p, share]);
            continue;
          }
        }
        rawItems.push([n, v]);
      }
    } else {
      rawItems = (eff ? splitBasket(eff, idx.known) : []).map((n) => [n, null]);
    }
    t.items = rawItems.map(([n]) => n);
    t.basket = rawItems.length > 1;

    let cat = rawItems.length <= 1 ? classifyTxName(eff) : '';
    if (t.refund) cat = 'Refund';
    else if (rawItems.length > 1) cat = 'Bundle / basket';
    t.category = cat;
    t.matched = [];

    const nItems = Math.max(1, rawItems.length);
    const total = t.amount;
    let firstGid: string | null = null;

    for (const [itemName, price] of rawItems) {
      const frac = price !== null && total ? price / total : 1 / nItems;
      const basis =
        price !== null && total
          ? 'Order breakdown'
          : nItems === 1
            ? 'Paid'
            : 'Bundle / basket split (est.)';

      const itemCat = classifyTxName(itemName);
      const ck = collKey(itemName);
      if (itemCat === 'Subscription' || itemCat === 'Wallet top-up') {
        continue;
      }

      const isKnownCollection = ck in collections;
      const resolved = idx.resolve(itemName, t.region);
      let { gid, how } = resolved;

      // Never let an Add-on / DLC / In-game Pack / Theme / Soundtrack weak-match a base Game
      // (while preserving exact matches like "Gems of War" and loose episodic matches like "- Episode 1")
      if (gid && nonGameTxCats.has(itemCat) && !isKnownCollection) {
        const gType = typeByGid.get(gid);
        if (how === 'weak' && gType === 'Game') {
          gid = null;
          how = 'none';
        }
      }

      if (!gid && how === 'none' && isKnownCollection) {
        const comps = collections[ck]!;
        let hit = 0;
        for (const c of comps) {
          const allOwners = idx.owner.get(c);
          if (!allOwners || allOwners.size === 0) continue;
          const regFiltered = t.region
            ? [...allOwners].filter((g) => idx.regions.get(g)?.has(t.region))
            : [...allOwners];
          const use = regFiltered.length > 0 ? regFiltered : [...allOwners];
          if (use.length === 1) {
            const list = evidence.get(use[0]!) ?? [];
            list.push({ tx: t, frac: frac / comps.length, basis: 'Collection split' });
            evidence.set(use[0]!, list);
            hit++;
          } else if (use.length > 1) {
            ambiguous.push({
              itemName,
              tx: t,
              why: `collection component '${c}' fits several games`,
            });
          }
        }
        t.matched.push(`${itemName} -> ${hit} of ${comps.length} games in library`);
        continue;
      }

      if (!gid) {
        if (how === 'ambiguous') {
          ambiguous.push({ itemName, tx: t, why: 'name fits more than one game' });
        }
        continue;
      }

      t.matched.push(how === 'exact' ? itemName : `${itemName} (${how} match)`);
      firstGid ??= gid;
      const list = evidence.get(gid) ?? [];
      list.push({ tx: t, frac, basis });
      evidence.set(gid, list);
    }

    if (!cat) {
      cat = 'DLC / other (not a library game)';
      if (firstGid !== null) {
        const gType = typeByGid.get(firstGid);
        cat = gType === 'Game' ? 'Game (in library)' : (gType ?? cat);
      }
      t.category = cat;
    }
  }

  // Trophies matching
  const plainTrophies = new Map<string, TrophyEntry[]>();
  const rollTrophies = new Map<string, TrophyEntry[]>();
  const unmatchedTrophies: Array<{ label: string; reason: string }> = [];
  const dispIndex = new Map<string, string>();
  for (const [gid, eds] of groups) {
    for (const e of eds) dispIndex.set(norm(disp(e)), gid);
  }

  for (const r of ws.trophies) {
    const tgt = ws.overrides.trophyAliases[norm(r.label)];
    if (tgt) {
      const exactGid = dispIndex.get(norm(tgt)) ?? idx.resolve(tgt).gid;
      if (exactGid) {
        const list = rollTrophies.get(exactGid) ?? [];
        list.push(r);
        rollTrophies.set(exactGid, list);
      } else {
        unmatchedTrophies.push({ label: r.label, reason: `alias target '${tgt}' not found` });
      }
      continue;
    }
    const { gid, how } = idx.resolve(r.label);
    if (gid) {
      const list = plainTrophies.get(gid) ?? [];
      list.push(r);
      plainTrophies.set(gid, list);
    } else {
      unmatchedTrophies.push({
        label: r.label,
        reason:
          how === 'ambiguous'
            ? 'fits more than one game — resolve in Review & Fix'
            : 'no matching game in the library',
      });
    }
  }

  const accessFor = (tilePlus: boolean, evid: EvidenceEntry[]): AccessKind => {
    const net = evid
      .filter((e) => e.tx.category !== 'Subscription')
      .reduce((acc, e) => acc + (e.tx.amount ?? 0) * e.frac, 0);
    if (net > 0.005) return 'Purchased';
    if (tilePlus) return 'PS Plus';
    if (evid.length > 0) return 'Free / claimed';
    return 'Free (assumed)';
  };

  // Build library rows
  const library: LibraryGame[] = [];
  for (const gid of libGids) {
    const eds = [...groups.get(gid)!].sort((a, b) => {
      const aPs5 = splitPlatforms(a.platform).includes('PS5') ? 0 : 1;
      const bPs5 = splitPlatforms(b.platform).includes('PS5') ? 0 : 1;
      if (aPs5 !== bPs5) return aPs5 - bPs5;
      const aReg = a.region === prefReg ? 0 : 1;
      const bReg = b.region === prefReg ? 0 : 1;
      return aReg - bReg;
    });

    const displayNames = eds.map((e) => disp(e)).sort((a, b) => a.length - b.length || a.localeCompare(b));
    const name = displayNames[0]!;
    const plats = [...new Set(eds.flatMap((e) => splitPlatforms(e.platform)))].sort();
    const evid = evidence.get(gid) ?? [];
    const access = accessFor(
      eds.some((e) => e.accessTile === 'PS_PLUS'),
      evid,
    );

    const dated = evid
      .filter((e) => e.tx.date && e.tx.category !== 'Subscription' && e.tx.category !== 'Refund')
      .sort((a, b) => a.tx.date.localeCompare(b.tx.date));
    const paid = dated.filter((e) => (e.tx.amount ?? 0) * e.frac > 0.005);
    const u = userOf(eds) ?? {};

    const pList = plainTrophies.get(gid) ?? [];
    const rList = rollTrophies.get(gid) ?? [];
    const progs: number[] = pList.map((x) => x.progress).filter((x): x is number => x !== null);
    const rp = rList.map((x) => x.progress).filter((x): x is number => x !== null);
    if (rp.length > 0) progs.push(rp.reduce((a, b) => a + b, 0) / rp.length);
    if (u.trophy !== null && u.trophy !== undefined) progs.push(u.trophy);

    const trophyPct = progs.length > 0 ? Math.round(Math.max(...progs) * 10) / 10 : null;
    const platinum = Boolean(u.platinum) || [...pList, ...rList].some((x) => x.platinum);
    const presentRegs = [
      ...new Set(eds.filter((e) => e.region && e.status !== 'Missing').map((e) => e.region)),
    ].sort();
    const regs =
      presentRegs.length > 0
        ? presentRegs
        : [...new Set(eds.map((e) => e.region).filter(Boolean))].sort();

    let pricePaidOriginal: number | null = null;
    let pricePaidBase: number | null = null;
    let priceCurrency = '';
    let priceBasis = '';
    let priceTxKey: string | undefined;
    let priceFraction: number | undefined;

    if (paid.length > 0 && access === 'Purchased') {
      const firstPaid = paid[0]!;
      pricePaidOriginal = Math.round((firstPaid.tx.amount ?? 0) * firstPaid.frac * 100) / 100;
      priceCurrency = firstPaid.tx.currency || REGION_CURRENCY[firstPaid.tx.region] || baseCurrency;
      priceBasis = firstPaid.basis;
      priceTxKey = txDedupeKey(firstPaid.tx);
      priceFraction = firstPaid.frac;
      if (priceCurrency === baseCurrency) {
        pricePaidBase = pricePaidOriginal;
      } else {
        const rate = lookupFxRate(ws.fxCache, priceCurrency, baseCurrency, firstPaid.tx.date);
        if (rate !== null) {
          pricePaidBase = Math.round(pricePaidOriginal * rate * 100) / 100;
        }
      }
    }

    const status = u.status ?? '';
    const played =
      (trophyPct !== null && trophyPct > 0) ||
      status === 'Playing' ||
      status === 'Finished' ||
      status === 'Dropped';
    const completed = status === 'Finished' || (trophyPct !== null && trophyPct >= 100);

    const linkReg = preferredRegionForBase(baseCurrency, regs);
    const rawLink = eds.find((e) => e.storeLink)?.storeLink ?? '';
    const storeLink = rawLink && linkReg ? linkForRegion(rawLink, linkReg) : rawLink;

    library.push({
      key: gid,
      name,
      platforms: plats.join(' + '),
      access,
      status,
      priority: u.priority ?? '',
      played,
      completed,
      trophyPct,
      platinum,
      rating: u.rating ?? null,
      acquired: dated[0]?.tx.date ?? '',
      pricePaidBase,
      pricePaidOriginal,
      priceCurrency,
      priceBasis,
      priceTxKey,
      priceFraction,
      notes: u.notes ?? '',
      regions: regs.join(', '),
      storeLink,
      imageUrl: eds.find((e) => e.imageUrl)?.imageUrl ?? '',
    });
  }

  library.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));

  // Build match review queue (ambiguous + collisions + free-assumed suggestions)
  const matchReview: MatchReviewItem[] = [];
  for (const a of ambiguous) {
    matchReview.push({
      kind: 'ambiguous',
      libraryGame: '(ambiguous)',
      accessNow: '',
      transactionItem: a.itemName,
      date: a.tx.date,
      amount: a.tx.amount,
      currency: a.tx.currency,
      accountOrIds: acctLabel(a.tx.region, a.tx.account),
      similarity: null,
      why: a.why,
    });
  }

  for (const col of findCollisions(ws.editions, ws.overrides.aliases)) {
    matchReview.push({
      kind: 'collision',
      libraryGame: col.name,
      accessNow: '',
      transactionItem: 'Same name, very different Title IDs',
      date: '',
      amount: null,
      currency: '',
      accountOrIds: col.idsLabel,
      similarity: null,
      why: 'Possibly TWO separate games (e.g. original vs remake). Click Rename below to give each version a distinct name.',
      meta: { platform: col.platform, editions: col.entries },
    });
  }

  const skipCats = new Set([
    'In-game item / pack',
    'Add-on',
    'Theme',
    'Avatar',
    'Demo',
    'Extra',
    'Soundtrack',
    'Subscription',
    'Refund',
    'Wallet top-up',
  ]);

  const unmatchedTxItems: Array<{ itemName: string; tx: TransactionRecord }> = [];
  for (const t of allTx) {
    if (t.category && skipCats.has(t.category)) continue;
    const itemList = t.items && t.items.length > 0 ? t.items : t.name ? [t.name] : [];
    for (const itemName of itemList) {
      const alreadyMatched = (t.matched ?? []).some(
        (m) => norm(itemName) === norm(m.split(' (')[0]!),
      );
      if (
        !alreadyMatched &&
        !/\b(pack|episode|dlc|season pass|ticket|currency)\b/i.test(itemName)
      ) {
        unmatchedTxItems.push({ itemName, tx: t });
      }
    }
  }

  for (const g of library) {
    if (g.access !== 'Free (assumed)') continue;
    const lk = looseKey(g.name);
    if (!lk) continue;
    const best: Array<{ ratio: number; itemName: string; tx: TransactionRecord; why: string }> = [];
    for (const { itemName, tx } of unmatchedTxItems) {
      if (tx.category === 'Refund') continue;
      const ik = looseKey(itemName);
      if (!ik) continue;
      const ratio = similarityRatio(lk, ik);
      const contained = (lk.length >= 6 && ik.includes(lk)) || (ik.length >= 6 && lk.includes(ik));
      const isColl =
        /collection|trilogy|anthology|saga|bundle/i.test(itemName) &&
        lk.length >= 5 &&
        ik.includes(lk.replace(/\d+$/, '').slice(0, 6));
      if (ratio >= 0.82 || contained || isColl) {
        best.push({
          ratio,
          itemName,
          tx,
          why: isColl ? 'Collection / bundle?' : 'Similar name',
        });
      }
    }
    best.sort((a, b) => b.ratio - a.ratio);
    for (const cand of best.slice(0, 2)) {
      matchReview.push({
        kind: 'suggestion',
        libraryGame: g.name,
        accessNow: g.access,
        transactionItem: cand.itemName,
        date: cand.tx.date,
        amount: cand.tx.amount,
        currency: cand.tx.currency,
        accountOrIds: acctLabel(cand.tx.region, cand.tx.account),
        similarity: Math.round(cand.ratio * 100) / 100,
        why: cand.why,
        meta: { region: cand.tx.region },
      });
    }
  }

  allTx.sort((a, b) => b.date.localeCompare(a.date));
  const mergedEditions = buildMergedEditions(ws.editions, baseCurrency);
  const { ledger: walletLedger, summaries: walletSummaries } = buildWalletLedger(allTx);

  return {
    library,
    transactions: allTx,
    mergedEditions,
    matchReview,
    igdbReview: [],
    walletLedger,
    walletSummaries,
    unmatchedTrophies,
    baseCurrency,
    warnings,
  };
}
