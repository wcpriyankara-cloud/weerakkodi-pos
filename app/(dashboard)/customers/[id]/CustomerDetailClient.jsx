'use client';

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useUserAuth } from '@/context/UserContext';
import { localDb, ensureDbOpen } from '@/lib/localDb';
import { db, storage } from '@/lib/firebase';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  query,
  where,
  arrayUnion,
  serverTimestamp,
  Timestamp
} from 'firebase/firestore';
import {
  ArrowLeft,
  Phone,
  Mail,
  MapPin,
  Calendar,
  CreditCard,
  PlusCircle,
  MinusCircle,
  FileText,
  DollarSign,
  AlertCircle,
  Clock,
  Printer,
  Search,
  Filter,
  CheckCircle2,
  RefreshCw,
  Camera,
  User,
  ExternalLink,
  Receipt,
  TrendingDown,
  TrendingUp,
  Tag
} from 'lucide-react';
import InvoiceOutputManager from '@/components/InvoiceOutputManager';

// Helpers for multi-tenant and safe conversions
const getCleanUid = (user) => {
  return String(
    user?.activeUid ||
    user?.businessUid ||
    user?.tenantId ||
    user?.uid ||
    ''
  ).trim();
};

const safeNum = (v) => {
  const n = parseFloat(v);
  return isNaN(n) ? 0 : n;
};

// Safe formatting for Currency (LKR)
const formatLKR = (amount) => {
  return `Rs. ${safeNum(amount).toLocaleString('en-LK', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
};

// Robust Date-Time extractor handling Firestore Timestamp, ISO, and standard dates
const parseRecordDateTime = (rec) => {
  try {
    let jsDate = null;

    if (rec?.createdAt) {
      if (typeof rec.createdAt.toDate === 'function') {
        jsDate = rec.createdAt.toDate();
      } else if (rec.createdAt.seconds) {
        jsDate = new Date(rec.createdAt.seconds * 1000);
      } else if (typeof rec.createdAt === 'string' || typeof rec.createdAt === 'number') {
        jsDate = new Date(rec.createdAt);
      }
    } else if (rec?.timestamp) {
      jsDate = new Date(Number(rec.timestamp));
    } else if (rec?.date) {
      if (rec?.time) {
        jsDate = new Date(`${rec.date}T${rec.time}`);
      } else {
        jsDate = new Date(rec.date);
      }
    }

    if (!jsDate || isNaN(jsDate.getTime())) {
      jsDate = new Date();
    }

    const year = jsDate.getFullYear();
    const month = String(jsDate.getMonth() + 1).padStart(2, '0');
    const day = String(jsDate.getDate()).padStart(2, '0');
    const dateFormatted = `${year}-${month}-${day}`;

    let hours = jsDate.getHours();
    const minutes = String(jsDate.getMinutes()).padStart(2, '0');
    const ampm = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12;
    hours = hours ? hours : 12; // 0 becomes 12
    const timeFormatted = `${String(hours).padStart(2, '0')}:${minutes} ${ampm}`;

    return {
      date: rec?.date || dateFormatted,
      time: timeFormatted,
      rawDate: jsDate,
      sortVal: jsDate.getTime()
    };
  } catch (e) {
    return {
      date: rec?.date || 'N/A',
      time: rec?.time || 'N/A',
      rawDate: new Date(),
      sortVal: 0
    };
  }
};

export default function CustomerDetailClient({ customerId: propId, initialCustomer = null, onClose = null }) {
  const router = useRouter();
  const { user } = useUserAuth();
  const cleanUid = getCleanUid(user);

  const [targetId, setTargetId] = useState(propId || initialCustomer?.id || initialCustomer?.customerId || '');
  const [customer, setCustomer] = useState(initialCustomer || null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('ledger'); // 'ledger' | 'invoices'

  // Transactions / Ledger State
  const [customerLogs, setCustomerLogs] = useState([]);
  const [customerInvoices, setCustomerInvoices] = useState([]);
  const [logFilter, setLogFilter] = useState('ALL'); // 'ALL' | 'PAYMENT' | 'DEBT'
  const [searchQuery, setSearchQuery] = useState('');

  // Modals
  const [actionModal, setActionModal] = useState(null); // 'RECEIVE_PAYMENT' | 'ADD_DEBT'
  const [actionAmount, setActionAmount] = useState('');
  const [actionNote, setActionNote] = useState('');
  const [actionMethod, setActionMethod] = useState('Cash');
  const [actionSubmitting, setActionSubmitting] = useState(false);

  // Print Slip State
  const [selectedPrintInvoice, setSelectedPrintInvoice] = useState(null);

  // Photo Upload
  const fileInputRef = useRef(null);
  const [photoUploading, setPhotoUploading] = useState(false);

  // Current Balance Calculation
  const currentBalance = useMemo(() => {
    return safeNum(
      customer?.currentBalance ??
      customer?.balance ??
      customer?.dueAmount ??
      customer?.debtBalance ??
      0
    );
  }, [customer]);

  // Load Customer & History across Dexie & Firestore
  const loadCustomerData = useCallback(async () => {
    const activeCusId = String(targetId || propId || customer?.id || '').trim();
    if (!activeCusId) {
      setLoading(false);
      return;
    }

    try {
      await ensureDbOpen();
      let matchedCust = customer;

      // 1. Fetch Customer from Dexie
      if (localDb && localDb.customers) {
        try {
          const fromDexie = await localDb.customers.get(activeCusId);
          if (fromDexie) {
            matchedCust = { ...matchedCust, ...fromDexie };
          }
        } catch (e) {
          console.warn('Dexie customer fetch error:', e);
        }
      }

      // 2. Fetch Customer from Firestore
      if (db) {
        try {
          const custDocRef = doc(db, 'customers', activeCusId);
          const custSnap = await getDoc(custDocRef);
          if (custSnap.exists()) {
            matchedCust = { ...matchedCust, id: custSnap.id, ...custSnap.data() };
          }
        } catch (e) {
          console.warn('Firestore customer fetch error:', e);
        }
      }

      if (matchedCust) {
        setCustomer(matchedCust);
      }

      // Set of target IDs for flexible matching
      const targetIds = new Set([
        activeCusId,
        String(matchedCust?.id || ''),
        String(matchedCust?.customerId || ''),
        String(matchedCust?.firestoreId || ''),
        String(matchedCust?._id || '')
      ].filter(Boolean));

      // 3. Collect Ledger Entries from ALL possible tables/collections
      const collectedLogs = new Map();

      // a) Embedded ledger in customer record
      if (Array.isArray(matchedCust?.ledger)) {
        matchedCust.ledger.forEach(item => {
          if (item && item.id) {
            collectedLogs.set(String(item.id), item);
          }
        });
      }

      // b) Scan Dexie: customer_transactions, transactions, loans, payments
      if (localDb) {
        const dexieTables = ['customer_transactions', 'transactions', 'loans', 'payments', 'customer_ledger'];
        for (const tbl of dexieTables) {
          if (localDb[tbl]) {
            try {
              const records = await localDb[tbl].toArray();
              records.forEach(rec => {
                const recCustId = String(rec.customerId || rec.customer_id || rec.cusId || rec.customer?.id || '');
                if (targetIds.has(recCustId)) {
                  const key = String(rec.id || `local_${tbl}_${rec.timestamp || Date.now()}`);
                  if (!collectedLogs.has(key)) {
                    collectedLogs.set(key, rec);
                  }
                }
              });
            } catch (err) {
              console.warn(`Dexie scan error in ${tbl}:`, err);
            }
          }
        }
      }

      // c) Query Firestore collections (Single field query to prevent Firestore missing composite index error)
      if (db) {
        const firestoreCollections = ['customer_transactions', 'transactions', 'loans', 'customer_ledger'];
        for (const colName of firestoreCollections) {
          for (const cId of Array.from(targetIds)) {
            try {
              const q = query(collection(db, colName), where('customerId', '==', cId));
              const snap = await getDocs(q);
              snap.forEach(docSnap => {
                const data = docSnap.data();
                const key = String(data.id || docSnap.id);
                if (!collectedLogs.has(key)) {
                  collectedLogs.set(key, { ...data, id: key });
                }
              });
            } catch (err) {
              // Ignore single collection error, continue next
            }
          }
        }

        // Also check subcollection: customers/{id}/transactions
        for (const cId of Array.from(targetIds)) {
          try {
            const subQ = collection(db, 'customers', cId, 'transactions');
            const subSnap = await getDocs(subQ);
            subSnap.forEach(docSnap => {
              const data = docSnap.data();
              const key = String(data.id || docSnap.id);
              if (!collectedLogs.has(key)) {
                collectedLogs.set(key, { ...data, id: key });
              }
            });
          } catch (e) {
            // subcollection might not exist
          }
        }
      }

      // Parse and normalize all collected logs
      const normalizedLogs = Array.from(collectedLogs.values()).map(rec => {
        const typeStr = String(rec.type || rec.transactionType || rec.txnType || '').toLowerCase();
        const isPay = typeStr.includes('pay') || typeStr.includes('receive') || typeStr.includes('settle') || typeStr === 'in';
        const isDebt = typeStr.includes('debt') || typeStr.includes('credit') || typeStr.includes('loan') || typeStr.includes('add') || typeStr === 'out';

        const dt = parseRecordDateTime(rec);
        const amount = safeNum(rec.amount || rec.total || rec.paid || rec.value || 0);
        const balanceAfter = safeNum(
          rec.newCustomerBalance ??
          rec.balanceAfter ??
          rec.resultingBalance ??
          rec.newBalance ??
          rec.currentBalance ??
          rec.balance ??
          0
        );

        return {
          id: rec.id || `ctxn_${dt.sortVal}`,
          type: isPay ? 'payment' : (isDebt ? 'debt' : (typeStr || 'payment')),
          isPayment: isPay,
          isDebt: isDebt,
          amount: amount,
          balanceAfter: balanceAfter,
          newCustomerBalance: balanceAfter,
          date: dt.date,
          time: dt.time,
          sortVal: dt.sortVal,
          note: rec.note || rec.description || rec.remarks || rec.reason || (isPay ? 'මුදල් ලබාගැනීම' : 'ණය එකතු කිරීම'),
          method: rec.method || rec.paymentMethod || 'Cash',
          createdBy: rec.createdBy || rec.userName || rec.cashier || 'Admin',
          source: rec.source || 'manual',
          raw: rec
        };
      });

      // Sort descending by time
      normalizedLogs.sort((a, b) => b.sortVal - a.sortVal);
      setCustomerLogs(normalizedLogs);

      // 4. Fetch Customer Invoices / Bills
      const collectedInvoices = new Map();
      if (localDb && localDb.invoices) {
        try {
          const allInvs = await localDb.invoices.toArray();
          allInvs.forEach(inv => {
            const invCusId = String(inv.customerId || inv.customer_id || inv.cusId || inv.customer?.id || '');
            if (targetIds.has(invCusId)) {
              collectedInvoices.set(String(inv.id || inv.invoiceNumber), inv);
            }
          });
        } catch (e) {
          console.warn('Dexie invoices fetch error:', e);
        }
      }

      const invList = Array.from(collectedInvoices.values()).map(inv => {
        const dt = parseRecordDateTime(inv);
        return {
          ...inv,
          sortVal: dt.sortVal,
          displayDate: dt.date,
          displayTime: dt.time
        };
      });
      invList.sort((a, b) => b.sortVal - a.sortVal);
      setCustomerInvoices(invList);

    } catch (error) {
      console.error('Error loading customer details:', error);
    } finally {
      setLoading(false);
    }
  }, [targetId, propId, customer]);

  useEffect(() => {
    loadCustomerData();
  }, [targetId]);

  // Handle Photo Upload
  const handlePhotoUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      setPhotoUploading(true);
      const reader = new FileReader();
      reader.onload = async (event) => {
        const img = new Image();
        img.src = event.target.result;
        img.onload = async () => {
          const canvas = document.createElement('canvas');
          const maxDim = 320;
          let w = img.width;
          let h = img.height;
          if (w > h && w > maxDim) {
            h = Math.round((h * maxDim) / w);
            w = maxDim;
          } else if (h > maxDim) {
            w = Math.round((w * maxDim) / h);
            h = maxDim;
          }
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          const base64Photo = canvas.toDataURL('image/jpeg', 0.8);

          // Update Customer State & Database
          const updated = { ...customer, photoURL: base64Photo, avatar: base64Photo, updatedAt: new Date().toISOString() };
          setCustomer(updated);

          if (localDb && localDb.customers) {
            await localDb.customers.put(updated);
          }
          if (db && customer?.id) {
            await updateDoc(doc(db, 'customers', customer.id), { photoURL: base64Photo });
          }
          setPhotoUploading(false);
        };
      };
      reader.readAsDataURL(file);
    } catch (err) {
      console.error('Photo upload failed:', err);
      setPhotoUploading(false);
    }
  };

  // Safe Dexie Saver helper
  const safeDexiePut = async (tableName, record) => {
    try {
      if (localDb && localDb[tableName]) {
        try {
          await localDb[tableName].put(record);
        } catch (err) {
          const { id, ...rest } = record;
          await localDb[tableName].add(rest);
        }
      }
    } catch (e) {
      console.warn(`Could not save to localDb.${tableName}:`, e);
    }
  };

  // Handle Action Submit (Receive Payment / Add Debt)
  const handleActionSubmit = async (autoPrint = false) => {
    const amount = safeNum(actionAmount);
    if (amount <= 0) {
      alert('කරුණාකර වලංගු මුදලක් ඇතුළත් කරන්න (Please enter a valid amount).');
      return;
    }

    const isPayment = actionModal === 'RECEIVE_PAYMENT';
    const oldBal = currentBalance;
    const newBal = isPayment ? Math.max(0, oldBal - amount) : (oldBal + amount);

    setActionSubmitting(true);

    try {
      const now = new Date();
      const dateStr = now.toISOString().split('T')[0];
      const hours = String(now.getHours()).padStart(2, '0');
      const mins = String(now.getMinutes()).padStart(2, '0');
      const timeStr = `${hours}:${mins}`;
      const txnId = `ctxn_${Date.now()}`;

      const activeCusId = String(customer?.id || targetId || propId || '').trim();
      const defaultNote = isPayment ? 'මුදල් ලබාගැනීම' : 'ණය එකතු කිරීම';
      const finalNote = (actionNote || '').trim() || defaultNote;

      // Exact schema matching the Firestore database structure
      const newTxnRecord = {
        id: txnId,
        customerId: activeCusId,
        customerName: customer?.name || 'Customer',
        amount: amount,
        type: isPayment ? 'payment' : 'debt',
        date: dateStr,
        time: timeStr,
        timestamp: Date.now(),
        newCustomerBalance: newBal,
        balanceAfter: newBal,
        note: finalNote,
        method: actionMethod,
        source: 'manual',
        synced: 1,
        uid: cleanUid,
        userId: cleanUid,
        createdBy: user?.email || cleanUid || 'Cashier',
        createdAt: Timestamp.now()
      };

      // 1. Save to Local Dexie tables
      await safeDexiePut('customer_transactions', newTxnRecord);
      await safeDexiePut('transactions', newTxnRecord);

      // 2. Update Customer Record in Dexie
      const updatedCust = {
        ...customer,
        id: activeCusId,
        currentBalance: newBal,
        balance: newBal,
        dueAmount: newBal,
        ledger: [newTxnRecord, ...(customer?.ledger || [])],
        updatedAt: now.toISOString()
      };
      await safeDexiePut('customers', updatedCust);

      // 3. Save to Firestore (Dual write for maximum resilience)
      if (db) {
        try {
          // Write to top-level customer_transactions
          await setDoc(doc(db, 'customer_transactions', txnId), {
            ...newTxnRecord,
            createdAt: serverTimestamp()
          });

          // Write to top-level transactions
          await setDoc(doc(db, 'transactions', txnId), {
            ...newTxnRecord,
            createdAt: serverTimestamp()
          });

          // Update Customer Document in Firestore
          if (activeCusId) {
            await updateDoc(doc(db, 'customers', activeCusId), {
              currentBalance: newBal,
              balance: newBal,
              dueAmount: newBal,
              ledger: arrayUnion(newTxnRecord),
              updatedAt: serverTimestamp()
            });

            // Write to subcollection customers/{id}/transactions
            await setDoc(doc(db, 'customers', activeCusId, 'transactions', txnId), {
              ...newTxnRecord,
              createdAt: serverTimestamp()
            });
          }
        } catch (fErr) {
          console.warn('Firestore sync background notice:', fErr);
        }
      }

      // 4. Update UI State Instantly
      const parsedDt = parseRecordDateTime(newTxnRecord);
      const normalizedEntry = {
        id: txnId,
        type: isPayment ? 'payment' : 'debt',
        isPayment: isPayment,
        isDebt: !isPayment,
        amount: amount,
        balanceAfter: newBal,
        newCustomerBalance: newBal,
        date: parsedDt.date,
        time: parsedDt.time,
        sortVal: parsedDt.sortVal,
        note: finalNote,
        method: actionMethod,
        createdBy: user?.email || 'Admin',
        source: 'manual',
        raw: newTxnRecord
      };

      setCustomer(updatedCust);
      setCustomerLogs(prev => [normalizedEntry, ...prev]);

      // Reset Modal
      setActionModal(null);
      setActionAmount('');
      setActionNote('');
      setActionSubmitting(false);

      // 5. Open Print Slip if requested
      if (autoPrint) {
        handlePrintSlip(normalizedEntry);
      }

    } catch (err) {
      console.error('Error saving transaction:', err);
      alert('ගනුදෙනුව සුරැකීමේදී දෝෂයක් සිදුවිය: ' + err.message);
      setActionSubmitting(false);
    }
  };

  // Trigger Print Slip for any ledger entry
  const handlePrintSlip = (log) => {
    const isPay = log.isPayment || log.type === 'payment';
    const oldBalance = isPay
      ? (log.balanceAfter + log.amount)
      : (log.balanceAfter - log.amount);

    const slipInvoice = {
      id: log.id || `TXN-${Date.now()}`,
      invoiceNumber: log.id || `TXN-${Date.now()}`,
      type: isPay ? 'PAYMENT_RECEIPT' : 'DEBT_NOTE',
      title: isPay ? 'මුදල් ලැබීම් රිසිට්පත (Payment Receipt)' : 'ණය එකතු කිරීමේ සටහන (Debt Slip)',
      customerName: customer?.name || log.customerName || 'Customer',
      customerPhone: customer?.phone || customer?.mobile || '',
      customerAddress: customer?.address || '',
      customerId: targetId,
      date: log.date || new Date().toISOString().split('T')[0],
      time: log.time || new Date().toLocaleTimeString(),
      createdAt: log.raw?.createdAt || new Date().toISOString(),
      items: [
        {
          name: isPay ? 'මුදල් ලබාගැනීම (Payment Received)' : 'ණය එකතු කිරීම (Debt Added)',
          quantity: 1,
          price: log.amount,
          total: log.amount
        }
      ],
      subtotal: log.amount,
      total: log.amount,
      amount: log.amount,
      paid: isPay ? log.amount : 0,
      paidAmount: isPay ? log.amount : 0,
      balance: log.balanceAfter,
      previousBalance: oldBalance,
      newBalance: log.balanceAfter,
      newCustomerBalance: log.balanceAfter,
      paymentMethod: log.method || 'Cash',
      notes: log.note || '',
      note: log.note || '',
      cashier: log.createdBy || user?.email || 'Admin'
    };

    setSelectedPrintInvoice(slipInvoice);
  };

  // Filtered Logs
  const filteredLogs = useMemo(() => {
    return customerLogs.filter(log => {
      if (logFilter === 'PAYMENT' && !log.isPayment) return false;
      if (logFilter === 'DEBT' && !log.isDebt) return false;

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const noteMatch = (log.note || '').toLowerCase().includes(q);
        const dateMatch = (log.date || '').toLowerCase().includes(q);
        const amountMatch = String(log.amount).includes(q);
        return noteMatch || dateMatch || amountMatch;
      }
      return true;
    });
  }, [customerLogs, logFilter, searchQuery]);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-4 md:p-6 lg:p-8 flex flex-col gap-6">
      {/* Top Navigation & Profile Header */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 md:p-6 shadow-xl backdrop-blur-md">
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 pb-6 border-b border-slate-800">
          <div className="flex items-center gap-4">
            <button
              onClick={() => {
                if (onClose) onClose();
                else router.push('/customers');
              }}
              className="p-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl transition flex items-center gap-2 text-sm font-medium"
            >
              <ArrowLeft className="w-5 h-5" />
              <span>ආපසු (Back)</span>
            </button>

            {/* Profile Avatar & Upload */}
            <div className="relative group">
              <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-700 p-0.5 shadow-lg flex items-center justify-center overflow-hidden">
                {customer?.photoURL || customer?.avatar ? (
                  <img
                    src={customer.photoURL || customer.avatar}
                    alt={customer?.name || 'Customer'}
                    className="w-full h-full object-cover rounded-2xl"
                  />
                ) : (
                  <div className="w-full h-full bg-slate-800 rounded-2xl flex items-center justify-center text-blue-400 font-bold text-2xl">
                    {(customer?.name || 'C').charAt(0).toUpperCase()}
                  </div>
                )}
              </div>
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={photoUploading}
                className="absolute -bottom-1 -right-1 p-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-full shadow-md transition"
                title="Change Photo"
              >
                <Camera className="w-3.5 h-3.5" />
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handlePhotoUpload}
                className="hidden"
              />
            </div>

            <div>
              <div className="flex items-center gap-2.5">
                <h1 className="text-xl md:text-2xl font-bold text-white tracking-tight">
                  {customer?.name || 'පාරිභෝගිකයා'}
                </h1>
                <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-500/10 text-blue-400 border border-blue-500/20">
                  ID: {customer?.id || targetId}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-4 mt-2 text-xs md:text-sm text-slate-400">
                {customer?.phone && (
                  <span className="flex items-center gap-1.5 text-slate-300">
                    <Phone className="w-3.5 h-3.5 text-blue-400" />
                    {customer.phone}
                  </span>
                )}
                {customer?.address && (
                  <span className="flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-emerald-400" />
                    {customer.address}
                  </span>
                )}
                {customer?.email && (
                  <span className="flex items-center gap-1.5">
                    <Mail className="w-3.5 h-3.5 text-amber-400" />
                    {customer.email}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Quick Action Buttons */}
          <div className="flex items-center gap-3 w-full md:w-auto">
            <button
              onClick={() => {
                setActionModal('RECEIVE_PAYMENT');
                setActionAmount('');
                setActionNote('');
              }}
              className="flex-1 md:flex-initial px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl font-medium text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/20 transition active:scale-95"
            >
              <PlusCircle className="w-4 h-4" />
              <span>මුදල් ලබාගැනීම (Receive Payment)</span>
            </button>
            <button
              onClick={() => {
                setActionModal('ADD_DEBT');
                setActionAmount('');
                setActionNote('');
              }}
              className="flex-1 md:flex-initial px-4 py-2.5 bg-rose-600 hover:bg-rose-500 text-white rounded-xl font-medium text-sm flex items-center justify-center gap-2 shadow-lg shadow-rose-600/20 transition active:scale-95"
            >
              <MinusCircle className="w-4 h-4" />
              <span>ණය එකතු කිරීම (Add Debt)</span>
            </button>
            <button
              onClick={loadCustomerData}
              className="p-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl transition"
              title="Refresh Data"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Balance Metric Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-6">
          <div className={`p-4 rounded-xl border flex items-center justify-between ${
            currentBalance > 0
              ? 'bg-rose-950/20 border-rose-500/30 text-rose-200'
              : 'bg-emerald-950/20 border-emerald-500/30 text-emerald-200'
          }`}>
            <div>
              <p className="text-xs uppercase tracking-wider font-semibold opacity-75">වත්මන් ණය ශේෂය (Current Debt)</p>
              <p className="text-2xl font-bold mt-1 tracking-tight">{formatLKR(currentBalance)}</p>
            </div>
            <div className={`p-3 rounded-xl ${currentBalance > 0 ? 'bg-rose-500/20 text-rose-400' : 'bg-emerald-500/20 text-emerald-400'}`}>
              <DollarSign className="w-6 h-6" />
            </div>
          </div>

          <div className="p-4 rounded-xl border border-slate-800 bg-slate-800/40 flex items-center justify-between">
            <div>
              <p className="text-xs uppercase tracking-wider font-semibold text-slate-400">මුදල් ලබාගැනීම් එකතුව (Total Paid)</p>
              <p className="text-2xl font-bold text-emerald-400 mt-1 tracking-tight">
                {formatLKR(
                  customerLogs
                    .filter(l => l.isPayment)
                    .reduce((sum, l) => sum + l.amount, 0)
                )}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-emerald-500/10 text-emerald-400">
              <TrendingDown className="w-6 h-6" />
            </div>
          </div>

          <div className="p-4 rounded-xl border border-slate-800 bg-slate-800/40 flex items-center justify-between">
            <div>
              <p className="text-xs uppercase tracking-wider font-semibold text-slate-400">මුළු ගනුදෙනු වාර (Total Records)</p>
              <p className="text-2xl font-bold text-white mt-1 tracking-tight">{customerLogs.length} Records</p>
            </div>
            <div className="p-3 rounded-xl bg-blue-500/10 text-blue-400">
              <Receipt className="w-6 h-6" />
            </div>
          </div>
        </div>
      </div>

      {/* Tabs Header */}
      <div className="flex items-center justify-between border-b border-slate-800 pb-2">
        <div className="flex items-center gap-3">
          <button
            onClick={() => setActiveTab('ledger')}
            className={`px-4 py-2.5 rounded-xl font-medium text-sm flex items-center gap-2 transition ${
              activeTab === 'ledger'
                ? 'bg-blue-600 text-white shadow-lg shadow-blue-600/20'
                : 'text-slate-400 hover:text-white hover:bg-slate-800'
            }`}
          >
            <Receipt className="w-4 h-4" />
            <span>මුදල් ලබාගැනීම් & ණය ඉතිහාසය ({customerLogs.length})</span>
          </button>
          <button
            onClick={() => setActiveTab('invoices')}
            className={`px-4 py-2.5 rounded-xl font-medium text-sm flex items-center gap-2 transition ${
              activeTab === 'invoices'
                ? 'bg-blue-600 text-white shadow-lg shadow-blue-600/20'
                : 'text-slate-400 hover:text-white hover:bg-slate-800'
            }`}
          >
            <FileText className="w-4 h-4" />
            <span>බිල්පත් (Invoices) ({customerInvoices.length})</span>
          </button>
        </div>
      </div>

      {/* TAB CONTENT: LEDGER / TRANSACTIONS HISTORY */}
      {activeTab === 'ledger' && (
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 shadow-xl flex flex-col gap-4">
          {/* Filters & Search */}
          <div className="flex flex-col md:flex-row items-center justify-between gap-3">
            <div className="flex items-center gap-2 w-full md:w-auto">
              <button
                onClick={() => setLogFilter('ALL')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                  logFilter === 'ALL'
                    ? 'bg-slate-700 text-white'
                    : 'bg-slate-800/60 text-slate-400 hover:text-slate-200'
                }`}
              >
                සියල්ල (All - {customerLogs.length})
              </button>
              <button
                onClick={() => setLogFilter('PAYMENT')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition ${
                  logFilter === 'PAYMENT'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-800/60 text-emerald-400 hover:bg-emerald-950/40'
                }`}
              >
                <span>🟢 මුදල් ලැබීම් (Payments)</span>
              </button>
              <button
                onClick={() => setLogFilter('DEBT')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition ${
                  logFilter === 'DEBT'
                    ? 'bg-rose-600 text-white'
                    : 'bg-slate-800/60 text-rose-400 hover:bg-rose-950/40'
                }`}
              >
                <span>🔴 ණය එකතු කිරීම් (Debts)</span>
              </button>
            </div>

            <div className="relative w-full md:w-72">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="සොයන්න (Note, Date, Amount)..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
              />
            </div>
          </div>

          {/* Table */}
          {loading ? (
            <div className="py-12 text-center text-slate-400 flex flex-col items-center gap-2">
              <RefreshCw className="w-6 h-6 animate-spin text-blue-400" />
              <span>දත්ත පූරණය වෙමින් පවතී...</span>
            </div>
          ) : filteredLogs.length === 0 ? (
            <div className="py-12 text-center text-slate-500 bg-slate-950/50 rounded-xl border border-slate-800/60 flex flex-col items-center gap-3">
              <AlertCircle className="w-8 h-8 text-slate-600" />
              <p className="text-sm font-medium">ගනුදෙනු ඉතිහාසයක් නොමැත (No Transaction History Found)</p>
              <p className="text-xs text-slate-600">ඉහත ඇති 'මුදල් ලබාගැනීම' හෝ 'ණය එකතු කිරීම' බොත්තම මගින් නව ගනුදෙනුවක් එක් කරන්න.</p>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-800">
              <table className="w-full text-left text-xs md:text-sm">
                <thead className="bg-slate-950 text-slate-400 uppercase tracking-wider text-[11px] border-b border-slate-800">
                  <tr>
                    <th className="py-3 px-4">#</th>
                    <th className="py-3 px-4">දිනය සහ වේලාව (Date & Time)</th>
                    <th className="py-3 px-4">වර්ගය (Type)</th>
                    <th className="py-3 px-4">විස්තරය (Note)</th>
                    <th className="py-3 px-4">ක්‍රමය (Method)</th>
                    <th className="py-3 px-4 text-right">මුදල (Amount)</th>
                    <th className="py-3 px-4 text-right">ඉතිරි ශේෂය (Balance After)</th>
                    <th className="py-3 px-4 text-center">ක්‍රියාමාර්ග (Action)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 bg-slate-900/40">
                  {filteredLogs.map((log, index) => {
                    const isPay = log.isPayment;
                    return (
                      <tr key={log.id || index} className="hover:bg-slate-800/40 transition">
                        <td className="py-3 px-4 text-slate-500 font-mono text-xs">{index + 1}</td>
                        <td className="py-3 px-4">
                          <div className="font-medium text-slate-200">{log.date}</div>
                          <div className="text-[11px] text-slate-400 flex items-center gap-1 mt-0.5">
                            <Clock className="w-3 h-3 text-slate-500" />
                            {log.time}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          {isPay ? (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                              මුදල් ලැබීම
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-rose-500/10 text-rose-400 border border-rose-500/20">
                              <span className="w-1.5 h-1.5 rounded-full bg-rose-400" />
                              ණය එකතු කිරීම
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-slate-300 max-w-xs truncate font-medium">
                          {log.note || '-'}
                        </td>
                        <td className="py-3 px-4 text-slate-400">
                          <span className="px-2 py-0.5 rounded bg-slate-800 text-[11px] font-mono text-slate-300">
                            {log.method || 'Cash'}
                          </span>
                        </td>
                        <td className={`py-3 px-4 text-right font-bold font-mono text-sm ${
                          isPay ? 'text-emerald-400' : 'text-rose-400'
                        }`}>
                          {isPay ? '-' : '+'}{formatLKR(log.amount)}
                        </td>
                        <td className="py-3 px-4 text-right font-bold font-mono text-slate-200 text-sm">
                          {formatLKR(log.balanceAfter)}
                        </td>
                        <td className="py-3 px-4 text-center">
                          <button
                            onClick={() => handlePrintSlip(log)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-blue-600 text-slate-200 hover:text-white rounded-lg text-xs font-medium transition shadow-sm active:scale-95"
                            title="Print Slip"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            <span>Print Slip</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB CONTENT: INVOICES */}
      {activeTab === 'invoices' && (
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 shadow-xl">
          {customerInvoices.length === 0 ? (
            <div className="py-12 text-center text-slate-500 bg-slate-950/50 rounded-xl border border-slate-800/60 flex flex-col items-center gap-3">
              <FileText className="w-8 h-8 text-slate-600" />
              <p className="text-sm font-medium">බිල්පත් නොමැත (No Invoices Found)</p>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-800">
              <table className="w-full text-left text-xs md:text-sm">
                <thead className="bg-slate-950 text-slate-400 uppercase tracking-wider text-[11px] border-b border-slate-800">
                  <tr>
                    <th className="py-3 px-4">#</th>
                    <th className="py-3 px-4">බිල්පත් අංකය (Invoice No)</th>
                    <th className="py-3 px-4">දිනය (Date)</th>
                    <th className="py-3 px-4 text-right">මුළු එකතුව (Total)</th>
                    <th className="py-3 px-4 text-right">ගෙවූ මුදල (Paid)</th>
                    <th className="py-3 px-4 text-right">ණය මුදල (Due)</th>
                    <th className="py-3 px-4 text-center">ක්‍රියාමාර්ග</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 bg-slate-900/40">
                  {customerInvoices.map((inv, index) => (
                    <tr key={inv.id || index} className="hover:bg-slate-800/40 transition">
                      <td className="py-3 px-4 text-slate-500 font-mono">{index + 1}</td>
                      <td className="py-3 px-4 font-mono font-bold text-blue-400">
                        {inv.invoiceNumber || inv.id}
                      </td>
                      <td className="py-3 px-4 text-slate-300">
                        {inv.displayDate} {inv.displayTime}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-white">
                        {formatLKR(inv.total || inv.grandTotal || 0)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-emerald-400">
                        {formatLKR(inv.paidAmount || inv.paid || 0)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-rose-400">
                        {formatLKR(inv.dueAmount || inv.balance || 0)}
                      </td>
                      <td className="py-3 px-4 text-center">
                        <button
                          onClick={() => setSelectedPrintInvoice(inv)}
                          className="p-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg transition"
                          title="Print Invoice"
                        >
                          <Printer className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ACTION MODAL: RECEIVE PAYMENT / ADD DEBT */}
      {actionModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 w-full max-w-md rounded-2xl p-6 shadow-2xl flex flex-col gap-5 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div className="flex items-center gap-2.5">
                {actionModal === 'RECEIVE_PAYMENT' ? (
                  <div className="p-2 rounded-xl bg-emerald-500/10 text-emerald-400">
                    <PlusCircle className="w-5 h-5" />
                  </div>
                ) : (
                  <div className="p-2 rounded-xl bg-rose-500/10 text-rose-400">
                    <MinusCircle className="w-5 h-5" />
                  </div>
                )}
                <div>
                  <h3 className="font-bold text-lg text-white">
                    {actionModal === 'RECEIVE_PAYMENT' ? 'මුදල් ලබාගැනීම (Receive Payment)' : 'ණය එකතු කිරීම (Add Debt)'}
                  </h3>
                  <p className="text-xs text-slate-400">පාරිභෝගිකයා: {customer?.name}</p>
                </div>
              </div>
              <button
                onClick={() => setActionModal(null)}
                className="text-slate-400 hover:text-white p-1 rounded-lg"
              >
                ✕
              </button>
            </div>

            {/* Live Balance Preview Box */}
            <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 flex flex-col gap-2 text-xs">
              <div className="flex justify-between text-slate-400">
                <span>වත්මන් ණය ශේෂය (Current Balance):</span>
                <span className="font-mono font-bold text-slate-200">{formatLKR(currentBalance)}</span>
              </div>
              <div className="flex justify-between text-slate-400">
                <span>ඇතුළත් කරන මුදල (Amount):</span>
                <span className={`font-mono font-bold ${actionModal === 'RECEIVE_PAYMENT' ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {actionModal === 'RECEIVE_PAYMENT' ? '-' : '+'}{formatLKR(actionAmount || 0)}
                </span>
              </div>
              <div className="pt-2 border-t border-slate-800 flex justify-between font-bold text-sm">
                <span className="text-slate-200">නව ණය ශේෂය (New Balance):</span>
                <span className="font-mono text-blue-400">
                  {formatLKR(
                    actionModal === 'RECEIVE_PAYMENT'
                      ? Math.max(0, currentBalance - safeNum(actionAmount))
                      : (currentBalance + safeNum(actionAmount))
                  )}
                </span>
              </div>
            </div>

            {/* Inputs */}
            <div className="flex flex-col gap-3">
              <div>
                <label className="text-xs font-semibold text-slate-300 block mb-1.5">
                  මුදල (Amount - LKR) <span className="text-rose-400">*</span>
                </label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  autoFocus
                  placeholder="0.00"
                  value={actionAmount}
                  onChange={(e) => setActionAmount(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-4 py-3 text-lg font-mono font-bold text-white focus:outline-none focus:border-blue-500"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-300 block mb-1.5">
                  ගෙවීම් ක්‍රමය (Payment Method)
                </label>
                <select
                  value={actionMethod}
                  onChange={(e) => setActionMethod(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2.5 text-sm text-slate-200 focus:outline-none focus:border-blue-500"
                >
                  <option value="Cash">Cash (මුදල්)</option>
                  <option value="Card">Card (කාඩ්පත්)</option>
                  <option value="Bank Transfer">Bank Transfer (බැංකු තැන්පතු)</option>
                  <option value="Cheque">Cheque (චෙක්පත්)</option>
                </select>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-300 block mb-1.5">
                  විස්තරය / සටහන (Note / Reason)
                </label>
                <input
                  type="text"
                  placeholder={actionModal === 'RECEIVE_PAYMENT' ? 'මුදල් ලබාගන්නා ලදී' : 'ණය එකතු කිරීමේ හේතුව'}
                  value={actionNote}
                  onChange={(e) => setActionNote(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>

            {/* Buttons */}
            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => setActionModal(null)}
                className="flex-1 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl font-medium text-sm transition"
              >
                අවලංගු කරන්න
              </button>

              <button
                type="button"
                disabled={actionSubmitting || safeNum(actionAmount) <= 0}
                onClick={() => handleActionSubmit(false)}
                className={`flex-1 py-2.5 rounded-xl font-medium text-sm text-white shadow-lg transition active:scale-95 flex items-center justify-center gap-1.5 ${
                  actionModal === 'RECEIVE_PAYMENT'
                    ? 'bg-emerald-600 hover:bg-emerald-500 shadow-emerald-600/20'
                    : 'bg-rose-600 hover:bg-rose-500 shadow-rose-600/20'
                } disabled:opacity-50`}
              >
                {actionSubmitting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                <span>සුරකින්න (Save)</span>
              </button>

              <button
                type="button"
                disabled={actionSubmitting || safeNum(actionAmount) <= 0}
                onClick={() => handleActionSubmit(true)}
                className="py-2.5 px-4 bg-blue-600 hover:bg-blue-500 text-white rounded-xl font-medium text-sm transition shadow-lg shadow-blue-600/20 flex items-center justify-center gap-1.5 disabled:opacity-50"
                title="Save and Print Slip"
              >
                <Printer className="w-4 h-4" />
                <span>Save & Print</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* THERMAL SLIP / INVOICE OUTPUT MANAGER */}
      {selectedPrintInvoice && (
        <InvoiceOutputManager
          invoice={selectedPrintInvoice}
          onClose={() => setSelectedPrintInvoice(null)}
          initialMode="print"
        />
      )}
    </div>
  );
}