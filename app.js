import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/inter/800.css';

import {
  initDB,
  getAllShops,
  getShopById,
  saveShop,
  softDeleteShop,
  getAllTransactions,
  getTransactionsByShopId,
  saveTransaction,
  softDeleteTransaction,
  calculateShopBalance
} from './src/db.js';
import {
  computeDashboardStats,
  validateNewPayment,
  validateEditTransaction,
  validateDeleteTransaction
} from './src/ledger.js';
import { formatCurrency, formatDate, formatTime, escapeHTML } from './src/utils.js';

/**
 * SEPTER — Main Application UI & Event Controller
 * Offline-first using SepterDB (IndexedDB) with atomic sync_queue outbox.
 */

let currentShopId = null;
let currentTxFilter = 'ALL';
let searchQuery = '';
let onConfirmCallback = null;

async function renderDashboard() {
  document.getElementById('dashboardView').classList.remove('hidden');
  document.getElementById('shopDetailView').classList.add('hidden');
  currentShopId = null;

  const [shops, transactions] = await Promise.all([
    getAllShops(),
    getAllTransactions()
  ]);

  const {
    activeShops,
    shopBalancesMap,
    totalOutstanding,
    totalShopsOwing,
    totalCollectedToday,
    paidTodayShopsMap
  } = computeDashboardStats(shops, transactions);

  document.getElementById('statTotalOutstanding').textContent = formatCurrency(totalOutstanding);
  document.getElementById('statTotalShops').textContent = `${totalShopsOwing} Shop${totalShopsOwing === 1 ? '' : 's'}`;
  document.getElementById('statCollectedToday').textContent = formatCurrency(totalCollectedToday);

  const paidTodaySection = document.getElementById('paidTodaySection');
  const paidTodayList = document.getElementById('paidTodayList');
  const paidTodayCount = document.getElementById('paidTodayCount');

  const paidTodayShopIds = Object.keys(paidTodayShopsMap);
  paidTodayCount.textContent = paidTodayShopIds.length;

  if (paidTodayShopIds.length > 0) {
    paidTodaySection.classList.remove('hidden');
    paidTodayList.innerHTML = paidTodayShopIds.map((shopId) => {
      const shop = activeShops.find((s) => s.id === shopId);
      const shopName = shop ? shop.name : 'Unknown Shop';
      const paidAmt = paidTodayShopsMap[shopId];
      return `
        <div class="shop-card" data-action="open-shop" data-shop-id="${escapeHTML(shopId)}">
          <div class="shop-info">
            <h3>${escapeHTML(shopName)}</h3>
            <p>Paid Today</p>
          </div>
          <div class="shop-balance">
            <div class="amount zero-amount">Paid ${formatCurrency(paidAmt)}</div>
          </div>
        </div>
      `;
    }).join('');
  } else {
    paidTodaySection.classList.add('hidden');
    paidTodayList.innerHTML = '';
  }

  const query = searchQuery.trim().toLowerCase();

  const filteredShops = activeShops.filter((shop) => {
    const balance = shopBalancesMap[shop.id] || 0;
    if (query.length > 0) {
      const nameMatch = shop.name.toLowerCase().includes(query);
      const addressMatch = (shop.address || '').toLowerCase().includes(query);
      return nameMatch || addressMatch;
    }
    return balance > 0;
  });

  filteredShops.sort((a, b) => (shopBalancesMap[b.id] || 0) - (shopBalancesMap[a.id] || 0));

  const shopsList = document.getElementById('shopsList');
  const activeShopsCount = document.getElementById('activeShopsCount');
  const shopsListTitle = document.getElementById('shopsListTitle');

  if (query.length > 0) {
    shopsListTitle.textContent = 'Search Results';
    activeShopsCount.textContent = filteredShops.length;
  } else {
    shopsListTitle.textContent = 'Your Shops';
    activeShopsCount.textContent = totalShopsOwing;
  }

  if (activeShops.length === 0) {
    shopsList.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">🏪</div>
        <h4>No shops yet</h4>
        <p>Add your first shop to start tracking payments.</p>
        <button class="btn btn-primary" type="button" data-action="add-shop">+ Add Shop</button>
      </div>
    `;
  } else if (filteredShops.length === 0) {
    if (query.length > 0) {
      shopsList.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">🔍</div>
          <h4>No matching shops found</h4>
          <p>No shop matches your search query "${escapeHTML(query)}".</p>
        </div>
      `;
    } else {
      shopsList.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">🎉</div>
          <h4>You're all caught up</h4>
          <p>No outstanding shop debt right now.</p>
        </div>
      `;
    }
  } else {
    shopsList.innerHTML = filteredShops.map((shop) => {
      const balance = shopBalancesMap[shop.id] || 0;
      return `
        <div class="shop-card" data-action="open-shop" data-shop-id="${escapeHTML(shop.id)}">
          <div class="shop-info">
            <h3>${escapeHTML(shop.name)}</h3>
            <p>${escapeHTML(shop.address || 'No address specified')}</p>
          </div>
          <div class="shop-balance">
            <div class="amount ${balance === 0 ? 'zero-amount' : ''}">${formatCurrency(balance)}</div>
            <div class="label-sub">${balance === 0 ? 'Settled' : 'Owed'}</div>
          </div>
        </div>
      `;
    }).join('');
  }
}

async function renderShopDetail(shopId) {
  currentShopId = shopId;
  const shop = await getShopById(shopId);
  if (!shop) {
    await renderDashboard();
    return;
  }

  document.getElementById('dashboardView').classList.add('hidden');
  document.getElementById('shopDetailView').classList.remove('hidden');

  document.getElementById('detailShopName').textContent = shop.name;
  document.getElementById('detailShopAddress').textContent = shop.address || 'No address specified';

  const notesContainer = document.getElementById('detailNotesContainer');
  const notesText = document.getElementById('detailShopNotes');
  if (shop.notes && shop.notes.trim()) {
    notesText.textContent = shop.notes;
    notesContainer.classList.remove('hidden');
  } else {
    notesContainer.classList.add('hidden');
  }

  const balance = await calculateShopBalance(shopId);
  const balanceElem = document.getElementById('detailShopBalance');
  balanceElem.textContent = formatCurrency(balance);
  if (balance === 0) {
    balanceElem.classList.add('zero');
  } else {
    balanceElem.classList.remove('zero');
  }

  const allTxs = await getTransactionsByShopId(shopId);
  allTxs.sort((a, b) => b.createdAt - a.createdAt);

  let filteredTxs = allTxs;
  if (currentTxFilter === 'DEBT') {
    filteredTxs = allTxs.filter((t) => t.type === 'DEBT');
  } else if (currentTxFilter === 'PAYMENT') {
    filteredTxs = allTxs.filter((t) => t.type === 'PAYMENT');
  }

  const txListElem = document.getElementById('transactionList');
  if (filteredTxs.length === 0) {
    txListElem.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">📋</div>
        <h4>No transactions yet</h4>
        <p>Add a debt or record a payment to see transaction history.</p>
      </div>
    `;
  } else {
    txListElem.innerHTML = filteredTxs.map((tx) => {
      const isDebt = tx.type === 'DEBT';
      const sign = isDebt ? '+' : '−';
      const typeLabel = isDebt ? 'Debt Added' : 'Payment';
      return `
        <div class="transaction-card">
          <div class="tx-info">
            <div class="tx-icon ${isDebt ? 'debt' : 'payment'}">${isDebt ? '+' : '✓'}</div>
            <div class="tx-details">
              <div class="tx-type">${typeLabel}</div>
              <div class="tx-date">${formatDate(tx.createdAt)}, ${formatTime(tx.createdAt)}</div>
            </div>
          </div>
          <div class="tx-right">
            <div class="tx-amount ${isDebt ? 'debt' : 'payment'}">${sign} ${formatCurrency(tx.amount)}</div>
            <div class="tx-actions">
              <button type="button" class="btn-icon-only" data-action="edit-tx" data-tx-id="${escapeHTML(tx.id)}" title="Edit">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
                  <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
                </svg>
              </button>
              <button type="button" class="btn-icon-only" data-action="delete-tx" data-tx-id="${escapeHTML(tx.id)}" title="Delete" style="color: #DC2626;">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="3 6 5 6 21 6"></polyline>
                  <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                </svg>
              </button>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }
}

function openAddShopModal() {
  document.getElementById('shopModalTitle').textContent = 'Add New Shop';
  document.getElementById('shopFormId').value = '';
  document.getElementById('shopNameInput').value = '';
  document.getElementById('shopAddressInput').value = '';
  document.getElementById('shopNotesInput').value = '';
  document.getElementById('shopNameError').classList.remove('visible');
  document.getElementById('shopModal').classList.remove('hidden');
}

function openEditShopModal(shop) {
  document.getElementById('shopModalTitle').textContent = 'Edit Shop';
  document.getElementById('shopFormId').value = shop.id;
  document.getElementById('shopNameInput').value = shop.name;
  document.getElementById('shopAddressInput').value = shop.address || '';
  document.getElementById('shopNotesInput').value = shop.notes || '';
  document.getElementById('shopNameError').classList.remove('visible');
  document.getElementById('shopModal').classList.remove('hidden');
}

function openAddDebtModal() {
  document.getElementById('debtAmountInput').value = '';
  document.getElementById('debtAmountError').classList.remove('visible');
  document.getElementById('addDebtModal').classList.remove('hidden');
}

function openAddPaymentModal() {
  document.getElementById('paymentAmountInput').value = '';
  document.getElementById('paymentAmountError').classList.remove('visible');
  document.getElementById('addPaymentModal').classList.remove('hidden');
}

function openEditTxModal(tx) {
  document.getElementById('editTxId').value = tx.id;
  document.getElementById('editTxAmountInput').value = tx.amount;
  document.getElementById('editTxAmountError').classList.remove('visible');
  document.getElementById('editTxModalTitle').textContent = `Edit ${tx.type === 'DEBT' ? 'Debt' : 'Payment'}`;
  document.getElementById('editTransactionModal').classList.remove('hidden');
}

function closeAllModals() {
  document.querySelectorAll('.modal-overlay').forEach((m) => m.classList.add('hidden'));
}

function showConfirmModal(title, message, onConfirm) {
  document.getElementById('confirmModalTitle').textContent = title;
  document.getElementById('confirmModalMessage').textContent = message;
  document.getElementById('confirmCancelBtn').classList.remove('hidden');
  const actionBtn = document.getElementById('confirmActionBtn');
  actionBtn.textContent = 'Confirm';
  actionBtn.className = 'btn btn-danger';
  onConfirmCallback = onConfirm;
  document.getElementById('confirmModal').classList.remove('hidden');
}

function showNoticeModal(title, message) {
  document.getElementById('confirmModalTitle').textContent = title;
  document.getElementById('confirmModalMessage').textContent = message;
  document.getElementById('confirmCancelBtn').classList.add('hidden');
  const actionBtn = document.getElementById('confirmActionBtn');
  actionBtn.textContent = 'OK';
  actionBtn.className = 'btn btn-primary';
  onConfirmCallback = null;
  document.getElementById('confirmModal').classList.remove('hidden');
}

async function handleDeleteTransactionClick(txId) {
  if (!currentShopId) return;
  const activeTxs = await getTransactionsByShopId(currentShopId);
  const targetTx = activeTxs.find((t) => t.id === txId);
  if (!targetTx) return;

  const validation = validateDeleteTransaction(targetTx, activeTxs);
  if (!validation.valid) {
    showNoticeModal('Cannot Delete Debt', validation.error);
    return;
  }

  showConfirmModal(
    'Delete Transaction',
    "Delete this transaction? This will change the shop's current balance.",
    async () => {
      await softDeleteTransaction(txId);
      if (currentShopId) await renderShopDetail(currentShopId);
    }
  );
}

async function handleDeleteShopClick() {
  if (!currentShopId) return;
  const shop = await getShopById(currentShopId);
  if (!shop) return;

  showConfirmModal(
    'Delete Shop',
    `Delete "${shop.name}" and its transaction history? It will be removed from your active ledger.`,
    async () => {
      await softDeleteShop(shop.id);
      await renderDashboard();
    }
  );
}

function setupEventListeners() {
  document.getElementById('brandLink').addEventListener('click', (e) => {
    e.preventDefault();
    renderDashboard();
  });

  document.getElementById('backToDashboardBtn').addEventListener('click', () => {
    renderDashboard();
  });

  document.getElementById('openAddShopHeaderBtn').addEventListener('click', () => {
    openAddShopModal();
  });

  document.getElementById('searchInput').addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderDashboard();
  });

  document.getElementById('editShopBtn').addEventListener('click', async () => {
    if (currentShopId) {
      const shop = await getShopById(currentShopId);
      if (shop) openEditShopModal(shop);
    }
  });

  document.getElementById('deleteShopBtn').addEventListener('click', () => {
    handleDeleteShopClick();
  });

  const handleDashboardListClick = (e) => {
    const addBtn = e.target.closest('[data-action="add-shop"]');
    if (addBtn) {
      openAddShopModal();
      return;
    }
    const shopCard = e.target.closest('[data-action="open-shop"]');
    if (shopCard) {
      const shopId = shopCard.getAttribute('data-shop-id');
      if (shopId) renderShopDetail(shopId);
    }
  };

  document.getElementById('paidTodayList').addEventListener('click', handleDashboardListClick);
  document.getElementById('shopsList').addEventListener('click', handleDashboardListClick);

  document.getElementById('transactionList').addEventListener('click', async (e) => {
    const editBtn = e.target.closest('[data-action="edit-tx"]');
    if (editBtn && currentShopId) {
      const txId = editBtn.getAttribute('data-tx-id');
      const txs = await getTransactionsByShopId(currentShopId);
      const tx = txs.find((t) => t.id === txId);
      if (tx) openEditTxModal(tx);
      return;
    }

    const deleteBtn = e.target.closest('[data-action="delete-tx"]');
    if (deleteBtn) {
      const txId = deleteBtn.getAttribute('data-tx-id');
      if (txId) await handleDeleteTransactionClick(txId);
    }
  });

  document.getElementById('shopForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('shopFormId').value;
    const name = document.getElementById('shopNameInput').value.trim();
    const address = document.getElementById('shopAddressInput').value.trim();
    const notes = document.getElementById('shopNotesInput').value.trim();

    if (!name) {
      document.getElementById('shopNameError').classList.add('visible');
      return;
    }

    const savedShop = await saveShop({
      id: id || null,
      name,
      address,
      notes
    });

    closeAllModals();
    await renderShopDetail(savedShop.id);
  });

  document.getElementById('openAddDebtBtn').addEventListener('click', () => {
    openAddDebtModal();
  });

  document.getElementById('openAddPaymentBtn').addEventListener('click', () => {
    openAddPaymentModal();
  });

  document.getElementById('addDebtForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const amount = Number(document.getElementById('debtAmountInput').value);

    if (!Number.isFinite(amount) || amount <= 0) {
      document.getElementById('debtAmountError').textContent = 'Please enter a valid amount greater than 0.';
      document.getElementById('debtAmountError').classList.add('visible');
      return;
    }

    await saveTransaction({
      shopId: currentShopId,
      type: 'DEBT',
      amount
    });

    closeAllModals();
    await renderShopDetail(currentShopId);
  });

  document.getElementById('addPaymentForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const amount = Number(document.getElementById('paymentAmountInput').value);
    const currentBalance = await calculateShopBalance(currentShopId);
    const validation = validateNewPayment(amount, currentBalance);

    if (!validation.valid) {
      document.getElementById('paymentAmountError').textContent = validation.error;
      document.getElementById('paymentAmountError').classList.add('visible');
      return;
    }

    await saveTransaction({
      shopId: currentShopId,
      type: 'PAYMENT',
      amount
    });

    closeAllModals();
    await renderShopDetail(currentShopId);
  });

  document.getElementById('editTransactionForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const txId = document.getElementById('editTxId').value;
    const newAmount = Number(document.getElementById('editTxAmountInput').value);

    const activeTxs = await getTransactionsByShopId(currentShopId);
    const targetTx = activeTxs.find((t) => t.id === txId);
    if (!targetTx) return;

    const validation = validateEditTransaction(targetTx, newAmount, activeTxs);
    if (!validation.valid) {
      document.getElementById('editTxAmountError').textContent = validation.error;
      document.getElementById('editTxAmountError').classList.add('visible');
      return;
    }

    await saveTransaction({
      id: txId,
      amount: newAmount
    });

    closeAllModals();
    await renderShopDetail(currentShopId);
  });

  document.getElementById('confirmActionBtn').addEventListener('click', async () => {
    const callback = onConfirmCallback;
    onConfirmCallback = null;
    if (callback) {
      await callback();
    }
    closeAllModals();
  });

  document.querySelectorAll('.filter-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const clickedBtn = e.target.closest('.filter-btn');
      if (!clickedBtn) return;
      document.querySelectorAll('.filter-btn').forEach((b) => b.classList.remove('active'));
      clickedBtn.classList.add('active');
      currentTxFilter = clickedBtn.getAttribute('data-filter');
      if (currentShopId) renderShopDetail(currentShopId);
    });
  });

  document.querySelectorAll('.closeModalBtn').forEach((btn) => {
    btn.addEventListener('click', closeAllModals);
  });
}

window.addEventListener('DOMContentLoaded', async () => {
  try {
    await initDB();
    setupEventListeners();
    await renderDashboard();
  } catch (err) {
    console.error('Failed to initialize SEPTER:', err);
  }
});
