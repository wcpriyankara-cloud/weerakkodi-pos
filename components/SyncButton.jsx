'use client';
// components/SyncButton.jsx · v4.5 (Universal Multi-Tenant Cloud Pull & Auto Single JSON Sync)
// 🛡️ Multi-collection alias scanner
// 📄 Auto-saves ALL system records to ONE Universal JSON File on Hard Disk
// 🔄 Continuous Auto-Sync + Instant Floating Action Bar

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { db, auth, getDb, app } from '@/lib/firebase';
import {
  collection,
  doc,
  setDoc,
  getDocs,
  query,
  where,
  getFirestore,
} from 'firebase/firestore';
import localDb from '@/lib/localDb';
import { onAuthStateChanged } from 'firebase/auth';
import { autoSaveSingleJsonDebounced, saveAllRecordsToSingleJson } from '@/lib/universalJsonStore';

const getSafeFirestoreDb = () => {
  try {
    if (db && typeof db === 'object' && typeof db.type === 'string') return db;
    const directDb = getDb();
    if (directDb && typeof directDb === 'object') return directDb;
    if (app) return getFirestore(app);
  } catch (e) {}
  return db || null;
};

// Clean Firestore Timestamp objects into pure JSON/ISO strings for IndexedDB
const sanitizeForDexie = (data) => {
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
        clean[key] = sanitizeForDexie(val);
      }
    } else {
      clean[key] = val;
    }
  }
  return clean;
};

const sanitizeForFirestore = (val) => {
  if (val === undefined || typeof val === 'function' || typeof val === 'symbol') return null;
  if (val === null || typeof val !== 'object') {
    if (typeof val === 'number' && (isNaN(val) || !isFinite(val))) return 0;
    return val;
  }
  if (val instanceof Date) return val.toISOString();
  if (val && typeof val === 'object' && (val.constructor?.name === 'FieldValue' || val._delegate)) return val;
  if (Array.isArray(val)) return val.map(sanitizeForFirestore).filter((item) => item !== null && item !== undefined);

  const cleaned = {};
  for (const [key, value] of Object.entries(val)) {
    if (key === '_synced' || key === 'synced' || key === '_localSaved') continue;
    if (value !== undefined && typeof value !== 'function' && typeof value !== 'symbol') {
      const sanitizedVal = sanitizeForFirestore(value);
      if (sanitizedVal !== null && sanitizedVal !== undefined) cleaned[key] = sanitizedVal;
    }
  }
  return cleaned;
};

const ensureDbOpen = async () => {
  if (!localDb) return false;
  try {
    if (!localDb.isOpen()) await localDb.open();
    return true;
  } catch (err) {
    return false;
  }
};

const safeBulkPut = async (table, records) => {
  if (!table || !records || !records.length || !localDb) return;
  try {
    const isOpen = await ensureDbOpen();
    if (!isOpen) return;
    await table.bulkPut(records);
  } catch (err) {
    for (const rec of records) {
      try {
        await table.put(rec);
      } catch (e) {
        const { id, ...rest } = rec;
        try {
          await table.add(rest);
        } catch (e2) {}
      }
    }
  }
};

// Multi-Collection Aliases
const TARGET_DEFINITIONS = [
  { key: 'items', firestoreCols: ['items', 'products'], localKeys: ['items', 'products'] },
  { key: 'customers', firestoreCols: ['customers'], localKeys: ['customers'] },
  {
    key: 'customerLoans',
    firestoreCols: ['customerLoans', 'customer_loans', 'loans', 'debts'],
    localKeys: ['customerLoans', 'customer_loans', 'loans', 'debts'],
  },
  {
    key: 'customerTransactions',
    firestoreCols: ['customerTransactions', 'customer_transactions', 'transactions'],
    localKeys: ['customerTransactions', 'customer_transactions', 'transactions', 'cashTransactions'],
  },
  {
    key: 'payments',
    firestoreCols: ['customerPayments', 'payments', 'creditPayments', 'settlements'],
    localKeys: ['customerPayments', 'customer_payments', 'payments', 'creditPayments', 'settlements'],
  },
  { key: 'invoices', firestoreCols: ['invoices', 'sales'], localKeys: ['invoices', 'sales'] },
  { key: 'returns', firestoreCols: ['returns', 'salesReturns', 'sales_returns'], localKeys: ['returns'] },
  { key: 'purchases', firestoreCols: ['purchases', 'grn'], localKeys: ['purchases', 'grn'] },
  { key: 'purchaseReturns', firestoreCols: ['purchase-returns', 'purchaseReturns'], localKeys: ['purchase-returns', 'purchaseReturns'] },
  { key: 'suppliers', firestoreCols: ['suppliers', 'vendors'], localKeys: ['suppliers', 'vendors'] },
  { key: 'cashTransactions', firestoreCols: ['cashTransactions', 'cash_transactions'], localKeys: ['cashTransactions'] },
  { key: 'bankAccounts', firestoreCols: ['bankAccounts', 'bank_accounts'], localKeys: ['bankAccounts'] },
];

export default function SyncButton() {
  const [isDuplicate, setIsDuplicate] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [fbUser, setFbUser] = useState(null);
  const [statusMsg, setStatusMsg] = useState('');
  const [showMenu, setShowMenu] = useState(false);

  const isSyncingRef = useRef(false);
  const quotaCooldownRef = useRef(0);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      if (window.__SYNC_BTN_MOUNTED__) {
        setIsDuplicate(true);
      } else {
        window.__SYNC_BTN_MOUNTED__ = true;
      }
    }
    return () => {
      if (typeof window !== 'undefined' && !isDuplicate) window.__SYNC_BTN_MOUNTED__ = false;
    };
  }, [isDuplicate]);

  // Position Dragging
  const [position, setPosition] = useState({ x: null, y: null });
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef({ x: 0, y: 0 });
  const initialPosRef = useRef({ x: 0, y: 0 });
  const hasDraggedRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined' || isDuplicate) return;
    const savedPos = localStorage.getItem('sync_button_pos');
    if (savedPos) {
      try {
        const parsed = JSON.parse(savedPos);
        setPosition({
          x: Math.max(10, Math.min(window.innerWidth - 220, parsed.x)),
          y: Math.max(10, Math.min(window.innerHeight - 80, parsed.y)),
        });
        return;
      } catch (e) {}
    }
    setPosition({ x: Math.max(10, window.innerWidth - 220), y: Math.max(10, window.innerHeight - 80) });
  }, [isDuplicate]);

  useEffect(() => {
    if (isDuplicate) return;
    const unsub = onAuthStateChanged(auth, (u) => setFbUser(u));
    return () => unsub();
  }, [isDuplicate]);

  const activeUid = fbUser?.uid || auth?.currentUser?.uid || 'local_user';

  // 1. UNIVERSAL DOWNLOAD CLOUD -> LOCAL PC HARD DISK + SINGLE JSON
  const downloadCloudToLocal = useCallback(
    async (forcedUid) => {
      const uidToUse = String(forcedUid || activeUid || 'local_user').trim();
      if (!navigator.onLine || !localDb) return { success: false, total: 0 };

      const firestore = getSafeFirestoreDb();
      if (!firestore) return { success: false, total: 0 };

      const dbOpen = await ensureDbOpen();
      if (!dbOpen) return { success: false, total: 0 };

      let totalDownloaded = 0;

      for (const target of TARGET_DEFINITIONS) {
        const docsMap = new Map();

        for (const colName of target.firestoreCols) {
          try {
            const q1 = query(collection(firestore, colName), where('uid', '==', uidToUse));
            const snap1 = await getDocs(q1);
            snap1.docs.forEach((d) => docsMap.set(d.id, d.data()));

            const q2 = query(collection(firestore, colName), where('userId', '==', uidToUse));
            const snap2 = await getDocs(q2);
            snap2.docs.forEach((d) => {
              if (!docsMap.has(d.id)) docsMap.set(d.id, d.data());
            });
          } catch (e) {}
        }

        if (target.key === 'customerTransactions') {
          try {
            const custQ = query(collection(firestore, 'customers'), where('uid', '==', uidToUse));
            const cSnap = await getDocs(custQ);
            for (const cDoc of cSnap.docs) {
              try {
                const subQ = collection(firestore, 'customers', cDoc.id, 'transactions');
                const subSnap = await getDocs(subQ);
                subSnap.docs.forEach((sDoc) => {
                  if (!docsMap.has(sDoc.id)) docsMap.set(sDoc.id, { ...sDoc.data(), customerId: cDoc.id });
                });
              } catch (se) {}
            }
          } catch (ce) {}
        }

        const docsToSave = [];
        for (const [docId, rawData] of docsMap.entries()) {
          const clean = sanitizeForDexie(rawData);
          docsToSave.push({
            ...clean,
            id: String(clean.id || docId),
            docId: String(clean.docId || docId),
            uid: uidToUse,
            userId: uidToUse,
            synced: 1,
            _synced: true,
            _localSaved: false,
          });
        }

        if (docsToSave.length > 0) {
          for (const localKey of target.localKeys) {
            if (localDb[localKey]) {
              await safeBulkPut(localDb[localKey], docsToSave);
            }
          }
          totalDownloaded += docsToSave.length;
        }
      }

      // Auto-save to Single JSON immediately
      try {
        await saveAllRecordsToSingleJson(uidToUse, fbUser?.email || null);
      } catch {}

      return { success: true, total: totalDownloaded };
    },
    [activeUid, fbUser]
  );

  // 2. AUTO-UPLOAD LOCAL -> CLOUD & AUTO UPDATE SINGLE JSON
  const autoUploadLocalToCloud = useCallback(async () => {
    if (isSyncingRef.current) return;
    if (Date.now() < quotaCooldownRef.current) return;
    if (!navigator.onLine || !localDb) return;

    const firestore = getSafeFirestoreDb();
    if (!firestore) return;

    const dbOpen = await ensureDbOpen();
    if (!dbOpen) return;

    isSyncingRef.current = true;
    try {
      const nowIso = new Date().toISOString();
      let totalUnsynced = 0;
      let uploadedCount = 0;

      for (const target of TARGET_DEFINITIONS) {
        const localTable = localDb[target.localKeys[0]];
        if (!localTable) continue;

        let allLocal = [];
        try {
          allLocal = await localTable.toArray();
        } catch (e) {
          continue;
        }

        const unsynced = allLocal.filter(
          (r) =>
            (String(r.uid || r.userId || '').trim() === activeUid || !r.uid || r.uid === 'local_user') &&
            (r._synced === false || r.synced === 0 || !r.synced)
        );

        totalUnsynced += unsynced.length;

        for (const item of unsynced.slice(0, 15)) {
          try {
            const rawId = item.id || item.docId;
            if (!rawId) continue;
            const docId = String(rawId).replace(/[/\\#?]/g, '_');

            const syncedRecord = {
              ...item,
              id: docId,
              docId,
              uid: activeUid,
              userId: activeUid,
              synced: 1,
              _synced: true,
              _localSaved: false,
              syncedAt: nowIso,
            };

            const cleanDoc = sanitizeForFirestore(syncedRecord);
            const primaryCol = target.firestoreCols[0];
            await setDoc(doc(firestore, primaryCol, docId), cleanDoc, { merge: true });

            for (const lKey of target.localKeys) {
              if (localDb[lKey]) {
                try {
                  await localDb[lKey].put(syncedRecord);
                } catch (e) {}
              }
            }
            uploadedCount++;
          } catch (e) {
            if (e?.code === 'resource-exhausted') {
              quotaCooldownRef.current = Date.now() + 60000;
              break;
            }
          }
        }
      }

      setPendingCount(totalUnsynced);

      // Auto update Single JSON on Hard Disk
      if (uploadedCount > 0 || totalUnsynced > 0) {
        try {
          autoSaveSingleJsonDebounced(activeUid, fbUser?.email || null, 1500);
        } catch {}
      }
    } catch (e) {
    } finally {
      isSyncingRef.current = false;
    }
  }, [activeUid, fbUser]);

  // Sync Loop
  useEffect(() => {
    if (isDuplicate) return;
    autoUploadLocalToCloud();
    const interval = setInterval(() => autoUploadLocalToCloud(), 12000);

    const handleOnline = () => {
      setStatusMsg('🌐 Online! Syncing PC & Cloud...');
      downloadCloudToLocal(activeUid).then(() => autoUploadLocalToCloud());
      setTimeout(() => setStatusMsg(''), 4000);
    };

    window.addEventListener('online', handleOnline);
    return () => {
      clearInterval(interval);
      window.removeEventListener('online', handleOnline);
    };
  }, [autoUploadLocalToCloud, downloadCloudToLocal, isDuplicate, activeUid]);

  const handleOnlyDownloadCloud = async () => {
    setSyncing(true);
    setStatusMsg('📥 Cloud -> PC බාගත වෙමින් පවතී...');
    try {
      const res = await downloadCloudToLocal(activeUid);
      setStatusMsg(`✅ Records ${res.total}ක් PC Hard Disk + Single JSON එකට Save විය!`);
      alert(`🎉 බාගත කිරීම සාර්ථකයි!\n\n☁️ Cloud දත්ත සහ Local Records ${res.total}ක් PC Hard Disk හි Single JSON ගොනුවට සාර්ථකව Save විය.`);
    } catch (e) {
      alert('Download දෝෂයක්: ' + (e?.message || e));
    } finally {
      setSyncing(false);
      setTimeout(() => setStatusMsg(''), 4000);
    }
  };

  // Dragging Handlers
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
      if (Math.abs(deltaX) > 4 || Math.abs(deltaY) > 4) hasDraggedRef.current = true;
      const newX = Math.max(10, Math.min(window.innerWidth - 220, initialPosRef.current.x + deltaX));
      const newY = Math.max(10, Math.min(window.innerHeight - 80, initialPosRef.current.y + deltaY));
      setPosition({ x: newX, y: newY });
    };

    const handlePointerUp = () => {
      setIsDragging(false);
      if (hasDraggedRef.current) localStorage.setItem('sync_button_pos', JSON.stringify(position));
    };

    window.addEventListener('mousemove', handlePointerMove);
    window.addEventListener('mouseup', handlePointerUp);
    return () => {
      window.removeEventListener('mousemove', handlePointerMove);
      window.removeEventListener('mouseup', handlePointerUp);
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
            padding: '8px',
            minWidth: '260px',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
          }}
        >
          <button
            onClick={() => {
              setShowMenu(false);
              handleOnlyDownloadCloud();
            }}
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
            <span>📥 Pull Cloud Data to PC</span>
            <small style={{ opacity: 0.85 }}>Cloud ➔ PC</small>
          </button>
        </div>
      )}

      <div
        onMouseDown={handlePointerDown}
        onTouchStart={handlePointerDown}
        onClick={() => {
          if (!hasDraggedRef.current) setShowMenu(!showMenu);
        }}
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
        <span>{syncing ? '⏳ Syncing...' : pendingCount > 0 ? `🔄 Syncing (${pendingCount})` : `🟢 PC Synced`}</span>
      </div>
    </div>
  );
}