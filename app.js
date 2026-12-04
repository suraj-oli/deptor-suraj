/**
 * Ram's Debt Tracker - Main Application Logic
 * Offline-first using IndexedDB with strict dynamic calculation model.
 */

// Global State
let db = null;
let currentShopId = null;
let currentTxFilter = 'ALL';
let searchQuery = '';
let onConfirmCallback = null;

// Database Configuration
const DB_NAME = 'RamsDebtTrackerDB';
const DB_VERSION = 1;
const STORE_SHOPS = 'shops';
const STORE_TRANSACTIONS = 'transactions';

// Utility Functions
function formatCurrency(amount) {
  const num = Math.round(Number(amount) || 0);
  return 'Rs. ' + num.toLocaleString('en-IN');
}

function formatDate(timestamp) {
  const date = new Date(timestamp);
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function formatTime(timestamp) {
  const date = new Date(timestamp);
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
}

function isToday(timestamp) {
  const date = new Date(timestamp);
  const today = new Date();
  return date.getDate() === today.getDate() &&
    date.getMonth() === today.getMonth() &&
    date.getFullYear() === today.getFullYear();
}

function generateId() {
  return Date.now().toString(36) + Math.random().toString(36).substring(2, 7);
}

// IndexedDB Initialization
function initDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const database = event.target.result;
      
      if (!database.objectStoreNames.contains(STORE_SHOPS)) {
        database.createObjectStore(STORE_SHOPS, { keyPath: 'id' });
      }
      
      if (!database.objectStoreNames.contains(STORE_TRANSACTIONS)) {
        const txStore = database.createObjectStore(STORE_TRANSACTIONS, { keyPath: 'id' });
        txStore.createIndex('shopId', 'shopId', { unique: false });
      }
    };

    request.onsuccess = (event) => {
      db = event.target.result;
      resolve(db);
    };

    request.onerror = (event) => {
      console.error('IndexedDB Error:', event.target.error);
      reject(event.target.error);
    };
  });
}

// Database Helper Methods
function getAllShops() {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_SHOPS], 'readonly');
    const store = transaction.objectStore(STORE_SHOPS);
    const request = store.getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = (e) => reject(e.target.error);
  });
}

function getShopById(id) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_SHOPS], 'readonly');
    const store = transaction.objectStore(STORE_SHOPS);
    const request = store.get(id);
    request.onsuccess = () => resolve(request.result);
    request.onerror = (e) => reject(e.target.error);
  });
}

function saveShop(shop) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_SHOPS], 'readwrite');
    const store = transaction.objectStore(STORE_SHOPS);
    const request = store.put(shop);
    request.onsuccess = () => resolve(request.result);
    request.onerror = (e) => reject(e.target.error);
  });
}

function getAllTransactions() {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_TRANSACTIONS], 'readonly');
    const store = transaction.objectStore(STORE_TRANSACTIONS);
    const request = store.getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = (e) => reject(e.target.error);
  });
}

function getTransactionsByShopId(shopId) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_TRANSACTIONS], 'readonly');
    const store = transaction.objectStore(STORE_TRANSACTIONS);
    const index = store.index('shopId');
    const request = index.getAll(shopId);
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = (e) => reject(e.target.error);
  });
}

function saveTransaction(tx) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_TRANSACTIONS], 'readwrite');
    const store = transaction.objectStore(STORE_TRANSACTIONS);
    const request = store.put(tx);
    request.onsuccess = () => resolve(request.result);
    request.onerror = (e) => reject(e.target.error);
  });
}

function deleteTransactionFromDB(id) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_TRANSACTIONS], 'readwrite');
    const store = transaction.objectStore(STORE_TRANSACTIONS);
    const request = store.delete(id);
    request.onsuccess = () => resolve();
    request.onerror = (e) => reject(e.target.error);
  });
}

// Calculation Engine (Source of Truth for Balances)
async function calculateShopBalance(shopId) {
  const txs = await getTransactionsByShopId(shopId);
  return txs.reduce((acc, tx) => {
    const amt = Number(tx.amount) || 0;
    if (tx.type === 'DEBT') return acc + amt;
    if (tx.type === 'PAYMENT') return acc - amt;
    return acc;
  }, 0);
}

// UI Render & Route Engine
async function renderDashboard() {
  document.getElementById('dashboardView').classList.remove('hidden');
  document.getElementById('shopDetailView').classList.add('hidden');
  currentShopId = null;

  const shops = await getAllShops();
  const transactions = await getAllTransactions();

  // Map balances dynamically to shops
  const shopBalancesMap = {};
  shops.forEach(s => shopBalancesMap[s.id] = 0);
  
  transactions.forEach(tx => {
    const amt = Number(tx.amount) || 0;
    if (shopBalancesMap[tx.shopId] !== undefined) {
      if (tx.type === 'DEBT') shopBalancesMap[tx.shopId] += amt;
      if (tx.type === 'PAYMENT') shopBalancesMap[tx.shopId] -= amt;
    }
  });

  // Calculate Summary Statistics
  let totalOutstanding = 0;
  let totalShopsOwing = 0;
  let totalCollectedToday = 0;
  const paidTodayShopsMap = {};

  shops.forEach(shop => {
    const balance = shopBalancesMap[shop.id] || 0;
    if (balance > 0) {
      totalOutstanding += balance;
      totalShopsOwing++;
    }
  });

  transactions.forEach(tx => {
    if (tx.type === 'PAYMENT' && isToday(tx.createdAt)) {
      const amt = Number(tx.amount) || 0;
      totalCollectedToday += amt;
      
      if (!paidTodayShopsMap[tx.shopId]) {
        paidTodayShopsMap[tx.shopId] = 0;
      }
      paidTodayShopsMap[tx.shopId] += amt;
    }
  });

  // Update Summary UI Cards
  document.getElementById('statTotalOutstanding').textContent = formatCurrency(totalOutstanding);
  document.getElementById('statTotalShops').textContent = `${totalShopsOwing} Shop${totalShopsOwing === 1 ? '' : 's'}`;
  document.getElementById('statCollectedToday').textContent = formatCurrency(totalCollectedToday);

  // Render "Paid Today" Section
  const paidTodaySection = document.getElementById('paidTodaySection');
  const paidTodayList = document.getElementById('paidTodayList');
  const paidTodayCount = document.getElementById('paidTodayCount');
  
  const paidTodayShopIds = Object.keys(paidTodayShopsMap);
  paidTodayCount.textContent = paidTodayShopIds.length;

  if (paidTodayShopIds.length > 0) {
    paidTodaySection.classList.remove('hidden');
    paidTodayList.innerHTML = paidTodayShopIds.map(shopId => {
      const shop = shops.find(s => s.id === shopId);
      const shopName = shop ? shop.name : 'Unknown Shop';
      const paidAmt = paidTodayShopsMap[shopId];
      return `
        <div class="shop-card" onclick="navigateToShop('${shopId}')">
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
  }

  // Filter Active Shops according to Search and Active Debt criteria
  const query = searchQuery.trim().toLowerCase();
  
  let filteredShops = shops.filter(shop => {
    const balance = shopBalancesMap[shop.id] || 0;
    
    // When searching, search ALL shops regardless of balance
    if (query.length > 0) {
      const nameMatch = shop.name.toLowerCase().includes(query);
      const addressMatch = (shop.address || '').toLowerCase().includes(query);
      return nameMatch || addressMatch;
    }
    
    // When not searching, only show active debt shops (balance > 0)
    return balance > 0;
  });

  // Sort: highest debt first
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

  if (shops.length === 0) {
    shopsList.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">🏪</div>
        <h4>No shops yet</h4>
        <p>Add your first shop to start tracking payments.</p>
        <button class="btn btn-primary" onclick="openAddShopModal()">+ Add Shop</button>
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
    shopsList.innerHTML = filteredShops.map(shop => {
      const balance = shopBalancesMap[shop.id] || 0;
      return `
        <div class="shop-card" onclick="navigateToShop('${shop.id}')">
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
    renderDashboard();
    return;
  }

  document.getElementById('dashboardView').classList.add('hidden');
  document.getElementById('shopDetailView').classList.remove('hidden');

  // Fill Shop Info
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

  // Calculate & Display Balance
  const balance = await calculateShopBalance(shopId);
  const balanceElem = document.getElementById('detailShopBalance');
  balanceElem.textContent = formatCurrency(balance);
  if (balance === 0) {
    balanceElem.classList.add('zero');
  } else {
    balanceElem.classList.remove('zero');
  }

  // Render Transactions
  const allTxs = await getTransactionsByShopId(shopId);
  
  // Sort newest first
  allTxs.sort((a, b) => b.createdAt - a.createdAt);

  let filteredTxs = allTxs;
  if (currentTxFilter === 'DEBT') {
    filteredTxs = allTxs.filter(t => t.type === 'DEBT');
  } else if (currentTxFilter === 'PAYMENT') {
    filteredTxs = allTxs.filter(t => t.type === 'PAYMENT');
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
    txListElem.innerHTML = filteredTxs.map(tx => {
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
              <button class="btn-icon-only" onclick="openEditTxModal('${tx.id}', '${tx.amount}', '${tx.type}')" title="Edit">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
                  <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
                </svg>
              </button>
              <button class="btn-icon-only" onclick="confirmDeleteTx('${tx.id}')" title="Delete" style="color: #DC2626;">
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

// Navigation Handlers
function navigateToShop(shopId) {
  renderShopDetail(shopId);
}

// Modals Management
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

function openEditTxModal(txId, amount, type) {
  document.getElementById('editTxId').value = txId;
  document.getElementById('editTxAmountInput').value = amount;
  document.getElementById('editTxAmountError').classList.remove('visible');
  document.getElementById('editTxModalTitle').textContent = `Edit ${type === 'DEBT' ? 'Debt' : 'Payment'}`;
  document.getElementById('editTransactionModal').classList.remove('hidden');
}

function closeModal(modalId) {
  document.getElementById(modalId).classList.add('hidden');
}

function closeAllModals() {
  document.querySelectorAll('.modal-overlay').forEach(m => m.classList.add('hidden'));
}

function showConfirmModal(title, message, onConfirm) {
  document.getElementById('confirmModalTitle').textContent = title;
  document.getElementById('confirmModalMessage').textContent = message;
  onConfirmCallback = onConfirm;
  document.getElementById('confirmModal').classList.remove('hidden');
}

function escapeHTML(str) {
  if (!str) return '';
  return str.replace(/[&<>'"]/g, 
    tag => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      "'": '&#39;',
      '"': '&quot;'
    }[tag] || tag)
  );
}

// Event Listeners Setup
function setupEventListeners() {
  // Navigation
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

  // Search Input
  document.getElementById('searchInput').addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderDashboard();
  });

  // Edit Shop Header Button
  document.getElementById('editShopBtn').addEventListener('click', async () => {
    if (currentShopId) {
      const shop = await getShopById(currentShopId);
      if (shop) openEditShopModal(shop);
    }
  });

  // Shop Form Submit (Create / Edit)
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

    const now = Date.now();
    let shop;

    if (id) {
      const existing = await getShopById(id);
      shop = {
        ...existing,
        name,
        address,
        notes,
        updatedAt: now
      };
    } else {
      shop = {
        id: generateId(),
        name,
        address,
        notes,
        createdAt: now,
        updatedAt: now
      };
    }

    await saveShop(shop);
    closeAllModals();

    if (id) {
      renderShopDetail(id);
    } else {
      renderShopDetail(shop.id);
    }
  });

  // Open Transaction Modals
  document.getElementById('openAddDebtBtn').addEventListener('click', () => {
    openAddDebtModal();
  });

  document.getElementById('openAddPaymentBtn').addEventListener('click', () => {
    openAddPaymentModal();
  });

  // Add Debt Form Submit
  document.getElementById('addDebtForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const amount = Number(document.getElementById('debtAmountInput').value);
    
    if (!amount || amount <= 0) {
      document.getElementById('debtAmountError').textContent = 'Please enter a valid amount greater than 0.';
      document.getElementById('debtAmountError').classList.add('visible');
      return;
    }

    const tx = {
      id: generateId(),
      shopId: currentShopId,
      type: 'DEBT',
      amount: amount,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };

    await saveTransaction(tx);
    closeAllModals();
    renderShopDetail(currentShopId);
  });

  // Add Payment Form Submit
  document.getElementById('addPaymentForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const amount = Number(document.getElementById('paymentAmountInput').value);
    
    if (!amount || amount <= 0) {
      document.getElementById('paymentAmountError').textContent = 'Please enter a valid amount greater than 0.';
      document.getElementById('paymentAmountError').classList.add('visible');
      return;
    }

    const currentBalance = await calculateShopBalance(currentShopId);
    if (amount > currentBalance) {
      document.getElementById('paymentAmountError').textContent = 'Payment cannot be greater than the current debt.';
      document.getElementById('paymentAmountError').classList.add('visible');
      return;
    }

    const tx = {
      id: generateId(),
      shopId: currentShopId,
      type: 'PAYMENT',
      amount: amount,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };

    await saveTransaction(tx);
    closeAllModals();
    renderShopDetail(currentShopId);
  });

  // Edit Transaction Form Submit
  document.getElementById('editTransactionForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const txId = document.getElementById('editTxId').value;
    const newAmount = Number(document.getElementById('editTxAmountInput').value);

    if (!newAmount || newAmount <= 0) {
      document.getElementById('editTxAmountError').textContent = 'Please enter a valid amount greater than 0.';
      document.getElementById('editTxAmountError').classList.add('visible');
      return;
    }

    const allTxs = await getTransactionsByShopId(currentShopId);
    const targetTx = allTxs.find(t => t.id === txId);
    
    if (!targetTx) return;

    // Validate if edit payment makes balance negative
    if (targetTx.type === 'PAYMENT') {
      const otherBalance = allTxs.reduce((acc, t) => {
        if (t.id === txId) return acc;
        return acc + (t.type === 'DEBT' ? t.amount : -t.amount);
      }, 0);

      if (newAmount > otherBalance) {
        document.getElementById('editTxAmountError').textContent = 'Payment cannot be greater than the current debt.';
        document.getElementById('editTxAmountError').classList.add('visible');
        return;
      }
    }

    targetTx.amount = newAmount;
    targetTx.updatedAt = Date.now();

    await saveTransaction(targetTx);
    closeAllModals();
    renderShopDetail(currentShopId);
  });

  // Confirmation Modal Action
  document.getElementById('confirmActionBtn').addEventListener('click', async () => {
    if (onConfirmCallback) {
      await onConfirmCallback();
      onConfirmCallback = null;
    }
    closeAllModals();
  });

  // Filter Buttons
  document.querySelectorAll('.filter-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
      e.target.classList.add('active');
      currentTxFilter = e.target.getAttribute('data-filter');
      if (currentShopId) renderShopDetail(currentShopId);
    });
  });

  // Generic Modal Close Handler
  document.querySelectorAll('.closeModalBtn').forEach(btn => {
    btn.addEventListener('click', closeAllModals);
  });
}

function confirmDeleteTx(txId) {
  showConfirmModal(
    'Delete Transaction',
    'Delete this transaction? This will change the shop\'s current balance.',
    async () => {
      await deleteTransactionFromDB(txId);
      if (currentShopId) renderShopDetail(currentShopId);
    }
  );
}

// App Initialization Entrypoint
window.addEventListener('DOMContentLoaded', async () => {
  try {
    await initDB();
    setupEventListeners();
    await renderDashboard();
  } catch (err) {
    console.error('Failed to initialize application:', err);
  }
});
