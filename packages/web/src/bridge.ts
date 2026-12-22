import {
  clearWorkspaceIdb,
  loadWorkspaceFromIdb,
  mergeLibraryScan,
  mergeTransactions,
  normalizeLoadedWorkspace,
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
  try {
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
        const k = `${r.region}|${r.account || ''}|${r.tab || 'recently-purchased'}`;
        const list = byAcct.get(k) ?? [];
        list.push(r);
        byAcct.set(k, list);
      }
      for (const [k, rows] of byAcct) {
        const isComplete = Boolean(scansMap[`lib|${k}`]?.complete);
        const res = mergeLibraryScan(ws, rows, 'extension-capture', !isComplete);
        syncedNew += res.added;
      }
    }

    const txMap = (bag[EXT_CAPTURE_KEYS.tx] ?? {}) as Record<string, TransactionScanRow>;
    const txRows = Object.values(txMap);
    if (txRows.length > 0) {
      const res = mergeTransactions(ws, txRows);
      syncedNew += res.added;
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
        }
      }
      ws.trophies = [...byLabel.values()];
    }

    if (syncedNew > 0) {
      await saveWorkspaceToIdb(ws);
    }
  } catch {
    // Non-fatal: continue with IndexedDB state
  }

  return { workspace: normalizeLoadedWorkspace(ws), syncedNew };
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
      EXT_CAPTURE_KEYS.trophies in changes
    ) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(onUpdate, 300);
    }
  });
}
