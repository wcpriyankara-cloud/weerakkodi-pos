'use client';

// app/(dashboard)/customers/[id]/CustomerDetailClient.jsx
// 🛡️ Strict Active UID Protection · 100% Offline-First Multi-Source Ledger
// 👤 Edit Customer Profile & Profile Picture (Instant Compressed Base64 Storage)
// ⚡ Realtime Live Balance Preview & Accurate Current Balance Display
// 💰 Full Support for Excess / Advance Payments (අතිරික්ත මුදල් ගණනය කිරීම & Output Manager Support)
// 💾 Dual Simultaneous Save: Direct PC Hard Disk (IndexedDB) & Firestore Cloud Sync
// 🖨️ Direct Integration with components/InvoiceOutputManager.jsx for Printing & WhatsApp (Previous/New Debt 100% Guaranteed)

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { db, auth } from '@/lib/firebase';
import {
  collection,
  doc,
  getDocs,
  getDoc,
  setDoc,
  updateDoc,
  query,
  where,
  serverTimestamp,
} from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { useRouter } from 'next/navigation';
import { useUserAuth } from '@/context/UserContext';
import localDbModule, { localDb as namedDb, ensureDbOpen } from '@/lib/localDb';
import InvoiceOutputManager from '@/components/InvoiceOutputManager';

// Safe Local DB Instance
const localDb = localDbModule || namedDb || {};

/* ════════════════════════════════════════
   NUMBER & UNIVERSAL DATE/TIME PARSERS
════════════════════════════════════════ */
const toNum = (v) => {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'number') return isNaN(v) ? 0 : v;
  const n = parseFloat(String(v).replace(/,/g, '').trim());
  return isNaN(n) ? 0 : n;
};

const fmt = (v) =>
  toNum(v).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const pad2 = (n) => String(n).padStart(2, '0');

const nowHHMM24 = () => {
  const d = new Date();
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

const localDateStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

const getTsMs = (ts) => {
  if (!ts) return 0;
  try {
    if (typeof ts === 'number') return ts;
    if (ts.seconds) return ts.seconds * 1000;
    if (ts.toDate && typeof ts.toDate === 'function') return ts.toDate().getTime();
    if (ts._seconds) return ts._seconds * 1000;
    const d = new Date(ts);
    return isNaN(d.getTime()) ? 0 : d.getTime();
  } catch {
    return 0;
  }
};

const fmtDate = (ts) => {
  if (!ts) return '-';
  try {
    const ms = getTsMs(ts);
    if (!ms) return typeof ts === 'string' && ts.length >= 8 ? ts : '-';
    const d = new Date(ms);
    return d.toLocaleDateString('si-LK', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return '-';
  }
};

const fmtTime = (ts) => {
  if (!ts) return '';
  try {
    const ms = getTsMs(ts);
    if (!ms) return '';
    const d = new Date(ms);
    return d.toLocaleTimeString('si-LK', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
};

const parseRecordDateTime = (raw) => {
  let tsMs = 0;
  if (raw.timestamp && typeof raw.timestamp === 'number') {
    tsMs = raw.timestamp;
  } else if (raw.timestamp?.seconds) {
    tsMs = raw.timestamp.seconds * 1000;
  }
  if (!tsMs && raw.createdAt) {
    tsMs = getTsMs(raw.createdAt);
  }
  if (!tsMs && raw.updatedAt) tsMs = getTsMs(raw.updatedAt);
  if (!tsMs && raw.syncedAt) tsMs = getTsMs(raw.syncedAt);
  if (!tsMs && raw.transDate) tsMs = getTsMs(raw.transDate);
  if (!tsMs && raw.date) {
    const dStr = String(raw.date).trim();
    const tStr = String(raw.time || '00:00').trim();
    const combined = new Date(`${dStr} ${tStr}`);
    if (!isNaN(combined.getTime())) {
      tsMs = combined.getTime();
    } else {
      const justDate = new Date(dStr);
      if (!isNaN(justDate.getTime())) tsMs = justDate.getTime();
    }
  }

  let dateFormatted = raw.date || '';
  let timeFormatted = raw.time || '';
  if (tsMs) {
    dateFormatted = fmtDate(tsMs);
    timeFormatted = timeFormatted || fmtTime(tsMs);
  }
  if (!dateFormatted) dateFormatted = '-';

  return { tsMs, date: dateFormatted, time: timeFormatted };
};

const normalizePhone = (p) => String(p || '').replace(/\D/g, '').slice(-9);

// Resilient Customer Matching
const isRecordForCustomer = (rec, idSet, phoneList, nameStr, resolvedCid) => {
  if (!rec) return false;
  const recCusId = String(
    rec.customerId ||
    rec.customer_id ||
    rec.cusId ||
    rec.cus_id ||
    rec.partyId ||
    rec.clientId ||
    rec.customerRef ||
    ''
  ).trim();

  if (recCusId && (idSet.has(recCusId) || recCusId === String(resolvedCid).trim())) return true;

  const rawP = rec.customerPhone || rec.phone || rec.mobile || rec.partyPhone || rec.telephone || '';
  const recPhone = normalizePhone(rawP);
  if (recPhone && recPhone.length >= 7) {
    if (phoneList.some((p) => p && (recPhone.endsWith(p) || p.endsWith(recPhone)))) {
      return true;
    }
  }

  if (nameStr && nameStr.length >= 3) {
    const recName = String(rec.customerName || rec.customer || rec.name || rec.partyName || '').trim().toLowerCase();
    if (recName && (recName === nameStr || recName.includes(nameStr) || nameStr.includes(recName))) {
      return true;
    }
  }

  return false;
};

// 🛡️ Safe Local DB Access Helpers
const getSafeTableArray = async (tableName) => {
  try {
    if (localDb && localDb[tableName] && typeof localDb[tableName].toArray === 'function') {
      return await localDb[tableName].toArray();
    }
  } catch (e) {
    console.warn(`Dexie table ${tableName} query notice:`, e);
  }
  return [];
};

const safeSaveToLocalTable = async (tableName, record) => {
  try {
    if (!localDb || !localDb[tableName]) return false;
    const table = localDb[tableName];
    if (typeof table.put === 'function') {
      try {
        await table.put(record);
        return true;
      } catch (putErr) {
        if (putErr?.name === 'DataError' || String(putErr?.message || '').toLowerCase().includes('key')) {
          if (typeof table.add === 'function') {
            const { id, ...rest } = record;
            await table.add(rest);
            return true;
          }
        }
      }
    }
  } catch (e) {
    console.warn(`Dexie save notice on ${tableName}:`, e?.message);
  }
  return false;
};

const safeLocalDbUpdate = async (tableName, id, changes) => {
  try {
    if (localDb && localDb[tableName] && typeof localDb[tableName].update === 'function') {
      await localDb[tableName].update(id, changes);
    }
  } catch (e) {
    console.warn(`Dexie update notice on ${tableName}:`, e?.message);
  }
};

/* ════════════════════════════════════════
   IMAGE RESIZER / COMPRESSOR (OFFLINE CANVAS)
════════════════════════════════════════ */
const compressImageFile = (file) => {
  return new Promise((resolve, reject) => {
    if (!file) return resolve('');
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = (event) => {
      const img = new Image();
      img.src = event.target.result;
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const maxDim = 320;
        let width = img.width;
        let height = img.height;
        if (width > height) {
          if (width > maxDim) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          }
        } else {
          if (height > maxDim) {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        const base64Str = canvas.toDataURL('image/jpeg', 0.82);
        resolve(base64Str);
      };
      img.onerror = (err) => reject(err);
    };
    reader.onerror = (err) => reject(err);
  });
};

/* ════════════════════════════════════════
   NORMALIZERS
════════════════════════════════════════ */
const normalizeInvoice = (raw, id) => {
  const net = toNum(raw.netAmount || raw.grandTotal || raw.total || 0);
  const pay = toNum(raw.payAmount || raw.paidAmount || raw.paid || 0);
  const gross = toNum(raw.grossTotal || raw.subTotal || raw.invoiceValue || 0);
  const dt = parseRecordDateTime(raw);
  return {
    id: id || raw.id,
    _raw: raw,
    type: 'invoice',
    entryType: 'invoice',
    customerName: raw.customerName || raw.customer || '',
    customerPhone: raw.customerPhone || raw.phone || '',
    customerId: raw.customerId || raw.customer_id || '',
    customerAddress: raw.customerAddress || '',
    netAmount: net,
    grossTotal: gross,
    payAmount: pay,
    balance: raw.balance !== undefined ? toNum(raw.balance) : Math.max(0, net - pay),
    totalDiscount: toNum(raw.totalDiscount || raw.discount || 0),
    billDiscount: toNum(raw.billDiscount || 0),
    status: raw.status || 'completed',
    paymentMethod: raw.paymentMethod || 'cash',
    createdAt: raw.createdAt || raw.date,
    tsMs: dt.tsMs,
    date: dt.date,
    time: dt.time,
    invoiceNo: raw.invoiceNo || raw.invoiceNumber || `#${String(id || '').slice(-6).toUpperCase()}`,
    invoiceCode: raw.invoiceCode || raw.invoiceNo || `INV-${String(id || '').slice(-6).toUpperCase()}`,
    synced: raw.synced !== undefined ? raw.synced : 1,
    items: (raw.items || []).map((it) => ({
      name: it.name || it.itemName || '',
      nameSi: it.nameSi || it.sinhalaName || '',
      qty: toNum(it.qty || it.quantity || 1),
      lineTotal: toNum(it.lineTotal || 0),
      sellingPrice: toNum(it.sellingPrice || it.unitPrice || 0),
      discAmount: toNum(it.discAmount || it.discount || 0),
      uom: it.uom || '',
    })),
  };
};

const normalizeLoan = (raw, id) => {
  const amt = toNum(
    raw.amount !== undefined ? raw.amount :
    raw.loanAmount !== undefined ? raw.loanAmount :
    raw.debtAmount !== undefined ? raw.debtAmount :
    raw.totalAmount !== undefined ? raw.totalAmount :
    raw.debit !== undefined ? raw.debit :
    raw.value || 0
  );
  const dt = parseRecordDateTime(raw);
  const refNo =
    raw.refNo ||
    raw.reference ||
    raw.loanNo ||
    raw.receiptNo ||
    raw.voucherNo ||
    raw.docId ||
    (raw.id ? `#LN-${String(raw.id).slice(-6).toUpperCase()}` : `#LN-${String(id || '').slice(-6).toUpperCase()}`);
  const noteStr =
    raw.note ||
    raw.notes ||
    raw.reason ||
    raw.description ||
    raw.remark ||
    'ණය එකතු කිරීම';

  return {
    id: id || raw.docId || raw.id || `loan_${Date.now()}_${Math.random()}`,
    _raw: raw,
    type: 'loan',
    entryType: 'loan',
    amount: amt,
    date: dt.date,
    time: dt.time,
    createdAt: raw.createdAt || raw.date,
    tsMs: dt.tsMs,
    notes: noteStr,
    refNo: refNo,
    customerName: raw.customerName || '',
    customerPhone: raw.customerPhone || '',
    customerId: raw.customerId || raw.customer_id || '',
    status: raw.status || 'active',
    balanceBefore: raw.balanceBefore !== undefined ? toNum(raw.balanceBefore) : undefined,
    balanceAfter: raw.balanceAfter !== undefined ? toNum(raw.balanceAfter) : undefined,
    synced: raw.synced !== undefined ? raw.synced : 1,
  };
};

const normalizePayment = (raw, id) => {
  const amt = toNum(
    raw.amount !== undefined ? raw.amount :
    raw.paidAmount !== undefined ? raw.paidAmount :
    raw.newPaid !== undefined ? raw.newPaid :
    raw.payAmount !== undefined ? raw.payAmount :
    raw.totalPaid !== undefined ? raw.totalPaid :
    raw.amountPaid !== undefined ? raw.amountPaid :
    raw.credit || raw.receivedAmount || 0
  );
  const disc = toNum(raw.discount || raw.settlementDiscount || raw.discountAmount || 0);
  const dt = parseRecordDateTime(raw);
  const receiptNo =
    raw.receiptNo ||
    raw.receiptNumber ||
    raw.refNo ||
    raw.customerTxnId ||
    raw.approvalId ||
    raw.invoiceNo ||
    raw.docId ||
    (raw.id ? `#REC-${String(raw.id).slice(-6).toUpperCase()}` : `#REC-${String(id || '').slice(-6).toUpperCase()}`);
  const noteStr =
    raw.note ||
    raw.notes ||
    raw.balanceNote ||
    raw.reason ||
    raw.description ||
    raw.remark ||
    (raw.invoiceNo ? `බිල්පත් ගෙවීම (${raw.invoiceNo})` : 'මුදල් ලබාගැනීම');
  const methodStr = raw.method || raw.paymentMethod || raw.payType || 'cash';
  const sourceStr = raw.source || (raw.approvalId ? 'customer_portal' : 'pos');

  return {
    id: id || raw.docId || raw.id || raw.customerTxnId || `pay_${Date.now()}_${Math.random()}`,
    _raw: raw,
    type: 'payment',
    entryType: 'payment',
    amount: amt,
    discount: disc,
    totalSettled: amt + disc,
    paymentMethod: methodStr,
    source: sourceStr,
    status: raw.status || 'confirmed',
    date: dt.date,
    time: dt.time,
    createdAt: raw.createdAt || raw.date,
    tsMs: dt.tsMs,
    notes: noteStr,
    receiptNo: receiptNo,
    customerName: raw.customerName || '',
    customerPhone: raw.customerPhone || '',
    customerId: raw.customerId || raw.customer_id || '',
    invoiceNo: raw.invoiceNo || raw.refNo || '',
    invoiceId: raw.invoiceId || raw.sourceDocId || '',
    balanceBefore: raw.balanceBefore !== undefined ? toNum(raw.balanceBefore) : undefined,
    balanceAfter: raw.balanceAfter !== undefined ? toNum(raw.balanceAfter) : undefined,
    excessAmount: raw.excessAmount !== undefined ? toNum(raw.excessAmount) : 0,
    advanceAmount: raw.advanceAmount !== undefined ? toNum(raw.advanceAmount) : 0,
    synced: raw.synced !== undefined ? raw.synced : 1,
  };
};

/* ════════════════════════════════════════
   MAIN CLIENT COMPONENT
════════════════════════════════════════ */
export default function CustomerDetailClient({
  customerId: propCustomerId,
  initialCustomer = null,
  lang = 'si',
  onClose,
  onUpdate,
}) {
  const router = useRouter();
  const { user: contextUser } = useUserAuth();
  const [fbUser, setFbUser] = useState(auth?.currentUser || null);
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);

  const activeUser = fbUser || contextUser || auth?.currentUser || null;
  const activeUid = String(activeUser?.uid || activeUser?.id || '').trim();

  // Resolve Customer ID
  const [resolvedId, setResolvedId] = useState(propCustomerId || initialCustomer?.id || '');

  useEffect(() => {
    if (propCustomerId) {
      setResolvedId(propCustomerId);
      return;
    }
    if (typeof window !== 'undefined') {
      const sp = new URLSearchParams(window.location.search);
      const urlId = sp.get('id');
      if (urlId) {
        setResolvedId(urlId);
      } else {
        const parts = window.location.pathname.split('/');
        const lastPart = parts[parts.length - 1];
        if (lastPart && lastPart !== 'customers' && lastPart !== 'view') {
          setResolvedId(decodeURIComponent(lastPart));
        }
      }
    }
  }, [propCustomerId]);

  const [customer, setCustomer] = useState(initialCustomer);
  const initialCustomerRef = useRef(initialCustomer);
  const [invoices, setInvoices] = useState([]);
  const [loans, setLoans] = useState([]);
  const [payments, setPayments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [activeTab, setActiveTab] = useState('all');
  const [searchTerm, setSearchTerm] = useState('');

  // Invoice output manager (Printing & WhatsApp dialog)
  const [outputInvoice, setOutputInvoice] = useState(null);

  // Modals for Adding Loan & Receiving Payment
  const [showAddLoanModal, setShowAddLoanModal] = useState(false);
  const [loanForm, setLoanForm] = useState({
    amount: '',
    notes: '',
    date: localDateStr(),
  });

  const [showAddPayModal, setShowAddPayModal] = useState(false);
  const [payForm, setPayForm] = useState({
    amount: '',
    discount: '',
    paymentMethod: 'cash',
    notes: '',
    date: localDateStr(),
  });

  // Modal for Editing Customer Info & Profile Picture
  const [showEditCustomerModal, setShowEditCustomerModal] = useState(false);
  const [isSavingCustomer, setIsSavingCustomer] = useState(false);
  const fileInputRef = useRef(null);
  const [customerForm, setCustomerForm] = useState({
    name: '',
    phone: '',
    nic: '',
    address: '',
    creditLimit: '',
    notes: '',
    profilePicture: '',
  });

  const [isSavingAction, setIsSavingAction] = useState(false);
  const [toastMsg, setToastMsg] = useState('');
  const isSyncingInProgressRef = useRef(false);

  const showToast = useCallback((msg) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(''), 3500);
  }, []);

  // Sync Customer Form when Customer Changes or Modal Opens
  useEffect(() => {
    if (customer) {
      setCustomerForm({
        name: customer.name || '',
        phone: customer.phone || '',
        nic: customer.nic || '',
        address: customer.address || '',
        creditLimit: customer.creditLimit !== undefined ? customer.creditLimit : '',
        notes: customer.notes || '',
        profilePicture: customer.profilePicture || customer.photoUrl || '',
      });
    }
  }, [customer, showEditCustomerModal]);

  // Auth State Listener
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => setFbUser(u));
    return () => unsub();
  }, []);

  /* ════════════════════════════════════════
     1. COMPREHENSIVE MULTI-SOURCE DATA LOADER
  ════════════════════════════════════════ */
  const loadCustomerData = useCallback(async () => {
    if (!resolvedId) return;
    setLoading(true);
    let custObj = null;
    const cid = String(resolvedId).trim();

    try {
      if (typeof ensureDbOpen === 'function') {
        try { await ensureDbOpen(); } catch {}
      }

      // A. Load Customer Object from Local Dexie first (Fast & Offline)
      if (localDb && localDb.customers && typeof localDb.customers.get === 'function') {
        try {
          custObj = await localDb.customers.get(cid);
          if (!custObj && typeof localDb.customers.toArray === 'function') {
            const allCusts = await localDb.customers.toArray();
            custObj = allCusts.find(
              (c) =>
                String(c.id) === cid ||
                String(c._id) === cid ||
                String(c.customerId) === cid ||
                String(c.phone || '').includes(cid)
            );
          }
        } catch (e) {
          console.error('Dexie customer load error:', e);
        }
      }

      // Fallback: Firestore Customer Read (Only if online and local is not pending sync)
      if (isOnline && db) {
        try {
          const custSnap = await getDoc(doc(db, 'customers', cid));
          if (custSnap.exists()) {
            const cloudCust = { id: custSnap.id, ...custSnap.data() };
            if (custObj && (custObj.synced === 0 || custObj._isPendingSync)) {
              custObj = {
                ...cloudCust,
                ...custObj,
                currentBalance: custObj.currentBalance ?? cloudCust.currentBalance,
                balance: custObj.balance ?? cloudCust.balance,
                synced: 0,
              };
            } else {
              custObj = cloudCust;
              await safeSaveToLocalTable('customers', { ...cloudCust, synced: 1 });
            }
          }
        } catch {}
      }

      if (!custObj && initialCustomerRef.current) {
        custObj = initialCustomerRef.current;
      }

      if (custObj) {
        setCustomer(custObj);
      }

      // Customer Match Criteria
      const idSet = new Set(
        [
          String(custObj?.id || '').trim(),
          String(custObj?.customerId || '').trim(),
          String(custObj?._id || '').trim(),
          cid,
        ].filter(Boolean)
      );

      const phoneList = [
        custObj?.phone,
        custObj?.mobile,
        custObj?.telephone,
        cid,
      ]
        .map((p) => normalizePhone(p))
        .filter((p) => p && p.length >= 7);

      const nameStr = String(custObj?.name || '').trim().toLowerCase();

      // B. Scan all Dexie Tables safely
      const [
        localInvs,
        localLns,
        localDbts,
        localCustLoans,
        localCusPays,
        localPays,
        localCreditPays,
        localSettlements,
        localCustTrans,
        localTrans,
        localCashTrans,
      ] = await Promise.all([
        getSafeTableArray('invoices'),
        getSafeTableArray('loans'),
        getSafeTableArray('debts'),
        getSafeTableArray('customerLoans'),
        getSafeTableArray('customerPayments'),
        getSafeTableArray('payments'),
        getSafeTableArray('creditPayments'),
        getSafeTableArray('settlements'),
        getSafeTableArray('customerTransactions'),
        getSafeTableArray('transactions'),
        getSafeTableArray('cashTransactions'),
      ]);

      const invMap = new Map();
      const loanMap = new Map();
      const payMap = new Map();

      const getRecordUniqueKey = (rec, fallbackId) => {
        const ref = String(rec.refNo || rec.reference || rec.receiptNo || rec.voucherNo || '').trim();
        if (ref && !ref.startsWith('#LN-') && !ref.startsWith('#REC-')) {
          return `ref_${ref}`;
        }
        return `id_${fallbackId || rec.id || rec.docId}`;
      };

      const checkUid = (rec) => {
        if (!activeUid) return true;
        const rUid = String(rec.uid || rec.userId || '').trim();
        return !rUid || rUid === activeUid || rUid === 'local_user' || rUid === 'offline_user';
      };

      // Process Invoices
      localInvs.forEach((inv) => {
        if (checkUid(inv) && isRecordForCustomer(inv, idSet, phoneList, nameStr, cid)) {
          const norm = normalizeInvoice(inv, inv.id);
          if (norm.status !== 'cancelled' && norm.status !== 'draft') {
            invMap.set(norm.id, norm);
          }
        }
      });

      // Process Loans & Debts Tables
      const rawLoans = [...localLns, ...localDbts, ...localCustLoans];
      rawLoans.forEach((ln) => {
        if (checkUid(ln) && isRecordForCustomer(ln, idSet, phoneList, nameStr, cid)) {
          const norm = normalizeLoan(ln, ln.id);
          if (norm.amount > 0) loanMap.set(getRecordUniqueKey(ln, ln.id), norm);
        }
      });

      // Process Payments & Settlements Tables
      const rawPays = [...localCusPays, ...localPays, ...localCreditPays, ...localSettlements];
      rawPays.forEach((p) => {
        if (checkUid(p) && isRecordForCustomer(p, idSet, phoneList, nameStr, cid)) {
          const norm = normalizePayment(p, p.id || p.docId);
          if (norm.amount > 0 || norm.discount > 0) payMap.set(getRecordUniqueKey(p, p.id || p.docId), norm);
        }
      });

      // Process Transactions
      const rawTrans = [...localCustTrans, ...localTrans, ...localCashTrans];
      rawTrans.forEach((tr) => {
        if (checkUid(tr) && isRecordForCustomer(tr, idSet, phoneList, nameStr, cid)) {
          const tType = String(tr.type || tr.transType || tr.category || '').toLowerCase();
          if (
            tType.includes('loan') ||
            tType.includes('debt') ||
            tType.includes('credit') ||
            tType.includes('add_credit') ||
            tType.includes('credit_addition') ||
            tType.includes('manual_debt') ||
            tType === 'credit'
          ) {
            const norm = normalizeLoan(tr, tr.id || tr.docId);
            if (norm.amount > 0) loanMap.set(getRecordUniqueKey(tr, tr.id || tr.docId), norm);
          } else if (
            tType.includes('payment') ||
            tType.includes('invoicepayment') ||
            tType.includes('settlement') ||
            tType.includes('receive') ||
            tType.includes('settle') ||
            tType.includes('customer_payment') ||
            String(tr.id || '').startsWith('ctxn_') ||
            String(tr.id || '').startsWith('pay_')
          ) {
            const norm = normalizePayment(tr, tr.id || tr.docId);
            if (norm.amount > 0 || norm.discount > 0) payMap.set(getRecordUniqueKey(tr, tr.id || tr.docId), norm);
          }
        }
      });

      setInvoices(Array.from(invMap.values()).sort((a, b) => b.tsMs - a.tsMs));
      setLoans(Array.from(loanMap.values()).sort((a, b) => b.tsMs - a.tsMs));
      setPayments(Array.from(payMap.values()).sort((a, b) => b.tsMs - a.tsMs));
      setLoading(false);

      // C. Safe Cloud Fetch with Merge (Only when online)
      if (isOnline && db && activeUid) {
        setSyncing(true);
        try {
          const queryColl = async (collName) => {
            try {
              const q = query(collection(db, collName), where('uid', '==', activeUid));
              const snap = await getDocs(q);
              return snap.docs.map((d) => ({ docId: d.id, id: d.id, ...d.data() }));
            } catch {
              return [];
            }
          };

          const [
            cloudInvs,
            cloudLoans,
            cloudDebts,
            cloudCusLoans,
            cloudCusPays,
            cloudPays,
            cloudSettlements,
            cloudCusTrans,
            cloudTrans,
          ] = await Promise.all([
            queryColl('invoices'),
            queryColl('loans'),
            queryColl('debts'),
            queryColl('customerLoans'),
            queryColl('customerPayments'),
            queryColl('payments'),
            queryColl('settlements'),
            queryColl('customerTransactions'),
            queryColl('transactions'),
          ]);

          cloudInvs.forEach((inv) => {
            if (isRecordForCustomer(inv, idSet, phoneList, nameStr, cid)) {
              const norm = normalizeInvoice(inv, inv.id);
              if (norm.status !== 'cancelled' && norm.status !== 'draft') {
                invMap.set(norm.id, norm);
              }
            }
          });

          const cloudAllLoans = [...cloudLoans, ...cloudDebts, ...cloudCusLoans];
          cloudAllLoans.forEach((ln) => {
            if (isRecordForCustomer(ln, idSet, phoneList, nameStr, cid)) {
              const norm = normalizeLoan(ln, ln.id);
              const key = getRecordUniqueKey(ln, ln.id);
              if (norm.amount > 0 && !loanMap.has(key)) loanMap.set(key, norm);
            }
          });

          const cloudAllPays = [...cloudCusPays, ...cloudPays, ...cloudSettlements];
          cloudAllPays.forEach((p) => {
            if (isRecordForCustomer(p, idSet, phoneList, nameStr, cid)) {
              const norm = normalizePayment(p, p.id || p.docId);
              const key = getRecordUniqueKey(p, p.id || p.docId);
              if ((norm.amount > 0 || norm.discount > 0) && !payMap.has(key)) payMap.set(key, norm);
            }
          });

          const cloudAllTrans = [...cloudCusTrans, ...cloudTrans];
          cloudAllTrans.forEach((tr) => {
            if (isRecordForCustomer(tr, idSet, phoneList, nameStr, cid)) {
              const tType = String(tr.type || '').toLowerCase();
              if (
                tType.includes('loan') ||
                tType.includes('debt') ||
                tType.includes('credit') ||
                tType.includes('credit_addition') ||
                tType === 'credit'
              ) {
                const norm = normalizeLoan(tr, tr.id || tr.docId);
                const key = getRecordUniqueKey(tr, tr.id || tr.docId);
                if (norm.amount > 0 && !loanMap.has(key)) loanMap.set(key, norm);
              } else if (
                tType.includes('payment') ||
                tType.includes('invoicepayment') ||
                tType.includes('settlement') ||
                String(tr.id || '').startsWith('ctxn_') ||
                String(tr.id || '').startsWith('pay_')
              ) {
                const norm = normalizePayment(tr, tr.id || tr.docId);
                const key = getRecordUniqueKey(tr, tr.id || tr.docId);
                if ((norm.amount > 0 || norm.discount > 0) && !payMap.has(key)) payMap.set(key, norm);
              }
            }
          });

          setInvoices(Array.from(invMap.values()).sort((a, b) => b.tsMs - a.tsMs));
          setLoans(Array.from(loanMap.values()).sort((a, b) => b.tsMs - a.tsMs));
          setPayments(Array.from(payMap.values()).sort((a, b) => b.tsMs - a.tsMs));
        } catch (cloudErr) {
          console.warn('Background ledger sync notice:', cloudErr);
        } finally {
          setSyncing(false);
        }
      }
    } catch (err) {
      console.error('Customer data load error:', err);
    } finally {
      setLoading(false);
    }
  }, [resolvedId, activeUid, isOnline]);

  useEffect(() => {
    loadCustomerData();
  }, [loadCustomerData]);

  /* ════════════════════════════════════════
     2. ACCURATE REALTIME BALANCE & EXCESS CALCULATION
     (🎯 Retains exact negative balance as excess/advance without 0 clamping)
  ════════════════════════════════════════ */
  const ledgerStats = useMemo(() => {
    const totalInvoicesGross = invoices.reduce((s, i) => s + toNum(i.grossTotal || i.netAmount), 0);
    const totalInvoicesNet = invoices.reduce((s, i) => s + toNum(i.netAmount), 0);
    const totalInvoiceCounterPaid = invoices.reduce((s, i) => s + toNum(i.payAmount), 0);
    const totalInvoiceDebtAdded = Math.max(0, totalInvoicesNet - totalInvoiceCounterPaid);
    const totalLoansAdded = loans.reduce((s, l) => s + toNum(l.amount), 0);
    const totalPaymentsReceived = payments.reduce((s, p) => s + toNum(p.amount), 0);
    const totalSettlementDiscounts = payments.reduce((s, p) => s + toNum(p.discount), 0);
    const openingBal = toNum(customer?.openingBalance || 0);

    // 🎯 Net Ledger Balance (Positive = Debt to pay, Negative = Advance / Excess Credit)
    const netLedgerBalance =
      openingBal + totalInvoiceDebtAdded + totalLoansAdded - (totalPaymentsReceived + totalSettlementDiscounts);

    // 🎯 AUTHORITATIVE OFFICIAL BALANCE: Prioritizes customer doc balance
    const officialBalance =
      customer && (customer.currentBalance !== undefined || customer.balance !== undefined)
        ? toNum(customer.currentBalance !== undefined ? customer.currentBalance : customer.balance)
        : netLedgerBalance;

    // Debt vs Excess separation
    const isExcess = officialBalance < -0.01;
    const debtBalance = Math.max(0, officialBalance);
    const excessBalance = isExcess ? Math.abs(officialBalance) : 0;

    return {
      totalInvoicesCount: invoices.length,
      totalInvoicesNet,
      totalInvoiceCounterPaid,
      totalInvoiceDebtAdded,
      totalLoansCount: loans.length,
      totalLoansAdded,
      totalPaymentsCount: payments.length,
      totalPaymentsReceived,
      totalSettlementDiscounts,
      netLedgerBalance,
      officialBalance,
      isExcess,
      debtBalance,
      excessBalance,
    };
  }, [invoices, loans, payments, customer]);

  /* ════════════════════════════════════════
     3. RECONCILE / SYNC BALANCE (OFFLINE-CAPABLE)
  ════════════════════════════════════════ */
  const handleReconcileBalance = async () => {
    if (!resolvedId || !customer) return;
    setSyncing(true);
    const newBal = ledgerStats.netLedgerBalance;
    const excess = newBal < 0 ? Math.abs(newBal) : 0;

    try {
      await safeLocalDbUpdate('customers', resolvedId, {
        currentBalance: newBal,
        balance: newBal,
        advanceBalance: excess,
        excessAmount: excess,
        updatedAt: new Date().toISOString(),
      });
      setCustomer((prev) => ({
        ...prev,
        currentBalance: newBal,
        balance: newBal,
        advanceBalance: excess,
        excessAmount: excess,
      }));
      if (onUpdate) onUpdate({ currentBalance: newBal, balance: newBal, advanceBalance: excess });

      if (isOnline && db && activeUid) {
        updateDoc(doc(db, 'customers', resolvedId), {
          currentBalance: newBal,
          balance: newBal,
          advanceBalance: excess,
          excessAmount: excess,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }

      showToast(
        newBal < 0
          ? `✅ ශේෂය Reconcile විය: අතිරික්ත මුදල (Advance) Rs. ${fmt(excess)}`
          : `✅ ශේෂය සාර්ථකව Reconcile කරන ලදී: Rs. ${fmt(newBal)}`
      );
    } catch (err) {
      alert('Reconcile Error: ' + err.message);
    } finally {
      setSyncing(false);
    }
  };

  /* ════════════════════════════════════════
     4. EDIT CUSTOMER PROFILE & PICTURE
  ════════════════════════════════════════ */
  const handlePhotoSelect = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      alert('කරුණාකර වලංගු ඡායාරූපයක් (Image) තෝරන්න.');
      return;
    }
    try {
      const base64 = await compressImageFile(file);
      setCustomerForm((prev) => ({ ...prev, profilePicture: base64 }));
      showToast('📷 ඡායාරූපය සාර්ථකව යොමු විය!');
    } catch (err) {
      console.error('Image compression error:', err);
      alert('ඡායාරූපය සකස් කිරීමේදී දෝෂයක් මතු විය.');
    }
  };

  const handleRemovePhoto = () => {
    setCustomerForm((prev) => ({ ...prev, profilePicture: '' }));
    if (fileInputRef.current) fileInputRef.current.value = '';
    showToast('🗑️ ඡායාරූපය ඉවත් කරන ලදී.');
  };

  const handleSaveCustomerProfile = async (e) => {
    if (e) e.preventDefault();
    if (!customerForm.name.trim()) return alert('කරුණාකර පාරිභෝගිකයාගේ නම ඇතුළත් කරන්න.');
    if (!customerForm.phone.trim()) return alert('කරුණාකර දුරකථන අංකය ඇතුළත් කරන්න.');

    setIsSavingCustomer(true);
    const nowIso = new Date().toISOString();
    const updatedCustomer = {
      ...(customer || {}),
      id: resolvedId,
      customerId: customer?.customerId || resolvedId,
      uid: customer?.uid || activeUid || 'local_user',
      name: customerForm.name.trim(),
      phone: customerForm.phone.trim(),
      nic: customerForm.nic.trim(),
      address: customerForm.address.trim(),
      creditLimit: toNum(customerForm.creditLimit),
      notes: customerForm.notes.trim(),
      profilePicture: customerForm.profilePicture || '',
      photoUrl: customerForm.profilePicture || '',
      updatedAt: nowIso,
      synced: isOnline ? 1 : 0,
      _isPendingSync: !isOnline,
    };

    try {
      if (typeof ensureDbOpen === 'function') {
        try { await ensureDbOpen(); } catch {}
      }
      await safeSaveToLocalTable('customers', updatedCustomer);
      await safeLocalDbUpdate('customers', resolvedId, updatedCustomer);

      if (isOnline && db && activeUid) {
        try {
          const cloudPayload = {
            ...updatedCustomer,
            uid: activeUid,
            updatedAt: serverTimestamp(),
          };
          delete cloudPayload._isPendingSync;
          await setDoc(doc(db, 'customers', resolvedId), cloudPayload, { merge: true });
          await safeLocalDbUpdate('customers', resolvedId, { synced: 1 });
        } catch (cloudErr) {
          console.warn('Customer cloud update deferred:', cloudErr);
        }
      }

      setCustomer(updatedCustomer);
      initialCustomerRef.current = updatedCustomer;
      if (onUpdate) onUpdate(updatedCustomer);
      setShowEditCustomerModal(false);
      showToast(`✅ පාරිභෝගික තොරතුරු සාර්ථකව යාවත්කාලීන විය! ${!isOnline ? '— Offline' : ''}`);
    } catch (err) {
      console.error('Customer profile save error:', err);
      alert('පාරිභෝගික තොරතුරු සුරැකීමේ දෝෂයකි: ' + err.message);
    } finally {
      setIsSavingCustomer(false);
    }
  };

  /* ════════════════════════════════════════
     BACKGROUND QUEUE SYNC (WHEN ONLINE)
  ════════════════════════════════════════ */
  const triggerBackgroundPendingSync = useCallback(async () => {
    if (!db || !activeUid || isSyncingInProgressRef.current) return;
    isSyncingInProgressRef.current = true;
    try {
      const unsyncedTxns = await getSafeTableArray('customerTransactions');
      const pending = unsyncedTxns.filter(
        (t) =>
          (t.synced === 0 || t.synced === false || t._isPendingSync) &&
          (!t.uid || t.uid === activeUid || t.uid === 'local_user' || t.uid === 'offline_user')
      );

      if (pending.length > 0) {
        for (const item of pending) {
          try {
            const cleanPayload = {
              ...item,
              uid: activeUid,
              synced: true,
              syncedAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            };
            delete cleanPayload._isPendingSync;
            await setDoc(doc(db, 'customerTransactions', item.id), cleanPayload, { merge: true });
            await setDoc(doc(db, 'transactions', item.id), cleanPayload, { merge: true }).catch(() => {});
            if (item.type === 'credit' || item.type === 'loan') {
              await setDoc(doc(db, 'loans', item.id), cleanPayload, { merge: true }).catch(() => {});
            } else if (item.type === 'payment') {
              await setDoc(doc(db, 'customerPayments', item.id), cleanPayload, { merge: true }).catch(() => {});
            }
            await safeLocalDbUpdate('customerTransactions', item.id, {
              synced: 1,
              _isPendingSync: false,
              uid: activeUid,
            });
            await safeLocalDbUpdate('transactions', item.id, {
              synced: 1,
              _isPendingSync: false,
              uid: activeUid,
            });
          } catch (syncItemErr) {
            console.warn(`Sync item error:`, syncItemErr?.message);
          }
        }
        showToast('🔄 Offline දත්ත Cloud වෙත සාර්ථකව Sync විය!');
      }

      // Sync customer balance to Firestore
      if (resolvedId) {
        const freshCust = await (async () => {
          try {
            if (localDb?.customers?.get) return await localDb.customers.get(resolvedId);
          } catch {}
          return customer;
        })();
        const currentBalToPush = toNum(freshCust?.currentBalance !== undefined ? freshCust.currentBalance : freshCust?.balance);
        const excessToPush = currentBalToPush < 0 ? Math.abs(currentBalToPush) : 0;

        await setDoc(
          doc(db, 'customers', resolvedId),
          {
            currentBalance: currentBalToPush,
            balance: currentBalToPush,
            advanceBalance: excessToPush,
            excessAmount: excessToPush,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        ).catch(() => {});

        await safeLocalDbUpdate('customers', resolvedId, {
          currentBalance: currentBalToPush,
          balance: currentBalToPush,
          advanceBalance: excessToPush,
          excessAmount: excessToPush,
          synced: 1,
        });
      }
    } catch (e) {
      console.warn('Offline queue sync deferred:', e);
    } finally {
      isSyncingInProgressRef.current = false;
    }
  }, [activeUid, resolvedId, customer, showToast]);

  // Robust Online Network Listener
  useEffect(() => {
    const handleOnline = async () => {
      setIsOnline(true);
      await triggerBackgroundPendingSync();
      await loadCustomerData();
    };
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [triggerBackgroundPendingSync, loadCustomerData]);

  /* ════════════════════════════════════════
     5. ADD MANUAL LOAN / DEBT (DUAL SIMULTANEOUS SAVE)
  ════════════════════════════════════════ */
  const handleAddLoanSubmit = async (e) => {
    if (e) e.preventDefault();
    const amt = toNum(loanForm.amount);
    if (amt <= 0) return alert('කරුණාකර වලංගු ණය මුදලක් ඇතුළත් කරන්න.');

    setIsSavingAction(true);
    const refNo = `CRD${Date.now().toString(36).toUpperCase().slice(-8)}`;
    const dateStr = loanForm.date || localDateStr();
    const timeStr = nowHHMM24();
    const nowIso = new Date().toISOString();
    const createdDocId = `crd_${Date.now()}`;

    // Exact Before and After Balance Calculation
    const prevBal = toNum(ledgerStats.officialBalance);
    const newBal = prevBal + amt;
    const excessAmount = newBal < 0 ? Math.abs(newBal) : 0;

    const localRecord = {
      id: createdDocId,
      docId: createdDocId,
      uid: activeUid || 'local_user',
      customerId: resolvedId,
      cusId: customer?.customerId || customer?.id || resolvedId,
      customer_id: customer?.customerId || customer?.id || resolvedId,
      customerName: customer?.name || '',
      customerPhone: customer?.phone || '',
      type: 'credit',
      amount: amt,
      note: loanForm.notes.trim() || 'ණය එකතු කිරීම',
      notes: loanForm.notes.trim() || 'ණය එකතු කිරීම',
      refNo,
      status: 'confirmed',
      source: 'manual_credit',
      date: dateStr,
      time: timeStr,
      timestamp: Date.now(),
      createdAt: nowIso,
      updatedAt: nowIso,
      synced: 0,
      _isPendingSync: true,
      balanceBefore: prevBal,
      balanceAfter: newBal,
      excessAmount: excessAmount,
      advanceAmount: excessAmount,
    };

    try {
      if (typeof ensureDbOpen === 'function') {
        try { await ensureDbOpen(); } catch {}
      }

      await Promise.all([
        safeSaveToLocalTable('customerTransactions', localRecord),
        safeSaveToLocalTable('transactions', localRecord),
        safeSaveToLocalTable('loans', localRecord),
        safeSaveToLocalTable('debts', localRecord),
        safeSaveToLocalTable('customerLoans', localRecord),
      ]);

      await safeLocalDbUpdate('customers', resolvedId, {
        currentBalance: newBal,
        balance: newBal,
        advanceBalance: excessAmount,
        excessAmount: excessAmount,
        updatedAt: nowIso,
        synced: 0,
      });

      if (isOnline && db && activeUid) {
        try {
          const cloudRecord = {
            ...localRecord,
            uid: activeUid,
            synced: true,
            syncedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          delete cloudRecord._isPendingSync;
          await Promise.all([
            setDoc(doc(db, 'customerTransactions', createdDocId), cloudRecord, { merge: true }),
            setDoc(doc(db, 'transactions', createdDocId), cloudRecord, { merge: true }),
            setDoc(doc(db, 'loans', createdDocId), cloudRecord, { merge: true }),
            updateDoc(doc(db, 'customers', resolvedId), {
              currentBalance: newBal,
              balance: newBal,
              advanceBalance: excessAmount,
              excessAmount: excessAmount,
              updatedAt: serverTimestamp(),
            }).catch(async () => {
              await setDoc(doc(db, 'customers', resolvedId), {
                currentBalance: newBal,
                balance: newBal,
                advanceBalance: excessAmount,
                excessAmount: excessAmount,
                updatedAt: serverTimestamp(),
              }, { merge: true });
            }),
          ]);
          localRecord.synced = 1;
          delete localRecord._isPendingSync;
          await safeLocalDbUpdate('customerTransactions', createdDocId, { synced: 1, _isPendingSync: false });
          await safeLocalDbUpdate('transactions', createdDocId, { synced: 1, _isPendingSync: false });
          await safeLocalDbUpdate('customers', resolvedId, { synced: 1 });
        } catch (cloudErr) {
          console.warn('Direct cloud save notice (kept in offline queue):', cloudErr);
        }
      }

      const normLoan = normalizeLoan(localRecord, createdDocId);
      normLoan.balanceBefore = prevBal;
      normLoan.balanceAfter = newBal;
      normLoan.excessAmount = excessAmount;

      setLoans((prev) => [normLoan, ...prev]);
      setCustomer((prev) => ({
        ...prev,
        currentBalance: newBal,
        balance: newBal,
        advanceBalance: excessAmount,
        excessAmount: excessAmount,
      }));

      if (onUpdate) onUpdate({ currentBalance: newBal, balance: newBal, advanceBalance: excessAmount });
      setShowAddLoanModal(false);
      setLoanForm({ amount: '', notes: '', date: localDateStr() });
      showToast(`✅ ණය මුදල සාර්ථකව එකතු විය! (Rs.${fmt(amt)}) ${!isOnline ? '— Offline' : ''}`);

      handlePrintLoanVoucher(normLoan);
    } catch (err) {
      console.error('Loan save error:', err);
      alert('ණය එකතු කිරීමේ දෝෂයකි: ' + err.message);
    } finally {
      setIsSavingAction(false);
    }
  };

  /* ════════════════════════════════════════
     6. RECEIVE CUSTOMER PAYMENT (EXCESS / ADVANCE SUPPORT)
     (🎯 Accurately tracks overpayments as Advance Credit)
  ════════════════════════════════════════ */
  const handleReceivePaymentSubmit = async (e) => {
    if (e) e.preventDefault();
    const amt = toNum(payForm.amount);
    const disc = toNum(payForm.discount);
    const totalDeducted = amt + disc;

    if (totalDeducted <= 0) return alert('කරුණාකර ගෙවීම් මුදලක් ඇතුළත් කරන්න.');

    setIsSavingAction(true);
    const refNo = `PAY${Date.now().toString(36).toUpperCase().slice(-8)}`;
    const dateStr = payForm.date || localDateStr();
    const timeStr = nowHHMM24();
    const nowIso = new Date().toISOString();
    const createdDocId = `pay_${Date.now()}`;

    // 🎯 Exact Financial Math: PrevBal - TotalDeducted (Negative = Customer Advance)
    const prevBal = toNum(ledgerStats.officialBalance);
    const rawNewBal = prevBal - totalDeducted;
    const excessAmount = rawNewBal < 0 ? Math.abs(rawNewBal) : 0;
    const newDebt = Math.max(0, rawNewBal);

    const localRecord = {
      id: createdDocId,
      docId: createdDocId,
      uid: activeUid || 'local_user',
      customerId: resolvedId,
      cusId: customer?.customerId || customer?.id || resolvedId,
      customer_id: customer?.customerId || customer?.id || resolvedId,
      customerName: customer?.name || '',
      customerPhone: customer?.phone || '',
      type: 'payment',
      amount: amt,
      discount: disc,
      method: payForm.paymentMethod || 'cash',
      paymentMethod: payForm.paymentMethod || 'cash',
      note: payForm.notes.trim() || (excessAmount > 0 ? `මුදල් ලබාගැනීම (අතිරික්තය: Rs. ${fmt(excessAmount)})` : 'මුදල් ලබාගැනීම'),
      notes: payForm.notes.trim() || (excessAmount > 0 ? `මුදල් ලබාගැනීම (අතිරික්තය: Rs. ${fmt(excessAmount)})` : 'මුදල් ලබාගැනීම'),
      receiptNo: refNo,
      refNo,
      status: 'confirmed',
      source: 'manual',
      date: dateStr,
      time: timeStr,
      timestamp: Date.now(),
      createdAt: nowIso,
      updatedAt: nowIso,
      synced: 0,
      _isPendingSync: true,
      balanceBefore: prevBal,
      balanceAfter: rawNewBal,
      debtBefore: Math.max(0, prevBal),
      debtAfter: newDebt,
      excessAmount: excessAmount,
      advanceAmount: excessAmount,
      isExcess: excessAmount > 0,
    };

    try {
      if (typeof ensureDbOpen === 'function') {
        try { await ensureDbOpen(); } catch {}
      }

      // 1. SAVE TO PC HARD DISK (INDEXEDDB) ACROSS ALL RELEVANT TABLES
      await Promise.all([
        safeSaveToLocalTable('customerTransactions', localRecord),
        safeSaveToLocalTable('transactions', localRecord),
        safeSaveToLocalTable('customerPayments', localRecord),
        safeSaveToLocalTable('payments', localRecord),
      ]);

      await safeLocalDbUpdate('customers', resolvedId, {
        currentBalance: rawNewBal,
        balance: rawNewBal,
        advanceBalance: excessAmount,
        excessAmount: excessAmount,
        lastPaymentAt: nowIso,
        updatedAt: nowIso,
        synced: 0,
      });

      // 2. SIMULTANEOUSLY SAVE TO FIRESTORE CLOUD (IF ONLINE)
      if (isOnline && db && activeUid) {
        try {
          const cloudRecord = {
            ...localRecord,
            uid: activeUid,
            synced: true,
            syncedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          delete cloudRecord._isPendingSync;

          await Promise.all([
            setDoc(doc(db, 'customerTransactions', createdDocId), cloudRecord, { merge: true }),
            setDoc(doc(db, 'transactions', createdDocId), cloudRecord, { merge: true }),
            setDoc(doc(db, 'customerPayments', createdDocId), cloudRecord, { merge: true }),
            updateDoc(doc(db, 'customers', resolvedId), {
              currentBalance: rawNewBal,
              balance: rawNewBal,
              advanceBalance: excessAmount,
              excessAmount: excessAmount,
              lastPaymentAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            }).catch(async () => {
              await setDoc(doc(db, 'customers', resolvedId), {
                currentBalance: rawNewBal,
                balance: rawNewBal,
                advanceBalance: excessAmount,
                excessAmount: excessAmount,
                lastPaymentAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              }, { merge: true });
            }),
          ]);

          localRecord.synced = 1;
          delete localRecord._isPendingSync;
          await safeLocalDbUpdate('customerTransactions', createdDocId, { synced: 1, _isPendingSync: false });
          await safeLocalDbUpdate('transactions', createdDocId, { synced: 1, _isPendingSync: false });
          await safeLocalDbUpdate('customers', resolvedId, { synced: 1 });
        } catch (cloudErr) {
          console.warn('Direct cloud save notice (kept in offline queue):', cloudErr);
        }
      }

      // 3. INSTANT UI STATE UPDATE & AUTO-CALCULATOR
      const normPay = normalizePayment(localRecord, createdDocId);
      normPay.balanceBefore = prevBal;
      normPay.balanceAfter = rawNewBal;
      normPay.excessAmount = excessAmount;
      normPay.advanceAmount = excessAmount;

      setPayments((prev) => [normPay, ...prev]);
      setCustomer((prev) => ({
        ...prev,
        currentBalance: rawNewBal,
        balance: rawNewBal,
        advanceBalance: excessAmount,
        excessAmount: excessAmount,
      }));

      if (onUpdate) onUpdate({ currentBalance: rawNewBal, balance: rawNewBal, advanceBalance: excessAmount });
      setShowAddPayModal(false);
      setPayForm({
        amount: '',
        discount: '',
        paymentMethod: 'cash',
        notes: '',
        date: localDateStr(),
      });

      if (excessAmount > 0) {
        showToast(`✅ ගෙවීම සාර්ථකයි! අතිරික්ත මුදල (Advance): Rs. ${fmt(excessAmount)} ${!isOnline ? '— Offline' : ''}`);
      } else {
        showToast(`✅ මුදල් ලබාගැනීම සාර්ථකව සටහන් විය! (Rs.${fmt(amt)}) ${!isOnline ? '— Offline' : ''}`);
      }

      // 4. Open Print Receipt / WhatsApp Dialog with Previous & New Debt & Excess
      handlePrintPaymentReceipt(normPay);
    } catch (err) {
      console.error('Payment save error:', err);
      alert('මුදල් ලබාගැනීමේ දෝෂයකි: ' + err.message);
    } finally {
      setIsSavingAction(false);
    }
  };

  /* ════════════════════════════════════════
     7. PRINTING & RECEIPT OUTPUT HANDLERS
     (🎯 Bulletproof "පෙර ණය", "නව ණය" සහ "අතිරික්ත මුදල" for InvoiceOutputManager)
  ════════════════════════════════════════ */
  const handlePrintInvoice = (inv) => {
    setOutputInvoice({
      ...inv,
      id: inv.id,
      invoiceNo: inv.invoiceNo,
      customerName: customer?.name || inv.customerName,
      customerPhone: customer?.phone || inv.customerPhone,
      customerAddress: customer?.address || inv.customerAddress,
      customer: {
        id: customer?.id || resolvedId,
        name: customer?.name || inv.customerName,
        phone: customer?.phone || inv.customerPhone,
        address: customer?.address || inv.customerAddress,
        currentBalance: ledgerStats.officialBalance,
        balance: ledgerStats.officialBalance,
        debtBalance: ledgerStats.debtBalance,
        excessBalance: ledgerStats.excessBalance,
      },
    });
  };

  const handlePrintPaymentReceipt = (pay) => {
    const methodMap = {
      cash: 'cash',
      bank: 'etransfer',
      bank_transfer: 'etransfer',
      card: 'card',
      cheque: 'cheque',
    };

    const amt = toNum(pay.amount);
    const disc = toNum(pay.discount);
    const totalDeducted = amt + disc;

    let prevBal = 0;
    let rawNewBal = 0;

    if (pay.balanceBefore !== undefined && pay.balanceAfter !== undefined) {
      prevBal = toNum(pay.balanceBefore);
      rawNewBal = toNum(pay.balanceAfter);
    } else if (pay.balanceAfter !== undefined) {
      rawNewBal = toNum(pay.balanceAfter);
      prevBal = rawNewBal + totalDeducted;
    } else if (pay.balanceBefore !== undefined) {
      prevBal = toNum(pay.balanceBefore);
      rawNewBal = prevBal - totalDeducted;
    } else {
      rawNewBal = toNum(ledgerStats.officialBalance);
      prevBal = rawNewBal + totalDeducted;
    }

    // 🎯 Excess & Remaining Debt Breakdown
    const prevDebt = Math.max(0, prevBal);
    const actualNewDebt = Math.max(0, rawNewBal);
    const excessAmount = rawNewBal < 0 ? Math.abs(rawNewBal) : toNum(pay.excessAmount || 0);

    // Dynamic Remarks string
    const remarksNote = pay.notes ? `${pay.notes}\n` : '';
    const remarksDetails =
      excessAmount > 0
        ? `පෙර ණය: Rs. ${fmt(prevDebt)} | නව ණය: Rs. 0.00 | අතිරික්ත මුදල (Advance): Rs. ${fmt(excessAmount)}`
        : `පෙර ණය: Rs. ${fmt(prevDebt)} | නව ණය: Rs. ${fmt(actualNewDebt)}`;

    const payload = {
      _isReceipt: true,
      isReceipt: true,
      _receiptType: 'payment',
      receiptType: 'payment',
      type: 'payment',
      entryType: 'payment',
      id: pay.id,
      invoiceNo: pay.receiptNo,
      invoiceCode: pay.receiptNo,
      customerName: customer?.name || pay.customerName || 'පාරිභෝගිකයා',
      customerPhone: customer?.phone || pay.customerPhone || '',
      customerAddress: customer?.address || '',
      date: pay.date,
      time: pay.time,
      createdAt: pay.createdAt,
      paymentMethod: methodMap[pay.paymentMethod] || 'cash',
      grossTotal: amt + disc,
      totalDiscount: disc,
      discount: disc,
      discountAmount: disc,
      netAmount: amt,
      payAmount: amt,
      paidAmount: amt,
      amountPaid: amt,
      receivedAmount: amt,

      // Previous Debt Fields (Universal Coverage for Output Manager)
      prevBalance: prevBal,
      previousBalance: prevBal,
      prevDebt: prevDebt,
      previousDebt: prevDebt,
      oldBalance: prevBal,
      oldDebt: prevDebt,
      customerPrevBalance: prevBal,
      customerBalance: prevBal,
      balanceBefore: prevBal,

      // New Debt & Balance Fields
      balance: actualNewDebt,
      currentBalance: rawNewBal,
      newBalance: rawNewBal,
      newDebt: actualNewDebt,
      remainingBalance: actualNewDebt,
      customerNewBalance: rawNewBal,
      balanceAfter: rawNewBal,
      balanceDue: actualNewDebt,
      dueAmount: actualNewDebt,
      totalDue: actualNewDebt,

      // 🌟 Dedicated Excess & Advance Fields (100% Recognized by Invoice Output Templates)
      excessAmount: excessAmount,
      excessBalance: excessAmount,
      advanceAmount: excessAmount,
      advanceBalance: excessAmount,
      overPaidAmount: excessAmount,
      customerAdvance: excessAmount,
      isExcess: excessAmount > 0,
      hasAdvance: excessAmount > 0,

      customer: {
        id: customer?.id || resolvedId,
        customerId: customer?.customerId || customer?.id || resolvedId,
        name: customer?.name || pay.customerName || 'පාරිභෝගිකයා',
        phone: customer?.phone || pay.customerPhone || '',
        address: customer?.address || '',
        prevDebt: prevDebt,
        previousDebt: prevDebt,
        prevBalance: prevBal,
        previousBalance: prevBal,
        oldBalance: prevBal,
        oldDebt: prevDebt,
        customerBalance: prevBal,
        balanceBefore: prevBal,
        newDebt: actualNewDebt,
        newBalance: rawNewBal,
        currentBalance: rawNewBal,
        balance: actualNewDebt,
        balanceAfter: rawNewBal,
        remainingBalance: actualNewDebt,
        totalDue: actualNewDebt,
        excessAmount: excessAmount,
        advanceBalance: excessAmount,
        hasAdvance: excessAmount > 0,
      },
      customerData: {
        id: customer?.id || resolvedId,
        name: customer?.name || pay.customerName || 'පාරිභෝගිකයා',
        phone: customer?.phone || pay.customerPhone || '',
        address: customer?.address || '',
        prevDebt: prevDebt,
        prevBalance: prevBal,
        previousBalance: prevBal,
        currentBalance: rawNewBal,
        balance: actualNewDebt,
        newBalance: rawNewBal,
        newDebt: actualNewDebt,
        excessAmount: excessAmount,
        advanceAmount: excessAmount,
      },
      items: [
        {
          name: 'මුදල් ලබාගැනීම (Payment Received)',
          nameSi: 'ගෙවීම',
          qty: 1,
          sellingPrice: amt,
          lineTotal: amt,
          uom: 'රු.',
        },
        ...(disc > 0
          ? [
              {
                name: 'පියවීමේ වට්ටම (Settlement Discount)',
                nameSi: 'වට්ටම',
                qty: 1,
                sellingPrice: disc,
                lineTotal: disc,
                uom: 'රු.',
              },
            ]
          : []),
      ],
      remarks: `${remarksNote}${remarksDetails}`,
    };

    setOutputInvoice(payload);
  };

  const handlePrintLoanVoucher = (ln) => {
    const amt = toNum(ln.amount);
    let prevBal = 0;
    let newBal = 0;

    if (ln.balanceBefore !== undefined && ln.balanceAfter !== undefined) {
      prevBal = toNum(ln.balanceBefore);
      newBal = toNum(ln.balanceAfter);
    } else if (ln.balanceAfter !== undefined) {
      newBal = toNum(ln.balanceAfter);
      prevBal = newBal - amt;
    } else if (ln.balanceBefore !== undefined) {
      prevBal = toNum(ln.balanceBefore);
      newBal = prevBal + amt;
    } else {
      newBal = toNum(ledgerStats.officialBalance);
      prevBal = newBal - amt;
    }

    const prevDebt = Math.max(0, prevBal);
    const newDebt = Math.max(0, newBal);
    const excessAmount = newBal < 0 ? Math.abs(newBal) : 0;

    const payload = {
      _isReceipt: true,
      isReceipt: true,
      _receiptType: 'credit',
      receiptType: 'credit',
      type: 'credit',
      entryType: 'loan',
      id: ln.id,
      invoiceNo: ln.refNo,
      invoiceCode: ln.refNo,
      customerName: customer?.name || ln.customerName || 'පාරිභෝගිකයා',
      customerPhone: customer?.phone || ln.customerPhone || '',
      customerAddress: customer?.address || '',
      date: ln.date,
      time: ln.time,
      createdAt: ln.createdAt,
      paymentMethod: 'credit',
      grossTotal: amt,
      totalDiscount: 0,
      discount: 0,
      netAmount: amt,
      payAmount: 0,
      paidAmount: 0,
      creditAmount: amt,
      prevBalance: prevBal,
      previousBalance: prevBal,
      prevDebt: prevDebt,
      previousDebt: prevDebt,
      oldBalance: prevBal,
      oldDebt: prevDebt,
      customerPrevBalance: prevBal,
      customerBalance: prevBal,
      balanceBefore: prevBal,
      balance: newDebt,
      currentBalance: newBal,
      newBalance: newBal,
      newDebt: newDebt,
      remainingBalance: newDebt,
      customerNewBalance: newBal,
      balanceAfter: newBal,
      balanceDue: newDebt,
      dueAmount: newDebt,
      totalDue: newDebt,
      excessAmount: excessAmount,
      advanceBalance: excessAmount,
      customer: {
        id: customer?.id || resolvedId,
        customerId: customer?.customerId || customer?.id || resolvedId,
        name: customer?.name || ln.customerName || 'පාරිභෝගිකයා',
        phone: customer?.phone || ln.customerPhone || '',
        address: customer?.address || '',
        prevDebt: prevDebt,
        previousDebt: prevDebt,
        prevBalance: prevBal,
        previousBalance: prevBal,
        oldBalance: prevBal,
        oldDebt: prevDebt,
        customerBalance: prevBal,
        balanceBefore: prevBal,
        newDebt: newDebt,
        newBalance: newBal,
        currentBalance: newBal,
        balance: newDebt,
        balanceAfter: newBal,
        remainingBalance: newDebt,
        totalDue: newDebt,
        excessAmount: excessAmount,
      },
      customerData: {
        id: customer?.id || resolvedId,
        name: customer?.name || ln.customerName || 'පාරිභෝගිකයා',
        phone: customer?.phone || ln.customerPhone || '',
        address: customer?.address || '',
        prevDebt: prevDebt,
        prevBalance: prevBal,
        previousBalance: prevBal,
        currentBalance: newBal,
        balance: newDebt,
        newBalance: newBal,
        newDebt: newDebt,
      },
      items: [
        {
          name: 'ණය එකතු කිරීම (Debt / Credit Addition)',
          nameSi: 'ණය',
          qty: 1,
          sellingPrice: amt,
          lineTotal: amt,
          uom: 'රු.',
        },
      ],
      remarks: ln.notes
        ? `${ln.notes}\nපෙර ණය: Rs. ${fmt(prevDebt)} | නව ණය: Rs. ${fmt(newDebt)}`
        : `පෙර ණය: Rs. ${fmt(prevDebt)} | නව ණය: Rs. ${fmt(newDebt)}`,
    };

    setOutputInvoice(payload);
  };

  const handlePrintFullStatement = () => {
    const statementItems = [
      ...invoices.map((inv) => ({
        name: `බිල්පත ${inv.invoiceNo} (${inv.date})`,
        qty: 1,
        sellingPrice: inv.netAmount,
        lineTotal: inv.netAmount,
        uom: 'බිල්පත',
      })),
      ...loans.map((ln) => ({
        name: `ණය: ${ln.notes} (${ln.date})`,
        qty: 1,
        sellingPrice: ln.amount,
        lineTotal: ln.amount,
        uom: 'ණය',
      })),
      ...payments.map((py) => ({
        name: `මුදල් ගෙවීම (${py.paymentMethod}) - ${py.receiptNo} (${py.date})`,
        qty: 1,
        sellingPrice: -py.amount,
        lineTotal: -py.amount,
        uom: 'ලැබීම',
      })),
    ];

    setOutputInvoice({
      _isStatement: true,
      _receiptType: 'statement',
      id: `stmt_${Date.now()}`,
      invoiceNo: `STMT-${String(customer?.id || 'CUS').slice(-6).toUpperCase()}`,
      invoiceCode: `STATEMENT-${customer?.name || 'CUSTOMER'}`,
      customerName: customer?.name || 'පාරිභෝගිකයා',
      customerPhone: customer?.phone || '',
      customerAddress: customer?.address || '',
      date: fmtDate(new Date()),
      time: fmtTime(new Date()),
      createdAt: new Date().toISOString(),
      paymentMethod: 'statement',
      grossTotal: ledgerStats.totalInvoicesNet + ledgerStats.totalLoansAdded,
      totalDiscount: ledgerStats.totalSettlementDiscounts,
      netAmount: ledgerStats.totalInvoicesNet + ledgerStats.totalLoansAdded,
      payAmount: ledgerStats.totalPaymentsReceived + ledgerStats.totalInvoiceCounterPaid,
      balance: ledgerStats.debtBalance,
      currentBalance: ledgerStats.officialBalance,
      newBalance: ledgerStats.officialBalance,
      customerBalance: ledgerStats.officialBalance,
      excessAmount: ledgerStats.excessBalance,
      advanceBalance: ledgerStats.excessBalance,
      customer: {
        id: customer?.id || resolvedId,
        name: customer?.name || 'පාරිභෝගිකයා',
        phone: customer?.phone || '',
        address: customer?.address || '',
        currentBalance: ledgerStats.officialBalance,
        balance: ledgerStats.debtBalance,
        debtBalance: ledgerStats.debtBalance,
        excessBalance: ledgerStats.excessBalance,
      },
      items: statementItems,
    });
  };

  /* ════════════════════════════════════════
     8. COMBINED TIMELINE
  ════════════════════════════════════════ */
  const combinedTimeline = useMemo(() => {
    const list = [
      ...invoices.map((i) => ({ ...i, entryType: 'invoice' })),
      ...loans.map((l) => ({ ...l, entryType: 'loan' })),
      ...payments.map((p) => ({ ...p, entryType: 'payment' })),
    ];
    return list.sort((a, b) => b.tsMs - a.tsMs);
  }, [invoices, loans, payments]);

  const filteredTimeline = useMemo(() => {
    const q = searchTerm.toLowerCase().trim();
    if (!q) return combinedTimeline;
    return combinedTimeline.filter((item) => {
      const hay = [
        item.invoiceNo,
        item.refNo,
        item.receiptNo,
        item.notes,
        item.date,
        item.paymentMethod,
        item.amount,
        item.netAmount,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [combinedTimeline, searchTerm]);

  // ⚡ DYNAMIC LIVE PREVIEW VALUES FOR MODALS (EXCESS AWARE)
  const liveLoanAmt = toNum(loanForm.amount);
  const liveLoanNewBal = ledgerStats.officialBalance + liveLoanAmt;

  const livePayAmt = toNum(payForm.amount);
  const livePayDisc = toNum(payForm.discount);
  const livePayTotalDeduct = livePayAmt + livePayDisc;
  const liveRawNewBal = ledgerStats.officialBalance - livePayTotalDeduct;
  const livePayRemainingDebt = Math.max(0, liveRawNewBal);
  const livePayExcess = liveRawNewBal < -0.001 ? Math.abs(liveRawNewBal) : 0;

  /* ════════════════════════════════════════
     RENDER
  ════════════════════════════════════════ */
  return (
    <div style={S.container}>
      {toastMsg && <div style={S.toast}>{toastMsg}</div>}

      {/* ── TOP CUSTOMER PROFILE CARD ── */}
      <div style={S.profileCard}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
          
          {/* Avatar with Click to Change/Edit */}
          <div
            onClick={() => setShowEditCustomerModal(true)}
            title="ඡායාරූපය සහ තොරතුරු සංස්කරණය කිරීමට ක්ලික් කරන්න"
            style={{ position: 'relative', cursor: 'pointer', flexShrink: 0 }}
          >
            {customer?.profilePicture || customer?.photoUrl ? (
              <img
                src={customer.profilePicture || customer.photoUrl}
                alt={customer?.name || 'Customer'}
                style={{
                  width: 68,
                  height: 68,
                  borderRadius: '50%',
                  objectFit: 'cover',
                  border: '3px solid #3b82f6',
                  boxShadow: '0 4px 10px rgba(0,0,0,0.12)',
                }}
              />
            ) : (
              <div style={S.avatarPlaceholder}>{(customer?.name || 'C')[0].toUpperCase()}</div>
            )}
            <div style={S.avatarCameraBadge} title="Edit Photo">📷</div>
          </div>

          <div style={{ flex: 1, minWidth: 220 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontSize: 22, fontWeight: 900, color: '#0f172a' }}>
                {customer?.name || 'පාරිභෝගික විස්තර'}
              </h2>
              <button
                onClick={() => setShowEditCustomerModal(true)}
                style={S.btnEditProfile}
                title="පාරිභෝගික තොරතුරු සංස්කරණය කරන්න"
              >
                ✏️ සංස්කරණය
              </button>
              {customer?.nic && <span style={S.badge}>🆔 {customer.nic}</span>}
              {!isOnline && (
                <span style={{ ...S.badge, background: '#fef2f2', color: '#dc2626', border: '1px solid #fecaca' }}>
                  ⚡ Offline Mode (Local DB)
                </span>
              )}
              {syncing && (
                <span style={{ ...S.badge, background: '#fef3c7', color: '#92400e' }}>
                  🔄 Cloud Syncing...
                </span>
              )}
            </div>

            <div style={{ display: 'flex', gap: 16, marginTop: 6, fontSize: 13, color: '#475569', flexWrap: 'wrap' }}>
              {customer?.phone && (
                <span>
                  📞 <strong>{customer.phone}</strong>
                </span>
              )}
              {customer?.address && <span>📍 {customer.address}</span>}
              {customer?.creditLimit > 0 && (
                <span>🛡️ ණය සීමාව: <strong>Rs. {fmt(customer.creditLimit)}</strong></span>
              )}
            </div>
          </div>

          {/* Current Debt or Advance Badge & Action Controls */}
          <div style={{ textAlign: 'right', display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-end' }}>
            <div>
              <div style={{ fontSize: 11, fontWeight: 800, color: '#64748b', textTransform: 'uppercase' }}>
                {ledgerStats.isExcess
                  ? 'අතිරික්ත / අත්තිකාරම් ශේෂය (Advance Credit)'
                  : 'වත්මන් ණය ශේෂය (Current Balance)'}
              </div>
              <div
                style={{
                  fontSize: 24,
                  fontWeight: 900,
                  color: ledgerStats.isExcess
                    ? '#0284c7'
                    : ledgerStats.officialBalance > 0.01
                    ? '#dc2626'
                    : '#16a34a',
                }}
              >
                {ledgerStats.isExcess
                  ? `+ Rs. ${fmt(ledgerStats.excessBalance)} (අතිරික්ත)`
                  : `Rs. ${fmt(ledgerStats.officialBalance)}`}
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button onClick={() => setShowAddPayModal(true)} style={S.btnPay}>
                💵 මුදල් ලබාගැනීම
              </button>
              <button onClick={() => setShowAddLoanModal(true)} style={S.btnLoan}>
                ➕ ණය එකතු කිරීම
              </button>
              <button
                onClick={handleReconcileBalance}
                disabled={syncing}
                style={S.btnSync}
                title="ශේෂය නැවත ගණනය කර Sync කරන්න"
              >
                🔄 Sync
              </button>
              <button onClick={handlePrintFullStatement} style={S.btnStmt}>
                📄 ප්‍රකාශනය
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* ── STATS OVERVIEW CARDS ── */}
      <div style={S.statsGrid}>
        <div style={{ ...S.statBox, background: '#eff6ff', borderColor: '#bfdbfe' }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#1e40af' }}>
            🧾 බිල්පත් ({ledgerStats.totalInvoicesCount})
          </div>
          <div style={{ fontSize: 18, fontWeight: 900, color: '#2563eb', marginTop: 4 }}>
            Rs. {fmt(ledgerStats.totalInvoicesNet)}
          </div>
          <div style={{ fontSize: 11, color: '#60a5fa', marginTop: 2 }}>
            හිඟ: Rs.{fmt(ledgerStats.totalInvoiceDebtAdded)}
          </div>
        </div>

        <div style={{ ...S.statBox, background: '#fff7ed', borderColor: '#fed7aa' }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#9a3412' }}>
            ➕ එකතු කළ ණය ({ledgerStats.totalLoansCount})
          </div>
          <div style={{ fontSize: 18, fontWeight: 900, color: '#ea580c', marginTop: 4 }}>
            Rs. {fmt(ledgerStats.totalLoansAdded)}
          </div>
          <div style={{ fontSize: 11, color: '#fb923c', marginTop: 2 }}>අමතර ණය මුදල්</div>
        </div>

        <div style={{ ...S.statBox, background: '#f0fdf4', borderColor: '#bbf7d0' }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#166534' }}>
            💵 මුදල් ලැබීම් ({ledgerStats.totalPaymentsCount})
          </div>
          <div style={{ fontSize: 18, fontWeight: 900, color: '#16a34a', marginTop: 4 }}>
            Rs. {fmt(ledgerStats.totalPaymentsReceived)}
          </div>
          <div style={{ fontSize: 11, color: '#4ade80', marginTop: 2 }}>
            වට්ටම්: Rs.{fmt(ledgerStats.totalSettlementDiscounts)}
          </div>
        </div>

        {/* Dynamic Card: Debt Due OR Excess Advance */}
        {ledgerStats.isExcess ? (
          <div style={{ ...S.statBox, background: '#f0f9ff', borderColor: '#bae6fd' }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: '#0369a1' }}>💰 අතිරික්ත මුදල (Advance)</div>
            <div style={{ fontSize: 18, fontWeight: 900, color: '#0284c7', marginTop: 4 }}>
              Rs. {fmt(ledgerStats.excessBalance)}
            </div>
            <div style={{ fontSize: 11, color: '#38bdf8', marginTop: 2 }}>පාරිභෝගික අත්තිකාරම්</div>
          </div>
        ) : (
          <div style={{ ...S.statBox, background: '#fef2f2', borderColor: '#fecaca' }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: '#991b1b' }}>⚖️ පියවීමට ඇති ශේෂය</div>
            <div style={{ fontSize: 18, fontWeight: 900, color: '#dc2626', marginTop: 4 }}>
              Rs. {fmt(ledgerStats.officialBalance)}
            </div>
            <div style={{ fontSize: 11, color: '#f87171', marginTop: 2 }}>නියමිත ගෙවීම</div>
          </div>
        )}
      </div>

      {/* ── TABS & SEARCH BAR ── */}
      <div style={S.tabsContainer}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {[
            { id: 'all', label: `📑 සියල්ල (${combinedTimeline.length})` },
            { id: 'invoices', label: `🧾 බිල්පත් (${invoices.length})` },
            { id: 'loans', label: `➕ ණය එකතු කිරීම් (${loans.length})` },
            { id: 'payments', label: `💵 මුදල් ලබාගැනීම් (${payments.length})` },
          ].map((tb) => (
            <button
              key={tb.id}
              onClick={() => setActiveTab(tb.id)}
              style={{
                ...S.tabBtn,
                background: activeTab === tb.id ? '#2563eb' : '#f1f5f9',
                color: activeTab === tb.id ? '#ffffff' : '#475569',
              }}
            >
              {tb.label}
            </button>
          ))}
        </div>
        <div style={{ position: 'relative', minWidth: 220 }}>
          <input
            type="text"
            placeholder="ගනුදෙනු සොයන්න..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            style={S.searchInput}
          />
        </div>
      </div>

      {/* ── DATA TABLES ACCORDING TO ACTIVE TAB ── */}
      <div style={S.tableCard}>
        {loading ? (
          <div style={{ padding: 40, textAlign: 'center', color: '#64748b', fontWeight: 700 }}>
            ⏳ ගනුදෙනු පූරණය වෙමින් පවතී...
          </div>
        ) : activeTab === 'all' ? (
          /* ── TAB 1: ALL LEDGER TIMELINE ── */
          <table style={S.table}>
            <thead>
              <tr style={S.thRow}>
                <th style={S.th}>දිනය & වේලාව</th>
                <th style={S.th}>වර්ගය</th>
                <th style={S.th}>අංකය / සටහන</th>
                <th style={{ ...S.th, textAlign: 'right' }}>ණය එකතු වීම (+)</th>
                <th style={{ ...S.th, textAlign: 'right' }}>මුදල් ලැබීම (-)</th>
                <th style={{ ...S.th, textAlign: 'center' }}>ක්‍රියා</th>
              </tr>
            </thead>
            <tbody>
              {filteredTimeline.length === 0 ? (
                <tr>
                  <td colSpan={6} style={S.emptyTd}>
                    ගනුදෙනු කිසිවක් හමු නොවීය.
                  </td>
                </tr>
              ) : (
                filteredTimeline.map((item, idx) => {
                  const isInv = item.entryType === 'invoice';
                  const isLoan = item.entryType === 'loan';
                  const isPay = item.entryType === 'payment';
                  return (
                    <tr key={item.id || idx} style={S.tr}>
                      <td style={S.td}>
                        <div style={{ fontWeight: 800, color: '#1e293b' }}>{item.date}</div>
                        <div style={{ fontSize: 11, color: '#64748b' }}>{item.time}</div>
                      </td>
                      <td style={S.td}>
                        {isInv && (
                          <span style={{ ...S.typeBadge, background: '#dbeafe', color: '#1e40af' }}>
                            🧾 බිල්පත
                          </span>
                        )}
                        {isLoan && (
                          <span style={{ ...S.typeBadge, background: '#ffedd5', color: '#9a3412' }}>
                            ➕ ණය
                          </span>
                        )}
                        {isPay && (
                          <span style={{ ...S.typeBadge, background: '#dcfce7', color: '#166534' }}>
                            💵 මුදල් ලැබීම
                          </span>
                        )}
                      </td>
                      <td style={S.td}>
                        <div style={{ fontWeight: 800, color: '#0f172a' }}>
                          {item.invoiceNo || item.refNo || item.receiptNo || '-'}
                        </div>
                        <div style={{ fontSize: 11, color: '#64748b' }}>
                          {item.notes || (isInv ? `${item.items?.length || 0} අයිතම` : '-')}
                        </div>
                      </td>
                      <td style={{ ...S.td, textAlign: 'right', fontWeight: 800, color: '#dc2626' }}>
                        {isInv && item.netAmount > 0 && `+Rs. ${fmt(item.netAmount)}`}
                        {isLoan && item.amount > 0 && `+Rs. ${fmt(item.amount)}`}
                        {isPay && '-'}
                      </td>
                      <td style={{ ...S.td, textAlign: 'right', fontWeight: 800, color: '#16a34a' }}>
                        {isPay && `-Rs. ${fmt(item.amount)}`}
                        {isInv && item.payAmount > 0 && `-Rs. ${fmt(item.payAmount)} (Counter)`}
                        {isLoan && '-'}
                      </td>
                      <td style={{ ...S.td, textAlign: 'center' }}>
                        {isInv && (
                          <button onClick={() => handlePrintInvoice(item)} style={S.actionBtn}>
                            🖨️ බිල
                          </button>
                        )}
                        {isLoan && (
                          <button onClick={() => handlePrintLoanVoucher(item)} style={S.actionBtn}>
                            🖨️ වවුචරය
                          </button>
                        )}
                        {isPay && (
                          <button onClick={() => handlePrintPaymentReceipt(item)} style={S.actionBtn}>
                            🖨️ රිසිට්පත
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        ) : activeTab === 'invoices' ? (
          /* ── TAB 2: INVOICES ONLY ── */
          <table style={S.table}>
            <thead>
              <tr style={S.thRow}>
                <th style={S.th}>දිනය & වේලාව</th>
                <th style={S.th}>බිල්පත් අංකය</th>
                <th style={S.th}>අයිතම</th>
                <th style={{ ...S.th, textAlign: 'right' }}>මුළු වටිනාකම</th>
                <th style={{ ...S.th, textAlign: 'right' }}>ගෙවූ මුදල</th>
                <th style={{ ...S.th, textAlign: 'right' }}>ණය ශේෂය</th>
                <th style={{ ...S.th, textAlign: 'center' }}>ක්‍රියා</th>
              </tr>
            </thead>
            <tbody>
              {invoices.length === 0 ? (
                <tr>
                  <td colSpan={7} style={S.emptyTd}>
                    බිල්පත් කිසිවක් හමු නොවීය.
                  </td>
                </tr>
              ) : (
                invoices.map((inv, idx) => (
                  <tr key={inv.id || idx} style={S.tr}>
                    <td style={S.td}>
                      <div style={{ fontWeight: 800 }}>{inv.date}</div>
                      <div style={{ fontSize: 11, color: '#64748b' }}>{inv.time}</div>
                    </td>
                    <td style={{ ...S.td, fontWeight: 800, color: '#2563eb' }}>{inv.invoiceNo}</td>
                    <td style={S.td}>
                      <div style={{ fontSize: 12 }}>
                        {inv.items
                          ?.map((it) => it.name)
                          .filter(Boolean)
                          .slice(0, 2)
                          .join(', ') || '-'}
                      </div>
                      <div style={{ fontSize: 11, color: '#94a3b8' }}>{inv.items?.length || 0} අයිතම</div>
                    </td>
                    <td style={{ ...S.td, textAlign: 'right', fontWeight: 800 }}>Rs. {fmt(inv.netAmount)}</td>
                    <td style={{ ...S.td, textAlign: 'right', color: '#16a34a', fontWeight: 700 }}>
                      Rs. {fmt(inv.payAmount)}
                    </td>
                    <td
                      style={{
                        ...S.td,
                        textAlign: 'right',
                        color: inv.balance > 0 ? '#dc2626' : '#64748b',
                        fontWeight: 800,
                      }}
                    >
                      Rs. {fmt(inv.balance)}
                    </td>
                    <td style={{ ...S.td, textAlign: 'center' }}>
                      <button onClick={() => handlePrintInvoice(inv)} style={S.actionBtn}>
                        🖨️ View & Print
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        ) : activeTab === 'loans' ? (
          /* ── TAB 3: LOANS / DEBTS ONLY ── */
          <table style={S.table}>
            <thead>
              <tr style={S.thRow}>
                <th style={S.th}>දිනය & වේලාව</th>
                <th style={S.th}>අංකය</th>
                <th style={S.th}>හේතුව / සටහන</th>
                <th style={{ ...S.th, textAlign: 'right' }}>ණය මුදල</th>
                <th style={{ ...S.th, textAlign: 'center' }}>ක්‍රියා</th>
              </tr>
            </thead>
            <tbody>
              {loans.length === 0 ? (
                <tr>
                  <td colSpan={5} style={S.emptyTd}>
                    ණය එකතු කිරීම් කිසිවක් හමු නොවීය.
                  </td>
                </tr>
              ) : (
                loans.map((ln, idx) => (
                  <tr key={ln.id || idx} style={S.tr}>
                    <td style={S.td}>
                      <div style={{ fontWeight: 800 }}>{ln.date}</div>
                      <div style={{ fontSize: 11, color: '#64748b' }}>{ln.time}</div>
                    </td>
                    <td style={{ ...S.td, fontWeight: 800, color: '#ea580c' }}>{ln.refNo}</td>
                    <td style={{ ...S.td, fontWeight: 600 }}>{ln.notes}</td>
                    <td style={{ ...S.td, textAlign: 'right', fontWeight: 900, color: '#dc2626', fontSize: 15 }}>
                      Rs. {fmt(ln.amount)}
                    </td>
                    <td style={{ ...S.td, textAlign: 'center' }}>
                      <button onClick={() => handlePrintLoanVoucher(ln)} style={S.actionBtn}>
                        🖨️ වවුචරය Print
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        ) : (
          /* ── TAB 4: PAYMENTS ONLY ── */
          <table style={S.table}>
            <thead>
              <tr style={S.thRow}>
                <th style={S.th}>දිනය & වේලාව</th>
                <th style={S.th}>රිසිට්පත් අංකය</th>
                <th style={S.th}>ක්‍රමය / මාර්ගය</th>
                <th style={S.th}>සටහන</th>
                <th style={{ ...S.th, textAlign: 'right' }}>ලැබුණු මුදල</th>
                <th style={{ ...S.th, textAlign: 'right' }}>වට්ටම</th>
                <th style={{ ...S.th, textAlign: 'center' }}>ක්‍රියා</th>
              </tr>
            </thead>
            <tbody>
              {payments.length === 0 ? (
                <tr>
                  <td colSpan={7} style={S.emptyTd}>
                    මුදල් ලබාගැනීම් කිසිවක් හමු නොවීය.
                  </td>
                </tr>
              ) : (
                payments.map((py, idx) => (
                  <tr key={py.id || idx} style={S.tr}>
                    <td style={S.td}>
                      <div style={{ fontWeight: 800 }}>{py.date}</div>
                      <div style={{ fontSize: 11, color: '#64748b' }}>{py.time}</div>
                    </td>
                    <td style={{ ...S.td, fontWeight: 800, color: '#16a34a' }}>{py.receiptNo}</td>
                    <td style={{ ...S.td, textTransform: 'uppercase', fontWeight: 700 }}>
                      {py.paymentMethod} {py.source === 'customer_portal' ? '🌐 Portal' : ''}
                    </td>
                    <td style={S.td}>{py.notes}</td>
                    <td style={{ ...S.td, textAlign: 'right', fontWeight: 900, color: '#16a34a', fontSize: 15 }}>
                      Rs. {fmt(py.amount)}
                    </td>
                    <td style={{ ...S.td, textAlign: 'right', color: '#64748b', fontWeight: 700 }}>
                      {py.discount > 0 ? `Rs. ${fmt(py.discount)}` : '-'}
                    </td>
                    <td style={{ ...S.td, textAlign: 'center' }}>
                      <button onClick={() => handlePrintPaymentReceipt(py)} style={S.actionBtn}>
                        🖨️ රිසිට්පත Print
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}
      </div>

      {/* ── MODAL: EDIT CUSTOMER DETAILS & PROFILE PICTURE ── */}
      {showEditCustomerModal && (
        <div style={S.modalOverlay}>
          <div style={{ ...S.modalBox, maxWidth: 520, maxHeight: '90vh', overflowY: 'auto' }}>
            <div style={S.modalHead}>
              <h3 style={{ margin: 0, fontSize: 18, color: '#0f172a' }}>
                ✏️ පාරිභෝගික තොරතුරු සංස්කරණය (Edit Customer)
              </h3>
              <button onClick={() => setShowEditCustomerModal(false)} style={S.closeModalBtn}>
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveCustomerProfile} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {/* Photo Upload & Preview Section */}
              <div style={S.photoSectionBox}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                  {customerForm.profilePicture ? (
                    <img
                      src={customerForm.profilePicture}
                      alt="Profile Preview"
                      style={{
                        width: 72,
                        height: 72,
                        borderRadius: '50%',
                        objectFit: 'cover',
                        border: '3px solid #3b82f6',
                      }}
                    />
                  ) : (
                    <div style={{ ...S.avatarPlaceholder, width: 72, height: 72, fontSize: 28 }}>
                      {(customerForm.name || 'C')[0]?.toUpperCase() || 'C'}
                    </div>
                  )}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1 }}>
                    <div style={{ fontSize: 13, fontWeight: 800, color: '#1e293b' }}>
                      පාරිභෝගික ඡායාරූපය (Profile Photo)
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        style={S.btnUploadPhoto}
                      >
                        📷 ඡායාරූපය තෝරන්න
                      </button>
                      {customerForm.profilePicture && (
                        <button
                          type="button"
                          onClick={handleRemovePhoto}
                          style={S.btnRemovePhoto}
                        >
                          🗑️ ඉවත් කරන්න
                        </button>
                      )}
                    </div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      onChange={handlePhotoSelect}
                      style={{ display: 'none' }}
                    />
                    <div style={{ fontSize: 11, color: '#64748b' }}>
                      * කුඩා ඡායාරූපයක් ස්වයංක්‍රීයව සකස් වේ (Offline/Cloud Safe)
                    </div>
                  </div>
                </div>
              </div>

              {/* Form Fields */}
              <div>
                <label style={S.label}>පාරිභෝගිකයාගේ නම (Customer Name) *</label>
                <input
                  type="text"
                  required
                  placeholder="නම ඇතුළත් කරන්න"
                  value={customerForm.name}
                  onChange={(e) => setCustomerForm({ ...customerForm, name: e.target.value })}
                  style={S.input}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={S.label}>දුරකථන අංකය (Phone) *</label>
                  <input
                    type="tel"
                    required
                    placeholder="07XXXXXXXX"
                    value={customerForm.phone}
                    onChange={(e) => setCustomerForm({ ...customerForm, phone: e.target.value })}
                    style={S.input}
                  />
                </div>
                <div>
                  <label style={S.label}>ජාතික හැඳුනුම්පත (NIC)</label>
                  <input
                    type="text"
                    placeholder="NIC අංකය"
                    value={customerForm.nic}
                    onChange={(e) => setCustomerForm({ ...customerForm, nic: e.target.value })}
                    style={S.input}
                  />
                </div>
              </div>

              <div>
                <label style={S.label}>ලිපිනය (Address)</label>
                <input
                  type="text"
                  placeholder="පාරිභෝගික ලිපිනය"
                  value={customerForm.address}
                  onChange={(e) => setCustomerForm({ ...customerForm, address: e.target.value })}
                  style={S.input}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={S.label}>ණය සීමාව (Credit Limit Rs.)</label>
                  <input
                    type="number"
                    step="0.01"
                    placeholder="0.00"
                    value={customerForm.creditLimit}
                    onChange={(e) => setCustomerForm({ ...customerForm, creditLimit: e.target.value })}
                    style={S.input}
                  />
                </div>
                <div>
                  <label style={S.label}>පාරිභෝගික ID</label>
                  <input
                    type="text"
                    disabled
                    value={customer?.customerId || resolvedId}
                    style={{ ...S.input, background: '#f8fafc', color: '#94a3b8' }}
                  />
                </div>
              </div>

              <div>
                <label style={S.label}>සටහන් (Notes / Remarks)</label>
                <textarea
                  rows={2}
                  placeholder="අමතර සටහන් තිබේ නම් ඇතුළත් කරන්න..."
                  value={customerForm.notes}
                  onChange={(e) => setCustomerForm({ ...customerForm, notes: e.target.value })}
                  style={{ ...S.input, resize: 'vertical' }}
                />
              </div>

              <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
                <button
                  type="button"
                  onClick={() => setShowEditCustomerModal(false)}
                  style={S.btnCancel}
                >
                  අවලංගු කරන්න
                </button>
                <button
                  type="submit"
                  disabled={isSavingCustomer}
                  style={S.btnSaveCustomer}
                >
                  {isSavingCustomer ? 'සුරකිමින්...' : '💾 තොරතුරු සුරකින්න'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── MODAL 1: ADD MANUAL DEBT / LOAN ── */}
      {showAddLoanModal && (
        <div style={S.modalOverlay}>
          <div style={S.modalBox}>
            <div style={S.modalHead}>
              <h3 style={{ margin: 0, fontSize: 18, color: '#0f172a' }}>➕ ණය එකතු කිරීම (Add Debt/Credit)</h3>
              <button onClick={() => setShowAddLoanModal(false)} style={S.closeModalBtn}>
                ✕
              </button>
            </div>
            <form onSubmit={handleAddLoanSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <label style={S.label}>ණය මුදල (Amount Rs.) *</label>
                <input
                  type="number"
                  step="0.01"
                  required
                  autoFocus
                  placeholder="0.00"
                  value={loanForm.amount}
                  onChange={(e) => setLoanForm({ ...loanForm, amount: e.target.value })}
                  style={{ ...S.input, fontSize: 20, fontWeight: 800, color: '#dc2626' }}
                />
              </div>

              {/* ⚡ REALTIME DYNAMIC LIVE BALANCE PREVIEW CARD */}
              <div style={S.previewCard}>
                <div style={S.previewRow}>
                  <span style={S.previewLabel}>වත්මන් ශේෂය (Current Balance):</span>
                  <span style={S.previewVal}>
                    {ledgerStats.isExcess
                      ? `+ Rs. ${fmt(ledgerStats.excessBalance)} (අතිරික්ත)`
                      : `Rs. ${fmt(ledgerStats.officialBalance)}`}
                  </span>
                </div>
                <div style={S.previewRow}>
                  <span style={{ ...S.previewLabel, color: '#ea580c' }}>එකතු වන ණය මුදල (+):</span>
                  <span style={{ ...S.previewVal, color: '#ea580c', fontWeight: 800 }}>
                    + Rs. {fmt(liveLoanAmt)}
                  </span>
                </div>
                <div style={{ ...S.previewRow, borderTop: '2px dashed #fed7aa', paddingTop: 8, marginTop: 4 }}>
                  <span style={{ ...S.previewLabel, fontWeight: 900, color: '#0f172a', fontSize: 13 }}>
                    නව ශේෂය (New Balance):
                  </span>
                  <span
                    style={{
                      ...S.previewVal,
                      fontWeight: 900,
                      color: liveLoanNewBal < 0 ? '#0284c7' : '#dc2626',
                      fontSize: 17,
                    }}
                  >
                    {liveLoanNewBal < 0
                      ? `+ Rs. ${fmt(Math.abs(liveLoanNewBal))} (අතිරික්ත)`
                      : `Rs. ${fmt(liveLoanNewBal)}`}
                  </span>
                </div>
              </div>

              <div>
                <label style={S.label}>දිනය</label>
                <input
                  type="date"
                  value={loanForm.date}
                  onChange={(e) => setLoanForm({ ...loanForm, date: e.target.value })}
                  style={S.input}
                />
              </div>

              <div>
                <label style={S.label}>හේතුව / විස්තරය (Reason / Notes)</label>
                <input
                  type="text"
                  placeholder="උදා: බඩු රැගෙන යාම හෝ අත්තිකාරම් ණය"
                  value={loanForm.notes}
                  onChange={(e) => setLoanForm({ ...loanForm, notes: e.target.value })}
                  style={S.input}
                />
              </div>

              <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
                <button type="button" onClick={() => setShowAddLoanModal(false)} style={S.btnCancel}>
                  අවලංගු කරන්න
                </button>
                <button type="submit" disabled={isSavingAction} style={S.btnSaveLoan}>
                  {isSavingAction ? 'සුරකිමින්...' : 'ණය සුරකින්න & Print'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── MODAL 2: RECEIVE CUSTOMER PAYMENT (EXCESS PREVIEW AWARE) ── */}
      {showAddPayModal && (
        <div style={S.modalOverlay}>
          <div style={S.modalBox}>
            <div style={S.modalHead}>
              <h3 style={{ margin: 0, fontSize: 18, color: '#0f172a' }}>💵 මුදල් ලබාගැනීම (Receive Payment)</h3>
              <button onClick={() => setShowAddPayModal(false)} style={S.closeModalBtn}>
                ✕
              </button>
            </div>

            <form onSubmit={handleReceivePaymentSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <label style={S.label}>ලැබුණු මුදල (Amount Paid Rs.) *</label>
                <input
                  type="number"
                  step="0.01"
                  required
                  autoFocus
                  placeholder="0.00"
                  value={payForm.amount}
                  onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })}
                  style={{ ...S.input, fontSize: 20, fontWeight: 800, color: '#16a34a' }}
                />
              </div>

              <div>
                <label style={S.label}>පියවීමේ වට්ටම (Settlement Discount Rs.)</label>
                <input
                  type="number"
                  step="0.01"
                  placeholder="0.00"
                  value={payForm.discount}
                  onChange={(e) => setPayForm({ ...payForm, discount: e.target.value })}
                  style={S.input}
                />
              </div>

              {/* ⚡ REALTIME DYNAMIC LIVE BALANCE PREVIEW CARD (EXCESS / ADVANCE HIGHLIGHT) */}
              <div style={{ ...S.previewCard, background: '#f0fdf4', borderColor: '#bbf7d0' }}>
                <div style={S.previewRow}>
                  <span style={S.previewLabel}>වත්මන් ශේෂය (Current Balance):</span>
                  <span style={S.previewVal}>
                    {ledgerStats.isExcess
                      ? `+ Rs. ${fmt(ledgerStats.excessBalance)} (අතිරික්ත)`
                      : `Rs. ${fmt(ledgerStats.officialBalance)}`}
                  </span>
                </div>
                <div style={S.previewRow}>
                  <span style={{ ...S.previewLabel, color: '#16a34a' }}>ලැබෙන මුදල (-):</span>
                  <span style={{ ...S.previewVal, color: '#16a34a', fontWeight: 800 }}>
                    - Rs. {fmt(livePayAmt)}
                  </span>
                </div>
                {livePayDisc > 0 && (
                  <div style={S.previewRow}>
                    <span style={{ ...S.previewLabel, color: '#64748b' }}>පියවීමේ වට්ටම (-):</span>
                    <span style={{ ...S.previewVal, color: '#64748b' }}>
                      - Rs. {fmt(livePayDisc)}
                    </span>
                  </div>
                )}

                <div style={{ ...S.previewRow, borderTop: '2px dashed #bbf7d0', paddingTop: 8, marginTop: 4 }}>
                  <span style={{ ...S.previewLabel, fontWeight: 900, color: '#0f172a', fontSize: 13 }}>
                    නව ඉතිරි ණය (Remaining Debt):
                  </span>
                  <span
                    style={{
                      ...S.previewVal,
                      fontWeight: 900,
                      color: livePayRemainingDebt > 0 ? '#dc2626' : '#16a34a',
                      fontSize: 17,
                    }}
                  >
                    Rs. {fmt(livePayRemainingDebt)}
                  </span>
                </div>

                {/* 🌟 VIVID EXCESS / ADVANCE PREVIEW ALERT */}
                {livePayExcess > 0 && (
                  <div
                    style={{
                      marginTop: 8,
                      padding: '8px 12px',
                      background: '#eff6ff',
                      borderRadius: 8,
                      border: '1.5px solid #bfdbfe',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <span style={{ fontSize: 12, fontWeight: 900, color: '#1e40af' }}>
                      🌟 අතිරික්ත මුදල (Advance Credit):
                    </span>
                    <span style={{ fontSize: 15, fontWeight: 900, color: '#2563eb' }}>
                      Rs. {fmt(livePayExcess)}
                    </span>
                  </div>
                )}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={S.label}>ගෙවීම් ක්‍රමය</label>
                  <select
                    value={payForm.paymentMethod}
                    onChange={(e) => setPayForm({ ...payForm, paymentMethod: e.target.value })}
                    style={S.input}
                  >
                    <option value="cash">💵 Cash (මුදල්)</option>
                    <option value="card">💳 Card (කාඩ්පත්)</option>
                    <option value="bank_transfer">🏦 Bank Transfer</option>
                    <option value="cheque">📝 Cheque (චෙක්පත්)</option>
                  </select>
                </div>
                <div>
                  <label style={S.label}>දිනය</label>
                  <input
                    type="date"
                    value={payForm.date}
                    onChange={(e) => setPayForm({ ...payForm, date: e.target.value })}
                    style={S.input}
                  />
                </div>
              </div>

              <div>
                <label style={S.label}>සටහන් (Notes)</label>
                <input
                  type="text"
                  placeholder="සටහනක් ඇතුළත් කරන්න..."
                  value={payForm.notes}
                  onChange={(e) => setPayForm({ ...payForm, notes: e.target.value })}
                  style={S.input}
                />
              </div>

              <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
                <button type="button" onClick={() => setShowAddPayModal(false)} style={S.btnCancel}>
                  අවලංගු කරන්න
                </button>
                <button type="submit" disabled={isSavingAction} style={S.btnSavePay}>
                  {isSavingAction ? 'සුරකිමින්...' : 'ගෙවීම සුරකින්න & Print'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── 🖨️ INVOICE OUTPUT MANAGER (RECEIPT & WHATSAPP PRINT DIALOG) ── */}
      {outputInvoice && (
        <InvoiceOutputManager
          invoice={outputInvoice}
          invoiceData={outputInvoice}
          isOpen={Boolean(outputInvoice)}
          initialMode="whatsapp"
          onClose={() => setOutputInvoice(null)}
        />
      )}
    </div>
  );
}

/* ════════════════════════════════════════
   STYLES
════════════════════════════════════════ */
const S = {
  container: { padding: '16px 20px', background: '#f8fafc', minHeight: '100%', fontFamily: 'sans-serif' },
  toast: {
    position: 'fixed',
    top: 20,
    left: '50%',
    transform: 'translateX(-50%)',
    background: '#0f172a',
    color: '#ffffff',
    padding: '10px 22px',
    borderRadius: 10,
    zIndex: 10005,
    fontWeight: 800,
    fontSize: 14,
    boxShadow: '0 10px 30px rgba(0,0,0,0.25)',
  },
  profileCard: {
    background: '#ffffff',
    padding: 18,
    borderRadius: 16,
    border: '1px solid #e2e8f0',
    boxShadow: '0 4px 6px -1px rgba(0,0,0,0.04)',
    marginBottom: 16,
  },
  avatarPlaceholder: {
    width: 68,
    height: 68,
    borderRadius: '50%',
    background: 'linear-gradient(135deg,#3b82f6,#2563eb)',
    color: '#ffffff',
    fontSize: 26,
    fontWeight: 900,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow: '0 4px 10px rgba(37,99,235,0.25)',
  },
  avatarCameraBadge: {
    position: 'absolute',
    bottom: -2,
    right: -2,
    background: '#ffffff',
    borderRadius: '50%',
    width: 24,
    height: 24,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: 12,
    border: '1.5px solid #cbd5e1',
    boxShadow: '0 2px 4px rgba(0,0,0,0.1)',
  },
  btnEditProfile: {
    padding: '4px 10px',
    background: '#f1f5f9',
    color: '#334155',
    border: '1px solid #cbd5e1',
    borderRadius: 8,
    fontSize: 12,
    fontWeight: 800,
    cursor: 'pointer',
    transition: 'all 0.15s ease',
  },
  badge: {
    background: '#f1f5f9',
    color: '#475569',
    padding: '3px 8px',
    borderRadius: 6,
    fontSize: 12,
    fontWeight: 700,
  },
  statsGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
    gap: 12,
    marginBottom: 16,
  },
  statBox: {
    padding: 14,
    borderRadius: 12,
    border: '2px solid',
  },
  tabsContainer: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
    flexWrap: 'wrap',
    gap: 10,
  },
  tabBtn: {
    padding: '8px 16px',
    border: 'none',
    borderRadius: 10,
    fontWeight: 800,
    fontSize: 13,
    cursor: 'pointer',
    transition: 'all 0.15s ease',
  },
  searchInput: {
    padding: '8px 14px',
    borderRadius: 10,
    border: '2px solid #e2e8f0',
    fontSize: 13,
    width: '100%',
    boxSizing: 'border-box',
    background: '#ffffff',
  },
  tableCard: {
    background: '#ffffff',
    borderRadius: 14,
    border: '1px solid #e2e8f0',
    overflowX: 'auto',
    boxShadow: '0 4px 6px -1px rgba(0,0,0,0.03)',
  },
  table: {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: 13,
  },
  thRow: { background: '#f8fafc', borderBottom: '2px solid #e2e8f0' },
  th: { padding: '12px 14px', textAlign: 'left', fontWeight: 800, color: '#475569', fontSize: 12 },
  tr: { borderBottom: '1px solid #f1f5f9', transition: 'background 0.1s ease' },
  td: { padding: '12px 14px', color: '#1e293b', verticalAlign: 'middle' },
  emptyTd: { padding: 40, textAlign: 'center', color: '#94a3b8', fontWeight: 700 },
  typeBadge: { padding: '4px 8px', borderRadius: 6, fontSize: 11, fontWeight: 800, display: 'inline-block' },
  actionBtn: {
    padding: '6px 12px',
    background: '#eff6ff',
    color: '#2563eb',
    border: '1px solid #bfdbfe',
    borderRadius: 8,
    fontWeight: 800,
    fontSize: 11,
    cursor: 'pointer',
  },
  btnPay: {
    padding: '8px 14px',
    background: 'linear-gradient(135deg,#10b981,#059669)',
    color: '#ffffff',
    border: 'none',
    borderRadius: 8,
    fontWeight: 800,
    fontSize: 12,
    cursor: 'pointer',
    boxShadow: '0 2px 6px rgba(16,185,129,0.3)',
  },
  btnLoan: {
    padding: '8px 14px',
    background: 'linear-gradient(135deg,#f97316,#ea580c)',
    color: '#ffffff',
    border: 'none',
    borderRadius: 8,
    fontWeight: 800,
    fontSize: 12,
    cursor: 'pointer',
    boxShadow: '0 2px 6px rgba(249,115,22,0.3)',
  },
  btnSync: {
    padding: '8px 12px',
    background: '#f1f5f9',
    color: '#334155',
    border: '1px solid #cbd5e1',
    borderRadius: 8,
    fontWeight: 800,
    fontSize: 12,
    cursor: 'pointer',
  },
  btnStmt: {
    padding: '8px 14px',
    background: '#1e293b',
    color: '#ffffff',
    border: 'none',
    borderRadius: 8,
    fontWeight: 800,
    fontSize: 12,
    cursor: 'pointer',
  },
  modalOverlay: {
    position: 'fixed',
    inset: 0,
    background: 'rgba(15,23,42,0.65)',
    backdropFilter: 'blur(4px)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 10001,
    padding: 16,
  },
  modalBox: {
    background: '#ffffff',
    borderRadius: 18,
    padding: 22,
    width: '100%',
    maxWidth: 440,
    boxShadow: '0 20px 40px rgba(0,0,0,0.25)',
  },
  modalHead: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 },
  closeModalBtn: { background: '#f1f5f9', border: 'none', width: 32, height: 32, borderRadius: '50%', cursor: 'pointer', fontWeight: 800 },
  label: { display: 'block', marginBottom: 5, fontSize: 12, fontWeight: 800, color: '#475569' },
  input: {
    width: '100%',
    padding: 11,
    borderRadius: 10,
    border: '2px solid #e2e8f0',
    fontSize: 14,
    boxSizing: 'border-box',
    outline: 'none',
    fontFamily: 'inherit',
  },
  btnCancel: { flex: 1, padding: 12, background: '#f1f5f9', border: 'none', borderRadius: 10, color: '#64748b', fontWeight: 800, cursor: 'pointer' },
  btnSaveLoan: { flex: 1, padding: 12, background: 'linear-gradient(135deg,#f97316,#ea580c)', border: 'none', borderRadius: 10, color: '#ffffff', fontWeight: 800, cursor: 'pointer' },
  btnSavePay: { flex: 1, padding: 12, background: 'linear-gradient(135deg,#10b981,#059669)', border: 'none', borderRadius: 10, color: '#ffffff', fontWeight: 800, cursor: 'pointer' },
  btnSaveCustomer: { flex: 1, padding: 12, background: 'linear-gradient(135deg,#2563eb,#1d4ed8)', border: 'none', borderRadius: 10, color: '#ffffff', fontWeight: 800, cursor: 'pointer' },
  photoSectionBox: {
    padding: 14,
    background: '#f8fafc',
    borderRadius: 12,
    border: '1px solid #e2e8f0',
  },
  btnUploadPhoto: {
    padding: '6px 12px',
    background: '#2563eb',
    color: '#ffffff',
    border: 'none',
    borderRadius: 8,
    fontWeight: 800,
    fontSize: 12,
    cursor: 'pointer',
  },
  btnRemovePhoto: {
    padding: '6px 12px',
    background: '#fee2e2',
    color: '#dc2626',
    border: '1px solid #fecaca',
    borderRadius: 8,
    fontWeight: 800,
    fontSize: 12,
    cursor: 'pointer',
  },
  previewCard: {
    background: '#fff7ed',
    border: '1.5px solid #fed7aa',
    borderRadius: 12,
    padding: '12px 14px',
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
  },
  previewRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    fontSize: 12,
  },
  previewLabel: {
    color: '#475569',
    fontWeight: 700,
  },
  previewVal: {
    color: '#0f172a',
    fontWeight: 800,
    fontFamily: 'monospace',
    fontSize: 13,
  },
};