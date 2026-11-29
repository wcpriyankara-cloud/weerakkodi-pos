'use client';
// components/UserCloudBackup.jsx · v2.5
// ✅ Fully Aligned with return/page.jsx (Includes 'returns' & 'customerTransactions')
// ✅ Strict Multi-Tenant Isolation by cleanUid
// ✅ Multi-Device Live Cloud Sync + Pre-export Auto Cloud Pull
// ✅ Windows Folder & File Picker (Electron API / Native showSaveFilePicker / Blob Fallback)
// ✅ Dual-Format JSON Restore Support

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
// ALL SUPPORTED TABLES WITH MULTI-TENANT ISOLATION
// ══════════════════════════════════════════════════════════════
const BACKUP_TABLES = [
  { key: 'items', label: 'භාණ්ඩ (Items)' },
  { key: 'customers', label: 'පාරිභෝගිකයින් (Customers)' },
  { key: 'customerLoans', label: 'ණය වාර්තා (Customer Loans)' },
  { key: 'customerTransactions', label: 'පාරිභෝගික ගනුදෙනු (Customer Transactions)' },
  { key: 'invoices', label: 'බිල්පත් (Invoices)' },
  { key: 'returns', label: 'විකුණුම් ආපසු ගැනීම් (Sales Returns)' }, // ✅ Aligned with return/page.jsx
  { key: 'purchases', label: 'මිලදී ගැනීම් (Purchases)' },
  { key: 'purchase-returns', altKey: 'purchaseReturns', label: 'මිලදී ගැනීම් ආපසු (Purchase Returns)' },
  { key: 'suppliers', label: 'සැපයුම්කරුවන් (Suppliers)' },
  { key: 'payments', label: 'ගෙවීම් (Payments)' },
  { key: 'cashTransactions', label: 'මුදල් ගනුදෙනු (Cash Transactions)' },
  { key: 'bankAccounts', label: 'බැංකු ගිණුම් (Bank Accounts)' },
];

const getTable = (database, item) => {
  if (!database) return null;
  return database[item.key] || (item.altKey ? database[item.altKey] : null) || null;
};

// ══════════════════════════════════════════════════════════════
// WINDOWS FOLDER & FILE PICKER (PC, USB, GOOGLE DRIVE)
// ══════════════════════════════════════════════════════════════
const saveJsonWithFolderPicker = async (fileName, jsonString) => {
  // 1. Electron Native Save Dialog
  if (typeof window !== 'undefined' && window.electronAPI?.saveBackupFile) {
    try {
      const res = await window.electronAPI.saveBackupFile({ fileName, content: jsonString });
      if (res && res.success) {
        return { success: true, path: res.filePath || fileName };
      }
      if (res && res.canceled) {
        return { cancelled: true };
      }
    } catch (e) {
      console.warn('[saveJsonWithFolderPicker] Electron API error:', e);
    }
  }

  // 2. Modern File System Access API (Save As Dialog: C:, D:, USB, Google Drive)
  if (typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: fileName,
        types: [
          {
            description: 'JSON User Backup File (*.json)',
            accept: { 'application/json': ['.json'] },
          },
        ],
      });
      const writable = await handle.createWritable();
      await writable.write(jsonString);
      await writable.close();
      return { success: true, path: handle.name };
    } catch (err) {
      if (err?.name === 'AbortError') {
        return { cancelled: true };
      }
      console.warn('[saveJsonWithFolderPicker] showSaveFilePicker error:', err);
    }
  }

  // 3. Fallback: Browser Download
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
    invoices: 0,
    returns: 0,
    customers: 0,
    items: 0,
    purchases: 0,
    suppliers: 0,
    customerLoans: 0,
    customerTransactions: 0,
    payments: 0,
    _total: 0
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

  const cleanUid = String(user?.uid || user?.id || '').trim();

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

  /* ── 1. Load Local PC Hard Disk Stats (STRICT USER ISOLATION) ── */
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

      for (const item of BACKUP_TABLES) {
        try {
          const table = getTable(database, item);
          if (table) {
            const allRecords = await table.toArray();
            const userRecordsCount = allRecords.filter(r => r && String(r.uid || r.userId || '').trim() === cleanUid).length;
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

  /* ── 2. Load Real-time Cloud Counts (STRICT FIRESTORE FILTER) ── */
  const loadFirebaseCounts = useCallback(async () => {
    if (!cleanUid) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;

    if (isMountedRef.current) setLoadingCloud(true);

    try {
      const counts = { invoices: 0, returns: 0, customers: 0, items: 0, purchases: 0, suppliers: 0, customerLoans: 0, customerTransactions: 0, _total: 0 };
      const collections = ['invoices', 'returns', 'customers', 'items', 'purchases', 'suppliers', 'customerLoans', 'customerTransactions'];

      for (const col of collections) {
        try {
          const q = query(collection(db, col), where('uid', '==', cleanUid));
          const snap = await getDocs(q);
          counts[col] = snap.size;
        } catch (e) {
          if (e?.code === 'resource-exhausted') break;
        }
      }

      counts._total = counts.invoices + counts.returns + counts.customers + counts.items + counts.purchases + counts.suppliers + counts.customerLoans + counts.customerTransactions;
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

  /* ── 3. REAL-TIME CLOUD LISTENER (AUTO-SYNC MULTI-DEVICE DATA TO LOCAL DB) ── */
  useEffect(() => {
    if (!cleanUid || typeof navigator === 'undefined' || !navigator.onLine || !db) return;

    const unsubs = [];
    const listenToCollection = async (colName, tableKey) => {
      try {
        const database = await ensureDbOpen();
        const table = database[tableKey] || (tableKey === 'purchase-returns' ? database.purchaseReturns : null);
        if (!table) return;

        const q = query(collection(db, colName), where('uid', '==', cleanUid));
        const unsub = onSnapshot(q, async (snapshot) => {
          if (snapshot.metadata.hasPendingWrites) return;
          const updates = [];
          snapshot.docChanges().forEach((change) => {
            if (change.type === 'added' || change.type === 'modified') {
              const data = change.doc.data();
              if (String(data.uid || data.userId || '').trim() !== cleanUid) return;

              updates.push({
                ...data,
                id: String(data.id || change.doc.id),
                docId: String(data.docId || change.doc.id),
                uid: cleanUid,
                synced: 1,
                _synced: true,
                _localSaved: false,
              });
            }
          });

          if (updates.length > 0) {
            await table.bulkPut(updates);
            loadStats();
          }
        }, () => {});

        unsubs.push(unsub);
      } catch (e) {}
    };

    BACKUP_TABLES.forEach(t => listenToCollection(t.key, t.key));

    return () => {
      unsubs.forEach(u => u && u());
    };
  }, [cleanUid, loadStats]);

  /* ── 4. DIRECT CLOUD -> PC HARD DISK PULL FUNCTION ── */
  const pullCloudDataToLocalDb = async () => {
    if (!cleanUid || !window.navigator.onLine || !db) return 0;
    const database = await ensureDbOpen();
    const collections = [
      { col: 'items', table: database.items, map: (id, d) => ({ id, docId: id, ...d, currentStock: d.currentStock ?? d.stock ?? 0 }) },
      { col: 'customers', table: database.customers },
      { col: 'customerLoans', table: database.customerLoans },
      { col: 'customerTransactions', table: database.customerTransactions },
      { col: 'invoices', table: database.invoices },
      { col: 'returns', table: database.returns }, // ✅ Sales Returns pull
      { col: 'purchases', table: database.purchases },
      { col: 'purchase-returns', table: database['purchase-returns'] || database.purchaseReturns },
      { col: 'suppliers', table: database.suppliers },
      { col: 'payments', table: database.payments },
      { col: 'cashTransactions', table: database.cashTransactions },
      { col: 'bankAccounts', table: database.bankAccounts },
    ];

    let downloadedTotal = 0;

    for (const target of collections) {
      if (!target.table) continue;
      try {
        const q = query(collection(db, target.col), where('uid', '==', cleanUid));
        const snap = await getDocs(q);

        const docsToPut = [];
        snap.docs.forEach((docSnap) => {
          const data = docSnap.data();
          const mapped = target.map ? target.map(docSnap.id, data) : { id: docSnap.id, ...data };
          docsToPut.push({
            ...mapped,
            id: String(mapped.id || docSnap.id),
            docId: String(mapped.docId || docSnap.id),
            uid: cleanUid,
            synced: 1,
            _synced: true,
            _localSaved: false,
          });
        });

        if (docsToPut.length > 0) {
          await target.table.bulkPut(docsToPut);
          downloadedTotal += docsToPut.length;
        }
      } catch (colErr) {
        console.warn(`[PullCloud] Error fetching ${target.col}:`, colErr);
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
    setStatusMessage('📥 Cloud (Firebase) වෙතින් PC Hard Disk එකට ඔබගේ දත්ත බාගත වෙමින් පවතී...');

    try {
      const downloadedTotal = await pullCloudDataToLocalDb();
      await loadStats();
      await loadFirebaseCounts();
      setStatus('success');
      setStatusMessage(`✅ බාගත කිරීම සාර්ථකයි! Records ${downloadedTotal}ක් PC Hard Disk එකට Save විය.`);
      alert(`🎉 සාර්ථකයි!\n\n☁️ Cloud වෙතින් PC Hard Disk එකට Records ${downloadedTotal}ක් බාගත කර Save කරන ලදී.`);
    } catch (e) {
      setStatus('error');
      setStatusMessage('❌ Download දෝෂයක්: ' + (e?.message || e));
    } finally {
      if (isMountedRef.current) setPulling(false);
    }
  };

  /* ── 5. EXPORT TO JSON WITH AUTOMATIC MULTI-DEVICE CLOUD MERGE & FOLDER PICKER ── */
  const handleExportToChosenLocation = async () => {
    if (!cleanUid) {
      alert('කරුණාකර පළමුව Login වන්න.');
      return;
    }

    setStatus('exporting');
    setStatusMessage('🔄 වෙනත් Devices වලින් ඇතුළත් කළ Cloud දත්ත ලබාගනිමින්...');

    try {
      // Step A: Auto-fetch any data added from other devices into local database first
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        try {
          await pullCloudDataToLocalDb();
        } catch (e) {
          console.warn('[handleExportToChosenLocation] Cloud pull skipped:', e);
        }
      }

      setStatusMessage('📦 පරිශීලකයාගේ සියලු Cloud & Local දත්ත එක් කර JSON ගොනුව සකසමින්...');

      const database = await ensureDbOpen();
      const exportData = {
        _backupMeta: {
          system: 'Weerakkodi POS',
          version: '2.5',
          exportedAt: new Date().toISOString(),
          userUid: cleanUid,
          userEmail: user?.email || '',
          multiDeviceSynced: true,
          note: 'Contains strict multi-tenant user data with live cloud synchronization.',
        },
      };

      let totalUserRecords = 0;

      for (const item of BACKUP_TABLES) {
        const table = getTable(database, item);
        if (!table) {
          exportData[item.key] = [];
          continue;
        }

        const allDocs = await table.toArray();
        // STRICT USER ISOLATION
        const userDocs = allDocs.filter((r) => r && String(r.uid || r.userId || '').trim() === cleanUid);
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

      // Open Windows Save As File Picker (Allows browsing PC C:/D:, USB, or Google Drive)
      const saveRes = await saveJsonWithFolderPicker(defaultFileName, jsonString);

      if (saveRes?.cancelled) {
        setStatus('idle');
        setStatusMessage('ℹ️ ගොනුව සුරැකීම අවලංගු කරන ලදී.');
        return;
      }

      if (saveRes?.success) {
        setStatus('success');
        const savedLocation = saveRes.path || defaultFileName;
        setStatusMessage(`✅ වෙනත් Device වල දත්තද ඇතුළත්ව මුළු Records ${totalUserRecords}ක් "${savedLocation}" ලෙස සුරකින ලදී.`);
        alert(`🎉 සාර්ථකයි!\n\n👤 User: ${user?.email || shortUid}\n📦 මුළු Records: ${totalUserRecords}\n📁 ගොනුව: ${savedLocation}\n\n(වෙනත් Device එකකින් Cloud එකට දැමූ දත්තද ඇතුළත්ව PC Hard Disk, USB Drive හෝ Google Drive වෙත Save විය)`);
        await loadStats();
      } else {
        setStatus('error');
        setStatusMessage('❌ Backup file එක Save කිරීමේදී දෝෂයක් හටගති.');
      }
    } catch (err) {
      setStatus('error');
      setStatusMessage('❌ Export දෝෂයක්: ' + (err?.message || err));
    }
  };

  /* ── 6. SELECT DEFAULT BACKUP FOLDER PATH ── */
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
          loadStats();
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
      setStatusMessage('❌ Folder selection error: ' + (err?.message || err));
    }
  };

  /* ── 7. DIRECT FILE RESTORE (ENFORCING STRICT USER ISOLATION) ── */
  const handleDirectFileRestore = async (e) => {
    const file = e.target.files?.[0];
    if (!file || !cleanUid) return;

    if (!window.confirm(`⚠️ "${file.name}" Backup file එකෙන් Data Restore කරන්නද?\n(මෙම දත්ත ඔබගේ (${cleanUid.slice(0, 8)}) ගිණුමට පමණක් ඇතුළත් වේ)`)) {
      return;
    }

    setRestoring(true);
    setStatusMessage('📂 File කියවමින්...');

    try {
      const text = await file.text();
      const rawData = JSON.parse(text);

      if (!rawData || typeof rawData !== 'object') {
        alert('⚠️ වලංගු නොවන Backup File එකකි.');
        return;
      }

      // Handle both structured { data: { ... } } and flat { items: [ ... ] } formats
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
        alert('🎉 Direct Restore සාර්ථකයි! පරිශීලකයාගේ දත්ත පමණක් ඇතුළත් කරන ලදී.');
        window.location.reload();
      } else {
        alert('⚠️ Restore කිරීමට නොහැකි විය. File structure එක පරීක්ෂා කරන්න.');
      }
    } catch (err) {
      alert('❌ File Restore error: ' + (err?.message || err));
    } finally {
      if (isMountedRef.current) setRestoring(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  /* ── 8. VIEW SAVED BACKUP FILES ── */
  const loadBackupFiles = useCallback(async () => {
    if (!cleanUid) return;
    try {
      const files = await listBackupFiles();
      const shortUid = cleanUid.slice(0, 8);
      const userFiles = Array.isArray(files)
        ? files.filter((f) => {
            const name = f?.name || String(f);
            return name.includes(shortUid) || name.startsWith(`POS_Backup_${shortUid}`);
          })
        : [];
      setBackupFiles(userFiles);
      setShowFileList(true);
    } catch (e) {
      setBackupFiles([]);
      setShowFileList(true);
    }
  }, [cleanUid]);

  const handleRestore = async (fileName) => {
    if (!cleanUid) return;
    if (!window.confirm(`⚠️ "${fileName}" restore කරන්නද? local data overwrite වේ!`)) return;
    setRestoring(true);
    try {
      const backupData = await readBackupFile(fileName);
      if (backupData && typeof backupData === 'object') {
        const targetData = backupData.data && typeof backupData.data === 'object' ? backupData.data : backupData;
        for (const tbl of Object.keys(targetData)) {
          if (tbl.startsWith('_')) continue;
          if (Array.isArray(targetData[tbl])) {
            targetData[tbl] = targetData[tbl].map((rec) => ({ ...rec, uid: cleanUid, userId: cleanUid }));
          }
        }
        if (await restoreFromBackup(targetData)) {
          alert('✅ Restore සාර්ථකයි!');
          window.location.reload();
          return;
        }
      }
      alert('⚠️ Restore අසාර්ථක විය.');
    } catch (e) {
      alert('❌ Restore error: ' + (e?.message || e));
    } finally {
      if (isMountedRef.current) setRestoring(false);
    }
  };

  return (
    <div style={{ background: 'linear-gradient(135deg, #1e1b4b 0%, #312e81 100%)', borderRadius: '16px', padding: '24px', color: '#ffffff', boxShadow: '0 10px 25px rgba(0,0,0,0.2)' }}>
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        style={{ display: 'none' }}
        onChange={handleDirectFileRestore}
      />

      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ fontSize: '26px' }}>☁️</span>
          <div>
            <h2 style={{ margin: 0, fontSize: '18px', fontWeight: '700' }}>Cloud &amp; PC Hard Disk Backup Comparison</h2>
            <div style={{ fontSize: '12px', color: '#93c5fd', marginTop: '2px' }}>
              👤 Logged-in User: <strong>{user?.email || cleanUid.slice(0, 8)}</strong>
              <span style={{ background: '#059669', padding: '2px 6px', borderRadius: '4px', fontSize: '10px', marginLeft: '6px' }}>🔒 Strict User Isolation</span>
              <span style={{ background: '#0284c7', padding: '2px 6px', borderRadius: '4px', fontSize: '10px', marginLeft: '6px' }}>⚡ Multi-Device Auto-Sync</span>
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

      {/* Dual Comparison Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '16px', marginBottom: '20px' }}>
        {/* Card 1: PC Hard Disc (Local) */}
        <div style={{ background: 'rgba(255, 255, 255, 0.08)', borderRadius: '12px', padding: '16px', border: '1px solid rgba(255, 255, 255, 0.15)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
            <span style={{ fontWeight: '700', color: '#38bdf8', fontSize: '14px' }}>💻 PC Hard Disk (User Only)</span>
            <strong style={{ fontSize: '16px', color: '#38bdf8' }}>{stats._total} Records</strong>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px', color: '#cbd5e1' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>📄 Invoices:</span><strong>{stats.invoices}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>↩️ Sales Returns:</span><strong>{stats.returns}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>👥 Customers:</span><strong>{stats.customers}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>📦 Items:</span><strong>{stats.items}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>💰 Customer Loans:</span><strong>{stats.customerLoans}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>🧾 Transactions &amp; Receipts:</span><strong>{stats.customerTransactions}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>🛒 Purchases:</span><strong>{stats.purchases}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>🏭 Suppliers:</span><strong>{stats.suppliers}</strong></div>
          </div>
        </div>

        {/* Card 2: Cloud (Firebase) */}
        <div style={{ background: 'rgba(255, 255, 255, 0.08)', borderRadius: '12px', padding: '16px', border: '1px solid rgba(255, 255, 255, 0.15)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
            <span style={{ fontWeight: '700', color: '#22c55e', fontSize: '14px' }}>☁️ Cloud (Firebase - All Devices)</span>
            <strong style={{ fontSize: '16px', color: '#22c55e' }}>{loadingCloud ? '⏳ Loading...' : `${firebaseCounts?._total || 0} Records`}</strong>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px', color: '#cbd5e1' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>📄 Invoices:</span><strong>{firebaseCounts?.invoices || 0}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>↩️ Sales Returns:</span><strong>{firebaseCounts?.returns || 0}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>👥 Customers:</span><strong>{firebaseCounts?.customers || 0}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>📦 Items:</span><strong>{firebaseCounts?.items || 0}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>💰 Customer Loans:</span><strong>{firebaseCounts?.customerLoans || 0}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>🧾 Transactions &amp; Receipts:</span><strong>{firebaseCounts?.customerTransactions || 0}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>🛒 Purchases:</span><strong>{firebaseCounts?.purchases || 0}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>🏭 Suppliers:</span><strong>{firebaseCounts?.suppliers || 0}</strong></div>
          </div>
        </div>
      </div>

      {/* Action Buttons */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px', marginBottom: '16px' }}>
        {/* DIRECT CLOUD DOWNLOAD BUTTON */}
        <button
          onClick={handlePullCloudToPc}
          disabled={pulling}
          style={{ padding: '12px', borderRadius: '10px', border: 'none', background: '#0284c7', color: 'white', fontWeight: '700', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
        >
          {pulling ? '⏳ බාගත වෙමින්...' : '☁️ ➔ 💻 Pull Cloud Data to PC'}
        </button>

        {/* 💾 PRIMARY EXPORT WITH LIVE CLOUD MERGE & FOLDER / USB / GOOGLE DRIVE PICKER */}
        <button
          onClick={handleExportToChosenLocation}
          disabled={status === 'exporting'}
          style={{ padding: '12px', borderRadius: '10px', border: 'none', background: '#10b981', color: 'white', fontWeight: '700', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
        >
          {status === 'exporting' ? '⏳ Cloud Sync & සුරකිමින්...' : '💾 Save to PC / USB / Google Drive (.JSON)'}
        </button>

        {/* RESTORE BUTTON */}
        <button
          onClick={() => fileInputRef.current?.click()}
          disabled={restoring}
          style={{ padding: '12px', borderRadius: '10px', border: 'none', background: '#ea580c', color: 'white', fontWeight: '700', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
        >
          {restoring ? '⏳ Restore වෙමින්...' : '📂 Browse & Restore JSON File'}
        </button>

        {/* VIEW SAVED BACKUP FILES */}
        <button
          onClick={loadBackupFiles}
          style={{ padding: '12px', borderRadius: '10px', border: 'none', background: '#6366f1', color: 'white', fontWeight: '700', cursor: 'pointer' }}
        >
          📋 View Saved Backup Files
        </button>
      </div>

      {/* Target Backup Folder Path Display */}
      <div style={{ padding: '14px 16px', background: 'rgba(255, 255, 255, 0.05)', borderRadius: '12px', border: '1px dashed rgba(255, 255, 255, 0.2)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <div style={{ fontSize: '13px', fontWeight: '700', color: '#fbbf24' }}>🏠 Default Auto-Backup Folder (PC / Local Drive)</div>
            <div style={{ fontSize: '11px', color: '#cbd5e1', marginTop: '2px', wordBreak: 'break-all' }}>{backupPath}</div>
            <div style={{ fontSize: '10px', color: '#94a3b8', marginTop: '4px' }}>
              💡 ඉඟිය: <strong>"💾 Save to PC / USB / Google Drive"</strong> බොත්තම එබූ විට වෙනත් Device වලින් Cloud එකට දැමූ නවතම දත්තද ඇතුළත්ව ස්වයංක්‍රීයව JSON ගොනුව සකස් කර ඔබ කැමති ඕනෑම තැනකට (C:, D:, USB Pen Drive හෝ Google Drive) සුරැකිය හැක.
            </div>
          </div>
          <button
            onClick={handleSelectBackupPath}
            style={{ padding: '8px 14px', background: '#fbbf24', color: '#000', border: 'none', borderRadius: '6px', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer' }}
          >
            📂 CHANGE FOLDER
          </button>
        </div>
      </div>

      {/* Backup Files Modal / List */}
      {showFileList && (
        <div style={{ marginTop: '16px', padding: '16px', background: 'rgba(0, 0, 0, 0.35)', borderRadius: '12px', border: '1px solid rgba(255,255,255,0.1)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '12px', alignItems: 'center' }}>
            <h3 style={{ margin: 0, fontSize: '14px', color: '#38bdf8' }}>📁 ඔබගේ ගිණුමට අදාළ Backup Files ({backupFiles.length})</h3>
            <button onClick={() => setShowFileList(false)} style={{ background: 'none', border: 'none', color: '#fff', fontSize: '16px', cursor: 'pointer' }}>✕</button>
          </div>
          {backupFiles.length === 0 ? (
            <div style={{ fontSize: '12px', color: '#94a3b8', textAlign: 'center', padding: '10px' }}>
              ඔබගේ ගිණුමට අදාළ Backup File එකක් මෙම Folder එකේ සොයාගත නොහැක.
            </div>
          ) : (
            backupFiles.map((file, idx) => (
              <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', background: 'rgba(255,255,255,0.05)', marginBottom: '6px', borderRadius: '6px', fontSize: '12px' }}>
                <span style={{ wordBreak: 'break-all' }}>📄 {file.name}</span>
                <button
                  onClick={() => handleRestore(file.name)}
                  disabled={restoring}
                  style={{ background: '#6366f1', color: '#fff', border: 'none', padding: '4px 10px', borderRadius: '4px', cursor: 'pointer', fontWeight: 'bold' }}
                >
                  {restoring ? '⏳' : 'Restore'}
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {/* Status Alert Message */}
      {statusMessage && (
        <div style={{ marginTop: '12px', padding: '10px 14px', background: status === 'error' ? 'rgba(239, 68, 68, 0.2)' : 'rgba(16, 185, 129, 0.2)', border: `1px solid ${status === 'error' ? '#ef4444' : '#10b981'}`, borderRadius: '8px', fontSize: '12px' }}>
          {statusMessage}
        </div>
      )}
    </div>
  );
}