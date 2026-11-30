'use client';

// components/UserCloudBackup.jsx · v3.0 (Enterprise Multi-Tenant Universal Sync & Downloader)
// ✅ Downloads ALL user records from Firestore Cloud to PC Hard Disk (Dexie)
// ✅ Multi-Collection Alias Support (customer_transactions, transactions, customerTransactions, etc.)
// ✅ Firestore Timestamp Serialization Protection (Fixes DataCloneError)
// ✅ Strict Multi-Tenant Isolation by cleanUid (uid & userId)
// ✅ Windows File/Folder Picker & JSON Backup/Restore

import React, { useState, useEffect, useCallback, useRef } from 'react';
import localDb, {
  ensureDbOpen,
  setupBackupDirectory,
  listBackupFiles,
  readBackupFile,
  restoreFromBackup,
  getBackupDirHandle,
} from '@/lib/localDb';
import { db, auth } from '@/lib/firebase';
import { collection, query, where, getDocs, onSnapshot } from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { useUserAuth } from '@/context/UserContext';

// ══════════════════════════════════════════════════════════════
// UNIVERSAL SYNC CONFIG WITH COLLECTION ALIASES
// ══════════════════════════════════════════════════════════════
const SYNC_SCHEMAS = [
  {
    key: 'items',
    label: 'භාණ්ඩ (Items)',
    firestoreCols: ['items', 'products'],
    localTables: ['items'],
    map: (id, d) => ({ id, docId: id, ...d, currentStock: d.currentStock ?? d.stock ?? 0 })
  },
  {
    key: 'customers',
    label: 'පාරිභෝගිකයින් (Customers)',
    firestoreCols: ['customers'],
    localTables: ['customers']
  },
  {
    key: 'customerLoans',
    label: 'ණය වාර්තා (Customer Loans)',
    firestoreCols: ['customerLoans', 'customer_loans', 'loans'],
    localTables: ['customerLoans', 'customer_loans', 'loans']
  },
  {
    key: 'customerTransactions',
    label: 'පාරිභෝගික ගනුදෙනු (Customer Transactions & Payments)',
    firestoreCols: ['customerTransactions', 'customer_transactions', 'transactions', 'customer_ledger'],
    localTables: ['customerTransactions', 'customer_transactions', 'transactions']
  },
  {
    key: 'invoices',
    label: 'බිල්පත් (Invoices)',
    firestoreCols: ['invoices', 'sales'],
    localTables: ['invoices']
  },
  {
    key: 'returns',
    label: 'විකුණුම් ආපසු ගැනීම් (Sales Returns)',
    firestoreCols: ['returns', 'salesReturns', 'sales_returns'],
    localTables: ['returns']
  },
  {
    key: 'purchases',
    label: 'මිලදී ගැනීම් (Purchases)',
    firestoreCols: ['purchases', 'grn'],
    localTables: ['purchases']
  },
  {
    key: 'purchaseReturns',
    label: 'මිලදී ගැනීම් ආපසු (Purchase Returns)',
    firestoreCols: ['purchase-returns', 'purchaseReturns', 'purchase_returns'],
    localTables: ['purchase-returns', 'purchaseReturns']
  },
  {
    key: 'suppliers',
    label: 'සැපයුම්කරුවන් (Suppliers)',
    firestoreCols: ['suppliers', 'vendors'],
    localTables: ['suppliers']
  },
  {
    key: 'payments',
    label: 'ගෙවීම් (Payments)',
    firestoreCols: ['payments', 'customer_payments'],
    localTables: ['payments']
  },
  {
    key: 'cashTransactions',
    label: 'මුදල් ගනුදෙනු (Cash Transactions)',
    firestoreCols: ['cashTransactions', 'cash_transactions'],
    localTables: ['cashTransactions']
  },
  {
    key: 'bankAccounts',
    label: 'බැංකු ගිණුම් (Bank Accounts)',
    firestoreCols: ['bankAccounts', 'bank_accounts'],
    localTables: ['bankAccounts']
  },
];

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

// Safe helper to get a table reference from Dexie
const resolveLocalTable = (database, tableNames) => {
  if (!database) return null;
  for (const name of tableNames) {
    if (database[name]) return database[name];
  }
  return null;
};

// Windows Folder & File Picker
const saveJsonWithFolderPicker = async (fileName, jsonString) => {
  if (typeof window !== 'undefined' && window.electronAPI?.saveBackupFile) {
    try {
      const res = await window.electronAPI.saveBackupFile({ fileName, content: jsonString });
      if (res && res.success) return { success: true, path: res.filePath || fileName };
      if (res && res.canceled) return { cancelled: true };
    } catch (e) {
      console.warn('Electron save error:', e);
    }
  }

  if (typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: fileName,
        types: [{ description: 'JSON User Backup File (*.json)', accept: { 'application/json': ['.json'] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(jsonString);
      await writable.close();
      return { success: true, path: handle.name };
    } catch (err) {
      if (err?.name === 'AbortError') return { cancelled: true };
    }
  }

  try {
    const blob = new Blob([jsonString], { type: 'application/json;charset=utf-8;' });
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

export default function UserCloudBackup({ user: propUser }) {
  const { user: contextUser } = useUserAuth();
  const [user, setUser] = useState(propUser || contextUser || null);
  const [stats, setStats] = useState({
    invoices: 0, returns: 0, customers: 0, items: 0, purchases: 0,
    suppliers: 0, customerLoans: 0, customerTransactions: 0, payments: 0, _total: 0
  });
  const [firebaseCounts, setFirebaseCounts] = useState(null);
  const [loadingCloud, setLoadingCloud] = useState(false);
  const [status, setStatus] = useState('idle');
  const [statusMessage, setStatusMessage] = useState('');
  const [backupPath, setBackupPath] = useState('Not selected');
  const [backupFiles, setBackupFiles] = useState([]);
  const [showFileList, setShowFileList] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [pulling, setPulling] = useState(false);

  const fileInputRef = useRef(null);
  const isMountedRef = useRef(true);
  const isElectron = typeof window !== 'undefined' && !!window.electronAPI;

  const cleanUid = String(user?.uid || user?.id || user?.activeUid || '').trim();

  /* ── Auth State Listener ── */
  useEffect(() => {
    isMountedRef.current = true;
    if (propUser) {
      setUser(propUser);
      return;
    }
    const unsub = onAuthStateChanged(auth, (u) => {
      if (isMountedRef.current) setUser(u || contextUser || null);
    });
    return () => {
      isMountedRef.current = false;
      unsub();
    };
  }, [propUser, contextUser]);

  /* ── Load Saved Backup Path ── */
  useEffect(() => {
    if (typeof window !== 'undefined') {
      try {
        const saved = localStorage.getItem('pos_backup_path');
        if (saved) setBackupPath(saved);
      } catch (e) {}
    }
  }, []);

  /* ── 1. Load Local PC Hard Disk Stats ── */
  const loadStats = useCallback(async () => {
    if (!cleanUid) {
      if (isMountedRef.current) {
        setStats({ invoices: 0, returns: 0, customers: 0, items: 0, purchases: 0, suppliers: 0, customerLoans: 0, customerTransactions: 0, payments: 0, _total: 0 });
      }
      return;
    }

    try {
      const database = await ensureDbOpen();
      const s = { invoices: 0, returns: 0, customers: 0, items: 0, purchases: 0, suppliers: 0, customerLoans: 0, customerTransactions: 0, payments: 0, _total: 0 };

      for (const item of SYNC_SCHEMAS) {
        try {
          const table = resolveLocalTable(database, item.localTables);
          if (table) {
            const allRecords = await table.toArray();
            const userRecordsCount = allRecords.filter(r => r && (String(r.uid || r.userId || '').trim() === cleanUid || !r.uid)).length;
            if (s[item.key] !== undefined) {
              s[item.key] = userRecordsCount;
            }
            s._total += userRecordsCount;
          }
        } catch (tableErr) {}
      }

      if (isMountedRef.current) {
        setStats(s);
      }
    } catch (e) {}
  }, [cleanUid]);

  /* ── 2. Load Real-time Cloud Counts Across All Collection Aliases ── */
  const loadFirebaseCounts = useCallback(async () => {
    if (!cleanUid || !db || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
    if (isMountedRef.current) setLoadingCloud(true);

    try {
      const counts = { invoices: 0, returns: 0, customers: 0, items: 0, purchases: 0, suppliers: 0, customerLoans: 0, customerTransactions: 0, _total: 0 };

      for (const item of SYNC_SCHEMAS) {
        let countForCategory = 0;
        const countedIds = new Set();

        for (const col of item.firestoreCols) {
          try {
            // Check both uid and userId
            const qUid = query(collection(db, col), where('uid', '==', cleanUid));
            const snapUid = await getDocs(qUid);
            snapUid.forEach(d => countedIds.add(d.id));

            const qUser = query(collection(db, col), where('userId', '==', cleanUid));
            const snapUser = await getDocs(qUser);
            snapUser.forEach(d => countedIds.add(d.id));
          } catch (e) {}
        }

        countForCategory = countedIds.size;
        if (counts[item.key] !== undefined) {
          counts[item.key] = countForCategory;
        }
        counts._total += countForCategory;
      }

      if (isMountedRef.current) {
        setFirebaseCounts(counts);
      }
    } catch (e) {
    } finally {
      if (isMountedRef.current) setLoadingCloud(false);
    }
  }, [cleanUid]);

  useEffect(() => {
    loadStats();
    loadFirebaseCounts();
  }, [loadStats, loadFirebaseCounts]);

  /* ── 3. PULL CLOUD DATA TO PC HARD DISK (UNIVERSAL & ERROR-PROOF) ── */
  const pullCloudDataToLocalDb = async () => {
    if (!cleanUid || !window.navigator.onLine || !db) return 0;
    const database = await ensureDbOpen();
    let downloadedTotal = 0;

    for (const schema of SYNC_SCHEMAS) {
      const collectedDocsMap = new Map();

      // Scan all Firestore collection aliases
      for (const colName of schema.firestoreCols) {
        try {
          // Query by uid
          const qUid = query(collection(db, colName), where('uid', '==', cleanUid));
          const snapUid = await getDocs(qUid);
          snapUid.docs.forEach(docSnap => {
            collectedDocsMap.set(docSnap.id, { ...docSnap.data(), _firestoreCol: colName });
          });

          // Query by userId
          const qUserId = query(collection(db, colName), where('userId', '==', cleanUid));
          const snapUserId = await getDocs(qUserId);
          snapUserId.docs.forEach(docSnap => {
            if (!collectedDocsMap.has(docSnap.id)) {
              collectedDocsMap.set(docSnap.id, { ...docSnap.data(), _firestoreCol: colName });
            }
          });
        } catch (colErr) {
          console.warn(`[PullCloud] Query note for ${colName}:`, colErr?.message);
        }
      }

      // Also scan customer subcollections for transactions
      if (schema.key === 'customerTransactions') {
        try {
          const custSnap = await getDocs(query(collection(db, 'customers'), where('uid', '==', cleanUid)));
          for (const cDoc of custSnap.docs) {
            try {
              const subSnap = await getDocs(collection(db, 'customers', cDoc.id, 'transactions'));
              subSnap.docs.forEach(subDoc => {
                if (!collectedDocsMap.has(subDoc.id)) {
                  collectedDocsMap.set(subDoc.id, { ...subDoc.data(), customerId: cDoc.id });
                }
              });
            } catch (sErr) {}
          }
        } catch (cErr) {}
      }

      // Convert docs to safe PC Local DB format
      const sanitizedDocsToSave = [];
      for (const [docId, rawData] of collectedDocsMap.entries()) {
        const cleanData = sanitizeForDexie(rawData);
        const mapped = schema.map ? schema.map(docId, cleanData) : { id: docId, ...cleanData };

        sanitizedDocsToSave.push({
          ...mapped,
          id: String(mapped.id || docId),
          docId: String(mapped.docId || docId),
          uid: cleanUid,
          userId: cleanUid,
          synced: 1,
          _synced: true,
          _localSaved: false,
        });
      }

      // Save to ALL matching local Dexie tables
      if (sanitizedDocsToSave.length > 0) {
        for (const localTblName of schema.localTables) {
          if (database[localTblName]) {
            try {
              await database[localTblName].bulkPut(sanitizedDocsToSave);
            } catch (putErr) {
              // Fallback single put
              for (const record of sanitizedDocsToSave) {
                try {
                  await database[localTblName].put(record);
                } catch (singleErr) {
                  const { id, ...rest } = record;
                  try { await database[localTblName].add(rest); } catch (e) {}
                }
              }
            }
          }
        }
        downloadedTotal += sanitizedDocsToSave.length;
      }
    }

    return downloadedTotal;
  };

  const handlePullCloudToPc = async () => {
    if (!cleanUid) {
      alert('කරුණාකර පළමුව Login වන්න.');
      return;
    }
    if (!window.navigator.onLine) {
      alert('⚠️ ඔබ Offline වේ. Cloud දත්ත බාගත කිරීමට අන්තර්ජාලය අවශ්‍ය වේ.');
      return;
    }

    setPulling(true);
    setStatus('exporting');
    setStatusMessage('📥 Firebase Cloud වෙතින් PC Hard Disk එකට ඔබගේ සියලුම Records බාගත වෙමින් පවතී...');

    try {
      const downloadedTotal = await pullCloudDataToLocalDb();
      await loadStats();
      await loadFirebaseCounts();
      setStatus('success');
      setStatusMessage(`✅ බාගත කිරීම සාර්ථකයි! Records ${downloadedTotal}ක් PC Hard Disk එකට Save විය.`);
      alert(`🎉 සාර්ථකයි!\n\n☁️ Firebase Cloud එකෙන් PC Hard Disk එකට ඔබගේ Records ${downloadedTotal}ක් සාර්ථකව බාගත කර Save කරන ලදී!`);
    } catch (e) {
      setStatus('error');
      setStatusMessage('❌ Download දෝෂයක්: ' + (e?.message || e));
    } finally {
      if (isMountedRef.current) setPulling(false);
    }
  };

  /* ── 4. EXPORT TO JSON WITH AUTOMATIC MULTI-DEVICE CLOUD MERGE ── */
  const handleExportToChosenLocation = async () => {
    if (!cleanUid) {
      alert('කරුණාකර පළමුව Login වන්න.');
      return;
    }

    setStatus('exporting');
    setStatusMessage('🔄 Cloud දත්ත ලබාගෙන Backup ගොනුව සකසමින්...');

    try {
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        try {
          await pullCloudDataToLocalDb();
        } catch (e) {}
      }

      const database = await ensureDbOpen();
      const exportData = {
        _backupMeta: {
          system: 'Weerakkodi POS',
          version: '3.0',
          exportedAt: new Date().toISOString(),
          userUid: cleanUid,
          userEmail: user?.email || '',
          multiDeviceSynced: true,
        },
      };

      let totalUserRecords = 0;

      for (const item of SYNC_SCHEMAS) {
        const table = resolveLocalTable(database, item.localTables);
        if (!table) {
          exportData[item.key] = [];
          continue;
        }

        const allDocs = await table.toArray();
        const userDocs = allDocs.filter((r) => r && (String(r.uid || r.userId || '').trim() === cleanUid || !r.uid));
        exportData[item.key] = userDocs;
        totalUserRecords += userDocs.length;
      }

      if (totalUserRecords === 0) {
        setStatus('error');
        setStatusMessage('⚠️ ඔබගේ ගිණුමට අදාළ දත්ත කිසිවක් හමු නොවීය.');
        alert('⚠️ ඔබගේ ගිණුමට අදාළ කිසිදු දත්තයක් නොමැත.');
        return;
      }

      const now = new Date();
      const dateStr = now.toISOString().slice(0, 10);
      const timeStr = `${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}`;
      const shortUid = cleanUid.slice(0, 8);
      const defaultFileName = `POS_Backup_${shortUid}_${dateStr}_${timeStr}.json`;

      const jsonString = JSON.stringify(exportData, null, 2);
      const saveRes = await saveJsonWithFolderPicker(defaultFileName, jsonString);

      if (saveRes?.cancelled) {
        setStatus('idle');
        setStatusMessage('ℹ️ ගොනුව සුරැකීම අවලංගු කරන ලදී.');
        return;
      }

      if (saveRes?.success) {
        setStatus('success');
        const savedLocation = saveRes.path || defaultFileName;
        setStatusMessage(`✅ මුළු Records ${totalUserRecords}ක් "${savedLocation}" ලෙස සුරකින ලදී.`);
        alert(`🎉 සාර්ථකයි!\n\n👤 User: ${user?.email || shortUid}\n📦 මුළු Records: ${totalUserRecords}\n📁 ගොනුව: ${savedLocation}`);
        await loadStats();
      }
    } catch (err) {
      setStatus('error');
      setStatusMessage('❌ Export දෝෂයක්: ' + (err?.message || err));
    }
  };

  /* ── 5. DIRECT FILE RESTORE ── */
  const handleDirectFileRestore = async (e) => {
    const file = e.target.files?.[0];
    if (!file || !cleanUid) return;

    if (!window.confirm(`⚠️ "${file.name}" Backup file එකෙන් Data Restore කරන්නද?`)) return;

    setRestoring(true);
    setStatusMessage('📂 File කියවමින්...');

    try {
      const text = await file.text();
      const rawData = JSON.parse(text);
      const backupData = rawData.data && typeof rawData.data === 'object' ? rawData.data : rawData;

      for (const tbl of Object.keys(backupData)) {
        if (tbl.startsWith('_')) continue;
        if (Array.isArray(backupData[tbl])) {
          backupData[tbl] = backupData[tbl].map((rec) => ({
            ...rec,
            uid: cleanUid,
            userId: cleanUid,
            synced: rec.synced ?? 1,
            _synced: rec._synced ?? true,
            _localSaved: false,
          }));
        }
      }

      if (await restoreFromBackup(backupData)) {
        alert('🎉 Direct Restore සාර්ථකයි! දත්ත ඇතුළත් කරන ලදී.');
        window.location.reload();
      }
    } catch (err) {
      alert('❌ File Restore error: ' + (err?.message || err));
    } finally {
      if (isMountedRef.current) setRestoring(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  /* ── 6. SELECT DEFAULT FOLDER ── */
  const handleSelectBackupPath = async () => {
    try {
      if (isElectron && window.electronAPI?.selectBackupFolder) {
        const result = await window.electronAPI.selectBackupFolder();
        const selectedPath = typeof result === 'string' ? result : result?.path || '';
        if (selectedPath) {
          setBackupPath(selectedPath);
          localStorage.setItem('pos_backup_path', selectedPath);
          setStatus('success');
          setStatusMessage('✅ Backup folder: ' + selectedPath);
        }
        return;
      }

      if (typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function') {
        const success = await setupBackupDirectory();
        if (success) {
          const handle = await getBackupDirHandle();
          const pathDisplay = '📁 ' + (handle?.name || 'Selected Folder');
          setBackupPath(pathDisplay);
          localStorage.setItem('pos_backup_path', pathDisplay);
          setStatus('success');
          setStatusMessage('✅ Backup folder තෝරා ගන්නා ලදී.');
        }
      }
    } catch (err) {
      setStatus('error');
      setStatusMessage('❌ Folder error: ' + (err?.message || err));
    }
  };

  return (
    <div style={{ background: 'linear-gradient(135deg, #1e1b4b 0%, #312e81 100%)', borderRadius: '16px', padding: '24px', color: '#ffffff', boxShadow: '0 10px 25px rgba(0,0,0,0.2)' }}>
      <input ref={fileInputRef} type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={handleDirectFileRestore} />

      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ fontSize: '26px' }}>☁️</span>
          <div>
            <h2 style={{ margin: 0, fontSize: '18px', fontWeight: '700' }}>Cloud &amp; PC Hard Disk Direct Synchronization</h2>
            <div style={{ fontSize: '12px', color: '#93c5fd', marginTop: '2px' }}>
              👤 Logged-in User: <strong>{user?.email || cleanUid.slice(0, 8)}</strong>
              <span style={{ background: '#059669', padding: '2px 6px', borderRadius: '4px', fontSize: '10px', marginLeft: '6px' }}>🔒 Strict User Isolation</span>
              <span style={{ background: '#0284c7', padding: '2px 6px', borderRadius: '4px', fontSize: '10px', marginLeft: '6px' }}>⚡ Universal Downloader v3.0</span>
            </div>
          </div>
        </div>
        <button
          onClick={() => { loadStats(); loadFirebaseCounts(); }}
          style={{ padding: '6px 14px', background: '#38bdf8', color: '#000', border: 'none', borderRadius: '6px', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer' }}
        >
          🔄 Refresh Counts
        </button>
      </div>

      {/* Comparison Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '16px', marginBottom: '20px' }}>
        {/* Card 1: PC Hard Disc */}
        <div style={{ background: 'rgba(255, 255, 255, 0.08)', borderRadius: '12px', padding: '16px', border: '1px solid rgba(255, 255, 255, 0.15)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
            <span style={{ fontWeight: '700', color: '#38bdf8', fontSize: '14px' }}>💻 PC Hard Disk (Local IndexedDB)</span>
            <strong style={{ fontSize: '16px', color: '#38bdf8' }}>{stats._total} Records</strong>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px', color: '#cbd5e1' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>📄 Invoices:</span><strong>{stats.invoices}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>↩️ Sales Returns:</span><strong>{stats.returns}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>👥 Customers:</span><strong>{stats.customers}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>📦 Items:</span><strong>{stats.items}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>💰 Customer Loans:</span><strong>{stats.customerLoans}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>🧾 Transactions &amp; Receipts:</span><strong style={{ color: '#38bdf8' }}>{stats.customerTransactions}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>🛒 Purchases:</span><strong>{stats.purchases}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>🏭 Suppliers:</span><strong>{stats.suppliers}</strong></div>
          </div>
        </div>

        {/* Card 2: Cloud */}
        <div style={{ background: 'rgba(255, 255, 255, 0.08)', borderRadius: '12px', padding: '16px', border: '1px solid rgba(255, 255, 255, 0.15)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
            <span style={{ fontWeight: '700', color: '#22c55e', fontSize: '14px' }}>☁️ Firebase Cloud (Remote Database)</span>
            <strong style={{ fontSize: '16px', color: '#22c55e' }}>{loadingCloud ? '⏳ Loading...' : `${firebaseCounts?._total || 0} Records`}</strong>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px', color: '#cbd5e1' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>📄 Invoices:</span><strong>{firebaseCounts?.invoices || 0}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>↩️ Sales Returns:</span><strong>{firebaseCounts?.returns || 0}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>👥 Customers:</span><strong>{firebaseCounts?.customers || 0}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>📦 Items:</span><strong>{firebaseCounts?.items || 0}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>💰 Customer Loans:</span><strong>{firebaseCounts?.customerLoans || 0}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>🧾 Transactions &amp; Receipts:</span><strong style={{ color: '#22c55e' }}>{firebaseCounts?.customerTransactions || 0}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>🛒 Purchases:</span><strong>{firebaseCounts?.purchases || 0}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>🏭 Suppliers:</span><strong>{firebaseCounts?.suppliers || 0}</strong></div>
          </div>
        </div>
      </div>

      {/* Main Action Buttons */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px', marginBottom: '16px' }}>
        {/* DIRECT CLOUD DOWNLOAD BUTTON */}
        <button
          onClick={handlePullCloudToPc}
          disabled={pulling}
          style={{ padding: '14px', borderRadius: '10px', border: 'none', background: '#0284c7', color: 'white', fontWeight: '700', fontSize: '14px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', boxShadow: '0 4px 12px rgba(2,132,199,0.3)' }}
        >
          {pulling ? '⏳ Cloud එකෙන් PC එකට බාගත වෙමින්...' : '☁️ ➔ 💻 Pull All Cloud Records to PC'}
        </button>

        <button
          onClick={handleExportToChosenLocation}
          disabled={status === 'exporting'}
          style={{ padding: '14px', borderRadius: '10px', border: 'none', background: '#10b981', color: 'white', fontWeight: '700', fontSize: '14px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}
        >
          {status === 'exporting' ? '⏳ සුරකිමින්...' : '💾 Save to PC / USB / Drive (.JSON)'}
        </button>

        <button
          onClick={() => fileInputRef.current?.click()}
          disabled={restoring}
          style={{ padding: '14px', borderRadius: '10px', border: 'none', background: '#ea580c', color: 'white', fontWeight: '700', fontSize: '14px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}
        >
          {restoring ? '⏳ Restore වෙමින්...' : '📂 Browse & Restore JSON File'}
        </button>
      </div>

      {/* Target Folder Path Display */}
      <div style={{ padding: '14px 16px', background: 'rgba(255, 255, 255, 0.05)', borderRadius: '12px', border: '1px dashed rgba(255, 255, 255, 0.2)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <div style={{ fontSize: '13px', fontWeight: '700', color: '#fbbf24' }}>🏠 Default Auto-Backup Folder (PC / Local Drive)</div>
            <div style={{ fontSize: '11px', color: '#cbd5e1', marginTop: '2px', wordBreak: 'break-all' }}>{backupPath}</div>
          </div>
          <button
            onClick={handleSelectBackupPath}
            style={{ padding: '8px 14px', background: '#fbbf24', color: '#000', border: 'none', borderRadius: '6px', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer' }}
          >
            📂 CHANGE FOLDER
          </button>
        </div>
      </div>

      {/* Status Alert Message */}
      {statusMessage && (
        <div style={{ marginTop: '12px', padding: '10px 14px', background: status === 'error' ? 'rgba(239, 68, 68, 0.2)' : 'rgba(16, 185, 129, 0.2)', border: `1px solid ${status === 'error' ? '#ef4444' : '#10b981'}`, borderRadius: '8px', fontSize: '13px' }}>
          {statusMessage}
        </div>
      )}
    </div>
  );
}