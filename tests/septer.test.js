import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';

import { generateUUID, formatCurrency } from '../src/utils.js';
import {
  calculateBalanceFromTransactions,
  validateNewPayment,
  validateEditTransaction,
  validateDeleteTransaction,
  computeDashboardStats
} from '../src/ledger.js';
import {
  initDB,
  closeDB,
  getAllShops,
  getShopById,
  saveShop,
  softDeleteShop,
  getAllTransactions,
  getTransactionsByShopId,
  saveTransaction,
  softDeleteTransaction,
  calculateShopBalance,
  getSyncQueue,
  getSyncMeta,
  getLocalOwnerId
} from '../src/db.js';

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('SEPTER Utils & Ledger Validation', () => {
  it('generates valid RFC 4122 v4 UUIDs', () => {
    const a = generateUUID();
    const b = generateUUID();
    expect(a).toMatch(UUID_V4_REGEX);
    expect(b).toMatch(UUID_V4_REGEX);
    expect(a).not.toBe(b);
  });

  it('preserves Nepali Rupee formatting (Rs. with en-IN grouping)', () => {
    expect(formatCurrency(0)).toBe('Rs. 0');
    expect(formatCurrency(125000)).toBe('Rs. 1,25,000');
    expect(formatCurrency(1500.6)).toBe('Rs. 1,501');
  });

  it('validates new payments and prevents negative balances on DEBT/PAYMENT edits and deletes', () => {
    const debtTx = { id: 'tx-1', shopId: 's-1', type: 'DEBT', amount: 1000, deletedAt: null };
    const payTx = { id: 'tx-2', shopId: 's-1', type: 'PAYMENT', amount: 600, deletedAt: null };
    const txs = [debtTx, payTx];

    expect(calculateBalanceFromTransactions(txs)).toBe(400);
    expect(validateNewPayment(400, 400).valid).toBe(true);
    expect(validateNewPayment(401, 400).valid).toBe(false);
    expect(validateNewPayment(0, 400).valid).toBe(false);

    // Editing PAYMENT above total debt should fail
    expect(validateEditTransaction(payTx, 1001, txs).valid).toBe(false);
    expect(validateEditTransaction(payTx, 900, txs).valid).toBe(true);

    // Editing DEBT below total payments should fail
    expect(validateEditTransaction(debtTx, 500, txs).valid).toBe(false);
    expect(validateEditTransaction(debtTx, 600, txs).valid).toBe(true);

    // Deleting DEBT when payments exceed remaining debt should fail
    expect(validateDeleteTransaction(debtTx, txs).valid).toBe(false);
    // Deleting PAYMENT is allowed
    expect(validateDeleteTransaction(payTx, txs).valid).toBe(true);
  });
});

describe('SEPTER IndexedDB, Soft Deletion, Cascade & Atomic Outbox', () => {
  let idbFactory;

  beforeEach(async () => {
    idbFactory = new IDBFactory();

    // Seed legacy RamsDebtTrackerDB to verify it remains completely untouched
    await new Promise((resolve, reject) => {
      const req = idbFactory.open('RamsDebtTrackerDB', 1);
      req.onupgradeneeded = (e) => {
        e.target.result.createObjectStore('shops', { keyPath: 'id' });
      };
      req.onsuccess = (e) => {
        const legacyDb = e.target.result;
        const tx = legacyDb.transaction(['shops'], 'readwrite');
        tx.objectStore('shops').put({ id: 'legacy-1', name: 'Legacy Dummy Shop' });
        tx.oncomplete = () => {
          legacyDb.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });

    await initDB(idbFactory);
  });

  afterEach(() => {
    closeDB();
  });

  it('initializes SepterDB with sync_meta and keeps localOwnerId separate from supabaseUserId', async () => {
    const meta = await getSyncMeta();
    const localOwnerId = await getLocalOwnerId();

    expect(localOwnerId).toMatch(UUID_V4_REGEX);
    expect(meta.localOwnerId).toBe(localOwnerId);
    expect(meta.deviceId).toMatch(UUID_V4_REGEX);
    expect(meta.supabaseUserId).toBeNull();
    expect(meta.lastPulledAt).toBeNull();
    expect(meta.schemaVersion).toBe(1);
  });

  it('keeps legacy RamsDebtTrackerDB untouched after SepterDB operations', async () => {
    await saveShop({ name: 'New Septer Shop', address: 'Kathmandu', notes: '' });

    const legacyShop = await new Promise((resolve, reject) => {
      const req = idbFactory.open('RamsDebtTrackerDB', 1);
      req.onsuccess = (e) => {
        const legacyDb = e.target.result;
        const tx = legacyDb.transaction(['shops'], 'readonly');
        const getReq = tx.objectStore('shops').get('legacy-1');
        getReq.onsuccess = () => {
          const val = getReq.result;
          legacyDb.close();
          resolve(val);
        };
        getReq.onerror = () => reject(getReq.error);
      };
      req.onerror = () => reject(req.error);
    });

    expect(legacyShop).toEqual({ id: 'legacy-1', name: 'Legacy Dummy Shop' });
  });

  it('commits shop and transaction mutations atomically with sync_queue entries', async () => {
    const shop = await saveShop({ name: 'Everest Mart', address: 'Pokhara', notes: 'Pays weekly' });
    expect(shop.id).toMatch(UUID_V4_REGEX);
    expect(shop.userId).toBeNull();
    expect(shop.deletedAt).toBeNull();
    expect(shop.syncStatus).toBe('pending');
    expect(shop.localOwnerId).toBe(await getLocalOwnerId());

    const debt = await saveTransaction({ shopId: shop.id, type: 'DEBT', amount: 2500 });
    const payment = await saveTransaction({ shopId: shop.id, type: 'PAYMENT', amount: 1000 });

    expect(await calculateShopBalance(shop.id)).toBe(1500);

    const queue = await getSyncQueue();
    expect(queue).toHaveLength(3);
    expect(queue.map((q) => `${q.entityType}:${q.operation}`)).toEqual([
      'shop:CREATE',
      'transaction:CREATE',
      'transaction:CREATE'
    ]);
    expect(queue[1].dedupeKey).toBe(`transaction:${debt.id}`);
    expect(queue[1].retryCount).toBe(0);
    expect(queue[1].nextRetryAt).toBeNull();
    expect(queue[2].entityId).toBe(payment.id);
  });

  it('soft-deletes transactions without removing tombstones and updates balances', async () => {
    const shop = await saveShop({ name: 'Himalaya Traders' });
    const debt = await saveTransaction({ shopId: shop.id, type: 'DEBT', amount: 1000 });
    const pay = await saveTransaction({ shopId: shop.id, type: 'PAYMENT', amount: 400 });

    await softDeleteTransaction(pay.id);

    expect(await calculateShopBalance(shop.id)).toBe(1000);
    expect(await getTransactionsByShopId(shop.id)).toHaveLength(1);

    const allIncludingDeleted = await getTransactionsByShopId(shop.id, { includeDeleted: true });
    expect(allIncludingDeleted).toHaveLength(2);
    const deletedPay = allIncludingDeleted.find((t) => t.id === pay.id);
    expect(deletedPay.deletedAt).toBeTypeOf('number');
    expect(deletedPay.syncStatus).toBe('pending');
    expect(deletedPay.version).toBe(2);

    const queue = await getSyncQueue();
    const deleteEntry = queue[queue.length - 1];
    expect(deleteEntry.operation).toBe('DELETE');
    expect(deleteEntry.entityId).toBe(pay.id);
    expect(debt.id).toBeTruthy();
  });

  it('cascade soft-deletes a shop and its transactions atomically with zero orphans', async () => {
    const shop = await saveShop({ name: 'Cascade Store' });
    await saveTransaction({ shopId: shop.id, type: 'DEBT', amount: 3000 });
    await saveTransaction({ shopId: shop.id, type: 'PAYMENT', amount: 500 });

    const { deletedShop, deletedTransactions } = await softDeleteShop(shop.id);
    expect(deletedShop.deletedAt).toBeTypeOf('number');
    expect(deletedTransactions).toHaveLength(2);

    expect(await getShopById(shop.id)).toBeNull();
    expect(await getAllShops()).toHaveLength(0);
    expect(await getAllTransactions()).toHaveLength(0);

    // Tombstones remain for sync
    expect(await getAllShops({ includeDeleted: true })).toHaveLength(1);
    expect(await getAllTransactions({ includeDeleted: true })).toHaveLength(2);

    const stats = computeDashboardStats(await getAllShops(), await getAllTransactions());
    expect(stats.totalOutstanding).toBe(0);
    expect(stats.totalShopsOwing).toBe(0);
    expect(stats.totalCollectedToday).toBe(0);

    const queue = await getSyncQueue();
    const deleteOps = queue.filter((q) => q.operation === 'DELETE');
    expect(deleteOps).toHaveLength(3);
  });
});
