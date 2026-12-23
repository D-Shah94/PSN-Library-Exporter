import {
  clearWorkspaceIdb,
  linkForRegion,
  loadWorkspaceFromIdb,
  mergeLibraryScan,
  mergeTransactions,
  normalizeLoadedWorkspace,
  normalizeRegion,
  saveWorkspaceToIdb,
  type LibraryScanRow,
  type PersistedWorkspace,
  type TransactionScanRow,
  type TrophyEntry,
} from '@psnlx/core';

interface ExtensionStorageApi {
  storage?: {
    local?: {
      get(keys: string | string[]): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
    };
    onChanged?: {
      addListener(cb: (changes: Record<string, { newValue?: unknown }>, area: string) => void): void;
    };
  };
  runtime?: {
    id?: string;
  };
}

function getExtApi(): ExtensionStorageApi | null {
  const g = globalThis as unknown as { browser?: ExtensionStorageApi; chrome?: ExtensionStorageApi };
  const api = g.browser ?? g.chrome;
  if (api?.runtime?.id && api.storage?.local) return api;
  return null;
}

export function isRunningInExtension(): boolean {
  return getExtApi() !== null;
}

export const EXT_CAPTURE_KEYS = {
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

/**
 * Loads the persisted workspace from IndexedDB and merges any newly captured
 * extension records from chrome.storage.local automatically.
 */
export async function loadWorkspace(): Promise<{ workspace: PersistedWorkspace; syncedNew: number }> {
  const ws = await loadWorkspaceFromIdb();
  const ext = getExtApi();
  if (!ext?.storage?.local) return { workspace: ws, syncedNew: 0 };

  let syncedNew = 0;
  let shouldPersist = false;
  try {
    const prevScansSig = JSON.stringify(ws.scans);
    const bag = await ext.storage.local.get([
      EXT_CAPTURE_KEYS.lib,
      EXT_CAPTURE_KEYS.tx,
      EXT_CAPTURE_KEYS.trophies,
      EXT_CAPTURE_KEYS.scans,
    ]);

    const libMap = (bag[EXT_CAPTURE_KEYS.lib] ?? {}) as Record<string, LibraryScanRow>;
    const scansMap = (bag[EXT_CAPTURE_KEYS.scans] ?? {}) as Record<string, { complete?: boolean }>;
    const libRows = Object.values(libMap);
    if (libRows.length > 0) {
      // Group by region+account so incomplete/in-progress scans merge with partial=true
      const byAcct = new Map<string, LibraryScanRow[]>();
      for (const r of libRows) {
        const reg = normalizeRegion(r.region) || 'UNKNOWN';
        const k = `${reg}|${r.account || ''}|${r.tab || 'recently-purchased'}`;
        const list = byAcct.get(k) ?? [];
        list.push(r);
        byAcct.set(k, list);
      }
      for (const [k, rows] of byAcct) {
        const isComplete = Boolean(scansMap[`lib|${k}`]?.complete);
        const res = mergeLibraryScan(ws, rows, 'extension-capture', !isComplete);
        syncedNew += res.added;
        if (res.added > 0 || res.missing > 0) shouldPersist = true;
      }
    }

    const txMap = (bag[EXT_CAPTURE_KEYS.tx] ?? {}) as Record<string, TransactionScanRow>;
    const txRows = Object.values(txMap);
    if (txRows.length > 0) {
      const res = mergeTransactions(ws, txRows);
      syncedNew += res.added;
      if (res.added > 0) shouldPersist = true;
    }

    const capturedTrophies = (bag[EXT_CAPTURE_KEYS.trophies] ?? []) as TrophyEntry[];
    if (Array.isArray(capturedTrophies) && capturedTrophies.length > 0) {
      const byLabel = new Map(ws.trophies.map((t) => [t.label.toLowerCase(), t]));
      for (const t of capturedTrophies) {
        const key = t.label.toLowerCase();
        const prev = byLabel.get(key);
        if (!prev || (t.progress ?? -1) > (prev.progress ?? -1) || (t.platinum && !prev.platinum)) {
          byLabel.set(key, t);
          syncedNew++;
          shouldPersist = true;
        }
      }
      ws.trophies = [...byLabel.values()];
    }

    if (JSON.stringify(ws.scans) !== prevScansSig) {
      shouldPersist = true;
    }

    if (shouldPersist) {
      await saveWorkspaceToIdb(ws);
    }
  } catch {
    // Non-fatal: continue with IndexedDB state
  }

  return { workspace: normalizeLoadedWorkspace(ws), syncedNew };
}

/**
 * Mirrors an account region reassignment into extension chrome.storage.local captures
 * and persists the account's region override so future scans automatically use the corrected region.
 */
export async function reassignCapturedRegionInExtension(
  fromRegion: string,
  account: string,
  toRegion: string,
): Promise<void> {
  const ext = getExtApi();
  if (!ext?.storage?.local) return;
  const srcReg = normalizeRegion(fromRegion);
  const dstReg = normalizeRegion(toRegion);
  const acct = (account || '').trim();
  if (!dstReg || srcReg === dstReg) return;

  const bag = await ext.storage.local.get([
    EXT_CAPTURE_KEYS.lib,
    EXT_CAPTURE_KEYS.tx,
    EXT_CAPTURE_KEYS.scans,
    EXT_CAPTURE_KEYS.checkpoint,
    EXT_CAPTURE_KEYS.regionOverrides,
  ]);

  const libMap = (bag[EXT_CAPTURE_KEYS.lib] ?? {}) as Record<string, LibraryScanRow>;
  const nextLib: Record<string, LibraryScanRow> = {};
  for (const [k, r] of Object.entries(libMap)) {
    if (normalizeRegion(r.region) === srcReg && (r.account || '').trim() === acct) {
      const updated: LibraryScanRow = {
        ...r,
        region: dstReg,
        storeUrl: r.storeUrl ? linkForRegion(r.storeUrl, dstReg) : r.storeUrl,
      };
      const stableId = updated.titleId || updated.productId || updated.storeUrl || updated.name;
      const newKey = [dstReg, acct, stableId, updated.productId].join('|');
      nextLib[newKey] = updated;
    } else {
      nextLib[k] = r;
    }
  }

  const txMap = (bag[EXT_CAPTURE_KEYS.tx] ?? {}) as Record<string, TransactionScanRow>;
  const nextTx: Record<string, TransactionScanRow> = {};
  for (const [k, t] of Object.entries(txMap)) {
    if (normalizeRegion(t.region) === srcReg && (t.account || '').trim() === acct) {
      const updated: TransactionScanRow = { ...t, region: dstReg };
      const newKey = [dstReg, acct, updated.orderId, updated.name, updated.amountRaw, updated.dateRaw].join('|');
      nextTx[newKey] = updated;
    } else {
      nextTx[k] = t;
    }
  }

  const scansMap = (bag[EXT_CAPTURE_KEYS.scans] ?? {}) as Record<string, { complete?: boolean; rows?: number; at?: string }>;
  const nextScans: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(scansMap)) {
    const parts = k.split('|');
    if (parts.length >= 3 && normalizeRegion(parts[1] ?? '') === srcReg && (parts[2] ?? '') === acct) {
      parts[1] = dstReg;
      nextScans[parts.join('|')] = v;
    } else {
      nextScans[k] = v;
    }
  }

  const cpMap = (bag[EXT_CAPTURE_KEYS.checkpoint] ?? {}) as Record<string, unknown>;
  delete cpMap[`${srcReg}|${acct}`];

  const overrides = (bag[EXT_CAPTURE_KEYS.regionOverrides] ?? {}) as Record<string, string>;
  if (acct) overrides[acct] = dstReg;

  await ext.storage.local.set({
    [EXT_CAPTURE_KEYS.lib]: nextLib,
    [EXT_CAPTURE_KEYS.tx]: nextTx,
    [EXT_CAPTURE_KEYS.scans]: nextScans,
    [EXT_CAPTURE_KEYS.checkpoint]: cpMap,
    [EXT_CAPTURE_KEYS.regionOverrides]: overrides,
  });
}

export async function saveWorkspace(ws: PersistedWorkspace): Promise<void> {
  await saveWorkspaceToIdb(ws);
}

export async function resetAllData(): Promise<void> {
  await clearWorkspaceIdb();
  const ext = getExtApi();
  if (ext?.storage?.local) {
    await ext.storage.local.remove([
      EXT_CAPTURE_KEYS.lib,
      EXT_CAPTURE_KEYS.tx,
      EXT_CAPTURE_KEYS.trophies,
      EXT_CAPTURE_KEYS.scans,
      EXT_CAPTURE_KEYS.ident,
      EXT_CAPTURE_KEYS.identByRegion,
      EXT_CAPTURE_KEYS.regionOverrides,
      EXT_CAPTURE_KEYS.checkpoint,
      EXT_CAPTURE_KEYS.scanStatus,
    ]);
  }
}

export function watchExtensionCaptures(onUpdate: () => void): void {
  const ext = getExtApi();
  if (!ext?.storage?.onChanged) return;
  let timer: ReturnType<typeof setTimeout> | null = null;
  ext.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (
      EXT_CAPTURE_KEYS.lib in changes ||
      EXT_CAPTURE_KEYS.tx in changes ||
      EXT_CAPTURE_KEYS.trophies in changes ||
      EXT_CAPTURE_KEYS.scans in changes
    ) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(onUpdate, 300);
    }
  });
}
