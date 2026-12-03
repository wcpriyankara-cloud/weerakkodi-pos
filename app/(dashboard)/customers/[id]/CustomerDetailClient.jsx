'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useUserAuth } from '@/context/UserContext';
import localDb, { ensureDbOpen } from '@/lib/localDb';
import { db } from '@/lib/firebase';
import {
  doc,
  getDoc,
  collection,
  query,
  where,
  getDocs,
  addDoc,
  updateDoc,
  serverTimestamp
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
  X
} from 'lucide-react';
import InvoiceOutputManager from '@/components/InvoiceOutputManager';

// Helpers matching Customers.jsx exactly
const nn = (v) => {
  const n = parseFloat(String(v ?? 0).replace(/,/g, ''));
  return isNaN(n) ? 0 : n;
};

const fmt = (v) =>
  nn(v).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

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

  // Resolved Customer ID
  const [resolvedId, setResolvedId] = useState(
    propCustomerId || propId || initialCustomer?.id || initialCustomer?.customerId || ''
  );

  // Main Customer Profile State initialized immediately from initialCustomer (0.00s instant match)
  const [customer, setCustomer] = useState(() => {
    if (initialCustomer) {
      return {
        ...initialCustomer,
        currentBalance: nn(initialCustomer.currentBalance ?? initialCustomer.balance),
        openingBalance: nn(initialCustomer.openingBalance ?? initialCustomer.openingBal)
      };
    }
    return null;
  });

  const [invoices, setInvoices] = useState([]);
  const [payments, setPayments] = useState([]);
  const [debts, setDebts] = useState([]);
  const [loading, setLoading] = useState(!initialCustomer);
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
  const [printData, setPrintData] = useState(null);

  // Read URL search param if standalone page
  useEffect(() => {
    if (typeof window !== 'undefined' && !resolvedId) {
      const params = new URLSearchParams(window.location.search);
      const urlId = params.get('id') || params.get('customerId') || params.get('cid');
      if (urlId) setResolvedId(urlId);
    }
  }, [resolvedId]);

  // Deep Matching Helper for Customer IDs across various POS schema formats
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

    // Name + Phone Match fallback
    if (targetCust?.phone && record.customerPhone) {
      const p1 = String(targetCust.phone).replace(/\D/g, '');
      const p2 = String(record.customerPhone).replace(/\D/g, '');
      if (p1 && p2 && (p1 === p2 || p1.endsWith(p2) || p2.endsWith(p1))) return true;
    }

    return false;
  }, []);

  // Fetch Customer Profile & Transactions
  const loadCustomerData = useCallback(async (showIndicator = false) => {
    if (!resolvedId) {
      setLoading(false);
      return;
    }

    if (showIndicator) setRefreshing(true);
    else if (!customer) setLoading(true);

    try {
      await ensureDbOpen();

      // 1. Fetch / Update Customer Profile
      let cust = customer;
      if (localDb?.customers) {
        try {
          const direct = await localDb.customers.get(resolvedId);
          if (direct) cust = direct;
          else {
            const allC = await localDb.customers.toArray();
            cust = allC.find(c => isCustomerRecordMatch(c, resolvedId, initialCustomer)) || cust;
          }
        } catch (e) {
          console.warn('Local customer fetch error:', e);
        }
      }

      if (!cust && db && activeUid) {
        try {
          const docRef = doc(db, 'customers', resolvedId);
          const docSnap = await getDoc(docRef);
          if (docSnap.exists()) {
            cust = { id: docSnap.id, ...docSnap.data() };
          }
        } catch {}
      }

      if (cust) {
        const normalizedCust = {
          ...cust,
          currentBalance: nn(cust.currentBalance ?? cust.balance),
          openingBalance: nn(cust.openingBalance ?? cust.openingBal)
        };
        setCustomer(normalizedCust);
        if (onUpdate) onUpdate(normalizedCust);
      }

      // 2. Fetch Invoices (Dexie + Firestore)
      let rawInvoices = [];
      if (localDb?.invoices) {
        try {
          const allLocalInvs = await localDb.invoices.toArray();
          rawInvoices.push(...allLocalInvs.filter(i => isCustomerRecordMatch(i, resolvedId, cust)));
        } catch {}
      }

      if (db && activeUid) {
        try {
          const invQuery = query(collection(db, 'invoices'), where('uid', '==', activeUid));
          const snap = await getDocs(invQuery);
          snap.forEach(d => {
            const data = { id: d.id, ...d.data() };
            if (isCustomerRecordMatch(data, resolvedId, cust)) {
              rawInvoices.push(data);
            }
          });
        } catch {}
      }

      // Deduplicate Invoices by invoiceNo
      const invoiceMap = new Map();
      rawInvoices.forEach(inv => {
        const invNo = String(inv.invoiceNo || inv.billNo || inv.invNo || inv.id || '').trim();
        if (!invNo) return;
        const status = String(inv.status || '').toUpperCase();
        if (status === 'CANCELLED' || status === 'VOID' || inv.isCancelled) return;

        const key = invNo.toLowerCase();
        if (!invoiceMap.has(key)) {
          invoiceMap.set(key, inv);
        }
      });
      const uniqueInvoices = Array.from(invoiceMap.values());

      // 3. Fetch Payments (Dexie + Firestore)
      let rawPayments = [];
      if (localDb?.customer_payments) {
        try {
          const allP = await localDb.customer_payments.toArray();
          rawPayments.push(...allP.filter(p => isCustomerRecordMatch(p, resolvedId, cust)));
        } catch {}
      }

      if (db && activeUid) {
        try {
          const payQuery = query(collection(db, 'customer_payments'), where('uid', '==', activeUid));
          const snap = await getDocs(payQuery);
          snap.forEach(d => {
            const data = { id: d.id, ...d.data() };
            if (isCustomerRecordMatch(data, resolvedId, cust)) {
              rawPayments.push(data);
            }
          });
        } catch {}
      }

      // Deduplicate Payments by receiptNo
      const paymentMap = new Map();
      rawPayments.forEach(p => {
        const rNo = String(p.receiptNo || p.receiptNumber || p.id || '').trim();
        if (!rNo) return;
        const status = String(p.status || '').toUpperCase();
        if (status === 'CANCELLED' || status === 'VOID' || p.isCancelled) return;

        const key = rNo.toLowerCase();
        if (!paymentMap.has(key)) {
          paymentMap.set(key, p);
        }
      });
      const uniquePayments = Array.from(paymentMap.values());

      // 4. Fetch Manual Debts / Loans (Dexie + Firestore)
      let rawDebts = [];
      if (localDb?.loans) {
        try {
          const allD = await localDb.loans.toArray();
          rawDebts.push(...allD.filter(d => isCustomerRecordMatch(d, resolvedId, cust)));
        } catch {}
      }

      if (db && activeUid) {
        try {
          const debtQuery = query(collection(db, 'loans'), where('uid', '==', activeUid));
          const snap = await getDocs(debtQuery);
          snap.forEach(d => {
            const data = { id: d.id, ...d.data() };
            if (isCustomerRecordMatch(data, resolvedId, cust)) {
              rawDebts.push(data);
            }
          });
        } catch {}
      }

      // Deduplicate Debts
      const debtMap = new Map();
      rawDebts.forEach(d => {
        const refNo = String(d.loanNo || d.debtNo || d.referenceNo || d.id || '').trim();
        if (!refNo) return;
        const status = String(d.status || '').toUpperCase();
        if (status === 'CANCELLED' || status === 'VOID' || d.isCancelled) return;

        const key = refNo.toLowerCase();
        if (!debtMap.has(key)) {
          debtMap.set(key, d);
        }
      });
      const uniqueDebts = Array.from(debtMap.values());

      setInvoices(uniqueInvoices);
      setPayments(uniquePayments);
      setDebts(uniqueDebts);

    } catch (err) {
      console.error('Error loading customer data:', err);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [resolvedId, activeUid, customer, initialCustomer, isCustomerRecordMatch, onUpdate]);

  useEffect(() => {
    loadCustomerData();
  }, [loadCustomerData]);

  // Financial Summary Calculation
  const summary = useMemo(() => {
    // Official Authoritative Balance as stored in Customer Profile (Matches Customers.jsx 100%)
    const officialBalance = nn(customer?.currentBalance ?? customer?.balance ?? 0);
    const openingBalance = nn(customer?.openingBalance ?? customer?.openingBal ?? 0);

    let totalInvoicedAmount = 0;
    let totalCounterPaidOnInvoices = 0;
    let netInvoiceDebtAdded = 0;

    invoices.forEach(inv => {
      const netAmount = nn(inv.netAmount ?? inv.grandTotal ?? inv.finalTotal ?? inv.totalAmount ?? inv.total ?? 0);
      const paidAmount = nn(inv.paidAmount ?? inv.cashPaid ?? inv.receivedAmount ?? inv.paid ?? 0);
      const explicitCredit = nn(inv.creditAmount ?? inv.dueAmount ?? inv.balance);
      
      const effectivePaid = Math.min(netAmount, Math.max(0, paidAmount));
      const debtOnBill = explicitCredit > 0 ? explicitCredit : Math.max(0, netAmount - effectivePaid);

      totalInvoicedAmount += netAmount;
      totalCounterPaidOnInvoices += effectivePaid;
      netInvoiceDebtAdded += debtOnBill;
    });

    let totalManualDebtsAdded = 0;
    debts.forEach(d => {
      totalManualDebtsAdded += nn(d.amount ?? d.debtAmount ?? d.loanAmount ?? 0);
    });

    let totalPaymentsReceived = 0;
    let totalDiscountsGiven = 0;
    payments.forEach(p => {
      totalPaymentsReceived += nn(p.amount ?? p.paidAmount ?? p.receivedAmount ?? 0);
      totalDiscountsGiven += nn(p.discount ?? p.discountAmount ?? 0);
    });

    // Ledger calculated sum
    const calculatedSum =
      openingBalance +
      netInvoiceDebtAdded +
      totalManualDebtsAdded -
      totalPaymentsReceived -
      totalDiscountsGiven;

    return {
      officialBalance, // Exact balance shown in Customers.jsx list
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

  // Combined Sorted Ledger List
  const ledgerEntries = useMemo(() => {
    const rows = [];

    // 1. Invoices
    invoices.forEach(inv => {
      const netAmount = nn(inv.netAmount ?? inv.grandTotal ?? inv.finalTotal ?? inv.totalAmount ?? inv.total ?? 0);
      const paidAmount = nn(inv.paidAmount ?? inv.cashPaid ?? inv.receivedAmount ?? inv.paid ?? 0);
      const explicitCredit = nn(inv.creditAmount ?? inv.dueAmount ?? inv.balance);
      const effectivePaid = Math.min(netAmount, Math.max(0, paidAmount));
      const debtEffect = explicitCredit > 0 ? explicitCredit : Math.max(0, netAmount - effectivePaid);

      rows.push({
        id: inv.id || inv.invoiceNo,
        type: 'INVOICE',
        title: `විකුණුම් බිල්පත #${inv.invoiceNo || inv.billNo || 'INV'}`,
        refNumber: inv.invoiceNo || inv.billNo || '-',
        date: new Date(inv.createdAt || inv.invoiceDate || inv.date || Date.now()),
        debit: netAmount,
        credit: effectivePaid,
        netEffect: debtEffect,
        details: inv.items ? `${inv.items.length} අයිතම (ණයට එක්වූ: රු.${fmt(debtEffect)})` : (inv.note || 'POS බිල්පත')
      });
    });

    // 2. Payments
    payments.forEach(p => {
      const amount = nn(p.amount ?? p.paidAmount ?? p.receivedAmount ?? 0);
      const discount = nn(p.discount ?? p.discountAmount ?? 0);
      const totalCredit = amount + discount;

      rows.push({
        id: p.id || p.receiptNo,
        type: 'PAYMENT',
        title: `මුදල් පියවීම #${p.receiptNo || 'REC'}`,
        refNumber: p.receiptNo || '-',
        date: new Date(p.createdAt || p.paymentDate || p.date || Date.now()),
        debit: 0,
        credit: totalCredit,
        netEffect: -totalCredit,
        details: `ගෙවීම: රු.${fmt(amount)}${discount > 0 ? ` + වට්ටම්: රු.${fmt(discount)}` : ''} [${p.paymentMethod || 'CASH'}]`
      });
    });

    // 3. Debts
    debts.forEach(d => {
      const amount = nn(d.amount ?? d.debtAmount ?? d.loanAmount ?? 0);

      rows.push({
        id: d.id || d.loanNo,
        type: 'DEBT',
        title: `අමතර ණය එකතු කිරීම #${d.loanNo || d.debtNo || 'DEBT'}`,
        refNumber: d.loanNo || d.debtNo || '-',
        date: new Date(d.createdAt || d.debtDate || d.date || Date.now()),
        debit: amount,
        credit: 0,
        netEffect: amount,
        details: d.reason || d.note || 'අත්තිකාරම් / අමතර ණය'
      });
    });

    // Sort ascending to calculate running balance
    rows.sort((a, b) => a.date.getTime() - b.date.getTime());

    let running = summary.openingBalance;
    const computed = rows.map(r => {
      running += r.netEffect;
      return { ...r, runningBalance: running };
    });

    // Filter
    return computed
      .filter(r => {
        if (filterType !== 'ALL' && r.type !== filterType) return false;
        if (searchTerm) {
          const t = searchTerm.toLowerCase();
          return r.title.toLowerCase().includes(t) || r.refNumber.toLowerCase().includes(t) || r.details.toLowerCase().includes(t);
        }
        return true;
      })
      .reverse(); // Latest first
  }, [invoices, payments, debts, summary.openingBalance, filterType, searchTerm]);

  // Synchronize Calculated Ledger Balance to Customer Profile
  const handleReconcileBalance = async () => {
    if (!resolvedId) return;
    setRefreshing(true);
    setSyncSuccess(false);

    try {
      await ensureDbOpen();
      const accurateBalance = summary.calculatedSum;

      // 1. Update Dexie
      if (localDb?.customers) {
        await localDb.customers.update(resolvedId, {
          currentBalance: accurateBalance,
          balance: accurateBalance,
          updatedAt: new Date().toISOString()
        });
      }

      // 2. Update Firestore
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

  // Submit Payment Received (මුදල් ලබා ගැනීම)
  const handlePaymentSubmit = async (e) => {
    e.preventDefault();
    const amount = nn(paymentForm.amount);
    const discount = nn(paymentForm.discount);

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

      // 1. Save to Dexie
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

      // 2. Save to Firestore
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
        } catch (fErr) {
          console.warn('Firestore offline:', fErr);
        }
      }

      // Update Local State & Parent
      const updatedCust = {
        ...customer,
        currentBalance: newCustomerBalance,
        balance: newCustomerBalance
      };
      setCustomer(updatedCust);
      if (onUpdate) onUpdate(updatedCust);

      setPaymentModalOpen(false);
      setPaymentForm({ amount: '', discount: '', paymentMethod: 'CASH', note: '', receiptNo: '' });

      // Open Print Receipt Slip
      setPrintData({
        type: 'PAYMENT_RECEIPT',
        receiptNo,
        customerName: customer?.name || 'පාරිභෝගිකයා',
        customerPhone: customer?.phone || '',
        paidAmount: amount,
        discount,
        totalCredit: totalReduction,
        paymentMethod: paymentForm.paymentMethod,
        previousBalance: summary.officialBalance,
        newBalance: newCustomerBalance,
        date: timestamp,
        note: paymentForm.note
      });

      await loadCustomerData(true);
    } catch (err) {
      alert('ගෙවීම සටහන් කිරීමේ දෝෂයකි: ' + err.message);
    } finally {
      setActionLoading(false);
    }
  };

  // Submit Manual Debt Addition (අමතර ණය එකතු කිරීම)
  const handleDebtSubmit = async (e) => {
    e.preventDefault();
    const amount = nn(debtForm.amount);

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

      // 1. Save to Dexie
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

      // 2. Save to Firestore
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
        } catch (fErr) {
          console.warn('Firestore offline:', fErr);
        }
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

      // Open Print Loan Slip
      setPrintData({
        type: 'LOAN_SLIP',
        receiptNo: loanNo,
        customerName: customer?.name || 'පාරිභෝගිකයා',
        customerPhone: customer?.phone || '',
        amount,
        previousBalance: summary.officialBalance,
        newBalance: newCustomerBalance,
        date: timestamp,
        reason: debtForm.reason
      });

      await loadCustomerData(true);
    } catch (err) {
      alert('ණය එකතු කිරීමේ දෝෂයකි: ' + err.message);
    } finally {
      setActionLoading(false);
    }
  };

  if (loading && !customer) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[50vh] gap-3 text-slate-600 p-8">
        <Loader2 className="w-9 h-9 animate-spin text-blue-600" />
        <p className="text-sm font-semibold">පාරිභෝගික ගිණුම් විස්තර පූරණය වෙමින් පවතී...</p>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-5 font-sans">
      {/* Top Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 bg-white p-5 rounded-2xl shadow-sm border border-slate-200">
        <div className="flex items-center gap-4">
          <button
            onClick={() => {
              if (onClose) onClose();
              else router.push('/customers');
            }}
            className="p-2.5 rounded-xl hover:bg-slate-100 text-slate-600 transition-colors border border-slate-200"
            title="ආපසු යන්න"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-black text-slate-800">{customer?.name || 'පාරිභෝගික ගිණුම'}</h1>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-blue-100 text-blue-800 border border-blue-200">
                {customer?.id || resolvedId}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-4 mt-1 text-sm text-slate-500">
              {customer?.phone && (
                <span className="flex items-center gap-1.5 font-semibold text-slate-700">
                  <Phone className="w-4 h-4 text-emerald-600" /> {customer.phone}
                </span>
              )}
              {customer?.address && (
                <span className="flex items-center gap-1.5">
                  <MapPin className="w-4 h-4 text-slate-400" /> {customer.address}
                </span>
              )}
              {customer?.nic && (
                <span className="flex items-center gap-1.5">
                  <CreditCard className="w-4 h-4 text-slate-400" /> NIC: {customer.nic}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={() => loadCustomerData(true)}
            disabled={refreshing}
            className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>

          <button
            onClick={() => setDebtModalOpen(true)}
            className="flex items-center gap-2 px-4 py-2 text-xs font-bold text-amber-900 bg-amber-100 hover:bg-amber-200 rounded-xl transition-all border border-amber-300 shadow-sm"
          >
            <PlusCircle className="w-4 h-4 text-amber-700" />
            ණය එකතු කිරීම
          </button>

          <button
            onClick={() => setPaymentModalOpen(true)}
            className="flex items-center gap-2 px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl shadow-md transition-all"
          >
            <DollarSign className="w-4 h-4" />
            මුදල් ලබා ගැනීම (පියවීම)
          </button>
        </div>
      </div>

      {/* Sync Success Message */}
      {syncSuccess && (
        <div className="bg-emerald-50 border border-emerald-300 p-3.5 rounded-xl flex items-center gap-2 text-emerald-800 text-sm font-bold shadow-sm">
          <CheckCircle2 className="w-5 h-5 text-emerald-600" />
          ණය ශේෂය සහ ගනුදෙනු ලෙජරය සාර්ථකව Reconcile කර යාවත්කාලීන කරන ලදී!
        </div>
      )}

      {/* Main KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Card 1: Official Accurate Balance (Matches Customers.jsx list exactly) */}
        <div className="bg-gradient-to-br from-rose-50 to-red-100 p-5 rounded-2xl border-2 border-red-200 shadow-sm relative">
          <div className="flex items-center justify-between">
            <span className="text-xs font-black tracking-wider uppercase text-rose-800">
              වත්මන් ණය ශේෂය (Current Balance)
            </span>
            <Wallet className="w-5 h-5 text-rose-600" />
          </div>
          <div className="mt-3 text-2xl lg:text-3xl font-black text-rose-950">
            {summary.officialBalance > 0.01 ? (
              `Rs. ${fmt(summary.officialBalance)}`
            ) : summary.officialBalance < -0.01 ? (
              `-Rs. ${fmt(Math.abs(summary.officialBalance))}`
            ) : (
              <span className="text-emerald-700 text-xl font-bold">✅ පියවා ඇත (Settled)</span>
            )}
          </div>
          <div className="mt-2 text-xs font-semibold text-rose-700">
            පාරිභෝගික ගිණුමේ සත්‍ය ලියාපදිංචි ශේෂය
          </div>
        </div>

        {/* Card 2: Total Invoices */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold tracking-wider uppercase text-slate-500">
              මුළු බිල්පත් ({invoices.length})
            </span>
            <Receipt className="w-5 h-5 text-blue-600" />
          </div>
          <div className="mt-3 text-xl font-black text-slate-800">
            Rs. {fmt(summary.totalInvoicedAmount)}
          </div>
          <div className="mt-1.5 text-xs text-slate-500">
            කවුන්ටර ගෙවීම්: <span className="font-bold text-emerald-700">Rs. {fmt(summary.totalCounterPaidOnInvoices)}</span>
          </div>
        </div>

        {/* Card 3: Payments Received */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold tracking-wider uppercase text-slate-500">
              ලබාගත් මුදල් ({payments.length})
            </span>
            <DollarSign className="w-5 h-5 text-emerald-600" />
          </div>
          <div className="mt-3 text-xl font-black text-emerald-700">
            Rs. {fmt(summary.totalPaymentsReceived)}
          </div>
          <div className="mt-1.5 text-xs text-slate-500">
            ලබාදුන් වට්ටම්: <span className="font-bold text-amber-700">Rs. {fmt(summary.totalDiscountsGiven)}</span>
          </div>
        </div>

        {/* Card 4: Opening / Manual Debts */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold tracking-wider uppercase text-slate-500">
              ආරම්භක / අමතර ණය
            </span>
            <Clock className="w-5 h-5 text-amber-600" />
          </div>
          <div className="mt-3 text-xl font-black text-slate-800">
            Rs. {fmt(summary.openingBalance + summary.totalManualDebtsAdded)}
          </div>
          <div className="mt-1.5 text-xs text-slate-500">
            ආරම්භක: Rs. {fmt(summary.openingBalance)} | අමතර: Rs. {fmt(summary.totalManualDebtsAdded)}
          </div>
        </div>
      </div>

      {/* Ledger Discrepancy Reconciliation Banner */}
      {summary.hasLedgerDifference && (
        <div className="bg-amber-50 border-2 border-amber-300 p-4 rounded-2xl flex flex-wrap items-center justify-between gap-3 shadow-sm">
          <div className="flex items-center gap-3">
            <AlertCircle className="w-6 h-6 text-amber-600 flex-shrink-0" />
            <div>
              <p className="text-xs font-black text-amber-900">
                ගිණුමේ ගබඩා කළ ශේෂය (Rs. {fmt(summary.officialBalance)}) සහ ලෙජර් එකතුව (Rs. {fmt(summary.calculatedSum)}) අතර වෙනසක් පවතී.
              </p>
              <p className="text-[11px] text-amber-700 mt-0.5">
                ලෙජරය අනුව නිවැරදි කිරීමට අවශ්‍ය නම් Sync බොත්තම ඔබන්න.
              </p>
            </div>
          </div>
          <button
            onClick={handleReconcileBalance}
            disabled={refreshing}
            className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-xl transition-all shadow"
          >
            <ShieldCheck className="w-4 h-4" />
            🔄 ලෙජරය අනුව Sync කරන්න
          </button>
        </div>
      )}

      {/* Ledger Table Section */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        {/* Table Controls */}
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-slate-50">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                placeholder="බිල්පත් / රිසිට්පත් සොයන්න..."
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                className="pl-9 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 w-56 font-medium"
              />
            </div>

            <select
              value={filterType}
              onChange={e => setFilterType(e.target.value)}
              className="py-1.5 px-3 text-xs bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-700 font-bold"
            >
              <option value="ALL">සියලු ගනුදෙනු (All)</option>
              <option value="INVOICE">බිල්පත් පමණක් (Invoices)</option>
              <option value="PAYMENT">මුදල් ලබා ගැනීම් (Payments)</option>
              <option value="DEBT">අමතර ණය (Debts)</option>
            </select>
          </div>

          <div className="text-xs font-bold text-slate-500">
            ගනුදෙනු සටහන් {ledgerEntries.length} ක් ඇත
          </div>
        </div>

        {/* Ledger Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-100 text-slate-700 font-black border-b border-slate-200 uppercase tracking-wider">
                <th className="py-3 px-4">දිනය / වේලාව</th>
                <th className="py-3 px-4">ගනුදෙනු විස්තරය</th>
                <th className="py-3 px-4">යොමු අංකය</th>
                <th className="py-3 px-4 text-right">හර (Debit / ණය+)</th>
                <th className="py-3 px-4 text-right">බැර (Credit / ගෙවීම්-)</th>
                <th className="py-3 px-4 text-right">ශේෂය (Running Debt)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {summary.openingBalance > 0 && (
                <tr className="bg-amber-50/50 font-bold text-amber-950">
                  <td className="py-3 px-4 text-slate-500">-</td>
                  <td className="py-3 px-4 flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-amber-600" />
                    ආරම්භක ණය ශේෂය (Opening Balance)
                  </td>
                  <td className="py-3 px-4 text-slate-500">INITIAL</td>
                  <td className="py-3 px-4 text-right text-rose-700">Rs. {fmt(summary.openingBalance)}</td>
                  <td className="py-3 px-4 text-right text-slate-400">-</td>
                  <td className="py-3 px-4 text-right font-black text-rose-900">Rs. {fmt(summary.openingBalance)}</td>
                </tr>
              )}

              {ledgerEntries.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-400 font-bold">
                    කිසිදු ගනුදෙනු සටහනක් හමු නොවීය.
                  </td>
                </tr>
              ) : (
                ledgerEntries.map((row, idx) => (
                  <tr key={`${row.id}_${idx}`} className="hover:bg-slate-50 transition-colors">
                    <td className="py-3 px-4 text-slate-600 whitespace-nowrap font-medium">
                      {row.date.toLocaleDateString('si-LK')} <span className="text-slate-400 font-mono text-[11px]">{row.date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-bold text-slate-800 flex items-center gap-1.5">
                        {row.type === 'INVOICE' && <Receipt className="w-3.5 h-3.5 text-blue-600 flex-shrink-0" />}
                        {row.type === 'PAYMENT' && <DollarSign className="w-3.5 h-3.5 text-emerald-600 flex-shrink-0" />}
                        {row.type === 'DEBT' && <PlusCircle className="w-3.5 h-3.5 text-amber-600 flex-shrink-0" />}
                        <span>{row.title}</span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">{row.details}</div>
                    </td>
                    <td className="py-3 px-4 font-mono font-bold text-slate-600">{row.refNumber}</td>
                    <td className="py-3 px-4 text-right font-bold text-rose-700">
                      {row.debit > 0 ? `Rs. ${fmt(row.debit)}` : '-'}
                    </td>
                    <td className="py-3 px-4 text-right font-bold text-emerald-700">
                      {row.credit > 0 ? `Rs. ${fmt(row.credit)}` : '-'}
                    </td>
                    <td className="py-3 px-4 text-right font-black text-slate-900">
                      Rs. {fmt(row.runningBalance)}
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
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200">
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

            <form onSubmit={handlePaymentSubmit} className="mt-4 space-y-4 text-xs">
              <div className="bg-emerald-50 p-3 rounded-xl border border-emerald-200 flex justify-between items-center text-emerald-950 font-bold">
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
                  onChange={e => setPaymentForm(p => ({ ...p, amount: e.target.value }))}
                  className="w-full px-3.5 py-2.5 text-base font-black bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none"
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
                  onChange={e => setPaymentForm(p => ({ ...p, discount: e.target.value }))}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none font-bold"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">ගෙවීම් ක්‍රමය</label>
                  <select
                    value={paymentForm.paymentMethod}
                    onChange={e => setPaymentForm(p => ({ ...p, paymentMethod: e.target.value }))}
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none font-bold"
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
                    onChange={e => setPaymentForm(p => ({ ...p, receiptNo: e.target.value }))}
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">සටහන (Note)</label>
                <input
                  type="text"
                  placeholder="විකල්ප සටහනක්..."
                  value={paymentForm.note}
                  onChange={e => setPaymentForm(p => ({ ...p, note: e.target.value }))}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setPaymentModalOpen(false)}
                  className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-xl font-bold"
                >
                  අවලංගු කරන්න
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="flex items-center gap-1.5 px-5 py-2 font-black text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl shadow transition-all disabled:opacity-50"
                >
                  {actionLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                  ගෙවීම සටහන් කරන්න
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Manual Debt Addition Modal */}
      {debtModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200">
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

            <form onSubmit={handleDebtSubmit} className="mt-4 space-y-4 text-xs">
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
                  onChange={e => setDebtForm(d => ({ ...d, amount: e.target.value }))}
                  className="w-full px-3.5 py-2.5 text-base font-black bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none"
                  autoFocus
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">හේතුව / විස්තරය</label>
                <input
                  type="text"
                  placeholder="උදා: පැරණි ණය / අත්තිකාරම් මුදලක් ලබාගැනීම"
                  value={debtForm.reason}
                  onChange={e => setDebtForm(d => ({ ...d, reason: e.target.value }))}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">යොමු අංකය (Ref No)</label>
                <input
                  type="text"
                  placeholder="Auto Generated"
                  value={debtForm.referenceNo}
                  onChange={e => setDebtForm(d => ({ ...d, referenceNo: e.target.value }))}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none font-mono"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setDebtModalOpen(false)}
                  className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-xl font-bold"
                >
                  අවලංගු කරන්න
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="flex items-center gap-1.5 px-5 py-2 font-black text-white bg-amber-600 hover:bg-amber-700 rounded-xl shadow transition-all disabled:opacity-50"
                >
                  {actionLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <PlusCircle className="w-4 h-4" />}
                  ණය එකතු කරන්න
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Invoice Output Manager for Direct Receipt / Slip Printing */}
      {printData && (
        <InvoiceOutputManager
          isOpen={true}
          onClose={() => setPrintData(null)}
          invoiceData={printData}
          autoPrint={true}
        />
      )}
    </div>
  );
}