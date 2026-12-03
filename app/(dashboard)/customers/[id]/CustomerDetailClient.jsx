'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useUserAuth } from '@/context/UserContext';
import localDb, { ensureDbOpen } from '@/lib/localDb';
import { db } from '@/shared/firebase-config';
import {
  doc,
  getDoc,
  collection,
  query,
  where,
  getDocs,
  addDoc,
  updateDoc,
  serverTimestamp,
  Timestamp
} from 'firebase/firestore';
import {
  ArrowLeft,
  User,
  Phone,
  MapPin,
  CreditCard,
  PlusCircle,
  Receipt,
  DollarSign,
  Search,
  RefreshCw,
  Printer,
  AlertCircle,
  CheckCircle2,
  Clock,
  Sparkles,
  ShieldCheck,
  Loader2,
  Wallet,
  X,
  Send
} from 'lucide-react';
import InvoiceOutputManager from '@/components/InvoiceOutputManager';

/* ══════════════════════════════════════════════════════════════
   EXACT DATE, TIME & CURRENCY HELPERS (From InvoiceList.jsx)
══════════════════════════════════════════════════════════════ */
const toNum = (v) => {
  const n = parseFloat(String(v ?? 0).replace(/,/g, ''));
  return isNaN(n) ? 0 : n;
};

const R2 = (v) => {
  const n = parseFloat(v);
  return isNaN(n) ? 0 : Math.round(n * 100) / 100;
};

const fmt = (v) =>
  R2(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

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
    return d.toLocaleDateString('si-LK', { year: 'numeric', month: 'short', day: 'numeric' });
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
    return d.toLocaleTimeString('si-LK', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
};

const normalizeInvoice = (raw, id) => {
  const net = toNum(raw.netAmount || raw.grandTotal || raw.total || 0);
  const pay = toNum(raw.payAmount || raw.paidAmount || raw.paid || 0);
  const gross = toNum(raw.grossTotal || raw.subTotal || raw.invoiceValue || 0);
  const rawDate = raw.createdAt || raw.invoiceDate || raw.date || null;

  return {
    id: id || raw.id,
    _raw: raw,
    customerName: raw.customerName || raw.customer || '',
    customerPhone: raw.customerPhone || raw.phone || '',
    customerId: raw.customerId || '',
    customerAddress: raw.customerAddress || '',
    netAmount: net,
    grossTotal: gross,
    invoiceValue: gross,
    payAmount: pay,
    balance: raw.balance !== undefined ? toNum(raw.balance) : net - pay,
    totalDiscount: toNum(raw.totalDiscount || raw.discount || 0),
    billDiscount: toNum(raw.billDiscount || 0),
    billDiscountPercent: toNum(raw.billDiscountPercent || 0),
    exchangeAmount: toNum(raw.exchangeAmount || 0),
    returnAmount: toNum(raw.returnAmount || 0),
    status: raw.status || 'completed',
    paymentMethod: raw.paymentMethod || 'cash',
    createdAt: rawDate,
    date: fmtDate(rawDate),
    time: fmtTime(rawDate),
    invoiceNo: raw.invoiceNo || raw.invoiceNumber || `#${String(id || '').slice(-6).toUpperCase()}`,
    invoiceCode: raw.invoiceCode || raw.invoiceNo || `INV-${String(id || '').slice(-6).toUpperCase()}`,
    rep: raw.rep || raw.salesRep || '-',
    branch: raw.branch || raw.branchName || '-',
    remarks: raw.remarks || raw.invoiceRemark || '',
    previousOutstanding: toNum(raw.previousOutstanding || 0),
    newOutstanding: toNum(raw.newOutstanding || 0),
    items: (raw.items || []).map((it) => ({
      name: it.name || '',
      nameSi: it.nameSi || it.sinhalaName || '',
      qty: toNum(it.qty || it.quantity || 1),
      lineTotal: toNum(it.lineTotal || 0),
      yourPrice: toNum(it.yourPrice || it.sellingPrice || 0),
      sellingPrice: toNum(it.sellingPrice || it.unitPrice || 0),
      discAmount: toNum(it.discAmount || it.discount || 0),
      uom: it.uom || '',
      warrantyCode: it.warrantyCode || '',
      warrantyPeriod: it.warrantyPeriod || '',
    })),
  };
};

/* ══════════════════════════════════════════════════════════════
   MAIN COMPONENT
══════════════════════════════════════════════════════════════ */
export default function CustomerDetailClient({
  id: propId,
  customerId: propCustomerId,
  initialCustomer = null,
  lang = 'si',
  onClose,
  onUpdate
}) {
  const router = useRouter();
  const { user } = useUserAuth();
  const activeUid = String(user?.uid || user?.id || '').trim();

  const [resolvedId, setResolvedId] = useState(
    propCustomerId || propId || initialCustomer?.id || initialCustomer?.customerId || ''
  );

  // Authoritative Customer Profile State (0.00s instant render matching Customers.jsx)
  const [customer, setCustomer] = useState(() => {
    if (initialCustomer) {
      return {
        ...initialCustomer,
        currentBalance: toNum(initialCustomer.currentBalance ?? initialCustomer.balance),
        openingBalance: toNum(initialCustomer.openingBalance ?? initialCustomer.openingBal)
      };
    }
    return null;
  });

  const [invoices, setInvoices] = useState([]);
  const [payments, setPayments] = useState([]);
  const [debts, setDebts] = useState([]);
  const [localLoaded, setLocalLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [syncSuccess, setSyncSuccess] = useState(false);

  // Search & Filter
  const [searchTerm, setSearchTerm] = useState('');
  const [filterType, setFilterType] = useState('ALL');

  // Modals
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [debtModalOpen, setDebtModalOpen] = useState(false);

  // Forms
  const [paymentForm, setPaymentForm] = useState({
    amount: '',
    discount: '',
    paymentMethod: 'CASH',
    note: '',
    receiptNo: ''
  });

  const [debtForm, setDebtForm] = useState({
    amount: '',
    reason: '',
    referenceNo: ''
  });

  const [actionLoading, setActionLoading] = useState(false);

  // ★ Direct InvoiceOutputManager State (Matching InvoiceList.jsx)
  const [outputInvoice, setOutputInvoice] = useState(null);

  useEffect(() => {
    if (typeof window !== 'undefined' && !resolvedId) {
      const params = new URLSearchParams(window.location.search);
      const urlId = params.get('id') || params.get('customerId') || params.get('cid');
      if (urlId) setResolvedId(urlId);
    }
  }, [resolvedId]);

  // Deep Matching Helper for Customer IDs across schema versions
  const isCustomerRecordMatch = useCallback((record, targetId, targetCust) => {
    if (!record || !targetId) return false;
    const tid = String(targetId).trim().toLowerCase();
    const tCleanId = tid.replace(/^cust_/, '');

    const rCid = String(
      record.customerId ||
      record.customer_id ||
      record.cusId ||
      record.customer?.id ||
      record.customer?.customerId ||
      record.id ||
      ''
    ).trim().toLowerCase();
    const rCleanId = rCid.replace(/^cust_/, '');

    if (rCid === tid || rCleanId === tCleanId) return true;

    if (targetCust?.phone && record.customerPhone) {
      const p1 = String(targetCust.phone).replace(/\D/g, '');
      const p2 = String(record.customerPhone).replace(/\D/g, '');
      if (p1 && p2 && (p1 === p2 || p1.endsWith(p2) || p2.endsWith(p1))) return true;
    }

    return false;
  }, []);

  // 1. Instant Local Dexie Load (Loads in <15ms from PC Hard Disk)
  const loadLocalDataFast = useCallback(async () => {
    if (!resolvedId) return;
    try {
      await ensureDbOpen();

      // Profile Fetch
      let cust = customer;
      if (localDb?.customers) {
        const direct = await localDb.customers.get(resolvedId);
        if (direct) cust = direct;
        else {
          const allC = await localDb.customers.toArray();
          cust = allC.find((c) => isCustomerRecordMatch(c, resolvedId, initialCustomer)) || cust;
        }
      }

      if (cust) {
        const normalized = {
          ...cust,
          currentBalance: toNum(cust.currentBalance ?? cust.balance),
          openingBalance: toNum(cust.openingBalance ?? cust.openingBal)
        };
        setCustomer(normalized);
        if (onUpdate) onUpdate(normalized);
      }

      // Fast Local Invoices
      let localInvs = [];
      if (localDb?.invoices) {
        const allInvs = await localDb.invoices.toArray();
        localInvs = allInvs.filter((i) => isCustomerRecordMatch(i, resolvedId, cust));
      }

      // Fast Local Payments
      let localPays = [];
      if (localDb?.customer_payments) {
        const allP = await localDb.customer_payments.toArray();
        localPays = allP.filter((p) => isCustomerRecordMatch(p, resolvedId, cust));
      }

      // Fast Local Debts
      let localDebts = [];
      if (localDb?.loans) {
        const allD = await localDb.loans.toArray();
        localDebts = allD.filter((d) => isCustomerRecordMatch(d, resolvedId, cust));
      }

      // Normalize & Deduplicate Invoices
      const invMap = new Map();
      localInvs.forEach((inv) => {
        const normalized = normalizeInvoice(inv, inv.id);
        if (normalized.status === 'draft' || normalized.status === 'cancelled') return;
        const key = normalized.invoiceCode.toLowerCase();
        invMap.set(key, normalized);
      });

      // Payments Deduplication
      const payMap = new Map();
      localPays.forEach((p) => {
        const no = String(p.receiptNo || p.receiptNumber || p.id || '').trim();
        if (!no) return;
        payMap.set(no.toLowerCase(), p);
      });

      // Debts Deduplication
      const debtMap = new Map();
      localDebts.forEach((d) => {
        const no = String(d.loanNo || d.debtNo || d.id || '').trim();
        if (!no) return;
        debtMap.set(no.toLowerCase(), d);
      });

      setInvoices(Array.from(invMap.values()));
      setPayments(Array.from(payMap.values()));
      setDebts(Array.from(debtMap.values()));
      setLocalLoaded(true);
    } catch (e) {
      console.warn('Fast local load warning:', e);
      setLocalLoaded(true);
    }
  }, [resolvedId, customer, initialCustomer, isCustomerRecordMatch, onUpdate]);

  // 2. Non-blocking Background Firebase Sync (Quiet Cloud Sync)
  const syncCloudInBackground = useCallback(async () => {
    if (!resolvedId || !db || !activeUid || !navigator.onLine) return;
    try {
      const invQuery = query(collection(db, 'invoices'), where('uid', '==', activeUid));
      const invSnap = await getDocs(invQuery);
      const cloudInvs = [];
      invSnap.forEach((d) => {
        const data = { id: d.id, ...d.data() };
        if (isCustomerRecordMatch(data, resolvedId, customer)) {
          cloudInvs.push(normalizeInvoice(data, d.id));
        }
      });

      setInvoices((prev) => {
        const map = new Map(prev.map((i) => [i.invoiceCode.toLowerCase(), i]));
        cloudInvs.forEach((i) => {
          if (i.status !== 'draft' && i.status !== 'cancelled') {
            map.set(i.invoiceCode.toLowerCase(), i);
          }
        });
        return Array.from(map.values());
      });
    } catch (e) {
      console.warn('Cloud sync offline:', e);
    }
  }, [resolvedId, activeUid, customer, isCustomerRecordMatch]);

  useEffect(() => {
    loadLocalDataFast().then(() => {
      syncCloudInBackground();
    });
  }, [loadLocalDataFast, syncCloudInBackground]);

  // Financial Summary Calculation
  const summary = useMemo(() => {
    const officialBalance = toNum(customer?.currentBalance ?? customer?.balance ?? 0);
    const openingBalance = toNum(customer?.openingBalance ?? customer?.openingBal ?? 0);

    let totalInvoicedAmount = 0;
    let totalCounterPaidOnInvoices = 0;
    let netInvoiceDebtAdded = 0;

    invoices.forEach((inv) => {
      const netAmount = toNum(inv.netAmount);
      const paidAmount = toNum(inv.payAmount);
      const explicitBalance = toNum(inv.balance);
      const debtOnBill = explicitBalance > 0 ? explicitBalance : Math.max(0, netAmount - paidAmount);

      totalInvoicedAmount += netAmount;
      totalCounterPaidOnInvoices += paidAmount;
      netInvoiceDebtAdded += debtOnBill;
    });

    let totalManualDebtsAdded = 0;
    debts.forEach((d) => {
      totalManualDebtsAdded += toNum(d.amount ?? d.debtAmount ?? d.loanAmount ?? 0);
    });

    let totalPaymentsReceived = 0;
    let totalDiscountsGiven = 0;
    payments.forEach((p) => {
      totalPaymentsReceived += toNum(p.amount ?? p.paidAmount ?? p.receivedAmount ?? 0);
      totalDiscountsGiven += toNum(p.discount ?? p.discountAmount ?? 0);
    });

    const calculatedSum =
      openingBalance +
      netInvoiceDebtAdded +
      totalManualDebtsAdded -
      totalPaymentsReceived -
      totalDiscountsGiven;

    return {
      officialBalance,
      openingBalance,
      totalInvoicedAmount,
      totalCounterPaidOnInvoices,
      netInvoiceDebtAdded,
      totalManualDebtsAdded,
      totalPaymentsReceived,
      totalDiscountsGiven,
      calculatedSum,
      hasLedgerDifference: Math.abs(officialBalance - calculatedSum) > 0.05 && (invoices.length > 0 || payments.length > 0)
    };
  }, [customer, invoices, payments, debts]);

  // Combined Chronological Ledger Entries
  const ledgerEntries = useMemo(() => {
    const rows = [];

    // Invoices
    invoices.forEach((inv) => {
      const netAmount = toNum(inv.netAmount);
      const paidAmount = toNum(inv.payAmount);
      const debtEffect = toNum(inv.balance > 0 ? inv.balance : netAmount - paidAmount);
      const timeMs = getTsMs(inv.createdAt);

      rows.push({
        id: inv.id || inv.invoiceCode,
        type: 'INVOICE',
        title: `විකුණුම් බිල්පත #${inv.invoiceCode}`,
        refNumber: inv.invoiceCode,
        timeMs,
        dateFormatted: inv.date,
        timeFormatted: inv.time,
        debit: netAmount,
        credit: paidAmount,
        netEffect: debtEffect,
        details: inv.items ? `${inv.items.length} අයිතම (ණයට එක්වූ: Rs.${fmt(debtEffect)})` : (inv.remarks || 'POS විකුණුම'),
        raw: inv
      });
    });

    // Payments
    payments.forEach((p) => {
      const amount = toNum(p.amount ?? p.paidAmount ?? p.receivedAmount ?? 0);
      const discount = toNum(p.discount ?? p.discountAmount ?? 0);
      const totalCredit = amount + discount;
      const rawDate = p.createdAt || p.paymentDate || p.date;
      const timeMs = getTsMs(rawDate);

      rows.push({
        id: p.id || p.receiptNo,
        type: 'PAYMENT',
        title: `මුදල් පියවීම #${p.receiptNo || 'REC'}`,
        refNumber: p.receiptNo || '-',
        timeMs,
        dateFormatted: fmtDate(rawDate),
        timeFormatted: fmtTime(rawDate),
        debit: 0,
        credit: totalCredit,
        netEffect: -totalCredit,
        details: `ගෙවීම: Rs.${fmt(amount)}${discount > 0 ? ` + වට්ටම්: Rs.${fmt(discount)}` : ''} [${p.paymentMethod || 'CASH'}]`,
        raw: p
      });
    });

    // Debts
    debts.forEach((d) => {
      const amount = toNum(d.amount ?? d.debtAmount ?? d.loanAmount ?? 0);
      const rawDate = d.createdAt || d.debtDate || d.date;
      const timeMs = getTsMs(rawDate);

      rows.push({
        id: d.id || d.loanNo,
        type: 'DEBT',
        title: `අමතර ණය එකතු කිරීම #${d.loanNo || d.debtNo || 'DEBT'}`,
        refNumber: d.loanNo || d.debtNo || '-',
        timeMs,
        dateFormatted: fmtDate(rawDate),
        timeFormatted: fmtTime(rawDate),
        debit: amount,
        credit: 0,
        netEffect: amount,
        details: d.reason || d.note || 'අත්තිකාරම් / අමතර ණය',
        raw: d
      });
    });

    // Sort chronologically ascending for running balance calculation
    rows.sort((a, b) => a.timeMs - b.timeMs);

    let running = summary.openingBalance;
    const computed = rows.map((r) => {
      running += r.netEffect;
      return { ...r, runningBalance: running };
    });

    return computed
      .filter((r) => {
        if (filterType !== 'ALL' && r.type !== filterType) return false;
        if (searchTerm) {
          const t = searchTerm.toLowerCase();
          return r.title.toLowerCase().includes(t) || r.refNumber.toLowerCase().includes(t) || r.details.toLowerCase().includes(t);
        }
        return true;
      })
      .reverse(); // Latest first
  }, [invoices, payments, debts, summary.openingBalance, filterType, searchTerm]);

  // ★ Open InvoiceOutputManager for Invoices, Payments, or Debts
  const handleOpenOutput = (row, e) => {
    if (e) e.stopPropagation();

    if (row.type === 'INVOICE') {
      const inv = row.raw || {};
      const outputInv = {
        ...inv,
        customerAddress: inv.customerAddress || customer?.address || '',
        customerName: inv.customerName || customer?.name || 'පාරිභෝගිකයා',
        customerPhone: inv.customerPhone || customer?.phone || '',
        grossTotal: toNum(inv.grossTotal || inv.invoiceValue || row.debit),
        totalDiscount: toNum(inv.totalDiscount || 0),
        billDiscount: toNum(inv.billDiscount || 0),
        billDiscountPercent: toNum(inv.billDiscountPercent || 0),
        exchangeAmount: toNum(inv.exchangeAmount || 0),
        netAmount: toNum(inv.netAmount || row.debit),
        payAmount: toNum(inv.payAmount || row.credit),
        balance: toNum(inv.balance || (row.debit - row.credit)),
        paymentMethod: inv.paymentMethod || 'cash',
        remarks: inv.remarks || '',
        previousOutstanding: toNum(inv.previousOutstanding || (row.runningBalance - row.netEffect)),
        newOutstanding: toNum(inv.newOutstanding || row.runningBalance),
        createdAt: inv.createdAt,
        date: row.dateFormatted,
        time: row.timeFormatted,
        items: (inv.items || []).map((it) => ({
          name: it.name || '',
          nameSi: it.nameSi || it.sinhalaName || '',
          qty: toNum(it.qty || it.quantity || 1),
          sellingPrice: toNum(it.sellingPrice || it.unitPrice || 0),
          yourPrice: toNum(it.yourPrice || it.unitPrice || 0),
          lineTotal: toNum(it.lineTotal || (toNum(it.yourPrice || it.unitPrice || 0) * toNum(it.qty || 1))),
          uom: it.uom || '',
          warrantyCode: it.warrantyCode || '',
          warrantyPeriod: it.warrantyPeriod || '',
        })),
      };
      setOutputInvoice(outputInv);
    } else if (row.type === 'PAYMENT') {
      const p = row.raw || {};
      const amount = toNum(p.amount ?? p.paidAmount);
      const discount = toNum(p.discount);

      setOutputInvoice({
        type: 'PAYMENT_RECEIPT',
        invoiceCode: p.receiptNo || row.refNumber,
        invoiceNo: p.receiptNo || row.refNumber,
        customerName: customer?.name || 'පාරිභෝගිකයා',
        customerPhone: customer?.phone || '',
        customerAddress: customer?.address || '',
        netAmount: amount,
        payAmount: amount,
        discount,
        balance: row.runningBalance,
        paymentMethod: p.paymentMethod || 'cash',
        previousOutstanding: row.runningBalance - row.netEffect,
        newOutstanding: row.runningBalance,
        date: row.dateFormatted,
        time: row.timeFormatted,
        remarks: p.note || 'ණය පියවීම් රිසිට්පත',
        items: [
          {
            name: `ණය මුදල් පියවීම (${p.paymentMethod || 'CASH'})`,
            qty: 1,
            sellingPrice: amount,
            lineTotal: amount,
            yourPrice: amount
          }
        ]
      });
    } else if (row.type === 'DEBT') {
      const d = row.raw || {};
      const amount = toNum(d.amount ?? row.debit);

      setOutputInvoice({
        type: 'LOAN_SLIP',
        invoiceCode: d.loanNo || row.refNumber,
        invoiceNo: d.loanNo || row.refNumber,
        customerName: customer?.name || 'පාරිභෝගිකයා',
        customerPhone: customer?.phone || '',
        customerAddress: customer?.address || '',
        netAmount: amount,
        payAmount: 0,
        balance: row.runningBalance,
        paymentMethod: 'CREDIT',
        previousOutstanding: row.runningBalance - row.netEffect,
        newOutstanding: row.runningBalance,
        date: row.dateFormatted,
        time: row.timeFormatted,
        remarks: d.reason || 'අමතර ණය එකතු කිරීම',
        items: [
          {
            name: `අමතර ණය: ${d.reason || 'අත්තිකාරම්'}`,
            qty: 1,
            sellingPrice: amount,
            lineTotal: amount,
            yourPrice: amount
          }
        ]
      });
    }
  };

  // Reconcile Balance
  const handleReconcileBalance = async () => {
    if (!resolvedId) return;
    setRefreshing(true);
    setSyncSuccess(false);

    try {
      await ensureDbOpen();
      const accurateBalance = summary.calculatedSum;

      if (localDb?.customers) {
        await localDb.customers.update(resolvedId, {
          currentBalance: accurateBalance,
          balance: accurateBalance,
          updatedAt: new Date().toISOString()
        });
      }

      if (db && activeUid) {
        const custRef = doc(db, 'customers', resolvedId);
        await updateDoc(custRef, {
          currentBalance: accurateBalance,
          balance: accurateBalance,
          updatedAt: serverTimestamp()
        });
      }

      const updatedCust = {
        ...customer,
        currentBalance: accurateBalance,
        balance: accurateBalance
      };
      setCustomer(updatedCust);
      if (onUpdate) onUpdate(updatedCust);

      setSyncSuccess(true);
      setTimeout(() => setSyncSuccess(false), 4000);
    } catch (err) {
      alert('ශේෂය Sync කිරීමේදී දෝෂයක් සිදුවිය: ' + err.message);
    } finally {
      setRefreshing(false);
    }
  };

  // Submit Payment Received
  const handlePaymentSubmit = async (e) => {
    e.preventDefault();
    const amount = toNum(paymentForm.amount);
    const discount = toNum(paymentForm.discount);

    if (amount <= 0) {
      alert('කරුණාකර වලංගු ගෙවීම් මුදලක් ඇතුළත් කරන්න.');
      return;
    }

    setActionLoading(true);
    try {
      await ensureDbOpen();
      const receiptNo = paymentForm.receiptNo.trim() || `REC-${Date.now().toString().slice(-6)}`;
      const timestamp = new Date().toISOString();
      const totalReduction = amount + discount;
      const newCustomerBalance = summary.officialBalance - totalReduction;

      const paymentRecord = {
        id: `pay_${Date.now()}`,
        uid: activeUid,
        customerId: resolvedId,
        customerName: customer?.name || 'පාරිභෝගිකයා',
        receiptNo,
        amount,
        discount,
        totalCredit: totalReduction,
        paymentMethod: paymentForm.paymentMethod,
        note: paymentForm.note || 'ණය පියවීම',
        createdAt: timestamp,
        updatedAt: timestamp
      };

      if (localDb?.customer_payments) {
        await localDb.customer_payments.put(paymentRecord);
      }
      if (localDb?.customers) {
        await localDb.customers.update(resolvedId, {
          currentBalance: newCustomerBalance,
          balance: newCustomerBalance,
          updatedAt: timestamp
        });
      }

      if (db && activeUid) {
        try {
          await addDoc(collection(db, 'customer_payments'), {
            ...paymentRecord,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });

          const custRef = doc(db, 'customers', resolvedId);
          await updateDoc(custRef, {
            currentBalance: newCustomerBalance,
            balance: newCustomerBalance,
            updatedAt: serverTimestamp()
          });
        } catch {}
      }

      const updatedCust = {
        ...customer,
        currentBalance: newCustomerBalance,
        balance: newCustomerBalance
      };
      setCustomer(updatedCust);
      if (onUpdate) onUpdate(updatedCust);

      setPaymentModalOpen(false);
      setPaymentForm({ amount: '', discount: '', paymentMethod: 'CASH', note: '', receiptNo: '' });

      // Automatically Open InvoiceOutputManager for Payment Receipt
      setOutputInvoice({
        type: 'PAYMENT_RECEIPT',
        invoiceCode: receiptNo,
        invoiceNo: receiptNo,
        customerName: customer?.name || 'පාරිභෝගිකයා',
        customerPhone: customer?.phone || '',
        customerAddress: customer?.address || '',
        netAmount: amount,
        payAmount: amount,
        discount,
        balance: newCustomerBalance,
        paymentMethod: paymentForm.paymentMethod,
        previousOutstanding: summary.officialBalance,
        newOutstanding: newCustomerBalance,
        date: fmtDate(timestamp),
        time: fmtTime(timestamp),
        remarks: paymentForm.note || 'ණය පියවීම් රිසිට්පත',
        items: [
          {
            name: `ණය පියවීම (${paymentForm.paymentMethod})`,
            qty: 1,
            sellingPrice: amount,
            lineTotal: amount,
            yourPrice: amount
          }
        ]
      });

      await loadLocalDataFast();
    } catch (err) {
      alert('ගෙවීම සටහන් කිරීමේ දෝෂයකි: ' + err.message);
    } finally {
      setActionLoading(false);
    }
  };

  // Submit Manual Debt Addition
  const handleDebtSubmit = async (e) => {
    e.preventDefault();
    const amount = toNum(debtForm.amount);

    if (amount <= 0) {
      alert('කරුණාකර වලංගු ණය මුදලක් ඇතුළත් කරන්න.');
      return;
    }

    setActionLoading(true);
    try {
      await ensureDbOpen();
      const loanNo = debtForm.referenceNo.trim() || `LN-${Date.now().toString().slice(-6)}`;
      const timestamp = new Date().toISOString();
      const newCustomerBalance = summary.officialBalance + amount;

      const debtRecord = {
        id: `loan_${Date.now()}`,
        uid: activeUid,
        customerId: resolvedId,
        customerName: customer?.name || 'පාරිභෝගිකයා',
        loanNo,
        amount,
        reason: debtForm.reason || 'අමතර ණය / අත්තිකාරම්',
        createdAt: timestamp,
        updatedAt: timestamp
      };

      if (localDb?.loans) {
        await localDb.loans.put(debtRecord);
      }
      if (localDb?.customers) {
        await localDb.customers.update(resolvedId, {
          currentBalance: newCustomerBalance,
          balance: newCustomerBalance,
          updatedAt: timestamp
        });
      }

      if (db && activeUid) {
        try {
          await addDoc(collection(db, 'loans'), {
            ...debtRecord,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });

          const custRef = doc(db, 'customers', resolvedId);
          await updateDoc(custRef, {
            currentBalance: newCustomerBalance,
            balance: newCustomerBalance,
            updatedAt: serverTimestamp()
          });
        } catch {}
      }

      const updatedCust = {
        ...customer,
        currentBalance: newCustomerBalance,
        balance: newCustomerBalance
      };
      setCustomer(updatedCust);
      if (onUpdate) onUpdate(updatedCust);

      setDebtModalOpen(false);
      setDebtForm({ amount: '', reason: '', referenceNo: '' });

      // Automatically Open InvoiceOutputManager for Debt Slip
      setOutputInvoice({
        type: 'LOAN_SLIP',
        invoiceCode: loanNo,
        invoiceNo: loanNo,
        customerName: customer?.name || 'පාරිභෝගිකයා',
        customerPhone: customer?.phone || '',
        customerAddress: customer?.address || '',
        netAmount: amount,
        payAmount: 0,
        balance: newCustomerBalance,
        paymentMethod: 'CREDIT',
        previousOutstanding: summary.officialBalance,
        newOutstanding: newCustomerBalance,
        date: fmtDate(timestamp),
        time: fmtTime(timestamp),
        remarks: debtForm.reason || 'අමතර ණය',
        items: [
          {
            name: `අමතර ණය: ${debtForm.reason || 'අත්තිකාරම්'}`,
            qty: 1,
            sellingPrice: amount,
            lineTotal: amount,
            yourPrice: amount
          }
        ]
      });

      await loadLocalDataFast();
    } catch (err) {
      alert('ණය එකතු කිරීමේ දෝෂයකි: ' + err.message);
    } finally {
      setActionLoading(false);
    }
  };

  if (!localLoaded && !customer) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[40vh] gap-3 text-slate-600 p-8">
        <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
        <p className="text-xs font-bold">පාරිභෝගික බිල්පත් සහ ගිණුම් විස්තර පූරණය වෙමින් පවතී...</p>
      </div>
    );
  }

  return (
    <div className="p-3 md:p-5 max-w-7xl mx-auto space-y-4 font-sans">
      {/* Top Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-4 rounded-2xl shadow-sm border border-slate-200">
        <div className="flex items-center gap-3">
          <button
            onClick={() => {
              if (onClose) onClose();
              else router.push('/customers');
            }}
            className="p-2 rounded-xl hover:bg-slate-100 text-slate-600 transition-colors border border-slate-200"
            title="ආපසු යන්න"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-black text-slate-800">{customer?.name || 'පාරිභෝගික ගිණුම'}</h1>
              <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-blue-100 text-blue-800 border border-blue-200">
                {customer?.id || resolvedId}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3 mt-1 text-xs text-slate-500">
              {customer?.phone && (
                <span className="flex items-center gap-1 font-semibold text-slate-700">
                  <Phone className="w-3.5 h-3.5 text-emerald-600" /> {customer.phone}
                </span>
              )}
              {customer?.address && (
                <span className="flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-slate-400" /> {customer.address}
                </span>
              )}
              {customer?.nic && (
                <span className="flex items-center gap-1">
                  <CreditCard className="w-3.5 h-3.5 text-slate-400" /> NIC: {customer.nic}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => {
              loadLocalDataFast();
              syncCloudInBackground();
            }}
            disabled={refreshing}
            className="flex items-center gap-1 px-3 py-1.5 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors"
          >
            <RefreshCw className={`w-3 h-3 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>

          <button
            onClick={() => setDebtModalOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold text-amber-900 bg-amber-100 hover:bg-amber-200 rounded-xl transition-all border border-amber-300 shadow-sm"
          >
            <PlusCircle className="w-3.5 h-3.5 text-amber-700" />
            ණය එකතු කිරීම
          </button>

          <button
            onClick={() => setPaymentModalOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl shadow-md transition-all"
          >
            <DollarSign className="w-3.5 h-3.5" />
            මුදල් ලබා ගැනීම (පියවීම)
          </button>
        </div>
      </div>

      {/* Sync Success Message */}
      {syncSuccess && (
        <div className="bg-emerald-50 border border-emerald-300 p-3 rounded-xl flex items-center gap-2 text-emerald-800 text-xs font-bold shadow-sm">
          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          ණය ශේෂය සහ ගනුදෙනු ලෙජරය සාර්ථකව Reconcile කර යාවත්කාලීන කරන ලදී!
        </div>
      )}

      {/* KPI Financial Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-gradient-to-br from-rose-50 to-red-100 p-4 rounded-2xl border-2 border-red-200 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-black tracking-wider uppercase text-rose-800">
              වත්මන් ණය ශේෂය
            </span>
            <Wallet className="w-4 h-4 text-rose-600" />
          </div>
          <div className="mt-2 text-2xl font-black text-rose-950">
            {summary.officialBalance > 0.01 ? (
              `Rs. ${fmt(summary.officialBalance)}`
            ) : summary.officialBalance < -0.01 ? (
              `-Rs. ${fmt(Math.abs(summary.officialBalance))}`
            ) : (
              <span className="text-emerald-700 text-base font-bold">✅ පියවා ඇත</span>
            )}
          </div>
          <div className="mt-1 text-[11px] font-semibold text-rose-700">
            පාරිභෝගික ගිණුමේ සත්‍ය ලියාපදිංචි ශේෂය
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold tracking-wider uppercase text-slate-500">
              මුළු බිල්පත් ({invoices.length})
            </span>
            <Receipt className="w-4 h-4 text-blue-600" />
          </div>
          <div className="mt-2 text-lg font-black text-slate-800">
            Rs. {fmt(summary.totalInvoicedAmount)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            කවුන්ටර ගෙවීම්: <span className="font-bold text-emerald-700">Rs. {fmt(summary.totalCounterPaidOnInvoices)}</span>
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold tracking-wider uppercase text-slate-500">
              ලබාගත් මුදල් ({payments.length})
            </span>
            <DollarSign className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="mt-2 text-lg font-black text-emerald-700">
            Rs. {fmt(summary.totalPaymentsReceived)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            ලබාදුන් වට්ටම්: <span className="font-bold text-amber-700">Rs. {fmt(summary.totalDiscountsGiven)}</span>
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold tracking-wider uppercase text-slate-500">
              ආරම්භක / අමතර ණය
            </span>
            <Clock className="w-4 h-4 text-amber-600" />
          </div>
          <div className="mt-2 text-lg font-black text-slate-800">
            Rs. {fmt(summary.openingBalance + summary.totalManualDebtsAdded)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            ආරම්භක: Rs. {fmt(summary.openingBalance)} | අමතර: Rs. {fmt(summary.totalManualDebtsAdded)}
          </div>
        </div>
      </div>

      {/* Discrepancy Banner */}
      {summary.hasLedgerDifference && (
        <div className="bg-amber-50 border border-amber-300 p-3 rounded-2xl flex flex-wrap items-center justify-between gap-2 shadow-sm">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-5 h-5 text-amber-600 flex-shrink-0" />
            <div>
              <p className="text-xs font-black text-amber-900">
                ගිණුමේ ගබඩා කළ ශේෂය (Rs. {fmt(summary.officialBalance)}) සහ ලෙජර් එකතුව (Rs. {fmt(summary.calculatedSum)}) අතර වෙනසක් පවතී.
              </p>
            </div>
          </div>
          <button
            onClick={handleReconcileBalance}
            disabled={refreshing}
            className="flex items-center gap-1 px-3 py-1 text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-xl transition-all shadow"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            🔄 ලෙජරය අනුව Sync කරන්න
          </button>
        </div>
      )}

      {/* Ledger Table Section */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        {/* Table Filters */}
        <div className="p-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-slate-50">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                placeholder="බිල්පත් / රිසිට්පත් සොයන්න..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 w-52 font-medium"
              />
            </div>

            <select
              value={filterType}
              onChange={(e) => setFilterType(e.target.value)}
              className="py-1.5 px-2.5 text-xs bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-700 font-bold"
            >
              <option value="ALL">සියලු ගනුදෙනු (All)</option>
              <option value="INVOICE">බිල්පත් පමණක් (Invoices)</option>
              <option value="PAYMENT">මුදල් ලබා ගැනීම් (Payments)</option>
              <option value="DEBT">අමතර ණය (Debts)</option>
            </select>
          </div>

          <div className="text-xs font-bold text-slate-500">
            ගනුදෙනු සටහන් {ledgerEntries.length} ක් හමුවිය
          </div>
        </div>

        {/* Ledger Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-100 text-slate-700 font-black border-b border-slate-200 uppercase tracking-wider">
                <th className="py-2.5 px-3">දිනය / වේලාව</th>
                <th className="py-2.5 px-3">ගනුදෙනු විස්තරය</th>
                <th className="py-2.5 px-3">යොමු අංකය</th>
                <th className="py-2.5 px-3 text-right">හර (ණය+)</th>
                <th className="py-2.5 px-3 text-right">බැර (ගෙවීම්-)</th>
                <th className="py-2.5 px-3 text-right">ශේෂය (Balance)</th>
                <th className="py-2.5 px-3 text-center">ක්‍රියා (Print / Send)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {summary.openingBalance > 0 && (
                <tr className="bg-amber-50/50 font-bold text-amber-950">
                  <td className="py-2.5 px-3 text-slate-500">-</td>
                  <td className="py-2.5 px-3 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-amber-600" />
                    ආරම්භක ණය ශේෂය (Opening Balance)
                  </td>
                  <td className="py-2.5 px-3 text-slate-500">INITIAL</td>
                  <td className="py-2.5 px-3 text-right text-rose-700">Rs. {fmt(summary.openingBalance)}</td>
                  <td className="py-2.5 px-3 text-right text-slate-400">-</td>
                  <td className="py-2.5 px-3 text-right font-black text-rose-900">Rs. {fmt(summary.openingBalance)}</td>
                  <td className="py-2.5 px-3 text-center text-slate-400">-</td>
                </tr>
              )}

              {ledgerEntries.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-400 font-bold">
                    කිසිදු ගනුදෙනු සටහනක් හමු නොවීය.
                  </td>
                </tr>
              ) : (
                ledgerEntries.map((row, idx) => (
                  <tr
                    key={`${row.id}_${idx}`}
                    onClick={(e) => handleOpenOutput(row, e)}
                    className="hover:bg-blue-50/60 cursor-pointer transition-colors group"
                  >
                    {/* ✅ Exactly Formatted Date and Time matching InvoiceList.jsx */}
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <div className="font-bold text-slate-800">{row.dateFormatted}</div>
                      <div className="text-[11px] text-slate-400 font-mono flex items-center gap-1 mt-0.5">
                        <Clock className="w-3 h-3 text-slate-400" />
                        {row.timeFormatted || '--:--'}
                      </div>
                    </td>

                    <td className="py-2.5 px-3">
                      <div className="font-bold text-slate-800 flex items-center gap-1.5">
                        {row.type === 'INVOICE' && <Receipt className="w-3.5 h-3.5 text-blue-600 flex-shrink-0" />}
                        {row.type === 'PAYMENT' && <DollarSign className="w-3.5 h-3.5 text-emerald-600 flex-shrink-0" />}
                        {row.type === 'DEBT' && <PlusCircle className="w-3.5 h-3.5 text-amber-600 flex-shrink-0" />}
                        <span className="group-hover:text-blue-700 transition-colors">{row.title}</span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">{row.details}</div>
                    </td>

                    <td className="py-2.5 px-3 font-mono font-bold text-slate-600">{row.refNumber}</td>

                    <td className="py-2.5 px-3 text-right font-bold text-rose-700">
                      {row.debit > 0 ? `Rs. ${fmt(row.debit)}` : '-'}
                    </td>

                    <td className="py-2.5 px-3 text-right font-bold text-emerald-700">
                      {row.credit > 0 ? `Rs. ${fmt(row.credit)}` : '-'}
                    </td>

                    <td className="py-2.5 px-3 text-right font-black text-slate-900">
                      Rs. {fmt(row.runningBalance)}
                    </td>

                    <td className="py-2.5 px-3 text-center">
                      <button
                        type="button"
                        onClick={(e) => handleOpenOutput(row, e)}
                        className="p-1.5 px-3 bg-blue-50 group-hover:bg-blue-600 text-blue-600 group-hover:text-white rounded-lg border border-blue-200 transition-all font-bold text-[11px] flex items-center gap-1.5 mx-auto shadow-sm"
                        title="බිල්පත හෝ රිසිට්පත මුද්‍රණය කර යවන්න"
                      >
                        <Printer className="w-3 h-3" />
                        <span>Print</span>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Payment Received Modal */}
      {paymentModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-slate-200">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-base font-black text-slate-800 flex items-center gap-2">
                <DollarSign className="w-5 h-5 text-emerald-600" />
                ණය මුදල් ලබා ගැනීම (Receive Payment)
              </h3>
              <button
                onClick={() => setPaymentModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handlePaymentSubmit} className="mt-4 space-y-3 text-xs">
              <div className="bg-emerald-50 p-2.5 rounded-xl border border-emerald-200 flex justify-between items-center text-emerald-950 font-bold">
                <span>වත්මන් ණය ශේෂය:</span>
                <span className="text-base font-black text-emerald-900">
                  Rs. {fmt(summary.officialBalance)}
                </span>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  ලබාගත් මුදල (Amount) <span className="text-rose-500">*</span>
                </label>
                <input
                  type="number"
                  step="0.01"
                  required
                  placeholder="0.00"
                  value={paymentForm.amount}
                  onChange={(e) => setPaymentForm((p) => ({ ...p, amount: e.target.value }))}
                  className="w-full px-3 py-2 text-base font-black bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                  autoFocus
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  ලබාදුන් වට්ටම් මුදල (Settlement Discount)
                </label>
                <input
                  type="number"
                  step="0.01"
                  placeholder="0.00"
                  value={paymentForm.discount}
                  onChange={(e) => setPaymentForm((p) => ({ ...p, discount: e.target.value }))}
                  className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none font-bold"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">ගෙවීම් ක්‍රමය</label>
                  <select
                    value={paymentForm.paymentMethod}
                    onChange={(e) => setPaymentForm((p) => ({ ...p, paymentMethod: e.target.value }))}
                    className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none font-bold"
                  >
                    <option value="CASH">මුදල් (CASH)</option>
                    <option value="BANK_TRANSFER">බැංකු හුවමාරු (BANK)</option>
                    <option value="CHEQUE">චෙක්පත් (CHEQUE)</option>
                    <option value="CARD">කාඩ්පත් (CARD)</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">රිසිට්පත් අංකය</label>
                  <input
                    type="text"
                    placeholder="Auto Generated"
                    value={paymentForm.receiptNo}
                    onChange={(e) => setPaymentForm((p) => ({ ...p, receiptNo: e.target.value }))}
                    className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">සටහන (Note)</label>
                <input
                  type="text"
                  placeholder="විකල්ප සටහනක්..."
                  value={paymentForm.note}
                  onChange={(e) => setPaymentForm((p) => ({ ...p, note: e.target.value }))}
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setPaymentModalOpen(false)}
                  className="px-3.5 py-1.5 text-slate-600 hover:bg-slate-100 rounded-xl font-bold"
                >
                  අවලංගු කරන්න
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="flex items-center gap-1.5 px-4 py-1.5 font-black text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl shadow transition-all disabled:opacity-50"
                >
                  {actionLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                  ගෙවීම සටහන් කර Print කරන්න
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Manual Debt Addition Modal */}
      {debtModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-slate-200">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-base font-black text-slate-800 flex items-center gap-2">
                <PlusCircle className="w-5 h-5 text-amber-600" />
                අමතර ණය එකතු කිරීම (Add Debt)
              </h3>
              <button
                onClick={() => setDebtModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleDebtSubmit} className="mt-4 space-y-3 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  ණය මුදල (Amount) <span className="text-rose-500">*</span>
                </label>
                <input
                  type="number"
                  step="0.01"
                  required
                  placeholder="0.00"
                  value={debtForm.amount}
                  onChange={(e) => setDebtForm((d) => ({ ...d, amount: e.target.value }))}
                  className="w-full px-3 py-2 text-base font-black bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none"
                  autoFocus
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">හේතුව / විස්තරය</label>
                <input
                  type="text"
                  placeholder="උදා: පැරණි ණය / අත්තිකාරම් මුදලක් ලබාගැනීම"
                  value={debtForm.reason}
                  onChange={(e) => setDebtForm((d) => ({ ...d, reason: e.target.value }))}
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">යොමු අංකය (Ref No)</label>
                <input
                  type="text"
                  placeholder="Auto Generated"
                  value={debtForm.referenceNo}
                  onChange={(e) => setDebtForm((d) => ({ ...d, referenceNo: e.target.value }))}
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none font-mono"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setDebtModalOpen(false)}
                  className="px-3.5 py-1.5 text-slate-600 hover:bg-slate-100 rounded-xl font-bold"
                >
                  අවලංගු කරන්න
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="flex items-center gap-1.5 px-4 py-1.5 font-black text-white bg-amber-600 hover:bg-amber-700 rounded-xl shadow transition-all disabled:opacity-50"
                >
                  {actionLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PlusCircle className="w-3.5 h-3.5" />}
                  ණය එකතු කර Slip එක Print කරන්න
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ★ EXACT INVOICE OUTPUT MANAGER INTEGRATION (As in InvoiceList.jsx) */}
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