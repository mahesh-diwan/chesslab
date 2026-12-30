// Local persistence: IndexedDB with an in-memory fallback.
// All runtime data stays on this device; no network calls.
import { scheduleReview } from "./srs";

export const STORES = ["games", "mistakes", "settings", "training"];

export const DEFAULT_REVIEW_SETTINGS = {
  showBestArrow: true,
  showClassOnBoard: true,
  keySide: "both",
  autoplayDelayMs: 850,
  flipDefault: false,
  showMotifNotes: true,
};

const SETTINGS_DEFAULTS = {
  review: DEFAULT_REVIEW_SETTINGS,
  dashboard: { side: "w" },
};

const DB_NAME = "chesslab";
const DB_VERSION = 1;
const KEY_PATHS = {
  games: "id",
  mistakes: "id",
  settings: "key",
  training: "key",
};

const memoryStores = Object.fromEntries(STORES.map((name) => [name, new Map()]));
let dbPromise = null;
let memoryFallback = false;

function hasIndexedDB() {
  return typeof indexedDB !== "undefined" && indexedDB != null;
}

/* True when real IndexedDB is present and has not fallen back to memory. */
export function isStorageAvailable() {
  return hasIndexedDB() && !memoryFallback;
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function friendlyError(message, cause) {
  const error = new Error(`${message} Please try again.`);
  error.cause = cause;
  return error;
}

function openDb() {
  if (dbPromise) return dbPromise;
  if (!hasIndexedDB()) {
    memoryFallback = true;
    dbPromise = Promise.resolve(null);
    return dbPromise;
  }

  dbPromise = new Promise((resolve) => {
    let request;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      memoryFallback = true;
      resolve(null);
      return;
    }

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("games")) {
        db.createObjectStore("games", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("mistakes")) {
        db.createObjectStore("mistakes", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("settings")) {
        db.createObjectStore("settings", { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains("training")) {
        db.createObjectStore("training", { keyPath: "key" });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      memoryFallback = true;
      resolve(null);
    };

    request.onblocked = () => {
      memoryFallback = true;
      resolve(null);
    };
  });

  return dbPromise;
}

async function readOne(store, key) {
  try {
    const db = await openDb();
    if (!db) return clone(memoryStores[store].get(key) ?? null);
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(store, "readonly");
      const request = tx.objectStore(store).get(key);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () =>
        reject(request.error ?? new Error("read request failed"));
      tx.onabort = () => reject(tx.error ?? new Error("read aborted"));
    });
  } catch (error) {
    throw friendlyError("Could not read from local storage.", error);
  }
}

async function readAll(store) {
  try {
    const db = await openDb();
    if (!db) {
      return [...memoryStores[store].values()].map((value) => clone(value));
    }
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(store, "readonly");
      const request = tx.objectStore(store).getAll();
      request.onsuccess = () => resolve(request.result ?? []);
      request.onerror = () =>
        reject(request.error ?? new Error("read request failed"));
      tx.onabort = () => reject(tx.error ?? new Error("read aborted"));
    });
  } catch (error) {
    throw friendlyError("Could not read from local storage.", error);
  }
}

async function writeOne(store, value) {
  try {
    const db = await openDb();
    if (!db) {
      memoryStores[store].set(value[KEY_PATHS[store]], clone(value));
      return clone(value);
    }
    await new Promise((resolve, reject) => {
      const tx = db.transaction(store, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("write failed"));
      tx.onabort = () => reject(tx.error ?? new Error("write aborted"));
      tx.objectStore(store).put(value);
    });
    return clone(value);
  } catch (error) {
    throw friendlyError("Could not save to local storage.", error);
  }
}

async function writeMany(store, values) {
  if (!Array.isArray(values) || values.length === 0) return [];
  try {
    const db = await openDb();
    if (!db) {
      for (const value of values) {
        memoryStores[store].set(value[KEY_PATHS[store]], clone(value));
      }
      return values.map((value) => clone(value));
    }
    await new Promise((resolve, reject) => {
      const tx = db.transaction(store, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("write failed"));
      tx.onabort = () => reject(tx.error ?? new Error("write aborted"));
      const objectStore = tx.objectStore(store);
      for (const value of values) objectStore.put(value);
    });
    return values.map((value) => clone(value));
  } catch (error) {
    throw friendlyError("Could not save to local storage.", error);
  }
}

async function removeOne(store, key) {
  try {
    const db = await openDb();
    if (!db) {
      memoryStores[store].delete(key);
      return;
    }
    await new Promise((resolve, reject) => {
      const tx = db.transaction(store, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("delete failed"));
      tx.onabort = () => reject(tx.error ?? new Error("delete aborted"));
      tx.objectStore(store).delete(key);
    });
  } catch (error) {
    throw friendlyError("Could not delete from local storage.", error);
  }
}

async function clearStore(store) {
  try {
    const db = await openDb();
    if (!db) {
      memoryStores[store].clear();
      return;
    }
    await new Promise((resolve, reject) => {
      const tx = db.transaction(store, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("clear failed"));
      tx.onabort = () => reject(tx.error ?? new Error("clear aborted"));
      tx.objectStore(store).clear();
    });
  } catch (error) {
    throw friendlyError("Could not clear local storage.", error);
  }
}

function stripKey(record) {
  if (!record || typeof record !== "object") return {};
  const { key: _key, ...data } = record;
  return data;
}

function byStringAsc(a, b) {
  const left = String(a ?? "");
  const right = String(b ?? "");
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export async function loadArchive() {
  const records = await readAll("games");
  return records.sort((a, b) => {
    const playedA = a.playedAt ?? a.createdAt ?? 0;
    const playedB = b.playedAt ?? b.createdAt ?? 0;
    if (playedB !== playedA) return playedB - playedA;
    const createdA = a.createdAt ?? 0;
    const createdB = b.createdAt ?? 0;
    return createdB - createdA;
  });
}

export async function getArchivedGame(id) {
  return readOne("games", id);
}

export async function saveArchivedGame(record) {
  if (!record || record.id == null) {
    throw friendlyError("Could not save to local storage.", new Error("missing id"));
  }
  return writeOne("games", record);
}

export async function deleteArchivedGame(id) {
  await removeOne("games", id);
}

/* Test helper: clears saved games only. */
export async function clearArchive() {
  await clearStore("games");
}

export async function loadAllMistakes() {
  const cards = await readAll("mistakes");
  return cards.sort((a, b) => byStringAsc(a.id, b.id));
}

export async function upsertMistakes(cards) {
  return writeMany("mistakes", cards);
}

export async function recordMistakeReview(id, result, at) {
  const existing = await readOne("mistakes", id);
  if (!existing) return null;
  const updated = scheduleReview(existing, result, at);
  return writeOne("mistakes", updated);
}

export async function deleteMistake(id) {
  await removeOne("mistakes", id);
}

export async function loadSettings(key) {
  const stored = await readOne("settings", key);
  const defaults = SETTINGS_DEFAULTS[key]
    ? clone(SETTINGS_DEFAULTS[key])
    : {};
  return { ...defaults, ...stripKey(stored) };
}

export async function saveSettings(key, patch) {
  const current = await loadSettings(key);
  const next = { ...current, ...(patch ?? {}) };
  await writeOne("settings", { ...next, key });
  return clone(next);
}

export async function loadTrainingStat(key) {
  const stored = await readOne("training", key);
  if (!stored) return null;
  return stripKey(stored);
}

export async function saveTrainingStat(key, patch) {
  const existing = (await loadTrainingStat(key)) ?? {};
  const next = { ...existing, ...(patch ?? {}) };
  await writeOne("training", { ...next, key });
  return clone(next);
}

export async function recordBlunderDrill(correct) {
  const existing = (await loadTrainingStat("blunderDrills")) ?? {};
  const next = {
    attempted: (Number(existing.attempted) || 0) + 1,
    correct: (Number(existing.correct) || 0) + (correct ? 1 : 0),
  };
  await writeOne("training", { ...next, key: "blunderDrills" });
  return clone(next);
}


const GAMIFICATION_KEY = "gamification";

export async function loadGamification() {
  const row = await readOne("settings", GAMIFICATION_KEY);
  return row && typeof row === "object" ? clone(row.value) : null;
}

export async function saveGamification(state) {
  await writeOne("settings", { key: GAMIFICATION_KEY, value: clone(state) });
  return clone(state);
}
