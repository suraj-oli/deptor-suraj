import { generateUUID } from './utils.js';
import { calculateBalanceFromTransactions, filterActiveRecords, isRecordActive } from './ledger.js';

/**
 * SEPTER IndexedDB Storage & Atomic Outbox Layer
 * Note: Intentionally uses a clean 'SepterDB' database and leaves any legacy
 * 'RamsDebtTrackerDB' untouched.
 */

export const DB_NAME = 'SepterDB';
export const DB_VERSION = 1;

export const STORE_SHOPS = 'shops';
export const STORE_TRANSACTIONS = 'transactions';
export const STORE_SYNC_QUEUE = 'sync_queue';
export const STORE_SYNC_META = 'sync_meta';

let dbInstance = null;
let cachedLocalOwnerId = null;

function requireDB() {
  if (!dbInstance) {
    throw new Error('SepterDB has not been initialized. Call initDB() first.');
  }
  return dbInstance;
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function awaitTransaction(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('IndexedDB transaction failed.'));
    transaction.onabort = () => reject(transaction.error || new Error('IndexedDB transaction aborted.'));
  });
}

function buildSyncQueueItem({ seq, entityType, entityId, operation, payload, localOwnerId, now }) {
  return {
    id: generateUUID(),
    seq,
    dedupeKey: `${entityType}:${entityId}`,
    entityType,
    entityId,
    operation,
    payload: { ...payload },
    localOwnerId,
    userId: null, // Reserved exclusively for future Supabase auth.uid()
    status: 'pending',
    retryCount: 0,
    nextRetryAt: null,
    lastError: null,
    createdAt: now,
    updatedAt: now
  };
}

async function allocateQueueSeq(metaStore, count = 1) {
  const existing = await requestToPromise(metaStore.get('lastQueueSeq'));
  const startSeq = (existing?.value || 0) + 1;
  const endSeq = startSeq + count - 1;
  metaStore.put({ key: 'lastQueueSeq', value: endSeq, updatedAt: Date.now() });
  return startSeq;
}

async function ensureSyncMetaInitialized() {
  const database = requireDB();
  const tx = database.transaction([STORE_SYNC_META], 'readwrite');
  const metaStore = tx.objectStore(STORE_SYNC_META);

  const existingOwner = await requestToPromise(metaStore.get('localOwnerId'));
  const existingDevice = await requestToPromise(metaStore.get('deviceId'));
  const existingSupabaseUser = await requestToPromise(metaStore.get('supabaseUserId'));
  const existingLastPulled = await requestToPromise(metaStore.get('lastPulledAt'));
  const existingLastPushed = await requestToPromise(metaStore.get('lastPushedAt'));
  const existingSchema = await requestToPromise(metaStore.get('schemaVersion'));
  const existingQueueSeq = await requestToPromise(metaStore.get('lastQueueSeq'));

  const now = Date.now();
  const localOwnerId = existingOwner?.value || generateUUID();

  if (!existingOwner) {
    metaStore.put({ key: 'localOwnerId', value: localOwnerId, updatedAt: now });
  }
  if (!existingDevice) {
    metaStore.put({ key: 'deviceId', value: generateUUID(), updatedAt: now });
  }
  if (!existingSupabaseUser) {
    metaStore.put({ key: 'supabaseUserId', value: null, updatedAt: now });
  }
  if (!existingLastPulled) {
    metaStore.put({ key: 'lastPulledAt', value: null, updatedAt: now });
  }
  if (!existingLastPushed) {
    metaStore.put({ key: 'lastPushedAt', value: null, updatedAt: now });
  }
  if (!existingSchema) {
    metaStore.put({ key: 'schemaVersion', value: DB_VERSION, updatedAt: now });
  }
  if (!existingQueueSeq) {
    metaStore.put({ key: 'lastQueueSeq', value: 0, updatedAt: now });
  }

  await awaitTransaction(tx);
  cachedLocalOwnerId = localOwnerId;
}

/**
 * Opens and initializes SepterDB, creating object stores and indexes as needed.
 */
export async function initDB(indexedDBImpl = globalThis.indexedDB) {
  if (!indexedDBImpl) {
    throw new Error('IndexedDB is not supported in this environment.');
  }

  const openedDb = await new Promise((resolve, reject) => {
    const request = indexedDBImpl.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const database = event.target.result;

      if (!database.objectStoreNames.contains(STORE_SHOPS)) {
        const shopsStore = database.createObjectStore(STORE_SHOPS, { keyPath: 'id' });
        shopsStore.createIndex('localOwnerId', 'localOwnerId', { unique: false });
        shopsStore.createIndex('updatedAt', 'updatedAt', { unique: false });
        shopsStore.createIndex('syncStatus', 'syncStatus', { unique: false });
        shopsStore.createIndex('deletedAt', 'deletedAt', { unique: false });
      }

      if (!database.objectStoreNames.contains(STORE_TRANSACTIONS)) {
        const txStore = database.createObjectStore(STORE_TRANSACTIONS, { keyPath: 'id' });
        txStore.createIndex('shopId', 'shopId', { unique: false });
        txStore.createIndex('localOwnerId', 'localOwnerId', { unique: false });
        txStore.createIndex('updatedAt', 'updatedAt', { unique: false });
        txStore.createIndex('syncStatus', 'syncStatus', { unique: false });
        txStore.createIndex('deletedAt', 'deletedAt', { unique: false });
      }

      if (!database.objectStoreNames.contains(STORE_SYNC_QUEUE)) {
        const queueStore = database.createObjectStore(STORE_SYNC_QUEUE, { keyPath: 'id' });
        queueStore.createIndex('status', 'status', { unique: false });
        queueStore.createIndex('dedupeKey', 'dedupeKey', { unique: false });
        queueStore.createIndex('entityId', 'entityId', { unique: false });
        queueStore.createIndex('seq', 'seq', { unique: false });
        queueStore.createIndex('createdAt', 'createdAt', { unique: false });
        queueStore.createIndex('nextRetryAt', 'nextRetryAt', { unique: false });
      }

      if (!database.objectStoreNames.contains(STORE_SYNC_META)) {
        database.createObjectStore(STORE_SYNC_META, { keyPath: 'key' });
      }
    };

    request.onsuccess = (event) => resolve(event.target.result);
    request.onerror = (event) => reject(event.target.error);
  });

  dbInstance = openedDb;
  await ensureSyncMetaInitialized();
  return dbInstance;
}

export function closeDB() {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
    cachedLocalOwnerId = null;
  }
}

export async function getLocalOwnerId() {
  if (cachedLocalOwnerId) return cachedLocalOwnerId;
  const database = requireDB();
  const tx = database.transaction([STORE_SYNC_META], 'readonly');
  const record = await requestToPromise(tx.objectStore(STORE_SYNC_META).get('localOwnerId'));
  cachedLocalOwnerId = record?.value || null;
  return cachedLocalOwnerId;
}

export async function getSyncMeta() {
  const database = requireDB();
  const tx = database.transaction([STORE_SYNC_META], 'readonly');
  const records = await requestToPromise(tx.objectStore(STORE_SYNC_META).getAll());
  return (records || []).reduce((acc, item) => {
    acc[item.key] = item.value;
    return acc;
  }, {});
}

export async function getSyncQueue() {
  const database = requireDB();
  const tx = database.transaction([STORE_SYNC_QUEUE], 'readonly');
  const items = await requestToPromise(tx.objectStore(STORE_SYNC_QUEUE).getAll());
  return (items || []).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0) || a.createdAt - b.createdAt);
}

export async function getAllShops({ includeDeleted = false } = {}) {
  const database = requireDB();
  const tx = database.transaction([STORE_SHOPS], 'readonly');
  const results = (await requestToPromise(tx.objectStore(STORE_SHOPS).getAll())) || [];
  return includeDeleted ? results : filterActiveRecords(results);
}

export async function getShopById(id, { includeDeleted = false } = {}) {
  const database = requireDB();
  const tx = database.transaction([STORE_SHOPS], 'readonly');
  const shop = await requestToPromise(tx.objectStore(STORE_SHOPS).get(id));
  if (!shop) return null;
  if (!includeDeleted && !isRecordActive(shop)) return null;
  return shop;
}

/**
 * Atomically creates or updates a shop and appends a corresponding sync_queue entry.
 */
export async function saveShop({ id = null, name, address = '', notes = '' }) {
  const database = requireDB();
  const localOwnerId = await getLocalOwnerId();
  const now = Date.now();

  const tx = database.transaction([STORE_SHOPS, STORE_SYNC_QUEUE, STORE_SYNC_META], 'readwrite');
  const shopsStore = tx.objectStore(STORE_SHOPS);
  const queueStore = tx.objectStore(STORE_SYNC_QUEUE);
  const metaStore = tx.objectStore(STORE_SYNC_META);

  const existing = id ? await requestToPromise(shopsStore.get(id)) : null;
  if (id && (!existing || !isRecordActive(existing))) {
    tx.abort();
    throw new Error('Cannot update a missing or deleted shop.');
  }

  const isNew = !existing;
  const shop = isNew
    ? {
        id: generateUUID(),
        localOwnerId,
        userId: null,
        name,
        address,
        notes,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        syncStatus: 'pending',
        version: 1
      }
    : {
        ...existing,
        name,
        address,
        notes,
        updatedAt: now,
        syncStatus: 'pending',
        version: (existing.version || 1) + 1
      };

  const seq = await allocateQueueSeq(metaStore, 1);
  shopsStore.put(shop);
  queueStore.put(
    buildSyncQueueItem({
      seq,
      entityType: 'shop',
      entityId: shop.id,
      operation: isNew ? 'CREATE' : 'UPDATE',
      payload: shop,
      localOwnerId: shop.localOwnerId,
      now
    })
  );

  await awaitTransaction(tx);
  return shop;
}

/**
 * Atomically soft-deletes a shop AND cascades soft deletion to all active
 * transactions belonging to that shop so no orphaned active transactions remain.
 */
export async function softDeleteShop(shopId) {
  const database = requireDB();
  const now = Date.now();

  const tx = database.transaction(
    [STORE_SHOPS, STORE_TRANSACTIONS, STORE_SYNC_QUEUE, STORE_SYNC_META],
    'readwrite'
  );
  const shopsStore = tx.objectStore(STORE_SHOPS);
  const txStore = tx.objectStore(STORE_TRANSACTIONS);
  const queueStore = tx.objectStore(STORE_SYNC_QUEUE);
  const metaStore = tx.objectStore(STORE_SYNC_META);

  const existingShop = await requestToPromise(shopsStore.get(shopId));
  if (!existingShop || !isRecordActive(existingShop)) {
    await awaitTransaction(tx);
    return { deletedShop: null, deletedTransactions: [] };
  }

  const relatedTxs =
    (await requestToPromise(txStore.index('shopId').getAll(shopId))) || [];
  const activeRelatedTxs = filterActiveRecords(relatedTxs);
  let nextSeq = await allocateQueueSeq(metaStore, 1 + activeRelatedTxs.length);

  const deletedShop = {
    ...existingShop,
    deletedAt: now,
    updatedAt: now,
    syncStatus: 'pending',
    version: (existingShop.version || 1) + 1
  };
  shopsStore.put(deletedShop);
  queueStore.put(
    buildSyncQueueItem({
      seq: nextSeq++,
      entityType: 'shop',
      entityId: deletedShop.id,
      operation: 'DELETE',
      payload: deletedShop,
      localOwnerId: deletedShop.localOwnerId,
      now
    })
  );

  const deletedTransactions = [];

  for (const existingTx of activeRelatedTxs) {
    const tombstonedTx = {
      ...existingTx,
      deletedAt: now,
      updatedAt: now,
      syncStatus: 'pending',
      version: (existingTx.version || 1) + 1
    };
    txStore.put(tombstonedTx);
    queueStore.put(
      buildSyncQueueItem({
        seq: nextSeq++,
        entityType: 'transaction',
        entityId: tombstonedTx.id,
        operation: 'DELETE',
        payload: tombstonedTx,
        localOwnerId: tombstonedTx.localOwnerId,
        now
      })
    );
    deletedTransactions.push(tombstonedTx);
  }

  await awaitTransaction(tx);
  return { deletedShop, deletedTransactions };
}

export async function getAllTransactions({ includeDeleted = false } = {}) {
  const database = requireDB();
  const tx = database.transaction([STORE_TRANSACTIONS], 'readonly');
  const results = (await requestToPromise(tx.objectStore(STORE_TRANSACTIONS).getAll())) || [];
  return includeDeleted ? results : filterActiveRecords(results);
}

export async function getTransactionsByShopId(shopId, { includeDeleted = false } = {}) {
  const database = requireDB();
  const tx = database.transaction([STORE_TRANSACTIONS], 'readonly');
  const index = tx.objectStore(STORE_TRANSACTIONS).index('shopId');
  const results = (await requestToPromise(index.getAll(shopId))) || [];
  return includeDeleted ? results : filterActiveRecords(results);
}

/**
 * Atomically creates or updates a transaction and appends a corresponding sync_queue entry.
 */
export async function saveTransaction({ id = null, shopId, type, amount }) {
  const database = requireDB();
  const localOwnerId = await getLocalOwnerId();
  const now = Date.now();

  const tx = database.transaction(
    [STORE_SHOPS, STORE_TRANSACTIONS, STORE_SYNC_QUEUE, STORE_SYNC_META],
    'readwrite'
  );
  const shopsStore = tx.objectStore(STORE_SHOPS);
  const txStore = tx.objectStore(STORE_TRANSACTIONS);
  const queueStore = tx.objectStore(STORE_SYNC_QUEUE);
  const metaStore = tx.objectStore(STORE_SYNC_META);

  const existing = id ? await requestToPromise(txStore.get(id)) : null;
  if (id && (!existing || !isRecordActive(existing))) {
    tx.abort();
    throw new Error('Cannot update a missing or deleted transaction.');
  }

  const targetShopId = existing ? existing.shopId : shopId;
  const parentShop = await requestToPromise(shopsStore.get(targetShopId));
  if (!parentShop || !isRecordActive(parentShop)) {
    tx.abort();
    throw new Error('Cannot save transaction for a missing or deleted shop.');
  }

  const isNew = !existing;
  const record = isNew
    ? {
        id: generateUUID(),
        shopId: targetShopId,
        localOwnerId,
        userId: null,
        type,
        amount: Number(amount),
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        syncStatus: 'pending',
        version: 1
      }
    : {
        ...existing,
        amount: Number(amount),
        updatedAt: now,
        syncStatus: 'pending',
        version: (existing.version || 1) + 1
      };

  const seq = await allocateQueueSeq(metaStore, 1);
  txStore.put(record);
  queueStore.put(
    buildSyncQueueItem({
      seq,
      entityType: 'transaction',
      entityId: record.id,
      operation: isNew ? 'CREATE' : 'UPDATE',
      payload: record,
      localOwnerId: record.localOwnerId,
      now
    })
  );

  await awaitTransaction(tx);
  return record;
}

/**
 * Atomically soft-deletes a transaction and appends a DELETE sync_queue entry.
 */
export async function softDeleteTransaction(txId) {
  const database = requireDB();
  const now = Date.now();

  const tx = database.transaction([STORE_TRANSACTIONS, STORE_SYNC_QUEUE, STORE_SYNC_META], 'readwrite');
  const txStore = tx.objectStore(STORE_TRANSACTIONS);
  const queueStore = tx.objectStore(STORE_SYNC_QUEUE);
  const metaStore = tx.objectStore(STORE_SYNC_META);

  const existing = await requestToPromise(txStore.get(txId));
  if (!existing || !isRecordActive(existing)) {
    await awaitTransaction(tx);
    return null;
  }

  const tombstoned = {
    ...existing,
    deletedAt: now,
    updatedAt: now,
    syncStatus: 'pending',
    version: (existing.version || 1) + 1
  };

  const seq = await allocateQueueSeq(metaStore, 1);
  txStore.put(tombstoned);
  queueStore.put(
    buildSyncQueueItem({
      seq,
      entityType: 'transaction',
      entityId: tombstoned.id,
      operation: 'DELETE',
      payload: tombstoned,
      localOwnerId: tombstoned.localOwnerId,
      now
    })
  );

  await awaitTransaction(tx);
  return tombstoned;
}

export async function calculateShopBalance(shopId) {
  const txs = await getTransactionsByShopId(shopId);
  return calculateBalanceFromTransactions(txs);
}
