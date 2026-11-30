'use client';
// app/(dashboard)/customers/[id]/CustomerDetailClient.jsx · v10.0
// 🛡️ Dedicated Customer Payment & Debt Ledger (මුදල් ලබාගැනීම් සහ ණය එකතු කිරීම් ඉතිහාසය)
// ⚡ Zero cross-customer leakage. Instant Local & Cloud Sync with InvoiceOutputManager printing.

import React, { useState, useEffect, useMemo, useCallback } from 'react';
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
import { useUserAuth } from '@/context/UserContext';
import localDb, { ensureDbOpen } from '@/lib/localDb';
import InvoiceOutputManager from '@/components/InvoiceOutputManager';

/* ════════════════════════════════════════
   HELPERS & FORMATTERS
════════════════════════════════════════ */
const nn = (v) => {
  const n = parseFloat(String(v ?? 0).replace(/,/g, ''));
  return isNaN(n) ? 0 : n;
};

const fmt = (v) =>
  nn(v).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const pad2 = (n) => String(n).padStart(2, '0');

const cleanPhone9 = (val) => {
  if (!val) return '';
  const digits = String(val).replace(/\D/g, '');
  return digits.length >= 9 ? digits.slice(-9) : '';
};

// Date & Time Formatter
const formatDateTime = (val) => {
  if (!val) return { date: '-', time: '-', raw: new Date(0) };
  let d = null;
  if (val?.toDate && typeof val.toDate === 'function') d = val.toDate();
  else if (val?.seconds) d = new Date(val.seconds * 1000);
  else if (typeof val === 'string' || typeof val === 'number') d = new Date(val);
  else if (val instanceof Date) d = val;

  if (!d || isNaN(d.getTime())) return { date: String(val || '-'), time: '', raw: new Date(0) };

  const date = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  let hours = d.getHours();
  const minutes = pad2(d.getMinutes());
  const seconds = pad2(d.getSeconds());
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  const time = `${pad2(hours)}:${minutes}:${seconds} ${ampm}`;
  return { date, time, raw: d };
};

// Image Compressor
const compressImage = (file, maxWidth = 320, maxHeight = 320, quality = 0.75) => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        let width = img.width;
        let height = img.height;
        if (width > height) {
          if (width > maxWidth) {
            height = Math.round((height * maxWidth) / width);
            width = maxWidth;
          }
        } else {
          if (height > maxHeight) {
            width = Math.round((width * maxHeight) / height);
            height = maxHeight;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = reject;
      img.src = e.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
};

/* ════════════════════════════════════════
   TRANSLATIONS
════════════════════════════════════════ */
const T = {
  si: {
    back: '← ආපසු',
    loading: 'දත්ත පූරණය වෙමින්...',
    customerDetails: 'පාරිභෝගික විස්තර',
    phone: 'දුරකථන',
    address: 'ලිපිනය',
    nic: 'ජා.හැ. අංකය',
    balance: 'වත්මන් ණය ශේෂය',
    receivePayment: '💵 මුදල් ලබාගැනීම',
    addDebt: '➕ ණය එකතු කිරීම',
    editDetails: '✏️ තොරතුරු සංස්කරණය',
    tabLedger: '📜 මුදල් ලබාගැනීම් & ණය ඉතිහාසය',
    tabInvoices: '🧾 බිල්පත් (Invoices)',
    noLedger: 'මෙම පාරිභෝගිකයා වෙනුවෙන් සිදු කළ මුදල් ලබාගැනීම් හෝ ණය එකතු කිරීම් මෙතෙක් නොමැත.',
    noInvoices: 'මෙම පාරිභෝගිකයාගේ බිල්පත් කිසිවක් හමු නොවීය.',
    date: 'දිනය',
    time: 'වේලාව',
    type: 'වර්ගය',
    desc: 'විස්තරය / සටහන',
    method: 'ක්‍රමය',
    amount: 'මුදල',
    balAfter: 'නව ශේෂය',
    action: 'ක්‍රියා',
    print: '🖨️ Print Slip',
    paymentIn: 'මුදල් ලැබීම (Payment IN)',
    debtOut: 'ණය එකතු කිරීම (Debt OUT)',
    payModalTitle: 'මුදල් ලබාගැනීම (Receive Payment)',
    debtModalTitle: 'ණය එකතු කිරීම (Add Customer Debt)',
    amountLabel: 'ලැබුණු මුදල (Rs.)',
    debtAmountLabel: 'ණය මුදල (Rs.)',
    payMethod: 'ගෙවීම් ක්‍රමය',
    note: 'සටහන (Optional)',
    saveAndPrint: '💾 සුරකින්න & 🖨️ Print',
    saveOnly: 'සුරකින්න',
    cancel: 'අවලංගු කරන්න',
    saving: 'සුරකිමින්...',
    uploadPhoto: 'ඡායාරූපයක් එක් කරන්න',
    removePhoto: 'ඉවත් කරන්න',
    filterAll: 'සියල්ල',
    filterPayments: '🟢 මුදල් ලැබීම් පමණක්',
    filterDebts: '🔴 ණය එකතු කිරීම් පමණක්',
    totalPayments: 'ලැබුණු මුළු මුදල',
    totalDebts: 'එකතු කළ මුළු ණය',
  },
  en: {
    back: '← Back',
    loading: 'Loading data...',
    customerDetails: 'Customer Details',
    phone: 'Phone',
    address: 'Address',
    nic: 'NIC',
    balance: 'Current Outstanding Balance',
    receivePayment: '💵 Receive Payment',
    addDebt: '➕ Add Debt',
    editDetails: '✏️ Edit Profile',
    tabLedger: '📜 Payments & Debt History',
    tabInvoices: '🧾 Invoices',
    noLedger: 'No payments or debt entries found for this customer.',
    noInvoices: 'No invoices found for this customer.',
    date: 'Date',
    time: 'Time',
    type: 'Type',
    desc: 'Description / Note',
    method: 'Method',
    amount: 'Amount',
    balAfter: 'Balance After',
    action: 'Action',
    print: '🖨️ Print Slip',
    paymentIn: 'Payment IN',
    debtOut: 'Debt OUT',
    payModalTitle: 'Receive Customer Payment',
    debtModalTitle: 'Add Customer Debt Entry',
    amountLabel: 'Received Amount (Rs.)',
    debtAmountLabel: 'Debt Amount (Rs.)',
    payMethod: 'Payment Method',
    note: 'Note (Optional)',
    saveAndPrint: '💾 Save & 🖨️ Print',
    saveOnly: 'Save Only',
    cancel: 'Cancel',
    saving: 'Saving...',
    uploadPhoto: 'Upload Photo',
    removePhoto: 'Remove',
    filterAll: 'All',
    filterPayments: '🟢 Payments Only',
    filterDebts: '🔴 Debts Only',
    totalPayments: 'Total Payments Received',
    totalDebts: 'Total Debt Added',
  }
};

/* ════════════════════════════════════════
   MAIN CLIENT COMPONENT
════════════════════════════════════════ */
export default function CustomerDetailClient({
  customerId,
  initialCustomer = null,
  lang = 'si',
  onClose,
  onUpdate
}) {
  const t = T[lang] || T.si;
  const { user: contextUser } = useUserAuth();

  const [fbUser, setFbUser] = useState(auth?.currentUser || null);
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => setFbUser(u));
    return () => unsub();
  }, []);
  const activeUser = fbUser || contextUser || auth?.currentUser || null;
  const activeUid = String(activeUser?.uid || activeUser?.id || '').trim();

  // State
  const [customer, setCustomer] = useState(initialCustomer || null);
  const [customerLogs, setCustomerLogs] = useState([]); // Direct Payments & Debt additions only!
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(!initialCustomer);
  const [activeTab, setActiveTab] = useState('ledger'); // Default tab is Customer Payments & Debt history!
  const [filterType, setFilterType] = useState('all'); // 'all' | 'payment' | 'credit'

  // Print State
  const [selectedPrintInvoice, setSelectedPrintInvoice] = useState(null);

  // Modals
  const [showPayModal, setShowPayModal] = useState(false);
  const [payAmountInput, setPayAmountInput] = useState('');
  const [payMethodInput, setPayMethodInput] = useState('Cash');
  const [payNoteInput, setPayNoteInput] = useState('');

  const [showDebtModal, setShowDebtModal] = useState(false);
  const [debtAmountInput, setDebtAmountInput] = useState('');
  const [debtNoteInput, setDebtNoteInput] = useState('');

  const [showEditModal, setShowEditModal] = useState(false);
  const [editFormData, setEditFormData] = useState({
    name: '',
    phone: '',
    address: '',
    email: '',
    nic: '',
    profilePicture: ''
  });

  const [isActionLoading, setIsActionLoading] = useState(false);

  /* ── 1. Match Criteria for Strict Customer Isolation ── */
  const { targetCustomerIds, targetPhone9 } = useMemo(() => {
    const ids = new Set();
    const curCust = customer || initialCustomer;

    if (customerId) ids.add(String(customerId).trim());
    if (curCust?.id) ids.add(String(curCust.id).trim());
    if (curCust?._id) ids.add(String(curCust._id).trim());
    if (curCust?.customerId) ids.add(String(curCust.customerId).trim());

    const p9 = cleanPhone9(curCust?.phone || curCust?.mobile);
    return { targetCustomerIds: ids, targetPhone9: p9 };
  }, [customerId, customer, initialCustomer]);

  const isMatchingCustomerRecord = useCallback((rec) => {
    if (!rec) return false;

    // Strict multi-tenant isolation
    const recUid = String(rec.uid || rec.userId || '').trim();
    if (recUid && activeUid && recUid !== activeUid) return false;

    // Check customerId
    const recCusId = String(
      rec.customerId || rec.customer_id || rec.cusId || rec.clientId ||
      rec.customer?.id || rec.customer?.customerId || rec.customer?._id || ''
    ).trim();

    if (recCusId) {
      return targetCustomerIds.has(recCusId);
    }

    // Secondary phone matching if customerId is absent
    if (targetPhone9) {
      const recP9 = cleanPhone9(rec.customerPhone || rec.phone || rec.mobile || rec.customer?.phone);
      if (recP9 && recP9 === targetPhone9) return true;
    }

    return false;
  }, [activeUid, targetCustomerIds, targetPhone9]);

  /* ── 2. Load Payments & Debt History ── */
  const loadAllCustomerData = useCallback(async () => {
    try {
      await ensureDbOpen();

      // Step A: Load Customer Info
      let currentCust = customer || initialCustomer;
      if (!currentCust && localDb.customers) {
        const allCusts = await localDb.customers.toArray();
        currentCust = allCusts.find(c => {
          const cId = String(c.id || c._id || c.customerId || '');
          return targetCustomerIds.has(cId);
        });
      }

      if (currentCust) {
        setCustomer(currentCust);
        setEditFormData({
          name: currentCust.name || '',
          phone: currentCust.phone || '',
          address: currentCust.address || '',
          email: currentCust.email || '',
          nic: currentCust.nic || '',
          profilePicture: currentCust.profilePicture || currentCust.photoUrl || ''
        });
      }

      // Step B: Load Customer Invoices (for invoices tab)
      let rawInvs = [];
      if (localDb.invoices) {
        try { rawInvs = await localDb.invoices.toArray(); } catch {}
      }
      const custInvoices = rawInvs
        .filter(inv => isMatchingCustomerRecord(inv))
        .map(inv => ({
          ...inv,
          id: String(inv.id || inv.invoiceNumber),
          invoiceNumber: inv.invoiceNumber || inv.id,
          netAmount: nn(inv.netAmount ?? inv.total),
          payAmount: nn(inv.payAmount ?? inv.paidAmount),
          balance: nn(inv.balance ?? (nn(inv.netAmount ?? inv.total) - nn(inv.payAmount ?? inv.paidAmount))),
          dateTimeInfo: formatDateTime(inv.createdAt || inv.date)
        }))
        .sort((a, b) => (b.dateTimeInfo.raw?.getTime() || 0) - (a.dateTimeInfo.raw?.getTime() || 0));

      setInvoices(custInvoices);

      // Step C: Scan Tables for Customer Manual Payments & Debt Additions
      let rawTxs = [];

      // 1. Check localDb.transactions
      if (localDb.transactions) {
        try {
          const t = await localDb.transactions.toArray();
          rawTxs.push(...t);
        } catch {}
      }

      // 2. Check localDb.customer_transactions
      if (localDb.customer_transactions) {
        try {
          const ct = await localDb.customer_transactions.toArray();
          rawTxs.push(...ct);
        } catch {}
      }

      // 3. Check localDb.loans
      if (localDb.loans) {
        try {
          const l = await localDb.loans.toArray();
          rawTxs.push(...l);
        } catch {}
      }

      // 4. Firestore Transactions (Direct query for active user)
      if (navigator.onLine && db && activeUid) {
        try {
          const txSnap = await getDocs(query(collection(db, 'transactions'), where('uid', '==', activeUid)));
          txSnap.docs.forEach(d => rawTxs.push({ id: d.id, ...d.data() }));
        } catch {}

        // Check customer specific subcollection
        const cId = currentCust?.id || customerId;
        if (cId) {
          try {
            const subSnap = await getDocs(collection(db, 'customers', String(cId), 'transactions'));
            subSnap.docs.forEach(d => rawTxs.push({ id: d.id, ...d.data() }));
          } catch {}
        }
      }

      // Step D: Filter STRICTLY for "මුදල් ලබාගැනීම්" (Payment) & "ණය එකතු කිරීම්" (Credit/Debt)
      const logsMap = new Map();

      rawTxs.forEach((entry) => {
        if (!isMatchingCustomerRecord(entry)) return;

        const typeStr = String(entry.type || entry.category || '').toLowerCase();
        const isPay = (
          typeStr.includes('pay') ||
          typeStr.includes('in') ||
          typeStr.includes('settle') ||
          typeStr.includes('receive') ||
          entry.direction === 'in' ||
          nn(entry.amountReceived) > 0
        );

        const isDebt = (
          typeStr.includes('credit') ||
          typeStr.includes('debt') ||
          typeStr.includes('loan') ||
          typeStr.includes('out')
        );

        // We only accept valid payment or debt records!
        if (!isPay && !isDebt) return;

        const amt = nn(entry.amount ?? entry.paidAmount ?? entry.creditAmount ?? entry.amountReceived);
        if (amt <= 0) return;

        const key = String(entry.id || entry._id || `${entry.createdAt}_${amt}_${typeStr}`);
        logsMap.set(key, {
          id: key,
          type: isPay ? 'payment' : 'credit',
          isPayment: isPay,
          amount: amt,
          method: entry.paymentMethod || (isPay ? 'Cash' : 'Credit'),
          desc: entry.note || entry.description || entry.desc || (isPay ? 'මුදල් ලබාගැනීම' : 'ණය එකතු කිරීම'),
          previousBalance: entry.previousBalance !== undefined ? nn(entry.previousBalance) : null,
          balanceAfter: entry.balanceAfter !== undefined ? nn(entry.balanceAfter) : null,
          dateTimeInfo: formatDateTime(entry.createdAt || entry.date || entry.timestamp),
          rawRef: entry
        });
      });

      // Sort by date (newest first)
      const sortedLogs = Array.from(logsMap.values()).sort(
        (a, b) => (b.dateTimeInfo.raw?.getTime() || 0) - (a.dateTimeInfo.raw?.getTime() || 0)
      );

      setCustomerLogs(sortedLogs);

    } catch (err) {
      console.error('Error loading customer ledger history:', err);
    } finally {
      setLoading(false);
    }
  }, [customerId, customer, initialCustomer, activeUid, isMatchingCustomerRecord, targetCustomerIds]);

  useEffect(() => {
    loadAllCustomerData();
  }, [loadAllCustomerData]);

  const currentOutstanding = nn(customer?.currentBalance ?? customer?.balance ?? 0);

  /* ── 3. Live Balance Computations for Modals ── */
  const liveBalanceAfterPay = useMemo(() => {
    const entered = nn(payAmountInput);
    return Math.max(0, currentOutstanding - entered);
  }, [currentOutstanding, payAmountInput]);

  const liveBalanceAfterDebt = useMemo(() => {
    const entered = nn(debtAmountInput);
    return currentOutstanding + entered;
  }, [currentOutstanding, debtAmountInput]);

  /* ── 4. Summary Totals ── */
  const summaryTotals = useMemo(() => {
    let totalPaid = 0;
    let totalDebt = 0;
    customerLogs.forEach(log => {
      if (log.isPayment) totalPaid += log.amount;
      else totalDebt += log.amount;
    });
    return { totalPaid, totalDebt };
  }, [customerLogs]);

  const filteredLogs = useMemo(() => {
    if (filterType === 'payment') return customerLogs.filter(l => l.isPayment);
    if (filterType === 'credit') return customerLogs.filter(l => !l.isPayment);
    return customerLogs;
  }, [customerLogs, filterType]);

  /* ── 5. Print Receipt Slip directly via InvoiceOutputManager ── */
  const handlePrintLogSlip = (log) => {
    const amt = nn(log.amount);
    const isPay = log.isPayment;
    const nowIso = new Date().toISOString();

    const payload = {
      invoiceNumber: isPay ? `REC-${String(log.id).slice(-6)}` : `CRD-${String(log.id).slice(-6)}`,
      date: log.dateTimeInfo.date,
      time: log.dateTimeInfo.time,
      createdAt: nowIso,
      customerName: customer?.name || 'Customer',
      customerPhone: customer?.phone || '',
      items: [
        {
          name: isPay ? `මුදල් ලැබීම - ${log.desc}` : `ණය එකතු කිරීම - ${log.desc}`,
          qty: 1,
          unitPrice: amt,
          price: amt,
          total: amt
        }
      ],
      grossTotal: amt,
      netAmount: amt,
      payAmount: isPay ? amt : 0,
      balance: log.balanceAfter !== null ? nn(log.balanceAfter) : (isPay ? 0 : amt),
      paymentMethod: log.method || (isPay ? 'Cash' : 'Credit'),
      _isReceipt: true,
      _receiptType: isPay ? 'payment' : 'credit'
    };

    setSelectedPrintInvoice(payload);
  };

  /* ── 6. Save Payment (මුදල් ලබාගැනීම) ── */
  const handleSavePayment = async (shouldPrint = false) => {
    const amount = nn(payAmountInput);
    if (amount <= 0) return alert('කරුණාකර වලංගු මුදලක් ඇතුළත් කරන්න.');
    setIsActionLoading(true);

    const txId = 'tx_pay_' + Date.now();
    const nowIso = new Date().toISOString();
    const newBal = Math.max(0, currentOutstanding - amount);
    const targetId = String(customer?.id || customerId);

    const txRecord = {
      id: txId,
      customerId: targetId,
      customerName: customer?.name || '',
      customerPhone: customer?.phone || '',
      uid: activeUid,
      userId: activeUid,
      type: 'payment',
      category: 'customer_payment',
      amount: amount,
      paymentMethod: payMethodInput,
      note: payNoteInput.trim() || 'මුදල් ලබාගැනීම (Payment Received)',
      previousBalance: currentOutstanding,
      balanceAfter: newBal,
      createdAt: nowIso,
      updatedAt: nowIso,
      synced: 0
    };

    try {
      await ensureDbOpen();

      // 1. Save in localDb
      if (localDb.transactions) await localDb.transactions.put(txRecord);
      if (localDb.customer_transactions) await localDb.customer_transactions.put(txRecord);

      // 2. Update Customer Balance
      const updatedCust = {
        ...customer,
        currentBalance: newBal,
        balance: newBal,
        updatedAt: nowIso
      };
      if (localDb.customers) await localDb.customers.put(updatedCust);

      setCustomer(updatedCust);
      if (onUpdate) onUpdate(updatedCust);

      // 3. Firestore Sync
      if (navigator.onLine && db && activeUid) {
        setDoc(doc(db, 'transactions', txId), { ...txRecord, synced: true, createdAt: serverTimestamp() }).catch(() => {});
        setDoc(doc(db, 'customers', targetId, 'transactions', txId), { ...txRecord, synced: true, createdAt: serverTimestamp() }).catch(() => {});
        updateDoc(doc(db, 'customers', targetId), {
          currentBalance: newBal,
          balance: newBal,
          updatedAt: serverTimestamp()
        }).catch(() => {});
      }

      setShowPayModal(false);
      setPayAmountInput('');
      setPayNoteInput('');
      await loadAllCustomerData();

      if (shouldPrint) {
        handlePrintLogSlip({
          ...txRecord,
          isPayment: true,
          desc: txRecord.note,
          method: txRecord.paymentMethod,
          dateTimeInfo: formatDateTime(nowIso)
        });
      }
    } catch (err) {
      alert('Error saving payment: ' + err.message);
    } finally {
      setIsActionLoading(false);
    }
  };

  /* ── 7. Save Debt (ණය එකතු කිරීම) ── */
  const handleSaveDebt = async (shouldPrint = false) => {
    const amount = nn(debtAmountInput);
    if (amount <= 0) return alert('කරුණාකර වලංගු මුදලක් ඇතුළත් කරන්න.');
    setIsActionLoading(true);

    const loanId = 'tx_debt_' + Date.now();
    const nowIso = new Date().toISOString();
    const newBal = currentOutstanding + amount;
    const targetId = String(customer?.id || customerId);

    const loanRecord = {
      id: loanId,
      customerId: targetId,
      customerName: customer?.name || '',
      customerPhone: customer?.phone || '',
      uid: activeUid,
      userId: activeUid,
      type: 'credit',
      category: 'customer_debt',
      amount: amount,
      paymentMethod: 'Credit',
      note: debtNoteInput.trim() || 'ණය එකතු කිරීම (Debt Entry)',
      description: debtNoteInput.trim() || 'ණය එකතු කිරීම (Debt Entry)',
      previousBalance: currentOutstanding,
      balanceAfter: newBal,
      createdAt: nowIso,
      updatedAt: nowIso,
      synced: 0
    };

    try {
      await ensureDbOpen();

      // 1. Save in localDb
      if (localDb.transactions) await localDb.transactions.put(loanRecord);
      if (localDb.loans) await localDb.loans.put(loanRecord);
      if (localDb.customer_transactions) await localDb.customer_transactions.put(loanRecord);

      // 2. Update Customer Balance
      const updatedCust = {
        ...customer,
        currentBalance: newBal,
        balance: newBal,
        updatedAt: nowIso
      };
      if (localDb.customers) await localDb.customers.put(updatedCust);

      setCustomer(updatedCust);
      if (onUpdate) onUpdate(updatedCust);

      // 3. Firestore Sync
      if (navigator.onLine && db && activeUid) {
        setDoc(doc(db, 'transactions', loanId), { ...loanRecord, synced: true, createdAt: serverTimestamp() }).catch(() => {});
        setDoc(doc(db, 'customers', targetId, 'transactions', loanId), { ...loanRecord, synced: true, createdAt: serverTimestamp() }).catch(() => {});
        updateDoc(doc(db, 'customers', targetId), {
          currentBalance: newBal,
          balance: newBal,
          updatedAt: serverTimestamp()
        }).catch(() => {});
      }

      setShowDebtModal(false);
      setDebtAmountInput('');
      setDebtNoteInput('');
      await loadAllCustomerData();

      if (shouldPrint) {
        handlePrintLogSlip({
          ...loanRecord,
          isPayment: false,
          desc: loanRecord.note,
          method: 'Credit',
          dateTimeInfo: formatDateTime(nowIso)
        });
      }
    } catch (err) {
      alert('Error saving debt: ' + err.message);
    } finally {
      setIsActionLoading(false);
    }
  };

  /* ── 8. Profile Photo & Data Update ── */
  const handleProfilePhotoChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressImage(file, 300, 300, 0.75);
      setEditFormData(prev => ({ ...prev, profilePicture: compressed }));
    } catch {
      alert('ඡායාරූපය සැකසීමට නොහැකි විය.');
    }
  };

  const handleSaveProfile = async (e) => {
    if (e) e.preventDefault();
    setIsActionLoading(true);
    const nowIso = new Date().toISOString();
    const targetId = String(customer?.id || customerId);

    const updatedCust = {
      ...customer,
      name: editFormData.name.trim(),
      phone: editFormData.phone.trim(),
      address: editFormData.address.trim(),
      email: editFormData.email.trim(),
      nic: editFormData.nic.trim(),
      profilePicture: editFormData.profilePicture,
      photoUrl: editFormData.profilePicture,
      updatedAt: nowIso
    };

    try {
      await ensureDbOpen();
      if (localDb.customers) await localDb.customers.put(updatedCust);
      setCustomer(updatedCust);
      if (onUpdate) onUpdate(updatedCust);

      if (navigator.onLine && db && activeUid) {
        updateDoc(doc(db, 'customers', targetId), {
          ...updatedCust,
          updatedAt: serverTimestamp()
        }).catch(() => {});
      }

      setShowEditModal(false);
    } catch (err) {
      alert('Error updating profile: ' + err.message);
    } finally {
      setIsActionLoading(false);
    }
  };

  return (
    <div style={S.wrapper}>
      {/* ── Direct InvoiceOutputManager Printing ── */}
      {selectedPrintInvoice && (
        <InvoiceOutputManager
          invoice={selectedPrintInvoice}
          onClose={() => setSelectedPrintInvoice(null)}
          initialMode="print"
        />
      )}

      {/* Header Profile Card */}
      <div style={S.profileCard}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
          <div style={S.avatarWrapper}>
            {customer?.profilePicture || customer?.photoUrl ? (
              <img src={customer.profilePicture || customer.photoUrl} alt="" style={S.avatarImg} />
            ) : (
              <div style={S.avatarPlaceholder}>
                {(customer?.name || '?')[0].toUpperCase()}
              </div>
            )}
          </div>
          <div style={{ flex: 1, minWidth: 220 }}>
            <h2 style={S.customerName}>{customer?.name || 'Customer Details'}</h2>
            <div style={S.infoGrid}>
              <span>📞 <strong>{t.phone}:</strong> {customer?.phone || '-'}</span>
              <span>📍 <strong>{t.address}:</strong> {customer?.address || '-'}</span>
              {customer?.nic && <span>🆔 <strong>{t.nic}:</strong> {customer?.nic}</span>}
            </div>
          </div>
          <div style={S.balBox}>
            <div style={{ fontSize: 11, fontWeight: 700, color: '#991b1b', textTransform: 'uppercase' }}>
              {t.balance}
            </div>
            <div style={{ fontSize: 24, fontWeight: 900, color: currentOutstanding > 0 ? '#dc2626' : '#16a34a', marginTop: 2 }}>
              Rs. {fmt(currentOutstanding)}
            </div>
          </div>
        </div>

        {/* Action Buttons Bar */}
        <div style={S.actionBar}>
          <button onClick={() => setShowPayModal(true)} style={S.payBtn}>
            {t.receivePayment}
          </button>
          <button onClick={() => setShowDebtModal(true)} style={S.debtBtn}>
            {t.addDebt}
          </button>
          <button onClick={() => setShowEditModal(true)} style={S.editBtn}>
            {t.editDetails}
          </button>
          <button onClick={loadAllCustomerData} style={S.refreshBtn}>
            🔄 Refresh
          </button>
        </div>
      </div>

      {/* Summary Stats of Customer Page Actions */}
      <div style={S.statsGrid}>
        <div style={{ ...S.statCard, background: '#f0fdf4', borderColor: '#bbf7d0' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#166534' }}>📥 {t.totalPayments}</div>
          <div style={{ fontSize: 20, fontWeight: 900, color: '#15803d', marginTop: 4 }}>
            Rs. {fmt(summaryTotals.totalPaid)}
          </div>
        </div>
        <div style={{ ...S.statCard, background: '#fef2f2', borderColor: '#fecaca' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#991b1b' }}>📤 {t.totalDebts}</div>
          <div style={{ fontSize: 20, fontWeight: 900, color: '#dc2626', marginTop: 4 }}>
            Rs. {fmt(summaryTotals.totalDebt)}
          </div>
        </div>
        <div style={{ ...S.statCard, background: '#eff6ff', borderColor: '#bfdbfe' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#1e40af' }}>⚖️ {t.balance}</div>
          <div style={{ fontSize: 20, fontWeight: 900, color: '#2563eb', marginTop: 4 }}>
            Rs. {fmt(currentOutstanding)}
          </div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div style={S.tabBar}>
        <button
          onClick={() => setActiveTab('ledger')}
          style={{ ...S.tabBtn, ...(activeTab === 'ledger' ? S.tabBtnActive : {}) }}
        >
          {t.tabLedger} ({customerLogs.length})
        </button>
        <button
          onClick={() => setActiveTab('invoices')}
          style={{ ...S.tabBtn, ...(activeTab === 'invoices' ? S.tabBtnActive : {}) }}
        >
          {t.tabInvoices} ({invoices.length})
        </button>
      </div>

      {/* ── TAB 1: 📜 මුදල් ලබාගැනීම් & ණය ඉතිහාසය (DEDICATED LEDGER) ── */}
      {activeTab === 'ledger' && (
        <div style={S.tableCard}>
          {/* Sub Filters */}
          <div style={S.filterBar}>
            <button
              onClick={() => setFilterType('all')}
              style={{ ...S.filterPill, ...(filterType === 'all' ? S.filterPillActive : {}) }}
            >
              {t.filterAll} ({customerLogs.length})
            </button>
            <button
              onClick={() => setFilterType('payment')}
              style={{ ...S.filterPill, ...(filterType === 'payment' ? S.filterPillActive : {}) }}
            >
              {t.filterPayments}
            </button>
            <button
              onClick={() => setFilterType('credit')}
              style={{ ...S.filterPill, ...(filterType === 'credit' ? S.filterPillActive : {}) }}
            >
              {t.filterDebts}
            </button>
          </div>

          <table style={S.table}>
            <thead>
              <tr style={S.thRow}>
                <th style={S.th}>#</th>
                <th style={S.th}>{t.date} & {t.time}</th>
                <th style={S.th}>{t.type}</th>
                <th style={S.th}>{t.desc}</th>
                <th style={S.th}>{t.method}</th>
                <th style={{ ...S.th, textAlign: 'right' }}>{t.amount}</th>
                <th style={{ ...S.th, textAlign: 'right' }}>{t.balAfter}</th>
                <th style={{ ...S.th, textAlign: 'center' }}>{t.action}</th>
              </tr>
            </thead>
            <tbody>
              {filteredLogs.length === 0 ? (
                <tr><td colSpan="8" style={S.emptyTd}>{t.noLedger}</td></tr>
              ) : (
                filteredLogs.map((log, idx) => {
                  const isPay = log.isPayment;
                  return (
                    <tr key={log.id || idx} style={S.tr}>
                      <td style={S.td}>{idx + 1}</td>
                      <td style={S.td}>
                        <div style={{ fontWeight: 700, color: '#1e293b' }}>{log.dateTimeInfo.date}</div>
                        <div style={{ fontSize: 11, color: '#64748b' }}>{log.dateTimeInfo.time}</div>
                      </td>
                      <td style={S.td}>
                        {isPay ? (
                          <span style={S.badgeGreen}>🟢 {t.paymentIn}</span>
                        ) : (
                          <span style={S.badgeRed}>🔴 {t.debtOut}</span>
                        )}
                      </td>
                      <td style={{ ...S.td, color: '#334155', fontWeight: 600 }}>
                        {log.desc}
                      </td>
                      <td style={{ ...S.td, color: '#64748b', fontSize: 12 }}>
                        {log.method}
                      </td>
                      <td style={{ ...S.td, textAlign: 'right', fontWeight: 900, color: isPay ? '#16a34a' : '#dc2626', fontSize: 15 }}>
                        {isPay ? '-' : '+'}Rs.{fmt(log.amount)}
                      </td>
                      <td style={{ ...S.td, textAlign: 'right', fontWeight: 800, color: '#1e293b' }}>
                        {log.balanceAfter !== null ? `Rs.${fmt(log.balanceAfter)}` : '-'}
                      </td>
                      <td style={{ ...S.td, textAlign: 'center' }}>
                        <button
                          onClick={() => handlePrintLogSlip(log)}
                          style={S.printBtn}
                        >
                          {t.print}
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* ── TAB 2: INVOICES (බිල්පත්) ── */}
      {activeTab === 'invoices' && (
        <div style={S.tableCard}>
          <table style={S.table}>
            <thead>
              <tr style={S.thRow}>
                <th style={S.th}>#</th>
                <th style={S.th}>{t.date} & {t.time}</th>
                <th style={S.th}>බිල්පත් අංකය</th>
                <th style={{ ...S.th, textAlign: 'right' }}>මුදල</th>
                <th style={{ ...S.th, textAlign: 'right' }}>ගෙවූ මුදල</th>
                <th style={{ ...S.th, textAlign: 'right' }}>හිඟ මුදල</th>
                <th style={{ ...S.th, textAlign: 'center' }}>{t.action}</th>
              </tr>
            </thead>
            <tbody>
              {invoices.length === 0 ? (
                <tr><td colSpan="7" style={S.emptyTd}>{t.noInvoices}</td></tr>
              ) : (
                invoices.map((inv, idx) => (
                  <tr key={inv.id || idx} style={S.tr}>
                    <td style={S.td}>{idx + 1}</td>
                    <td style={S.td}>
                      <div style={{ fontWeight: 700, color: '#1e293b' }}>{inv.dateTimeInfo.date}</div>
                      <div style={{ fontSize: 11, color: '#64748b' }}>{inv.dateTimeInfo.time}</div>
                    </td>
                    <td style={{ ...S.td, fontWeight: 700, color: '#2563eb' }}>
                      #{inv.invoiceNumber}
                    </td>
                    <td style={{ ...S.td, textAlign: 'right', fontWeight: 800 }}>
                      Rs.{fmt(inv.netAmount)}
                    </td>
                    <td style={{ ...S.td, textAlign: 'right', color: '#16a34a', fontWeight: 700 }}>
                      Rs.{fmt(inv.payAmount)}
                    </td>
                    <td style={{ ...S.td, textAlign: 'right', color: inv.balance > 0 ? '#dc2626' : '#64748b', fontWeight: 800 }}>
                      Rs.{fmt(inv.balance)}
                    </td>
                    <td style={{ ...S.td, textAlign: 'center' }}>
                      <button
                        onClick={() => setSelectedPrintInvoice(inv)}
                        style={S.printBtn}
                      >
                        🖨️ Print
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* ── MODAL: RECEIVE PAYMENT ── */}
      {showPayModal && (
        <div style={S.modalOverlay}>
          <div style={S.modalBox}>
            <div style={S.modalHead}>
              <h3 style={{ margin: 0, fontSize: 18, color: '#1e293b' }}>💵 {t.payModalTitle}</h3>
              <button onClick={() => setShowPayModal(false)} style={S.closeModalBtn}>✕</button>
            </div>

            <div style={{ background: '#f8fafc', padding: 12, borderRadius: 10, marginBottom: 14 }}>
              <div style={{ fontSize: 12, color: '#64748b' }}>වත්මන් ණය ශේෂය:</div>
              <div style={{ fontSize: 20, fontWeight: 900, color: '#dc2626' }}>Rs. {fmt(currentOutstanding)}</div>
            </div>

            <div style={{ marginBottom: 14 }}>
              <label style={S.label}>{t.amountLabel} *</label>
              <input
                type="number"
                step="any"
                autoFocus
                value={payAmountInput}
                onChange={e => setPayAmountInput(e.target.value)}
                placeholder="0.00"
                style={{ ...S.input, fontSize: 18, fontWeight: 800, color: '#16a34a' }}
              />
            </div>

            {/* Live New Balance Display */}
            {nn(payAmountInput) > 0 && (
              <div style={{ background: '#dcfce7', border: '1px solid #86efac', padding: 10, borderRadius: 8, marginBottom: 14 }}>
                <div style={{ fontSize: 12, color: '#166534', fontWeight: 700 }}>ගෙවීමෙන් පසු නව ශේෂය (Live Balance):</div>
                <div style={{ fontSize: 18, fontWeight: 900, color: '#15803d' }}>
                  Rs. {fmt(liveBalanceAfterPay)}
                </div>
              </div>
            )}

            <div style={{ marginBottom: 14 }}>
              <label style={S.label}>{t.payMethod}</label>
              <select
                value={payMethodInput}
                onChange={e => setPayMethodInput(e.target.value)}
                style={S.input}
              >
                <option value="Cash">Cash (මුදල්)</option>
                <option value="Card">Card / Bank Transfer</option>
                <option value="Online">Online / QR</option>
                <option value="Cheque">Cheque</option>
              </select>
            </div>

            <div style={{ marginBottom: 18 }}>
              <label style={S.label}>{t.note}</label>
              <input
                type="text"
                value={payNoteInput}
                onChange={e => setPayNoteInput(e.target.value)}
                placeholder="සටහනක් ඇතුළත් කරන්න..."
                style={S.input}
              />
            </div>

            <div style={{ display: 'flex', gap: 10 }}>
              <button
                type="button"
                onClick={() => setShowPayModal(false)}
                style={S.modalCancelBtn}
              >
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={isActionLoading}
                onClick={() => handleSavePayment(false)}
                style={S.modalSaveBtn}
              >
                {t.saveOnly}
              </button>
              <button
                type="button"
                disabled={isActionLoading}
                onClick={() => handleSavePayment(true)}
                style={S.modalPrintBtn}
              >
                {t.saveAndPrint}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL: ADD DEBT ── */}
      {showDebtModal && (
        <div style={S.modalOverlay}>
          <div style={S.modalBox}>
            <div style={S.modalHead}>
              <h3 style={{ margin: 0, fontSize: 18, color: '#1e293b' }}>➕ {t.debtModalTitle}</h3>
              <button onClick={() => setShowDebtModal(false)} style={S.closeModalBtn}>✕</button>
            </div>

            <div style={{ background: '#f8fafc', padding: 12, borderRadius: 10, marginBottom: 14 }}>
              <div style={{ fontSize: 12, color: '#64748b' }}>වත්මන් ණය ශේෂය:</div>
              <div style={{ fontSize: 20, fontWeight: 900, color: '#dc2626' }}>Rs. {fmt(currentOutstanding)}</div>
            </div>

            <div style={{ marginBottom: 14 }}>
              <label style={S.label}>{t.debtAmountLabel} *</label>
              <input
                type="number"
                step="any"
                autoFocus
                value={debtAmountInput}
                onChange={e => setDebtAmountInput(e.target.value)}
                placeholder="0.00"
                style={{ ...S.input, fontSize: 18, fontWeight: 800, color: '#dc2626' }}
              />
            </div>

            {/* Live New Balance Display */}
            {nn(debtAmountInput) > 0 && (
              <div style={{ background: '#fee2e2', border: '1px solid #fca5a5', padding: 10, borderRadius: 8, marginBottom: 14 }}>
                <div style={{ fontSize: 12, color: '#991b1b', fontWeight: 700 }}>එකතු කිරීමෙන් පසු නව ශේෂය (Live Balance):</div>
                <div style={{ fontSize: 18, fontWeight: 900, color: '#dc2626' }}>
                  Rs. {fmt(liveBalanceAfterDebt)}
                </div>
              </div>
            )}

            <div style={{ marginBottom: 18 }}>
              <label style={S.label}>{t.note}</label>
              <input
                type="text"
                value={debtNoteInput}
                onChange={e => setDebtNoteInput(e.target.value)}
                placeholder="ණය විස්තරය..."
                style={S.input}
              />
            </div>

            <div style={{ display: 'flex', gap: 10 }}>
              <button
                type="button"
                onClick={() => setShowDebtModal(false)}
                style={S.modalCancelBtn}
              >
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={isActionLoading}
                onClick={() => handleSaveDebt(false)}
                style={S.modalSaveBtn}
              >
                {t.saveOnly}
              </button>
              <button
                type="button"
                disabled={isActionLoading}
                onClick={() => handleSaveDebt(true)}
                style={S.modalPrintBtn}
              >
                {t.saveAndPrint}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL: EDIT PROFILE & PHOTO ── */}
      {showEditModal && (
        <div style={S.modalOverlay}>
          <div style={S.modalBox}>
            <div style={S.modalHead}>
              <h3 style={{ margin: 0, fontSize: 18, color: '#1e293b' }}>✏️ {t.editDetails}</h3>
              <button onClick={() => setShowEditModal(false)} style={S.closeModalBtn}>✕</button>
            </div>

            <form onSubmit={handleSaveProfile} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 14, background: '#f8fafc', padding: 10, borderRadius: 10 }}>
                <div style={{ width: 60, height: 60, borderRadius: '50%', overflow: 'hidden', background: '#e2e8f0', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  {editFormData.profilePicture ? (
                    <img src={editFormData.profilePicture} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  ) : (
                    <span style={{ fontSize: 24, color: '#94a3b8' }}>📷</span>
                  )}
                </div>
                <div>
                  <label style={{ padding: '6px 12px', background: '#e0e7ff', color: '#4338ca', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer', display: 'inline-block' }}>
                    📁 {t.uploadPhoto}
                    <input type="file" accept="image/*" onChange={handleProfilePhotoChange} style={{ display: 'none' }} />
                  </label>
                  {editFormData.profilePicture && (
                    <button
                      type="button"
                      onClick={() => setEditFormData(prev => ({ ...prev, profilePicture: '' }))}
                      style={{ marginLeft: 8, padding: '6px 10px', background: '#fee2e2', color: '#dc2626', border: 'none', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}
                    >
                      ✕ {t.removePhoto}
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label style={S.label}>නම *</label>
                <input
                  style={S.input}
                  value={editFormData.name}
                  onChange={e => setEditFormData({ ...editFormData, name: e.target.value })}
                  required
                />
              </div>

              <div>
                <label style={S.label}>දුරකථන *</label>
                <input
                  style={S.input}
                  value={editFormData.phone}
                  onChange={e => setEditFormData({ ...editFormData, phone: e.target.value })}
                  required
                />
              </div>

              <div>
                <label style={S.label}>ලිපිනය</label>
                <input
                  style={S.input}
                  value={editFormData.address}
                  onChange={e => setEditFormData({ ...editFormData, address: e.target.value })}
                />
              </div>

              <div>
                <label style={S.label}>NIC</label>
                <input
                  style={S.input}
                  value={editFormData.nic}
                  onChange={e => setEditFormData({ ...editFormData, nic: e.target.value })}
                />
              </div>

              <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
                <button type="button" onClick={() => setShowEditModal(false)} style={S.modalCancelBtn}>
                  {t.cancel}
                </button>
                <button type="submit" disabled={isActionLoading} style={S.modalSaveBtn}>
                  {isActionLoading ? t.saving : t.saveOnly}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

/* ════════════════════════════════════════
   STYLES
════════════════════════════════════════ */
const S = {
  wrapper: { padding: 16, fontFamily: 'sans-serif', background: '#f8fafc', minHeight: '100%' },
  profileCard: { background: '#ffffff', borderRadius: 14, padding: 18, border: '1px solid #e2e8f0', boxShadow: '0 4px 6px -1px rgba(0,0,0,0.05)', marginBottom: 14 },
  avatarWrapper: { width: 70, height: 70, borderRadius: '50%', overflow: 'hidden', border: '2px solid #e2e8f0', flexShrink: 0 },
  avatarImg: { width: '100%', height: '100%', objectFit: 'cover' },
  avatarPlaceholder: { width: '100%', height: '100%', background: 'linear-gradient(135deg,#3b82f6,#2563eb)', color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 26, fontWeight: 800 },
  customerName: { margin: '0 0 6px 0', fontSize: 20, color: '#1e293b', fontWeight: 800 },
  infoGrid: { display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 13, color: '#475569' },
  balBox: { background: '#fef2f2', border: '2px solid #fca5a5', borderRadius: 12, padding: '10px 16px', textAlign: 'right', minWidth: 160 },

  actionBar: { display: 'flex', gap: 10, marginTop: 14, paddingTop: 14, borderTop: '1px solid #f1f5f9', flexWrap: 'wrap' },
  payBtn: { padding: '9px 18px', background: '#16a34a', color: 'white', border: 'none', borderRadius: 8, fontWeight: 700, fontSize: 13, cursor: 'pointer', boxShadow: '0 2px 4px rgba(22,163,74,0.2)' },
  debtBtn: { padding: '9px 18px', background: '#dc2626', color: 'white', border: 'none', borderRadius: 8, fontWeight: 700, fontSize: 13, cursor: 'pointer', boxShadow: '0 2px 4px rgba(220,38,38,0.2)' },
  editBtn: { padding: '9px 16px', background: '#f1f5f9', color: '#334155', border: '1px solid #cbd5e1', borderRadius: 8, fontWeight: 700, fontSize: 13, cursor: 'pointer' },
  refreshBtn: { padding: '9px 14px', background: '#f8fafc', color: '#64748b', border: '1px solid #e2e8f0', borderRadius: 8, fontWeight: 600, fontSize: 13, cursor: 'pointer' },

  statsGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginBottom: 14 },
  statCard: { padding: '12px 14px', borderRadius: 12, border: '1px solid' },

  tabBar: { display: 'flex', gap: 8, marginBottom: 12, borderBottom: '2px solid #e2e8f0', paddingBottom: 4 },
  tabBtn: { padding: '8px 16px', background: 'transparent', border: 'none', borderBottom: '3px solid transparent', fontWeight: 700, fontSize: 14, color: '#64748b', cursor: 'pointer' },
  tabBtnActive: { color: '#2563eb', borderBottom: '3px solid #2563eb' },

  filterBar: { display: 'flex', gap: 8, padding: '10px 14px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0' },
  filterPill: { padding: '5px 12px', borderRadius: 20, border: '1px solid #cbd5e1', background: 'white', color: '#475569', fontSize: 12, fontWeight: 700, cursor: 'pointer' },
  filterPillActive: { background: '#2563eb', color: 'white', borderColor: '#2563eb' },

  tableCard: { background: 'white', borderRadius: 12, border: '1px solid #e2e8f0', overflowX: 'auto', boxShadow: '0 2px 4px rgba(0,0,0,0.02)' },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: 13 },
  thRow: { background: '#f8fafc' },
  th: { padding: '12px 14px', borderBottom: '2px solid #e2e8f0', color: '#475569', fontWeight: 700, fontSize: 12, textAlign: 'left' },
  tr: { borderBottom: '1px solid #f1f5f9' },
  td: { padding: '12px 14px', color: '#334155', verticalAlign: 'middle' },
  emptyTd: { padding: 40, textAlign: 'center', color: '#94a3b8', fontWeight: 600 },

  printBtn: { padding: '6px 12px', background: '#2563eb', color: 'white', border: 'none', borderRadius: 6, fontWeight: 700, fontSize: 11, cursor: 'pointer', boxShadow: '0 2px 4px rgba(37,99,235,0.2)' },
  badgeGreen: { background: '#dcfce7', color: '#166534', padding: '4px 8px', borderRadius: 6, fontWeight: 700, fontSize: 11, display: 'inline-block' },
  badgeRed: { background: '#fee2e2', color: '#991b1b', padding: '4px 8px', borderRadius: 6, fontWeight: 700, fontSize: 11, display: 'inline-block' },

  modalOverlay: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10001, padding: 16 },
  modalBox: { background: 'white', padding: 22, borderRadius: 16, width: '100%', maxWidth: 440, boxShadow: '0 20px 40px rgba(0,0,0,0.25)' },
  modalHead: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  closeModalBtn: { background: '#f1f5f9', border: 'none', width: 30, height: 30, borderRadius: '50%', cursor: 'pointer', fontWeight: 'bold' },
  label: { display: 'block', marginBottom: 4, fontWeight: 700, fontSize: 12, color: '#475569' },
  input: { width: '100%', padding: '10px 12px', borderRadius: 8, border: '2px solid #e2e8f0', fontSize: 13, boxSizing: 'border-box' },
  modalCancelBtn: { flex: 1, padding: 11, background: '#f1f5f9', color: '#64748b', border: 'none', borderRadius: 8, fontWeight: 700, cursor: 'pointer' },
  modalSaveBtn: { flex: 1, padding: 11, background: '#2563eb', color: 'white', border: 'none', borderRadius: 8, fontWeight: 700, cursor: 'pointer' },
  modalPrintBtn: { flex: 1.3, padding: 11, background: 'linear-gradient(135deg,#10b981,#059669)', color: 'white', border: 'none', borderRadius: 8, fontWeight: 700, cursor: 'pointer' }
};