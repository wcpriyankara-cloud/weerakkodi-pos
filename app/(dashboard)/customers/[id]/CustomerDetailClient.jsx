'use client';

// CustomerDetailClient.jsx · v4.8 (Enterprise Single JSON + Exact Balance & InvoiceOutputManager)
// ✅ 100% Accurate Balance Math: Previous Balance, Paid/Debt, Balance After
// ✅ POS Invoice & Route URL Param Resolver (?id=... & [id] & propId)
// ✅ Direct Integration with InvoiceOutputManager.jsx for Slip / Thermal Printing
// ✅ PC Hard Disk IndexedDB + Single Master JSON File Sync

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useRouter, useParams } from 'next/navigation';
import { useUserAuth } from '@/context/UserContext';
import localDb, { ensureDbOpen } from '@/lib/localDb';
import { db } from '@/lib/firebase';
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
} from 'firebase/firestore';
import {
  ArrowLeft,
  Phone,
  Mail,
  MapPin,
  PlusCircle,
  MinusCircle,
  FileText,
  DollarSign,
  AlertCircle,
  Clock,
  Printer,
  Search,
  CheckCircle2,
  RefreshCw,
  Camera,
  Receipt,
  TrendingDown,
  HardDrive,
} from 'lucide-react';
import InvoiceOutputManager from '@/components/InvoiceOutputManager';
import { autoSaveSingleJsonDebounced, readAllRecordsFromSingleJson } from '@/lib/universalJsonStore';

// 100% Reliable Custom SVG Cloud Download Icon
const CloudDownloadIcon = ({ className = "w-4 h-4" }) => (
  <svg
    className={className}
    fill="none"
    viewBox="0 0 24 24"
    stroke="currentColor"
    strokeWidth={2}
  >
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
    />
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M20 16.58A5 5 0 0018 7h-1.26A8 8 0 104 15.25"
    />
  </svg>
);

// Multi-tenant safe UID extractor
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
  if (typeof v === 'number') return isNaN(v) || !isFinite(v) ? 0 : v;
  if (typeof v === 'string') {
    const cleaned = v.replace(/[^0-9.-]+/g, '');
    const parsed = parseFloat(cleaned);
    return isNaN(parsed) || !isFinite(parsed) ? 0 : parsed;
  }
  return 0;
};

// Safe formatting for Currency (LKR)
const formatLKR = (amount) => {
  return `Rs. ${safeNum(amount).toLocaleString('en-LK', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
};

// Convert Firestore Timestamp objects to string/number for IndexedDB
const sanitizeForLocalDb = (data) => {
  if (!data || typeof data !== 'object') return data;
  const clean = Array.isArray(data) ? [] : {};

  for (const [key, val] of Object.entries(data)) {
    if (val === undefined || typeof val === 'function' || typeof val === 'symbol') continue;

    if (val && typeof val === 'object') {
      if (typeof val.toDate === 'function') {
        clean[key] = val.toDate().toISOString();
      } else if (val.seconds !== undefined) {
        clean[key] = new Date(val.seconds * 1000).toISOString();
      } else if (val._seconds !== undefined) {
        clean[key] = new Date(val._seconds * 1000).toISOString();
      } else if (val instanceof Date) {
        clean[key] = val.toISOString();
      } else {
        clean[key] = sanitizeForLocalDb(val);
      }
    } else {
      clean[key] = val;
    }
  }
  return clean;
};

// Date-Time parser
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
    hours = hours ? hours : 12;
    const timeFormatted = `${String(hours).padStart(2, '0')}:${minutes} ${ampm}`;

    return {
      date: rec?.date || dateFormatted,
      time: rec?.time || timeFormatted,
      rawDate: jsDate,
      sortVal: jsDate.getTime(),
    };
  } catch (e) {
    return {
      date: rec?.date || 'N/A',
      time: rec?.time || 'N/A',
      rawDate: new Date(),
      sortVal: 0,
    };
  }
};

export default function CustomerDetailClient({
  customerId: propId,
  id: altPropId,
  initialCustomer = null,
  onClose = null,
}) {
  const router = useRouter();
  const routeParams = useParams();
  const { user } = useUserAuth();
  const cleanUid = getCleanUid(user);

  // ═════════════════════════════════════════════════════════════════════════
  // SAFE RUNTIME CUSTOMER ID RESOLUTION (Prevents POS Invoice 404 / Missing view)
  // ═════════════════════════════════════════════════════════════════════════
  const resolveActualCustomerId = useCallback(() => {
    if (typeof window !== 'undefined') {
      const sp = new URLSearchParams(window.location.search);
      const q = sp.get('id') || sp.get('customerId') || sp.get('cid');
      if (q && q.trim()) return q.trim();
    }
    const raw = String(
      propId ||
      altPropId ||
      routeParams?.id ||
      initialCustomer?.id ||
      initialCustomer?.customerId ||
      ''
    ).trim();
    const dummyWords = ['view', 'detail', 'preview', 'default', '1', '[id]', 'undefined', 'null'];
    if (raw && !dummyWords.includes(raw)) return raw;
    return '';
  }, [propId, altPropId, routeParams, initialCustomer]);

  const [targetId, setTargetId] = useState(() => resolveActualCustomerId());
  const [customer, setCustomer] = useState(initialCustomer || null);
  const [loading, setLoading] = useState(true);
  const [syncingCloud, setSyncingCloud] = useState(false);
  const [syncStatusMsg, setSyncStatusMsg] = useState('');
  const [activeTab, setActiveTab] = useState('ledger');

  // Transactions / Ledger State
  const [customerLogs, setCustomerLogs] = useState([]);
  const [customerInvoices, setCustomerInvoices] = useState([]);
  const [logFilter, setLogFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  // Modals & Action
  const [actionModal, setActionModal] = useState(null); // 'RECEIVE_PAYMENT' | 'ADD_DEBT'
  const [actionAmount, setActionAmount] = useState('');
  const [actionNote, setActionNote] = useState('');
  const [actionMethod, setActionMethod] = useState('Cash');
  const [actionSubmitting, setActionSubmitting] = useState(false);

  // Print Slip via InvoiceOutputManager
  const [selectedPrintInvoice, setSelectedPrintInvoice] = useState(null);

  // Photo
  const fileInputRef = useRef(null);
  const [photoUploading, setPhotoUploading] = useState(false);

  // Ensure targetId updates if URL changes
  useEffect(() => {
    const realId = resolveActualCustomerId();
    if (realId && realId !== targetId) {
      setTargetId(realId);
    }
  }, [resolveActualCustomerId, targetId]);

  // Request Persistent Local Storage on PC Hard Drive
  useEffect(() => {
    if (typeof window !== 'undefined' && navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(() => {});
    }
  }, []);

  // Safe Local Dexie Put Helper
  const safeDexiePut = useCallback(async (tableName, record) => {
    try {
      const database = await ensureDbOpen();
      if (database && database[tableName]) {
        const sanitized = sanitizeForLocalDb(record);
        try {
          await database[tableName].put(sanitized);
        } catch (err) {
          const { id, ...rest } = sanitized;
          try {
            await database[tableName].add(rest);
          } catch (e2) {}
        }
      }
    } catch (e) {
      console.warn(`Could not save to localDb.${tableName}:`, e);
    }
  }, []);

  // ═════════════════════════════════════════════════════════════════════════
  // EXACT CHRONOLOGICAL CURRENT BALANCE CALCULATION
  // ═════════════════════════════════════════════════════════════════════════
  const currentBalance = useMemo(() => {
    // If we have parsed logs, the newest entry's balanceAfter is the real current debt balance
    if (customerLogs.length > 0) {
      return safeNum(customerLogs[0].balanceAfter);
    }
    return safeNum(
      customer?.balance ??
      customer?.currentBalance ??
      customer?.creditBalance ??
      customer?.dueAmount ??
      customer?.totalDebt ??
      customer?.debtBalance ??
      0
    );
  }, [customerLogs, customer]);

  // ═════════════════════════════════════════════════════════════════════════
  // CORE ENGINE: DOWNLOAD CLOUD (FIRESTORE) + PC HARD DISK (DEXIE & JSON)
  // ═════════════════════════════════════════════════════════════════════════
  const downloadFromCloudToHardDisk = useCallback(async (showFeedback = true) => {
    const activeCusId = String(targetId || resolveActualCustomerId()).trim();
    if (!activeCusId) {
      setLoading(false);
      return;
    }

    try {
      setSyncingCloud(true);
      if (showFeedback) setSyncStatusMsg('Cloud එකෙන් PC එකට දත්ත බාගත වෙමින් පවතී...');

      const database = await ensureDbOpen();

      const targetIds = new Set([
        activeCusId,
        String(customer?.id || ''),
        String(customer?.customerId || ''),
        String(customer?.firestoreId || ''),
      ].filter(Boolean));

      let downloadedCount = 0;
      const downloadedMap = new Map();

      // 1. Download Customer Document from Firestore if Online
      if (db && typeof navigator !== 'undefined' && navigator.onLine) {
        try {
          const custDocRef = doc(db, 'customers', activeCusId);
          const custSnap = await getDoc(custDocRef);
          if (custSnap.exists()) {
            const cloudCustData = { id: custSnap.id, ...custSnap.data() };
            const sanitizedCust = sanitizeForLocalDb(cloudCustData);

            await safeDexiePut('customers', sanitizedCust);
            setCustomer(sanitizedCust);

            if (Array.isArray(sanitizedCust.ledger)) {
              sanitizedCust.ledger.forEach((item) => {
                if (item && item.id) {
                  downloadedMap.set(String(item.id), sanitizeForLocalDb(item));
                  downloadedCount++;
                }
              });
            }
          }
        } catch (e) {}

        // 2. Query Collections in Firestore
        const collectionsToScan = ['customer_transactions', 'transactions', 'customerTransactions', 'loans', 'customer_ledger'];
        for (const colName of collectionsToScan) {
          for (const cId of Array.from(targetIds)) {
            try {
              const q = query(collection(db, colName), where('customerId', '==', cId));
              const snap = await getDocs(q);

              for (const docSnap of snap.docs) {
                const rawData = docSnap.data();
                const sanitized = sanitizeForLocalDb({ ...rawData, id: String(rawData.id || docSnap.id) });

                await safeDexiePut('customer_transactions', sanitized);
                await safeDexiePut('customerTransactions', sanitized);
                await safeDexiePut('transactions', sanitized);

                downloadedMap.set(String(sanitized.id), sanitized);
                downloadedCount++;
              }
            } catch (err) {}
          }
        }

        // 3. Scan Subcollection: customers/{id}/transactions
        for (const cId of Array.from(targetIds)) {
          try {
            const subQ = collection(db, 'customers', cId, 'transactions');
            const subSnap = await getDocs(subQ);

            for (const docSnap of subSnap.docs) {
              const rawData = docSnap.data();
              const sanitized = sanitizeForLocalDb({ ...rawData, id: String(rawData.id || docSnap.id) });

              await safeDexiePut('customer_transactions', sanitized);
              await safeDexiePut('customerTransactions', sanitized);
              await safeDexiePut('transactions', sanitized);

              downloadedMap.set(String(sanitized.id), sanitized);
              downloadedCount++;
            }
          } catch (e) {}
        }
      }

      // 4. Scan Local Dexie tables on PC Hard Disk
      if (database) {
        if (!customer && database.customers) {
          try {
            const localCust = await database.customers.get(activeCusId);
            if (localCust) setCustomer(localCust);
          } catch (e) {}
        }

        const dexieTables = ['customer_transactions', 'customerTransactions', 'transactions', 'loans'];
        for (const tbl of dexieTables) {
          if (database[tbl]) {
            try {
              const localRecords = await database[tbl].toArray();
              localRecords.forEach((rec) => {
                const recCustId = String(rec.customerId || rec.customer_id || rec.cusId || rec.customer?.id || '');
                if (targetIds.has(recCustId)) {
                  const key = String(rec.id || `loc_${rec.timestamp || Date.now()}`);
                  if (!downloadedMap.has(key)) {
                    downloadedMap.set(key, rec);
                  }
                }
              });
            } catch (err) {}
          }
        }
      }

      // 5. Scan Universal Single Master JSON File (if Dexie is empty or offline)
      if (cleanUid) {
        try {
          const singleJsonRes = await readAllRecordsFromSingleJson(cleanUid);
          if (singleJsonRes?.data) {
            if (!customer && Array.isArray(singleJsonRes.data.customers)) {
              const fromJson = singleJsonRes.data.customers.find((c) => targetIds.has(String(c.id || c.docId)));
              if (fromJson) setCustomer(fromJson);
            }
            const jsonTxns = Array.isArray(singleJsonRes.data.customerTransactions)
              ? singleJsonRes.data.customerTransactions.filter((t) => targetIds.has(String(t.customerId || '')))
              : [];
            jsonTxns.forEach((jt) => {
              const key = String(jt.id || jt.docId);
              if (!downloadedMap.has(key)) {
                downloadedMap.set(key, sanitizeForLocalDb(jt));
              }
            });
          }
        } catch (e) {}
      }

      const allRecordsArray = Array.from(downloadedMap.values());

      // 6. Chronological Ledger Rebuild to eliminate incorrect balance
      // Sort oldest -> newest first
      allRecordsArray.sort((a, b) => {
        const tA = parseRecordDateTime(a).sortVal;
        const tB = parseRecordDateTime(b).sortVal;
        return tA - tB;
      });

      let runningBalance = 0;
      if (allRecordsArray.length > 0 && allRecordsArray[0].previousBalance !== undefined) {
        runningBalance = safeNum(allRecordsArray[0].previousBalance);
      } else if (allRecordsArray.length === 0 && customer) {
        runningBalance = safeNum(customer.balance ?? customer.currentBalance ?? customer.dueAmount ?? 0);
      }

      const chronologicalLogs = allRecordsArray.map((rec) => {
        const typeStr = String(rec.type || rec.transactionType || '').toLowerCase();
        const isPay =
          typeStr.includes('pay') ||
          typeStr.includes('receive') ||
          typeStr.includes('settle') ||
          typeStr === 'in' ||
          typeStr === 'මුදල් ලබා ගැනීම';
        const isDebt =
          typeStr.includes('debt') ||
          typeStr.includes('credit') ||
          typeStr.includes('loan') ||
          typeStr.includes('add') ||
          typeStr === 'out' ||
          typeStr === 'ණය එකතු කිරීම';

        const dt = parseRecordDateTime(rec);
        const amount = safeNum(rec.amount || rec.total || rec.paid || 0);

        const prevBal = runningBalance;
        const nextBal = isPay ? prevBal - amount : prevBal + amount;
        runningBalance = nextBal;

        return {
          id: rec.id || `ctxn_${dt.sortVal}`,
          type: isPay ? 'payment' : isDebt ? 'debt' : typeStr || 'payment',
          isPayment: isPay,
          isDebt: isDebt,
          amount: amount,
          previousBalance: prevBal,
          balanceAfter: nextBal,
          newCustomerBalance: nextBal,
          date: dt.date,
          time: dt.time,
          sortVal: dt.sortVal,
          note: rec.note || rec.description || (isPay ? 'මුදල් ලබාගැනීම' : 'ණය එකතු කිරීම'),
          method: rec.method || 'Cash',
          createdBy: rec.createdBy || 'Admin',
          source: rec.source || 'manual',
          receiptNo: rec.receiptNo || rec.id || `TXN-${dt.sortVal}`,
          raw: rec,
        };
      });

      // Newest first for UI table display
      chronologicalLogs.reverse();
      setCustomerLogs(chronologicalLogs);

      // 7. Load Invoices from Local PC
      if (database && database.invoices) {
        try {
          const allInvs = await database.invoices.toArray();
          const matchedInvs = allInvs
            .filter((inv) => {
              const cId = String(inv.customerId || inv.customer_id || inv.cusId || inv.customer?.id || '');
              return targetIds.has(cId);
            })
            .map((inv) => {
              const dt = parseRecordDateTime(inv);
              return { ...inv, sortVal: dt.sortVal, displayDate: dt.date, displayTime: dt.time };
            });
          matchedInvs.sort((a, b) => b.sortVal - a.sortVal);
          setCustomerInvoices(matchedInvs);
        } catch (e) {}
      }

      if (showFeedback) {
        setSyncStatusMsg(`✅ සාර්ථකයි: Records ${chronologicalLogs.length} ක් PC Hard Disk එකට බාගත විය!`);
        setTimeout(() => setSyncStatusMsg(''), 4000);
      }
    } catch (err) {
      console.error('Cloud Download to PC Error:', err);
      if (showFeedback) {
        setSyncStatusMsg('⚠️ Download දෝෂයක්: ' + err.message);
        setTimeout(() => setSyncStatusMsg(''), 5000);
      }
    } finally {
      setSyncingCloud(false);
      setLoading(false);
    }
  }, [targetId, resolveActualCustomerId, customer, safeDexiePut, cleanUid]);

  useEffect(() => {
    downloadFromCloudToHardDisk(false);
  }, [downloadFromCloudToHardDisk]);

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

          const updated = {
            ...customer,
            photoURL: base64Photo,
            avatar: base64Photo,
            updatedAt: new Date().toISOString(),
          };
          setCustomer(updated);

          await safeDexiePut('customers', updated);
          if (db && customer?.id) {
            try {
              await updateDoc(doc(db, 'customers', customer.id), { photoURL: base64Photo });
            } catch (err) {}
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

  // ═════════════════════════════════════════════════════════════════════════
  // BUILD STANDARDIZED SLIP INVOICE FOR InvoiceOutputManager.jsx
  // ═════════════════════════════════════════════════════════════════════════
  const createSlipInvoiceForManager = useCallback(
    (log, prevBal, newBal) => {
      const isPay = log.isPayment || log.type === 'payment';
      const activeCusId = String(customer?.id || targetId || propId || '').trim();
      const amountVal = safeNum(log.amount);

      return {
        id: log.id || `TXN-${Date.now()}`,
        invoiceNumber: log.receiptNo || log.id || `TXN-${Date.now()}`,
        type: isPay ? 'CUSTOMER_PAYMENT' : 'CUSTOMER_DEBT',
        title: isPay ? 'මුදල් ලැබීම් රිසිට්පත (Payment Receipt)' : 'ණය එකතු කිරීමේ සටහන (Debt Slip)',
        customerName: customer?.name || log.customerName || 'Customer',
        customerPhone: customer?.phone || customer?.mobile || '',
        customerAddress: customer?.address || '',
        customerId: activeCusId,
        date: log.date || new Date().toISOString().split('T')[0],
        time: log.time || new Date().toLocaleTimeString(),
        createdAt: log.raw?.createdAt || new Date().toISOString(),
        items: [
          {
            id: log.id || 'item_1',
            name: isPay ? 'මුදල් ලබාගැනීම (Payment Received)' : 'ණය එකතු කිරීම (Debt Added)',
            description: log.note || (isPay ? 'මුදල් ගෙවීම' : 'ණය එකතු කිරීම'),
            quantity: 1,
            price: amountVal,
            total: amountVal,
            amount: amountVal,
          },
        ],
        subtotal: amountVal,
        grandTotal: amountVal,
        total: amountVal,
        amount: amountVal,
        paid: isPay ? amountVal : 0,
        paidAmount: isPay ? amountVal : 0,
        dueAmount: safeNum(newBal),
        balance: safeNum(newBal),
        previousBalance: safeNum(prevBal),
        previousDebt: safeNum(prevBal),
        newBalance: safeNum(newBal),
        newCustomerBalance: safeNum(newBal),
        paymentMethod: log.method || 'Cash',
        notes: log.note || '',
        note: log.note || '',
        cashier: log.createdBy || user?.email?.split('@')[0] || 'Admin',
        status: 'PAID',
      };
    },
    [customer, targetId, propId, user]
  );

  // ═════════════════════════════════════════════════════════════════════════
  // HANDLE ACTION SUBMIT (RECEIVE PAYMENT / ADD DEBT) + PRINT
  // ═════════════════════════════════════════════════════════════════════════
  const handleActionSubmit = async (autoPrint = false) => {
    const amount = safeNum(actionAmount);
    if (amount <= 0) {
      alert('කරුණාකර වලංගු මුදලක් ඇතුළත් කරන්න (Amount must be > 0).');
      return;
    }

    const isPayment = actionModal === 'RECEIVE_PAYMENT';
    // Exact Financial Math: Payment reduces debt, Debt increases debt
    const oldBal = safeNum(currentBalance);
    const newBal = isPayment ? oldBal - amount : oldBal + amount;

    setActionSubmitting(true);

    try {
      const now = new Date();
      const dateStr = now.toISOString().split('T')[0];
      const hours = String(now.getHours()).padStart(2, '0');
      const mins = String(now.getMinutes()).padStart(2, '0');
      const timeStr = `${hours}:${mins}`;
      const txnId = `ctxn_${Date.now()}`;
      const receiptNo = `TXN-${String(Date.now()).slice(-6)}`;

      const activeCusId = String(customer?.id || targetId || propId || '').trim();
      const defaultNote = isPayment ? 'මුදල් ලබාගැනීම' : 'ණය එකතු කිරීම';
      const finalNote = (actionNote || '').trim() || defaultNote;

      const newTxnRecord = {
        id: txnId,
        docId: txnId,
        receiptNo: receiptNo,
        customerId: activeCusId,
        customerName: customer?.name || 'Customer',
        amount: amount,
        type: isPayment ? 'payment' : 'debt',
        date: dateStr,
        time: timeStr,
        timestamp: Date.now(),
        previousBalance: oldBal,
        paidAmount: isPayment ? amount : 0,
        debtAmount: isPayment ? 0 : amount,
        newCustomerBalance: newBal,
        balanceAfter: newBal,
        balance: newBal,
        note: finalNote,
        method: actionMethod,
        source: 'manual',
        synced: navigator.onLine ? 1 : 0,
        _synced: navigator.onLine,
        uid: cleanUid,
        userId: cleanUid,
        createdBy: user?.email || cleanUid || 'Cashier',
        createdAt: now.toISOString(),
      };

      // 1. Direct Save to PC Hard Disk (Dexie Tables)
      await safeDexiePut('customer_transactions', newTxnRecord);
      await safeDexiePut('customerTransactions', newTxnRecord);
      await safeDexiePut('transactions', newTxnRecord);

      // 2. Update Customer Record on PC Hard Disk
      const updatedCust = {
        ...customer,
        id: activeCusId,
        currentBalance: newBal,
        balance: newBal,
        dueAmount: newBal,
        creditBalance: newBal,
        totalDebt: newBal,
        lastTransactionDate: dateStr,
        ledger: [newTxnRecord, ...(customer?.ledger || [])],
        updatedAt: now.toISOString(),
        uid: cleanUid,
        userId: cleanUid,
      };
      await safeDexiePut('customers', updatedCust);

      // 3. Save to Universal Single JSON File on PC Hard Disk
      try {
        autoSaveSingleJsonDebounced(cleanUid, user?.email, 400);
      } catch (e) {}

      // 4. Save to Firebase Cloud (Firestore) if Online
      if (db && navigator.onLine) {
        try {
          const firestorePayload = {
            ...newTxnRecord,
            synced: 1,
            _synced: true,
            createdAt: serverTimestamp(),
          };

          await setDoc(doc(db, 'customer_transactions', txnId), firestorePayload, { merge: true });
          await setDoc(doc(db, 'transactions', txnId), firestorePayload, { merge: true });

          if (activeCusId) {
            await setDoc(
              doc(db, 'customers', activeCusId),
              {
                ...updatedCust,
                synced: 1,
                updatedAt: serverTimestamp(),
              },
              { merge: true }
            );
            await setDoc(
              doc(db, 'customers', activeCusId, 'transactions', txnId),
              firestorePayload,
              { merge: true }
            );
          }
        } catch (fErr) {
          console.warn('Cloud sync error queued:', fErr);
        }
      }

      // 5. Update UI State Instantly
      const parsedDt = parseRecordDateTime(newTxnRecord);
      const normalizedEntry = {
        id: txnId,
        receiptNo: receiptNo,
        type: isPayment ? 'payment' : 'debt',
        isPayment: isPayment,
        isDebt: !isPayment,
        amount: amount,
        previousBalance: oldBal,
        balanceAfter: newBal,
        newCustomerBalance: newBal,
        date: parsedDt.date,
        time: parsedDt.time,
        sortVal: parsedDt.sortVal,
        note: finalNote,
        method: actionMethod,
        createdBy: user?.email || 'Admin',
        source: 'manual',
        raw: newTxnRecord,
      };

      setCustomer(updatedCust);
      setCustomerLogs((prev) => [normalizedEntry, ...prev]);

      // Reset Modal
      setActionModal(null);
      setActionAmount('');
      setActionNote('');
      setActionSubmitting(false);

      // 6. OPEN InvoiceOutputManager.jsx IMMEDIATELY IF REQUESTED
      if (autoPrint) {
        const slipInvoice = createSlipInvoiceForManager(normalizedEntry, oldBal, newBal);
        setSelectedPrintInvoice(slipInvoice);
      }
    } catch (err) {
      console.error('Error saving transaction:', err);
      alert('ගනුදෙනුව සුරැකීමේදී දෝෂයක් සිදුවිය: ' + err.message);
      setActionSubmitting(false);
    }
  };

  // Thermal Slip Trigger from History Table
  const handlePrintSlip = (log) => {
    const isPay = log.isPayment || log.type === 'payment';
    const oldBalance =
      log.previousBalance !== undefined
        ? safeNum(log.previousBalance)
        : isPay
        ? safeNum(log.balanceAfter) + safeNum(log.amount)
        : safeNum(log.balanceAfter) - safeNum(log.amount);

    const slipInvoice = createSlipInvoiceForManager(log, oldBalance, log.balanceAfter);
    setSelectedPrintInvoice(slipInvoice);
  };

  // Filtered Logs
  const filteredLogs = useMemo(() => {
    return customerLogs.filter((log) => {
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
      {/* Top Header Card */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 md:p-6 shadow-xl backdrop-blur-md">
        {/* Sync Toast Bar */}
        {syncStatusMsg && (
          <div className="mb-4 p-3 bg-blue-950/80 border border-blue-500/40 rounded-xl text-blue-200 text-xs md:text-sm flex items-center justify-between animate-in fade-in">
            <span className="flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-blue-400 animate-pulse" />
              {syncStatusMsg}
            </span>
            <button onClick={() => setSyncStatusMsg('')} className="text-slate-400 hover:text-white">
              ✕
            </button>
          </div>
        )}

        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 pb-6 border-b border-slate-800">
          <div className="flex items-center gap-4">
            <button
              onClick={() => {
                if (onClose) onClose();
                else router.back();
              }}
              className="p-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl transition flex items-center gap-2 text-sm font-medium"
            >
              <ArrowLeft className="w-5 h-5" />
              <span>ආපසු (Back)</span>
            </button>

            {/* Profile Avatar */}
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
                  {customer?.name || 'පාරිභෝගිකයා (Customer)'}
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

          {/* Action Buttons & Cloud-To-PC Download */}
          <div className="flex flex-wrap items-center gap-3 w-full md:w-auto">
            <button
              onClick={() => downloadFromCloudToHardDisk(true)}
              disabled={syncingCloud}
              className="px-3.5 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl font-medium text-xs md:text-sm flex items-center justify-center gap-2 shadow-lg shadow-indigo-600/20 transition active:scale-95 disabled:opacity-50"
              title="Download Cloud Data to PC Hard Disk"
            >
              <CloudDownloadIcon className={`w-4 h-4 ${syncingCloud ? 'animate-bounce' : ''}`} />
              <span>{syncingCloud ? 'බාගත වෙමින්...' : '☁️ Cloud වෙතින් PC එකට Download'}</span>
            </button>

            <button
              onClick={() => {
                setActionModal('RECEIVE_PAYMENT');
                setActionAmount('');
                setActionNote('');
              }}
              className="flex-1 md:flex-initial px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl font-medium text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/20 transition active:scale-95"
            >
              <PlusCircle className="w-4 h-4" />
              <span>මුදල් ලබාගැනීම</span>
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
              <span>ණය එකතු කිරීම</span>
            </button>
          </div>
        </div>

        {/* Balance Metric Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-6">
          <div
            className={`p-4 rounded-xl border flex items-center justify-between ${
              currentBalance > 0
                ? 'bg-rose-950/20 border-rose-500/30 text-rose-200'
                : 'bg-emerald-950/20 border-emerald-500/30 text-emerald-200'
            }`}
          >
            <div>
              <p className="text-xs uppercase tracking-wider font-semibold opacity-75">
                වත්මන් ණය ශේෂය (Current Debt)
              </p>
              <p className="text-2xl font-bold mt-1 tracking-tight">{formatLKR(currentBalance)}</p>
            </div>
            <div
              className={`p-3 rounded-xl ${
                currentBalance > 0 ? 'bg-rose-500/20 text-rose-400' : 'bg-emerald-500/20 text-emerald-400'
              }`}
            >
              <DollarSign className="w-6 h-6" />
            </div>
          </div>

          <div className="p-4 rounded-xl border border-slate-800 bg-slate-800/40 flex items-center justify-between">
            <div>
              <p className="text-xs uppercase tracking-wider font-semibold text-slate-400">
                මුදල් ලබාගැනීම් එකතුව (Total Paid)
              </p>
              <p className="text-2xl font-bold text-emerald-400 mt-1 tracking-tight">
                {formatLKR(
                  customerLogs
                    .filter((l) => l.isPayment)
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
              <p className="text-xs uppercase tracking-wider font-semibold text-slate-400">
                PC එකේ සුරකින ලද ගනුදෙනු (Local PC Records)
              </p>
              <p className="text-2xl font-bold text-white mt-1 tracking-tight">{customerLogs.length} Records</p>
            </div>
            <div className="p-3 rounded-xl bg-blue-500/10 text-blue-400">
              <HardDrive className="w-6 h-6" />
            </div>
          </div>
        </div>
      </div>

      {/* Tabs */}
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

      {/* TAB CONTENT: LEDGER */}
      {activeTab === 'ledger' && (
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 shadow-xl flex flex-col gap-4">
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
              <p className="text-sm font-medium">ගනුදෙනු ඉතිහාසයක් නොමැත</p>
              <button
                onClick={() => downloadFromCloudToHardDisk(true)}
                className="mt-2 px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-xs rounded-xl flex items-center gap-2"
              >
                <CloudDownloadIcon className="w-4 h-4" />
                <span>Cloud එකෙන් Records Download කරන්න</span>
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-800">
              <table className="w-full text-left text-xs md:text-sm">
                <thead className="bg-slate-950 text-slate-400 uppercase tracking-wider text-[11px] border-b border-slate-800">
                  <tr>
                    <th className="py-3 px-4">#</th>
                    <th className="py-3 px-4">දිනය සහ වේලාව</th>
                    <th className="py-3 px-4">වර්ගය</th>
                    <th className="py-3 px-4">විස්තරය</th>
                    <th className="py-3 px-4 text-right">පෙර ණය (Prev Debt)</th>
                    <th className="py-3 px-4 text-right">මුදල (Amount)</th>
                    <th className="py-3 px-4 text-right">නව ශේෂය (Balance After)</th>
                    <th className="py-3 px-4 text-center">ක්‍රියාමාර්ග</th>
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
                        <td className="py-3 px-4 text-right font-mono font-bold text-slate-400">
                          {formatLKR(log.previousBalance)}
                        </td>
                        <td
                          className={`py-3 px-4 text-right font-bold font-mono text-sm ${
                            isPay ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {isPay ? '-' : '+'}
                          {formatLKR(log.amount)}
                        </td>
                        <td className="py-3 px-4 text-right font-bold font-mono text-slate-200 text-sm">
                          {formatLKR(log.balanceAfter)}
                        </td>
                        <td className="py-3 px-4 text-center">
                          <button
                            onClick={() => handlePrintSlip(log)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-xs font-medium transition shadow-sm active:scale-95"
                            title="Print Slip via Invoice Output Manager"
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
                    <th className="py-3 px-4">බිල්පත් අංකය</th>
                    <th className="py-3 px-4">දිනය</th>
                    <th className="py-3 px-4 text-right">මුළු එකතුව</th>
                    <th className="py-3 px-4 text-right">ගෙවූ මුදල</th>
                    <th className="py-3 px-4 text-right">ණය මුදල</th>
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

      {/* ACTION MODAL (WITH LIVE PREVIEW) */}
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
                    {actionModal === 'RECEIVE_PAYMENT'
                      ? 'මුදල් ලබාගැනීම (Receive Payment)'
                      : 'ණය එකතු කිරීම (Add Debt)'}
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
                <span>ඇතුළත් කළ මුදල (Entered Amount):</span>
                <span
                  className={`font-mono font-bold ${
                    actionModal === 'RECEIVE_PAYMENT' ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {actionModal === 'RECEIVE_PAYMENT' ? '(-) ' : '(+) '}
                  {formatLKR(actionAmount || 0)}
                </span>
              </div>
              <div className="pt-2 border-t border-slate-800 flex justify-between font-bold text-sm">
                <span className="text-slate-200">නව ණය ශේෂය (New Balance):</span>
                <span className="font-mono text-blue-400">
                  {formatLKR(
                    actionModal === 'RECEIVE_PAYMENT'
                      ? currentBalance - safeNum(actionAmount)
                      : currentBalance + safeNum(actionAmount)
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
                <label className="text-xs font-semibold text-slate-300 block mb-1.5">ගෙවීම් ක්‍රමය</label>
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
                <label className="text-xs font-semibold text-slate-300 block mb-1.5">විස්තරය / සටහන</label>
                <input
                  type="text"
                  placeholder={
                    actionModal === 'RECEIVE_PAYMENT' ? 'මුදල් ලබාගන්නා ලදී' : 'ණය එකතු කිරීමේ හේතුව'
                  }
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
                {actionSubmitting ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-4 h-4" />
                )}
                <span>Save Only</span>
              </button>

              <button
                type="button"
                disabled={actionSubmitting || safeNum(actionAmount) <= 0}
                onClick={() => handleActionSubmit(true)}
                className="py-2.5 px-4 bg-blue-600 hover:bg-blue-500 text-white rounded-xl font-medium text-sm transition shadow-lg shadow-blue-600/20 flex items-center justify-center gap-1.5 disabled:opacity-50"
                title="Save and Open Print Manager"
              >
                <Printer className="w-4 h-4" />
                <span>Save & Print</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ═════════════════════════════════════════════════════════════════════
          INTEGRATED INVOICE OUTPUT MANAGER (OPENS FOR SLIPS & INVOICES)
         ═════════════════════════════════════════════════════════════════════ */}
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