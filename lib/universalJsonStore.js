'use client';
// lib/universalJsonStore.js · v4.0 (Single Universal JSON File Manager)
// ✅ Saves ALL App Records into ONE JSON file on PC Hard Disk
// ✅ Reads back for Offline Viewer
// ✅ Strict Multi-Tenant by cleanUid

import { ensureDbOpen } from '@/lib/localDb';

export const SYNC_SCHEMAS = [
  { key: 'items', label: 'භාණ්ඩ', firestoreCols: ['items', 'products'], localTables: ['items'] },
  { key: 'customers', label: 'පාරිභෝගිකයින්', firestoreCols: ['customers'], localTables: ['customers'] },
  { key: 'customerLoans', label: 'ණය', firestoreCols: ['customerLoans', 'customer_loans', 'loans'], localTables: ['customerLoans', 'customer_loans', 'loans'] },
  { key: 'customerTransactions', label: 'ගනුදෙනු', firestoreCols: ['customerTransactions', 'customer_transactions', 'transactions', 'customer_ledger'], localTables: ['customerTransactions', 'customer_transactions', 'transactions'] },
  { key: 'invoices', label: 'බිල්පත්', firestoreCols: ['invoices', 'sales'], localTables: ['invoices'] },
  { key: 'returns', label: 'ආපසු ගැනීම්', firestoreCols: ['returns', 'salesReturns', 'sales_returns'], localTables: ['returns'] },
  { key: 'purchases', label: 'මිලදී ගැනීම්', firestoreCols: ['purchases', 'grn'], localTables: ['purchases'] },
  { key: 'purchaseReturns', label: 'මිලදී ආපසු', firestoreCols: ['purchase-returns', 'purchaseReturns', 'purchase_returns'], localTables: ['purchase-returns', 'purchaseReturns'] },
  { key: 'suppliers', label: 'සැපයුම්', firestoreCols: ['suppliers', 'vendors'], localTables: ['suppliers'] },
  { key: 'payments', label: 'ගෙවීම්', firestoreCols: ['payments', 'customer_payments'], localTables: ['payments'] },
  { key: 'cashTransactions', label: 'මුදල්', firestoreCols: ['cashTransactions', 'cash_transactions'], localTables: ['cashTransactions'] },
  { key: 'bankAccounts', label: 'බැංකු', firestoreCols: ['bankAccounts', 'bank_accounts'], localTables: ['bankAccounts'] },
];

export const getSingleJsonFileName = (uid) => {
  const short = String(uid || 'nouser').slice(0, 8);
  return `WeerakkodiPOS_ALL_DATA_${short}.json`;
};

const resolveTable = (database, names) => {
  if (!database) return null;
  for (const n of names) if (database[n]) return database[n];
  return null;
};

// 1. Dexie එකෙන් ඔක්කොම එකතු කිරීම
export async function collectAllUserRecords(uid) {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid) return { data: {}, total: 0 };
  const database = await ensureDbOpen();
  const data = {};
  let total = 0;
  for (const schema of SYNC_SCHEMAS) {
    try {
      const table = resolveTable(database, schema.localTables);
      if (!table) { data[schema.key] = []; continue; }
      const all = await table.toArray();
      const mine = all.filter(r => r && (String(r.uid || r.userId || '').trim() === cleanUid || !r.uid));
      data[schema.key] = mine;
      total += mine.length;
    } catch { data[schema.key] = []; }
  }
  return { data, total };
}

// 2. Node FS Write (Electron PC Hard Disk)
function writeViaNodeFs(fileName, jsonString) {
  try {
    if (typeof window !== 'undefined' && window.require) {
      const fs = window.require('fs');
      const path = window.require('path');
      const os = window.require('os');
      const baseDir = path.join(os.homedir(), 'WeerakkodiPOS_Data');
      if (!fs.existsSync(baseDir)) fs.mkdirSync(baseDir, { recursive: true });
      const fullPath = path.join(baseDir, fileName);
      fs.writeFileSync(fullPath, jsonString, 'utf-8');
      return fullPath;
    }
  } catch (e) { console.warn('[UniversalJSON] FS write fail:', e?.message); }
  return null;
}

function readViaNodeFs(fileName) {
  try {
    if (typeof window !== 'undefined' && window.require) {
      const fs = window.require('fs');
      const path = window.require('path');
      const os = window.require('os');
      const fullPath = path.join(os.homedir(), 'WeerakkodiPOS_Data', fileName);
      if (fs.existsSync(fullPath)) {
        const txt = fs.readFileSync(fullPath, 'utf-8');
        return { text: txt, path: fullPath };
      }
    }
  } catch (e) {}
  return null;
}

// 3. MAIN SAVE - සියල්ල එක JSON එකට
export async function saveAllRecordsToSingleJson(uid, userEmail = '') {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid) return { success: false };
  try {
    const { data, total } = await collectAllUserRecords(cleanUid);
    const payload = {
      _backupMeta: {
        system: 'Weerakkodi POS',
        version: '4.0-Universal-Single-File',
        exportedAt: new Date().toISOString(),
        userUid: cleanUid,
        userEmail: userEmail || '',
        totalRecords: total,
      },
      ...data
    };
    const jsonString = JSON.stringify(payload, null, 2);
    const fileName = getSingleJsonFileName(cleanUid);

    // A) PC Hard Disk (Electron FS)
    const fsPath = writeViaNodeFs(fileName, jsonString);

    // B) Electron Preload API (if available silent save)
    if (!fsPath && typeof window !== 'undefined' && window.electronAPI?.writeAutoBackup) {
      try { await window.electronAPI.writeAutoBackup({ fileName, content: jsonString }); } catch {}
    }

    // C) LocalStorage Mirror (fallback + fast viewer)
    try {
      // ලොකු data 4MB වලට වඩා වැඩිනම් LocalStorage fail වෙනවා, එතකොට meta විතරක් save කරනවා
      if (jsonString.length < 4000000) {
        localStorage.setItem(`weerakkodi_ALL_DATA_${cleanUid}`, jsonString);
      } else {
        localStorage.setItem(`weerakkodi_ALL_DATA_${cleanUid}_meta`, JSON.stringify(payload._backupMeta));
      }
      localStorage.setItem(`weerakkodi_ALL_DATA_${cleanUid}_path`, fsPath || fileName);
      localStorage.setItem(`weerakkodi_ALL_DATA_${cleanUid}_time`, new Date().toISOString());
    } catch {}

    return { success: true, path: fsPath || fileName, total, fileName };
  } catch (e) {
    return { success: false, error: e?.message };
  }
}

// 4. MAIN READ - JSON File එකෙන් කියවීම (Offline Viewer ට)
export async function readAllRecordsFromSingleJson(uid) {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid) return null;
  const fileName = getSingleJsonFileName(cleanUid);

  // A) Try PC File
  const fromFs = readViaNodeFs(fileName);
  if (fromFs?.text) {
    try { return { data: JSON.parse(fromFs.text), path: fromFs.path }; } catch {}
  }
  // B) Try Electron Read API
  if (typeof window !== 'undefined' && window.electronAPI?.readAutoBackup) {
    try {
      const res = await window.electronAPI.readAutoBackup(fileName);
      if (res?.content) return { data: JSON.parse(res.content), path: fileName };
    } catch {}
  }
  // C) LocalStorage
  try {
    const txt = localStorage.getItem(`weerakkodi_ALL_DATA_${cleanUid}`);
    if (txt) return { data: JSON.parse(txt), path: 'LocalStorage Mirror' };
  } catch {}
  return null;
}

export async function getJsonFileCounts(uid) {
  const res = await readAllRecordsFromSingleJson(uid);
  if (!res?.data) return null;
  const counts = { _total: 0 };
  for (const s of SYNC_SCHEMAS) {
    const arr = Array.isArray(res.data[s.key]) ? res.data[s.key] : [];
    counts[s.key] = arr.length;
    counts._total += arr.length;
  }
  counts._meta = res.data._backupMeta;
  counts._path = res.path;
  return counts;
}

// Debounced Auto-Save (Lag නැතුව save වෙන්න)
let _timer = null;
export function autoSaveSingleJsonDebounced(uid, email, delayMs = 1500) {
  if (_timer) clearTimeout(_timer);
  _timer = setTimeout(() => {
    saveAllRecordsToSingleJson(uid, email).catch(()=>{});
  }, delayMs);
}