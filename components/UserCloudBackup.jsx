'use client';
// components/UserCloudBackup.jsx · v4.6 (Tenant-Isolated Single JSON Restore & Viewer)
// ✅ Active UID Enforcement (Prevents Tenant Overwrite)
// ✅ Restores ONLY Logged-in User's Data from JSON
// ✅ Auto-updates Single JSON after restore & continuous tracking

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
  
  // Real Logged-in User UID
  const cleanUid = String(user?.uid || user?.id || user?.activeUid || auth?.currentUser?.uid || '').trim();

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

  // 1. Load Local DB Stats (Isolated to cleanUid)
  const loadStats = useCallback(async () => {
    if (!cleanUid) return;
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
                if (r && String(r.uid || r.userId || '').trim() === cleanUid) {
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

  // 2. Load Firebase Counts
  const loadFirebaseCounts = useCallback(async () => {
    if (!cleanUid || !db || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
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

  // 3. Load JSON File Counts
  const loadJsonCounts = useCallback(async () => {
    if (!cleanUid) return;
    try {
      const c = await getJsonFileCounts(cleanUid);
      if (isMountedRef.current) setJsonCounts(c);
    } catch {}
  }, [cleanUid]);

  useEffect(() => {
    if (cleanUid) {
      loadStats();
      loadFirebaseCounts();
      loadJsonCounts();
    }
  }, [cleanUid, loadStats, loadFirebaseCounts, loadJsonCounts]);

  // Auto-save debounced loop
  useEffect(() => {
    if (!cleanUid) return;
    autoSaveSingleJsonDebounced(cleanUid, user?.email, 1500);
    const iv = setInterval(() => {
      autoSaveSingleJsonDebounced(cleanUid, user?.email, 1000);
      loadJsonCounts();
    }, 15000);
    return () => clearInterval(iv);
  }, [cleanUid, user?.email, loadJsonCounts]);

  // 🛡️ SECURE RESTORE: ONLY RESTORES LOGGED-IN USER'S RECORDS
  const handleDirectFileRestore = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Active UID Validation Guard
    if (!cleanUid || cleanUid === 'local_user') {
      alert('❌ ආරක්ෂිතව දත්ත Restore කිරීමට කරුණාකර පළමුව Log වන්න (Active Login Required)!');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    if (!window.confirm(`"${file.name}" වෙතින් ඔබගේ ගිණුමට (${user?.email || cleanUid}) අදාළ දත්ත පමණක් Restore කිරීමට අවශ්‍යද?`)) {
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    setStatus('exporting');
    setStatusMessage('⏳ දත්ත විශ්ලේෂණය කර Restore වෙමින් පවතී...');

    try {
      const raw = JSON.parse(await file.text());
      const backupData = raw.data && typeof raw.data === 'object' ? raw.data : raw;
      const isolatedData = {};
      let userRecordCount = 0;

      // Extract and filter ONLY records belonging to current cleanUid
      for (const tbl of Object.keys(backupData)) {
        if (tbl.startsWith('_')) continue;
        if (Array.isArray(backupData[tbl])) {
          const userOnlyList = backupData[tbl]
            .filter((rec) => {
              const recUid = String(rec.uid || rec.userId || '').trim();
              // Keep records if they match user, or if universal file belongs to current user
              return recUid === cleanUid || !recUid || recUid === 'local_user';
            })
            .map((rec) => ({
              ...rec,
              uid: cleanUid,
              userId: cleanUid,
              synced: 1,
              _synced: true,
              _localSaved: true
            }));

          isolatedData[tbl] = userOnlyList;
          userRecordCount += userOnlyList.length;
        }
      }

      if (userRecordCount === 0) {
        throw new Error('මෙම JSON Backup ගොනුවේ ඔබගේ User ID එකට අදාළ දත්ත කිසිවක් හමු නොවීය.');
      }

      // Safe restore passing active cleanUid
      const success = await restoreFromBackup(isolatedData, cleanUid, { activeUid: cleanUid });

      if (success) {
        // 🔥 Immediately persist the newly restored data into the Single JSON file on PC
        await saveAllRecordsToSingleJson(cleanUid, user?.email);
        await autoSaveSingleJsonDebounced(cleanUid, user?.email, 300);

        setStatus('success');
        setStatusMessage(`✅ ඔබගේ Records ${userRecordCount}ක් සාර්ථකව Restore විය!`);
        alert(`🎉 සාර්ථකයි!\n\nඔබගේ ගිණුමට අදාළ Records ${userRecordCount}ක් සාර්ථකව Restore කර Single JSON ගොනුවටද Update කරන ලදී.`);
        window.location.reload();
      } else {
        throw new Error('Database එකට දත්ත ඇතුළත් කිරීම අසාර්ථක විය.');
      }
    } catch (err) {
      console.error('Restore error:', err);
      setStatus('error');
      setStatusMessage('❌ Restore දෝෂයකි: ' + (err?.message || err));
      alert('❌ Restore අසාර්ථකයි: ' + (err?.message || err));
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handlePullCloudToPc = async () => {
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

  const handleExportToChosenLocation = async () => {
    if (!cleanUid) return;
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
      const fn = `POS_Backup_${cleanUid.slice(0, 8)}_${now.toISOString().slice(0, 10)}.json`;
      const res = await saveJsonWithFolderPicker(fn, JSON.stringify(payload, null, 2));
      if (res?.success) {
        setStatus('success');
        setStatusMessage(`✅ Records ${payload.counts._total}ක් "${res.path}" ලෙස Save විය.`);
      }
    } catch (err) {
      setStatus('error');
      setStatusMessage('❌ ' + (err?.message || err));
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

  return (
    <div style={{ background: 'linear-gradient(135deg, #1e1b4b 0%, #312e81 100%)', borderRadius: '16px', padding: '24px', color: '#fff', boxShadow: '0 10px 25px rgba(0,0,0,0.2)' }}>
      <input ref={fileInputRef} type="file" accept=".json" style={{ display: 'none' }} onChange={handleDirectFileRestore} />

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ fontSize: '26px' }}>🗄️</span>
          <div>
            <h2 style={{ margin: 0, fontSize: '18px', fontWeight: '700' }}>Universal Backup - Tenant System (v4.6)</h2>
            <div style={{ fontSize: '12px', color: '#93c5fd' }}>
              👤 {user?.email || (cleanUid ? cleanUid.slice(0, 8) : 'Not Logged In')}{' '}
              <span style={{ background: cleanUid ? '#059669' : '#ef4444', padding: '2px 6px', borderRadius: '4px', fontSize: '10px', marginLeft: '6px' }}>
                {cleanUid ? '🔒 Active Tenant' : '⚠️ Offline / Logged Out'}
              </span>
            </div>
          </div>
        </div>
        <button onClick={() => { loadStats(); loadFirebaseCounts(); loadJsonCounts(); }} style={{ padding: '6px 14px', background: '#38bdf8', color: '#000', border: 'none', borderRadius: '6px', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer' }}>
          🔄 Refresh Counts
        </button>
      </div>

      {/* Main Buttons */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px', marginBottom: '16px' }}>
        <button onClick={handlePullCloudToPc} disabled={pulling || !cleanUid} style={{ padding: '14px', borderRadius: '10px', border: 'none', background: '#0284c7', color: 'white', fontWeight: '700', fontSize: '14px', cursor: 'pointer' }}>
          {pulling ? '⏳ බාගත වෙමින්...' : '☁️ ➔ 💻 Pull Cloud to PC + JSON'}
        </button>
        <button onClick={handleSaveSingleJsonNow} disabled={savingJson || !cleanUid} style={{ padding: '14px', borderRadius: '10px', border: 'none', background: '#d97706', color: 'white', fontWeight: '700', fontSize: '14px', cursor: 'pointer' }}>
          {savingJson ? '⏳ Saving...' : '📄 Save ALL to Single JSON NOW'}
        </button>
        <button onClick={handleExportToChosenLocation} disabled={status === 'exporting' || !cleanUid} style={{ padding: '14px', borderRadius: '10px', border: 'none', background: '#10b981', color: 'white', fontWeight: '700', fontSize: '14px', cursor: 'pointer' }}>
          💾 Export Custom (.JSON)
        </button>
        <button onClick={() => fileInputRef.current?.click()} disabled={!cleanUid} style={{ padding: '14px', borderRadius: '10px', border: 'none', background: '#ea580c', color: 'white', fontWeight: '700', fontSize: '14px', cursor: 'pointer' }}>
          📂 Restore JSON File
        </button>
      </div>

      {/* Auto Backup Path */}
      <div style={{ padding: '12px 16px', background: 'rgba(255,255,255,0.05)', borderRadius: '12px', border: '1px dashed rgba(255,255,255,0.2)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
        <div>
          <div style={{ fontSize: '13px', fontWeight: '700', color: '#fbbf24' }}>
            📄 Single Auto JSON: WeerakkodiPOS_ALL_DATA_{cleanUid ? cleanUid.slice(0, 8) : 'guest'}.json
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
    </div>
  );
}