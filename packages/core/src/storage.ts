import type { PersistedWorkspace } from './types.js';
import { createEmptyWorkspace, emptyOverrides } from './reconcile.js';

const DB_NAME = 'psnlx_workspace_db';
const DB_VERSION = 1;
const STORE_NAME = 'state';
const RECORD_KEY = 'workspace_v9';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function normalizeLoadedWorkspace(raw: unknown): PersistedWorkspace {
  const base = createEmptyWorkspace();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Partial<PersistedWorkspace>;
  return {
    ...base,
    ...obj,
    overrides: {
      ...emptyOverrides(),
      ...(obj.overrides ?? {}),
    },
    fxCache: {
      rates: { ...(obj.fxCache?.rates ?? {}) },
    },
    igdbCache: { ...(obj.igdbCache ?? {}) },
    userMeta: { ...(obj.userMeta ?? {}) },
    walletBalancesReported: { ...(obj.walletBalancesReported ?? {}) },
    editions: Array.isArray(obj.editions) ? obj.editions : [],
    transactions: Array.isArray(obj.transactions) ? obj.transactions : [],
    legacyTransactions: Array.isArray(obj.legacyTransactions) ? obj.legacyTransactions : [],
    trophies: Array.isArray(obj.trophies) ? obj.trophies : [],
    scans: Array.isArray(obj.scans) ? obj.scans : [],
    changes: Array.isArray(obj.changes) ? obj.changes : [],
  };
}

export async function loadWorkspaceFromIdb(): Promise<PersistedWorkspace> {
  if (typeof indexedDB === 'undefined') return createEmptyWorkspace();
  const db = await openDb();
  try {
    return await new Promise<PersistedWorkspace>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(RECORD_KEY);
      req.onsuccess = () => resolve(normalizeLoadedWorkspace(req.result));
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export async function saveWorkspaceToIdb(ws: PersistedWorkspace): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  ws.updatedAt = new Date().toISOString();
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(ws, RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function clearWorkspaceIdb(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export function serializeWorkspaceBackup(ws: PersistedWorkspace): string {
  return JSON.stringify(ws, null, 2);
}

export function parseWorkspaceBackup(jsonText: string): PersistedWorkspace {
  const parsed: unknown = JSON.parse(jsonText);
  return normalizeLoadedWorkspace(parsed);
}
