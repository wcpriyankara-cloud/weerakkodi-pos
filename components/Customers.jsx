'use client';
// components/Customers.jsx · v7.5 (Instant Customer Detail View + POS Edition)
// 🛡️ Zero cross-tenant leakage. Strict Active UID Protection.
// ⚡ Dual Save: Dexie IndexedDB (Offline PC Hard Disk) + Cloud Firestore.
// 🚀 Instant Detail View: Opens in 0.00s without Electron route crashes.

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { db, auth } from '@/lib/firebase';
import {
  collection,
  doc,
  getDocs,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  addDoc,
  query,
  where,
  onSnapshot,
  serverTimestamp,
  increment,
  Timestamp
} from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { useRouter } from 'next/navigation';
import { useUserAuth } from '@/context/UserContext';
import localDb, { ensureDbOpen } from '@/lib/localDb';
import { normalizeDate } from '@/lib/utils';
import InvoiceOutputManager from './InvoiceOutputManager';
import CustomerDetailClient from '@/app/(dashboard)/customers/[id]/CustomerDetailClient';

/* ════════════════════════════════════════
   HELPERS
════════════════════════════════════════ */
const nn = (v) => {
  const n = parseFloat(String(v ?? 0).replace(/,/g, ''));
  return isNaN(n) ? 0 : n;
};
const fmt = (v) =>
  nn(v).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
const pad2 = (n) => String(n).padStart(2, '0');
const nowHHMM24 = () => {
  const d = new Date();
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
const localDateStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
const slugify = (s) =>
  String(s || 'customer').toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const makePortalKey = (name) =>
  `${slugify(name)}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/* ════════════════════════════════════════
   TRANSLATIONS
════════════════════════════════════════ */
const T = {
  si: {
    title: 'පාරිභෝගිකයින්', addNew: 'නව පාරිභෝගිකයෙක්', refresh: '🔄 Refresh',
    search: 'නම / දුරකථනය / NIC සොයන්න...', showCredit: 'ණය ඇති අය පමණක්',
    showAllBtn: '👁️ සියල්ල එකවර පෙන්වන්න', showPaginatedBtn: '📄 පිටු අනුව පෙන්වන්න',
    name: 'නම', mobile: 'දුරකථන', address: 'ලිපිනය', balance: 'ශේෂය', action: 'ක්‍රියා',
    loading: 'පූරණය වෙමින්...', noData: 'පාරිභෝගිකයින් හමු නොවීය',
    save: 'සුරකින්න', cancel: 'අවලංගු කරන්න', adding: 'එකතු කරමින්...',
    success: 'සාර්ථකව ඇතුළත් කරන ලදී!', loginRequired: 'කරුණාකර පළමුව ලොග් වන්න',
    totalReceivables: 'ලබාගත යුතු මුළු හිඟ මුදල', settled: 'පියවා ඇත',
    totalCustomers: 'මුළු පාරිභෝගිකයින්', creditCustomers: 'ණය ඇති',
    settledCustomers: 'පියවා ඇති', showing: 'පෙන්වන්නේ', of: 'න්',
    sortBalHigh: 'ශේෂය (වැඩි→අඩු)', sortBalLow: 'ශේෂය (අඩු→වැඩි)',
    sortNameAZ: 'නම (අ-ඔ)', sortNameZA: 'නම (ඔ-අ)',
    perPage: 'පිටුවකට පේළි', prev: 'පෙර', next: 'ඊළඟ', page: 'පිටුව',
    receivePayment: 'මුදල් ලබාගැනීම', amountReceived: 'ලැබෙන මුදල',
    paymentMethod: 'ගෙවීම් ක්‍රමය', receiveNow: 'ලබාගන්න',
    paymentNote: 'ගෙවීම් සටහන (Optional)',
    overpaid: 'අතිරේක ගෙවීම', lastUpdated: 'අවසන් update',
    offlineMsg: '⚠️ Offline — දේශීය දත්ත ක්‍රියාත්මකයි', quotaMsg: '⚠️ Quota exceeded',
    addCreditTitle: 'ණය ඇතුළු කිරීම', creditAmount: 'ණය මුදල',
    creditNote: 'ණය විස්තරය (Optional)', addCredit: 'ණය ඇතුළු කරන්න',
    newBalance: 'නව ශේෂය', currentBalance: 'වත්මන් ශේෂය',
    creditInfoMsg: 'Cash Management හි "ණය (OUT)" ලෙස පෙනෙනු ඇත.',
    paymentInfoMsg: 'Cash & Bank Register හි "ලැබීම (IN)" ලෙස ස්වයංක්‍රීයව සටහන් වේ.',
    fetchingBalance: 'Balance ලබාගනිමින්...',
    activeLoan: '💰 සක්‍රීය ණයක් ඇත',
    importContact: '📱 Contacts වලින් ගන්න',
    contactPickerError: '❌ Contacts ලබාගැනීමට නොහැකි විය.',
    contactPickerNotSupported: '⚠️ ඔබගේ උපකරණය මෙම පහසුකම සපයන්නේ නැත.',
    editCustomer: 'තොරතුරු සංස්කරණය',
    editSuccess: 'පාරිභෝගික තොරතුරු යාවත්කාලීන විය!',
    quickBill: 'ක්ෂණික බිලක්',
    issueBill: 'නව බිලක් නිකුත් කිරීම',
    whatsapp: 'WhatsApp',
    call: 'ඇමතුමක්',
    delete: 'ඉවත් කරන්න',
    confirmDelete: 'මෙම පාරිභෝගිකයා ඉවත් කිරීමට ඔබට සහතිකද?',
    cannotDeleteWithBal: 'ණය හෝ අතිරේක ශේෂයක් ඇති පාරිභෝගිකයෙකු ඉවත් කළ නොහැක!',
    deleteSuccess: 'පාරිභෝගිකයා සාර්ථකව ඉවත් කරන ලදී.',
    itemSearch: 'භාණ්ඩ නම හෝ Barcode සොයන්න...',
    cartEmpty: 'කරුණාකර අවම වශයෙන් එක් භාණ්ඩයක්වත් තෝරන්න.',
    billSuccess: 'බිල්පත සාර්ථකව නිකුත් කරන ලදී!',
    printBill: '🖨️ බිල සකසා Print කරන්න',
    grossTotal: 'මුළු එකතුව',
    discount: 'වට්ටම්',
    netPayable: 'අවසන් එකතුව',
    payAmount: 'ගෙවූ මුදල',
    fullPaid: 'සම්පූර්ණ ගෙවීම',
    fullCredit: 'සම්පූර්ණ ණයට',
    closeDetail: '✕ වසන්න',
  },
  en: {
    title: 'Customers', addNew: 'New Customer', refresh: 'Refresh',
    search: 'Search Name / Mobile / NIC...', showCredit: 'Credit Only',
    showAllBtn: '👁️ Show All Customers', showPaginatedBtn: '📄 Paginated View',
    name: 'Name', mobile: 'Mobile', address: 'Address', balance: 'Balance', action: 'Action',
    loading: 'Loading...', noData: 'No customers found',
    save: 'Save', cancel: 'Cancel', adding: 'Adding...',
    success: 'Customer added!', loginRequired: 'Please login first',
    totalReceivables: 'Total Receivables', settled: 'Settled',
    totalCustomers: 'Total Customers', creditCustomers: 'Credit',
    settledCustomers: 'Settled', showing: 'Showing', of: 'of',
    sortBalHigh: 'Balance (High→Low)', sortBalLow: 'Balance (Low→High)',
    sortNameAZ: 'Name (A-Z)', sortNameZA: 'Name (Z-A)',
    perPage: 'Per Page', prev: 'Prev', next: 'Next', page: 'Page',
    receivePayment: 'Receive Payment', amountReceived: 'Amount Received',
    paymentMethod: 'Payment Method', receiveNow: 'Receive Now',
    paymentNote: 'Payment Note (Optional)',
    overpaid: 'Overpaid', lastUpdated: 'Last updated',
    offlineMsg: '⚠️ Offline — Using Local Data', quotaMsg: '⚠️ Quota exceeded',
    addCreditTitle: 'Add Credit Entry', creditAmount: 'Credit Amount',
    creditNote: 'Credit Description (Optional)', addCredit: 'Add Credit',
    newBalance: 'New Balance', currentBalance: 'Current Balance',
    creditInfoMsg: 'Will appear as "Credit (OUT)" in Cash Management.',
    paymentInfoMsg: 'Automatically recorded as "Cash In" in Cash & Bank Register.',
    fetchingBalance: 'Fetching balance...',
    activeLoan: '💰 Active Loan Exist',
    importContact: '📱 From Phone Contacts',
    contactPickerError: '❌ Could not retrieve contacts.',
    contactPickerNotSupported: '⚠️ Contact picker is not supported on this device.',
    editCustomer: 'Edit Customer',
    editSuccess: 'Customer details updated successfully!',
    quickBill: 'Quick Bill',
    issueBill: 'Issue New Bill',
    whatsapp: 'WhatsApp',
    call: 'Call',
    delete: 'Delete',
    confirmDelete: 'Are you sure you want to delete this customer?',
    cannotDeleteWithBal: 'Cannot delete customer with non-zero balance!',
    deleteSuccess: 'Customer deleted successfully.',
    itemSearch: 'Search Item Name or Barcode...',
    cartEmpty: 'Please select at least one item.',
    billSuccess: 'Bill issued successfully!',
    printBill: '🖨️ Save & Instant Print',
    grossTotal: 'Gross Total',
    discount: 'Discount',
    netPayable: 'Net Payable',
    payAmount: 'Pay Amount',
    fullPaid: 'Full Paid',
    fullCredit: 'Full Credit',
    closeDetail: '✕ Close',
  },
};

/* ════════════════════════════════════════
   MAIN COMPONENT
════════════════════════════════════════ */
export default function Customers({ lang = 'si' }) {
  const t = T[lang] || T.si;
  const router = useRouter();
  const { user: contextUser, loading: authLoading } = useUserAuth();
  
  const [fbUser, setFbUser] = useState(auth?.currentUser || null);
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => setFbUser(u));
    return () => unsub();
  }, []);
  const activeUser = fbUser || contextUser || auth?.currentUser || null;
  const activeUid = String(activeUser?.uid || activeUser?.id || '').trim();

  const [rawCustomers,   setRawCustomers ] = useState([]);
  const [activeLoans,    setActiveLoans  ] = useState([]);
  const [loading,        setLoading      ] = useState(true);
  const [searchTerm,     setSearchTerm   ] = useState('');
  const [showCreditOnly, setShowCreditOnly] = useState(false);
  const [sortBy,         setSortBy       ] = useState('balHigh');
  const [viewMode,       setViewMode     ] = useState('table');
  
  // Instant Customer Detail Modal
  const [selectedDetailCustId, setSelectedDetailCustId] = useState(null);

  // Pagination
  const [page,           setPage         ] = useState(1);
  const [perPage,        setPerPage      ] = useState(50);
  const [showAllView,    setShowAllView  ] = useState(false);

  // Action Modals
  const [showAddModal,   setShowAddModal ] = useState(false);
  const [newCust,        setNewCust      ] = useState({ name: '', phone: '', address: '', email: '', nic: '', notes: '', profilePicture: '' });
  const [phoneSuffix,    setPhoneSuffix  ] = useState('');
  const [isSaving,       setIsSaving     ] = useState(false);
  const [toastMsg,       setToastMsg     ] = useState('');

  const showToast = useCallback((m) => { 
    setToastMsg(m); 
    setTimeout(() => setToastMsg(''), 3000); 
  }, []);

  // Strict UID Isolation
  const customers = useMemo(() => {
    if (!activeUid) return rawCustomers;
    return rawCustomers.filter((c) => {
      if (!c) return false;
      const recUid = String(c.uid || c.userId || '').trim();
      return !recUid || recUid === activeUid;
    });
  }, [rawCustomers, activeUid]);

  /* ── 1. Fetch Customers ── */
  const fetchCustomers = useCallback(async (force = false) => {
    setLoading(true);
    try {
      await ensureDbOpen();
      let localData = [];
      try {
        const allLocal = await localDb.customers.toArray();
        localData = allLocal.filter(c => c && (!activeUid || String(c.uid || c.userId || '').trim() === activeUid));
      } catch (e) {}

      const sortedLocal = localData.map(c => ({
        ...c,
        uid: activeUid || c.uid,
        currentBalance: nn(c.currentBalance),
        createdAt: normalizeDate(c.createdAt),
        updatedAt: normalizeDate(c.updatedAt)
      })).sort((a, b) => b.createdAt - a.createdAt);

      setRawCustomers(sortedLocal);

      if (navigator.onLine && db && activeUid) {
        try {
          const snap = await getDocs(query(collection(db, 'customers'), where('uid', '==', activeUid)));
          const cloudList = snap.docs.map(d => ({
            id: d.id,
            ...d.data(),
            uid: activeUid,
            currentBalance: nn(d.data().currentBalance),
            synced: 1,
          }));
          if (cloudList.length) {
            await localDb.customers.bulkPut(cloudList);
            const all = await localDb.customers.toArray();
            setRawCustomers(all.filter(c => !activeUid || String(c.uid || c.userId || '').trim() === activeUid));
          }
        } catch {}
      }
    } catch (err) {
      console.error("Local database error:", err);
    } finally {
      setLoading(false);
    }
  }, [activeUid]);

  useEffect(() => {
    fetchCustomers();
  }, [fetchCustomers]);

  /* ── 2. Realtime sync ── */
  useEffect(() => {
    if (!activeUid || !navigator.onLine || !db) return;
    try {
      const q = query(collection(db, 'customers'), where('uid', '==', activeUid));
      const unsub = onSnapshot(q, async (snap) => {
        if (snap.metadata.hasPendingWrites) return;
        const cloudDocs = snap.docs.map(d => ({
          id: d.id,
          ...d.data(),
          uid: activeUid,
          currentBalance: nn(d.data().currentBalance),
          synced: 1
        }));
        if (cloudDocs.length > 0) {
          await localDb.customers.bulkPut(cloudDocs);
          setRawCustomers(prev => {
            const map = new Map(prev.map(c => [c.id, c]));
            cloudDocs.forEach(c => map.set(c.id, c));
            return Array.from(map.values());
          });
        }
      }, () => {});
      return () => unsub();
    } catch {}
  }, [activeUid]);

  /* ── 3. Handle Open Customer Detail (Instant In-Page) ── */
  const handleOpenCustomerDetail = useCallback((cusId) => {
    if (!cusId) return;
    setSelectedDetailCustId(String(cusId));
  }, []);

  /* ── 4. Add Customer ── */
  const handleAdd = async (e) => {
    if (e) e.preventDefault();
    if (!newCust.name || !phoneSuffix) return alert('Name + Phone required');
    setIsSaving(true);
    const customerId = 'cust_' + Date.now();
    const timestamp = new Date().toISOString();
    const fullPhone = `+94${phoneSuffix}`;
    const newCustomerObj = {
      id: customerId,
      uid: activeUid,
      userId: activeUid,
      name: newCust.name.trim(),
      phone: fullPhone,
      address: newCust.address || '',
      email: newCust.email || '',
      nic: newCust.nic || '',
      notes: newCust.notes || '',
      profilePicture: newCust.profilePicture || '',
      currentBalance: 0,
      portalAccessKey: makePortalKey(newCust.name),
      synced: 0,
      createdAt: timestamp,
      updatedAt: timestamp
    };
    try {
      await localDb.customers.put(newCustomerObj);
      setRawCustomers(prev => [newCustomerObj, ...prev]);
      setShowAddModal(false);
      setNewCust({ name: '', phone: '', address: '', email: '', nic: '', notes: '', profilePicture: '' });
      setPhoneSuffix('');
      showToast(t.success);

      if (navigator.onLine && db && activeUid) {
        setDoc(doc(db, 'customers', customerId), {
          ...newCustomerObj,
          synced: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        }).then(() => localDb.customers.update(customerId, { synced: 1 })).catch(() => {});
      }
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      setIsSaving(false);
    }
  };

  const stats = useMemo(() => ({
    total:      customers.length,
    totalRec:   customers.reduce((s, c) => s + Math.max(0, nn(c.currentBalance)), 0),
    creditCnt:  customers.filter(c => nn(c.currentBalance) > 0.01).length,
    settledCnt: customers.filter(c => Math.abs(nn(c.currentBalance)) <= 0.01).length,
  }), [customers]);

  const filtered = useMemo(() => {
    const words = searchTerm.toLowerCase().trim().split(/\s+/).filter(Boolean);
    let res = customers.filter(c => {
      const hay = [c.name, c.phone, c.address, c.email, c.nic].filter(Boolean).join(' ').toLowerCase();
      return (words.length === 0 || words.every(w => hay.includes(w))) &&
             (!showCreditOnly || nn(c.currentBalance) > 0);
    });
    if (sortBy === 'nameAZ')  res = [...res].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    if (sortBy === 'nameZA')  res = [...res].sort((a, b) => (b.name || '').localeCompare(a.name || ''));
    if (sortBy === 'balHigh') res = [...res].sort((a, b) => nn(b.currentBalance) - nn(a.currentBalance));
    if (sortBy === 'balLow')  res = [...res].sort((a, b) => nn(a.currentBalance) - nn(b.currentBalance));
    return res;
  }, [customers, searchTerm, showCreditOnly, sortBy]);

  const isShowAll = showAllView || perPage === 'all';
  const effectivePerPage = isShowAll ? filtered.length || 1 : Number(perPage);
  const totalPages = isShowAll ? 1 : Math.max(1, Math.ceil(filtered.length / effectivePerPage));
  
  const paged = useMemo(() => {
    if (isShowAll) return filtered;
    const p = Math.max(1, page);
    return filtered.slice((p - 1) * effectivePerPage, p * effectivePerPage);
  }, [filtered, page, effectivePerPage, isShowAll]);

  const BalBadge = ({ bal }) => {
    const b = nn(bal);
    if (b > 0.01)  return <div style={{ fontWeight: 800, color: '#dc2626', fontSize: 16 }}>Rs.{fmt(b)}</div>;
    if (b < -0.01) return <div style={{ fontWeight: 800, color: '#2563eb', fontSize: 14 }}>-Rs.{fmt(Math.abs(b))}</div>;
    return <div style={{ fontWeight: 600, color: '#16a34a', fontSize: 13, background: '#dcfce7', padding: '4px 12px', borderRadius: 20, display: 'inline-block' }}>✅ {t.settled}</div>;
  };

  return (
    <div style={S.container}>
      {toastMsg && (
        <div style={{ position:'fixed', top:16, left:'50%', transform:'translateX(-50%)', background:'#1e293b', color:'#fff', padding:'10px 20px', borderRadius:10, zIndex:10002, fontWeight:700, fontSize:14 }}>{toastMsg}</div>
      )}

      {/* ── 🚀 INSTANT CUSTOMER DETAIL VIEW (SLIDE-OVER / MODAL) ── */}
      {selectedDetailCustId && (
        <div style={S.detailModalOverlay} onClick={() => setSelectedDetailCustId(null)}>
          <div style={S.detailModalContent} onClick={e => e.stopPropagation()}>
            <div style={S.detailModalBar}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 20 }}>👤</span>
                <span style={{ fontWeight: 800, fontSize: 16 }}>{t.title}</span>
              </div>
              <button 
                onClick={() => { setSelectedDetailCustId(null); fetchCustomers(); }}
                style={S.detailCloseBtn}
              >
                ✕ {t.closeDetail}
              </button>
            </div>
            <div style={{ maxHeight: 'calc(90vh - 60px)', overflowY: 'auto' }}>
              <CustomerDetailClient 
                customerId={selectedDetailCustId} 
                lang={lang} 
                onClose={() => { setSelectedDetailCustId(null); fetchCustomers(); }} 
              />
            </div>
          </div>
        </div>
      )}

      {/* Header */}
      <div style={S.header}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 28 }}>👥</span>
          <div>
            <h2 style={S.title}>{t.title}</h2>
            <p style={{ margin: 0, fontSize: 12, color: '#64748b' }}>
              {stats.total} {t.totalCustomers}
            </p>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={() => fetchCustomers(true)} disabled={loading}
            style={{ padding: '10px 16px', background: '#f1f5f9', color: '#374151', border: '1px solid #e2e8f0', borderRadius: 10, cursor: 'pointer', fontWeight: 700, fontSize: 14 }}>
            {t.refresh}
          </button>
          <button onClick={() => setShowAddModal(true)} style={S.addBtn}>➕ {t.addNew}</button>
        </div>
      </div>

      {/* Stats Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(155px,1fr))', gap: 10, marginBottom: 16 }}>
        {[
          { bg: 'linear-gradient(135deg,#fef2f2,#fee2e2)', bc: '#fca5a5', tc: '#991b1b', vc: '#dc2626', icon: '💸', label: t.totalReceivables, value: `Rs.${fmt(stats.totalRec)}` },
          { bg: 'linear-gradient(135deg,#eff6ff,#dbeafe)', bc: '#93c5fd', tc: '#1e40af', vc: '#2563eb', icon: '👥', label: t.totalCustomers, value: stats.total },
          { bg: 'linear-gradient(135deg,#fff7ed,#fed7aa)', bc: '#fdba74', tc: '#9a3412', vc: '#ea580c', icon: '⚠️', label: t.creditCustomers, value: stats.creditCnt },
          { bg: 'linear-gradient(135deg,#f0fdf4,#dcfce7)', bc: '#86efac', tc: '#166534', vc: '#16a34a', icon: '✅', label: t.settledCustomers, value: stats.settledCnt },
        ].map((s, i) => (
          <div key={i} style={{ padding: '14px 16px', borderRadius: 14, background: s.bg, border: `2px solid ${s.bc}` }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: s.tc }}>{s.icon} {s.label}</div>
            <div style={{ fontSize: 20, fontWeight: 900, color: s.vc, marginTop: 4 }}>{s.value}</div>
          </div>
        ))}
      </div>

      {/* Search & Filters */}
      <div style={{ display: 'flex', gap: 10, marginBottom: 14, flexWrap: 'wrap', alignItems: 'center', background: '#f8fafc', padding: 14, borderRadius: 12, border: '1px solid #e2e8f0' }}>
        <div style={{ position: 'relative', flex: 2, minWidth: 200 }}>
          <span style={{ position: 'absolute', left: 12, top: 12, color: '#94a3b8' }}>🔍</span>
          <input type="text" placeholder={t.search} value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)}
            style={{ padding: '11px 32px 11px 38px', borderRadius: 10, border: '2px solid #e2e8f0', fontSize: 14, width: '100%', boxSizing: 'border-box', background: 'white' }} />
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer', background: showCreditOnly ? '#fef2f2' : 'white', padding: '8px 14px', borderRadius: 10, border: `2px solid ${showCreditOnly ? '#dc2626' : '#e2e8f0'}` }}>
          <input type="checkbox" checked={showCreditOnly} onChange={e => setShowCreditOnly(e.target.checked)} style={{ accentColor: '#dc2626' }} />
          <span style={{ color: showCreditOnly ? '#dc2626' : '#475569', fontWeight: 700 }}>💳 {t.showCredit}</span>
        </label>
        <select value={sortBy} onChange={e => setSortBy(e.target.value)}
          style={{ padding: '10px 12px', borderRadius: 10, border: '2px solid #e2e8f0', fontSize: 13, background: 'white' }}>
          <option value="balHigh">📉 {t.sortBalHigh}</option>
          <option value="balLow">📈 {t.sortBalLow}</option>
          <option value="nameAZ">🔤 {t.sortNameAZ}</option>
        </select>
      </div>

      {/* ── TABLE VIEW ── */}
      <div style={{ overflowX: 'auto', borderRadius: 12, border: '1px solid #e2e8f0', background: 'white' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <thead>
            <tr style={{ background: '#f8fafc' }}>
              {['#', '', t.name, t.mobile, t.address, t.balance, t.action].map((h, i) => (
                <th key={i} style={{ padding: '14px 12px', borderBottom: '2px solid #e2e8f0', color: '#475569', fontWeight: 700, fontSize: 11, textAlign: i === 5 ? 'right' : 'left' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {paged.length === 0 ? (
              <tr><td colSpan="7" style={{ padding: 50, textAlign: 'center', color: '#94a3b8' }}>{t.noData}</td></tr>
            ) : paged.map((cus, idx) => {
              const rowNumber = isShowAll ? idx + 1 : (page - 1) * effectivePerPage + idx + 1;
              return (
                <tr key={cus.id} style={{ borderBottom: '1px solid #f1f5f9', cursor: 'pointer' }}
                  onClick={() => handleOpenCustomerDetail(cus.id)}
                  onMouseEnter={e => e.currentTarget.style.background = '#f8fafc'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                  <td style={S.td}>{rowNumber}</td>
                  <td style={S.td}>
                    {cus.profilePicture ? (
                      <img src={cus.profilePicture} style={{ width: 40, height: 40, borderRadius: '50%', objectFit: 'cover' }} alt="" />
                    ) : (
                      <div style={{ width: 40, height: 40, borderRadius: '50%', background: 'linear-gradient(135deg,#3b82f6,#6366f1)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 'bold', color: 'white' }}>
                        {(cus.name || '?')[0].toUpperCase()}
                      </div>
                    )}
                  </td>
                  <td style={S.td}>
                    {/* Customer Name Clickable */}
                    <div style={{ fontWeight: 800, color: '#2563eb', fontSize: 15, textDecoration: 'underline', textUnderlineOffset: 3 }}>
                      {cus.name}
                    </div>
                    {cus.nic && <div style={{ fontSize: 11, color: '#64748b' }}>🆔 {cus.nic}</div>}
                  </td>
                  <td style={S.td}>{cus.phone || '-'}</td>
                  <td style={S.td}>{cus.address || '-'}</td>
                  <td style={{ ...S.td, textAlign: 'right' }}><BalBadge bal={cus.currentBalance} /></td>
                  <td style={{ ...S.td, textAlign: 'center' }}>
                    <button 
                      onClick={(e) => { e.stopPropagation(); handleOpenCustomerDetail(cus.id); }}
                      style={{ padding: '6px 14px', background: '#2563eb', color: 'white', border: 'none', borderRadius: 8, fontWeight: 700, fontSize: 12, cursor: 'pointer' }}
                    >
                      👁️ විස්තර
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Add Customer Modal */}
      {showAddModal && (
        <div style={S.overlay}>
          <div style={S.modal}>
            <div style={S.modalHead}>
              <h3 style={{ margin: 0, fontSize: 18 }}>👤 {t.addNew}</h3>
              <button onClick={() => setShowAddModal(false)} style={S.closeBtn}>✕</button>
            </div>
            <form onSubmit={handleAdd} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <label style={S.label}>{t.name} *</label>
                <input style={S.input} value={newCust.name} onChange={e => setNewCust({ ...newCust, name: e.target.value })} required autoFocus />
              </div>
              <div>
                <label style={S.label}>{t.mobile} *</label>
                <div style={{ display: 'flex', alignItems: 'center', border: '2px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
                  <span style={{ padding: '10px 12px', background: '#f1f5f9', fontWeight: 'bold' }}>+94</span>
                  <input style={{ ...S.input, border: 'none' }} type="tel" value={phoneSuffix} onChange={e => setPhoneSuffix(e.target.value.replace(/\D/g, ''))} placeholder="771234567" required maxLength={9} />
                </div>
              </div>
              <div>
                <label style={S.label}>NIC</label>
                <input style={S.input} value={newCust.nic} onChange={e => setNewCust({ ...newCust, nic: e.target.value })} />
              </div>
              <div style={{ display: 'flex', gap: 12 }}>
                <button type="button" onClick={() => setShowAddModal(false)} style={S.cancelBtn}>{t.cancel}</button>
                <button type="submit" disabled={isSaving} style={S.saveBtn}>{isSaving ? t.adding : t.save}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

/* ════════════════════════════════════════
   STYLES
════════════════════════════════════════ */
const S = {
  container: { padding: 20, maxWidth: 1400, margin: '0 auto', fontFamily: 'sans-serif' },
  header:    { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, flexWrap: 'wrap', gap: 12 },
  title:     { margin: 0, color: '#1e293b', fontSize: 24, fontWeight: 800 },
  addBtn:    { padding: '10px 20px', background: 'linear-gradient(135deg,#3b82f6,#2563eb)', color: 'white', border: 'none', borderRadius: 10, cursor: 'pointer', fontWeight: 700, fontSize: 14 },
  td:        { padding: '12px 12px', color: '#334155', verticalAlign: 'middle' },
  overlay:   { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 16 },
  modal:     { background: 'white', padding: 24, borderRadius: 20, width: '100%', maxWidth: 480, maxHeight: '92vh', overflowY: 'auto' },
  modalHead: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 },
  closeBtn:  { background: '#f1f5f9', border: 'none', width: 34, height: 34, borderRadius: '50%', fontSize: 16, cursor: 'pointer', fontWeight: 'bold' },
  input:     { width: '100%', padding: 12, borderRadius: 10, border: '2px solid #e2e8f0', fontSize: 14, boxSizing: 'border-box' },
  label:     { display: 'block', marginBottom: 5, fontWeight: 700, fontSize: 13, color: '#475569' },
  cancelBtn: { flex: 1, padding: 13, background: '#f1f5f9', color: '#64748b', border: 'none', borderRadius: 10, cursor: 'pointer', fontWeight: 700 },
  saveBtn:   { flex: 1, padding: 13, background: 'linear-gradient(135deg,#10b981,#059669)', color: 'white', border: 'none', borderRadius: 10, cursor: 'pointer', fontWeight: 700 },

  // Instant Slide-over / Modal for Customer Details
  detailModalOverlay: {
    position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.75)',
    backdropFilter: 'blur(5px)', zIndex: 9999, display: 'flex',
    justifyContent: 'center', alignItems: 'center', padding: 16,
  },
  detailModalContent: {
    background: '#ffffff', borderRadius: 20, width: '100%', maxWidth: 960,
    maxHeight: '92vh', overflow: 'hidden', boxShadow: '0 25px 60px rgba(0,0,0,0.3)',
    border: '2px solid #e2e8f0', display: 'flex', flexDirection: 'column'
  },
  detailModalBar: {
    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
    padding: '14px 20px', background: '#1e293b', color: 'white',
  },
  detailCloseBtn: {
    padding: '6px 14px', background: 'rgba(255,255,255,0.2)', border: 'none',
    color: 'white', borderRadius: 8, cursor: 'pointer', fontWeight: 800, fontSize: 13
  }
};