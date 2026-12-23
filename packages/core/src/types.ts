export const PURCHASED_TAB = 'recently-purchased';

export type ItemType =
  | 'Game'
  | 'Demo'
  | 'App'
  | 'Soundtrack'
  | 'Theme'
  | 'Avatar'
  | 'Add-on'
  | 'Extra';

export const ALL_TYPES: readonly ItemType[] = [
  'Game',
  'Demo',
  'App',
  'Soundtrack',
  'Theme',
  'Avatar',
  'Add-on',
  'Extra',
] as const;

export const GAME_TYPES = new Set<string>(['Game']);

export type PlayStatus = '' | 'Backlog' | 'Playing' | 'Finished' | 'Dropped' | "Won't play";
export const STATUSES: readonly Exclude<PlayStatus, ''>[] = [
  'Backlog',
  'Playing',
  'Finished',
  'Dropped',
  "Won't play",
] as const;

export type Priority = '' | 'High' | 'Medium' | 'Low';
export const PRIORITIES: readonly Exclude<Priority, ''>[] = ['High', 'Medium', 'Low'] as const;

export type AccessKind = 'Purchased' | 'PS Plus' | 'Free / claimed' | 'Free (assumed)';

export interface LibraryScanRow {
  name: string;
  platform: string;
  titleId: string;
  productId: string;
  conceptId: string;
  subscription: 'PS_PLUS' | 'NONE' | string;
  storeUrl: string;
  image: string;
  region: string;
  account: string;
  locale: string;
  tab: string;
  reportedTotal: string;
  page?: number;
  scannedAt: string;
}

export interface TransactionScanRow {
  dateRaw: string;
  name: string;
  amountRaw: string;
  orderId: string;
  locale: string;
  region: string;
  account: string;
  details: string;
  scannedAt?: string;
}

export interface TrophyEntry {
  label: string;
  progress: number | null;
  platinum: boolean;
}

export interface EditionRecord {
  region: string;
  account: string;
  platform: string;
  name: string;
  type: ItemType;
  titleId: string;
  productId: string;
  conceptId: string;
  accessTile: 'PS_PLUS' | 'NONE' | string;
  storeLink: string;
  imageUrl: string;
  firstSeen: string;
  lastSeen: string;
  status: 'Present' | 'Missing';
  autoType: ItemType;
}

export interface MergedEdition {
  platform: string;
  name: string;
  type: ItemType;
  titleId: string;
  productId: string;
  conceptId: string;
  regions: string;
  missingFrom: string;
  accounts: string;
  accessTile: 'PS_PLUS' | 'NONE';
  storeLink: string;
  imageUrl: string;
  firstSeen: string;
  lastSeen: string;
  autoType: ItemType;
}

export interface TransactionRecord {
  date: string;
  name: string;
  amount: number | null;
  currency: string;
  orderId: string;
  region: string;
  account: string;
  details: string;
  // Enriched during reconciliation:
  refund?: boolean;
  breakdown?: Array<[string, number]>;
  items?: string[];
  basket?: boolean;
  category?: string;
  matched?: string[];
  _row?: number;
}

export interface ScanLogEntry {
  scanDate: string;
  region: string;
  account: string;
  tab: string;
  rowsCaptured: number;
  reportedTotal: number | string;
  complete: 'Yes' | 'No';
  sourceFile: string;
}

export interface ChangeLogEntry {
  runDate: string;
  change: 'Added' | 'Missing' | 'Returned' | 'Initial import';
  name: string;
  platform: string;
  region: string;
  account: string;
  access: string;
  titleId: string;
}

export interface UserGameMeta {
  status?: PlayStatus;
  priority?: Priority;
  rating?: number | null;
  notes?: string;
  trophy?: number | null;
  platinum?: boolean;
}

export interface UserOverrides {
  /** Key: "REGION|norm(name)" or "*|norm(name)" -> DisplayName */
  aliases: Record<string, string>;
  /** Key: collKey(collectionName) -> component baseKeys[] */
  collections: Record<string, string[]>;
  /** Key: norm(trophyName) -> libraryGameDisplayName */
  trophyAliases: Record<string, string>;
  /** Key: norm(name) -> ItemType */
  typeOverrides: Record<string, ItemType>;
  /** Key: "REGION|norm(name)" or "*|norm(name)" -> IGDB numeric game ID */
  igdbOverrides: Record<string, number>;
}

export interface IgdbCandidate {
  id: number;
  name: string;
  slug?: string;
  game_type?: number;
  version_parent?: number | null;
  aggregated_rating?: number;
  aggregated_rating_count?: number;
  rating?: number;
  rating_count?: number;
  total_rating?: number;
  total_rating_count?: number;
  first_release_date?: number;
  platforms?: number[];
}

export interface IgdbCacheEntry {
  t: number; // unix timestamp in ms
  r: IgdbCandidate[];
}

export interface IgdbReviewItem {
  libraryGame: string;
  bestGuess: string;
  igdbType: string;
  igdbId: number | '';
  result: string;
  similarity: number;
  why: string;
  otherCandidates: Array<{ id: number; name: string; type: string; year?: number }>;
}

export interface LibraryGame {
  key: string;
  name: string;
  platforms: string;
  access: AccessKind;
  status: PlayStatus;
  priority: Priority;
  played: boolean;
  completed: boolean;
  trophyPct: number | null;
  platinum: boolean;
  rating: number | null;
  acquired: string;
  pricePaidBase: number | null;
  pricePaidOriginal: number | null;
  priceCurrency: string;
  priceBasis: string;
  priceTxKey?: string;
  priceFraction?: number;
  notes: string;
  regions: string;
  storeLink: string;
  imageUrl: string;
  // Optional IGDB enrichment
  criticIgdb?: number | null;
  usersIgdb?: number | null;
  igdbType?: string;
  year?: number | null;
  igdbMatch?: string;
  igdbUrl?: string;
}

export interface MatchReviewItem {
  kind: 'ambiguous' | 'collision' | 'suggestion';
  libraryGame: string;
  accessNow: string;
  transactionItem: string;
  date: string;
  amount: number | null;
  currency: string;
  accountOrIds: string;
  similarity: number | null;
  why: string;
  /** Helpful metadata for 1-click UI actions */
  meta?: {
    platform?: string;
    region?: string;
    editions?: Array<{ region: string; titleId: string; name: string }>;
  };
}

export interface WalletLedgerRow {
  wallet: string;
  date: string;
  order: number;
  type: 'Top-up' | 'Spend';
  description: string;
  amount: number;
  runningBalance: number;
  currency: string;
  orderId: string;
}

export interface WalletSummary {
  wallet: string;
  currency: string;
  topUps: number;
  spent: number;
  calculatedBalance: number;
  lowestRunningBalance: number;
}

export interface FxRateCache {
  /** Key: "FROM|TO|YYYY-MM-DD" -> numeric rate */
  rates: Record<string, number>;
}

export interface PersistedWorkspace {
  version: number;
  updatedAt: string;
  baseCurrency: string;
  igdbProxyUrl: string;
  editions: EditionRecord[];
  transactions: TransactionRecord[];
  legacyTransactions: TransactionRecord[];
  trophies: TrophyEntry[];
  scans: ScanLogEntry[];
  changes: ChangeLogEntry[];
  userMeta: Record<string, UserGameMeta>;
  overrides: UserOverrides;
  walletBalancesReported: Record<string, number>;
  fxCache: FxRateCache;
  igdbCache: Record<string, IgdbCacheEntry>;
}

export interface ReconcileResult {
  library: LibraryGame[];
  transactions: TransactionRecord[];
  mergedEditions: MergedEdition[];
  matchReview: MatchReviewItem[];
  igdbReview: IgdbReviewItem[];
  walletLedger: WalletLedgerRow[];
  walletSummaries: WalletSummary[];
  unmatchedTrophies: Array<{ label: string; reason: string }>;
  baseCurrency: string;
  warnings: string[];
}
