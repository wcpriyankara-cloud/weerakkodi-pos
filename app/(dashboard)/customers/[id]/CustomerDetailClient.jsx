'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useUserAuth } from '@/context/UserContext';
import { localDb } from '@/lib/localDb';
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
  FileText,
  DollarSign,
  TrendingDown,
  Calendar,
  Search,
  Filter,
  RefreshCw,
  Printer,
  AlertCircle,
  CheckCircle2,
  Clock,
  Sparkles,
  ShieldCheck,
  ChevronRight,
  Loader2,
  Wallet
} from 'lucide-react';
import InvoiceOutputManager from '@/components/InvoiceOutputManager';

export default function CustomerDetailClient({ id: propId, customerId: propCustomerId }) {
  const router = useRouter();
  const { user } = useUserAuth();
  const activeUid = user?.uid || 'anonymous';

  // Resolved Customer ID from props or URL
  const [resolvedId, setResolvedId] = useState(propId || propCustomerId || '');

  // Main State
  const [customer, setCustomer] = useState(null);
  const [invoices, setInvoices] = useState([]);
  const [payments, setPayments] = useState([]);
  const [debts, setDebts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [syncSuccess, setSyncSuccess] = useState(false);

  // Search & Filter
  const [searchTerm, setSearchTerm] = useState('');
  const [filterType, setFilterType] = useState('ALL'); // ALL, INVOICE, PAYMENT, DEBT
  const [dateRange, setDateRange] = useState({ from: '', to: '' });

  // Modals
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [debtModalOpen, setDebtModalOpen] = useState(false);

  // Form States for Payment
  const [paymentForm, setPaymentForm] = useState({
    amount: '',
    discount: '',
    paymentMethod: 'CASH',
    note: '',
    receiptNo: ''
  });

  // Form States for Manual Debt
  const [debtForm, setDebtForm] = useState({
    amount: '',
    reason: '',
    referenceNo: ''
  });

  const [actionLoading, setActionLoading] = useState(false);

  // InvoiceOutputManager Receipt Print
  const [printData, setPrintData] = useState(null);

  // Read Customer ID from search parameters if not passed via props
  useEffect(() => {
    if (typeof window !== 'undefined' && !resolvedId) {
      const params = new URLSearchParams(window.location.search);
      const urlId = params.get('id') || params.get('customerId') || params.get('cid');
      if (urlId) {
        setResolvedId(urlId);
      }
    }
  }, [resolvedId]);

  // Load All Customer Data with Deep Deduplication
  const loadCustomerData = useCallback(async (showIndicator = false) => {
    if (!resolvedId) {
      setLoading(false);
      return;
    }

    if (showIndicator) setRefreshing(true);
    else setLoading(true);

    try {
      // 1. Fetch Customer Profile (Dexie first, then Firestore)
      let customerData = null;
      if (localDb?.customers) {
        try {
          customerData = await localDb.customers.get(resolvedId);
        } catch {
          // Fallback query by id
          const matches = await localDb.customers.where('id').equals(resolvedId).toArray();
          if (matches && matches.length > 0) customerData = matches[0];
        }
      }

      if (!customerData && db) {
        try {
          const docRef = doc(db, 'customers', resolvedId);
          const docSnap = await getDoc(docRef);
          if (docSnap.exists()) {
            customerData = { id: docSnap.id, ...docSnap.data() };
          }
        } catch (e) {
          console.warn('Firestore customer fetch warning:', e);
        }
      }

      // 2. Fetch Invoices (Dexie + Firestore)
      let rawInvoices = [];
      if (localDb?.invoices) {
        try {
          const localInvs = await localDb.invoices
            .where('customerId')
            .equals(resolvedId)
            .toArray();
          rawInvoices.push(...localInvs);
        } catch {
          const allInvs = await localDb.invoices.toArray();
          rawInvoices.push(...allInvs.filter(i => String(i.customerId) === String(resolvedId)));
        }
      }

      if (db) {
        try {
          const invQuery = query(
            collection(db, 'invoices'),
            where('uid', '==', activeUid)
          );
          const snap = await getDocs(invQuery);
          snap.forEach(docSnap => {
            const data = { id: docSnap.id, ...docSnap.data() };
            if (String(data.customerId) === String(resolvedId)) {
              rawInvoices.push(data);
            }
          });
        } catch (e) {
          console.warn('Firestore invoice fetch warning:', e);
        }
      }

      // Deduplicate Invoices by invoiceNo or unique ID
      const invoiceMap = new Map();
      rawInvoices.forEach(inv => {
        const invNo = String(inv.invoiceNo || inv.billNo || inv.invNo || inv.id || '').trim();
        if (!invNo) return;
        const status = String(inv.status || '').toUpperCase();
        if (status === 'CANCELLED' || status === 'VOID' || status === 'DRAFT' || inv.isCancelled || inv.isDraft) {
          return; // Ignore cancelled and draft bills
        }

        const key = invNo.toLowerCase();
        if (!invoiceMap.has(key)) {
          invoiceMap.set(key, inv);
        } else {
          // Keep newest record
          const existing = invoiceMap.get(key);
          const exTime = new Date(existing.updatedAt || existing.createdAt || 0).getTime();
          const curTime = new Date(inv.updatedAt || inv.createdAt || 0).getTime();
          if (curTime > exTime) invoiceMap.set(key, inv);
        }
      });
      const uniqueInvoices = Array.from(invoiceMap.values());

      // 3. Fetch Customer Payments (Dexie + Firestore)
      let rawPayments = [];
      if (localDb?.customer_payments) {
        try {
          const localPays = await localDb.customer_payments
            .where('customerId')
            .equals(resolvedId)
            .toArray();
          rawPayments.push(...localPays);
        } catch {
          const allP = await localDb.customer_payments.toArray();
          rawPayments.push(...allP.filter(p => String(p.customerId) === String(resolvedId)));
        }
      }

      if (db) {
        try {
          const payQuery = query(
            collection(db, 'customer_payments'),
            where('uid', '==', activeUid)
          );
          const snap = await getDocs(payQuery);
          snap.forEach(docSnap => {
            const data = { id: docSnap.id, ...docSnap.data() };
            if (String(data.customerId) === String(resolvedId)) {
              rawPayments.push(data);
            }
          });
        } catch (e) {
          console.warn('Firestore payments fetch warning:', e);
        }
      }

      // Deduplicate Payments by receiptNo or ID
      const paymentMap = new Map();
      rawPayments.forEach(pay => {
        const receiptNo = String(pay.receiptNo || pay.receiptNumber || pay.paymentNo || pay.id || '').trim();
        if (!receiptNo) return;
        const status = String(pay.status || '').toUpperCase();
        if (status === 'CANCELLED' || status === 'VOID' || pay.isCancelled) return;

        const key = receiptNo.toLowerCase();
        if (!paymentMap.has(key)) {
          paymentMap.set(key, pay);
        }
      });
      const uniquePayments = Array.from(paymentMap.values());

      // 4. Fetch Manual Debts / Loans (Dexie + Firestore)
      let rawDebts = [];
      if (localDb?.loans) {
        try {
          const localDebts = await localDb.loans
            .where('customerId')
            .equals(resolvedId)
            .toArray();
          rawDebts.push(...localDebts);
        } catch {
          const allD = await localDb.loans.toArray();
          rawDebts.push(...allD.filter(d => String(d.customerId) === String(resolvedId)));
        }
      }

      if (db) {
        try {
          const debtQuery = query(
            collection(db, 'loans'),
            where('uid', '==', activeUid)
          );
          const snap = await getDocs(debtQuery);
          snap.forEach(docSnap => {
            const data = { id: docSnap.id, ...docSnap.data() };
            if (String(data.customerId) === String(resolvedId)) {
              rawDebts.push(data);
            }
          });
        } catch (e) {
          console.warn('Firestore debts fetch warning:', e);
        }
      }

      // Deduplicate Debts
      const debtMap = new Map();
      rawDebts.forEach(debt => {
        const refNo = String(debt.loanNo || debt.debtNo || debt.referenceNo || debt.id || '').trim();
        if (!refNo) return;
        const status = String(debt.status || '').toUpperCase();
        if (status === 'CANCELLED' || status === 'VOID' || debt.isCancelled) return;

        const key = refNo.toLowerCase();
        if (!debtMap.has(key)) {
          debtMap.set(key, debt);
        }
      });
      const uniqueDebts = Array.from(debtMap.values());

      // Set State
      setCustomer(customerData || { id: resolvedId, name: 'පාරිභෝගිකයා', phone: '', currentBalance: 0, openingBalance: 0 });
      setInvoices(uniqueInvoices);
      setPayments(uniquePayments);
      setDebts(uniqueDebts);

    } catch (err) {
      console.error('Error loading customer details:', err);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [resolvedId, activeUid]);

  useEffect(() => {
    loadCustomerData();
  }, [loadCustomerData]);

  // Exact Mathematical Summary Calculation
  const summary = useMemo(() => {
    const openingBalance = Number(customer?.openingBalance ?? customer?.openingBal ?? 0);

    let totalInvoicedAmount = 0;
    let totalCounterPaidOnInvoices = 0;
    let netInvoiceDebtAdded = 0;

    invoices.forEach(inv => {
      const netAmount = Number(inv.netAmount ?? inv.grandTotal ?? inv.finalTotal ?? inv.totalAmount ?? inv.total ?? 0);
      const paidAmount = Number(inv.paidAmount ?? inv.cashPaid ?? inv.receivedAmount ?? inv.paid ?? 0);
      const effectivePaid = Math.min(netAmount, Math.max(0, paidAmount));
      const debtOnBill = Math.max(0, netAmount - effectivePaid);

      totalInvoicedAmount += netAmount;
      totalCounterPaidOnInvoices += effectivePaid;
      netInvoiceDebtAdded += debtOnBill;
    });

    let totalManualDebtsAdded = 0;
    debts.forEach(d => {
      totalManualDebtsAdded += Number(d.amount ?? d.debtAmount ?? d.loanAmount ?? 0);
    });

    let totalPaymentsReceived = 0;
    let totalDiscountsGiven = 0;
    payments.forEach(p => {
      totalPaymentsReceived += Number(p.amount ?? p.paidAmount ?? p.receivedAmount ?? 0);
      totalDiscountsGiven += Number(p.discount ?? p.discountAmount ?? 0);
    });

    // Precise Current Balance Equation
    const calculatedCurrentBalance =
      openingBalance +
      netInvoiceDebtAdded +
      totalManualDebtsAdded -
      totalPaymentsReceived -
      totalDiscountsGiven;

    return {
      openingBalance,
      totalInvoicedAmount,
      totalCounterPaidOnInvoices,
      netInvoiceDebtAdded,
      totalManualDebtsAdded,
      totalPaymentsReceived,
      totalDiscountsGiven,
      calculatedCurrentBalance,
      storedCurrentBalance: Number(customer?.currentBalance ?? 0),
      isBalanceMismatched: Math.abs(calculatedCurrentBalance - Number(customer?.currentBalance ?? 0)) > 0.01
    };
  }, [customer, invoices, payments, debts]);

  // Combined Sorted Ledger List (කාලානුක්‍රමික ගිණුම් ලෙජරය)
  const ledgerEntries = useMemo(() => {
    const rows = [];

    // 1. Invoices
    invoices.forEach(inv => {
      const netAmount = Number(inv.netAmount ?? inv.grandTotal ?? inv.finalTotal ?? inv.totalAmount ?? inv.total ?? 0);
      const paidAmount = Number(inv.paidAmount ?? inv.cashPaid ?? inv.receivedAmount ?? inv.paid ?? 0);
      const effectivePaid = Math.min(netAmount, Math.max(0, paidAmount));
      const debtEffect = netAmount - effectivePaid;

      rows.push({
        id: inv.id || inv.invoiceNo,
        type: 'INVOICE',
        title: `විකුණුම් බිල්පත #${inv.invoiceNo || inv.billNo || 'INV'}`,
        refNumber: inv.invoiceNo || inv.billNo || '-',
        date: new Date(inv.createdAt || inv.invoiceDate || inv.date || Date.now()),
        debit: netAmount,       // මුළු බිල (හර)
        credit: effectivePaid,  // කවුන්ටරයෙන් ගෙවූ මුදල (බැර)
        netEffect: debtEffect,  // ණයට එක්වන ශුද්ධ මුදල
        details: inv.items ? `${inv.items.length} භාණ්ඩ අයිතම` : (inv.note || 'POS බිල්පත'),
        raw: inv
      });
    });

    // 2. Payments Received (මුදල් ලබා ගැනීම්)
    payments.forEach(pay => {
      const amount = Number(pay.amount ?? pay.paidAmount ?? pay.receivedAmount ?? 0);
      const discount = Number(pay.discount ?? pay.discountAmount ?? 0);
      const totalCredit = amount + discount;

      rows.push({
        id: pay.id || pay.receiptNo,
        type: 'PAYMENT',
        title: `මුදල් පියවීම #${pay.receiptNo || 'REC'}`,
        refNumber: pay.receiptNo || '-',
        date: new Date(pay.createdAt || pay.paymentDate || pay.date || Date.now()),
        debit: 0,
        credit: totalCredit,
        netEffect: -totalCredit,
        details: `ගෙවීම: රු. ${amount.toFixed(2)}${discount > 0 ? ` (වට්ටම්: රු. ${discount.toFixed(2)})` : ''} [${pay.paymentMethod || 'CASH'}]`,
        raw: pay
      });
    });

    // 3. Manual Debts / Loans (අමතර ණය)
    debts.forEach(debt => {
      const amount = Number(debt.amount ?? debt.debtAmount ?? debt.loanAmount ?? 0);

      rows.push({
        id: debt.id || debt.loanNo,
        type: 'DEBT',
        title: `අමතර ණය එකතු කිරීම #${debt.loanNo || debt.debtNo || 'DEBT'}`,
        refNumber: debt.loanNo || debt.debtNo || '-',
        date: new Date(debt.createdAt || debt.debtDate || debt.date || Date.now()),
        debit: amount,
        credit: 0,
        netEffect: amount,
        details: debt.reason || debt.note || 'පැරණි ණය / අත්තිකාරම්',
        raw: debt
      });
    });

    // Sort chronologically ascending to calculate running balance
    rows.sort((a, b) => a.date.getTime() - b.date.getTime());

    // Calculate running balance starting from Opening Balance
    let runningBalance = summary.openingBalance;
    const computedRows = rows.map(row => {
      runningBalance += row.netEffect;
      return {
        ...row,
        runningBalance
      };
    });

    // Filter by Type & Search Term
    return computedRows
      .filter(row => {
        if (filterType !== 'ALL' && row.type !== filterType) return false;
        if (searchTerm) {
          const term = searchTerm.toLowerCase();
          const matchTitle = row.title.toLowerCase().includes(term);
          const matchRef = row.refNumber.toLowerCase().includes(term);
          const matchDetails = row.details.toLowerCase().includes(term);
          if (!matchTitle && !matchRef && !matchDetails) return false;
        }
        if (dateRange.from) {
          const fromDate = new Date(dateRange.from).setHours(0, 0, 0, 0);
          if (row.date.getTime() < fromDate) return false;
        }
        if (dateRange.to) {
          const toDate = new Date(dateRange.to).setHours(23, 59, 59, 999);
          if (row.date.getTime() > toDate) return false;
        }
        return true;
      })
      .reverse(); // Display latest first
  }, [invoices, payments, debts, summary.openingBalance, filterType, searchTerm, dateRange]);

  // 1-Click Reconcile & Balance Sync (ශේෂය නිවැරදි කර Sync කිරීම)
  const handleReconcileBalance = async () => {
    if (!resolvedId) return;
    setRefreshing(true);
    setSyncSuccess(false);

    try {
      const accurateBalance = summary.calculatedCurrentBalance;

      // Update Dexie
      if (localDb?.customers) {
        await localDb.customers.update(resolvedId, {
          currentBalance: accurateBalance,
          updatedAt: new Date().toISOString()
        });
      }

      // Update Firestore
      if (db) {
        const custRef = doc(db, 'customers', resolvedId);
        await updateDoc(custRef, {
          currentBalance: accurateBalance,
          updatedAt: serverTimestamp()
        });
      }

      // Update local state
      setCustomer(prev => ({
        ...prev,
        currentBalance: accurateBalance
      }));

      setSyncSuccess(true);
      setTimeout(() => setSyncSuccess(false), 4000);
    } catch (err) {
      console.error('Balance Reconcile Error:', err);
      alert('ශේෂය Sync කිරීමේදී දෝෂයක් සිදුවිය: ' + err.message);
    } finally {
      setRefreshing(false);
    }
  };

  // Submit Payment Received (මුදල් ලබා ගැනීම)
  const handlePaymentSubmit = async e => {
    e.preventDefault();
    const amount = parseFloat(paymentForm.amount);
    const discount = parseFloat(paymentForm.discount || 0);

    if (isNaN(amount) || amount <= 0) {
      alert('කරුණාකර වලංගු ගෙවීම් මුදලක් ඇතුළත් කරන්න.');
      return;
    }

    setActionLoading(true);
    try {
      const receiptNo = paymentForm.receiptNo.trim() || `REC-${Date.now().toString().slice(-6)}`;
      const timestamp = new Date().toISOString();
      const totalReduction = amount + discount;
      const newCustomerBalance = (customer?.currentBalance || summary.calculatedCurrentBalance) - totalReduction;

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
          updatedAt: timestamp
        });
      }

      // 2. Save to Firestore
      if (db) {
        try {
          await addDoc(collection(db, 'customer_payments'), {
            ...paymentRecord,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });

          const custRef = doc(db, 'customers', resolvedId);
          await updateDoc(custRef, {
            currentBalance: newCustomerBalance,
            updatedAt: serverTimestamp()
          });
        } catch (fErr) {
          console.warn('Firestore payment sync deferred to offline queue:', fErr);
        }
      }

      // Close modal & reset
      setPaymentModalOpen(false);
      setPaymentForm({
        amount: '',
        discount: '',
        paymentMethod: 'CASH',
        note: '',
        receiptNo: ''
      });

      // Prepare Print Slip
      setPrintData({
        type: 'PAYMENT_RECEIPT',
        receiptNo,
        customerName: customer?.name || 'පාරිභෝගිකයා',
        customerPhone: customer?.phone || '',
        paidAmount: amount,
        discount,
        totalCredit: totalReduction,
        paymentMethod: paymentForm.paymentMethod,
        previousBalance: summary.calculatedCurrentBalance,
        newBalance: newCustomerBalance,
        date: timestamp,
        note: paymentForm.note
      });

      // Reload
      await loadCustomerData(true);
    } catch (err) {
      console.error('Payment Error:', err);
      alert('ගෙවීම සටහන් කිරීමේදී දෝෂයක් සිදුවිය: ' + err.message);
    } finally {
      setActionLoading(false);
    }
  };

  // Submit Manual Debt Addition (අමතර ණය එකතු කිරීම)
  const handleDebtSubmit = async e => {
    e.preventDefault();
    const amount = parseFloat(debtForm.amount);

    if (isNaN(amount) || amount <= 0) {
      alert('කරුණාකර වලංගු ණය මුදලක් ඇතුළත් කරන්න.');
      return;
    }

    setActionLoading(true);
    try {
      const loanNo = debtForm.referenceNo.trim() || `LN-${Date.now().toString().slice(-6)}`;
      const timestamp = new Date().toISOString();
      const newCustomerBalance = (customer?.currentBalance || summary.calculatedCurrentBalance) + amount;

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
          updatedAt: timestamp
        });
      }

      // 2. Save to Firestore
      if (db) {
        try {
          await addDoc(collection(db, 'loans'), {
            ...debtRecord,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });

          const custRef = doc(db, 'customers', resolvedId);
          await updateDoc(custRef, {
            currentBalance: newCustomerBalance,
            updatedAt: serverTimestamp()
          });
        } catch (fErr) {
          console.warn('Firestore loan sync deferred:', fErr);
        }
      }

      setDebtModalOpen(false);
      setDebtForm({ amount: '', reason: '', referenceNo: '' });

      // Prepare Print Slip
      setPrintData({
        type: 'LOAN_SLIP',
        receiptNo: loanNo,
        customerName: customer?.name || 'පාරිභෝගිකයා',
        customerPhone: customer?.phone || '',
        amount,
        previousBalance: summary.calculatedCurrentBalance,
        newBalance: newCustomerBalance,
        date: timestamp,
        reason: debtForm.reason
      });

      await loadCustomerData(true);
    } catch (err) {
      console.error('Debt Add Error:', err);
      alert('ණය එකතු කිරීමේදී දෝෂයක් සිදුවිය: ' + err.message);
    } finally {
      setActionLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[70vh] gap-3 text-slate-600">
        <Loader2 className="w-10 h-10 animate-spin text-emerald-600" />
        <p className="text-sm font-semibold tracking-wide">පාරිභෝගික ගිණුම් විස්තර සහ ගනුදෙනු ලෙජරය පූරණය වෙමින් පවතී...</p>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-6">
      {/* Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 bg-white p-5 rounded-2xl shadow-sm border border-slate-200">
        <div className="flex items-center gap-4">
          <button
            onClick={() => router.push('/customers')}
            className="p-2.5 rounded-xl hover:bg-slate-100 text-slate-600 transition-colors border border-slate-200"
            title="පාරිභෝගික ලැයිස්තුවට ආපසු යන්න"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold text-slate-800">{customer?.name || 'පාරිභෝගික ගිණුම් විස්තර'}</h1>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800 border border-emerald-200">
                සක්‍රීය ගිණුම
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-4 mt-1 text-sm text-slate-500">
              {customer?.phone && (
                <span className="flex items-center gap-1.5">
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
            className="flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            යාවත්කාලීන කරන්න
          </button>

          <button
            onClick={() => setDebtModalOpen(true)}
            className="flex items-center gap-2 px-4 py-2 text-sm font-semibold text-amber-800 bg-amber-100 hover:bg-amber-200 rounded-xl transition-all border border-amber-300"
          >
            <PlusCircle className="w-4 h-4" />
            ණය එකතු කිරීම
          </button>

          <button
            onClick={() => setPaymentModalOpen(true)}
            className="flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl shadow-sm hover:shadow transition-all"
          >
            <DollarSign className="w-4 h-4" />
            මුදල් ලබා ගැනීම (පියවීම)
          </button>
        </div>
      </div>

      {/* Balance Reconciliation Alert Banner if mismatch exists */}
      {summary.isBalanceMismatched && (
        <div className="bg-amber-50 border-l-4 border-amber-500 p-4 rounded-xl flex items-center justify-between shadow-sm">
          <div className="flex items-center gap-3">
            <AlertCircle className="w-6 h-6 text-amber-600 flex-shrink-0" />
            <div>
              <p className="text-sm font-bold text-amber-900">
                ගිණුමේ ගබඩා කළ ශේෂය සහ සැබෑ බිල්පත් ගනුදෙනු ශේෂය අතර වෙනසක් පවතී.
              </p>
              <p className="text-xs text-amber-700 mt-0.5">
                ගබඩා කළ ශේෂය: <span className="font-semibold">රු. {summary.storedCurrentBalance.toFixed(2)}</span> |
                සැබෑ ගනුදෙනු එකතුව: <span className="font-semibold text-emerald-800">රු. {summary.calculatedCurrentBalance.toFixed(2)}</span>
              </p>
            </div>
          </div>
          <button
            onClick={handleReconcileBalance}
            disabled={refreshing}
            className="flex items-center gap-2 px-4 py-2 text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-xl transition-all shadow-sm"
          >
            <ShieldCheck className="w-4 h-4" />
            🔄 ශේෂය නිවැරදි කර Sync කරන්න
          </button>
        </div>
      )}

      {syncSuccess && (
        <div className="bg-emerald-50 border border-emerald-300 p-3.5 rounded-xl flex items-center gap-2 text-emerald-800 text-sm font-medium animate-fade-in">
          <CheckCircle2 className="w-5 h-5 text-emerald-600" />
          පාරිභෝගික ණය ශේෂය සාර්ථකව නිරවුල් කර (Reconciled & Synced) යාවත්කාලීන කරන ලදී!
        </div>
      )}

      {/* Financial Summary KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Card 1: Accurate Current Debt Balance */}
        <div className="bg-gradient-to-br from-red-50 to-rose-100/80 p-5 rounded-2xl border border-rose-200 shadow-sm relative overflow-hidden">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold tracking-wider uppercase text-rose-800">වත්මන් ණය ශේෂය</span>
            <Wallet className="w-5 h-5 text-rose-600" />
          </div>
          <div className="mt-3 text-2xl lg:text-3xl font-extrabold text-rose-950">
            රු. {summary.calculatedCurrentBalance.toFixed(2)}
          </div>
          <div className="mt-2 text-xs text-rose-700 font-medium flex items-center gap-1">
            {summary.calculatedCurrentBalance > 0 ? 'පාරිභෝගිකයාගෙන් ලැබිය යුතු මුදල' : 'ගෙවීමට ණයක් නොමැත'}
          </div>
        </div>

        {/* Card 2: Total Invoices and Net Debt */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold tracking-wider uppercase text-slate-500">මුළු විකුණුම් බිල්පත් ({invoices.length})</span>
            <Receipt className="w-5 h-5 text-blue-600" />
          </div>
          <div className="mt-3 text-xl font-bold text-slate-800">
            රු. {summary.totalInvoicedAmount.toFixed(2)}
          </div>
          <div className="mt-1.5 text-xs text-slate-500">
            කවුන්ටරයෙන් ගෙවූ: <span className="font-semibold text-emerald-700">රු. {summary.totalCounterPaidOnInvoices.toFixed(2)}</span>
          </div>
        </div>

        {/* Card 3: Payments & Discounts */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold tracking-wider uppercase text-slate-500">ලබාගත් මුදල් පියවීම් ({payments.length})</span>
            <DollarSign className="w-5 h-5 text-emerald-600" />
          </div>
          <div className="mt-3 text-xl font-bold text-emerald-700">
            රු. {summary.totalPaymentsReceived.toFixed(2)}
          </div>
          <div className="mt-1.5 text-xs text-slate-500">
            ලබාදුන් වට්ටම්: <span className="font-semibold text-amber-700">රු. {summary.totalDiscountsGiven.toFixed(2)}</span>
          </div>
        </div>

        {/* Card 4: Opening Balance & Manual Debts */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold tracking-wider uppercase text-slate-500">ආරම්භක / අමතර ණය</span>
            <Clock className="w-5 h-5 text-amber-600" />
          </div>
          <div className="mt-3 text-xl font-bold text-slate-800">
            රු. {(summary.openingBalance + summary.totalManualDebtsAdded).toFixed(2)}
          </div>
          <div className="mt-1.5 text-xs text-slate-500">
            ආරම්භක: රු. {summary.openingBalance.toFixed(2)} | අමතර: රු. {summary.totalManualDebtsAdded.toFixed(2)}
          </div>
        </div>
      </div>

      {/* Ledger Table & Filters Section */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        {/* Table Controls */}
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                placeholder="බිල්පත් / රිසිට්පත් අංක සොයන්න..."
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                className="pl-9 pr-3 py-1.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 w-60"
              />
            </div>

            {/* Filter by Type */}
            <select
              value={filterType}
              onChange={e => setFilterType(e.target.value)}
              className="py-1.5 px-3 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 text-slate-700"
            >
              <option value="ALL">සියලු ගනුදෙනු (All)</option>
              <option value="INVOICE">බිල්පත් පමණක් (Invoices)</option>
              <option value="PAYMENT">මුදල් ලබා ගැනීම් (Payments)</option>
              <option value="DEBT">ණය එකතු කිරීම් (Debts)</option>
            </select>
          </div>

          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            ගනුදෙනු සටහන් {ledgerEntries.length} ක් සොයාගන්නා ලදී
          </div>
        </div>

        {/* Ledger Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="bg-slate-100 text-slate-700 font-bold border-b border-slate-200 text-xs uppercase tracking-wider">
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
                <tr className="bg-amber-50/40 text-amber-950 font-medium">
                  <td className="py-3 px-4 text-xs text-slate-500">-</td>
                  <td className="py-3 px-4 flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-amber-600" />
                    ආරම්භක ණය ශේෂය (Opening Balance)
                  </td>
                  <td className="py-3 px-4 text-xs text-slate-500">INITIAL</td>
                  <td className="py-3 px-4 text-right font-bold text-amber-800">
                    රු. {summary.openingBalance.toFixed(2)}
                  </td>
                  <td className="py-3 px-4 text-right text-slate-400">-</td>
                  <td className="py-3 px-4 text-right font-extrabold text-amber-900">
                    රු. {summary.openingBalance.toFixed(2)}
                  </td>
                </tr>
              )}

              {ledgerEntries.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-400">
                    කිසිදු ගනුදෙනු සටහනක් හමු නොවීය.
                  </td>
                </tr>
              ) : (
                ledgerEntries.map((row, idx) => (
                  <tr key={`${row.id}_${idx}`} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 px-4 text-xs text-slate-600 whitespace-nowrap">
                      {row.date.toLocaleDateString('si-LK')} <span className="text-slate-400 font-mono">{row.date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-800 flex items-center gap-1.5">
                        {row.type === 'INVOICE' && <Receipt className="w-4 h-4 text-blue-600 flex-shrink-0" />}
                        {row.type === 'PAYMENT' && <DollarSign className="w-4 h-4 text-emerald-600 flex-shrink-0" />}
                        {row.type === 'DEBT' && <PlusCircle className="w-4 h-4 text-amber-600 flex-shrink-0" />}
                        <span>{row.title}</span>
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5">{row.details}</div>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-600">{row.refNumber}</td>
                    <td className="py-3 px-4 text-right font-bold text-rose-700">
                      {row.debit > 0 ? `රු. ${row.debit.toFixed(2)}` : '-'}
                    </td>
                    <td className="py-3 px-4 text-right font-bold text-emerald-700">
                      {row.credit > 0 ? `රු. ${row.credit.toFixed(2)}` : '-'}
                    </td>
                    <td className="py-3 px-4 text-right font-extrabold text-slate-900">
                      රු. {row.runningBalance.toFixed(2)}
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
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 animate-scale-up">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2">
                <DollarSign className="w-5 h-5 text-emerald-600" />
                ණය මුදල් ලබා ගැනීම (Payment)
              </h3>
              <button
                onClick={() => setPaymentModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handlePaymentSubmit} className="mt-4 space-y-4">
              <div className="bg-emerald-50 p-3 rounded-xl border border-emerald-200 flex justify-between items-center text-xs text-emerald-900 font-medium">
                <span>වත්මන් ණය ශේෂය:</span>
                <span className="text-sm font-extrabold text-emerald-950">
                  රු. {summary.calculatedCurrentBalance.toFixed(2)}
                </span>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  ලබාගත් මුදල (Amount) <span className="text-rose-500">*</span>
                </label>
                <input
                  type="number"
                  step="0.01"
                  required
                  placeholder="0.00"
                  value={paymentForm.amount}
                  onChange={e => setPaymentForm(p => ({ ...p, amount: e.target.value }))}
                  className="w-full px-3.5 py-2.5 text-base font-bold bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  ලබාදුන් වට්ටම් මුදල (Discount / Settlement)
                </label>
                <input
                  type="number"
                  step="0.01"
                  placeholder="0.00"
                  value={paymentForm.discount}
                  onChange={e => setPaymentForm(p => ({ ...p, discount: e.target.value }))}
                  className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">ගෙවීම් ක්‍රමය</label>
                  <select
                    value={paymentForm.paymentMethod}
                    onChange={e => setPaymentForm(p => ({ ...p, paymentMethod: e.target.value }))}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                  >
                    <option value="CASH">මුදල් (CASH)</option>
                    <option value="BANK_TRANSFER">බැංකු හුවමාරු (BANK)</option>
                    <option value="CHEQUE">චෙක්පත් (CHEQUE)</option>
                    <option value="CARD">කාඩ්පත් (CARD)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">රිසිට්පත් අංකය</label>
                  <input
                    type="text"
                    placeholder="Auto Generated"
                    value={paymentForm.receiptNo}
                    onChange={e => setPaymentForm(p => ({ ...p, receiptNo: e.target.value }))}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">සටහන (Note)</label>
                <input
                  type="text"
                  placeholder="විකල්ප සටහනක්..."
                  value={paymentForm.note}
                  onChange={e => setPaymentForm(p => ({ ...p, note: e.target.value }))}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setPaymentModalOpen(false)}
                  className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-xl font-medium"
                >
                  අවලංගු කරන්න
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="flex items-center gap-2 px-5 py-2 text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl shadow transition-all disabled:opacity-50"
                >
                  {actionLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                  ගෙවීම සටහන් කර රිසිට්පත මුද්‍රණය
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Manual Debt Addition Modal */}
      {debtModalOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 animate-scale-up">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2">
                <PlusCircle className="w-5 h-5 text-amber-600" />
                අමතර ණය එකතු කිරීම (Add Debt)
              </h3>
              <button
                onClick={() => setDebtModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleDebtSubmit} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  ණය මුදල (Amount) <span className="text-rose-500">*</span>
                </label>
                <input
                  type="number"
                  step="0.01"
                  required
                  placeholder="0.00"
                  value={debtForm.amount}
                  onChange={e => setDebtForm(d => ({ ...d, amount: e.target.value }))}
                  className="w-full px-3.5 py-2.5 text-base font-bold bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">හේතුව / විස්තරය</label>
                <input
                  type="text"
                  placeholder="උදා: පැරණි ණය / අත්තිකාරම් මුදලක් ලබාගැනීම"
                  value={debtForm.reason}
                  onChange={e => setDebtForm(d => ({ ...d, reason: e.target.value }))}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">යොමු අංකය (Ref / Slip No)</label>
                <input
                  type="text"
                  placeholder="Auto Generated"
                  value={debtForm.referenceNo}
                  onChange={e => setDebtForm(d => ({ ...d, referenceNo: e.target.value }))}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setDebtModalOpen(false)}
                  className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-xl font-medium"
                >
                  අවලංගු කරන්න
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="flex items-center gap-2 px-5 py-2 text-sm font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-xl shadow transition-all disabled:opacity-50"
                >
                  {actionLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <PlusCircle className="w-4 h-4" />}
                  ණය එකතු කරන්න
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Invoice Output Manager Integration for Printing Payment & Loan Slips */}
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