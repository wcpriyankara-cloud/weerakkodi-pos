'use client';
// app/(dashboard)/customers/[id]/CustomerDetailClient.jsx
// 🛡️ Strict Active UID Protection · 100% Offline-First Multi-Source Ledger
// ⚡ Offline Action: Direct Local Dexie Saves + Instant Auto Balance Calculation
// 🔄 Bulletproof Cloud Sync: No data loss or overwrite on online reconnect
// 🖨️ Direct Integration with components/InvoiceOutputManager.jsx for Printing & WhatsApp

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
  increment,
  Timestamp,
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

// 🛡️ SAFE DEXIE ACCESS HELPERS (CRASH-PROOF)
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

const safeLocalDbPut = async (tableName, record) => {
  try {
    if (localDb && localDb[tableName] && typeof localDb[tableName].put === 'function') {
      await localDb[tableName].put(record);
    }
  } catch (e) {
    console.warn(`Dexie put notice on ${tableName}:`, e?.message);
  }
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
  const [isSavingAction, setIsSavingAction] = useState(false);
  const [toastMsg, setToastMsg] = useState('');

  const isSyncingInProgressRef = useRef(false);

  const showToast = useCallback((msg) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(''), 3500);
  }, []);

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

      // Fallback: Firestore Customer Read (Only if online and not unsynced locally)
      if (isOnline && db) {
        try {
          const custSnap = await getDoc(doc(db, 'customers', cid));
          if (custSnap.exists()) {
            const cloudCust = { id: custSnap.id, ...custSnap.data() };
            // If local has pending unsynced changes, preserve local balance
            if (custObj && (custObj.synced === 0 || custObj._isPendingSync)) {
              custObj = {
                ...cloudCust,
                currentBalance: custObj.currentBalance ?? cloudCust.currentBalance,
                balance: custObj.balance ?? cloudCust.balance,
                synced: 0,
              };
            } else {
              custObj = cloudCust;
              await safeLocalDbPut('customers', { ...cloudCust, synced: 1 });
            }
          }
        } catch {}
      }

      if (!custObj && initialCustomer) {
        custObj = initialCustomer;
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

      // Resilient UID check (Never discards offline/local transactions)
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
          if (norm.amount > 0) loanMap.set(norm.id, norm);
        }
      });

      // Process Payments & Settlements Tables
      const rawPays = [...localCusPays, ...localPays, ...localCreditPays, ...localSettlements];
      rawPays.forEach((p) => {
        if (checkUid(p) && isRecordForCustomer(p, idSet, phoneList, nameStr, cid)) {
          const norm = normalizePayment(p, p.id || p.docId);
          if (norm.amount > 0 || norm.discount > 0) payMap.set(norm.id, norm);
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
            if (norm.amount > 0) loanMap.set(norm.id, norm);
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
            if (norm.amount > 0 || norm.discount > 0) payMap.set(norm.id, norm);
          }
        }
      });

      // Immediate state hydration from local DB
      setInvoices(Array.from(invMap.values()).sort((a, b) => b.tsMs - a.tsMs));
      setLoans(Array.from(loanMap.values()).sort((a, b) => b.tsMs - a.tsMs));
      setPayments(Array.from(payMap.values()).sort((a, b) => b.tsMs - a.tsMs));
      setLoading(false);

      // C. Safe Cloud Fetch with Merge (Only when online, preserves local unsynced)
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
              if (norm.amount > 0 && !loanMap.has(norm.id)) loanMap.set(norm.id, norm);
            }
          });

          const cloudAllPays = [...cloudCusPays, ...cloudPays, ...cloudSettlements];
          cloudAllPays.forEach((p) => {
            if (isRecordForCustomer(p, idSet, phoneList, nameStr, cid)) {
              const norm = normalizePayment(p, p.id || p.docId);
              if ((norm.amount > 0 || norm.discount > 0) && !payMap.has(norm.id)) payMap.set(norm.id, norm);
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
                if (norm.amount > 0 && !loanMap.has(norm.id)) loanMap.set(norm.id, norm);
              } else if (
                tType.includes('payment') ||
                tType.includes('invoicepayment') ||
                tType.includes('settlement') ||
                String(tr.id || '').startsWith('ctxn_') ||
                String(tr.id || '').startsWith('pay_')
              ) {
                const norm = normalizePayment(tr, tr.id || tr.docId);
                if ((norm.amount > 0 || norm.discount > 0) && !payMap.has(norm.id)) payMap.set(norm.id, norm);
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
  }, [resolvedId, initialCustomer, activeUid, isOnline]);

  useEffect(() => {
    loadCustomerData();
  }, [loadCustomerData]);

  /* ════════════════════════════════════════
     2. ACCURATE REALTIME BALANCE CALCULATION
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

    // Auto-calculate exact net balance from ledger
    const calculatedBalance = Math.max(
      0,
      openingBal + totalInvoiceDebtAdded + totalLoansAdded - (totalPaymentsReceived + totalSettlementDiscounts)
    );

    // Always prefer calculated balance if ledger records exist, preventing cloud overwrite
    const officialBalance =
      invoices.length > 0 || loans.length > 0 || payments.length > 0
        ? calculatedBalance
        : toNum(customer?.currentBalance !== undefined ? customer.currentBalance : customer?.balance);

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
      calculatedBalance,
      officialBalance,
    };
  }, [invoices, loans, payments, customer]);

  /* ════════════════════════════════════════
     3. RECONCILE / SYNC BALANCE (OFFLINE-CAPABLE)
  ════════════════════════════════════════ */
  const handleReconcileBalance = async () => {
    if (!resolvedId || !customer) return;
    setSyncing(true);
    const newBal = ledgerStats.calculatedBalance;
    try {
      await safeLocalDbUpdate('customers', resolvedId, {
        currentBalance: newBal,
        balance: newBal,
        updatedAt: new Date().toISOString(),
      });
      setCustomer((prev) => ({ ...prev, currentBalance: newBal, balance: newBal }));
      if (onUpdate) onUpdate({ currentBalance: newBal, balance: newBal });
      if (isOnline && db && activeUid) {
        updateDoc(doc(db, 'customers', resolvedId), {
          currentBalance: newBal,
          balance: newBal,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
      showToast(`✅ ශේෂය සාර්ථකව Reconcile කරන ලදී: Rs. ${fmt(newBal)}`);
    } catch (err) {
      alert('Reconcile Error: ' + err.message);
    } finally {
      setSyncing(false);
    }
  };

  /* ════════════════════════════════════════
     BACKGROUND QUEUE SYNC (BULLETPROOF CLOUD SYNC)
  ════════════════════════════════════════ */
  const triggerBackgroundPendingSync = useCallback(async () => {
    if (!db || !activeUid || isSyncingInProgressRef.current) return;
    isSyncingInProgressRef.current = true;

    try {
      const unsyncedTxns = await getSafeTableArray('customerTransactions');
      // Capture all pending items, associating local/offline items with active UID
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

            // 1. Sync to customerTransactions collection
            await setDoc(doc(db, 'customerTransactions', item.id), cleanPayload, { merge: true });

            // 2. Also sync to specific loans or customerPayments collection
            if (item.type === 'credit' || item.type === 'loan') {
              await setDoc(doc(db, 'loans', item.id), cleanPayload, { merge: true }).catch(() => {});
            } else if (item.type === 'payment') {
              await setDoc(doc(db, 'customerPayments', item.id), cleanPayload, { merge: true }).catch(() => {});
            }

            // 3. Mark locally as synced
            await safeLocalDbUpdate('customerTransactions', item.id, { synced: 1, _isPendingSync: false, uid: activeUid });
          } catch (syncItemErr) {
            console.warn(`Sync item error for ${item.id}:`, syncItemErr?.message);
          }
        }
        showToast('🔄 Offline දත්ත Cloud වෙත සාර්ථකව Sync විය!');
      }

      // 4. CRITICAL: Recalculate true balance and push to Firestore Customer record
      if (resolvedId) {
        const freshTxns = await getSafeTableArray('customerTransactions');
        const custTxns = freshTxns.filter(
          (t) => String(t.customerId) === String(resolvedId) && (t.uid === activeUid || !t.uid)
        );

        let totalCredits = 0;
        let totalDebits = 0;
        custTxns.forEach((t) => {
          const amt = toNum(t.amount);
          const disc = toNum(t.discount);
          if (t.type === 'credit' || t.type === 'loan') {
            totalCredits += amt;
          } else if (t.type === 'payment') {
            totalDebits += (amt + disc);
          }
        });

        const targetCust = await (async () => {
          try {
            if (localDb?.customers?.get) return await localDb.customers.get(resolvedId);
          } catch {}
          return customer;
        })();

        const openingBal = toNum(targetCust?.openingBalance || 0);
        const computedBal = Math.max(0, openingBal + totalCredits - totalDebits);

        await setDoc(
          doc(db, 'customers', resolvedId),
          {
            currentBalance: computedBal,
            balance: computedBal,
            lastTransactionAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        ).catch(() => {});

        await safeLocalDbUpdate('customers', resolvedId, {
          currentBalance: computedBal,
          balance: computedBal,
          synced: 1,
        });

        setCustomer((prev) => (prev ? { ...prev, currentBalance: computedBal, balance: computedBal } : prev));
      }
    } catch (e) {
      console.warn('Offline queue sync deferred:', e);
    } finally {
      isSyncingInProgressRef.current = false;
    }
  }, [activeUid, resolvedId, customer, showToast]);

  // Robust Network Listener (Chains Sync then Reload)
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
     4. ADD MANUAL LOAN / DEBT (100% OFFLINE-FIRST)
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

    // Instant Realtime Balance Calculation
    const prevBal = ledgerStats.officialBalance;
    const newBal = prevBal + amt;

    const localRecord = {
      id: createdDocId,
      uid: activeUid || 'local_user',
      customerId: resolvedId,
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
      balanceAfter: newBal,
    };

    try {
      // 1. FAST LOCAL-FIRST SAVE
      await safeLocalDbPut('customerTransactions', localRecord);
      await safeLocalDbPut('loans', localRecord);
      await safeLocalDbUpdate('customers', resolvedId, {
        currentBalance: newBal,
        balance: newBal,
        updatedAt: nowIso,
        synced: 0,
      });

      // 2. INSTANT UI STATE UPDATE & AUTO-CALCULATOR
      const normLoan = normalizeLoan(localRecord, createdDocId);
      setLoans((prev) => [normLoan, ...prev]);
      setCustomer((prev) => ({ ...prev, currentBalance: newBal, balance: newBal }));
      if (onUpdate) onUpdate({ currentBalance: newBal, balance: newBal });
      setShowAddLoanModal(false);
      setLoanForm({ amount: '', notes: '', date: localDateStr() });
      showToast(`✅ ණය මුදල සාර්ථකව එකතු විය! (Rs.${fmt(amt)}) ${!isOnline ? '— Offline' : ''}`);

      // 3. Open Print Voucher / WhatsApp
      handlePrintLoanVoucher(normLoan);

      // 4. NON-BLOCKING BACKGROUND CLOUD SYNC
      if (isOnline && db && activeUid) {
        triggerBackgroundPendingSync();
      }
    } catch (err) {
      console.error('Offline loan save error:', err);
      alert('ණය එකතු කිරීමේ දෝෂයකි: ' + err.message);
    } finally {
      setIsSavingAction(false);
    }
  };

  /* ════════════════════════════════════════
     5. RECEIVE CUSTOMER PAYMENT (100% OFFLINE-FIRST)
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

    // Instant Realtime Balance Calculation
    const prevBal = ledgerStats.officialBalance;
    const newBal = Math.max(0, prevBal - totalDeducted);

    const localRecord = {
      id: createdDocId,
      uid: activeUid || 'local_user',
      customerId: resolvedId,
      customerName: customer?.name || '',
      customerPhone: customer?.phone || '',
      type: 'payment',
      amount: amt,
      discount: disc,
      method: payForm.paymentMethod || 'cash',
      paymentMethod: payForm.paymentMethod || 'cash',
      note: payForm.notes.trim() || 'මුදල් ලබාගැනීම',
      notes: payForm.notes.trim() || 'මුදල් ලබාගැනීම',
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
      balanceAfter: newBal,
    };

    try {
      // 1. FAST LOCAL-FIRST SAVE
      await safeLocalDbPut('customerTransactions', localRecord);
      await safeLocalDbPut('customerPayments', localRecord);
      await safeLocalDbUpdate('customers', resolvedId, {
        currentBalance: newBal,
        balance: newBal,
        lastPaymentAt: nowIso,
        updatedAt: nowIso,
        synced: 0,
      });

      // 2. INSTANT UI STATE UPDATE & AUTO-CALCULATOR
      const normPay = normalizePayment(localRecord, createdDocId);
      setPayments((prev) => [normPay, ...prev]);
      setCustomer((prev) => ({ ...prev, currentBalance: newBal, balance: newBal }));
      if (onUpdate) onUpdate({ currentBalance: newBal, balance: newBal });
      setShowAddPayModal(false);
      setPayForm({
        amount: '',
        discount: '',
        paymentMethod: 'cash',
        notes: '',
        date: localDateStr(),
      });
      showToast(`✅ මුදල් ලබාගැනීම සාර්ථකව සටහන් විය! (Rs.${fmt(amt)}) ${!isOnline ? '— Offline' : ''}`);

      // 3. Open Print Receipt / WhatsApp
      handlePrintPaymentReceipt(normPay);

      // 4. NON-BLOCKING BACKGROUND CLOUD SYNC
      if (isOnline && db && activeUid) {
        triggerBackgroundPendingSync();
      }
    } catch (err) {
      console.error('Offline payment save error:', err);
      alert('මුදල් ලබාගැනීමේ දෝෂයකි: ' + err.message);
    } finally {
      setIsSavingAction(false);
    }
  };

  /* ════════════════════════════════════════
     6. PRINTING & RECEIPT OUTPUT HANDLERS
  ════════════════════════════════════════ */
  const handlePrintInvoice = (inv) => {
    setOutputInvoice({
      ...inv,
      id: inv.id,
      invoiceNo: inv.invoiceNo,
      customerName: customer?.name || inv.customerName,
      customerPhone: customer?.phone || inv.customerPhone,
      customerAddress: customer?.address || inv.customerAddress,
    });
  };

  const handlePrintPaymentReceipt = (pay) => {
    const methodMap = { cash: 'cash', bank: 'etransfer', bank_transfer: 'etransfer', card: 'card', cheque: 'cheque' };
    setOutputInvoice({
      _isReceipt: true,
      _receiptType: 'payment',
      id: pay.id,
      invoiceNo: pay.receiptNo,
      invoiceCode: pay.receiptNo,
      customerName: customer?.name || pay.customerName,
      customerPhone: customer?.phone || pay.customerPhone,
      customerAddress: customer?.address || '',
      date: pay.date,
      time: pay.time,
      createdAt: pay.createdAt,
      paymentMethod: methodMap[pay.paymentMethod] || 'cash',
      grossTotal: pay.amount + pay.discount,
      totalDiscount: pay.discount,
      netAmount: pay.amount,
      payAmount: pay.amount,
      balance: ledgerStats.officialBalance,
      items: [
        {
          name: 'ගෙවීම් රිසිට්පත',
          nameSi: 'ගෙවීම',
          qty: 1,
          sellingPrice: pay.amount,
          lineTotal: pay.amount,
          uom: 'unit',
        },
        ...(pay.discount > 0
          ? [
              {
                name: 'පියවීමේ වට්ටම',
                nameSi: 'වට්ටම',
                qty: 1,
                sellingPrice: pay.discount,
                lineTotal: pay.discount,
                uom: 'unit',
              },
            ]
          : []),
      ],
      remarks: pay.notes || 'මුදල් ලබාගැනීම',
    });
  };

  const handlePrintLoanVoucher = (ln) => {
    setOutputInvoice({
      _isReceipt: true,
      _receiptType: 'credit',
      id: ln.id,
      invoiceNo: ln.refNo,
      invoiceCode: ln.refNo,
      customerName: customer?.name || ln.customerName,
      customerPhone: customer?.phone || ln.customerPhone,
      customerAddress: customer?.address || '',
      date: ln.date,
      time: ln.time,
      createdAt: ln.createdAt,
      paymentMethod: 'credit',
      grossTotal: ln.amount,
      totalDiscount: 0,
      netAmount: ln.amount,
      payAmount: 0,
      balance: ledgerStats.officialBalance,
      items: [
        {
          name: 'ණය ඇතුළු කිරීම',
          nameSi: 'ණය',
          qty: 1,
          sellingPrice: ln.amount,
          lineTotal: ln.amount,
          uom: 'unit',
        },
      ],
      remarks: ln.notes || 'ණය ලබාදීම',
    });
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
      balance: ledgerStats.officialBalance,
      items: statementItems,
    });
  };

  /* ════════════════════════════════════════
     7. COMBINED TIMELINE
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

  /* ════════════════════════════════════════
     RENDER
  ════════════════════════════════════════ */
  return (
    <div style={S.container}>
      {toastMsg && <div style={S.toast}>{toastMsg}</div>}

      {/* ── TOP CUSTOMER PROFILE CARD ── */}
      <div style={S.profileCard}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
          {customer?.profilePicture || customer?.photoUrl ? (
            <img
              src={customer.profilePicture || customer.photoUrl}
              alt=""
              style={{
                width: 64,
                height: 64,
                borderRadius: '50%',
                objectFit: 'cover',
                border: '3px solid #3b82f6',
              }}
            />
          ) : (
            <div style={S.avatarPlaceholder}>{(customer?.name || 'C')[0].toUpperCase()}</div>
          )}

          <div style={{ flex: 1, minWidth: 220 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontSize: 22, fontWeight: 900, color: '#0f172a' }}>
                {customer?.name || 'පාරිභෝගික විස්තර'}
              </h2>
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
            </div>
          </div>

          {/* Current Debt Badge & Action Controls */}
          <div style={{ textAlign: 'right', display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-end' }}>
            <div>
              <div style={{ fontSize: 11, fontWeight: 800, color: '#64748b', textTransform: 'uppercase' }}>
                වත්මන් ණය ශේෂය
              </div>
              <div
                style={{
                  fontSize: 24,
                  fontWeight: 900,
                  color: ledgerStats.officialBalance > 0.01 ? '#dc2626' : '#16a34a',
                }}
              >
                Rs. {fmt(ledgerStats.officialBalance)}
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

        <div style={{ ...S.statBox, background: '#fef2f2', borderColor: '#fecaca' }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#991b1b' }}>⚖️ පියවීමට ඇති ශේෂය</div>
          <div style={{ fontSize: 18, fontWeight: 900, color: '#dc2626', marginTop: 4 }}>
            Rs. {fmt(ledgerStats.officialBalance)}
          </div>
          <div style={{ fontSize: 11, color: '#f87171', marginTop: 2 }}>නියමිත ගෙවීම</div>
        </div>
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

                      {/* Debt Added (+) */}
                      <td style={{ ...S.td, textAlign: 'right', fontWeight: 800, color: '#dc2626' }}>
                        {isInv && item.netAmount > 0 && `+Rs. ${fmt(item.netAmount)}`}
                        {isLoan && item.amount > 0 && `+Rs. ${fmt(item.amount)}`}
                        {isPay && '-'}
                      </td>

                      {/* Payment Received (-) */}
                      <td style={{ ...S.td, textAlign: 'right', fontWeight: 800, color: '#16a34a' }}>
                        {isPay && `-Rs. ${fmt(item.amount)}`}
                        {isInv && item.payAmount > 0 && `-Rs. ${fmt(item.payAmount)} (Counter)`}
                        {isLoan && '-'}
                      </td>

                      {/* Action */}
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
                <label style={S.label}>ණය මුදල (Rs.) *</label>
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
                  {isSavingAction ? 'සුරකිමින්...' : 'ණය සුරකින්න'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── MODAL 2: RECEIVE CUSTOMER PAYMENT ── */}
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
    width: 60,
    height: 60,
    borderRadius: '50%',
    background: 'linear-gradient(135deg,#3b82f6,#2563eb)',
    color: '#ffffff',
    fontSize: 24,
    fontWeight: 900,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow: '0 4px 10px rgba(37,99,235,0.25)',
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
  },
  btnCancel: { flex: 1, padding: 12, background: '#f1f5f9', border: 'none', borderRadius: 10, color: '#64748b', fontWeight: 800, cursor: 'pointer' },
  btnSaveLoan: { flex: 1, padding: 12, background: 'linear-gradient(135deg,#f97316,#ea580c)', border: 'none', borderRadius: 10, color: '#ffffff', fontWeight: 800, cursor: 'pointer' },
  btnSavePay: { flex: 1, padding: 12, background: 'linear-gradient(135deg,#10b981,#059669)', border: 'none', borderRadius: 10, color: '#ffffff', fontWeight: 800, cursor: 'pointer' },
};