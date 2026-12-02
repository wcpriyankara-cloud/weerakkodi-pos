'use client';

// app/(dashboard)/customers/[id]/CustomerDetailClient.jsx · v4.5
// ✅ Accurate Thermal Slip Printing (පෙර ණය, ගෙවූ මුදල, නව ණය, ගෙවිය යුතු ශේෂය)
// ✅ PC Hard Disk IndexedDB (WeerakkodiPOS_DB) + Universal Single JSON File Sync
// ✅ Offline Create / Edit / Delete + Auto Cloud Sync (asia-south1) when Online
// ✅ Dynamic Query ID (?id=...) Resolution preventing Next.js Static Export 404

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useParams, useRouter } from 'next/navigation';
import localDb, { ensureDbOpen } from '@/lib/localDb';
import { db, auth } from '@/lib/firebase';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  deleteDoc,
  query,
  where,
  serverTimestamp,
} from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { useUserAuth } from '@/context/UserContext';
import {
  autoSaveSingleJsonDebounced,
  readAllRecordsFromSingleJson,
} from '@/lib/universalJsonStore';

// ═══════════════════════════════════════════════════════════════════════════
// HELPERS & SANITIZERS
// ═══════════════════════════════════════════════════════════════════════════
const toNum = (val) => {
  if (typeof val === 'number') return isNaN(val) || !isFinite(val) ? 0 : val;
  if (typeof val === 'string') {
    const cleaned = val.replace(/[^0-9.-]+/g, '');
    const parsed = parseFloat(cleaned);
    return isNaN(parsed) || !isFinite(parsed) ? 0 : parsed;
  }
  return 0;
};

const formatRs = (val) =>
  `Rs. ${toNum(val).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const sanitizeForLocalDb = (data) => {
  if (!data || typeof data !== 'object') return data;
  const clean = Array.isArray(data) ? [] : {};
  for (const [key, val] of Object.entries(data)) {
    if (val === undefined || typeof val === 'function' || typeof val === 'symbol') continue;
    if (val && typeof val === 'object') {
      if (typeof val.toDate === 'function') clean[key] = val.toDate().toISOString();
      else if (val.seconds !== undefined) clean[key] = new Date(val.seconds * 1000).toISOString();
      else if (val._seconds !== undefined) clean[key] = new Date(val._seconds * 1000).toISOString();
      else if (val instanceof Date) clean[key] = val.toISOString();
      else clean[key] = sanitizeForLocalDb(val);
    } else {
      clean[key] = val;
    }
  }
  return clean;
};

const normalizeTxnType = (rawType) => {
  const t = String(rawType || '').toLowerCase().trim();
  if (
    t === 'payment' ||
    t === 'paid' ||
    t === 'receipt' ||
    t === 'credit_payment' ||
    t === 'cash_in' ||
    t === 'මුදල් ලබා ගැනීම'
  ) {
    return 'payment';
  }
  return 'debt';
};

// ═══════════════════════════════════════════════════════════════════════════
// INSTANT THERMAL RECEIPT PRINTER (< 0.05s via Hidden Iframe)
// ═══════════════════════════════════════════════════════════════════════════
const printCustomerReceiptInstant = ({
  storeName = 'WEERAKKODI TRADERS',
  storeAddress = '',
  storePhone = '',
  receiptNo = '',
  date = '',
  time = '',
  customerName = '',
  customerPhone = '',
  type = 'payment', // 'payment' | 'debt'
  previousDebt = 0,
  transactionAmount = 0,
  newDebtBalance = 0,
  note = '',
  cashier = 'Admin',
}) => {
  if (typeof window === 'undefined') return;

  // Try loading custom store header from localStorage settings if available
  try {
    const savedSettings = JSON.parse(localStorage.getItem('pos_settings') || '{}');
    if (savedSettings.storeName || savedSettings.shopName) {
      storeName = savedSettings.storeName || savedSettings.shopName;
    }
    if (savedSettings.address || savedSettings.storeAddress) {
      storeAddress = savedSettings.address || savedSettings.storeAddress;
    }
    if (savedSettings.phone || savedSettings.storePhone) {
      storePhone = savedSettings.phone || savedSettings.storePhone;
    }
  } catch (e) {}

  const isPayment = normalizeTxnType(type) === 'payment';
  const prevBal = toNum(previousDebt);
  const amt = Math.abs(toNum(transactionAmount));
  const finalBal = toNum(newDebtBalance);

  // Explicit values for all 4 fields so receipt is 100% clear
  const paidAmt = isPayment ? amt : 0;
  const addedDebtAmt = isPayment ? 0 : amt;

  const htmlContent = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Receipt ${receiptNo}</title>
  <style>
    @page { margin: 0; size: 80mm auto; }
    * { box-sizing: border-box; }
    body {
      font-family: 'Segoe UI', Tahoma, Geneva, Verdana, monospace, sans-serif;
      width: 76mm;
      margin: 0 auto;
      padding: 6px 4px 12px 4px;
      color: #000;
      font-size: 12px;
      line-height: 1.35;
      background: #fff;
    }
    .center { text-align: center; }
    .shop-name { font-size: 16px; font-weight: 800; letter-spacing: 0.3px; margin-bottom: 2px; }
    .shop-sub { font-size: 11px; margin-bottom: 4px; }
    .doc-badge {
      display: inline-block;
      border: 1.5px solid #000;
      padding: 3px 10px;
      font-size: 12px;
      font-weight: 800;
      border-radius: 4px;
      margin: 4px 0;
    }
    .dashed { border-top: 1px dashed #000; margin: 6px 0; }
    .solid { border-top: 2px solid #000; margin: 6px 0; }
    .row {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      margin: 3px 0;
    }
    .row .lbl { font-size: 12px; }
    .row .val { font-size: 12px; font-weight: 700; text-align: right; }
    .summary-box {
      border: 1px solid #000;
      border-radius: 4px;
      padding: 6px;
      margin: 6px 0;
    }
    .summary-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin: 4px 0;
      font-size: 12.5px;
    }
    .summary-row.highlight {
      font-size: 13.5px;
      font-weight: 800;
      border-top: 1px dashed #000;
      border-bottom: 1px dashed #000;
      padding: 4px 0;
    }
    .summary-row.final {
      font-size: 14.5px;
      font-weight: 900;
      padding-top: 4px;
    }
    .footer {
      text-align: center;
      font-size: 10.5px;
      margin-top: 10px;
    }
  </style>
</head>
<body>
  <div class="center">
    <div class="shop-name">${storeName}</div>
    ${storeAddress ? `<div class="shop-sub">${storeAddress}</div>` : ''}
    ${storePhone ? `<div class="shop-sub">Tel: ${storePhone}</div>` : ''}
    <div class="doc-badge">
      ${isPayment ? 'මුදල් ලබා ගැනීමේ රිසිට්පත (PAYMENT RECEIPT)' : 'ණය එකතු කිරීමේ බිල්පත (DEBT VOUCHER)'}
    </div>
  </div>

  <div class="dashed"></div>

  <div class="row">
    <span class="lbl">රිසිට් අංකය:</span>
    <span class="val">${receiptNo}</span>
  </div>
  <div class="row">
    <span class="lbl">දිනය / වේලාව:</span>
    <span class="val">${date} ${time}</span>
  </div>
  <div class="row">
    <span class="lbl">පාරිභෝගිකයා:</span>
    <span class="val">${customerName || 'Customer'}</span>
  </div>
  ${customerPhone ? `<div class="row"><span class="lbl">දුරකථන:</span><span class="val">${customerPhone}</span></div>` : ''}
  ${note ? `<div class="row"><span class="lbl">විස්තරය:</span><span class="val">${note}</span></div>` : ''}

  <div class="summary-box">
    <div class="summary-row">
      <span>පෙර ණය (Previous Debt):</span>
      <strong>${formatRs(prevBal)}</strong>
    </div>

    ${
      isPayment
        ? `
    <div class="summary-row">
      <span>නව ණය (Added Debt):</span>
      <strong>${formatRs(0)}</strong>
    </div>
    <div class="summary-row highlight">
      <span>ගෙවූ මුදල (Paid Amount):</span>
      <strong>(-) ${formatRs(paidAmt)}</strong>
    </div>
    `
        : `
    <div class="summary-row highlight">
      <span>නව ණය (Added Debt):</span>
      <strong>(+) ${formatRs(addedDebtAmt)}</strong>
    </div>
    <div class="summary-row">
      <span>ගෙවූ මුදල (Paid Amount):</span>
      <strong>${formatRs(0)}</strong>
    </div>
    `
    }

    <div class="summary-row final">
      <span>ගෙවිය යුතු ශේෂය (Balance):</span>
      <span>${formatRs(finalBal)}</span>
    </div>
  </div>

  <div class="solid"></div>

  <div class="footer">
    <div>නිකුත් කළේ: ${cashier}</div>
    <div style="margin-top:3px; font-weight:700;">ස්තූතියි! නැවත පැමිණෙන්න.</div>
  </div>
</body>
</html>`;

  try {
    let iframe = document.getElementById('__pos_instant_print_iframe__');
    if (iframe) document.body.removeChild(iframe);

    iframe = document.createElement('iframe');
    iframe.id = '__pos_instant_print_iframe__';
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    const docWin = iframe.contentWindow || iframe.contentDocument;
    const printDoc = docWin.document || docWin;
    printDoc.open();
    printDoc.write(htmlContent);
    printDoc.close();

    setTimeout(() => {
      try {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
      } catch (err) {
        const w = window.open('', '_blank', 'width=360,height=600');
        if (w) {
          w.document.open();
          w.document.write(htmlContent);
          w.document.close();
          w.focus();
          w.print();
          setTimeout(() => w.close(), 500);
        }
      }
    }, 40);
  } catch (e) {
    console.error('Print error:', e);
  }
};

// ═══════════════════════════════════════════════════════════════════════════
// MAIN COMPONENT
// ═══════════════════════════════════════════════════════════════════════════
export default function CustomerDetailClient({ id: propId, initialCustomer = null }) {
  const routeParams = useParams();
  const router = useRouter();
  const { user: contextUser } = useUserAuth();
  const [fbUser, setFbUser] = useState(null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => setFbUser(u));
    return () => unsub();
  }, []);

  const currentUser = contextUser || fbUser || auth?.currentUser || null;
  const cleanUid = String(
    currentUser?.uid || currentUser?.id || currentUser?.activeUid || ''
  ).trim();

  // Resolve Customer ID from ?id= query param or route param
  const [customerId, setCustomerId] = useState('');

  const resolveActualCustomerId = useCallback(() => {
    if (typeof window !== 'undefined') {
      const sp = new URLSearchParams(window.location.search);
      const qId = sp.get('id') || sp.get('customerId') || sp.get('cid');
      if (qId && qId.trim()) return qId.trim();
    }
    const raw = String(
      propId || routeParams?.id || initialCustomer?.id || initialCustomer?.customerId || ''
    ).trim();
    const dummyWords = ['view', 'detail', 'preview', 'default', '1', '[id]', 'undefined', 'null'];
    if (raw && !dummyWords.includes(raw)) return raw;
    return '';
  }, [propId, routeParams, initialCustomer]);

  useEffect(() => {
    setCustomerId(resolveActualCustomerId());
  }, [resolveActualCustomerId]);

  // State
  const [customer, setCustomer] = useState(initialCustomer || null);
  const [transactions, setTransactions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [syncingCloud, setSyncingCloud] = useState(false);
  const [sourceStats, setSourceStats] = useState({
    indexedDb: 0,
    singleJson: 0,
    cloud: 0,
  });

  // Transaction Modal / Form State
  const [showModal, setShowModal] = useState(false);
  const [txnType, setTxnType] = useState('payment'); // 'payment' | 'debt'
  const [amountInput, setAmountInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [dateInput, setDateInput] = useState(() => new Date().toISOString().slice(0, 10));
  const [timeInput, setTimeInput] = useState(() => {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  });
  const [editingTxn, setEditingTxn] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterType, setFilterType] = useState('all');

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Online / Offline listeners
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // ═════════════════════════════════════════════════════════════════════════
  // CHRONOLOGICAL LEDGER & RUNNING BALANCE ENGINE
  // Calculates exact previousBalance, amount, and newCustomerBalance for EVERY row
  // ═════════════════════════════════════════════════════════════════════════
  const ledgerSummary = useMemo(() => {
    // Sort oldest -> newest to compute exact running balance
    const sortedAsc = [...transactions].sort((a, b) => {
      const tA = Number(a.timestamp || new Date(`${a.date || '2000-01-01'}T${a.time || '00:00'}`).getTime() || 0);
      const tB = Number(b.timestamp || new Date(`${b.date || '2000-01-01'}T${b.time || '00:00'}`).getTime() || 0);
      return tA - tB;
    });

    // Check if customer had an initial opening balance before any transactions
    let runningDebt = 0;
    if (sortedAsc.length > 0 && sortedAsc[0].previousBalance !== undefined) {
      runningDebt = toNum(sortedAsc[0].previousBalance);
    } else if (sortedAsc.length === 0 && customer) {
      runningDebt = toNum(
        customer.balance ?? customer.creditBalance ?? customer.totalDebt ?? customer.loanAmount ?? 0
      );
    }

    let totalDebtAdded = 0;
    let totalPaid = 0;

    const enrichedAsc = sortedAsc.map((txn) => {
      const normType = normalizeTxnType(txn.type);
      const amt = Math.abs(toNum(txn.amount));
      const prevBal = runningDebt;
      const newBal = normType === 'payment' ? prevBal - amt : prevBal + amt;
      runningDebt = newBal;

      if (normType === 'payment') totalPaid += amt;
      else totalDebtAdded += amt;

      return {
        ...txn,
        type: normType,
        amount: amt,
        computedPrevBalance: prevBal,
        computedNewBalance: newBal,
        computedPaidAmount: normType === 'payment' ? amt : 0,
        computedDebtAmount: normType === 'debt' ? amt : 0,
      };
    });

    // If customer has a stored balance and there are no transactions yet, use stored balance
    const currentDebtBalance =
      enrichedAsc.length > 0
        ? runningDebt
        : toNum(
            customer?.balance ??
              customer?.creditBalance ??
              customer?.totalDebt ??
              customer?.loanAmount ??
              0
          );

    // Return newest-first for UI display
    const enrichedDesc = [...enrichedAsc].reverse();

    return {
      rows: enrichedDesc,
      currentDebtBalance,
      totalDebtAdded,
      totalPaid,
    };
  }, [transactions, customer]);

  // ═════════════════════════════════════════════════════════════════════════
  // LOAD DATA FROM ALL 3 SOURCES (INDEXEDDB + SINGLE JSON + FIREBASE CLOUD)
  // ═════════════════════════════════════════════════════════════════════════
  const loadCustomerAndTransactions = useCallback(async () => {
    const cid = customerId || resolveActualCustomerId();
    if (!cid) {
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const database = await ensureDbOpen();
      let foundCustomer = null;
      const txnMap = new Map();
      let localCount = 0;
      let jsonCount = 0;
      let cloudCount = 0;

      // 1. Read from PC Hard Disk IndexedDB (WeerakkodiPOS_DB)
      if (database) {
        if (database.customers) {
          foundCustomer =
            (await database.customers.get(cid)) ||
            (await database.customers.where('id').equals(cid).first());
        }

        const localTxnTables = ['customerTransactions', 'customer_transactions', 'transactions'];
        for (const tblName of localTxnTables) {
          if (database[tblName]) {
            try {
              const allRows = await database[tblName].toArray();
              const matching = allRows.filter(
                (r) =>
                  r &&
                  String(r.customerId || r.customer?.id || '') === String(cid) &&
                  (!cleanUid || !r.uid || String(r.uid || r.userId || '').trim() === cleanUid)
              );
              matching.forEach((m) => {
                const key = String(m.id || m.docId);
                txnMap.set(key, sanitizeForLocalDb(m));
              });
            } catch (e) {}
          }
        }
        localCount = txnMap.size;
      }

      // 2. Read from Universal Single JSON File (Offline Hard Disk Backup)
      if (cleanUid) {
        try {
          const singleJson = await readAllRecordsFromSingleJson(cleanUid);
          if (singleJson?.data) {
            if (!foundCustomer && Array.isArray(singleJson.data.customers)) {
              foundCustomer = singleJson.data.customers.find(
                (c) => String(c.id || c.docId) === String(cid)
              );
            }
            const jsonTxns = Array.isArray(singleJson.data.customerTransactions)
              ? singleJson.data.customerTransactions.filter(
                  (t) => String(t.customerId || '') === String(cid)
                )
              : [];
            jsonCount = jsonTxns.length;
            jsonTxns.forEach((jt) => {
              const key = String(jt.id || jt.docId);
              if (!txnMap.has(key)) {
                txnMap.set(key, sanitizeForLocalDb(jt));
              }
            });
          }
        } catch (e) {}
      }

      // 3. Read from Firebase Cloud Firestore if Online
      if (typeof navigator !== 'undefined' && navigator.onLine && db) {
        try {
          const custRef = doc(db, 'customers', cid);
          const custSnap = await getDoc(custRef);
          if (custSnap.exists()) {
            const cloudCust = sanitizeForLocalDb({ id: custSnap.id, ...custSnap.data() });
            foundCustomer = { ...(foundCustomer || {}), ...cloudCust };
            if (database?.customers) {
              try {
                await database.customers.put({
                  ...foundCustomer,
                  uid: cleanUid || foundCustomer.uid,
                  userId: cleanUid || foundCustomer.userId,
                  synced: 1,
                });
              } catch (e) {}
            }
          }

          const cloudTxnIds = new Set();
          const cloudCols = ['customer_transactions', 'customerTransactions', 'transactions'];
          for (const colName of cloudCols) {
            try {
              const qCust = query(collection(db, colName), where('customerId', '==', cid));
              const snap = await getDocs(qCust);
              snap.docs.forEach((d) => {
                const raw = d.data();
                if (!cleanUid || !raw.uid || String(raw.uid || raw.userId) === cleanUid) {
                  const item = sanitizeForLocalDb({
                    ...raw,
                    id: String(raw.id || d.id),
                    docId: d.id,
                    customerId: cid,
                    synced: 1,
                  });
                  cloudTxnIds.add(item.id);
                  const existing = txnMap.get(item.id);
                  if (!existing || existing.synced !== 0) {
                    txnMap.set(item.id, item);
                  }
                }
              });
            } catch (e) {}
          }

          // Check subcollection customers/{cid}/transactions
          try {
            const subSnap = await getDocs(collection(db, 'customers', cid, 'transactions'));
            subSnap.docs.forEach((d) => {
              const raw = d.data();
              const item = sanitizeForLocalDb({
                ...raw,
                id: String(raw.id || d.id),
                docId: d.id,
                customerId: cid,
                synced: 1,
              });
              cloudTxnIds.add(item.id);
              const existing = txnMap.get(item.id);
              if (!existing || existing.synced !== 0) {
                txnMap.set(item.id, item);
              }
            });
          } catch (e) {}

          cloudCount = cloudTxnIds.size;
        } catch (cloudErr) {
          console.warn('Cloud fetch note:', cloudErr?.message);
        }
      }

      const mergedTxns = Array.from(txnMap.values());

      // Save merged transactions back to local IndexedDB tables
      if (database && mergedTxns.length > 0) {
        for (const tblName of ['customerTransactions', 'customer_transactions', 'transactions']) {
          if (database[tblName]) {
            try {
              await database[tblName].bulkPut(mergedTxns);
            } catch (e) {}
          }
        }
        localCount = mergedTxns.length;
      }

      if (isMountedRef.current) {
        if (foundCustomer) setCustomer(foundCustomer);
        setTransactions(mergedTxns);
        setSourceStats({
          indexedDb: localCount,
          singleJson: jsonCount || localCount,
          cloud: cloudCount,
        });
      }
    } catch (err) {
      console.error('Error loading customer ledger:', err);
    } finally {
      if (isMountedRef.current) setLoading(false);
    }
  }, [customerId, resolveActualCustomerId, cleanUid]);

  useEffect(() => {
    loadCustomerAndTransactions();
  }, [loadCustomerAndTransactions]);

  // ═════════════════════════════════════════════════════════════════════════
  // AUTO-SYNC PENDING OFFLINE TRANSACTIONS TO CLOUD WHEN ONLINE
  // ═════════════════════════════════════════════════════════════════════════
  const syncPendingOfflineTransactions = useCallback(async () => {
    if (!isOnline || !db || !cleanUid || !customerId) return;
    const unsyncedList = transactions.filter((t) => t.synced === 0 || t._synced === false);
    if (unsyncedList.length === 0) return;

    setSyncingCloud(true);
    try {
      const database = await ensureDbOpen();
      for (const txn of unsyncedList) {
        const syncedTxn = {
          ...txn,
          uid: cleanUid,
          userId: cleanUid,
          synced: 1,
          _synced: true,
        };
        await setDoc(doc(db, 'customer_transactions', txn.id), syncedTxn, { merge: true });
        await setDoc(doc(db, 'transactions', txn.id), syncedTxn, { merge: true });
        await setDoc(doc(db, 'customers', customerId, 'transactions', txn.id), syncedTxn, {
          merge: true,
        });

        for (const tblName of ['customerTransactions', 'customer_transactions', 'transactions']) {
          if (database?.[tblName]) {
            try {
              await database[tblName].put(syncedTxn);
            } catch (e) {}
          }
        }
      }

      // Sync customer balance to cloud
      if (customer) {
        await setDoc(
          doc(db, 'customers', customerId),
          {
            ...sanitizeForLocalDb(customer),
            balance: ledgerSummary.currentDebtBalance,
            creditBalance: ledgerSummary.currentDebtBalance,
            totalDebt: ledgerSummary.currentDebtBalance,
            uid: cleanUid,
            userId: cleanUid,
            synced: 1,
          },
          { merge: true }
        );
      }

      autoSaveSingleJsonDebounced(cleanUid, currentUser?.email, 800);
      await loadCustomerAndTransactions();
    } catch (e) {
      console.warn('Auto-sync pending error:', e?.message);
    } finally {
      if (isMountedRef.current) setSyncingCloud(false);
    }
  }, [
    isOnline,
    cleanUid,
    customerId,
    transactions,
    customer,
    ledgerSummary.currentDebtBalance,
    currentUser?.email,
    loadCustomerAndTransactions,
  ]);

  useEffect(() => {
    if (isOnline) {
      syncPendingOfflineTransactions();
    }
  }, [isOnline, syncPendingOfflineTransactions]);

  // ═════════════════════════════════════════════════════════════════════════
  // LIVE MODAL PREVIEW CALCULATIONS
  // ═════════════════════════════════════════════════════════════════════════
  const liveModalPreview = useMemo(() => {
    const cleanInputAmt = Math.abs(toNum(amountInput));
    const normType = normalizeTxnType(txnType);

    // If editing an existing transaction, use its historical previous balance
    let basePrevDebt = ledgerSummary.currentDebtBalance;
    if (editingTxn) {
      const foundRow = ledgerSummary.rows.find((r) => r.id === editingTxn.id);
      if (foundRow) {
        basePrevDebt = toNum(foundRow.computedPrevBalance);
      } else {
        basePrevDebt = toNum(editingTxn.previousBalance ?? ledgerSummary.currentDebtBalance);
      }
    }

    const paidAmount = normType === 'payment' ? cleanInputAmt : 0;
    const addedDebtAmount = normType === 'debt' ? cleanInputAmt : 0;
    const newDebtBalance =
      normType === 'payment' ? basePrevDebt - cleanInputAmt : basePrevDebt + cleanInputAmt;

    return {
      previousDebt: basePrevDebt,
      paidAmount,
      addedDebtAmount,
      newDebtBalance,
      cleanInputAmt,
    };
  }, [amountInput, txnType, editingTxn, ledgerSummary]);

  // ═════════════════════════════════════════════════════════════════════════
  // OPEN MODAL FOR ADD / EDIT
  // ═════════════════════════════════════════════════════════════════════════
  const openNewTransactionModal = (type) => {
    const now = new Date();
    setEditingTxn(null);
    setTxnType(type);
    setAmountInput('');
    setNoteInput('');
    setDateInput(now.toISOString().slice(0, 10));
    setTimeInput(
      `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
    );
    setShowModal(true);
  };

  const openEditTransactionModal = (txnRow) => {
    setEditingTxn(txnRow);
    setTxnType(normalizeTxnType(txnRow.type));
    setAmountInput(String(Math.abs(toNum(txnRow.amount))));
    setNoteInput(txnRow.note || '');
    setDateInput(txnRow.date || new Date().toISOString().slice(0, 10));
    setTimeInput(txnRow.time || '12:00');
    setShowModal(true);
  };

  // ═════════════════════════════════════════════════════════════════════════
  // SAVE TRANSACTION (AND OPTIONALLY PRINT RECEIPT IMMEDIATELY)
  // ═════════════════════════════════════════════════════════════════════════
  const handleSaveTransaction = async (shouldPrint = true) => {
    const cleanAmt = Math.abs(toNum(amountInput));
    if (cleanAmt <= 0) {
      alert('කරුණාකර නිවැරදි මුදලක් ඇතුළත් කරන්න (Amount must be greater than 0).');
      return;
    }

    const cid = customerId || resolveActualCustomerId();
    if (!cid) {
      alert('පාරිභෝගිකයා හඳුනාගත නොහැක (Customer ID missing).');
      return;
    }

    setSubmitting(true);
    try {
      const now = new Date();
      const timestampMs = editingTxn?.timestamp || now.getTime();
      const txnId = editingTxn?.id || `ctxn_${now.getTime()}`;
      const receiptNo = editingTxn?.receiptNo || `RCP-${String(now.getTime()).slice(-6)}`;
      const normType = normalizeTxnType(txnType);

      // Exact financial calculation before state mutation
      const prevDebt = toNum(liveModalPreview.previousDebt);
      const newDebt =
        normType === 'payment' ? prevDebt - cleanAmt : prevDebt + cleanAmt;
      const paidAmt = normType === 'payment' ? cleanAmt : 0;
      const debtAmt = normType === 'debt' ? cleanAmt : 0;

      const defaultNote =
        normType === 'payment' ? 'මුදල් ලබා ගැනීම (Payment)' : 'ණය එකතු කිරීම (Credit/Debt)';

      const recordToSave = {
        id: txnId,
        docId: txnId,
        receiptNo,
        customerId: cid,
        customerName: customer?.name || 'Customer',
        type: normType,
        amount: cleanAmt,
        previousBalance: prevDebt,
        paidAmount: paidAmt,
        debtAmount: debtAmt,
        newCustomerBalance: newDebt,
        balance: newDebt,
        note: (noteInput || '').trim() || defaultNote,
        date: dateInput || now.toISOString().slice(0, 10),
        time:
          timeInput ||
          `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
        timestamp: timestampMs,
        createdAt: editingTxn?.createdAt || now.toISOString(),
        updatedAt: now.toISOString(),
        createdBy: currentUser?.email || cleanUid || 'Admin',
        source: 'manual',
        uid: cleanUid,
        userId: cleanUid,
        synced: isOnline ? 1 : 0,
        _synced: isOnline,
      };

      // 1. Trigger Instant Thermal Print (< 0.05s) BEFORE heavy async tasks
      if (shouldPrint) {
        printCustomerReceiptInstant({
          receiptNo,
          date: recordToSave.date,
          time: recordToSave.time,
          customerName: customer?.name || 'Customer',
          customerPhone: customer?.phone || customer?.mobile || '',
          type: normType,
          previousDebt: prevDebt,
          transactionAmount: cleanAmt,
          newDebtBalance: newDebt,
          note: recordToSave.note,
          cashier: currentUser?.email ? currentUser.email.split('@')[0] : 'Admin',
        });
      }

      // 2. Update Local State Immediately for Zero UI Lag
      let updatedList;
      if (editingTxn) {
        updatedList = transactions.map((t) => (t.id === txnId ? recordToSave : t));
      } else {
        updatedList = [recordToSave, ...transactions];
      }
      setTransactions(updatedList);

      // Compute final customer balance across all transactions
      const sortedTemp = [...updatedList].sort(
        (a, b) => Number(a.timestamp || 0) - Number(b.timestamp || 0)
      );
      let finalRunningBal =
        sortedTemp.length > 0 && sortedTemp[0].previousBalance !== undefined
          ? toNum(sortedTemp[0].previousBalance)
          : 0;
      for (const t of sortedTemp) {
        const a = Math.abs(toNum(t.amount));
        finalRunningBal =
          normalizeTxnType(t.type) === 'payment' ? finalRunningBal - a : finalRunningBal + a;
      }

      const updatedCustomer = {
        ...(customer || { id: cid, name: 'Customer' }),
        id: cid,
        balance: finalRunningBal,
        creditBalance: finalRunningBal,
        totalDebt: finalRunningBal,
        loanAmount: finalRunningBal,
        lastTransactionDate: recordToSave.date,
        updatedAt: now.toISOString(),
        uid: cleanUid,
        userId: cleanUid,
      };
      setCustomer(updatedCustomer);
      setShowModal(false);

      // 3. Save to PC Hard Disk IndexedDB (WeerakkodiPOS_DB)
      const database = await ensureDbOpen();
      if (database) {
        for (const tblName of ['customerTransactions', 'customer_transactions', 'transactions']) {
          if (database[tblName]) {
            try {
              await database[tblName].put(recordToSave);
            } catch (e) {}
          }
        }
        if (database.customers) {
          try {
            await database.customers.put(updatedCustomer);
          } catch (e) {}
        }
      }

      // 4. Save ALL App Records to Single Universal JSON File on Hard Disk
      try {
        autoSaveSingleJsonDebounced(cleanUid, currentUser?.email, 400);
      } catch (e) {}

      // 5. Save to Firebase Cloud Firestore if Online
      if (isOnline && db) {
        try {
          const cloudPayload = {
            ...recordToSave,
            synced: 1,
            _synced: true,
          };
          await setDoc(doc(db, 'customer_transactions', txnId), cloudPayload, { merge: true });
          await setDoc(doc(db, 'transactions', txnId), cloudPayload, { merge: true });
          await setDoc(doc(db, 'customers', cid, 'transactions', txnId), cloudPayload, {
            merge: true,
          });
          await setDoc(doc(db, 'customers', cid), updatedCustomer, { merge: true });
        } catch (cloudErr) {
          console.warn('Saved locally; cloud sync queued:', cloudErr?.message);
        }
      }

      setSourceStats((prev) => ({
        indexedDb: updatedList.length,
        singleJson: updatedList.length,
        cloud: isOnline ? updatedList.length : prev.cloud,
      }));
    } catch (err) {
      alert('ගනුදෙනුව සුරැකීමේ දෝෂයක්: ' + (err?.message || err));
    } finally {
      if (isMountedRef.current) setSubmitting(false);
    }
  };

  // ═════════════════════════════════════════════════════════════════════════
  // DELETE TRANSACTION
  // ═════════════════════════════════════════════════════════════════════════
  const handleDeleteTransaction = async (txnRow) => {
    if (
      !window.confirm(
        `⚠️ "${txnRow.note || txnRow.type}" (${formatRs(txnRow.amount)}) ගනුදෙනුව මකා දැමීමට ඔබට විශ්වාසද?`
      )
    ) {
      return;
    }

    const cid = customerId || resolveActualCustomerId();
    try {
      const remaining = transactions.filter((t) => t.id !== txnRow.id);
      setTransactions(remaining);

      // Recompute customer balance
      const sortedTemp = [...remaining].sort(
        (a, b) => Number(a.timestamp || 0) - Number(b.timestamp || 0)
      );
      let newRunning =
        sortedTemp.length > 0 && sortedTemp[0].previousBalance !== undefined
          ? toNum(sortedTemp[0].previousBalance)
          : 0;
      for (const t of sortedTemp) {
        const a = Math.abs(toNum(t.amount));
        newRunning =
          normalizeTxnType(t.type) === 'payment' ? newRunning - a : newRunning + a;
      }

      const updatedCustomer = {
        ...customer,
        balance: newRunning,
        creditBalance: newRunning,
        totalDebt: newRunning,
        loanAmount: newRunning,
      };
      setCustomer(updatedCustomer);

      const database = await ensureDbOpen();
      if (database) {
        for (const tblName of ['customerTransactions', 'customer_transactions', 'transactions']) {
          if (database[tblName]) {
            try {
              await database[tblName].delete(txnRow.id);
            } catch (e) {}
          }
        }
        if (database.customers && cid) {
          try {
            await database.customers.put(updatedCustomer);
          } catch (e) {}
        }
      }

      autoSaveSingleJsonDebounced(cleanUid, currentUser?.email, 400);

      if (isOnline && db && cid) {
        try {
          await deleteDoc(doc(db, 'customer_transactions', txnRow.id));
          await deleteDoc(doc(db, 'transactions', txnRow.id));
          await deleteDoc(doc(db, 'customers', cid, 'transactions', txnRow.id));
          await setDoc(doc(db, 'customers', cid), updatedCustomer, { merge: true });
        } catch (e) {}
      }
    } catch (err) {
      alert('මකා දැමීමේ දෝෂයක්: ' + (err?.message || err));
    }
  };

  // Filtered rows for display
  const filteredRows = useMemo(() => {
    return ledgerSummary.rows.filter((r) => {
      if (filterType !== 'all' && r.type !== filterType) return false;
      if (searchTerm.trim()) {
        const q = searchTerm.toLowerCase();
        const matchNote = String(r.note || '').toLowerCase().includes(q);
        const matchDate = String(r.date || '').toLowerCase().includes(q);
        const matchAmt = String(r.amount || '').includes(q);
        const matchRcp = String(r.receiptNo || r.id || '').toLowerCase().includes(q);
        return matchNote || matchDate || matchAmt || matchRcp;
      }
      return true;
    });
  }, [ledgerSummary.rows, filterType, searchTerm]);

  // ═════════════════════════════════════════════════════════════════════════
  // RENDER UI
  // ═════════════════════════════════════════════════════════════════════════
  return (
    <div style={{ padding: '20px', maxWidth: '1250px', margin: '0 auto', fontFamily: 'sans-serif' }}>
      {/* Top Bar */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
          marginBottom: '20px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <button
            onClick={() => router.back()}
            style={{
              padding: '8px 14px',
              background: '#1e293b',
              color: '#fff',
              border: 'none',
              borderRadius: '8px',
              cursor: 'pointer',
              fontWeight: '600',
            }}
          >
            ⬅ ආපසු (Back)
          </button>
          <div>
            <h1 style={{ margin: 0, fontSize: '22px', color: '#0f172a' }}>
              👤 {customer?.name || 'පාරිභෝගික ගිණුම (Customer Ledger)'}
            </h1>
            <div style={{ fontSize: '13px', color: '#64748b', marginTop: '2px' }}>
              📞 {customer?.phone || customer?.mobile || 'දුරකථන අංකයක් නැත'} | 📍{' '}
              {customer?.address || 'ලිපිනයක් නැත'} | ID: <code>{customerId}</code>
            </div>
          </div>
        </div>

        {/* 3-Source Status Badges */}
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <span
            style={{
              padding: '6px 10px',
              borderRadius: '20px',
              fontSize: '12px',
              fontWeight: '700',
              background: '#e0f2fe',
              color: '#0369a1',
            }}
          >
            💻 IndexedDB: {sourceStats.indexedDb}
          </span>
          <span
            style={{
              padding: '6px 10px',
              borderRadius: '20px',
              fontSize: '12px',
              fontWeight: '700',
              background: '#fef3c7',
              color: '#b45309',
            }}
          >
            📄 Single JSON: {sourceStats.singleJson}
          </span>
          <span
            style={{
              padding: '6px 10px',
              borderRadius: '20px',
              fontSize: '12px',
              fontWeight: '700',
              background: isOnline ? '#dcfce7' : '#fee2e2',
              color: isOnline ? '#15803d' : '#b91c1c',
            }}
          >
            {isOnline ? `☁️ Cloud Online (${sourceStats.cloud})` : '📴 Offline Mode'}
          </span>
          <button
            onClick={loadCustomerAndTransactions}
            style={{
              padding: '7px 12px',
              background: '#f1f5f9',
              border: '1px solid #cbd5e1',
              borderRadius: '8px',
              cursor: 'pointer',
              fontSize: '12px',
              fontWeight: '700',
            }}
          >
            🔄 Refresh
          </button>
        </div>
      </div>

      {/* Financial Summary Cards */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
          gap: '16px',
          marginBottom: '22px',
        }}
      >
        <div
          style={{
            background: 'linear-gradient(135deg, #dc2626 0%, #991b1b 100%)',
            color: '#fff',
            padding: '20px',
            borderRadius: '14px',
            boxShadow: '0 8px 20px rgba(220,38,38,0.2)',
          }}
        >
          <div style={{ fontSize: '13px', opacity: 0.9 }}>
            ගෙවිය යුතු මුළු ණය ශේෂය (Current Debt Balance)
          </div>
          <div style={{ fontSize: '28px', fontWeight: '800', marginTop: '6px' }}>
            {formatRs(ledgerSummary.currentDebtBalance)}
          </div>
        </div>

        <div
          style={{
            background: '#ffffff',
            border: '1px solid #e2e8f0',
            padding: '20px',
            borderRadius: '14px',
          }}
        >
          <div style={{ fontSize: '13px', color: '#64748b' }}>මුළු එකතු කළ ණය (Total Debt Added)</div>
          <div style={{ fontSize: '24px', fontWeight: '800', color: '#ea580c', marginTop: '6px' }}>
            {formatRs(ledgerSummary.totalDebtAdded)}
          </div>
        </div>

        <div
          style={{
            background: '#ffffff',
            border: '1px solid #e2e8f0',
            padding: '20px',
            borderRadius: '14px',
          }}
        >
          <div style={{ fontSize: '13px', color: '#64748b' }}>මුළු ගෙවූ මුදල (Total Paid Amount)</div>
          <div style={{ fontSize: '24px', fontWeight: '800', color: '#16a34a', marginTop: '6px' }}>
            {formatRs(ledgerSummary.totalPaid)}
          </div>
        </div>
      </div>

      {/* Primary Action Buttons */}
      <div
        style={{
          display: 'flex',
          gap: '14px',
          flexWrap: 'wrap',
          marginBottom: '22px',
        }}
      >
        <button
          onClick={() => openNewTransactionModal('payment')}
          style={{
            flex: '1 1 240px',
            padding: '16px 20px',
            background: '#16a34a',
            color: '#fff',
            border: 'none',
            borderRadius: '12px',
            fontSize: '16px',
            fontWeight: '800',
            cursor: 'pointer',
            boxShadow: '0 4px 12px rgba(22,163,74,0.25)',
          }}
        >
          💵 මුදල් ලබා ගැනීම (Receive Payment)
        </button>

        <button
          onClick={() => openNewTransactionModal('debt')}
          style={{
            flex: '1 1 240px',
            padding: '16px 20px',
            background: '#ea580c',
            color: '#fff',
            border: 'none',
            borderRadius: '12px',
            fontSize: '16px',
            fontWeight: '800',
            cursor: 'pointer',
            boxShadow: '0 4px 12px rgba(234,88,12,0.25)',
          }}
        >
          📝 ණය එකතු කිරීම (Add Debt / Loan)
        </button>
      </div>

      {/* Filter & Search Bar */}
      <div
        style={{
          background: '#fff',
          border: '1px solid #e2e8f0',
          borderRadius: '12px',
          padding: '14px',
          marginBottom: '16px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
        }}
      >
        <input
          type="text"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          placeholder="🔍 දිනය, රිසිට් අංකය, විස්තරය හෝ මුදල අනුව සොයන්න..."
          style={{
            flex: '1 1 280px',
            padding: '10px 14px',
            borderRadius: '8px',
            border: '1px solid #cbd5e1',
            fontSize: '14px',
          }}
        />
        <div style={{ display: 'flex', gap: '8px' }}>
          {[
            { key: 'all', label: 'සියල්ල (All)' },
            { key: 'payment', label: '💵 ගෙවීම් (Payments)' },
            { key: 'debt', label: '📝 ණය (Debts)' },
          ].map((btn) => (
            <button
              key={btn.key}
              onClick={() => setFilterType(btn.key)}
              style={{
                padding: '8px 14px',
                borderRadius: '8px',
                border: '1px solid #cbd5e1',
                background: filterType === btn.key ? '#1e293b' : '#f8fafc',
                color: filterType === btn.key ? '#fff' : '#334155',
                fontWeight: '700',
                fontSize: '13px',
                cursor: 'pointer',
              }}
            >
              {btn.label}
            </button>
          ))}
        </div>
      </div>

      {/* Transactions Ledger Table */}
      <div
        style={{
          background: '#fff',
          border: '1px solid #e2e8f0',
          borderRadius: '14px',
          overflow: 'hidden',
          boxShadow: '0 2px 8px rgba(0,0,0,0.04)',
        }}
      >
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13.5px' }}>
            <thead>
              <tr style={{ background: '#f8fafc', borderBottom: '2px solid #e2e8f0', textAlign: 'left' }}>
                <th style={{ padding: '12px 14px' }}>දිනය / වේලාව</th>
                <th style={{ padding: '12px 14px' }}>වර්ගය</th>
                <th style={{ padding: '12px 14px' }}>විස්තරය</th>
                <th style={{ padding: '12px 14px', textAlign: 'right' }}>පෙර ණය (Prev Debt)</th>
                <th style={{ padding: '12px 14px', textAlign: 'right' }}>නව ණය (+Debt)</th>
                <th style={{ padding: '12px 14px', textAlign: 'right' }}>ගෙවූ මුදල (-Paid)</th>
                <th style={{ padding: '12px 14px', textAlign: 'right' }}>ඉතිරි ශේෂය (Balance)</th>
                <th style={{ padding: '12px 14px', textAlign: 'center' }}>Sync</th>
                <th style={{ padding: '12px 14px', textAlign: 'center' }}>ක්‍රියා (Actions)</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={9} style={{ padding: '30px', textAlign: 'center', color: '#64748b' }}>
                    ⏳ දත්ත පූරණය වෙමින් පවතී...
                  </td>
                </tr>
              ) : filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={9} style={{ padding: '30px', textAlign: 'center', color: '#64748b' }}>
                    ගනුදෙනු වාර්තා කිසිවක් හමු නොවීය.
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => {
                  const isPay = row.type === 'payment';
                  return (
                    <tr key={row.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '12px 14px', whiteSpace: 'nowrap' }}>
                        <div style={{ fontWeight: '700', color: '#0f172a' }}>{row.date}</div>
                        <div style={{ fontSize: '11.5px', color: '#64748b' }}>{row.time}</div>
                      </td>
                      <td style={{ padding: '12px 14px' }}>
                        <span
                          style={{
                            padding: '4px 10px',
                            borderRadius: '6px',
                            fontSize: '12px',
                            fontWeight: '700',
                            background: isPay ? '#dcfce7' : '#ffedd5',
                            color: isPay ? '#15803d' : '#c2410c',
                          }}
                        >
                          {isPay ? '💵 මුදල් ගෙවීම' : '📝 ණය එකතු කිරීම'}
                        </span>
                      </td>
                      <td style={{ padding: '12px 14px', color: '#334155' }}>
                        <div>{row.note || '-'}</div>
                        <small style={{ color: '#94a3b8' }}>#{row.receiptNo || row.id.slice(-6)}</small>
                      </td>
                      <td style={{ padding: '12px 14px', textAlign: 'right', color: '#475569', fontWeight: '600' }}>
                        {formatRs(row.computedPrevBalance)}
                      </td>
                      <td
                        style={{
                          padding: '12px 14px',
                          textAlign: 'right',
                          color: '#ea580c',
                          fontWeight: '700',
                        }}
                      >
                        {!isPay ? `+ ${formatRs(row.computedDebtAmount)}` : '-'}
                      </td>
                      <td
                        style={{
                          padding: '12px 14px',
                          textAlign: 'right',
                          color: '#16a34a',
                          fontWeight: '700',
                        }}
                      >
                        {isPay ? `- ${formatRs(row.computedPaidAmount)}` : '-'}
                      </td>
                      <td
                        style={{
                          padding: '12px 14px',
                          textAlign: 'right',
                          fontWeight: '800',
                          color: '#0f172a',
                        }}
                      >
                        {formatRs(row.computedNewBalance)}
                      </td>
                      <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                        {row.synced === 0 ? (
                          <span title="Saved on PC, waiting for internet" style={{ color: '#d97706', fontWeight: '700', fontSize: '12px' }}>
                            ⏳ Local
                          </span>
                        ) : (
                          <span title="Synced with Cloud & PC" style={{ color: '#16a34a', fontWeight: '700', fontSize: '12px' }}>
                            ✅ Synced
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '12px 14px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                        <button
                          onClick={() =>
                            printCustomerReceiptInstant({
                              receiptNo: row.receiptNo || row.id.slice(-6),
                              date: row.date,
                              time: row.time,
                              customerName: customer?.name || row.customerName || 'Customer',
                              customerPhone: customer?.phone || customer?.mobile || '',
                              type: row.type,
                              previousDebt: row.computedPrevBalance,
                              transactionAmount: row.amount,
                              newDebtBalance: row.computedNewBalance,
                              note: row.note,
                              cashier: row.createdBy || 'Admin',
                            })
                          }
                          style={{
                            padding: '6px 10px',
                            background: '#0284c7',
                            color: '#fff',
                            border: 'none',
                            borderRadius: '6px',
                            cursor: 'pointer',
                            fontSize: '12px',
                            fontWeight: '700',
                            marginRight: '6px',
                          }}
                        >
                          🖨️ බිල්පත
                        </button>
                        <button
                          onClick={() => openEditTransactionModal(row)}
                          style={{
                            padding: '6px 10px',
                            background: '#f59e0b',
                            color: '#fff',
                            border: 'none',
                            borderRadius: '6px',
                            cursor: 'pointer',
                            fontSize: '12px',
                            fontWeight: '700',
                            marginRight: '6px',
                          }}
                        >
                          ✏️ Edit
                        </button>
                        <button
                          onClick={() => handleDeleteTransaction(row)}
                          style={{
                            padding: '6px 10px',
                            background: '#ef4444',
                            color: '#fff',
                            border: 'none',
                            borderRadius: '6px',
                            cursor: 'pointer',
                            fontSize: '12px',
                            fontWeight: '700',
                          }}
                        >
                          🗑️
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ═════════════════════════════════════════════════════════════════════
          ADD / EDIT TRANSACTION MODAL WITH LIVE RECEIPT PREVIEW
         ═════════════════════════════════════════════════════════════════════ */}
      {showModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.65)',
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
          }}
          onClick={() => setShowModal(false)}
        >
          <div
            style={{
              background: '#fff',
              borderRadius: '16px',
              width: '100%',
              maxWidth: '520px',
              padding: '24px',
              boxShadow: '0 20px 40px rgba(0,0,0,0.3)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h2 style={{ margin: 0, fontSize: '19px', color: '#0f172a' }}>
                {editingTxn ? '✏️ ගනුදෙනුව සංස්කරණය' : txnType === 'payment' ? '💵 මුදල් ලබා ගැනීම' : '📝 ණය එකතු කිරීම'}
              </h2>
              <button
                onClick={() => setShowModal(false)}
                style={{
                  background: '#f1f5f9',
                  border: 'none',
                  borderRadius: '8px',
                  padding: '6px 12px',
                  cursor: 'pointer',
                  fontWeight: '700',
                }}
              >
                ✖
              </button>
            </div>

            {/* Type Switcher */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '16px' }}>
              <button
                type="button"
                onClick={() => setTxnType('payment')}
                style={{
                  padding: '10px',
                  borderRadius: '8px',
                  border: txnType === 'payment' ? '2px solid #16a34a' : '1px solid #cbd5e1',
                  background: txnType === 'payment' ? '#dcfce7' : '#f8fafc',
                  color: txnType === 'payment' ? '#15803d' : '#475569',
                  fontWeight: '800',
                  cursor: 'pointer',
                }}
              >
                💵 මුදල් ලබා ගැනීම
              </button>
              <button
                type="button"
                onClick={() => setTxnType('debt')}
                style={{
                  padding: '10px',
                  borderRadius: '8px',
                  border: txnType === 'debt' ? '2px solid #ea580c' : '1px solid #cbd5e1',
                  background: txnType === 'debt' ? '#ffedd5' : '#f8fafc',
                  color: txnType === 'debt' ? '#c2410c' : '#475569',
                  fontWeight: '800',
                  cursor: 'pointer',
                }}
              >
                📝 ණය එකතු කිරීම
              </button>
            </div>

            {/* Amount Input */}
            <div style={{ marginBottom: '14px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '700', marginBottom: '6px', color: '#334155' }}>
                {txnType === 'payment' ? 'ගෙවූ මුදල (Paid Amount - Rs.) *' : 'එකතු කරන නව ණය මුදල (Added Debt - Rs.) *'}
              </label>
              <input
                type="number"
                step="0.01"
                autoFocus
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                placeholder="0.00"
                style={{
                  width: '100%',
                  padding: '12px 14px',
                  fontSize: '20px',
                  fontWeight: '800',
                  borderRadius: '10px',
                  border: '2px solid #0284c7',
                  boxSizing: 'border-box',
                }}
              />
            </div>

            {/* Date & Time */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '14px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: '700', marginBottom: '4px', color: '#475569' }}>
                  දිනය (Date)
                </label>
                <input
                  type="date"
                  value={dateInput}
                  onChange={(e) => setDateInput(e.target.value)}
                  style={{ width: '100%', padding: '9px', borderRadius: '8px', border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: '700', marginBottom: '4px', color: '#475569' }}>
                  වේලාව (Time)
                </label>
                <input
                  type="time"
                  value={timeInput}
                  onChange={(e) => setTimeInput(e.target.value)}
                  style={{ width: '100%', padding: '9px', borderRadius: '8px', border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                />
              </div>
            </div>

            {/* Note Input */}
            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: '700', marginBottom: '4px', color: '#475569' }}>
                විස්තරය / සටහන (Note)
              </label>
              <input
                type="text"
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                placeholder={txnType === 'payment' ? 'උදා: මුදල් ගෙවීම' : 'උදා: බිල්පත් අංක...'}
                style={{ width: '100%', padding: '10px', borderRadius: '8px', border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
              />
            </div>

            {/* Live Receipt Calculation Preview Box */}
            <div
              style={{
                background: '#f8fafc',
                border: '1.5px dashed #94a3b8',
                borderRadius: '10px',
                padding: '12px 14px',
                marginBottom: '18px',
                fontSize: '13.5px',
              }}
            >
              <div style={{ fontWeight: '800', color: '#334155', marginBottom: '8px', fontSize: '12px' }}>
                🧾 බිල්පතේ සටහන් වන සාරාංශය (Receipt Preview):
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                <span>පෙර ණය (Previous Debt):</span>
                <strong>{formatRs(liveModalPreview.previousDebt)}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px', color: '#ea580c' }}>
                <span>නව ණය (Added Debt):</span>
                <strong>+ {formatRs(liveModalPreview.addedDebtAmount)}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px', color: '#16a34a' }}>
                <span>ගෙවූ මුදල (Paid Amount):</span>
                <strong>- {formatRs(liveModalPreview.paidAmount)}</strong>
              </div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  borderTop: '1px solid #cbd5e1',
                  paddingTop: '6px',
                  fontSize: '15px',
                  fontWeight: '900',
                  color: '#0f172a',
                }}
              >
                <span>ගෙවිය යුතු ශේෂය (New Balance):</span>
                <span>{formatRs(liveModalPreview.newDebtBalance)}</span>
              </div>
            </div>

            {/* Submit Buttons */}
            <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr', gap: '10px' }}>
              <button
                type="button"
                disabled={submitting}
                onClick={() => handleSaveTransaction(true)}
                style={{
                  padding: '13px',
                  background: '#0284c7',
                  color: '#fff',
                  border: 'none',
                  borderRadius: '10px',
                  fontWeight: '800',
                  fontSize: '14px',
                  cursor: 'pointer',
                }}
              >
                🖨️ Save & Print බිල්පත
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => handleSaveTransaction(false)}
                style={{
                  padding: '13px',
                  background: '#16a34a',
                  color: '#fff',
                  border: 'none',
                  borderRadius: '10px',
                  fontWeight: '800',
                  fontSize: '14px',
                  cursor: 'pointer',
                }}
              >
                💾 Save Only (Print නැතිව)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}