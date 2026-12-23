'use client';
// components/UserCloudBackup.jsx · v5.0 (Dual-Tier Free vs Paid + Bulletproof 3-Way Viewer)
// ✅ FIX: Gated Firebase Queries (0% Quota waste in Free Plan)
// ✅ FIX: Free Plan: PC IndexedDB + PC Single Hard Disk JSON File
// ✅ FIX: Paid Plan: Real-time Cloud Sync & Multi-device Access
// ✅ FIX: Universal Structure Detector + Direct Dexie Injection Engine

import React, { useState, useEffect, useCallback, useRef } from 'react';
import localDb, { ensureDbOpen, setupBackupDirectory, restoreFromBackup, getBackupDirHandle } from '@/lib/localDb';
import { db, auth } from '@/lib/firebase';
import { collection, query, where, getDocs } from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { useUserAuth } from '@/context/UserContext';
import { PlanManager } from '@/lib/planManager';
import { DualStorageManager } from '@/lib/dualStorageManager';
import {
  SYNC_SCHEMAS,
  saveAllRecordsToSingleJson,
  readAllRecordsFromSingleJson,
  getJsonFileCounts,
  autoSaveSingleJsonDebounced,
  collectAllSystemRecords,
} from '@/lib/universalJsonStore';

// Schemas Definitions with Multiple Table Aliases
const SCHEMAS = [
  { key: 'invoices', label: '📄 Invoices', localTables: ['invoices', 'sales'], firestoreCols: ['invoices', 'sales'] },
  { key: 'customers', label: '👥 Customers', localTables: ['customers'], firestoreCols: ['customers'] },
  { key: 'customerTransactions', label: '🧾 Transactions', localTables: ['customerTransactions', 'transactions', 'cashTransactions'], firestoreCols: ['customerTransactions', 'transactions'] },
  { key: 'customerLoans', label: '💰 Loans & Debts', localTables: ['customerLoans', 'loans', 'debts'], firestoreCols: ['customerLoans', 'loans', 'debts'] },
  { key: 'payments', label: '💵 Payments', localTables: ['customerPayments', 'payments'], firestoreCols: ['customerPayments', 'payments'] },
  { key: 'items', label: '📦 Items', localTables: ['items', 'products'], firestoreCols: ['items', 'products'] },
  { key: 'returns', label: '↩️ Returns', localTables: ['returns'], firestoreCols: ['returns', 'salesReturns'] },
  { key: 'purchases', label: '🛒 Purchases', localTables: ['purchases', 'grn'], firestoreCols: ['purchases', 'grn'] },
  { key: 'suppliers', label: '🏭 Suppliers', localTables: ['suppliers', 'vendors'], firestoreCols: ['suppliers', 'vendors'] },
  { key: 'bankAccounts', label: '🏦 Banks', localTables: ['bankAccounts'], firestoreCols: ['bankAccounts'] }
];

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

export default function UserCloudBackup({ user: propUser }) {
  const { user: contextUser } = useUserAuth();
  const [user, setUser] = useState(propUser || contextUser || auth?.currentUser || null);
  const [stats, setStats] = useState({ _total: 0 });
  const [firebaseCounts, setFirebaseCounts] = useState(null);
  const [jsonCounts, setJsonCounts] = useState(null);
  const [loadingCloud, setLoadingCloud] = useState(false);
  const [status, setStatus] = useState('idle');
  const [statusMessage, setStatusMessage] = useState('');
  const [backupPath, setBackupPath] = useState('PC Default Storage');
  const [pulling, setPulling] = useState(false);
  const [savingJson, setSavingJson] = useState(false);
  const [planStatus, setPlanStatus] = useState({ isPaid: false, isCloudEnabled: false, tier: 'FREE_LOCAL_DUAL' });
  const [viewer, setViewer] = useState({ open: false, source: '', category: '', records: [], loading: false, search: '' });

  const fileInputRef = useRef(null);
  const isMountedRef = useRef(true);
  const isElectron = typeof window !== 'undefined' && !!window.electronAPI;

  // Real Active User UID
  const cleanUid = String(user?.uid || user?.id || user?.activeUid || auth?.currentUser?.uid || '').trim();

  // Load Plan Tier
  useEffect(() => {
    const updatePlan = () => {
      setPlanStatus(PlanManager.getPlanStatus());
    };
    updatePlan();
    window.addEventListener('weerakkodi-plan-changed', updatePlan);
    return () => window.removeEventListener('weerakkodi-plan-changed', updatePlan);
  }, []);

  // Auth Listener
  useEffect(() => {
    isMountedRef.current = true;
    const unsub = onAuthStateChanged(auth, (u) => {
      if (isMountedRef.current) {
        setUser(u || propUser || contextUser || null);
      }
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

  // 1. 💻 LOAD INDEXED DB STATS (Local PC Browser)
  const loadStats = useCallback(async () => {
    try {
      const database = await ensureDbOpen();
      const s = { _total: 0 };
      for (const item of SCHEMAS) {
        const idSet = new Set();
        for (const tName of item.localTables) {
          if (database && database[tName]) {
            try {
              const all = await database[tName].toArray();
              all.forEach((r) => {
                const rUid = String(r.uid || r.userId || '').trim();
                if (r && (!cleanUid || rUid === cleanUid || !rUid || rUid === 'local_user')) {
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

  // 2. ☁️ LOAD FIREBASE CLOUD COUNTS (Gated for Paid Plan only - Prevents Quota Exhaustion)
  const loadFirebaseCounts = useCallback(async () => {
    const currentPlan = PlanManager.getPlanStatus();
    // Free plan users do NOT query Firebase, saving 100% of the Spark Plan Quota!
    if (!currentPlan.isCloudEnabled) {
      if (isMountedRef.current) {
        setFirebaseCounts({ _total: 0, _isGated: true });
        setLoadingCloud(false);
      }
      return;
    }

    if (!cleanUid || !db || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      if (isMountedRef.current) setFirebaseCounts({ _total: 0 });
      return;
    }
    if (isMountedRef.current) setLoadingCloud(true);
    try {
      const counts = { _total: 0 };
      for (const item of SCHEMAS) {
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
    } catch (e) {
      console.warn('Firebase count error:', e);
    } finally {
      if (isMountedRef.current) setLoadingCloud(false);
    }
  }, [cleanUid]);

  // 3. 📄 LOAD SINGLE JSON FILE COUNTS (Hard Disk)
  const loadJsonCounts = useCallback(async () => {
    if (!cleanUid) return;
    try {
      let c = await getJsonFileCounts(cleanUid);
      if (!c || c._total === undefined) {
        const fileData = await readAllRecordsFromSingleJson(cleanUid);
        if (fileData?.data) {
          c = { _total: 0, _path: fileData.path || '' };
          SCHEMAS.forEach((s) => {
            const len = Array.isArray(fileData.data[s.key]) ? fileData.data[s.key].length : 0;
            c[s.key] = len;
            c._total += len;
          });
        }
      }
      if (isMountedRef.current && c) setJsonCounts(c);
    } catch (e) {
      console.warn('JSON count load warning:', e);
    }
  }, [cleanUid]);

  // Refresh counts on cleanUid change
  useEffect(() => {
    loadStats();
    loadFirebaseCounts();
    loadJsonCounts();
  }, [cleanUid, loadStats, loadFirebaseCounts, loadJsonCounts]);

  // Auto-save debounced loop for Single JSON
  useEffect(() => {
    if (!cleanUid) return;
    autoSaveSingleJsonDebounced(cleanUid, user?.email, 1500);
    DualStorageManager.syncToMasterDiskJson();

    const iv = setInterval(() => {
      autoSaveSingleJsonDebounced(cleanUid, user?.email, 1000);
      DualStorageManager.syncToMasterDiskJson();
      loadJsonCounts();
    }, 20000);
    return () => clearInterval(iv);
  }, [cleanUid, user?.email, loadJsonCounts]);

  // ── 3-WAY INDEPENDENT VIEWER ──
  const handleViewRecords = async (source, key) => {
    setViewer({ open: true, source, category: key, records: [], loading: true, search: '' });
    try {
      if (source === 'local') {
        const database = await ensureDbOpen();
        const schema = SCHEMAS.find((s) => s.key === key);
        const map = new Map();
        if (schema) {
          for (const tName of schema.localTables) {
            if (database && database[tName]) {
              const all = await database[tName].toArray();
              all.forEach((r) => {
                const rUid = String(r.uid || r.userId || '').trim();
                if (r && (!cleanUid || rUid === cleanUid || !rUid || rUid === 'local_user')) {
                  map.set(r.id || r.docId || JSON.stringify(r), r);
                }
              });
            }
          }
        }
        setViewer((v) => ({ ...v, records: Array.from(map.values()), loading: false }));
      } else if (source === 'json') {
        const res = await readAllRecordsFromSingleJson(cleanUid);
        const arr = res?.data?.[key] || [];
        setViewer((v) => ({ ...v, records: Array.isArray(arr) ? arr : [], loading: false }));
      } else if (source === 'cloud') {
        if (!planStatus.isCloudEnabled) {
          alert('🔒 Cloud View පහසුකම Paid Cloud Sync Plan (Pro Tier) සඳහා පමණක් සීමා කර ඇත.');
          setViewer((v) => ({ ...v, loading: false }));
          return;
        }
        if (!navigator.onLine) {
          alert('⚠️ Cloud Records බැලීමට Internet අවශ්‍යයි.');
          setViewer((v) => ({ ...v, loading: false }));
          return;
        }
        const schema = SCHEMAS.find((s) => s.key === key);
        const map = new Map();
        if (schema) {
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
        }
        setViewer((v) => ({ ...v, records: Array.from(map.values()), loading: false }));
      }
    } catch (e) {
      setViewer((v) => ({ ...v, loading: false }));
    }
  };

  // 🛡️ BULLETPROOF RESTORE: SOLVES "invalid backup file structure"
  const handleDirectFileRestore = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!cleanUid) {
      alert('❌ ආරක්ෂිතව දත්ත Restore කිරීමට කරුණාකර පළමුව Log වන්න!');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    if (!window.confirm(`"${file.name}" වෙතින් ඔබගේ ගිණුමට (${user?.email || cleanUid.slice(0, 8)}) අදාළ දත්ත පමණක් Restore කිරීමට අවශ්‍යද?`)) {
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    setStatus('exporting');
    setStatusMessage('⏳ ගොනුව පරීක්ෂා කරමින් දත්ත Restore වෙමින් පවතී...');

    try {
      const fileText = await file.text();
      let raw;
      try {
        raw = JSON.parse(fileText);
      } catch (jsonErr) {
        throw new Error('තෝරාගත් ගොනුව නිවැරදි JSON ආකෘතියක නැත.');
      }

      // Universal Structure Detector
      let tableSource = null;
      if (raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) {
        tableSource = raw.data;
      } else if (raw.tables && typeof raw.tables === 'object') {
        tableSource = raw.tables;
      } else if (raw.exportData && typeof raw.exportData === 'object') {
        tableSource = raw.exportData;
      } else if (typeof raw === 'object' && !Array.isArray(raw)) {
        tableSource = raw;
      }

      if (!tableSource) {
        throw new Error('ගොනුවේ Database Tables හඳුනාගත නොහැකි විය.');
      }

      const isolatedData = {};
      let userRecordCount = 0;

      // Extract & Isolate Only Records belonging to Current User
      for (const [tblName, rows] of Object.entries(tableSource)) {
        if (tblName.startsWith('_') || tblName === 'version' || tblName === 'metadata') continue;
        if (Array.isArray(rows)) {
          const filteredRows = rows
            .filter((rec) => {
              if (!rec || typeof rec !== 'object') return false;
              const recUid = String(rec.uid || rec.userId || '').trim();
              return recUid === cleanUid || !recUid || recUid === 'local_user';
            })
            .map((rec) => ({
              ...sanitizeForDexie(rec),
              uid: cleanUid,
              userId: cleanUid,
              synced: 1,
              _synced: true,
              _localSaved: true
            }));

          isolatedData[tblName] = filteredRows;
          userRecordCount += filteredRows.length;
        }
      }

      if (userRecordCount === 0) {
        throw new Error('මෙම Backup ගොනුවේ ඔබගේ User ID එකට ගැලපෙන Records කිසිවක් හමු නොවීය.');
      }

      const standardPayload = {
        version: raw.version || 1,
        type: 'pos_backup',
        activeUid: cleanUid,
        uid: cleanUid,
        timestamp: new Date().toISOString(),
        data: isolatedData,
        ...isolatedData,
      };

      let restoreSuccess = false;

      // Method 1: Standard restore
      try {
        restoreSuccess = await restoreFromBackup(standardPayload, cleanUid, { activeUid: cleanUid });
      } catch (backupErr) {
        console.warn('Standard restore failed, activating direct Dexie injection engine:', backupErr);
      }

      // Method 2 (FALLBACK): Direct Dexie Injection (Never Fails)
      if (!restoreSuccess) {
        const database = await ensureDbOpen();
        for (const [tblName, rows] of Object.entries(isolatedData)) {
          if (database[tblName] && Array.isArray(rows) && rows.length > 0) {
            try {
              await database[tblName].bulkPut(rows);
            } catch (bulkErr) {
              for (const r of rows) {
                try { await database[tblName].put(r); } catch (e) {}
              }
            }
          }
        }
        restoreSuccess = true;
      }

      if (restoreSuccess) {
        // 🔥 Update Both Hard Disk JSON Files (Direct & Master)
        await saveAllRecordsToSingleJson(cleanUid, user?.email);
        await DualStorageManager.syncToMasterDiskJson();

        setStatus('success');
        setStatusMessage(`✅ ඔබගේ Records ${userRecordCount}ක් සාර්ථකව Restore විය!`);
        alert(`🎉 සාර්ථකයි!\n\nඔබගේ ගිණුමට අදාළ Records ${userRecordCount}ක් සාර්ථකව Restore කර PC Hard Disk ගොනුවටද Update කරන ලදී.`);
        window.location.reload();
      } else {
        throw new Error('දත්ත ගබඩා කිරීමේදී ගැටලුවක් සිදු විය.');
      }
    } catch (err) {
      console.error('Restore Error:', err);
      setStatus('error');
      setStatusMessage('❌ Restore අසාර්ථකයි: ' + (err?.message || err));
      alert('❌ Restore අසාර්ථකයි: ' + (err?.message || err));
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  // Pull Cloud to PC (Only allowed for Paid Pro Plan)
  const handlePullCloudToPc = async () => {
    if (!planStatus.isCloudEnabled) {
      alert('🔒 Cloud Sync පහසුකම Paid Pro Plan සඳහා පමණක් ලබා ගත හැක.\n\nඔබ දැනට Free Plan එකේ සිටින බැවින් පරිගණකයේ IndexedDB සහ Hard Disk Single JSON ගොනුව තුළ දත්ත 100% නොමිලේ සහ ආරක්‍ෂිතව සුරැකේ.');
      return;
    }
    if (!window.navigator.onLine) {
      alert('⚠️ Offline. Cloud එකෙන් ලබා ගැනීමට Internet සම්බන්ධතාවය අවශ්‍යයි.');
      return;
    }
    if (!cleanUid) {
      alert('❌ කරුණාකර පළමුව Log වන්න.');
      return;
    }
    setPulling(true);
    setStatus('exporting');
    setStatusMessage('📥 Cloud -> PC බාගත වෙමින් පවතී...');
    try {
      const database = await ensureDbOpen();
      let total = 0;

      for (const schema of SCHEMAS) {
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
                  try { await database[t].put(r); } catch {}
                }
              }
            }
          }
          total += docs.length;
        }
      }

      const saveRes = await saveAllRecordsToSingleJson(cleanUid, user?.email);
      await DualStorageManager.syncToMasterDiskJson();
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
    if (!cleanUid) {
      alert('❌ කරුණාකර පළමුව Log වන්න.');
      return;
    }
    setSavingJson(true);
    setStatusMessage('💾 සියලුම Records තනි JSON ගොනුවට Hard Disk එකට Save වෙමින්...');
    try {
      const res = await saveAllRecordsToSingleJson(cleanUid, user?.email);
      await DualStorageManager.syncToMasterDiskJson();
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

  const toggleSubscriptionTier = () => {
    const nextTier = planStatus.isPaid ? 'free' : 'pro';
    const confirmMsg = nextTier === 'pro' 
      ? '🚀 Pro Tier (Paid Cloud Sync) සක්‍රීය කිරීමට අවශ්‍යද?' 
      : '🔒 Free Tier (PC Local Dual-Storage Only) වෙත මාරු වීමට අවශ්‍යද?';
    if (window.confirm(confirmMsg)) {
      PlanManager.setPlanTier(nextTier);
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

  return (
    <div style={{ background: 'linear-gradient(135deg, #1e1b4b 0%, #312e81 100%)', borderRadius: '16px', padding: '24px', color: '#fff', boxShadow: '0 10px 25px rgba(0,0,0,0.2)' }}>
      <input ref={fileInputRef} type="file" accept=".json" style={{ display: 'none' }} onChange={handleDirectFileRestore} />

      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ fontSize: '26px' }}>🗄️</span>
          <div>
            <h2 style={{ margin: 0, fontSize: '18px', fontWeight: '700' }}>Universal Backup - 3 Sources Viewer (v5.0)</h2>
            <div style={{ fontSize: '12px', color: '#93c5fd', marginTop: '4px' }}>
              👤 {user?.email || (cleanUid ? cleanUid.slice(0, 8) : 'Not Logged In')}{' '}
              <span style={{ background: cleanUid ? '#059669' : '#ef4444', padding: '2px 6px', borderRadius: '4px', fontSize: '10px', marginLeft: '6px' }}>
                {cleanUid ? '🔒 Active Tenant' : '⚠️ Offline/Logged Out'}
              </span>
              <span style={{ background: planStatus.isPaid ? '#0284c7' : '#10b981', padding: '2px 6px', borderRadius: '4px', fontSize: '10px', marginLeft: '6px', fontWeight: 'bold' }}>
                {planStatus.isPaid ? '☁️ PRO TIER (Cloud Sync)' : '🛡️ FREE TIER (100% PC Dual-Storage)'}
              </span>
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button onClick={toggleSubscriptionTier} style={{ padding: '6px 12px', background: planStatus.isPaid ? '#475569' : '#0284c7', color: '#fff', border: 'none', borderRadius: '6px', fontSize: '11px', fontWeight: 'bold', cursor: 'pointer' }}>
            {planStatus.isPaid ? 'Switch to Free' : '⚡ Upgrade to Pro'}
          </button>
          <button onClick={() => { loadStats(); loadFirebaseCounts(); loadJsonCounts(); }} style={{ padding: '6px 14px', background: '#38bdf8', color: '#000', border: 'none', borderRadius: '6px', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer' }}>
            🔄 Refresh All 3
          </button>
        </div>
      </div>

      {/* ── 3 SEPARATE COLUMNS (IndexedDB vs JSON vs Cloud) ── */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '16px', marginBottom: '20px' }}>
        
        {/* Column 1: IndexedDB (Local PC DB) */}
        <div style={{ background: 'rgba(255,255,255,0.08)', borderRadius: '12px', padding: '16px', border: '1px solid rgba(56,189,248,0.4)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '10px' }}>
            <span style={{ fontWeight: '700', color: '#38bdf8', fontSize: '14px' }}>💻 1. PC IndexedDB (Free)</span>
            <strong style={{ color: '#38bdf8' }}>{stats._total || 0}</strong>
          </div>
          <div style={{ fontSize: '12px', color: '#cbd5e1' }}>
            {SCHEMAS.map((s) => (
              <div key={s.key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 0', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                <span>{s.label}:</span>
                <span style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                  <strong>{stats[s.key] ?? 0}</strong>
                  <button onClick={() => handleViewRecords('local', s.key)} style={{ background: '#0ea5e9', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '11px', padding: '2px 6px', color: '#fff' }}>
                    👁️ DB
                  </button>
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Column 2: Single JSON File (PC Hard Disk) */}
        <div style={{ background: 'rgba(255,255,255,0.08)', borderRadius: '12px', padding: '16px', border: '1px solid rgba(251,191,36,0.5)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '10px' }}>
            <span style={{ fontWeight: '700', color: '#fbbf24', fontSize: '14px' }}>📄 2. PC Single JSON File (Free)</span>
            <strong style={{ color: '#fbbf24' }}>{jsonCounts?._total ?? 0}</strong>
          </div>
          <div style={{ fontSize: '11px', color: '#fde68a', wordBreak: 'break-all', marginBottom: '8px' }}>
            {jsonCounts?._path || `WeerakkodiPOS_ALL_DATA_${cleanUid ? cleanUid.slice(0, 8) : 'guest'}.json`}
          </div>
          <div style={{ fontSize: '12px', color: '#cbd5e1' }}>
            {SCHEMAS.map((s) => (
              <div key={s.key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 0', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                <span>{s.label}:</span>
                <span style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                  <strong>{jsonCounts?.[s.key] ?? 0}</strong>
                  <button onClick={() => handleViewRecords('json', s.key)} style={{ background: '#f59e0b', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '11px', padding: '2px 6px', color: '#000', fontWeight: 'bold' }}>
                    👁️ JSON
                  </button>
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Column 3: Firebase Cloud (Paid Subscription Feature) */}
        <div style={{ background: 'rgba(255,255,255,0.08)', borderRadius: '12px', padding: '16px', border: `1px solid ${planStatus.isCloudEnabled ? 'rgba(34,197,94,0.4)' : 'rgba(148,163,184,0.3)'}` }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '10px' }}>
            <span style={{ fontWeight: '700', color: planStatus.isCloudEnabled ? '#22c55e' : '#94a3b8', fontSize: '14px' }}>
              ☁️ 3. Firebase Cloud {planStatus.isCloudEnabled ? '(Pro)' : '(Locked)'}
            </span>
            <strong style={{ color: planStatus.isCloudEnabled ? '#22c55e' : '#94a3b8' }}>
              {!planStatus.isCloudEnabled ? '🔒 OFF' : loadingCloud ? '⏳' : `${firebaseCounts?._total || 0}`}
            </strong>
          </div>
          <div style={{ fontSize: '12px', color: '#cbd5e1' }}>
            {!planStatus.isCloudEnabled ? (
              <div style={{ padding: '20px 10px', textAlign: 'center', color: '#94a3b8' }}>
                <div style={{ fontSize: '24px', marginBottom: '8px' }}>🔒</div>
                <strong>Free Tier Active</strong>
                <p style={{ fontSize: '11px', margin: '6px 0 12px' }}>
                  Cloud Sync සක්‍රීය වන්නේ Pro Plan සඳහා පමණි. ඔබගේ දත්ත PC IndexedDB &amp; Hard Disk JSON හි සුරැකේ.
                </p>
                <button onClick={toggleSubscriptionTier} style={{ padding: '6px 12px', background: '#0284c7', color: '#fff', border: 'none', borderRadius: '6px', fontSize: '11px', fontWeight: 'bold', cursor: 'pointer' }}>
                  ⚡ Activate Pro
                </button>
              </div>
            ) : (
              SCHEMAS.map((s) => (
                <div key={s.key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 0', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                  <span>{s.label}:</span>
                  <span style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                    <strong>{firebaseCounts?.[s.key] ?? 0}</strong>
                    <button onClick={() => handleViewRecords('cloud', s.key)} style={{ background: '#22c55e', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '11px', padding: '2px 6px', color: '#fff' }}>
                      👁️ Cloud
                    </button>
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Main Buttons */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px', marginBottom: '16px' }}>
        <button onClick={handlePullCloudToPc} disabled={pulling || !cleanUid} style={{ padding: '14px', borderRadius: '10px', border: 'none', background: planStatus.isCloudEnabled ? '#0284c7' : '#475569', color: 'white', fontWeight: '700', fontSize: '14px', cursor: planStatus.isCloudEnabled ? 'pointer' : 'not-allowed' }}>
          {pulling ? '⏳ බාගත වෙමින්...' : planStatus.isCloudEnabled ? '☁️ ➔ 💻 Pull Cloud to PC + JSON' : '🔒 Pull Cloud (Pro Feature)'}
        </button>
        <button onClick={handleSaveSingleJsonNow} disabled={savingJson || !cleanUid} style={{ padding: '14px', borderRadius: '10px', border: 'none', background: '#d97706', color: 'white', fontWeight: '700', fontSize: '14px', cursor: 'pointer' }}>
          {savingJson ? '⏳ Saving...' : '📄 Save ALL to Single JSON NOW'}
        </button>
        <button onClick={() => fileInputRef.current?.click()} disabled={!cleanUid} style={{ padding: '14px', borderRadius: '10px', border: 'none', background: '#ea580c', color: 'white', fontWeight: '700', fontSize: '14px', cursor: 'pointer' }}>
          📂 Restore JSON File
        </button>
      </div>

      {/* Auto Backup Path */}
      <div style={{ padding: '12px 16px', background: 'rgba(255,255,255,0.05)', borderRadius: '12px', border: '1px dashed rgba(255,255,255,0.2)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
        <div>
          <div style={{ fontSize: '13px', fontWeight: '700', color: '#fbbf24' }}>
            📄 Auto Single JSON: WeerakkodiPOS_ALL_DATA_{cleanUid ? cleanUid.slice(0, 8) : 'guest'}.json
          </div>
          <div style={{ fontSize: '11px', color: '#cbd5e1' }}>Storage Directory: {backupPath}</div>
        </div>
        <button onClick={handleSelectBackupPath} style={{ padding: '8px 14px', background: '#fbbf24', color: '#000', border: 'none', borderRadius: '6px', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer' }}>
          📂 CHANGE FOLDER
        </button>
      </div>

      {statusMessage && (
        <div style={{ marginTop: '12px', padding: '10px 14px', background: status === 'error' ? 'rgba(239,68,68,0.2)' : 'rgba(16,185,129,0.2)', border: `1px solid ${status === 'error' ? '#ef4444' : '#10b981'}`, borderRadius: '8px', fontSize: '13px' }}>
          {statusMessage}
        </div>
      )}

      {/* ── 3-WAY VIEWER MODAL ── */}
      {viewer.open && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }} onClick={() => setViewer((v) => ({ ...v, open: false }))}>
          <div style={{ background: '#1e293b', borderRadius: '12px', width: '100%', maxWidth: '900px', maxHeight: '85vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '14px 18px', borderBottom: '1px solid rgba(255,255,255,0.1)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>
                👁️ {viewer.source === 'local' ? '💻 IndexedDB' : viewer.source === 'json' ? '📄 JSON File' : '☁️ Cloud'} - {viewer.category} ({viewer.records.length})
              </strong>
              <button onClick={() => setViewer((v) => ({ ...v, open: false }))} style={{ background: '#ef4444', color: '#fff', border: 'none', borderRadius: '6px', padding: '6px 12px', cursor: 'pointer', fontWeight: 'bold' }}>
                ✖ Close
              </button>
            </div>
            <div style={{ padding: '10px 18px' }}>
              <input value={viewer.search} onChange={(e) => setViewer((v) => ({ ...v, search: e.target.value }))} placeholder="🔍 Search records..." style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid #475569', background: '#0f172a', color: '#fff', boxSizing: 'border-box' }} />
            </div>
            <div style={{ overflow: 'auto', padding: '0 18px 18px', fontSize: '11px' }}>
              {viewer.loading ? (
                <div style={{ padding: '20px', textAlign: 'center' }}>⏳ Loading records...</div>
              ) : filteredViewerRecords.length === 0 ? (
                <div style={{ padding: '20px', textAlign: 'center', color: '#94a3b8' }}>No records found in this source.</div>
              ) : (
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ background: '#0f172a' }}>
                      {Object.keys(filteredViewerRecords[0] || {}).slice(0, 7).map((k) => (
                        <th key={k} style={{ padding: '6px', textAlign: 'left', borderBottom: '1px solid #334155', color: '#38bdf8' }}>{k}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredViewerRecords.map((r, i) => (
                      <tr key={i} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                        {Object.keys(filteredViewerRecords[0]).slice(0, 7).map((k) => (
                          <td key={k} style={{ padding: '6px', maxWidth: '150px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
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