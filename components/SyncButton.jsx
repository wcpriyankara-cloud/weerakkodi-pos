'use client';
// components/SyncButton.jsx · v2.5 (Sales Returns + Customer Transactions + Live Cloud Merge + Draggable Floating UI)
// 🛡️ Strict Multi-Tenant Isolation: Only logged-in user's data is synced, exported, or restored.
// 🔄 Continuous 10s auto-sync loop + Real-time onSnapshot + Folder/File Picker JSON export.
// ✅ Aligned 100% with return/page.jsx and UserCloudBackup.jsx

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { db, auth, getDb, app } from '@/lib/firebase';
import {
  collection,
  doc,
  setDoc,
  getDocs,
  query,
  where,
  onSnapshot,
  getFirestore,
} from 'firebase/firestore';
import localDb from '@/lib/localDb';
import { onAuthStateChanged } from 'firebase/auth';

// ══════════════════════════════════════════════════════════════
// SAFE FIRESTORE DB RESOLVER
// ══════════════════════════════════════════════════════════════
const getSafeFirestoreDb = () => {
  try {
    if (db && typeof db === 'object' && typeof db.type === 'string') return db;
    const directDb = getDb();
    if (directDb && typeof directDb === 'object') return directDb;
    if (app) return getFirestore(app);
  } catch (e) {}
  return db || null;
};

// ══════════════════════════════════════════════════════════════
// DATA SANITIZER FOR FIRESTORE
// ══════════════════════════════════════════════════════════════
const sanitizeForFirestore = (val) => {
  if (val === undefined || typeof val === 'function' || typeof val === 'symbol') {
    return null;
  }
  if (val === null || typeof val !== 'object') {
    if (typeof val === 'number' && (isNaN(val) || !isFinite(val))) {
      return 0;
    }
    return val;
  }
  if (val instanceof Date) {
    return val.toISOString();
  }
  if (val && typeof val === 'object' && (val.constructor?.name === 'FieldValue' || val._delegate)) {
    return val;
  }
  if (Array.isArray(val)) {
    return val
      .map(sanitizeForFirestore)
      .filter((item) => item !== null && item !== undefined);
  }
  const cleaned = {};
  for (const [key, value] of Object.entries(val)) {
    if (key === '_synced' || key === 'synced' || key === '_localSaved') continue;
    if (value !== undefined && typeof value !== 'function' && typeof value !== 'symbol') {
      const sanitizedVal = sanitizeForFirestore(value);
      if (sanitizedVal !== null && sanitizedVal !== undefined) {
        cleaned[key] = sanitizedVal;
      }
    }
  }
  return cleaned;
};

/* ═══════════════════════════════════════
   SAFE DEXIE DATABASE HELPERS
═══════════════════════════════════════ */
const ensureDbOpen = async () => {
  if (!localDb) return false;
  try {
    if (!localDb.isOpen()) {
      await localDb.open();
    }
    return true;
  } catch (err) {
    try {
      if (typeof localDb.open === 'function') {
        await localDb.open();
        return true;
      }
    } catch (retryErr) {}
    return false;
  }
};

const getSafeDocs = async (table) => {
  if (!table || !localDb) return [];
  try {
    const isOpen = await ensureDbOpen();
    if (!isOpen) return [];
    return await table.toArray();
  } catch (err) {
    return [];
  }
};

const safePut = async (table, record) => {
  if (!table || !localDb) return;
  try {
    const isOpen = await ensureDbOpen();
    if (!isOpen) return;
    await table.put(record);
  } catch (err) {}
};

const safeBulkPut = async (table, records) => {
  if (!table || !records || !records.length || !localDb) return;
  try {
    const isOpen = await ensureDbOpen();
    if (!isOpen) return;
    await table.bulkPut(records);
  } catch (err) {}
};

// ══════════════════════════════════════════════════════════════
// WINDOWS FOLDER & FILE PICKER (PC, USB, GOOGLE DRIVE)
// ══════════════════════════════════════════════════════════════
const saveJsonFileWithPicker = async (fileName, jsonContent) => {
  // 1. Electron Native Save As Dialog
  if (typeof window !== 'undefined' && window.electronAPI?.saveBackupFile) {
    try {
      const res = await window.electronAPI.saveBackupFile({ fileName, content: jsonContent });
      if (res && res.success) return { success: true, path: res.filePath || fileName };
      if (res && res.canceled) return { cancelled: true };
    } catch (e) {
      console.warn('[SyncButton] Electron save error:', e);
    }
  }

  // 2. Windows File System Access API (Save As Dialog: C:, D:, USB, Google Drive)
  if (typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: fileName,
        types: [
          {
            description: 'JSON User Backup (*.json)',
            accept: { 'application/json': ['.json'] },
          },
        ],
      });
      const writable = await handle.createWritable();
      await writable.write(jsonContent);
      await writable.close();
      return { success: true, path: handle.name };
    } catch (saveErr) {
      if (saveErr?.name === 'AbortError') return { cancelled: true };
    }
  }

  // 3. Fallback: Browser Download
  try {
    const blob = new Blob([jsonContent], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return { success: true, path: fileName };
  } catch (err) {
    return { success: false, error: err?.message || String(err) };
  }
};

export default function SyncButton() {
  const [isDuplicate, setIsDuplicate]   = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing]           = useState(false);
  const [fbUser, setFbUser]             = useState(null);
  const [statusMsg, setStatusMsg]       = useState('');
  const [showMenu, setShowMenu]         = useState(false);

  const fileInputRef = useRef(null);
  const isSyncingRef = useRef(false);
  const quotaCooldownRef = useRef(0);

  // Prevent multiple floating buttons
  useEffect(() => {
    if (typeof window !== 'undefined') {
      if (window.__SYNC_BTN_MOUNTED__) {
        setIsDuplicate(true);
      } else {
        window.__SYNC_BTN_MOUNTED__ = true;
      }
    }
    return () => {
      if (typeof window !== 'undefined' && !isDuplicate) {
        window.__SYNC_BTN_MOUNTED__ = false;
      }
    };
  }, [isDuplicate]);

  // Position Dragging
  const [position, setPosition]       = useState({ x: null, y: null });
  const [isDragging, setIsDragging]   = useState(false);
  const dragStartRef                  = useRef({ x: 0, y: 0 });
  const initialPosRef                 = useRef({ x: 0, y: 0 });
  const hasDraggedRef                 = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined' || isDuplicate) return;
    const savedPos = localStorage.getItem('sync_button_pos');
    if (savedPos) {
      try {
        const parsed = JSON.parse(savedPos);
        const clampedX = Math.max(10, Math.min(window.innerWidth - 220, parsed.x));
        const clampedY = Math.max(10, Math.min(window.innerHeight - 80, parsed.y));
        setPosition({ x: clampedX, y: clampedY });
        return;
      } catch (e) {}
    }
    setPosition({
      x: Math.max(10, window.innerWidth - 220),
      y: Math.max(10, window.innerHeight - 80),
    });
  }, [isDuplicate]);

  useEffect(() => {
    if (isDuplicate) return;
    const unsub = onAuthStateChanged(auth, (u) => setFbUser(u));
    return () => unsub();
  }, [isDuplicate]);

  const activeUid = fbUser?.uid || auth?.currentUser?.uid || null;

  const isItemUnsynced = (item) => {
    if (!item) return false;
    if (item._synced === false || item.synced === false || item.synced === 0 || item._localSaved === true) {
      return true;
    }
    return !item.synced && item._synced !== true;
  };

  // ══════════════════════════════════════════════════════════════
  // 1. 🛡️ DOWNLOAD / PULL CLOUD -> LOCAL PC HARD DISK (USER-ONLY)
  // ══════════════════════════════════════════════════════════════
  const downloadCloudToLocal = useCallback(async (forcedUid) => {
    const uidToUse = String(forcedUid || activeUid || '').trim();
    if (!uidToUse || !navigator.onLine || !localDb) return { success: false, total: 0 };

    const firestore = getSafeFirestoreDb();
    if (!firestore) return { success: false, total: 0 };

    const dbOpen = await ensureDbOpen();
    if (!dbOpen) return { success: false, total: 0 };

    let totalDownloaded = 0;
    const syncTargets = [
      {
        col: 'items',
        table: localDb.items,
        customMap: (id, d) => ({
          id,
          docId: id,
          ...d,
          currentStock: d.currentStock ?? d.stock ?? 0,
        }),
      },
      { col: 'customers', table: localDb.customers },
      { col: 'customerLoans', table: localDb.customerLoans },
      { col: 'customerTransactions', table: localDb.customerTransactions },
      { col: 'invoices', table: localDb.invoices },
      { col: 'returns', table: localDb.returns }, // ✅ Sales returns
      { col: 'purchases', table: localDb.purchases },
      { col: 'purchase-returns', table: localDb['purchase-returns'] || localDb.purchaseReturns },
      { col: 'suppliers', table: localDb.suppliers },
      { col: 'payments', table: localDb.payments },
      { col: 'cashTransactions', table: localDb.cashTransactions },
      { col: 'bankAccounts', table: localDb.bankAccounts },
    ];

    for (const target of syncTargets) {
      if (!target.table) continue;
      try {
        const q1 = query(collection(firestore, target.col), where('uid', '==', uidToUse));
        const snap1 = await getDocs(q1);

        const docsMap = new Map();
        snap1.docs.forEach((d) => docsMap.set(d.id, d.data()));

        try {
          const q2 = query(collection(firestore, target.col), where('userId', '==', uidToUse));
          const snap2 = await getDocs(q2);
          snap2.docs.forEach((d) => {
            if (!docsMap.has(d.id)) docsMap.set(d.id, d.data());
          });
        } catch (e) {}

        const docsToSave = [];
        for (const [docId, rawData] of docsMap.entries()) {
          const mapped = target.customMap ? target.customMap(docId, rawData) : { id: docId, ...rawData };
          docsToSave.push({
            ...mapped,
            id: String(mapped.id || docId),
            docId: String(mapped.docId || docId),
            uid: uidToUse,
            synced: 1,
            _synced: true,
            _localSaved: false,
          });
        }

        if (docsToSave.length > 0) {
          await safeBulkPut(target.table, docsToSave);
          totalDownloaded += docsToSave.length;
        }
      } catch (err) {
        console.warn(`[SyncButton] Download error for ${target.col}:`, err?.message || err);
      }
    }

    return { success: true, total: totalDownloaded };
  }, [activeUid]);

  // ══════════════════════════════════════════════════════════════
  // 2. AUTO-UPLOAD LOCAL -> CLOUD (LOGGED-IN USER ONLY)
  // ══════════════════════════════════════════════════════════════
  const autoUploadLocalToCloud = useCallback(async () => {
    if (isSyncingRef.current || !activeUid) return;
    if (Date.now() < quotaCooldownRef.current) return;
    if (!navigator.onLine || !localDb) return;

    const firestore = getSafeFirestoreDb();
    if (!firestore) return;

    const dbOpen = await ensureDbOpen();
    if (!dbOpen) return;

    isSyncingRef.current = true;
    try {
      const syncTargets = [
        { table: localDb.items,                                col: 'items',                idKey: 'id' },
        { table: localDb.customers,                            col: 'customers',            idKey: 'id' },
        { table: localDb.customerLoans,                        col: 'customerLoans',        idKey: 'id' },
        { table: localDb.customerTransactions,                 col: 'customerTransactions', idKey: 'id' },
        { table: localDb.invoices,                             col: 'invoices',             idKey: 'id' },
        { table: localDb.returns,                              col: 'returns',              idKey: 'id' }, // ✅ Sales returns
        { table: localDb.purchases,                            col: 'purchases',            idKey: 'id' },
        { table: localDb['purchase-returns'] || localDb.purchaseReturns, col: 'purchase-returns', idKey: 'id' },
        { table: localDb.suppliers,                            col: 'suppliers',            idKey: 'id' },
        { table: localDb.payments,                             col: 'payments',             idKey: 'id' },
        { table: localDb.cashTransactions,                     col: 'cashTransactions',     idKey: 'id' },
        { table: localDb.bankAccounts,                         col: 'bankAccounts',         idKey: 'id' },
      ];

      const nowIso = new Date().toISOString();
      let totalUnsynced = 0;

      for (const target of syncTargets) {
        if (!target.table) continue;
        const allLocal = await getSafeDocs(target.table);

        const unsynced = allLocal.filter((r) =>
          (String(r.uid || r.userId || '').trim() === activeUid || r.uid === 'pos_local_user' || !r.uid) &&
          isItemUnsynced(r)
        );

        totalUnsynced += unsynced.length;

        const batch = unsynced.slice(0, 20);
        for (const item of batch) {
          try {
            const rawId = item[target.idKey] || item.returnId || item.docId || item.localId || item.firestoreId;
            if (!rawId) continue;
            const docId = String(rawId).replace(/[/\\#?]/g, '_');

            const syncedRecord = {
              ...item,
              id: docId,
              docId,
              uid: activeUid,
              synced: 1,
              _synced: true,
              _localSaved: false,
              syncedAt: nowIso,
              updatedAt: item.updatedAt || nowIso,
            };

            const cleanDoc = sanitizeForFirestore(syncedRecord);
            const docRef = doc(firestore, target.col, docId);

            await setDoc(docRef, cleanDoc, { merge: true });
            await safePut(target.table, syncedRecord);
            totalUnsynced = Math.max(0, totalUnsynced - 1);
          } catch (e) {
            if (e?.code === 'resource-exhausted') {
              quotaCooldownRef.current = Date.now() + 60000;
              break;
            }
          }
        }
      }

      setPendingCount(totalUnsynced);
    } catch (e) {
    } finally {
      isSyncingRef.current = false;
    }
  }, [activeUid]);

  // ══════════════════════════════════════════════════════════════
  // 3. REAL-TIME CLOUD -> LOCAL LISTENERS (MULTI-DEVICE DATA AUTO-SYNC)
  // ══════════════════════════════════════════════════════════════
  useEffect(() => {
    if (isDuplicate || !navigator.onLine || !activeUid) return;

    const firestore = getSafeFirestoreDb();
    if (!firestore) return;

    const unsubs = [];

    const setupListener = (colName, localTable, customMapping) => {
      if (!localTable) return;
      try {
        const q = query(collection(firestore, colName), where('uid', '==', activeUid));

        const unsub = onSnapshot(
          q,
          (snapshot) => {
            const docsToPut = [];
            snapshot.docChanges().forEach((change) => {
              if (change.type === 'added' || change.type === 'modified') {
                const data = change.doc.data();
                if (String(data.uid || data.userId || '').trim() !== activeUid) return;

                docsToPut.push(
                  customMapping
                    ? customMapping(change.doc.id, data)
                    : {
                        id: change.doc.id,
                        docId: change.doc.id,
                        ...data,
                        uid: activeUid,
                        synced: 1,
                        _synced: true,
                        _localSaved: false,
                      }
                );
              }
            });

            if (docsToPut.length > 0) {
              safeBulkPut(localTable, docsToPut);
            }
          },
          () => {}
        );
        unsubs.push(unsub);
      } catch (err) {}
    };

    setupListener('items', localDb.items, (id, data) => ({
      id,
      docId: id,
      ...data,
      uid: activeUid,
      currentStock: data.currentStock ?? data.stock ?? 0,
      synced: 1,
      _synced: true,
      _localSaved: false,
    }));
    setupListener('customers', localDb.customers);
    setupListener('customerLoans', localDb.customerLoans);
    setupListener('customerTransactions', localDb.customerTransactions);
    setupListener('invoices', localDb.invoices);
    setupListener('returns', localDb.returns); // ✅ Realtime listener for returns
    setupListener('purchases', localDb.purchases);
    setupListener('purchase-returns', localDb['purchase-returns'] || localDb.purchaseReturns);
    setupListener('suppliers', localDb.suppliers);
    setupListener('payments', localDb.payments);
    setupListener('cashTransactions', localDb.cashTransactions);
    setupListener('bankAccounts', localDb.bankAccounts);

    return () => {
      unsubs.forEach((unsub) => unsub && unsub());
    };
  }, [isDuplicate, activeUid]);

  // Continuous background auto-sync loop
  useEffect(() => {
    if (isDuplicate || !activeUid) return;

    autoUploadLocalToCloud();
    const interval = setInterval(() => {
      autoUploadLocalToCloud();
    }, 10000);

    const handleOnline = () => {
      setStatusMsg('🌐 Online! Auto-Syncing...');
      downloadCloudToLocal(activeUid).then(() => autoUploadLocalToCloud());
      setTimeout(() => setStatusMsg(''), 4000);
    };

    window.addEventListener('online', handleOnline);
    return () => {
      clearInterval(interval);
      window.removeEventListener('online', handleOnline);
    };
  }, [autoUploadLocalToCloud, downloadCloudToLocal, isDuplicate, activeUid]);

  const handleManualSyncNow = async () => {
    if (!activeUid) {
      alert('කරුණාකර පළමුව Login වන්න.');
      return;
    }
    setSyncing(true);
    setStatusMsg('📥 Cloud ➔ PC Hard Disk Download වෙමින්...');
    try {
      const dlResult = await downloadCloudToLocal(activeUid);
      setStatusMsg('📤 PC ➔ Cloud Upload වෙමින්...');
      await autoUploadLocalToCloud();
      setStatusMsg(`✅ Sync සාර්ථකයි! (${dlResult.total} Cloud Records Download විය)`);
    } catch (e) {
      setStatusMsg('⚠️ Sync දෝෂයක්: ' + (e?.message || e));
    } finally {
      setSyncing(false);
      setTimeout(() => setStatusMsg(''), 4000);
    }
  };

  const handleOnlyDownloadCloud = async () => {
    if (!activeUid) {
      alert('කරුණාකර පළමුව Login වන්න.');
      return;
    }
    setSyncing(true);
    setStatusMsg('📥 Firebase Cloud දත්ත PC එකට බාගත වෙමින්...');
    try {
      const res = await downloadCloudToLocal(activeUid);
      setStatusMsg(`✅ Cloud දත්ත ${res.total}ක් PC Hard Disk එකට Save විය!`);
      alert(`🎉 බාගත කිරීම සාර්ථකයි!\n\n☁️ Cloud වෙතින් PC Hard Disk එකට Records ${res.total}ක් සාර්ථකව ඇතුළත් විය.`);
    } catch (e) {
      alert('Download දෝෂයක්: ' + (e?.message || e));
    } finally {
      setSyncing(false);
      setTimeout(() => setStatusMsg(''), 4000);
    }
  };

  // ══════════════════════════════════════════════════════════════
  // 4. 💾 EXPORT WITH LIVE CLOUD MERGE (MULTI-DEVICE DATA PRESERVED)
  // ══════════════════════════════════════════════════════════════
  const handleExportLocalToFile = async () => {
    if (!localDb || !activeUid) {
      alert('කරුණාකර පළමුව Login වන්න.');
      return;
    }

    setSyncing(true);
    try {
      // Auto-fetch any data added from other devices into local database
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        setStatusMsg('🔄 Cloud දත්ත පරීක්ෂා කරමින්...');
        try {
          await downloadCloudToLocal(activeUid);
        } catch (e) {}
      }

      const localExport = {
        _backupMeta: {
          system: 'Weerakkodi POS',
          version: '2.5',
          exportedAt: new Date().toISOString(),
          userUid: activeUid,
          userEmail: fbUser?.email || '',
          multiDeviceSynced: true,
        },
      };

      const tables = [
        { name: 'items', table: localDb.items, label: 'Items' },
        { name: 'customers', table: localDb.customers, label: 'Customers' },
        { name: 'customerLoans', table: localDb.customerLoans, label: 'Loans' },
        { name: 'customerTransactions', table: localDb.customerTransactions, label: 'Customer Transactions' },
        { name: 'invoices', table: localDb.invoices, label: 'Invoices' },
        { name: 'returns', table: localDb.returns, label: 'Sales Returns' }, // ✅ Sales returns
        { name: 'purchases', table: localDb.purchases, label: 'Purchases' },
        { name: 'purchase-returns', table: localDb['purchase-returns'] || localDb.purchaseReturns, label: 'Purchase Returns' },
        { name: 'suppliers', table: localDb.suppliers, label: 'Suppliers' },
        { name: 'payments', table: localDb.payments, label: 'Payments' },
        { name: 'cashTransactions', table: localDb.cashTransactions, label: 'Cash Transactions' },
        { name: 'bankAccounts', table: localDb.bankAccounts, label: 'Bank Accounts' },
      ];

      let totalRecords = 0;
      for (const t of tables) {
        if (!t.table) continue;
        setStatusMsg(`💾 ${t.label} කියවමින්...`);
        const docs = await getSafeDocs(t.table);
        // STRICT USER ISOLATION
        const userDocs = docs.filter((d) => d && String(d.uid || d.userId || '').trim() === activeUid);
        localExport[t.name] = userDocs;
        totalRecords += userDocs.length;
      }

      if (totalRecords === 0) {
        alert('⚠️ ඔබගේ ගිණුමේ කිසිදු Record එකක් නොමැත.');
        return;
      }

      const now = new Date();
      const dateStr = now.toISOString().slice(0, 10);
      const timeStr = `${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}`;
      const shortUid = activeUid.slice(0, 8);
      const fileName = `POS_Backup_${shortUid}_${dateStr}_${timeStr}.json`;

      const saveRes = await saveJsonFileWithPicker(fileName, JSON.stringify(localExport, null, 2));

      if (saveRes?.cancelled) {
        setStatusMsg('ℹ️ සුරැකීම අවලංගු විය.');
        return;
      }

      if (saveRes?.success) {
        const savedPath = saveRes.path || fileName;
        setStatusMsg(`🎉 Records ${totalRecords}ක් Save විය!`);
        alert(`🎉 Backup සාර්ථකයි!\n\n👤 User: ${shortUid}\n📦 මුළු Records: ${totalRecords}\n📁 File: ${savedPath}\n\n(වෙනත් Device වලින් ඇතුළත් කළ Cloud දත්තද ඇතුළත්ව Save විය)`);
      }
    } catch (e) {
      alert('Local Export දෝෂයක්: ' + (e?.message || e));
    } finally {
      setSyncing(false);
      setTimeout(() => setStatusMsg(''), 3000);
    }
  };

  const processRestoreFile = async (file) => {
    if (!file || !localDb || !activeUid) return;

    setSyncing(true);
    setStatusMsg('📂 Backup File කියවමින්...');

    try {
      const text = await file.text();
      let rawParsed;
      try {
        rawParsed = JSON.parse(text);
      } catch {
        alert('⚠️ මෙය වලංගු JSON File එකක් නොවේ!');
        return;
      }

      // Support both { data: { ... } } and flat { items: [ ... ] } formats
      const parsed = rawParsed.data && typeof rawParsed.data === 'object' ? rawParsed.data : rawParsed;

      const restoreMap = [
        { key: 'items', table: localDb.items, label: 'Items' },
        { key: 'customers', table: localDb.customers, label: 'Customers' },
        { key: 'customerLoans', table: localDb.customerLoans, label: 'Loans' },
        { key: 'customerTransactions', table: localDb.customerTransactions, label: 'Customer Transactions' },
        { key: 'invoices', table: localDb.invoices, label: 'Invoices' },
        { key: 'returns', table: localDb.returns, label: 'Sales Returns' }, // ✅ Sales returns
        { key: 'purchases', table: localDb.purchases, label: 'Purchases' },
        { key: 'purchase-returns', table: localDb['purchase-returns'] || localDb.purchaseReturns, label: 'Purchase Returns' },
        { key: 'suppliers', table: localDb.suppliers, label: 'Suppliers' },
        { key: 'payments', table: localDb.payments, label: 'Payments' },
        { key: 'cashTransactions', table: localDb.cashTransactions, label: 'Cash Transactions' },
        { key: 'bankAccounts', table: localDb.bankAccounts, label: 'Bank Accounts' },
      ];

      const CHUNK = 500;
      const summaryLines = [];
      const restoredByTable = [];

      for (const r of restoreMap) {
        const records = Array.isArray(parsed[r.key]) ? parsed[r.key] : [];
        if (!records.length || !r.table) continue;

        const normalized = records.map((rec, idx) => {
          const id = String(rec.id || rec.docId || rec.returnId || `${r.key}_${Date.now()}_${idx}`);
          return {
            ...rec,
            id,
            docId: id,
            uid: activeUid,
            userId: activeUid,
            synced: rec.synced ?? 1,
            _synced: rec._synced ?? true,
            _localSaved: false,
          };
        });

        for (let i = 0; i < normalized.length; i += CHUNK) {
          await safeBulkPut(r.table, normalized.slice(i, i + CHUNK));
          const done = Math.min(i + CHUNK, normalized.length);
          setStatusMsg(`⚡ ${r.label} Load වෙමින්: ${done}/${normalized.length}...`);
          await new Promise((res) => setTimeout(res, 10));
        }

        summaryLines.push(`✅ ${r.label}: ${normalized.length}`);
        restoredByTable.push({ table: r.table, records: normalized });
      }

      const totalRestored = restoredByTable.reduce((s, x) => s + x.records.length, 0);
      alert(`🎉 Backup Restore සාර්ථකයි!\n\n${summaryLines.join('\n')}\n\n📦 මුළු Records: ${totalRestored}`);

      if (totalRestored > 0 && confirm('Restore කළ Records Cloud (Firebase) එකටත් Sync කරන්නද?')) {
        for (const { table, records } of restoredByTable) {
          const flagged = records.map((r) => ({ ...r, synced: 0, _synced: false, uid: activeUid, userId: activeUid }));
          await safeBulkPut(table, flagged);
        }
        await autoUploadLocalToCloud();
      }
    } catch (e) {
      alert('Restore දෝෂයක්: ' + (e?.message || e));
    } finally {
      setSyncing(false);
      setTimeout(() => setStatusMsg(''), 4000);
    }
  };

  const handleRestoreFromFile = async () => {
    if (syncing) return;
    if (typeof window !== 'undefined' && 'showOpenFilePicker' in window) {
      try {
        const [handle] = await window.showOpenFilePicker({
          types: [{ description: 'POS JSON Backup (*.json)', accept: { 'application/json': ['.json'] } }],
          multiple: false,
        });
        const file = await handle.getFile();
        await processRestoreFile(file);
        return;
      } catch (err) {
        if (err?.name === 'AbortError') return;
      }
    }
    fileInputRef.current?.click();
  };

  // Dragging event handlers
  const handlePointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    dragStartRef.current = { x: clientX, y: clientY };
    initialPosRef.current = { ...position };
    hasDraggedRef.current = false;
    setIsDragging(true);
  };

  useEffect(() => {
    if (!isDragging || isDuplicate) return;
    const handlePointerMove = (e) => {
      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const clientY = e.touches ? e.touches[0].clientY : e.clientY;
      const deltaX = clientX - dragStartRef.current.x;
      const deltaY = clientY - dragStartRef.current.y;
      if (Math.abs(deltaX) > 4 || Math.abs(deltaY) > 4) {
        hasDraggedRef.current = true;
      }
      const newX = Math.max(10, Math.min(window.innerWidth - 220, initialPosRef.current.x + deltaX));
      const newY = Math.max(10, Math.min(window.innerHeight - 80, initialPosRef.current.y + deltaY));
      setPosition({ x: newX, y: newY });
    };

    const handlePointerUp = () => {
      setIsDragging(false);
      if (hasDraggedRef.current) {
        localStorage.setItem('sync_button_pos', JSON.stringify(position));
      }
    };

    window.addEventListener('mousemove', handlePointerMove);
    window.addEventListener('mouseup', handlePointerUp);
    window.addEventListener('touchmove', handlePointerMove, { passive: false });
    window.addEventListener('touchend', handlePointerUp);

    return () => {
      window.removeEventListener('mousemove', handlePointerMove);
      window.removeEventListener('mouseup', handlePointerUp);
      window.removeEventListener('touchmove', handlePointerMove);
      window.removeEventListener('touchend', handlePointerUp);
    };
  }, [isDragging, position, isDuplicate]);

  if (isDuplicate || position.x === null || position.y === null) return null;

  const isTopHalf = position.y < (typeof window !== 'undefined' ? window.innerHeight / 2 : 400);

  return (
    <div
      style={{
        position: 'fixed',
        left: `${position.x}px`,
        top: `${position.y}px`,
        zIndex: 9999,
        userSelect: 'none',
        touchAction: 'none',
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        style={{ display: 'none' }}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) await processRestoreFile(file);
        }}
      />

      {statusMsg && (
        <div
          style={{
            position: 'absolute',
            [isTopHalf ? 'top' : 'bottom']: '55px',
            right: '0',
            backgroundColor: '#1e293b',
            color: '#fff',
            padding: '8px 14px',
            borderRadius: '8px',
            fontSize: '13px',
            whiteSpace: 'nowrap',
            boxShadow: '0 4px 12px rgba(0,0,0,0.2)',
            border: '1px solid #334155',
          }}
        >
          {statusMsg}
        </div>
      )}

      {showMenu && (
        <div
          style={{
            position: 'absolute',
            [isTopHalf ? 'top' : 'bottom']: '55px',
            right: '0',
            backgroundColor: '#ffffff',
            borderRadius: '12px',
            boxShadow: '0 10px 25px rgba(0,0,0,0.25)',
            border: '1px solid #cbd5e1',
            padding: '8px',
            minWidth: '280px',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
          }}
        >
          {/* Full Bi-Directional Sync */}
          <button
            onClick={() => { setShowMenu(false); handleManualSyncNow(); }}
            disabled={syncing}
            style={{
              padding: '10px 14px',
              backgroundColor: '#2563eb',
              color: '#fff',
              border: 'none',
              borderRadius: '8px',
              fontWeight: '600',
              cursor: 'pointer',
              textAlign: 'left',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: '13px',
            }}
          >
            <span>⚡ Full Sync Now ({pendingCount})</span>
            <small style={{ opacity: 0.85 }}>Cloud ⇄ Local</small>
          </button>

          {/* Direct Download Cloud to PC */}
          <button
            onClick={() => { setShowMenu(false); handleOnlyDownloadCloud(); }}
            disabled={syncing}
            style={{
              padding: '10px 14px',
              backgroundColor: '#0284c7',
              color: '#fff',
              border: 'none',
              borderRadius: '8px',
              fontWeight: '600',
              cursor: 'pointer',
              textAlign: 'left',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: '13px',
            }}
          >
            <span>📥 Download Cloud Data</span>
            <small style={{ opacity: 0.85 }}>Cloud ➔ PC</small>
          </button>

          {/* 💾 Backup to File (PC, USB, Google Drive) */}
          <button
            onClick={() => { setShowMenu(false); handleExportLocalToFile(); }}
            disabled={syncing}
            style={{
              padding: '10px 14px',
              backgroundColor: '#10b981',
              color: '#fff',
              border: 'none',
              borderRadius: '8px',
              fontWeight: '600',
              cursor: 'pointer',
              textAlign: 'left',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: '13px',
            }}
          >
            <span>💾 Save to PC / USB / Google Drive</span>
            <small style={{ opacity: 0.85 }}>PC ➔ JSON</small>
          </button>

          {/* Restore File */}
          <button
            onClick={() => { setShowMenu(false); handleRestoreFromFile(); }}
            disabled={syncing}
            style={{
              padding: '10px 14px',
              backgroundColor: '#ea580c',
              color: '#fff',
              border: 'none',
              borderRadius: '8px',
              fontWeight: '700',
              cursor: 'pointer',
              textAlign: 'left',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: '13px',
            }}
          >
            <span>📂 Restore Backup</span>
            <small style={{ opacity: 0.85 }}>JSON ➔ PC</small>
          </button>
        </div>
      )}

      <div
        onMouseDown={handlePointerDown}
        onTouchStart={handlePointerDown}
        onClick={() => { if (!hasDraggedRef.current) setShowMenu(!showMenu); }}
        style={{
          backgroundColor: pendingCount > 0 ? '#f59e0b' : '#10b981',
          color: '#ffffff',
          border: 'none',
          padding: '10px 18px',
          borderRadius: '30px',
          fontWeight: 'bold',
          cursor: isDragging ? 'grabbing' : syncing ? 'wait' : 'pointer',
          boxShadow: '0 4px 14px rgba(0,0,0,0.25)',
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          fontSize: '14px',
        }}
      >
        <span style={{ cursor: 'grab', fontSize: '16px', opacity: 0.8 }}>⋮⋮</span>
        <span>
          {syncing
            ? '⏳ Syncing...'
            : pendingCount > 0
            ? `🔄 Syncing (${pendingCount})`
            : `🟢 Synced (Equal)`}
        </span>
      </div>
    </div>
  );
}