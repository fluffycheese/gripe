import type { Investigation, LlmExecutionConfig } from '../domain/types.js';
import { DEFAULT_LLM_CONFIG, normalizeLlmConfigModels } from '../domain/types.js';

const DB_NAME = 'gripe_db';
const DB_VERSION = 1;
const STORE_INVESTIGATIONS = 'investigations';
const STORE_META = 'meta';
const META_ACTIVE_ID = 'activeInvestigationId';
const META_LLM_CONFIG = 'llmConfig';

interface MetaRecord<T = unknown> {
  key: string;
  value: T;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openGripeDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is unavailable in this context.'));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_INVESTIGATIONS)) {
        db.createObjectStore(STORE_INVESTIGATIONS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('Failed to open gripe_db IndexedDB.'));
    };
  });

  return dbPromise;
}

function idbReq<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB request failed.'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted.'));
  });
}

async function getChromeLocal<T>(key: string): Promise<T | null> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    const res = await chrome.storage.local.get(key);
    return (res[key] as T) ?? null;
  }
  return null;
}

async function setChromeLocal(key: string, value: unknown): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [key]: value });
  }
}

async function removeChromeLocal(key: string): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.remove(key);
  }
}

export async function listInvestigations(): Promise<Investigation[]> {
  const db = await openGripeDb();
  const tx = db.transaction(STORE_INVESTIGATIONS, 'readonly');
  const store = tx.objectStore(STORE_INVESTIGATIONS);
  const rows = (await idbReq(store.getAll())) as Investigation[];
  await txDone(tx);
  return rows.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
}

export async function getInvestigation(id: string): Promise<Investigation | null> {
  if (!id) return null;
  const db = await openGripeDb();
  const tx = db.transaction(STORE_INVESTIGATIONS, 'readonly');
  const store = tx.objectStore(STORE_INVESTIGATIONS);
  const row = (await idbReq(store.get(id))) as Investigation | undefined;
  await txDone(tx);
  return row ?? null;
}

export async function saveInvestigation(investigation: Investigation): Promise<void> {
  const db = await openGripeDb();
  const tx = db.transaction(STORE_INVESTIGATIONS, 'readwrite');
  const store = tx.objectStore(STORE_INVESTIGATIONS);
  const next: Investigation = {
    ...investigation,
    updatedAt: new Date().toISOString()
  };
  await idbReq(store.put(next));
  await txDone(tx);
}

export async function deleteInvestigation(id: string): Promise<void> {
  if (!id) return;
  const db = await openGripeDb();
  const tx = db.transaction(STORE_INVESTIGATIONS, 'readwrite');
  const store = tx.objectStore(STORE_INVESTIGATIONS);
  await idbReq(store.delete(id));
  await txDone(tx);

  const activeId = await getActiveInvestigationId();
  if (activeId === id) {
    await setActiveInvestigationId(null);
  }
}

export async function getActiveInvestigationId(): Promise<string | null> {
  try {
    const db = await openGripeDb();
    const tx = db.transaction(STORE_META, 'readonly');
    const store = tx.objectStore(STORE_META);
    const rec = (await idbReq(store.get(META_ACTIVE_ID))) as MetaRecord<string | null> | undefined;
    await txDone(tx);
    if (rec && typeof rec.value === 'string') return rec.value;
    if (rec && rec.value === null) return null;
  } catch {
    // Fallback to chrome.storage.local
  }
  return getChromeLocal<string>(META_ACTIVE_ID);
}

export async function setActiveInvestigationId(id: string | null): Promise<void> {
  try {
    const db = await openGripeDb();
    const tx = db.transaction(STORE_META, 'readwrite');
    const store = tx.objectStore(STORE_META);
    if (id) {
      await idbReq(store.put({ key: META_ACTIVE_ID, value: id } satisfies MetaRecord<string>));
    } else {
      await idbReq(store.delete(META_ACTIVE_ID));
    }
    await txDone(tx);
  } catch {
    // Fallback handled below
  }
  if (id) {
    await setChromeLocal(META_ACTIVE_ID, id);
  } else {
    await removeChromeLocal(META_ACTIVE_ID);
  }
}

export async function getLlmConfig(): Promise<LlmExecutionConfig> {
  try {
    const db = await openGripeDb();
    const tx = db.transaction(STORE_META, 'readonly');
    const store = tx.objectStore(STORE_META);
    const rec = (await idbReq(store.get(META_LLM_CONFIG))) as
      | MetaRecord<Partial<LlmExecutionConfig>>
      | undefined;
    await txDone(tx);
    if (rec?.value && typeof rec.value === 'object') {
      return normalizeLlmConfigModels({ ...DEFAULT_LLM_CONFIG, ...rec.value });
    }
  } catch {
    // Fallback to chrome.storage.local
  }
  const fallback = await getChromeLocal<Partial<LlmExecutionConfig>>(META_LLM_CONFIG);
  return normalizeLlmConfigModels({ ...DEFAULT_LLM_CONFIG, ...(fallback ?? {}) });
}

export async function saveLlmConfig(config: LlmExecutionConfig): Promise<void> {
  const merged: LlmExecutionConfig = { ...DEFAULT_LLM_CONFIG, ...config };
  try {
    const db = await openGripeDb();
    const tx = db.transaction(STORE_META, 'readwrite');
    const store = tx.objectStore(STORE_META);
    await idbReq(
      store.put({ key: META_LLM_CONFIG, value: merged } satisfies MetaRecord<LlmExecutionConfig>)
    );
    await txDone(tx);
  } catch {
    // Fallback handled below
  }
  await setChromeLocal(META_LLM_CONFIG, merged);
}
