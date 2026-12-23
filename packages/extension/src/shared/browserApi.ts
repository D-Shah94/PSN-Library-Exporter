/**
 * Cross-browser WebExtension API accessor (works seamlessly on Chrome, Edge, Firefox Desktop & Firefox Android).
 */
export const extApi: typeof chrome =
  (globalThis as unknown as { browser?: typeof chrome; chrome?: typeof chrome }).browser ?? chrome;

export const STORAGE_KEYS = {
  lib: 'psnlx_capture_lib_v9',
  tx: 'psnlx_capture_tx_v9',
  trophies: 'psnlx_capture_trophies_v9',
  scans: 'psnlx_capture_scans_v9',
  ident: 'psnlx_capture_ident_v9',
  identByRegion: 'psnlx_capture_ident_by_region_v9',
  regionOverrides: 'psnlx_region_overrides_v9',
  checkpoint: 'psnlx_capture_checkpoint_v9',
  scanStatus: 'psnlx_scan_status_v9',
} as const;

export type RegionSource = 'override' | 'account' | 'currency' | 'url' | 'locale' | 'none';

export interface AccountIdentity {
  account: string;
  region: string;
  regionSource?: RegionSource;
  at: string;
}

export interface ScanCheckpoint {
  page: number;
  rows: number;
  total: number | null;
  at: string;
}

export interface StoredScanSummary {
  at: string;
  rows: number;
  total?: number | null;
  oldest?: string;
  details?: number;
  complete: boolean;
}

export interface LiveScanStatus {
  kind: 'lib' | 'tx' | 'psnp' | 'idle';
  running: boolean;
  paused: boolean;
  message: string;
  progress: number | null;
  accountLabel: string;
  updatedAt: number;
}

export type PanelToContentMessage =
  | { type: 'PSNLX_START_LIB'; quick: boolean }
  | { type: 'PSNLX_START_TX'; quick: boolean; expandPaid: boolean }
  | { type: 'PSNLX_START_PSNP' }
  | { type: 'PSNLX_PAUSE_TOGGLE' }
  | { type: 'PSNLX_STOP' }
  | { type: 'PSNLX_PING' }
  | { type: 'PSNLX_DIAGNOSTIC' };

export type PanelToBgMessage =
  | { type: 'PSNLX_OPEN_LIBRARY' }
  | { type: 'PSNLX_OPEN_STORE' }
  | { type: 'PSNLX_OPEN_ORDERS' }
  | { type: 'PSNLX_OPEN_DASHBOARD' }
  | { type: 'PSNLX_REGISTER_PSNP_SCRIPT' };

export async function storageGet<T>(key: string, fallback: T): Promise<T> {
  try {
    const res = await extApi.storage.local.get(key);
    return (res[key] as T | undefined) ?? fallback;
  } catch {
    return fallback;
  }
}

export async function storageSet(key: string, value: unknown): Promise<void> {
  await extApi.storage.local.set({ [key]: value });
}
