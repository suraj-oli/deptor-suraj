import { isToday } from './utils.js';

/**
 * Pure domain calculation and validation rules for the SEPTER ledger.
 */

export function isRecordActive(record) {
  return Boolean(record && (record.deletedAt === null || record.deletedAt === undefined));
}

export function filterActiveRecords(records = []) {
  return records.filter(isRecordActive);
}

/**
 * Dynamically calculates outstanding balance from active transactions.
 */
export function calculateBalanceFromTransactions(transactions = []) {
  return transactions.reduce((acc, tx) => {
    if (!isRecordActive(tx)) return acc;
    const amt = Number(tx.amount) || 0;
    if (tx.type === 'DEBT') return acc + amt;
    if (tx.type === 'PAYMENT') return acc - amt;
    return acc;
  }, 0);
}

/**
 * Validates adding a new payment against current shop balance.
 */
export function validateNewPayment(amount, currentBalance) {
  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    return { valid: false, error: 'Please enter a valid amount greater than 0.' };
  }
  if (numericAmount > currentBalance) {
    return { valid: false, error: 'Payment cannot be greater than the current debt.' };
  }
  return { valid: true };
}

/**
 * Validates editing an existing DEBT or PAYMENT transaction so the resulting
 * shop balance never becomes negative.
 */
export function validateEditTransaction(targetTx, newAmount, shopTransactions) {
  const numericAmount = Number(newAmount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    return { valid: false, error: 'Please enter a valid amount greater than 0.' };
  }

  const activeOtherTxs = filterActiveRecords(shopTransactions).filter((t) => t.id !== targetTx.id);
  const otherBalance = calculateBalanceFromTransactions(activeOtherTxs);

  if (targetTx.type === 'PAYMENT') {
    const resultingBalance = otherBalance - numericAmount;
    if (resultingBalance < 0) {
      return { valid: false, error: 'Payment cannot be greater than the current debt.' };
    }
    return { valid: true, resultingBalance };
  }

  if (targetTx.type === 'DEBT') {
    const resultingBalance = otherBalance + numericAmount;
    if (resultingBalance < 0) {
      return {
        valid: false,
        error: 'Debt cannot be reduced below total payments already recorded.'
      };
    }
    return { valid: true, resultingBalance };
  }

  return { valid: false, error: 'Unsupported transaction type.' };
}

/**
 * Validates soft-deleting a transaction so removing a DEBT does not leave
 * payments exceeding remaining debt (negative balance).
 */
export function validateDeleteTransaction(targetTx, shopTransactions) {
  const activeRemainingTxs = filterActiveRecords(shopTransactions).filter(
    (t) => t.id !== targetTx.id
  );
  const resultingBalance = calculateBalanceFromTransactions(activeRemainingTxs);

  if (targetTx.type === 'DEBT' && resultingBalance < 0) {
    return {
      valid: false,
      error: 'Cannot delete this debt because recorded payments exceed the remaining debt.'
    };
  }

  return { valid: true, resultingBalance };
}

/**
 * Aggregates shop balances and daily collection statistics from active records.
 */
export function computeDashboardStats(shops = [], transactions = [], referenceDate = new Date()) {
  const activeShops = filterActiveRecords(shops);
  const activeTransactions = filterActiveRecords(transactions);

  const shopBalancesMap = {};
  activeShops.forEach((shop) => {
    shopBalancesMap[shop.id] = 0;
  });

  activeTransactions.forEach((tx) => {
    if (shopBalancesMap[tx.shopId] === undefined) return;
    const amt = Number(tx.amount) || 0;
    if (tx.type === 'DEBT') shopBalancesMap[tx.shopId] += amt;
    if (tx.type === 'PAYMENT') shopBalancesMap[tx.shopId] -= amt;
  });

  let totalOutstanding = 0;
  let totalShopsOwing = 0;

  activeShops.forEach((shop) => {
    const balance = shopBalancesMap[shop.id] || 0;
    if (balance > 0) {
      totalOutstanding += balance;
      totalShopsOwing += 1;
    }
  });

  let totalCollectedToday = 0;
  const paidTodayShopsMap = {};

  activeTransactions.forEach((tx) => {
    if (shopBalancesMap[tx.shopId] === undefined) return;
    if (tx.type === 'PAYMENT' && isToday(tx.createdAt, referenceDate)) {
      const amt = Number(tx.amount) || 0;
      totalCollectedToday += amt;
      paidTodayShopsMap[tx.shopId] = (paidTodayShopsMap[tx.shopId] || 0) + amt;
    }
  });

  return {
    activeShops,
    activeTransactions,
    shopBalancesMap,
    totalOutstanding,
    totalShopsOwing,
    totalCollectedToday,
    paidTodayShopsMap
  };
}
