'use client';
// components/UserCloudBackup.jsx · v4.5 (Universal 3-Way Viewer + Single JSON File)
// ✅ ALL records -> ONE JSON file on PC Hard Disk (Bulletproof Collection)
// ✅ View separately: Cloud vs IndexedDB vs JSON File

import React, { useState, useEffect, useCallback, useRef } from 'react';
import localDb, { ensureDbOpen, setupBackupDirectory, restoreFromBackup, getBackupDirHandle } from '@/lib/localDb';
import { db, auth } from '@/lib/firebase';
import { collection, query, where, getDocs } from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { useUserAuth } from '@/context/UserContext';
import {
  SYNC_SCHEMAS,
  saveAllRecordsToSingleJson,
  readAllRecordsFromSingleJson,
  getJsonFileCounts,
  autoSaveSingleJsonDebounced,
  collectAllSystemRecords,
} from '@/lib/universalJsonStore';

const sanitizeForDexie = (data) => {
  if (!data || typeof data !== 'object') return data;
  const clean = Array.isArray(data) ? [] : {};
  for (const [key, val] of Object.entries(data)) {
    if (val === undefined || typeof val === 'function' || typeof val === 'symbol') continue;
    if (val && typeof val === 'object') {
      if (typeof val.toDate === 'function') clean[key] = val.toDate().toISOString();
      else if (val.seconds !== undefined) clean[key] = new Date(val.seconds * 1000).toISOString();
      else if (val._seconds !== undefined) clean[key] = new Date(val._seconds * 1000).toISOString();
      else if (val instanceof Date) clean[key] = val.toISOString();
      else clean[key] = sanitizeForDexie(val);
    } else clean[key] = val;
  }
  return clean;
};

const resolveLocalTable = (database, tableNames) => {
  if (!database) return null;
  for (const name of tableNames) if (database[name]) return database[name];
  return null;
};

const saveJsonWithFolderPicker = async (fileName, jsonString) => {
  if (typeof window !== 'undefined' && window.electronAPI?.saveBackupFile) {
    try {
      const res = await window.electronAPI.saveBackupFile({ fileName, content: jsonString });
      if (res && res.success) return { success: true, path: res.filePath || fileName };
      if (res && res.canceled) return { cancelled: true };
    } catch {}
  }
  if (typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: fileName,
        types: [{ description: 'JSON File', accept: { 'application/json': ['.json'] } }],
      });
      const w = await handle.createWritable();
      await w.write(jsonString);
      await w.close();
      return { success: true, path: handle.name };
    } catch (err) {
      if (err?.name === 'AbortError') return { cancelled: true };
    }
  }
  try {
    const blob = new Blob([jsonString], { type: 'application/json' });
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
    return { success: false, error: err?.message };
  }
};

export default function UserCloudBackup({ user: propUser }) {
  const { user: contextUser } = useUserAuth();
  const [user, setUser] = useState(propUser || contextUser || null);
  const [stats, setStats] = useState({ _total: 0 });
  const [firebaseCounts, setFirebaseCounts] = useState(null);
  const [jsonCounts, setJsonCounts] = useState(null);
  const [loadingCloud, setLoadingCloud] = useState(false);
  const [status, setStatus] = useState('idle');
  const [statusMessage, setStatusMessage] = useState('');
  const [backupPath, setBackupPath] = useState('PC Default Storage');
  const [pulling, setPulling] = useState(false);
  const [savingJson, setSavingJson] = useState(false);
  const [viewer, setViewer] = useState({ open: false, source: '', category: '', records: [], loading: false, search: '' });

  const fileInputRef = useRef(null);
  const isMountedRef = useRef(true);
  const isElectron = typeof window !== 'undefined' && !!window.electronAPI;
  const cleanUid = String(user?.uid || user?.id || user?.activeUid || auth?.currentUser?.uid || 'local_user').trim();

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

  useEffect(() => {
    try {
      const s = localStorage.getItem('pos_backup_path');
      if (s) setBackupPath(s);
    } catch {}
  }, []);

  // Load IndexedDB stats
  const loadStats = useCallback(async () => {
    try {
      const database = await ensureDbOpen();
      const s = { _total: 0 };
      for (const item of SYNC_SCHEMAS) {
        const idSet = new Set();
        for (const tName of item.localTables) {
          if (database && database[tName]) {
            try {
              const all = await database[tName].toArray();
              all.forEach((r) => {
                if (r && (String(r.uid || r.userId || '').trim() === cleanUid || !r.uid || r.uid === 'local_user')) {
                  idSet.add(r.id || r.docId || JSON.stringify(r));
                }
              });
            } catch {}
          }
        }
        s[item.key] = idSet.size;
        s._total += idSet.size;
      }
      if (isMountedRef.current) setStats(s);
    } catch (e) {
      console.warn('loadStats error:', e);
    }
  }, [cleanUid]);

  // Load Firebase Cloud counts
  const loadFirebaseCounts = useCallback(async () => {
    if (!cleanUid || cleanUid === 'local_user' || !db || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
    if (isMountedRef.current) setLoadingCloud(true);
    try {
      const counts = { _total: 0 };
      for (const item of SYNC_SCHEMAS) {
        const ids = new Set();
        for (const col of item.firestoreCols) {
          try {
            const s1 = await getDocs(query(collection(db, col), where('uid', '==', cleanUid)));
            s1.forEach((d) => ids.add(d.id));
            const s2 = await getDocs(query(collection(db, col), where('userId', '==', cleanUid)));
            s2.forEach((d) => ids.add(d.id));
          } catch {}
        }
        counts[item.key] = ids.size;
        counts._total += ids.size;
      }
      if (isMountedRef.current) setFirebaseCounts(counts);
    } catch {}
    finally {
      if (isMountedRef.current) setLoadingCloud(false);
    }
  }, [cleanUid]);

  // Load Single JSON File counts
  const loadJsonCounts = useCallback(async () => {
    try {
      const c = await getJsonFileCounts(cleanUid);
      if (isMountedRef.current) setJsonCounts(c);
    } catch {}
  }, [cleanUid]);

  useEffect(() => {
    loadStats();
    loadFirebaseCounts();
    loadJsonCounts();
  }, [loadStats, loadFirebaseCounts, loadJsonCounts]);

  // Auto-save single JSON on startup and periodic interval
  useEffect(() => {
    autoSaveSingleJsonDebounced(cleanUid, user?.email, 1500);
    const iv = setInterval(() => {
      autoSaveSingleJsonDebounced(cleanUid, user?.email, 1000);
      loadJsonCounts();
    }, 15000);
    return () => clearInterval(iv);
  }, [cleanUid, user?.email, loadJsonCounts]);

  const pullCloudDataToLocalDb = async () => {
    if (!cleanUid || cleanUid === 'local_user' || !window.navigator.onLine || !db) return 0;
    const database = await ensureDbOpen();
    let total = 0;

    for (const schema of SYNC_SCHEMAS) {
      const map = new Map();
      for (const colName of schema.firestoreCols) {
        try {
          const s1 = await getDocs(query(collection(db, colName), where('uid', '==', cleanUid)));
          s1.docs.forEach((d) => map.set(d.id, { ...d.data(), _firestoreCol: colName }));
          const s2 = await getDocs(query(collection(db, colName), where('userId', '==', cleanUid)));
          s2.docs.forEach((d) => {
            if (!map.has(d.id)) map.set(d.id, { ...d.data(), _firestoreCol: colName });
          });
        } catch {}
      }

      if (schema.key === 'customerTransactions') {
        try {
          const cs = await getDocs(query(collection(db, 'customers'), where('uid', '==', cleanUid)));
          for (const cDoc of cs.docs) {
            try {
              const sub = await getDocs(collection(db, 'customers', cDoc.id, 'transactions'));
              sub.docs.forEach((sd) => {
                if (!map.has(sd.id)) map.set(sd.id, { ...sd.data(), customerId: cDoc.id });
              });
            } catch {}
          }
        } catch {}
      }

      const docs = [];
      for (const [docId, raw] of map.entries()) {
        const clean = sanitizeForDexie(raw);
        docs.push({
          id: String(docId),
          docId: String(docId),
          ...clean,
          uid: cleanUid,
          userId: cleanUid,
          synced: 1,
          _synced: true,
          _localSaved: false,
        });
      }

      if (docs.length > 0) {
        for (const t of schema.localTables) {
          if (database[t]) {
            try {
              await database[t].bulkPut(docs);
            } catch {
              for (const r of docs) {
                try {
                  await database[t].put(r);
                } catch {}
              }
            }
          }
        }
        total += docs.length;
      }
    }
    return total;
  };

  const handlePullCloudToPc = async () => {
    if (!window.navigator.onLine) {
      alert('⚠️ Offline. Cloud එකෙන් ලබා ගැනීමට Internet සම්බන්ධතාවය අවශ්‍යයි.');
      return;
    }
    setPulling(true);
    setStatus('exporting');
    setStatusMessage('📥 Cloud -> PC බාගත වෙමින් පවතී...');
    try {
      const n = await pullCloudDataToLocalDb();
      const saveRes = await saveAllRecordsToSingleJson(cleanUid, user?.email);
      await loadStats();
      await loadFirebaseCounts();
      await loadJsonCounts();
      setStatus('success');
      setStatusMessage(`✅ Cloud දත්ත සහ Local Records ${saveRes.total}ක් Single JSON File එකට සුරැකිණි.`);
      alert(`🎉 සාර්ථකයි!\n\nCloud දත්ත සහ PC Records ${saveRes.total}ක් Hard Disk හි Single JSON ගොනුවට සාර්ථකව Save විය.\n📁 ${saveRes.path}`);
    } catch (e) {
      setStatus('error');
      setStatusMessage('❌ ' + (e?.message || e));
    } finally {
      if (isMountedRef.current) setPulling(false);
    }
  };

  const handleSaveSingleJsonNow = async () => {
    setSavingJson(true);
    setStatusMessage('💾 සියලුම Records තනි JSON ගොනුවට Hard Disk එකට Save වෙමින්...');
    try {
      const res = await saveAllRecordsToSingleJson(cleanUid, user?.email);
      await loadStats();
      await loadJsonCounts();
      setStatus('success');
      setStatusMessage(`✅ Records ${res.total}ක් "${res.path}" ලෙස Hard Disk එකට Save විය.`);
      alert(`🎉 Single JSON Save සාර්ථකයි!\n\n📦 මුළු Records ගණන: ${res.total}\n📁 ගොනුව: ${res.path}`);
    } catch (e) {
      setStatus('error');
      setStatusMessage('❌ ' + (e?.message || e));
    } finally {
      setSavingJson(false);
    }
  };

  // ── 3-WAY VIEWER ──
  const handleViewRecords = async (source, key) => {
    setViewer({ open: true, source, category: key, records: [], loading: true, search: '' });
    try {
      if (source === 'local') {
        const database = await ensureDbOpen();
        const schema = SYNC_SCHEMAS.find((s) => s.key === key);
        const map = new Map();
        for (const tName of schema.localTables) {
          if (database && database[tName]) {
            const all = await database[tName].toArray();
            all.forEach((r) => {
              if (r && (String(r.uid || r.userId || '').trim() === cleanUid || !r.uid || r.uid === 'local_user')) {
                map.set(r.id || r.docId || JSON.stringify(r), r);
              }
            });
          }
        }
        setViewer((v) => ({ ...v, records: Array.from(map.values()), loading: false }));
      } else if (source === 'json') {
        const res = await readAllRecordsFromSingleJson(cleanUid);
        const arr = res?.data?.[key] || [];
        setViewer((v) => ({ ...v, records: arr, loading: false }));
      } else if (source === 'cloud') {
        if (!navigator.onLine) {
          alert('Cloud Records බැලීමට Internet අවශ්‍යයි.');
          setViewer((v) => ({ ...v, loading: false }));
          return;
        }
        const schema = SYNC_SCHEMAS.find((s) => s.key === key);
        const map = new Map();
        for (const col of schema.firestoreCols) {
          try {
            const s1 = await getDocs(query(collection(db, col), where('uid', '==', cleanUid)));
            s1.docs.forEach((d) => map.set(d.id, { id: d.id, ...d.data() }));
            const s2 = await getDocs(query(collection(db, col), where('userId', '==', cleanUid)));
            s2.docs.forEach((d) => {
              if (!map.has(d.id)) map.set(d.id, { id: d.id, ...d.data() });
            });
          } catch {}
        }
        setViewer((v) => ({ ...v, records: Array.from(map.values()), loading: false }));
      }
    } catch (e) {
      setViewer((v) => ({ ...v, loading: false }));
    }
  };

  const handleExportToChosenLocation = async () => {
    setStatus('exporting');
    setStatusMessage('🔄 Backup සකසමින්...');
    try {
      const payload = await collectAllSystemRecords(cleanUid, user?.email);
      if (payload.counts._total === 0) {
        setStatus('error');
        setStatusMessage('⚠️ සුරැකීමට Data නොමැත.');
        return;
      }
      const now = new Date();
      const fn = `POS_Backup_${cleanUid.slice(0, 8)}_${now.toISOString().slice(0, 10)}_${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}.json`;
      const res = await saveJsonWithFolderPicker(fn, JSON.stringify(payload, null, 2));
      if (res?.cancelled) {
        setStatus('idle');
        setStatusMessage('ℹ️ අවලංගු කරන ලදී.');
        return;
      }
      if (res?.success) {
        setStatus('success');
        setStatusMessage(`✅ Records ${payload.counts._total}ක් "${res.path}" ලෙස Save විය.`);
      }
    } catch (err) {
      setStatus('error');
      setStatusMessage('❌ ' + (err?.message || err));
    }
  };

  const handleDirectFileRestore = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!window.confirm(`"${file.name}" Backup ගොනුව Restore කිරීමට අවශ්‍යද?`)) return;
    try {
      const raw = JSON.parse(await file.text());
      const backupData = raw.data && typeof raw.data === 'object' ? raw.data : raw;
      for (const tbl of Object.keys(backupData)) {
        if (tbl.startsWith('_')) continue;
        if (Array.isArray(backupData[tbl])) {
          backupData[tbl] = backupData[tbl].map((rec) => ({
            ...rec,
            uid: cleanUid,
            userId: cleanUid,
            synced: 1,
            _synced: true,
          }));
        }
      }
      if (await restoreFromBackup(backupData)) {
        await saveAllRecordsToSingleJson(cleanUid, user?.email);
        alert('🎉 Restore සාර්ථකයි!');
        window.location.reload();
      }
    } catch (err) {
      alert('❌ ' + (err?.message || err));
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSelectBackupPath = async () => {
    try {
      if (isElectron && window.electronAPI?.selectBackupFolder) {
        const r = await window.electronAPI.selectBackupFolder();
        const p = typeof r === 'string' ? r : r?.path || '';
        if (p) {
          setBackupPath(p);
          localStorage.setItem('pos_backup_path', p);
        }
        return;
      }
      if (typeof window.showDirectoryPicker === 'function') {
        const ok = await setupBackupDirectory();
        if (ok) {
          const h = await getBackupDirHandle();
          const d = '📁 ' + (h?.name || 'Selected Folder');
          setBackupPath(d);
          localStorage.setItem('pos_backup_path', d);
        }
      }
    } catch (err) {
      setStatusMessage('❌ ' + (err?.message || err));
    }
  };

  const filteredViewerRecords = viewer.records
    .filter((r) => {
      if (!viewer.search) return true;
      try {
        return JSON.stringify(r).toLowerCase().includes(viewer.search.toLowerCase());
      } catch {
        return true;
      }
    })
    .slice(0, 200);

  const Row = ({ label, localN, k }) => (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        padding: '3px 0',
        borderBottom: '1px solid rgba(255,255,255,0.06)',
      }}
    >
      <span>{label}:</span>
      <span style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
        <strong>{localN ?? 0}</strong>
        <button
          onClick={() => handleViewRecords('local', k)}
          title="IndexedDB බලන්න"
          style={{
            background: '#0ea5e9',
            border: 'none',
            borderRadius: '4px',
            cursor: 'pointer',
            fontSize: '11px',
            padding: '1px 6px',
            color: '#fff',
          }}
        >
          👁️ DB
        </button>
      </span>
    </div>
  );

  return (
    <div
      style={{
        background: 'linear-gradient(135deg, #1e1b4b 0%, #312e81 100%)',
        borderRadius: '16px',
        padding: '24px',
        color: '#fff',
        boxShadow: '0 10px 25px rgba(0,0,0,0.2)',
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".json"
        style={{ display: 'none' }}
        onChange={handleDirectFileRestore}
      />
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: '16px',
          flexWrap: 'wrap',
          gap: '10px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ fontSize: '26px' }}>🗄️</span>
          <div>
            <h2 style={{ margin: 0, fontSize: '18px', fontWeight: '700' }}>
              Universal Backup - 3 Sources Viewer (v4.5)
            </h2>
            <div style={{ fontSize: '12px', color: '#93c5fd' }}>
              👤 {user?.email || cleanUid.slice(0, 8)}{' '}
              <span
                style={{
                  background: '#059669',
                  padding: '2px 6px',
                  borderRadius: '4px',
                  fontSize: '10px',
                  marginLeft: '6px',
                }}
              >
                🔒 User Isolation
              </span>{' '}
              <span
                style={{
                  background: '#d97706',
                  padding: '2px 6px',
                  borderRadius: '4px',
                  fontSize: '10px',
                  marginLeft: '6px',
                }}
              >
                📄 Single JSON File
              </span>
            </div>
          </div>
        </div>
        <button
          onClick={() => {
            loadStats();
            loadFirebaseCounts();
            loadJsonCounts();
          }}
          style={{
            padding: '6px 14px',
            background: '#38bdf8',
            color: '#000',
            border: 'none',
            borderRadius: '6px',
            fontSize: '12px',
            fontWeight: 'bold',
            cursor: 'pointer',
          }}
        >
          🔄 Refresh All 3
        </button>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
          gap: '16px',
          marginBottom: '20px',
        }}
      >
        {/* Column 1: IndexedDB */}
        <div
          style={{
            background: 'rgba(255,255,255,0.08)',
            borderRadius: '12px',
            padding: '16px',
            border: '1px solid rgba(56,189,248,0.4)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '10px' }}>
            <span style={{ fontWeight: '700', color: '#38bdf8', fontSize: '14px' }}>💻 PC IndexedDB</span>
            <strong style={{ color: '#38bdf8' }}>{stats._total || 0}</strong>
          </div>
          <div style={{ fontSize: '12px', color: '#cbd5e1' }}>
            <Row label="📄 Invoices" localN={stats.invoices} k="invoices" />
            <Row label="👥 Customers" localN={stats.customers} k="customers" />
            <Row label="🧾 Transactions" localN={stats.customerTransactions} k="customerTransactions" />
            <Row label="💰 Loans & Debts" localN={stats.customerLoans} k="customerLoans" />
            <Row label="💵 Payments" localN={stats.payments} k="payments" />
            <Row label="📦 Items" localN={stats.items} k="items" />
            <Row label="↩️ Returns" localN={stats.returns} k="returns" />
            <Row label="🛒 Purchases" localN={stats.purchases} k="purchases" />
            <Row label="🏭 Suppliers" localN={stats.suppliers} k="suppliers" />
          </div>
        </div>

        {/* Column 2: Single JSON */}
        <div
          style={{
            background: 'rgba(255,255,255,0.08)',
            borderRadius: '12px',
            padding: '16px',
            border: '1px solid rgba(251,191,36,0.5)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '10px' }}>
            <span style={{ fontWeight: '700', color: '#fbbf24', fontSize: '14px' }}>📄 PC Single JSON File</span>
            <strong style={{ color: '#fbbf24' }}>{jsonCounts?._total ?? '0'}</strong>
          </div>
          <div style={{ fontSize: '11px', color: '#fde68a', wordBreak: 'break-all', marginBottom: '8px' }}>
            {jsonCounts?._path || 'Auto saved on PC Hard Disk'}
            <br />
            {jsonCounts?._meta?.exportedAt ? '🕒 ' + new Date(jsonCounts._meta.exportedAt).toLocaleTimeString() : ''}
          </div>
          <div style={{ fontSize: '12px', color: '#cbd5e1' }}>
            {SYNC_SCHEMAS.slice(0, 9).map((s) => (
              <div
                key={s.key}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  padding: '3px 0',
                  borderBottom: '1px solid rgba(255,255,255,0.06)',
                }}
              >
                <span>{s.label.split(' ')[0]}:</span>
                <span style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                  <strong>{jsonCounts?.[s.key] ?? 0}</strong>
                  <button
                    onClick={() => handleViewRecords('json', s.key)}
                    style={{
                      background: '#f59e0b',
                      border: 'none',
                      borderRadius: '4px',
                      cursor: 'pointer',
                      fontSize: '11px',
                      padding: '1px 6px',
                      color: '#000',
                      fontWeight: 'bold',
                    }}
                  >
                    👁️ JSON
                  </button>
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Column 3: Firebase Cloud */}
        <div
          style={{
            background: 'rgba(255,255,255,0.08)',
            borderRadius: '12px',
            padding: '16px',
            border: '1px solid rgba(34,197,94,0.4)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '10px' }}>
            <span style={{ fontWeight: '700', color: '#22c55e', fontSize: '14px' }}>☁️ Firebase Cloud</span>
            <strong style={{ color: '#22c55e' }}>{loadingCloud ? '⏳' : `${firebaseCounts?._total || 0}`}</strong>
          </div>
          <div style={{ fontSize: '12px', color: '#cbd5e1' }}>
            {SYNC_SCHEMAS.slice(0, 9).map((s) => (
              <div
                key={s.key}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  padding: '3px 0',
                  borderBottom: '1px solid rgba(255,255,255,0.06)',
                }}
              >
                <span>{s.label.split(' ')[0]}:</span>
                <span style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                  <strong>{firebaseCounts?.[s.key] || 0}</strong>
                  <button
                    onClick={() => handleViewRecords('cloud', s.key)}
                    style={{
                      background: '#22c55e',
                      border: 'none',
                      borderRadius: '4px',
                      cursor: 'pointer',
                      fontSize: '11px',
                      padding: '1px 6px',
                      color: '#fff',
                    }}
                  >
                    👁️ Cloud
                  </button>
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: '12px',
          marginBottom: '16px',
        }}
      >
        <button
          onClick={handlePullCloudToPc}
          disabled={pulling}
          style={{
            padding: '14px',
            borderRadius: '10px',
            border: 'none',
            background: '#0284c7',
            color: 'white',
            fontWeight: '700',
            fontSize: '14px',
            cursor: 'pointer',
          }}
        >
          {pulling ? '⏳ බාගත වෙමින්...' : '☁️ ➔ 💻 Pull Cloud to PC + JSON'}
        </button>
        <button
          onClick={handleSaveSingleJsonNow}
          disabled={savingJson}
          style={{
            padding: '14px',
            borderRadius: '10px',
            border: 'none',
            background: '#d97706',
            color: 'white',
            fontWeight: '700',
            fontSize: '14px',
            cursor: 'pointer',
          }}
        >
          {savingJson ? '⏳ Saving...' : '📄 Save ALL to Single JSON NOW'}
        </button>
        <button
          onClick={handleExportToChosenLocation}
          disabled={status === 'exporting'}
          style={{
            padding: '14px',
            borderRadius: '10px',
            border: 'none',
            background: '#10b981',
            color: 'white',
            fontWeight: '700',
            fontSize: '14px',
            cursor: 'pointer',
          }}
        >
          💾 Export Custom (.JSON)
        </button>
        <button
          onClick={() => fileInputRef.current?.click()}
          style={{
            padding: '14px',
            borderRadius: '10px',
            border: 'none',
            background: '#ea580c',
            color: 'white',
            fontWeight: '700',
            fontSize: '14px',
            cursor: 'pointer',
          }}
        >
          📂 Restore JSON
        </button>
      </div>

      <div
        style={{
          padding: '12px 16px',
          background: 'rgba(255,255,255,0.05)',
          borderRadius: '12px',
          border: '1px dashed rgba(255,255,255,0.2)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '10px',
        }}
      >
        <div>
          <div style={{ fontSize: '13px', fontWeight: '700', color: '#fbbf24' }}>
            📄 Auto Single JSON File: WeerakkodiPOS_ALL_DATA_{cleanUid.slice(0, 8)}.json
          </div>
          <div style={{ fontSize: '11px', color: '#cbd5e1' }}>Storage Directory: {backupPath}</div>
        </div>
        <button
          onClick={handleSelectBackupPath}
          style={{
            padding: '8px 14px',
            background: '#fbbf24',
            color: '#000',
            border: 'none',
            borderRadius: '6px',
            fontSize: '12px',
            fontWeight: 'bold',
            cursor: 'pointer',
          }}
        >
          📂 CHANGE FOLDER
        </button>
      </div>

      {statusMessage && (
        <div
          style={{
            marginTop: '12px',
            padding: '10px 14px',
            background: status === 'error' ? 'rgba(239,68,68,0.2)' : 'rgba(16,185,129,0.2)',
            border: `1px solid ${status === 'error' ? '#ef4444' : '#10b981'}`,
            borderRadius: '8px',
            fontSize: '13px',
          }}
        >
          {statusMessage}
        </div>
      )}

      {/* Viewer Modal */}
      {viewer.open && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.7)',
            zIndex: 10000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
          }}
          onClick={() => setViewer((v) => ({ ...v, open: false }))}
        >
          <div
            style={{
              background: '#1e293b',
              borderRadius: '12px',
              width: '100%',
              maxWidth: '900px',
              maxHeight: '85vh',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              style={{
                padding: '14px 18px',
                borderBottom: '1px solid rgba(255,255,255,0.1)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <strong>
                👁️ {viewer.source === 'local' ? '💻 IndexedDB' : viewer.source === 'json' ? '📄 JSON File' : '☁️ Cloud'} -{' '}
                {viewer.category} ({viewer.records.length})
              </strong>
              <button
                onClick={() => setViewer((v) => ({ ...v, open: false }))}
                style={{
                  background: '#ef4444',
                  color: '#fff',
                  border: 'none',
                  borderRadius: '6px',
                  padding: '6px 12px',
                  cursor: 'pointer',
                  fontWeight: 'bold',
                }}
              >
                ✖ Close
              </button>
            </div>
            <div style={{ padding: '10px 18px' }}>
              <input
                value={viewer.search}
                onChange={(e) => setViewer((v) => ({ ...v, search: e.target.value }))}
                placeholder="🔍 Search records..."
                style={{
                  width: '100%',
                  padding: '8px 12px',
                  borderRadius: '8px',
                  border: '1px solid #475569',
                  background: '#0f172a',
                  color: '#fff',
                }}
              />
            </div>
            <div style={{ overflow: 'auto', padding: '0 18px 18px', fontSize: '11px' }}>
              {viewer.loading ? (
                <div style={{ padding: '20px', textAlign: 'center' }}>⏳ Loading...</div>
              ) : filteredViewerRecords.length === 0 ? (
                <div style={{ padding: '20px', textAlign: 'center', color: '#94a3b8' }}>No records found.</div>
              ) : (
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ background: '#0f172a' }}>
                      {Object.keys(filteredViewerRecords[0] || {})
                        .slice(0, 7)
                        .map((k) => (
                          <th
                            key={k}
                            style={{
                              padding: '6px',
                              textAlign: 'left',
                              borderBottom: '1px solid #334155',
                              color: '#38bdf8',
                            }}
                          >
                            {k}
                          </th>
                        ))}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredViewerRecords.map((r, i) => (
                      <tr key={i} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                        {Object.keys(filteredViewerRecords[0])
                          .slice(0, 7)
                          .map((k) => (
                            <td
                              key={k}
                              style={{
                                padding: '6px',
                                maxWidth: '150px',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {String(r[k] ?? '')}
                            </td>
                          ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <div style={{ marginTop: '8px', color: '#94a3b8' }}>
                Showing {filteredViewerRecords.length} / {viewer.records.length} (max 200)
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}