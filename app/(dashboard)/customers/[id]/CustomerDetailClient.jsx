'use client';
// app/(dashboard)/customers/[id]/CustomerDetailClient.jsx · v9.5 (Strict Customer Isolation Edition)
// 🛡️ Zero cross-customer data leakage. Strict ID & 9-digit Phone matching.
// ⚡ High-Speed Unified Customer Ledger, Real-time Running Balance & Direct InvoiceOutputManager Printing.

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
import { normalizeDate } from '@/lib/utils';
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

// Extract clean 9-digit mobile suffix (e.g., 771234567)
const cleanPhone9 = (val) => {
  if (!val) return '';
  const digits = String(val).replace(/\D/g, '');
  return digits.length >= 9 ? digits.slice(-9) : '';
};

// Comprehensive Date & Time Formatter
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
    tabInvoices: '🧾 බිල්පත් (Invoices)',
    tabLedger: '📜 ගනුදෙනු ඉතිහාසය (Ledger)',
    tabLoans: '💰 ණය වාර්තා (Credit / Loans)',
    noInvoices: 'මෙම පාරිභෝගිකයාගේ බිල්පත් කිසිවක් හමු නොවීය.',
    noLedger: 'මෙම පාරිභෝගිකයාගේ ගනුදෙනු ඉතිහාසයක් හමු නොවීය.',
    noLoans: 'මෙම පාරිභෝගිකයාගේ ණය වාර්තා කිසිවක් හමු නොවීය.',
    date: 'දිනය',
    time: 'වේලාව',
    invNo: 'බිල්පත් අංකය',
    amount: 'මුදල',
    paid: 'ගෙවූ මුදල',
    creditDue: 'හිඟ මුදල',
    status: 'තත්ත්වය',
    action: 'ක්‍රියා',
    print: '🖨️ Print',
    printReceipt: '🖨️ රිසිට්පත Print',
    type: 'වර්ගය',
    desc: 'විස්තරය',
    balAfter: 'ශේෂය (Balance)',
    paymentIn: 'මුදල් ලැබීම (IN)',
    debtOut: 'ණය / බිල්පත් (OUT)',
    payModalTitle: 'මුදල් ලබාගැනීම (Receive Payment)',
    debtModalTitle: 'නව ණය ඇතුළත් කිරීම (Add Credit Entry)',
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
    settled: 'පියවා ඇත',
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
    tabInvoices: '🧾 Invoices',
    tabLedger: '📜 Transaction History (Ledger)',
    tabLoans: '💰 Loan / Credit Records',
    noInvoices: 'No invoices found for this customer.',
    noLedger: 'No transaction history found for this customer.',
    noLoans: 'No loan records found for this customer.',
    date: 'Date',
    time: 'Time',
    invNo: 'Invoice No',
    amount: 'Amount',
    paid: 'Paid',
    creditDue: 'Credit Due',
    status: 'Status',
    action: 'Action',
    print: '🖨️ Print',
    printReceipt: '🖨️ Print Slip',
    type: 'Type',
    desc: 'Description',
    balAfter: 'Balance After',
    paymentIn: 'Payment Received (IN)',
    debtOut: 'Debt / Invoice (OUT)',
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
    settled: 'Settled',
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

  // Primary States
  const [customer, setCustomer] = useState(initialCustomer || null);
  const [invoices, setInvoices] = useState([]);
  const [ledgerEntries, setLedgerEntries] = useState([]);
  const [loans, setLoans] = useState([]);
  const [loading, setLoading] = useState(!initialCustomer);
  const [activeTab, setActiveTab] = useState('ledger');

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

  /* ── 1. Strict Target Customer Identifier Registry ── */
  const { targetCustomerIds, targetPhones9, targetCleanName } = useMemo(() => {
    const targetCustomerIds = new Set();
    const targetPhones9 = new Set();
    let targetCleanName = '';

    const registerTarget = (cust) => {
      if (!cust) return;
      if (cust.id) targetCustomerIds.add(String(cust.id).trim());
      if (cust._id) targetCustomerIds.add(String(cust._id).trim());
      if (cust.customerId) targetCustomerIds.add(String(cust.customerId).trim());

      const p9 = cleanPhone9(cust.phone || cust.mobile);
      if (p9) targetPhones9.add(p9);

      if (cust.name) {
        const nm = String(cust.name).trim().toLowerCase();
        // Ignore generic placeholder names to avoid matching unrelated cash customers
        if (nm && !['cash', 'walk-in', 'walk in', 'customer', 'පාරිභෝගිකයා', 'guest'].includes(nm)) {
          targetCleanName = nm;
        }
      }
    };

    if (customerId) targetCustomerIds.add(String(customerId).trim());
    if (customer) registerTarget(customer);
    if (initialCustomer) registerTarget(initialCustomer);

    return { targetCustomerIds, targetPhones9, targetCleanName };
  }, [customerId, customer, initialCustomer]);

  /* ── 2. Bulletproof 100% Strict Customer Match Filter ── */
  const recordBelongsToThisCustomer = useCallback((rec) => {
    if (!rec) return false;

    // A. Strict Tenant / Multi-user check
    const recUid = String(rec.uid || rec.userId || '').trim();
    if (recUid && activeUid && recUid !== activeUid) {
      return false; // Reject records belonging to another store/tenant
    }

    // B. Check Explicit Customer ID fields (NEVER compare rec.id which is the invoice/tx id!)
    const recCustomerId = String(
      rec.customerId ||
      rec.customer_id ||
      rec.cusId ||
      rec.clientId ||
      rec.customer?.id ||
      rec.customer?.customerId ||
      rec.customer?._id ||
      (typeof rec.customer === 'string' && rec.customer.startsWith('cust_') ? rec.customer : '') ||
      ''
    ).trim();

    // If record has a customer ID, check if it matches our customer
    if (recCustomerId) {
      if (targetCustomerIds.has(recCustomerId)) return true;
      // If it has a non-empty customerId that does NOT match our customer, REJECT IMMEDIATELY!
      return false;
    }

    // C. Strict Phone Matching (Exact 9 digits mobile match)
    const recPhone9 = cleanPhone9(
      rec.customerPhone ||
      rec.phone ||
      rec.mobile ||
      rec.custPhone ||
      rec.customer?.phone ||
      rec.customer?.mobile
    );

    if (recPhone9 && targetPhones9.size > 0) {
      if (targetPhones9.has(recPhone9)) return true;
      // If it has a phone number but doesn't match this customer, REJECT!
      return false;
    }

    // D. Strict Exact Name Matching (Only used if record has NO customerId and NO phone)
    if (targetCleanName) {
      const recName = String(
        rec.customerName ||
        rec.custName ||
        rec.clientName ||
        rec.customer?.name ||
        (typeof rec.customer === 'string' && !rec.customer.startsWith('cust_') ? rec.customer : '') ||
        ''
      ).trim().toLowerCase();

      if (recName && recName === targetCleanName) {
        return true;
      }
    }

    // If none matched, reject the record!
    return false;
  }, [activeUid, targetCustomerIds, targetPhones9, targetCleanName]);

  /* ── 3. Unified Data Fetcher & Isolated Ledger Synthesizer ── */
  const loadAllCustomerData = useCallback(async () => {
    try {
      await ensureDbOpen();

      // Step A: Load Customer Info
      let currentCust = customer || initialCustomer;
      if (!currentCust && localDb.customers) {
        const allCusts = await localDb.customers.toArray();
        currentCust = allCusts.find(c => {
          const cId = String(c.id || c._id || c.customerId || '');
          return cId === String(customerId);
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

      // Step B: Load Invoices
      let rawInvs = [];
      if (localDb.invoices) {
        const localInvs = await localDb.invoices.toArray();
        rawInvs = rawInvs.concat(localInvs);
      }
      if (localDb.sales) {
        const localSales = await localDb.sales.toArray();
        rawInvs = rawInvs.concat(localSales);
      }

      if (navigator.onLine && db && activeUid) {
        try {
          const invSnap = await getDocs(query(collection(db, 'invoices'), where('uid', '==', activeUid)));
          const cloudInvs = invSnap.docs.map(d => ({ id: d.id, ...d.data() }));
          if (cloudInvs.length > 0) {
            rawInvs = rawInvs.concat(cloudInvs);
            if (localDb.invoices) await localDb.invoices.bulkPut(cloudInvs).catch(() => {});
          }
        } catch {}
      }

      // Filter Invoices STRICTLY for this customer
      const invMap = new Map();
      rawInvs.forEach(inv => {
        if (recordBelongsToThisCustomer(inv)) {
          const key = String(inv.id || inv.invoiceNumber || inv._id);
          invMap.set(key, {
            ...inv,
            id: key,
            invoiceNumber: inv.invoiceNumber || inv.invoiceNo || key,
            netAmount: nn(inv.netAmount ?? inv.total ?? inv.finalTotal ?? inv.netPayable),
            payAmount: nn(inv.payAmount ?? inv.paidAmount ?? inv.paid),
            balance: nn(inv.balance ?? inv.dueAmount ?? inv.creditBalance ?? (nn(inv.netAmount ?? inv.total) - nn(inv.payAmount ?? inv.paidAmount))),
            dateTimeInfo: formatDateTime(inv.createdAt || inv.date || inv.timestamp)
          });
        }
      });
      const sortedInvoices = Array.from(invMap.values()).sort(
        (a, b) => (b.dateTimeInfo.raw?.getTime() || 0) - (a.dateTimeInfo.raw?.getTime() || 0)
      );
      setInvoices(sortedInvoices);

      // Step C: Scan Tables for Transactions
      let rawTxs = [];
      if (localDb.transactions) {
        try { rawTxs.push(...(await localDb.transactions.toArray())); } catch {}
      }
      if (localDb.customer_transactions) {
        try { rawTxs.push(...(await localDb.customer_transactions.toArray())); } catch {}
      }
      if (localDb.loans) {
        try { rawTxs.push(...(await localDb.loans.toArray())); } catch {}
      }

      // Firestore Transactions
      if (navigator.onLine && db) {
        if (activeUid) {
          try {
            const txSnap = await getDocs(query(collection(db, 'transactions'), where('uid', '==', activeUid)));
            txSnap.docs.forEach(d => rawTxs.push({ id: d.id, ...d.data() }));
          } catch {}
        }
        if (customerId) {
          try {
            const subSnap = await getDocs(collection(db, 'customers', String(customerId), 'transactions'));
            subSnap.docs.forEach(d => rawTxs.push({ id: d.id, ...d.data() }));
          } catch {}
        }
      }

      // Step D: Synthesize Isolated Ledger ONLY for THIS Customer
      const unifiedLedgerMap = new Map();

      // 1. Add direct transactions that STRICTLY belong to this customer
      rawTxs.forEach((tx) => {
        if (recordBelongsToThisCustomer(tx)) {
          const key = String(tx.id || tx._id || `${tx.createdAt}_${tx.amount}`);
          const typeStr = String(tx.type || tx.category || tx.transactionType || '').toLowerCase();
          const isPayment = (
            typeStr.includes('pay') ||
            typeStr.includes('in') ||
            typeStr.includes('settle') ||
            typeStr.includes('receive') ||
            nn(tx.amountReceived) > 0 ||
            tx.direction === 'in'
          );
          const amt = nn(tx.amount ?? tx.paidAmount ?? tx.paymentAmount ?? tx.creditAmount ?? tx.amountReceived);
          if (amt > 0) {
            unifiedLedgerMap.set(key, {
              id: key,
              type: isPayment ? 'payment' : 'credit',
              isPayment,
              amount: amt,
              desc: tx.note || tx.description || tx.desc || tx.reason || (isPayment ? 'මුදල් ලැබීම (Payment Received)' : 'ණය ඇතුළත් කිරීම (Credit Entry)'),
              dateTimeInfo: formatDateTime(tx.createdAt || tx.date || tx.timestamp),
              rawRef: tx
            });
          }
        }
      });

      // 2. Add THIS Customer's Invoice Purchases & Cash Payments to Ledger
      sortedInvoices.forEach((inv) => {
        const invKey = String(inv.id || inv.invoiceNumber);

        // Bill Purchase Entry
        const billKey = `inv_bill_${invKey}`;
        if (!unifiedLedgerMap.has(billKey) && inv.netAmount > 0) {
          unifiedLedgerMap.set(billKey, {
            id: billKey,
            type: 'credit',
            isPayment: false,
            amount: inv.netAmount,
            desc: `බිල්පත #${inv.invoiceNumber} (භාණ්ඩ මිලදී ගැනීම)`,
            dateTimeInfo: inv.dateTimeInfo,
            invoice: inv,
            rawRef: inv
          });
        }

        // Bill Checkout Cash Paid Entry
        if (inv.payAmount > 0) {
          const payKey = `inv_pay_${invKey}`;
          if (!unifiedLedgerMap.has(payKey)) {
            const rawTime = inv.dateTimeInfo.raw ? new Date(inv.dateTimeInfo.raw.getTime() + 500) : new Date();
            unifiedLedgerMap.set(payKey, {
              id: payKey,
              type: 'payment',
              isPayment: true,
              amount: inv.payAmount,
              desc: `බිල්පත #${inv.invoiceNumber} සඳහා මුදල් ගෙවීම (${inv.paymentMethod || 'Cash'})`,
              dateTimeInfo: formatDateTime(rawTime),
              invoice: inv,
              rawRef: inv
            });
          }
        }
      });

      // 3. Sort Chronologically (oldest to newest) to calculate Running Balance correctly
      const chronologicalLedger = Array.from(unifiedLedgerMap.values()).sort((a, b) => {
        const tA = a.dateTimeInfo.raw?.getTime() || 0;
        const tB = b.dateTimeInfo.raw?.getTime() || 0;
        return tA - tB;
      });

      let running = 0;
      chronologicalLedger.forEach((entry) => {
        if (entry.isPayment) {
          running = Math.max(0, running - entry.amount);
        } else {
          running = running + entry.amount;
        }
        entry.balanceAfter = running;
      });

      // Reverse to show latest transactions at the top
      const finalLedger = [...chronologicalLedger].reverse();
      setLedgerEntries(finalLedger);

      // Separate loans for loans tab
      const loanList = finalLedger.filter(item => !item.isPayment);
      setLoans(loanList);

    } catch (err) {
      console.error('Error loading customer details:', err);
    } finally {
      setLoading(false);
    }
  }, [customerId, customer, initialCustomer, activeUid, recordBelongsToThisCustomer]);

  useEffect(() => {
    loadAllCustomerData();
  }, [loadAllCustomerData]);

  const currentOutstanding = nn(customer?.currentBalance ?? customer?.balance ?? 0);

  /* ── 4. Live Balance Computations ── */
  const liveBalanceAfterPay = useMemo(() => {
    const entered = nn(payAmountInput);
    return Math.max(0, currentOutstanding - entered);
  }, [currentOutstanding, payAmountInput]);

  const liveBalanceAfterDebt = useMemo(() => {
    const entered = nn(debtAmountInput);
    return currentOutstanding + entered;
  }, [currentOutstanding, debtAmountInput]);

  /* ── 5. Print Launchers (Directly invokes InvoiceOutputManager) ── */
  const handlePrintInvoice = (inv) => {
    const payload = {
      invoiceNumber: inv.invoiceNumber || inv.id,
      date: inv.dateTimeInfo.date,
      time: inv.dateTimeInfo.time,
      createdAt: inv.createdAt || inv.dateTimeInfo.date,
      customerName: customer?.name || inv.customerName || 'Customer',
      customerPhone: customer?.phone || inv.customerPhone || '',
      items: inv.items && inv.items.length > 0 ? inv.items : [
        { name: 'General Purchase / බිල්පත් භාණ්ඩ', qty: 1, unitPrice: inv.netAmount, price: inv.netAmount, total: inv.netAmount }
      ],
      grossTotal: inv.grossTotal || inv.netAmount,
      subtotal: inv.subtotal || inv.netAmount,
      discount: inv.discount || 0,
      netAmount: inv.netAmount,
      payAmount: inv.payAmount,
      balance: inv.balance,
      paymentMethod: inv.paymentMethod || 'Cash',
      _isReceipt: false
    };
    setSelectedPrintInvoice(payload);
  };

  const handlePrintLedgerReceipt = (entry) => {
    if (entry.invoice) {
      return handlePrintInvoice(entry.invoice);
    }

    const amt = nn(entry.amount);
    const isPay = entry.isPayment;
    const payload = {
      invoiceNumber: isPay ? `REC-${String(entry.id || Date.now()).slice(-6)}` : `CRD-${String(entry.id || Date.now()).slice(-6)}`,
      date: entry.dateTimeInfo?.date || formatDateTime(new Date()).date,
      time: entry.dateTimeInfo?.time || formatDateTime(new Date()).time,
      createdAt: new Date().toISOString(),
      customerName: customer?.name || 'Customer',
      customerPhone: customer?.phone || '',
      items: [
        {
          name: entry.desc || (isPay ? 'මුදල් ලැබීම (Payment)' : 'ණය ඇතුළත් කිරීම (Credit)'),
          qty: 1,
          unitPrice: amt,
          price: amt,
          total: amt
        }
      ],
      grossTotal: amt,
      netAmount: amt,
      payAmount: isPay ? amt : 0,
      balance: entry.balanceAfter !== undefined ? nn(entry.balanceAfter) : (isPay ? 0 : amt),
      paymentMethod: isPay ? 'Cash' : 'Credit',
      _isReceipt: true,
      _receiptType: isPay ? 'payment' : 'credit'
    };
    setSelectedPrintInvoice(payload);
  };

  /* ── 6. Action: Receive Payment ── */
  const handleSavePayment = async (shouldPrint = false) => {
    const amount = nn(payAmountInput);
    if (amount <= 0) return alert('කරුණාකර වලංගු මුදලක් ඇතුළත් කරන්න.');
    setIsActionLoading(true);

    const txId = 'tx_' + Date.now();
    const nowIso = new Date().toISOString();
    const newBal = Math.max(0, currentOutstanding - amount);

    const txRecord = {
      id: txId,
      customerId: customer?.id || customerId,
      customerName: customer?.name || '',
      customerPhone: customer?.phone || '',
      uid: activeUid,
      type: 'payment',
      amount: amount,
      paymentMethod: payMethodInput,
      note: payNoteInput.trim() || 'Payment Received',
      previousBalance: currentOutstanding,
      balanceAfter: newBal,
      createdAt: nowIso,
      updatedAt: nowIso,
      synced: 0
    };

    try {
      await ensureDbOpen();
      if (localDb.transactions) await localDb.transactions.put(txRecord);

      const updatedCust = {
        ...customer,
        currentBalance: newBal,
        balance: newBal,
        updatedAt: nowIso
      };
      if (localDb.customers) await localDb.customers.put(updatedCust);

      setCustomer(updatedCust);
      if (onUpdate) onUpdate(updatedCust);

      if (navigator.onLine && db && activeUid) {
        setDoc(doc(db, 'transactions', txId), { ...txRecord, synced: true, createdAt: serverTimestamp() }).catch(() => {});
        updateDoc(doc(db, 'customers', customer?.id || customerId), {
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
        handlePrintLedgerReceipt({
          ...txRecord,
          isPayment: true,
          desc: txRecord.note,
          dateTimeInfo: formatDateTime(nowIso)
        });
      }
    } catch (err) {
      alert('Error saving payment: ' + err.message);
    } finally {
      setIsActionLoading(false);
    }
  };

  /* ── 7. Action: Add Debt / Credit ── */
  const handleSaveDebt = async (shouldPrint = false) => {
    const amount = nn(debtAmountInput);
    if (amount <= 0) return alert('කරුණාකර වලංගු මුදලක් ඇතුළත් කරන්න.');
    setIsActionLoading(true);

    const loanId = 'loan_' + Date.now();
    const nowIso = new Date().toISOString();
    const newBal = currentOutstanding + amount;

    const loanRecord = {
      id: loanId,
      customerId: customer?.id || customerId,
      customerName: customer?.name || '',
      customerPhone: customer?.phone || '',
      uid: activeUid,
      type: 'credit',
      amount: amount,
      note: debtNoteInput.trim() || 'Credit Entry',
      description: debtNoteInput.trim() || 'Credit Entry',
      previousBalance: currentOutstanding,
      balanceAfter: newBal,
      createdAt: nowIso,
      updatedAt: nowIso,
      synced: 0
    };

    try {
      await ensureDbOpen();
      if (localDb.transactions) await localDb.transactions.put(loanRecord);
      if (localDb.loans) await localDb.loans.put(loanRecord);

      const updatedCust = {
        ...customer,
        currentBalance: newBal,
        balance: newBal,
        updatedAt: nowIso
      };
      if (localDb.customers) await localDb.customers.put(updatedCust);

      setCustomer(updatedCust);
      if (onUpdate) onUpdate(updatedCust);

      if (navigator.onLine && db && activeUid) {
        setDoc(doc(db, 'transactions', loanId), { ...loanRecord, synced: true, createdAt: serverTimestamp() }).catch(() => {});
        updateDoc(doc(db, 'customers', customer?.id || customerId), {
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
        handlePrintLedgerReceipt({
          ...loanRecord,
          isPayment: false,
          desc: loanRecord.note,
          dateTimeInfo: formatDateTime(nowIso)
        });
      }
    } catch (err) {
      alert('Error saving debt: ' + err.message);
    } finally {
      setIsActionLoading(false);
    }
  };

  /* ── 8. Action: Update Profile & Photo ── */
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
        updateDoc(doc(db, 'customers', customer?.id || customerId), {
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
      {/* ── Direct InvoiceOutputManager Rendering ── */}
      {selectedPrintInvoice && (
        <InvoiceOutputManager
          invoice={selectedPrintInvoice}
          onClose={() => setSelectedPrintInvoice(null)}
          initialMode="print"
        />
      )}

      {/* Profile Header Card */}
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
          <div style={{ flex: 1, minWidth: 200 }}>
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

      {/* Tabs Bar */}
      <div style={S.tabBar}>
        <button
          onClick={() => setActiveTab('ledger')}
          style={{ ...S.tabBtn, ...(activeTab === 'ledger' ? S.tabBtnActive : {}) }}
        >
          {t.tabLedger} ({ledgerEntries.length})
        </button>
        <button
          onClick={() => setActiveTab('invoices')}
          style={{ ...S.tabBtn, ...(activeTab === 'invoices' ? S.tabBtnActive : {}) }}
        >
          {t.tabInvoices} ({invoices.length})
        </button>
        <button
          onClick={() => setActiveTab('loans')}
          style={{ ...S.tabBtn, ...(activeTab === 'loans' ? S.tabBtnActive : {}) }}
        >
          {t.tabLoans} ({loans.length})
        </button>
      </div>

      {/* ── TAB 1: TRANSACTIONS / LEDGER (ගනුදෙනු ඉතිහාසය) ── */}
      {activeTab === 'ledger' && (
        <div style={S.tableCard}>
          <table style={S.table}>
            <thead>
              <tr style={S.thRow}>
                <th style={S.th}>#</th>
                <th style={S.th}>{t.date} & {t.time}</th>
                <th style={S.th}>{t.type}</th>
                <th style={S.th}>{t.desc}</th>
                <th style={{ ...S.th, textAlign: 'right' }}>{t.amount}</th>
                <th style={{ ...S.th, textAlign: 'right' }}>{t.balAfter}</th>
                <th style={{ ...S.th, textAlign: 'center' }}>{t.action}</th>
              </tr>
            </thead>
            <tbody>
              {ledgerEntries.length === 0 ? (
                <tr><td colSpan="7" style={S.emptyTd}>{t.noLedger}</td></tr>
              ) : (
                ledgerEntries.map((entry, idx) => {
                  const isPay = entry.isPayment;
                  return (
                    <tr key={entry.id || idx} style={S.tr}>
                      <td style={S.td}>{idx + 1}</td>
                      <td style={S.td}>
                        <div style={{ fontWeight: 700, color: '#1e293b' }}>{entry.dateTimeInfo.date}</div>
                        <div style={{ fontSize: 11, color: '#64748b' }}>{entry.dateTimeInfo.time}</div>
                      </td>
                      <td style={S.td}>
                        {isPay ? (
                          <span style={S.badgeGreen}>🟢 {t.paymentIn}</span>
                        ) : (
                          <span style={S.badgeRed}>🔴 {t.debtOut}</span>
                        )}
                      </td>
                      <td style={{ ...S.td, color: '#334155', fontWeight: 600, fontSize: 13 }}>
                        {entry.desc}
                      </td>
                      <td style={{ ...S.td, textAlign: 'right', fontWeight: 900, color: isPay ? '#16a34a' : '#dc2626', fontSize: 15 }}>
                        {isPay ? '-' : '+'}Rs.{fmt(entry.amount)}
                      </td>
                      <td style={{ ...S.td, textAlign: 'right', fontWeight: 800, color: entry.balanceAfter > 0 ? '#dc2626' : '#16a34a' }}>
                        Rs.{fmt(entry.balanceAfter)}
                      </td>
                      <td style={{ ...S.td, textAlign: 'center' }}>
                        <button
                          onClick={() => handlePrintLedgerReceipt(entry)}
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
                <th style={S.th}>{t.invNo}</th>
                <th style={{ ...S.th, textAlign: 'right' }}>{t.amount}</th>
                <th style={{ ...S.th, textAlign: 'right' }}>{t.paid}</th>
                <th style={{ ...S.th, textAlign: 'right' }}>{t.creditDue}</th>
                <th style={{ ...S.th, textAlign: 'center' }}>{t.status}</th>
                <th style={{ ...S.th, textAlign: 'center' }}>{t.action}</th>
              </tr>
            </thead>
            <tbody>
              {invoices.length === 0 ? (
                <tr><td colSpan="8" style={S.emptyTd}>{t.noInvoices}</td></tr>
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
                      {inv.balance <= 0 ? (
                        <span style={S.settledBadge}>✅ {t.settled}</span>
                      ) : (
                        <span style={S.dueBadge}>⚠️ Credit</span>
                      )}
                    </td>
                    <td style={{ ...S.td, textAlign: 'center' }}>
                      <button
                        onClick={() => handlePrintInvoice(inv)}
                        style={S.printBtn}
                      >
                        {t.print}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* ── TAB 3: LOANS (ණය වාර්තා) ── */}
      {activeTab === 'loans' && (
        <div style={S.tableCard}>
          <table style={S.table}>
            <thead>
              <tr style={S.thRow}>
                <th style={S.th}>#</th>
                <th style={S.th}>{t.date} & {t.time}</th>
                <th style={S.th}>{t.desc}</th>
                <th style={{ ...S.th, textAlign: 'right' }}>{t.amount}</th>
                <th style={{ ...S.th, textAlign: 'center' }}>{t.action}</th>
              </tr>
            </thead>
            <tbody>
              {loans.length === 0 ? (
                <tr><td colSpan="5" style={S.emptyTd}>{t.noLoans}</td></tr>
              ) : (
                loans.map((loan, idx) => (
                  <tr key={loan.id || idx} style={S.tr}>
                    <td style={S.td}>{idx + 1}</td>
                    <td style={S.td}>
                      <div style={{ fontWeight: 700, color: '#1e293b' }}>{loan.dateTimeInfo.date}</div>
                      <div style={{ fontSize: 11, color: '#64748b' }}>{loan.dateTimeInfo.time}</div>
                    </td>
                    <td style={{ ...S.td, color: '#334155' }}>
                      {loan.desc}
                    </td>
                    <td style={{ ...S.td, textAlign: 'right', fontWeight: 900, color: '#dc2626', fontSize: 15 }}>
                      Rs.{fmt(loan.amount)}
                    </td>
                    <td style={{ ...S.td, textAlign: 'center' }}>
                      <button
                        onClick={() => handlePrintLedgerReceipt(loan)}
                        style={S.printBtn}
                      >
                        {t.print}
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
              <h3 style={{ margin: 0, fontSize: 18 }}>💵 {t.payModalTitle}</h3>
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
              <h3 style={{ margin: 0, fontSize: 18 }}>➕ {t.debtModalTitle}</h3>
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
              <h3 style={{ margin: 0, fontSize: 18 }}>✏️ {t.editDetails}</h3>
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
  profileCard: { background: '#ffffff', borderRadius: 14, padding: 18, border: '1px solid #e2e8f0', boxShadow: '0 4px 6px -1px rgba(0,0,0,0.05)', marginBottom: 16 },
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

  tabBar: { display: 'flex', gap: 8, marginBottom: 12, borderBottom: '2px solid #e2e8f0', paddingBottom: 4 },
  tabBtn: { padding: '8px 16px', background: 'transparent', border: 'none', borderBottom: '3px solid transparent', fontWeight: 700, fontSize: 14, color: '#64748b', cursor: 'pointer' },
  tabBtnActive: { color: '#2563eb', borderBottom: '3px solid #2563eb' },

  tableCard: { background: 'white', borderRadius: 12, border: '1px solid #e2e8f0', overflowX: 'auto', boxShadow: '0 2px 4px rgba(0,0,0,0.02)' },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: 13 },
  thRow: { background: '#f8fafc' },
  th: { padding: '12px 14px', borderBottom: '2px solid #e2e8f0', color: '#475569', fontWeight: 700, fontSize: 12, textAlign: 'left' },
  tr: { borderBottom: '1px solid #f1f5f9' },
  td: { padding: '12px 14px', color: '#334155', verticalAlign: 'middle' },
  emptyTd: { padding: 40, textAlign: 'center', color: '#94a3b8', fontWeight: 600 },

  printBtn: { padding: '6px 12px', background: '#2563eb', color: 'white', border: 'none', borderRadius: 6, fontWeight: 700, fontSize: 11, cursor: 'pointer', boxShadow: '0 2px 4px rgba(37,99,235,0.2)' },
  settledBadge: { background: '#dcfce7', color: '#166534', padding: '4px 8px', borderRadius: 6, fontWeight: 700, fontSize: 11 },
  dueBadge: { background: '#fee2e2', color: '#991b1b', padding: '4px 8px', borderRadius: 6, fontWeight: 700, fontSize: 11 },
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