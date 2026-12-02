'use client';

// app/(dashboard)/customers/[id]/CustomerDetailClient.jsx
// ✅ 100% Exact Math Customer Ledger & Debt Reconcile Engine
// ✅ Zero Duplicate Counting (Smart Invoice & Payment Deduplication)
// ✅ Reconciled Balance: Opening Balance + Invoices (Net - Paid) + Added Debts - Payments - Discounts
// ✅ 1-Click "🔄 ශේෂය නිවැරදි කරන්න" (Reconcile & Fix Sync)
// ✅ Direct Slip / Thermal Printing via InvoiceOutputManager
// ✅ Static Export Safe (No Suspense Prerender Errors)

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useRouter, useParams } from 'next/navigation';
import { db } from '@/shared/firebase-config';
import { useUserAuth } from '@/context/UserContext';
import { localDb } from '@/lib/localDb';
import {
  collection, doc, onSnapshot, query, where,
  getDocs, getDoc, updateDoc, writeBatch, serverTimestamp, increment
} from 'firebase/firestore';
import InvoiceOutputManager from '@/components/InvoiceOutputManager';
import {
  ArrowLeft, Phone, MapPin, Plus, Printer,
  Receipt, Search, DollarSign, AlertCircle, CheckCircle2,
  RefreshCw, X, ShieldCheck
} from 'lucide-react';

/* ══════════════════════════════════════════════════════════════
   UTILITIES & EXACT MATH HELPERS
   ══════════════════════════════════════════════════════════════ */
const safeNum = (v) => {
  if (v == null || v === '') return 0;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^0-9.-]/g, ''));
  return isNaN(n) ? 0 : Math.round(n * 100) / 100;
};

const fmt = (v) => safeNum(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const parseDateToMs = (val) => {
  if (!val) return 0;
  if (val?.toDate && typeof val.toDate === 'function') return val.toDate().getTime();
  if (val?.seconds) return val.seconds * 1000;
  const t = new Date(val).getTime();
  return isNaN(t) ? 0 : t;
};

const fmtDate = (val) => {
  if (!val) return '-';
  try {
    let d;
    if (val?.toDate && typeof val.toDate === 'function') d = val.toDate();
    else if (val?.seconds) d = new Date(val.seconds * 1000);
    else d = new Date(val);
    if (isNaN(d.getTime())) return String(val).slice(0, 10) || '-';
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  } catch {
    return String(val).slice(0, 10) || '-';
  }
};

const normalizePhone = (phone) => {
  if (!phone) return '';
  let d = String(phone).replace(/[^\d]/g, '');
  if (d.startsWith('94') && d.length > 9) d = d.substring(2);
  if (d.startsWith('0')) d = d.substring(1);
  return d;
};

const DP = "data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Ccircle cx='50' cy='50' r='50' fill='%23dbeafe'/%3E%3Ccircle cx='50' cy='35' r='15' fill='%233b82f6'/%3E%3Cpath d='M20 80a30 30 0 0 1 60 0' stroke='%233b82f6' stroke-width='8' fill='none'/%3E%3C/svg%3E";

export default function CustomerDetailClient({ id: propId, customerId: altPropId, initialCustomer = null, onClose }) {
  const router = useRouter();
  const routeParams = useParams();
  const { user } = useUserAuth();
  const activeUid = user?.uid || '';

  // Safe Query Resolver for Static Electron Export
  const [urlCustId, setUrlCustId] = useState('');

  useEffect(() => {
    if (typeof window !== 'undefined') {
      try {
        const sp = new URLSearchParams(window.location.search);
        const q = sp.get('id') || sp.get('customerId') || sp.get('cid');
        if (q && q.trim()) setUrlCustId(q.trim());
      } catch (e) {
        console.warn('URL parse warning:', e);
      }
    }
  }, []);

  const resolvedCustomerId = useMemo(() => {
    if (urlCustId && !['view', 'default', 'detail', 'preview', '1', '[id]'].includes(urlCustId)) {
      return urlCustId;
    }
    const raw = String(propId || altPropId || routeParams?.id || initialCustomer?.id || '').trim();
    if (raw && !['view', 'default', 'detail', 'preview', '1', '[id]', 'undefined', 'null'].includes(raw)) {
      return raw;
    }
    return '';
  }, [urlCustId, propId, altPropId, routeParams, initialCustomer]);

  // States
  const [customer, setCustomer] = useState(initialCustomer);
  const [invoices, setInvoices] = useState([]);
  const [payments, setPayments] = useState([]);
  const [debts, setDebts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [isReconciling, setIsReconciling] = useState(false);
  const [activeTab, setActiveTab] = useState('ledger');
  const [searchTerm, setSearchTerm] = useState('');

  // Modals & Slips
  const [actionModal, setActionModal] = useState(null); // 'payment' | 'add_debt'
  const [actionAmount, setActionAmount] = useState('');
  const [actionMethod, setActionMethod] = useState('cash');
  const [actionNote, setActionNote] = useState('');
  const [actionDiscount, setActionDiscount] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [toastMsg, setToastMsg] = useState('');
  const [selectedPrintInvoice, setSelectedPrintInvoice] = useState(null);

  const showToast = (msg) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(''), 3500);
  };

  /* ══════════════════════════════════════════════════════════════
     LOAD CUSTOMER & DEDUPLICATED TRANSACTIONS
     ══════════════════════════════════════════════════════════════ */
  useEffect(() => {
    if (!resolvedCustomerId && !initialCustomer) {
      setLoading(false);
      return;
    }

    let isMounted = true;
    setLoading(true);

    const loadData = async () => {
      try {
        const cId = resolvedCustomerId || initialCustomer?.id;
        let loadedCust = initialCustomer || null;

        // 1. Fetch Customer
        if (localDb?.customers) {
          try {
            const loc = await localDb.customers.get(cId);
            if (loc && isMounted) {
              loadedCust = { ...loc, id: cId };
              setCustomer(loadedCust);
            }
          } catch (e) { console.warn(e); }
        }

        if (db && cId) {
          try {
            const cSnap = await getDoc(doc(db, 'customers', cId));
            if (cSnap.exists() && isMounted) {
              loadedCust = { id: cSnap.id, ...cSnap.data() };
              setCustomer(loadedCust);
            }
          } catch (e) { console.warn(e); }
        }

        const phoneNorm = normalizePhone(loadedCust?.phone);
        const custNameLower = (loadedCust?.name || '').toLowerCase().trim();

        // 2. Fetch Invoices with STRICT DEDUPLICATION by invoiceNo
        const invoiceMap = new Map();

        const matchInvoice = (inv) => {
          if (!inv) return false;
          if (inv.status === 'draft' || inv.status === 'cancelled' || inv.isCancelled) return false;
          if (inv.uid && activeUid && inv.uid !== activeUid) return false;
          if (inv.customerId && inv.customerId === cId) return true;
          if (phoneNorm && inv.customerPhone && normalizePhone(inv.customerPhone) === phoneNorm) return true;
          if (custNameLower && inv.customerName && inv.customerName.toLowerCase().trim() === custNameLower) return true;
          return false;
        };

        // Local Invoices
        if (localDb?.invoices) {
          try {
            const localInvs = await localDb.invoices.toArray();
            localInvs.filter(matchInvoice).forEach(inv => {
              const key = (inv.invoiceNo && inv.invoiceNo.trim()) ? inv.invoiceNo.trim() : (inv.id || `inv_${Math.random()}`);
              invoiceMap.set(key, inv);
            });
          } catch (e) { console.warn(e); }
        }

        // Cloud Invoices
        if (db && activeUid) {
          try {
            const qInv = query(collection(db, 'invoices'), where('uid', '==', activeUid));
            const snap = await getDocs(qInv);
            snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(matchInvoice).forEach(inv => {
              const key = (inv.invoiceNo && inv.invoiceNo.trim()) ? inv.invoiceNo.trim() : (inv.id || `inv_${Math.random()}`);
              invoiceMap.set(key, inv);
            });
          } catch (e) { console.warn(e); }
        }

        if (isMounted) setInvoices(Array.from(invoiceMap.values()));

        // 3. Fetch Payments with STRICT DEDUPLICATION
        const paymentMap = new Map();
        if (localDb?.customerPayments) {
          try {
            const locP = await localDb.customerPayments.toArray();
            locP.filter(p => p.customerId === cId || (activeUid && p.uid === activeUid && p.customerId === cId)).forEach(p => {
              const key = (p.receiptNo && p.receiptNo.trim()) ? p.receiptNo.trim() : (p.id || `pay_${Math.random()}`);
              paymentMap.set(key, p);
            });
          } catch (e) { console.warn(e); }
        }

        if (db && activeUid) {
          try {
            const qP = query(collection(db, 'customer_payments'), where('uid', '==', activeUid));
            const snap = await getDocs(qP);
            snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(p => p.customerId === cId).forEach(p => {
              const key = (p.receiptNo && p.receiptNo.trim()) ? p.receiptNo.trim() : (p.id || `pay_${Math.random()}`);
              paymentMap.set(key, p);
            });
          } catch (e) { console.warn(e); }
        }

        if (isMounted) setPayments(Array.from(paymentMap.values()));

        // 4. Fetch Manual Debts / Loans with STRICT DEDUPLICATION
        const debtMap = new Map();
        if (db && activeUid) {
          try {
            const qL = query(collection(db, 'customer_loans'), where('uid', '==', activeUid));
            const snap = await getDocs(qL);
            snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(d => d.customerId === cId).forEach(d => {
              const key = (d.refNo && d.refNo.trim()) ? d.refNo.trim() : (d.id || `dbt_${Math.random()}`);
              debtMap.set(key, d);
            });
          } catch (e) { console.warn(e); }
        }

        if (isMounted) setDebts(Array.from(debtMap.values()));

      } catch (err) {
        console.error('Error loading customer ledger:', err);
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    loadData();

    // Live customer listener
    const cId = resolvedCustomerId || initialCustomer?.id;
    let unsub = null;
    if (db && cId) {
      unsub = onSnapshot(doc(db, 'customers', cId), (snap) => {
        if (snap.exists() && isMounted) {
          setCustomer(prev => ({ ...(prev || {}), id: snap.id, ...snap.data() }));
        }
      }, (e) => console.warn(e));
    }

    return () => {
      isMounted = false;
      if (unsub) unsub();
    };
  }, [resolvedCustomerId, initialCustomer, activeUid]);

  /* ══════════════════════════════════════════════════════════════
     EXACT RUNNING LEDGER CALCULATION ENGINE
     ══════════════════════════════════════════════════════════════ */
  const { ledgerEntries, totalPurchases, totalPaid, totalDebtAdded, reconciledDebt } = useMemo(() => {
    const rawEvents = [];

    // A. Opening Balance (ආරම්භක ණය ශේෂය)
    const openingBal = safeNum(customer?.openingBalance || customer?.initialBalance || 0);
    if (openingBal > 0) {
      rawEvents.push({
        id: 'opening_balance',
        type: 'OPENING',
        refNo: 'OPENING',
        date: customer?.createdAt || new Date(2000, 0, 1),
        timestamp: 1,
        title: 'ආරම්භක ණය ශේෂය (Opening Balance)',
        debit: openingBal,
        credit: 0,
        netDebtEffect: openingBal,
        status: 'OPEN',
        paymentMethod: '-',
        note: 'ආරම්භක ශේෂය'
      });
    }

    // B. Completed Invoices (Net Bill Amount & Cash Paid at counter)
    invoices.forEach(inv => {
      const net = safeNum(inv.netAmount ?? inv.grandTotal ?? inv.total ?? 0);
      const paid = safeNum(inv.payAmount ?? inv.paidAmount ?? inv.paid ?? 0);
      const netDebtEffect = safeNum(net - paid);

      const dateVal = inv.createdAt || inv.date || new Date().toISOString();
      const ts = parseDateToMs(dateVal) || Date.now();

      rawEvents.push({
        id: inv.id || inv.invoiceNo,
        type: 'INVOICE',
        refNo: inv.invoiceNo || inv.id,
        date: dateVal,
        timestamp: ts,
        title: `ඉන්වොයිස් බිල්පත #${inv.invoiceNo || inv.id}`,
        debit: net,
        credit: paid,
        netDebtEffect,
        status: inv.status || 'completed',
        paymentMethod: inv.paymentMethod || 'cash',
        note: inv.remarks || `${inv.items?.length || 0} භාණ්ඩ`,
        raw: inv
      });
    });

    // C. Direct Customer Payments (මුදල් ලබා ගැනීම් + වට්ටම්)
    payments.forEach(pay => {
      const amt = safeNum(pay.amount ?? pay.paidAmount ?? 0);
      const disc = safeNum(pay.discount ?? 0);
      const totalCredit = safeNum(amt + disc);

      const dateVal = pay.createdAt || pay.date || new Date().toISOString();
      const ts = parseDateToMs(dateVal) || Date.now();

      rawEvents.push({
        id: pay.id,
        type: 'PAYMENT',
        refNo: pay.receiptNo || pay.id,
        date: dateVal,
        timestamp: ts,
        title: `මුදල් ගෙවීම (Payment Receipt)`,
        debit: 0,
        credit: totalCredit,
        netDebtEffect: -totalCredit,
        status: 'PAID',
        paymentMethod: pay.method || pay.paymentMethod || 'Cash',
        note: pay.note || (disc > 0 ? `ගෙවීම: Rs.${fmt(amt)} (වට්ටම: Rs.${fmt(disc)})` : 'මුදල් ලැබීම'),
        raw: pay
      });
    });

    // D. Manual Debts Added (ණය එකතු කිරීම්)
    debts.forEach(d => {
      const amt = safeNum(d.amount ?? 0);
      const dateVal = d.createdAt || d.date || new Date().toISOString();
      const ts = parseDateToMs(dateVal) || Date.now();

      rawEvents.push({
        id: d.id,
        type: 'ADD_DEBT',
        refNo: d.refNo || d.id,
        date: dateVal,
        timestamp: ts,
        title: `ණය එකතු කිරීම (Added Debt)`,
        debit: amt,
        credit: 0,
        netDebtEffect: amt,
        status: 'OPEN',
        paymentMethod: 'Credit',
        note: d.reason || d.note || 'ණය එකතු කිරීම',
        raw: d
      });
    });

    // Sort Chronologically (Oldest to Newest)
    rawEvents.sort((a, b) => a.timestamp - b.timestamp);

    let running = 0;
    let sumPurchases = 0;
    let sumPaid = 0;
    let sumDebts = 0;

    const computed = rawEvents.map(evt => {
      const prevBal = running;
      running = safeNum(running + evt.netDebtEffect);

      if (evt.type === 'INVOICE') {
        sumPurchases += safeNum(evt.debit);
        sumPaid += safeNum(evt.credit);
      } else if (evt.type === 'PAYMENT') {
        sumPaid += safeNum(evt.credit);
      } else if (evt.type === 'ADD_DEBT') {
        sumDebts += safeNum(evt.debit);
      } else if (evt.type === 'OPENING') {
        sumDebts += safeNum(evt.debit);
      }

      return {
        ...evt,
        previousBalance: prevBal,
        runningBalance: running
      };
    });

    return {
      ledgerEntries: [...computed].reverse(),
      totalPurchases: sumPurchases,
      totalPaid: sumPaid,
      totalDebtAdded: sumDebts,
      reconciledDebt: running
    };
  }, [customer, invoices, payments, debts]);

  // Search filter
  const filteredLedger = useMemo(() => {
    if (!searchTerm.trim()) return ledgerEntries;
    const term = searchTerm.toLowerCase().trim();
    return ledgerEntries.filter(i =>
      i.title?.toLowerCase().includes(term) ||
      i.refNo?.toLowerCase().includes(term) ||
      i.note?.toLowerCase().includes(term)
    );
  }, [ledgerEntries, searchTerm]);

  /* ══════════════════════════════════════════════════════════════
     🔄 1-CLICK RECONCILE & FIX BALANCE ENGINE
     ══════════════════════════════════════════════════════════════ */
  const handleReconcileBalance = async () => {
    if (!customer?.id) return;
    setIsReconciling(true);
    try {
      const exactBal = safeNum(reconciledDebt);
      const timestampStr = new Date().toISOString();

      // 1. Update Dexie Local DB
      if (localDb?.customers) {
        await localDb.customers.update(customer.id, {
          currentBalance: exactBal,
          updatedAt: timestampStr
        });
      }

      // 2. Update Cloud Firestore
      if (db && customer.id) {
        await updateDoc(doc(db, 'customers', customer.id), {
          currentBalance: exactBal,
          reconciledAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
      }

      setCustomer(prev => ({ ...prev, currentBalance: exactBal }));
      showToast(`✅ ණය ශේෂය සාර්ථකව නිවැරදි කර Sync කරන ලදී: Rs. ${fmt(exactBal)}`);
    } catch (err) {
      console.error('Reconcile error:', err);
      showToast(`❌ දෝෂයකි: ${err.message}`);
    } finally {
      setIsReconciling(false);
    }
  };

  /* ══════════════════════════════════════════════════════════════
     PRINT SLIPS VIA InvoiceOutputManager
     ══════════════════════════════════════════════════════════════ */
  const handlePrintSlip = useCallback((log) => {
    const isPayment = log.type === 'PAYMENT';
    const amountVal = isPayment ? safeNum(log.credit) : safeNum(log.debit);

    const slipInvoice = {
      id: log.id || `TXN-${Date.now()}`,
      invoiceNumber: log.refNo || log.id || `TXN-${Date.now()}`,
      type: isPayment ? 'CUSTOMER_PAYMENT' : 'CUSTOMER_DEBT',
      title: isPayment ? 'මුදල් ලැබීම් රිසිට්පත (Payment Receipt)' : 'ණය එකතු කිරීමේ සටහන (Debt Slip)',
      customerName: customer?.name || 'Customer',
      customerPhone: customer?.phone || '',
      customerAddress: customer?.address || '',
      customerId: customer?.id || resolvedCustomerId,
      date: log.date ? fmtDate(log.date) : new Date().toLocaleDateString('en-GB'),
      time: new Date().toLocaleTimeString(),
      createdAt: new Date().toISOString(),
      items: [
        {
          id: log.id || 'item_1',
          name: isPayment ? 'මුදල් ලබාගැනීම (Payment Received)' : 'ණය එකතු කිරීම (Debt Added)',
          description: log.note || (isPayment ? 'මුදල් ගෙවීම' : 'ණය එකතු කිරීම'),
          quantity: 1,
          price: amountVal,
          total: amountVal,
          amount: amountVal
        }
      ],
      subtotal: amountVal,
      grandTotal: amountVal,
      total: amountVal,
      amount: amountVal,
      paid: isPayment ? amountVal : 0,
      paidAmount: isPayment ? amountVal : 0,
      dueAmount: safeNum(log.runningBalance),
      balance: safeNum(log.runningBalance),
      previousBalance: safeNum(log.previousBalance),
      newBalance: safeNum(log.runningBalance),
      paymentMethod: log.paymentMethod || 'Cash',
      notes: log.note || '',
      cashier: user?.email?.split('@')[0] || 'Admin',
      status: 'PAID'
    };

    setSelectedPrintInvoice(slipInvoice);
  }, [customer, resolvedCustomerId, user]);

  const handlePrintInvoice = useCallback((inv) => {
    setSelectedPrintInvoice({
      ...inv,
      id: inv.id || inv.invoiceNo,
      invoiceNumber: inv.invoiceNo || inv.id,
      customerName: customer?.name || inv.customerName || 'Customer',
      customerPhone: customer?.phone || inv.customerPhone || '',
      customerAddress: customer?.address || inv.customerAddress || '',
      customerId: customer?.id || inv.customerId || resolvedCustomerId,
      grandTotal: safeNum(inv.netAmount || inv.grandTotal || inv.total || 0),
      netAmount: safeNum(inv.netAmount || inv.grandTotal || inv.total || 0),
      paidAmount: safeNum(inv.payAmount || inv.paidAmount || inv.paid || 0),
      balance: safeNum(inv.balance || 0),
      dueAmount: safeNum(inv.balance < 0 ? Math.abs(inv.balance) : 0),
      items: inv.items || []
    });
  }, [customer, resolvedCustomerId]);

  /* ══════════════════════════════════════════════════════════════
     TRANSACTION SUBMIT (Payment / Debt)
     ══════════════════════════════════════════════════════════════ */
  const handleActionSubmit = async (e) => {
    e.preventDefault();
    const amount = safeNum(actionAmount);
    const discount = safeNum(actionDiscount);
    const totalDeduction = safeNum(amount + discount);

    if (amount <= 0) {
      showToast('⚠️ කරුණාකර වලංගු මුදලක් ඇතුළත් කරන්න');
      return;
    }
    if (!customer?.id) {
      showToast('⚠️ පාරිභෝගික තොරතුරු හමු නොවීය');
      return;
    }

    setIsSubmitting(true);
    const now = new Date();
    const timestampStr = now.toISOString();
    const currentBal = safeNum(reconciledDebt);
    const isPayment = actionModal === 'payment';

    const newBal = isPayment
      ? safeNum(currentBal - totalDeduction)
      : safeNum(currentBal + amount);

    try {
      const receiptNo = isPayment
        ? `RCP-${Date.now().toString().slice(-6)}`
        : `DBT-${Date.now().toString().slice(-6)}`;

      const txnRecord = {
        id: `tx_${Date.now()}`,
        uid: activeUid,
        customerId: customer.id,
        customerName: customer.name || '',
        customerPhone: customer.phone || '',
        receiptNo,
        refNo: receiptNo,
        type: isPayment ? 'payment' : 'add_debt',
        amount,
        discount,
        totalDeduction: isPayment ? totalDeduction : 0,
        previousBalance: currentBal,
        newBalance: newBal,
        method: actionMethod,
        note: actionNote || (isPayment ? 'මුදල් ලබාගැනීම' : 'ණය එකතු කිරීම'),
        date: timestampStr.split('T')[0],
        time: now.toLocaleTimeString(),
        createdAt: timestampStr,
        createdBy: user?.email || 'Admin',
        synced: 0,
        _synced: false
      };

      // 1. Local Dexie
      if (localDb) {
        if (localDb.customers) {
          await localDb.customers.update(customer.id, {
            currentBalance: newBal,
            updatedAt: timestampStr
          });
        }
        if (isPayment && localDb.customerPayments) {
          await localDb.customerPayments.put(txnRecord);
        }
        if (isPayment && localDb.cashTransactions) {
          await localDb.cashTransactions.put({
            id: `ctx_${txnRecord.id}`,
            uid: activeUid,
            type: 'in',
            category: 'customer_payment',
            amount,
            date: txnRecord.date,
            description: `Payment from ${customer.name} (${receiptNo})`,
            paymentMethod: actionMethod,
            synced: 0,
            _synced: false,
            createdAt: timestampStr
          });
        }
      }

      // 2. Cloud Firestore
      if (db && activeUid) {
        const batch = writeBatch(db);
        const custRef = doc(db, 'customers', customer.id);
        batch.update(custRef, {
          currentBalance: newBal,
          updatedAt: serverTimestamp()
        });

        if (isPayment) {
          const payRef = doc(collection(db, 'customer_payments'), txnRecord.id);
          batch.set(payRef, { ...txnRecord, createdAt: serverTimestamp() });

          const cashRef = doc(collection(db, `users/${activeUid}/cashTransactions`), `ctx_${txnRecord.id}`);
          batch.set(cashRef, {
            uid: activeUid,
            type: 'in',
            category: 'customer_payment',
            amount,
            date: txnRecord.date,
            description: `Payment from ${customer.name} (${receiptNo})`,
            paymentMethod: actionMethod,
            createdAt: serverTimestamp()
          });
        } else {
          const loanRef = doc(collection(db, 'customer_loans'), txnRecord.id);
          batch.set(loanRef, { ...txnRecord, createdAt: serverTimestamp() });
        }

        await batch.commit();
      }

      // 3. React State
      setCustomer(prev => ({ ...prev, currentBalance: newBal }));
      if (isPayment) setPayments(prev => [txnRecord, ...prev]);
      else setDebts(prev => [txnRecord, ...prev]);

      // 4. Instant Slip Print
      handlePrintSlip({
        id: txnRecord.id,
        refNo: receiptNo,
        type: isPayment ? 'PAYMENT' : 'ADD_DEBT',
        credit: isPayment ? totalDeduction : 0,
        debit: isPayment ? 0 : amount,
        runningBalance: newBal,
        previousBalance: currentBal,
        paymentMethod: actionMethod,
        note: txnRecord.note,
        date: txnRecord.date
      });

      showToast(isPayment ? '✅ මුදල් ගෙවීම සාර්ථකව සටහන් විය!' : '✅ ණය මුදල සාර්ථකව එකතු විය!');
      setActionModal(null);
      setActionAmount('');
      setActionDiscount('');
      setActionNote('');

    } catch (err) {
      console.error('Error submitting transaction:', err);
      showToast(`❌ දෝෂයකි: ${err.message}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  /* ══════════════════════════════════════════════════════════════
     RENDER UI
     ══════════════════════════════════════════════════════════════ */
  return (
    <div className="w-full min-h-screen bg-slate-50 text-slate-800 p-3 sm:p-6 pb-24">
      
      {/* Toast Notification */}
      {toastMsg && (
        <div className="fixed top-5 left-1/2 -translate-x-1/2 z-[9999] bg-slate-900 text-white px-5 py-2.5 rounded-xl shadow-2xl text-sm font-bold flex items-center gap-2 animate-in fade-in zoom-in">
          <span>{toastMsg}</span>
        </div>
      )}

      {/* Invoice Output Manager Print Popup */}
      {selectedPrintInvoice && (
        <InvoiceOutputManager
          invoice={selectedPrintInvoice}
          onClose={() => setSelectedPrintInvoice(null)}
          initialMode="print"
        />
      )}

      {/* HEADER SECTION */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 mb-6">
        <div className="flex items-center gap-3">
          <button
            onClick={() => {
              if (onClose) onClose();
              else router.back();
            }}
            className="p-2.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 shadow-sm transition"
            title="Back"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-black text-slate-900">
                {customer?.name || (loading ? 'පූරණය වෙමින්...' : 'පාරිභෝගික විස්තර')}
              </h1>
              {customer?.creditLimit > 0 && (
                <span className="text-xs bg-amber-50 text-amber-700 border border-amber-200 font-bold px-2 py-0.5 rounded-full">
                  ණය සීමාව: Rs. {fmt(customer.creditLimit)}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 font-medium">Customer Ledger, Invoices & Debt History</p>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <button
            onClick={handleReconcileBalance}
            disabled={isReconciling}
            className="px-3 py-2.5 bg-slate-800 hover:bg-slate-900 text-white rounded-xl font-bold text-xs shadow-sm flex items-center justify-center gap-1.5 transition"
            title="Recalculate exact debt from ledger and sync database"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isReconciling ? 'animate-spin' : ''}`} />
            <span>{isReconciling ? 'Sync වෙමින්...' : 'ශේෂය Sync'}</span>
          </button>
          <button
            onClick={() => setActionModal('payment')}
            className="flex-1 sm:flex-none px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-sm shadow-sm flex items-center justify-center gap-2 transition"
          >
            <DollarSign className="w-4 h-4" />
            <span>මුදල් ලබාගැනීම</span>
          </button>
          <button
            onClick={() => setActionModal('add_debt')}
            className="flex-1 sm:flex-none px-4 py-2.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-bold text-sm shadow-sm flex items-center justify-center gap-2 transition"
          >
            <Plus className="w-4 h-4" />
            <span>ණය එකතු කිරීම</span>
          </button>
        </div>
      </div>

      {/* SUMMARY CARDS */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        
        {/* Profile Card */}
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-4">
          <img
            src={customer?.profilePicture || customer?.photoURL || DP}
            alt="Customer"
            onError={(e) => { e.currentTarget.src = DP; }}
            className="w-14 h-14 rounded-full object-cover border-2 border-emerald-500 flex-shrink-0"
          />
          <div className="min-w-0 flex-1">
            <h3 className="font-bold text-slate-900 truncate">{customer?.name || 'Customer'}</h3>
            <div className="flex items-center gap-1.5 text-xs text-slate-600 mt-0.5 truncate">
              <Phone className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
              <span>{customer?.phone || 'දුරකථන අංකයක් නැත'}</span>
            </div>
            <div className="flex items-center gap-1.5 text-xs text-slate-500 mt-0.5 truncate">
              <MapPin className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
              <span>{customer?.address || 'ලිපිනයක් නැත'}</span>
            </div>
          </div>
        </div>

        {/* Reconciled Debt Card */}
        <div className={`p-4 rounded-2xl border shadow-sm flex flex-col justify-between ${
          reconciledDebt > 0
            ? 'bg-rose-50 border-rose-200 text-rose-950'
            : reconciledDebt < 0
            ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
            : 'bg-slate-50 border-slate-200 text-slate-900'
        }`}>
          <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider">
            <span>වත්මන් ණය ශේෂය (Due Debt)</span>
            <AlertCircle className="w-4 h-4" />
          </div>
          <div className="mt-2">
            <div className="text-2xl font-black">
              Rs. {fmt(Math.abs(reconciledDebt))}
            </div>
            <div className="text-xs font-semibold mt-0.5 opacity-80">
              {reconciledDebt > 0 ? '🔴 අයවිය යුතු මුදල' : reconciledDebt < 0 ? '🟢 අතිරික්ත තැන්පතු' : '✅ ණය මුදල් නොමැත'}
            </div>
          </div>
        </div>

        {/* Total Purchases Card */}
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500 uppercase tracking-wider">
            <span>මුළු මිලදී ගැනීම් (Total Invoices)</span>
            <Receipt className="w-4 h-4 text-blue-500" />
          </div>
          <div className="mt-2">
            <div className="text-2xl font-black text-slate-900">
              Rs. {fmt(totalPurchases)}
            </div>
            <div className="text-xs text-slate-500 font-semibold mt-0.5">
              බිල්පත් සංඛ්‍යාව: {invoices.length}
            </div>
          </div>
        </div>

        {/* Total Paid Card */}
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500 uppercase tracking-wider">
            <span>මුළු ගෙවූ මුදල (Total Paid)</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-500" />
          </div>
          <div className="mt-2">
            <div className="text-2xl font-black text-emerald-600">
              Rs. {fmt(totalPaid)}
            </div>
            <div className="text-xs text-slate-500 font-semibold mt-0.5">
              ගෙවීම් වාර: {payments.length + invoices.filter(i => safeNum(i.payAmount || i.paidAmount) > 0).length}
            </div>
          </div>
        </div>

      </div>

      {/* TABS & SEARCH BAR */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden mb-6">
        <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-3">
          
          <div className="flex items-center gap-1.5 p-1 bg-slate-100 rounded-xl w-full sm:w-auto">
            <button
              onClick={() => setActiveTab('ledger')}
              className={`flex-1 sm:flex-none px-3.5 py-1.5 rounded-lg text-xs font-black transition ${
                activeTab === 'ledger'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              📊 සම්පූර්ණ ලෙජරය ({ledgerEntries.length})
            </button>
            <button
              onClick={() => setActiveTab('invoices')}
              className={`flex-1 sm:flex-none px-3.5 py-1.5 rounded-lg text-xs font-black transition ${
                activeTab === 'invoices'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              🧾 බිල්පත් ({invoices.length})
            </button>
            <button
              onClick={() => setActiveTab('payments')}
              className={`flex-1 sm:flex-none px-3.5 py-1.5 rounded-lg text-xs font-black transition ${
                activeTab === 'payments'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              💵 ගෙවීම් සහ ණය ({payments.length + debts.length})
            </button>
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="සොයන්න (Search Ref/Note)..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>
        </div>

        {/* TAB 1: ALL TRANSACTIONS RUNNING LEDGER TABLE */}
        {activeTab === 'ledger' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-black text-slate-500 uppercase tracking-wider">
                  <th className="py-3 px-4">දිනය</th>
                  <th className="py-3 px-4">විස්තරය (Description)</th>
                  <th className="py-3 px-4">වර්ගය</th>
                  <th className="py-3 px-4 text-right">බිල්පත් අගය (Debit)</th>
                  <th className="py-3 px-4 text-right">ගෙවූ මුදල (Credit)</th>
                  <th className="py-3 px-4 text-right">ණය ශේෂය (Balance)</th>
                  <th className="py-3 px-4 text-center">Print</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs font-medium">
                {filteredLedger.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-slate-400 font-bold">
                      ගනුදෙනු කිසිවක් හමු නොවීය
                    </td>
                  </tr>
                ) : (
                  filteredLedger.map((row) => (
                    <tr key={row.id} className="hover:bg-slate-50/80 transition">
                      <td className="py-3 px-4 whitespace-nowrap text-slate-600 font-bold">
                        <div>{fmtDate(row.date)}</div>
                        <div className="text-[10px] text-slate-400 font-normal">{row.refNo}</div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-bold text-slate-900">{row.title}</div>
                        {row.note && <div className="text-[11px] text-slate-500">{row.note}</div>}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                          row.type === 'INVOICE'
                            ? 'bg-blue-50 text-blue-700 border border-blue-200'
                            : row.type === 'PAYMENT'
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-rose-50 text-rose-700 border border-rose-200'
                        }`}>
                          {row.type === 'INVOICE' ? '🧾 බිල්පත' : row.type === 'PAYMENT' ? '💵 ගෙවීම' : '➕ ණය'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap font-bold text-slate-900">
                        {row.debit > 0 ? `Rs. ${fmt(row.debit)}` : '-'}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap font-bold text-emerald-600">
                        {row.credit > 0 ? `Rs. ${fmt(row.credit)}` : '-'}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap font-black">
                        <span className={row.runningBalance > 0 ? 'text-rose-600' : 'text-emerald-600'}>
                          Rs. {fmt(row.runningBalance)}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-center whitespace-nowrap">
                        <button
                          onClick={() => {
                            if (row.type === 'INVOICE') handlePrintInvoice(row.raw);
                            else handlePrintSlip(row);
                          }}
                          className="p-1.5 rounded-lg bg-slate-100 hover:bg-emerald-50 hover:text-emerald-700 text-slate-600 transition"
                          title="Print Receipt"
                        >
                          <Printer className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* TAB 2: INVOICES ONLY */}
        {activeTab === 'invoices' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-black text-slate-500 uppercase tracking-wider">
                  <th className="py-3 px-4">බිල්පත් අංකය</th>
                  <th className="py-3 px-4">දිනය</th>
                  <th className="py-3 px-4">භාණ්ඩ ප්‍රමාණය</th>
                  <th className="py-3 px-4 text-right">මුළු එකතුව</th>
                  <th className="py-3 px-4 text-right">ගෙවූ මුදල</th>
                  <th className="py-3 px-4 text-right">ණය මුදල</th>
                  <th className="py-3 px-4 text-center">Print</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs font-medium">
                {invoices.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-slate-400 font-bold">
                      බිල්පත් කිසිවක් හමු නොවීය
                    </td>
                  </tr>
                ) : (
                  invoices.map((inv) => {
                    const total = safeNum(inv.netAmount ?? inv.grandTotal ?? inv.total ?? 0);
                    const paid = safeNum(inv.payAmount ?? inv.paidAmount ?? inv.paid ?? 0);
                    const bal = safeNum(total - paid);

                    return (
                      <tr key={inv.id || inv.invoiceNo} className="hover:bg-slate-50/80 transition">
                        <td className="py-3 px-4 whitespace-nowrap font-black text-blue-600">
                          #{inv.invoiceNo || inv.id}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap text-slate-600 font-bold">
                          {fmtDate(inv.createdAt || inv.date)}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap font-semibold text-slate-700">
                          {inv.items?.length || 0} Items
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap font-black text-slate-900">
                          Rs. {fmt(total)}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap font-bold text-emerald-600">
                          Rs. {fmt(paid)}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap font-bold text-rose-600">
                          {bal > 0 ? `Rs. ${fmt(bal)}` : 'Completed'}
                        </td>
                        <td className="py-3 px-4 text-center whitespace-nowrap">
                          <button
                            onClick={() => handlePrintInvoice(inv)}
                            className="p-1.5 rounded-lg bg-slate-100 hover:bg-emerald-50 hover:text-emerald-700 text-slate-600 transition"
                            title="Print Invoice"
                          >
                            <Printer className="w-4 h-4" />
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

        {/* TAB 3: PAYMENTS & MANUAL DEBTS */}
        {activeTab === 'payments' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-black text-slate-500 uppercase tracking-wider">
                  <th className="py-3 px-4">රිසිට්පත් අංකය</th>
                  <th className="py-3 px-4">දිනය</th>
                  <th className="py-3 px-4">වර්ගය</th>
                  <th className="py-3 px-4">විස්තරය</th>
                  <th className="py-3 px-4 text-right">මුදල</th>
                  <th className="py-3 px-4 text-center">Print</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs font-medium">
                {[...payments, ...debts].length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-slate-400 font-bold">
                      ගෙවීම් හෝ ණය සටහන් කිසිවක් හමු නොවීය
                    </td>
                  </tr>
                ) : (
                  [...payments, ...debts]
                    .sort((a, b) => parseDateToMs(b.createdAt || b.date) - parseDateToMs(a.createdAt || a.date))
                    .map((item) => {
                      const isPay = item.type === 'payment' || (item.amount > 0 && !item.reason);
                      const amt = safeNum(item.amount);

                      return (
                        <tr key={item.id} className="hover:bg-slate-50/80 transition">
                          <td className="py-3 px-4 whitespace-nowrap font-black text-slate-900">
                            {item.receiptNo || item.refNo || item.id}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap text-slate-600 font-bold">
                            {fmtDate(item.createdAt || item.date)}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                              isPay
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-rose-50 text-rose-700 border border-rose-200'
                            }`}>
                              {isPay ? '💵 මුදල් ගෙවීම' : '➕ ණය මුදල'}
                            </span>
                          </td>
                          <td className="py-3 px-4 font-semibold text-slate-700">
                            {item.note || item.reason || (isPay ? 'මුදල් ලැබීම' : 'ණය එකතු කිරීම')}
                          </td>
                          <td className={`py-3 px-4 text-right whitespace-nowrap font-black ${
                            isPay ? 'text-emerald-600' : 'text-rose-600'
                          }`}>
                            Rs. {fmt(amt)}
                          </td>
                          <td className="py-3 px-4 text-center whitespace-nowrap">
                            <button
                              onClick={() => handlePrintSlip({
                                id: item.id,
                                refNo: item.receiptNo || item.refNo || item.id,
                                type: isPay ? 'PAYMENT' : 'ADD_DEBT',
                                credit: isPay ? amt : 0,
                                debit: isPay ? 0 : amt,
                                runningBalance: safeNum(item.newBalance),
                                previousBalance: safeNum(item.previousBalance),
                                paymentMethod: item.method || 'Cash',
                                note: item.note || item.reason,
                                date: item.date
                              })}
                              className="p-1.5 rounded-lg bg-slate-100 hover:bg-emerald-50 hover:text-emerald-700 text-slate-600 transition"
                              title="Print Receipt"
                            >
                              <Printer className="w-4 h-4" />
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

      </div>

      {/* ACTION MODAL (Receive Payment / Add Debt) */}
      {actionModal && (
        <div className="fixed inset-0 z-[9999] bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-md rounded-3xl shadow-2xl overflow-hidden border border-slate-200 animate-in fade-in zoom-in-95">
            
            <div className={`p-5 text-white flex items-center justify-between ${
              actionModal === 'payment' ? 'bg-emerald-700' : 'bg-rose-700'
            }`}>
              <div className="flex items-center gap-2">
                <span className="text-xl">{actionModal === 'payment' ? '💵' : '➕'}</span>
                <h3 className="font-black text-base">
                  {actionModal === 'payment' ? 'පාරිභෝගික මුදල් ලබාගැනීම (Receive Payment)' : 'ණය එකතු කිරීම (Add Debt)'}
                </h3>
              </div>
              <button
                onClick={() => setActionModal(null)}
                className="p-1 rounded-full hover:bg-white/20 text-white transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleActionSubmit} className="p-5 space-y-4">
              
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 flex items-center justify-between">
                <div>
                  <div className="text-[11px] font-bold text-slate-500">පාරිභෝගිකයා</div>
                  <div className="text-sm font-black text-slate-800">{customer?.name}</div>
                </div>
                <div className="text-right">
                  <div className="text-[11px] font-bold text-slate-500">වර්තමාන ණය ශේෂය</div>
                  <div className="text-sm font-black text-rose-600">Rs. {fmt(reconciledDebt)}</div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  {actionModal === 'payment' ? 'ගෙවන මුදල (Paid Amount) *' : 'එකතු කරන ණය මුදල (Debt Amount) *'}
                </label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 font-black text-slate-400">Rs.</span>
                  <input
                    type="number"
                    step="0.01"
                    required
                    autoFocus
                    placeholder="0.00"
                    value={actionAmount}
                    onChange={(e) => setActionAmount(e.target.value)}
                    className="w-full pl-12 pr-4 py-2.5 rounded-xl border border-slate-300 font-black text-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              {actionModal === 'payment' && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    ලබා දෙන වට්ටම (Discount - optional)
                  </label>
                  <div className="relative">
                    <span className="absolute left-3.5 top-1/2 -translate-y-1/2 font-black text-slate-400">Rs.</span>
                    <input
                      type="number"
                      step="0.01"
                      placeholder="0.00"
                      value={actionDiscount}
                      onChange={(e) => setActionDiscount(e.target.value)}
                      className="w-full pl-12 pr-4 py-2 rounded-xl border border-slate-200 font-bold text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>
                </div>
              )}

              {actionModal === 'payment' && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">ගෙවීම් ක්‍රමය (Method)</label>
                  <div className="grid grid-cols-4 gap-2">
                    {['cash', 'card', 'etransfer', 'cheque'].map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setActionMethod(m)}
                        className={`py-1.5 rounded-lg text-xs font-black uppercase transition ${
                          actionMethod === m
                            ? 'bg-slate-900 text-white'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">සටහන (Note / Reason)</label>
                <input
                  type="text"
                  placeholder="විස්තරයක් ඇතුළත් කරන්න..."
                  value={actionNote}
                  onChange={(e) => setActionNote(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div className="pt-2 flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setActionModal(null)}
                  className="flex-1 py-2.5 rounded-xl border border-slate-200 text-slate-600 font-bold text-sm hover:bg-slate-50 transition"
                >
                  අවලංගු කරන්න
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className={`flex-1 py-2.5 rounded-xl text-white font-black text-sm shadow-md transition ${
                    actionModal === 'payment'
                      ? 'bg-emerald-600 hover:bg-emerald-700'
                      : 'bg-rose-600 hover:bg-rose-700'
                  } ${isSubmitting ? 'opacity-50 cursor-not-allowed' : ''}`}
                >
                  {isSubmitting ? 'සුරකිමින්...' : 'සුරකින්න & Print'}
                </button>
              </div>

            </form>
          </div>
        </div>
      )}

    </div>
  );
}
```

---

### 📁 2. `app/(dashboard)/customers/[id]/page.jsx`

**File Path:** `C:\Users\chandana\StudioProjects\weerakkodi_pos_app\app\(dashboard)\customers\[id]\page.jsx`

```jsx
import React, { Suspense } from 'react';
import CustomerDetailClient from './CustomerDetailClient';
import { Loader2 } from 'lucide-react';

export function generateStaticParams() {
  return [
    { id: '1' },
    { id: 'default' },
    { id: 'detail' },
    { id: 'preview' }
  ];
}

export default function CustomerDetailPage({ params }) {
  const rawId = params?.id;
  const resolvedId = ['view', 'default', 'detail', 'preview', '1', '[id]'].includes(rawId) ? '' : rawId;

  return (
    <Suspense
      fallback={
        <div className="flex flex-col items-center justify-center min-h-[60vh] p-8 gap-3">
          <Loader2 className="w-9 h-9 animate-spin text-emerald-600" />
          <p className="text-sm font-semibold text-slate-600">පාරිභෝගික ගිණුම් විස්තර පූරණය වෙමින් පවතී...</p>
        </div>
      }
    >
      <div className="w-full min-h-screen bg-slate-50">
        <CustomerDetailClient id={resolvedId} customerId={resolvedId} />
      </div>
    </Suspense>
  );
}
```

---

### 📁 3. `app/(dashboard)/customers/view/page.jsx`

**File Path:** `C:\Users\chandana\StudioProjects\weerakkodi_pos_app\app\(dashboard)\customers\view\page.jsx`

```jsx
'use client';

import React, { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import CustomerDetailClient from '../[id]/CustomerDetailClient';
import { Loader2 } from 'lucide-react';

function CustomerViewContent() {
  const searchParams = useSearchParams();
  const customerId = searchParams.get('id') || searchParams.get('customerId') || searchParams.get('cid') || '';

  return (
    <div className="w-full min-h-screen bg-slate-50">
      <CustomerDetailClient id={customerId} customerId={customerId} />
    </div>
  );
}

export default function CustomerViewPage() {
  return (
    <Suspense
      fallback={
        <div className="flex flex-col items-center justify-center min-h-[60vh] p-8 gap-3">
          <Loader2 className="w-9 h-9 animate-spin text-emerald-600" />
          <p className="text-sm font-semibold text-slate-600">පාරිභෝගික ගිණුම් විස්තර පූරණය වෙමින් පවතී...</p>
        </div>
      }
    >
      <CustomerViewContent />
    </Suspense>
  );
}