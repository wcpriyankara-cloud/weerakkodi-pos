'use client';
// components/Customers.jsx · v7.0 (Complete Edition: Edit, Quick Bill, WhatsApp, Loans, Multi-Device Sync)
// 🛡️ GUARANTEE: Zero cross-tenant data leakage. Strict Active UID Multi-Tenant Protection.
// ⚡ Dual Save: Dexie IndexedDB (Offline Hard Disk) + Cloud Firestore. Instant POS Printing.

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
  },
};

/* ════════════════════════════════════════
   IMAGE UPLOAD HELPER
════════════════════════════════════════ */
const handleAddLogoUpload = (e, setTargetState, showToast) => {
  const file = e.target.files?.[0];
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) { showToast('❌ Image එක විශාල වැඩියි. (Max: 5MB)'); return; }
  const reader = new FileReader();
  reader.onload = (event) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const MAX_WIDTH = 150, MAX_HEIGHT = 150;
      let width = img.width, height = img.height;
      if (width > height) { if (width > MAX_WIDTH) { height *= MAX_WIDTH / width; width = MAX_WIDTH; } }
      else { if (height > MAX_HEIGHT) { width *= MAX_HEIGHT / height; height = MAX_HEIGHT; } }
      canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob(async (blob) => {
        if (!blob) return;
        try {
          const formData = new FormData();
          formData.append('file', blob, 'customer_avatar.jpg');
          const res = await fetch('https://telegra.ph/upload', { method: 'POST', body: formData });
          if (!res.ok) throw new Error('Cloud storage failed');
          const data = await res.json();
          if (Array.isArray(data) && data[0]?.src) {
            setTargetState(prev => ({ ...prev, profilePicture: `https://telegra.ph${data[0].src}` }));
            showToast('✅ Profile Photo එක සාර්ථකව සකසා ගත්තා!');
          }
        } catch {
          setTargetState(prev => ({ ...prev, profilePicture: canvas.toDataURL('image/jpeg', 0.8) }));
          showToast('⚠️ Cloud upload අසාර්ථකයි. Base64 ලෙස එක් විය.');
        }
      }, 'image/jpeg', 0.8);
    };
    img.src = event.target.result;
  };
  reader.readAsDataURL(file);
};

/* ════════════════════════════════════════
   1. EDIT CUSTOMER MODAL
════════════════════════════════════════ */
function EditCustomerModal({ customer, onClose, onSuccess, t, activeUid, showToast }) {
  const [formData, setFormData] = useState({
    name: customer.name || '',
    phone: (customer.phone || '').replace(/^\+94/, ''),
    address: customer.address || '',
    email: customer.email || '',
    nic: customer.nic || '',
    notes: customer.notes || '',
    profilePicture: customer.profilePicture || '',
  });
  const [saving, setSaving] = useState(false);

  const handleUpdate = async (e) => {
    if (e) e.preventDefault();
    if (!formData.name.trim()) return alert('නම ඇතුළත් කිරීම අනිවාර්යයි.');
    if (!formData.phone.trim()) return alert('දුරකථන අංකය ඇතුළත් කරන්න.');
    setSaving(true);
    try {
      const fullPhone = formData.phone.startsWith('+94') ? formData.phone : `+94${formData.phone.replace(/\D/g, '')}`;
      const updatedCustomer = {
        ...customer,
        name: formData.name.trim(),
        phone: fullPhone,
        address: formData.address || '',
        email: formData.email || '',
        nic: formData.nic || '',
        notes: formData.notes || '',
        profilePicture: formData.profilePicture || '',
        uid: activeUid,
        synced: 0,
        updatedAt: new Date().toISOString()
      };

      await localDb.customers.put(updatedCustomer);

      if (navigator.onLine && db) {
        try {
          await setDoc(doc(db, 'customers', customer.id), {
            ...updatedCustomer,
            synced: true,
            updatedAt: serverTimestamp()
          }, { merge: true });
          await localDb.customers.update(customer.id, { synced: 1 });
        } catch (cloudErr) {
          console.warn('Deferred cloud customer edit:', cloudErr.message);
        }
      }

      showToast(t.editSuccess);
      onSuccess(updatedCustomer);
      onClose();
    } catch (err) {
      alert('Error updating: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={S.overlay}>
      <div style={S.modal}>
        <div style={S.modalHead}>
          <h3 style={{ margin: 0, fontSize: 18, color: '#2563eb' }}>✏️ {t.editCustomer}</h3>
          <button onClick={onClose} style={S.closeBtn}>✕</button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, marginBottom: 16 }}>
          <div style={{ position: 'relative', width: 85, height: 85 }}>
            {formData.profilePicture ? (
              <img src={formData.profilePicture} style={{ width: 85, height: 85, borderRadius: '50%', objectFit: 'cover', border: '3px solid #3b82f6' }} alt="" />
            ) : (
              <div style={{ width: 85, height: 85, borderRadius: '50%', background: '#f1f5f9', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 28, color: '#94a3b8', border: '1px solid #cbd5e1' }}>👤</div>
            )}
            {formData.profilePicture && (
              <button type="button" onClick={() => setFormData(p => ({ ...p, profilePicture: '' }))}
                style={{ position: 'absolute', top: 0, right: 0, background: '#ef4444', color: 'white', border: 'none', borderRadius: '50%', width: 22, height: 22, cursor: 'pointer', fontSize: 11, fontWeight: 'bold' }}>✕</button>
            )}
          </div>
          <input type="file" accept="image/*" id="edit-profile-pic-input" style={{ display: 'none' }}
            onChange={(e) => handleAddLogoUpload(e, setFormData, showToast)} />
          <button type="button" onClick={() => document.getElementById('edit-profile-pic-input').click()}
            style={{ padding: '6px 12px', background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer', color: '#475569' }}>
            📷 Photo මාරු කරන්න
          </button>
        </div>
        <form onSubmit={handleUpdate} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label style={S.label}>{t.name} *</label>
            <input style={S.input} value={formData.name} onChange={e => setFormData({ ...formData, name: e.target.value })} required />
          </div>
          <div>
            <label style={S.label}>{t.mobile} *</label>
            <div style={{ display: 'flex', alignItems: 'center', border: '2px solid #e2e8f0', borderRadius: 10, overflow: 'hidden', background: 'white' }}>
              <span style={{ padding: '10px 12px', background: '#f1f5f9', fontWeight: 'bold', color: '#475569', fontSize: 14, borderRight: '2px solid #e2e8f0' }}>+94</span>
              <input style={{ ...S.input, border: 'none', borderRadius: 0, paddingLeft: 8 }} type="tel"
                value={formData.phone} onChange={e => setFormData({ ...formData, phone: e.target.value.replace(/\D/g, '') })} required />
            </div>
          </div>
          <div>
            <label style={S.label}>NIC (ජාතික හැඳුනුම්පත් අංකය)</label>
            <input style={S.input} value={formData.nic} onChange={e => setFormData({ ...formData, nic: e.target.value })} placeholder="NIC Number" />
          </div>
          <div>
            <label style={S.label}>{t.address}</label>
            <textarea style={{ ...S.input, height: 50, resize: 'vertical' }} value={formData.address} onChange={e => setFormData({ ...formData, address: e.target.value })} />
          </div>
          <div style={{ display: 'flex', gap: 10, marginTop: 10 }}>
            <button type="button" onClick={onClose} style={S.cancelBtn}>{t.cancel}</button>
            <button type="submit" disabled={saving} style={S.saveBtn}>
              {saving ? '⏳ සුරකිමින්...' : `💾 ${t.save}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/* ════════════════════════════════════════
   2. QUICK BILL MODAL (Instant POS Bill)
════════════════════════════════════════ */
function QuickBillModal({ customer, onClose, onSuccess, t, user, activeUid, showToast }) {
  const [itemsList, setItemsList] = useState([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [cart, setCart] = useState([]);
  const [billDiscount, setBillDiscount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('cash'); // 'cash' | 'credit' | 'card' | 'bank'
  const [payAmount, setPayAmount] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        await ensureDbOpen();
        const allItems = await localDb.items.toArray();
        const userItems = allItems.filter(it => it && String(it.uid || it.userId || '').trim() === activeUid);
        setItemsList(userItems);
      } catch (e) {
        console.warn('Item load error:', e);
      }
    })();
  }, [activeUid]);

  const filteredItems = useMemo(() => {
    if (!searchTerm.trim()) return itemsList.slice(0, 10);
    const q = searchTerm.toLowerCase();
    return itemsList.filter(it =>
      (it.name || it.itemName || '').toLowerCase().includes(q) ||
      (it.barcode || '').toLowerCase().includes(q)
    ).slice(0, 15);
  }, [itemsList, searchTerm]);

  const addToCart = (it) => {
    setCart(prev => {
      const existing = prev.find(p => p.id === it.id);
      if (existing) {
        return prev.map(p => p.id === it.id ? { ...p, qty: p.qty + 1 } : p);
      }
      return [...prev, {
        id: it.id,
        name: it.name || it.itemName || 'Item',
        nameSi: it.nameSi || it.name || '',
        sellingPrice: nn(it.sellingPrice || it.price),
        costPrice: nn(it.costPrice),
        qty: 1,
        barcode: it.barcode || '',
        uom: it.uom || 'unit',
      }];
    });
  };

  const updateCartQty = (id, delta) => {
    setCart(prev => prev.map(p => {
      if (p.id === id) {
        const nq = Math.max(1, p.qty + delta);
        return { ...p, qty: nq };
      }
      return p;
    }));
  };

  const removeCartItem = (id) => {
    setCart(prev => prev.filter(p => p.id !== id));
  };

  const grossTotal = useMemo(() => {
    return cart.reduce((s, it) => s + (it.sellingPrice * it.qty), 0);
  }, [cart]);

  const disc = nn(billDiscount);
  const netPayable = Math.max(0, grossTotal - disc);

  useEffect(() => {
    if (paymentMethod === 'credit') {
      setPayAmount('0');
    } else {
      setPayAmount((netPayable || 0).toFixed(2));
    }
  }, [paymentMethod, netPayable]);

  const handleSaveBill = async () => {
    if (cart.length === 0) return alert(t.cartEmpty);
    if (!activeUid) return alert(t.loginRequired);
    setSaving(true);
    try {
      const now = new Date();
      const dateStr = localDateStr();
      const timeStr = nowHHMM24();
      const invoiceNo = `INV-${Date.now().toString(36).toUpperCase()}`;
      const invId = `inv_${Date.now()}`;
      const paid = nn(payAmount);
      const prevBal = nn(customer.currentBalance);
      const creditPart = Math.max(0, netPayable - paid);
      const newBal = prevBal + creditPart;

      const invoiceObj = {
        id: invId,
        invoiceNo,
        invoiceCode: invoiceNo,
        customerId: customer.id,
        customerName: customer.name || 'Customer',
        customerPhone: customer.phone || '',
        customerAddress: customer.address || '',
        customerBalance: newBal,
        previousOutstanding: prevBal,
        newOutstanding: newBal,
        items: cart.map(it => ({
          id: it.id,
          name: it.name,
          nameSi: it.nameSi,
          barcode: it.barcode,
          qty: it.qty,
          sellingPrice: it.sellingPrice,
          costPrice: it.costPrice,
          lineTotal: it.sellingPrice * it.qty,
          uom: it.uom,
        })),
        grossTotal,
        totalDiscount: disc,
        billDiscount: disc,
        netAmount: netPayable,
        payAmount: paid,
        balance: creditPart,
        paymentMethod,
        paymentStatus: paid >= netPayable ? 'paid' : paid > 0 ? 'partial' : 'credit',
        date: dateStr,
        time: timeStr,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
        uid: activeUid,
        synced: 0,
        type: 'sale',
        status: 'completed',
      };

      // 1. Save local invoice
      await localDb.invoices.put(invoiceObj);

      // 2. Decrement local stock
      for (const cit of cart) {
        try {
          const itemDoc = await localDb.items.get(cit.id);
          if (itemDoc) {
            const curStock = Number(itemDoc.stockQty ?? itemDoc.quantity ?? 0);
            const nStock = Math.max(0, curStock - cit.qty);
            await localDb.items.update(cit.id, { stockQty: nStock, quantity: nStock, synced: 0 });
            if (navigator.onLine && db) {
              updateDoc(doc(db, 'items', cit.id), { stockQty: nStock, quantity: nStock }).catch(() => {});
            }
          }
        } catch (stkErr) {}
      }

      // 3. Update customer balance in Dexie
      if (creditPart > 0) {
        await localDb.customers.update(customer.id, {
          currentBalance: newBal,
          lastInvoiceAt: now.toISOString(),
          uid: activeUid,
          updatedAt: now.toISOString(),
          synced: 0,
        });

        if (localDb.customerTransactions) {
          await localDb.customerTransactions.put({
            id: `txn_${Date.now()}`,
            uid: activeUid,
            customerId: customer.id,
            customerName: customer.name,
            customerPhone: customer.phone,
            type: 'credit',
            amount: creditPart,
            refNo: invoiceNo,
            note: `Invoice ${invoiceNo}`,
            date: dateStr,
            time: timeStr,
            createdAt: now.toISOString(),
            synced: 0,
          });
        }
      }

      // 4. Record cash transaction
      if (paid > 0 && localDb.cashTransactions) {
        await localDb.cashTransactions.put({
          id: `cash_${Date.now()}`,
          type: 'in',
          source: 'saleInvoice',
          category: 'sale',
          description: `🛒 බිල්පත් අලෙවිය [${customer.name}] - ${invoiceNo}`,
          amount: paid,
          paymentMethod,
          reference: invoiceNo,
          customerId: customer.id,
          customerName: customer.name,
          customerPhone: customer.phone,
          date: dateStr,
          time: timeStr,
          createdAt: now.toISOString(),
          uid: activeUid,
          synced: 0,
        });
      }

      // 5. Cloud Async save
      if (navigator.onLine && db) {
        setTimeout(async () => {
          try {
            await setDoc(doc(db, 'invoices', invId), {
              ...invoiceObj,
              synced: true,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            await localDb.invoices.update(invId, { synced: 1 });
            if (creditPart > 0) {
              await updateDoc(doc(db, 'customers', customer.id), {
                currentBalance: increment(creditPart),
                updatedAt: serverTimestamp(),
              });
              await localDb.customers.update(customer.id, { synced: 1 });
            }
          } catch (e) {
            console.warn('Async cloud bill save error:', e.message);
          }
        }, 100);
      }

      showToast(t.billSuccess);
      onSuccess(invoiceObj);
      onClose();
    } catch (err) {
      alert('Bill Error: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={S.overlay}>
      <div style={{ ...S.modal, maxWidth: 640 }}>
        <div style={S.modalHead}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 22 }}>🧾</span>
            <div>
              <h3 style={{ margin: 0, fontSize: 17, color: '#4f46e5' }}>{t.issueBill}</h3>
              <div style={{ fontSize: 12, color: '#64748b' }}>{customer.name} ({customer.phone})</div>
            </div>
          </div>
          <button onClick={onClose} style={S.closeBtn}>✕</button>
        </div>

        {/* Search items */}
        <div style={{ marginBottom: 12 }}>
          <input
            type="text"
            placeholder={t.itemSearch}
            value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)}
            style={{ ...S.input, padding: '10px 14px' }}
            autoFocus
          />
          {searchTerm && (
            <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, marginTop: 4, maxHeight: 150, overflowY: 'auto' }}>
              {filteredItems.map(it => (
                <div key={it.id} onClick={() => { addToCart(it); setSearchTerm(''); }}
                  style={{ padding: '8px 12px', display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid #f1f5f9', cursor: 'pointer', fontSize: 13 }}
                  onMouseEnter={e => e.currentTarget.style.background = '#e0e7ff'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                  <span style={{ fontWeight: 600 }}>{it.name || it.itemName}</span>
                  <span style={{ color: '#16a34a', fontWeight: 700 }}>Rs.{fmt(it.sellingPrice || it.price)}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Cart table */}
        <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, maxHeight: 200, overflowY: 'auto', marginBottom: 14 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ background: '#f1f5f9', textAlign: 'left' }}>
                <th style={{ padding: '8px 10px' }}>භාණ්ඩය</th>
                <th style={{ padding: '8px 10px', textAlign: 'center' }}>Qty</th>
                <th style={{ padding: '8px 10px', textAlign: 'right' }}>මිල</th>
                <th style={{ padding: '8px 10px', textAlign: 'right' }}>එකතුව</th>
                <th style={{ padding: '8px 6px' }}></th>
              </tr>
            </thead>
            <tbody>
              {cart.length === 0 ? (
                <tr><td colSpan="5" style={{ padding: 20, textAlign: 'center', color: '#94a3b8' }}>භාණ්ඩ කිසිවක් තෝරා නැත</td></tr>
              ) : cart.map(c => (
                <tr key={c.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                  <td style={{ padding: '8px 10px', fontWeight: 600 }}>{c.name}</td>
                  <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                    <button onClick={() => updateCartQty(c.id, -1)} style={{ padding: '2px 8px', border: '1px solid #cbd5e1', borderRadius: 4, cursor: 'pointer', background: 'white' }}>-</button>
                    <span style={{ margin: '0 8px', fontWeight: 700 }}>{c.qty}</span>
                    <button onClick={() => updateCartQty(c.id, 1)} style={{ padding: '2px 8px', border: '1px solid #cbd5e1', borderRadius: 4, cursor: 'pointer', background: 'white' }}>+</button>
                  </td>
                  <td style={{ padding: '8px 10px', textAlign: 'right' }}>Rs.{fmt(c.sellingPrice)}</td>
                  <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700 }}>Rs.{fmt(c.sellingPrice * c.qty)}</td>
                  <td style={{ padding: '8px 6px', textAlign: 'center' }}>
                    <button onClick={() => removeCartItem(c.id)} style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', fontWeight: 800 }}>✕</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Calculation & Payment */}
        <div style={{ background: '#f8fafc', padding: 14, borderRadius: 12, border: '1px solid #e2e8f0', marginBottom: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6, fontSize: 13 }}>
            <span>{t.grossTotal}:</span>
            <b>Rs.{fmt(grossTotal)}</b>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, fontSize: 13 }}>
            <span>{t.discount}:</span>
            <input type="number" placeholder="0.00" value={billDiscount} onChange={e => setBillDiscount(e.target.value)}
              style={{ width: 100, padding: '4px 8px', borderRadius: 6, border: '1px solid #cbd5e1', textAlign: 'right' }} />
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 16, fontWeight: 900, color: '#1e293b', paddingTop: 6, borderTop: '1px dashed #cbd5e1' }}>
            <span>{t.netPayable}:</span>
            <span style={{ color: '#4f46e5' }}>Rs.{fmt(netPayable)}</span>
          </div>
        </div>

        {/* Payment mode */}
        <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
          {['cash', 'credit', 'card', 'bank'].map(m => (
            <button key={m} onClick={() => setPaymentMethod(m)} style={{
              flex: 1, padding: '8px 4px', borderRadius: 8, cursor: 'pointer', fontSize: 12, fontWeight: 700,
              border: paymentMethod === m ? '2px solid #4f46e5' : '1px solid #cbd5e1',
              background: paymentMethod === m ? '#eef2ff' : 'white',
              color: paymentMethod === m ? '#4f46e5' : '#475569'
            }}>
              {m.toUpperCase()}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', gap: 8, marginBottom: 16, alignItems: 'center' }}>
          <div style={{ flex: 1 }}>
            <label style={{ fontSize: 12, fontWeight: 700, color: '#475569' }}>{t.payAmount}:</label>
            <input type="number" value={payAmount} onChange={e => setPayAmount(e.target.value)}
              style={{ ...S.input, fontWeight: 800, color: '#16a34a', padding: 10 }} />
          </div>
          <button onClick={() => setPayAmount((netPayable || 0).toFixed(2))} style={{ ...S.quickBtn, height: 42, marginTop: 18 }}>
            ✅ {t.fullPaid}
          </button>
          <button onClick={() => { setPaymentMethod('credit'); setPayAmount('0'); }} style={{ ...S.quickBtn, height: 42, marginTop: 18, background: '#fef2f2', borderColor: '#fca5a5', color: '#dc2626' }}>
            💳 {t.fullCredit}
          </button>
        </div>

        <div style={{ display: 'flex', gap: 10 }}>
          <button onClick={onClose} style={S.cancelBtn}>{t.cancel}</button>
          <button onClick={handleSaveBill} disabled={saving || cart.length === 0}
            style={{ ...S.saveBtn, background: 'linear-gradient(135deg,#4f46e5,#4338ca)', opacity: (saving || cart.length === 0) ? 0.6 : 1 }}>
            {saving ? '⏳ බිල සකසමින්...' : t.printBill}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ════════════════════════════════════════
   3. PAYMENT MODAL
════════════════════════════════════════ */
function PaymentModal({ customer, onClose, onSuccess, t, user, activeUid }) {
  const [amount,      setAmount     ] = useState('');
  const [method,      setMethod     ] = useState('cash');
  const [note,        setNote       ] = useState('');
  const [saving,      setSaving     ] = useState(false);
  const [freshBal,    setFreshBal   ] = useState(null);
  const [fetchingBal, setFetchingBal] = useState(true);

  useEffect(() => {
    let active = true;
    (async () => {
      setFetchingBal(true);
      try {
        const localRecord = await localDb.customers.get(customer.id);
        if (active && localRecord) {
          const bal = nn(localRecord.currentBalance);
          setFreshBal(bal);
          if (bal > 0) setAmount((Number(bal) || 0).toFixed(2));
        }
        if (navigator.onLine && db) {
          const snap = await getDoc(doc(db, 'customers', customer.id));
          if (!active) return;
          if (snap.exists()) {
            const data = snap.data();
            if (String(data.uid || data.userId || '').trim() === activeUid) {
              const bal = nn(data.currentBalance);
              setFreshBal(bal);
              if (bal > 0) setAmount((Number(bal) || 0).toFixed(2));
              await localDb.customers.update(customer.id, { currentBalance: bal, uid: activeUid });
            }
          }
        }
      } catch (e) {
        console.error('Fresh balance error:', e);
      } finally {
        if (active) setFetchingBal(false);
      }
    })();
    return () => { active = false; };
  }, [customer.id, activeUid]);

  const currentBal = freshBal !== null ? freshBal : nn(customer?.currentBalance);

  const handleSave = async () => {
    const payAmt = nn(amount);
    if (payAmt <= 0) return alert(t.amountReceived);
    if (fetchingBal) return alert('Balance loading...');
    if (!activeUid) return alert(t.loginRequired);
    const prevBal = currentBal;
    const newBal  = prevBal - payAmt;
    setSaving(true);
    try {
      const refNo    = `PAY${Date.now().toString(36).toUpperCase().slice(-8)}`;
      const dateStr  = localDateStr();
      const timeStr  = nowHHMM24();
      const nowTs    = Timestamp ? Timestamp.now() : null;
      const now      = new Date();
      let cusTxnId   = `txn_${Date.now()}`;

      await localDb.customers.update(customer.id, {
        currentBalance: newBal,
        uid: activeUid,
        updatedAt: now.toISOString(),
        synced: 0
      });

      if (localDb.customerTransactions) {
        await localDb.customerTransactions.put({
          id: cusTxnId,
          uid: activeUid,
          customerId: customer.id,
          customerName: customer.name || '',
          customerPhone: customer.phone || '',
          type: 'payment',
          amount: payAmt,
          method,
          note: note || '',
          status: 'confirmed',
          refNo,
          createdAt: now.toISOString(),
          date: dateStr,
          time: timeStr,
          synced: 0
        });
      }

      if (navigator.onLine && db) {
        try {
          const cusTxnRef = await addDoc(collection(db, 'customerTransactions'), {
            uid: activeUid,
            customerId: customer.id,
            customerName: customer.name || '',
            customerPhone: customer.phone || '',
            type: 'payment',
            amount: payAmt,
            method,
            note: note || '',
            status: 'confirmed',
            refNo,
            createdAt: serverTimestamp(),
            timestamp: nowTs,
            date: dateStr,
            time: timeStr,
          });
          cusTxnId = cusTxnRef.id;
          await updateDoc(doc(db, 'customers', customer.id), {
            currentBalance: increment(-payAmt),
            uid: activeUid,
            lastPaymentAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          await addDoc(collection(db, `users/${activeUid}/cashTransactions`), {
            type: 'in',
            source: 'invoicePayment',
            category: 'invoicePayment',
            description: `💵 පාරිභෝගික ගෙවීම් ලැබීම [${customer.name || 'Customer'}]${note ? ' | ' + note : ''}`,
            amount: payAmt,
            paymentMethod: method,
            customerId: customer.id,
            customerName: customer.name || '',
            customerPhone: customer.phone || '',
            customerTxnId: cusTxnId,
            reference: refNo,
            notes: note || '',
            note: note || '',
            previousOutstanding: prevBal,
            newOutstanding: newBal,
            date: dateStr,
            time: timeStr,
            timestamp: nowTs,
            createdAt: serverTimestamp(),
            createdBy: user?.email || '',
            uid: activeUid,
            isAutomatic: true,
          });
          await localDb.customers.update(customer.id, { synced: 1 });
        } catch (cloudErr) {
          console.warn("Deferred cloud payment registration:", cloudErr.message);
        }
      }

      const methodMap = { cash: 'cash', bank: 'etransfer', card: 'card', cheque: 'cheque', online: 'etransfer' };
      const synthetic = {
        _isReceipt: true, _receiptType: 'payment',
        id: `payment-${refNo}`, invoiceNo: refNo, invoiceCode: `PAY-${refNo}`,
        customerId: customer.id || '', customerName: customer.name || '',
        customerPhone: customer.phone || '', customerAddress: customer.address || '',
        items: [{
          name: 'ගෙවීම් රිසිට්පත', nameSi: 'ගෙවීම',
          qty: 1, sellingPrice: payAmt, yourPrice: payAmt,
          lineTotal: payAmt, uom: 'unit', warrantyCode: '',
        }],
        grossTotal: payAmt, totalDiscount: 0, billDiscount: 0,
        billDiscountPercent: 0, exchangeAmount: 0,
        netAmount: payAmt, payAmount: payAmt, balance: 0,
        paymentMethod: methodMap[method] || 'cash',
        remarks: note || '', invoiceRemark: note || '',
        previousOutstanding: prevBal, newOutstanding: newBal,
        customerCurrentBalance: newBal,
        createdAt: { toDate: () => now },
        date: dateStr, status: 'completed', type: 'receipt',
        _collection: 'customerTransactions',
      };
      onSuccess(synthetic);
    } catch (e) {
      console.error('Payment error:', e);
      alert(`❌ ${e.message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={S.overlay}>
      <div style={{ ...S.modal, maxWidth: 440 }}>
        <div style={S.modalHead}>
          <h3 style={{ margin: 0, color: '#16a34a' }}>💰 {t.receivePayment}</h3>
          <button onClick={onClose} style={S.closeBtn}>✕</button>
        </div>
        <div style={{ padding: '10px 0 20px' }}>
          <div style={{ marginBottom: 16, padding: 14, background: '#f0fdf4', borderRadius: 12, border: '1px solid #bbf7d0' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              {customer.profilePicture ? (
                <img src={customer.profilePicture} style={{ width: 40, height: 40, borderRadius: '50%', objectFit: 'cover' }} alt="" />
              ) : (
                <div style={{ width: 40, height: 40, borderRadius: '50%', background: '#16a34a', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'white', fontWeight: 700, fontSize: 18 }}>
                  {(customer.name || '?')[0]}
                </div>
              )}
              <div>
                <div style={{ fontWeight: 700, fontSize: 15 }}>{customer.name}</div>
                <div style={{ fontSize: 12, color: '#64748b' }}>{customer.phone}</div>
              </div>
            </div>
            <div style={{ marginTop: 10, padding: '8px 12px', background: 'white', borderRadius: 8, border: '1px solid #bbf7d0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 12, color: '#166534', fontWeight: 700 }}>{t.currentBalance}:</span>
              {fetchingBal ? (
                <span style={{ fontSize: 14, color: '#64748b', fontStyle: 'italic' }}>⏳ {t.fetchingBalance}</span>
              ) : (
                <span style={{ fontSize: 20, fontWeight: 900, color: '#dc2626' }}>Rs.{fmt(currentBal)}</span>
              )}
            </div>
          </div>
          <div style={{ marginBottom: 14 }}>
            <label style={S.label}>{t.amountReceived} *</label>
            <input type="number" autoFocus placeholder="0.00"
              value={amount} onChange={(e) => setAmount(e.target.value)}
              style={{ ...S.input, fontSize: 24, fontWeight: 'bold', color: '#16a34a', textAlign: 'center', padding: 16 }} />
            <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
              {currentBal > 0 && (
                <button onClick={() => setAmount((Number(currentBal) || 0).toFixed(2))} style={S.quickBtn}>
                  ✅ Full Rs.{fmt(currentBal)}
                </button>
              )}
              {[1000, 5000, 10000].map(a => (
                <button key={a} onClick={() => setAmount(a.toString())} style={S.quickBtn}>
                  Rs.{a.toLocaleString()}
                </button>
              ))}
            </div>
          </div>
          <div style={{ marginBottom: 14 }}>
            <label style={S.label}>{t.paymentMethod}</label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 6 }}>
              {[
                { v: 'cash', i: '💵', l: 'Cash' }, { v: 'card', i: '💳', l: 'Card' },
                { v: 'bank', i: '🏦', l: 'Bank' }, { v: 'cheque', i: '🧾', l: 'Cheque' },
              ].map(m => (
                <button key={m.v} onClick={() => setMethod(m.v)} style={{
                  padding: '10px 6px', borderRadius: 10, cursor: 'pointer', fontSize: 12, fontWeight: 700,
                  border: method === m.v ? '2px solid #16a34a' : '2px solid #e2e8f0',
                  background: method === m.v ? '#f0fdf4' : 'white',
                  color: method === m.v ? '#16a34a' : '#64748b',
                  display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2,
                }}>
                  <span style={{ fontSize: 18 }}>{m.i}</span><span>{m.l}</span>
                </button>
              ))}
            </div>
          </div>
          <div style={{ marginBottom: 14 }}>
            <label style={S.label}>{t.paymentNote}</label>
            <input type="text" value={note} onChange={(e) => setNote(e.target.value)}
              style={S.input} placeholder="ගෙවීම් විස්තරය..." />
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <button onClick={onClose} style={S.cancelBtn}>{t.cancel}</button>
            <button onClick={handleSave} disabled={saving || nn(amount) <= 0 || fetchingBal}
              style={{ ...S.saveBtn, opacity: (saving || nn(amount) <= 0 || fetchingBal) ? 0.6 : 1 }}>
              {saving ? '⏳ සුරකිමින්...' : fetchingBal ? '⏳...' : `💰 ${t.receiveNow}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ════════════════════════════════════════
   4. CREDIT MODAL
════════════════════════════════════════ */
function CreditModal({ customer, onClose, onSuccess, t, user, activeUid }) {
  const [amount,      setAmount     ] = useState('');
  const [note,        setNote       ] = useState('');
  const [saving,      setSaving     ] = useState(false);
  const [freshBal,    setFreshBal   ] = useState(null);
  const [fetchingBal, setFetchingBal] = useState(true);

  useEffect(() => {
    let active = true;
    (async () => {
      setFetchingBal(true);
      try {
        const localRecord = await localDb.customers.get(customer.id);
        if (active && localRecord) {
          setFreshBal(nn(localRecord.currentBalance));
        }
        if (navigator.onLine && db) {
          const snap = await getDoc(doc(db, 'customers', customer.id));
          if (!active) return;
          if (snap.exists()) {
            const data = snap.data();
            if (String(data.uid || data.userId || '').trim() === activeUid) {
              const bal = nn(data.currentBalance);
              setFreshBal(bal);
              await localDb.customers.update(customer.id, { currentBalance: bal, uid: activeUid });
            }
          }
        }
      } catch {
        setFreshBal(nn(customer.currentBalance));
      } finally {
        if (active) setFetchingBal(false);
      }
    })();
    return () => { active = false; };
  }, [customer.id, activeUid]);

  const currentBal = freshBal !== null ? freshBal : nn(customer?.currentBalance);

  const handleSave = async () => {
    const creditAmt = nn(amount);
    if (creditAmt <= 0) return alert('Enter valid amount');
    if (fetchingBal) return alert('Balance loading...');
    if (!activeUid) return alert(t.loginRequired);
    const prevBal = currentBal;
    const newBal  = prevBal + creditAmt;
    setSaving(true);
    try {
      const refNo   = `CRD${Date.now().toString(36).toUpperCase().slice(-8)}`;
      const dateStr = localDateStr();
      const timeStr = nowHHMM24();
      const nowTs   = Timestamp ? Timestamp.now() : null;
      const now     = new Date();
      let cusTxnId  = `txn_${Date.now()}`;

      await localDb.customers.update(customer.id, {
        currentBalance: newBal,
        uid: activeUid,
        updatedAt: now.toISOString(),
        synced: 0
      });

      if (localDb.customerTransactions) {
        await localDb.customerTransactions.put({
          id: cusTxnId,
          uid: activeUid,
          customerId: customer.id,
          customerName: customer.name || '',
          customerPhone: customer.phone || '',
          type: 'credit',
          amount: creditAmt,
          note: note || t.addCreditTitle,
          status: 'confirmed',
          source: 'manual_credit',
          refNo,
          createdAt: now.toISOString(),
          date: dateStr,
          time: timeStr,
          synced: 0
        });
      }

      if (navigator.onLine && db) {
        try {
          const cusTxnRef = await addDoc(collection(db, 'customerTransactions'), {
            uid: activeUid,
            customerId: customer.id,
            customerName: customer.name || '',
            customerPhone: customer.phone || '',
            type: 'credit',
            amount: creditAmt,
            note: note || t.addCreditTitle,
            status: 'confirmed',
            source: 'manual_credit',
            refNo,
            createdAt: serverTimestamp(),
            timestamp: nowTs,
            date: dateStr,
            time: timeStr,
            createdBy: user?.email || 'Unknown',
          });
          cusTxnId = cusTxnRef.id;
          await updateDoc(doc(db, 'customers', customer.id), {
            currentBalance: increment(creditAmt),
            uid: activeUid,
            updatedAt: serverTimestamp(),
          });
          await addDoc(collection(db, `users/${activeUid}/cashTransactions`), {
            type: 'out', source: 'customerCredit', category: 'customerCredit',
            description: `👤 ${customer.name || 'Customer'} — ණය ලබාදීම${note ? ' | ' + note : ''}`,
            amount: creditAmt, paymentMethod: 'credit',
            customerId: customer.id, customerName: customer.name || '',
            customerPhone: customer.phone || '', customerTxnId: cusTxnId,
            reference: refNo, notes: note || '', note: note || '',
            previousOutstanding: prevBal, newOutstanding: newBal,
            date: dateStr, time: timeStr, timestamp: nowTs,
            createdAt: serverTimestamp(), createdBy: user?.email || '',
            uid: activeUid, isAutomatic: true,
          });
          await localDb.customers.update(customer.id, { synced: 1 });
        } catch (cloudErr) {
          console.warn("Deferred cloud credit registration:", cloudErr.message);
        }
      }

      const synthetic = {
        _isReceipt: true, _receiptType: 'credit',
        id: `credit-${refNo}`, invoiceNo: refNo, invoiceCode: `CRD-${refNo}`,
        customerId: customer.id || '', customerName: customer.name || '',
        customerPhone: customer.phone || '', customerAddress: customer.address || '',
        items: [{
          name: 'ණය ඇතුළු කිරීම', nameSi: 'ණය',
          qty: 1, sellingPrice: creditAmt, yourPrice: creditAmt,
          lineTotal: creditAmt, uom: 'unit', warrantyCode: '',
        }],
        grossTotal: creditAmt, totalDiscount: 0, billDiscount: 0,
        billDiscountPercent: 0, exchangeAmount: 0,
        netAmount: creditAmt, payAmount: 0, balance: -creditAmt,
        paymentMethod: 'credit',
        remarks: note || '', invoiceRemark: note || '',
        previousOutstanding: prevBal, newOutstanding: newBal,
        customerCurrentBalance: newBal,
        createdAt: { toDate: () => now },
        date: dateStr, status: 'completed', type: 'receipt',
        _collection: 'customerTransactions',
      };
      onSuccess(synthetic);
    } catch (e) {
      console.error('Credit error:', e);
      alert(`❌ ${e.message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={S.overlay}>
      <div style={{ ...S.modal, maxWidth: 420 }}>
        <div style={S.modalHead}>
          <h3 style={{ margin: 0, color: '#dc2626' }}>➕ {t.addCreditTitle}</h3>
          <button onClick={onClose} style={S.closeBtn}>✕</button>
        </div>
        <div style={{ padding: '10px 0 20px' }}>
          <div style={{ marginBottom: 16, padding: 14, background: '#fef2f2', borderRadius: 12, border: '1px solid #fecaca' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              {customer.profilePicture ? (
                <img src={customer.profilePicture} style={{ width: 40, height: 40, borderRadius: '50%', objectFit: 'cover' }} alt="" />
              ) : (
                <div style={{ width: 40, height: 40, borderRadius: '50%', background: '#dc2626', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'white', fontWeight: 700, fontSize: 18 }}>
                  {(customer.name || '?')[0]}
                </div>
              )}
              <div>
                <div style={{ fontWeight: 700, fontSize: 15 }}>{customer.name}</div>
                <div style={{ fontSize: 12, color: '#64748b' }}>{customer.phone}</div>
              </div>
            </div>
            <div style={{ marginTop: 10, padding: '8px 12px', background: 'white', borderRadius: 8, border: '1px solid #fecaca', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 12, color: '#991b1b', fontWeight: 700 }}>{t.currentBalance}:</span>
              {fetchingBal ? (
                <span style={{ fontSize: 14, color: '#64748b', fontStyle: 'italic' }}>⏳ {t.fetchingBalance}</span>
              ) : (
                <span style={{ fontSize: 18, fontWeight: 900, color: currentBal < -0.01 ? '#2563eb' : '#dc2626' }}>
                  {currentBal < 0 ? `-Rs.${fmt(Math.abs(currentBal))}` : `Rs.${fmt(currentBal)}`}
                </span>
              )}
            </div>
          </div>
          <div style={{ marginBottom: 14 }}>
            <label style={S.label}>{t.creditAmount} *</label>
            <input type="number" autoFocus placeholder="0.00"
              value={amount} onChange={(e) => setAmount(e.target.value)}
              style={{ ...S.input, fontSize: 24, fontWeight: 'bold', color: '#dc2626', textAlign: 'center', padding: 16 }} />
          </div>
          <div style={{ marginBottom: 16 }}>
            <label style={S.label}>{t.creditNote}</label>
            <input type="text" value={note} onChange={(e) => setNote(e.target.value)}
              style={S.input} placeholder="භාණ්ඩ / සේවා විස්තරය..." />
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <button onClick={onClose} style={S.cancelBtn}>{t.cancel}</button>
            <button onClick={handleSave} disabled={saving || nn(amount) <= 0 || fetchingBal}
              style={{ ...S.saveBtn, background: 'linear-gradient(135deg,#dc2626,#b91c1c)', opacity: (saving || nn(amount) <= 0 || fetchingBal) ? 0.6 : 1 }}>
              {saving ? '⏳ සුරකිමින්...' : fetchingBal ? '⏳...' : `➕ ${t.addCredit}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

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
  const [lastFetchTs,    setLastFetchTs  ] = useState(0);
  const [fetchErrMsg,    setFetchErrMsg  ] = useState('');
  const [searchTerm,     setSearchTerm   ] = useState('');
  const [showCreditOnly, setShowCreditOnly] = useState(false);
  const [sortBy,         setSortBy       ] = useState('balHigh');
  const [viewMode,       setViewMode     ] = useState('table');
  
  // Unlimited & Flexible Pagination
  const [page,           setPage         ] = useState(1);
  const [perPage,        setPerPage      ] = useState(50);
  const [showAllView,    setShowAllView  ] = useState(false);

  // Modals
  const [showAddModal,   setShowAddModal ] = useState(false);
  const [editCust,       setEditCust     ] = useState(null);
  const [quickBillCust,  setQuickBillCust] = useState(null);
  const [paymentCust,    setPaymentCust  ] = useState(null);
  const [creditCust,     setCreditCust   ] = useState(null);
  const [outputInvoice,  setOutputInvoice] = useState(null);

  const [newCust,        setNewCust      ] = useState({ name: '', phone: '', address: '', email: '', nic: '', notes: '', profilePicture: '' });
  const [phoneSuffix,    setPhoneSuffix  ] = useState('');
  const [isSaving,       setIsSaving     ] = useState(false);
  const [toastMsg,       setToastMsg     ] = useState('');

  const showToast = useCallback((m) => { setToastMsg(m); setTimeout(() => setToastMsg(''), 3000); }, []);

  // 🛡️ User-only customer list filter
  const customers = useMemo(() => {
    if (!activeUid) return [];
    return rawCustomers.filter((c) => {
      if (!c) return false;
      const recUid = String(c.uid || c.userId || '').trim();
      return recUid === activeUid;
    });
  }, [rawCustomers, activeUid]);

  /* ── 1. Fetch Customers ── */
  const fetchCustomers = useCallback(async (force = false) => {
    if (!activeUid) { setRawCustomers([]); setLoading(false); return; }
    setFetchErrMsg('');
    setLoading(true);
    try {
      await ensureDbOpen();
      let localData = [];
      try {
        const allLocal = await localDb.customers.toArray();
        localData = allLocal.filter(c => c && String(c.uid || c.userId || '').trim() === activeUid);
      } catch (filterErr) {
        console.warn('Local filter error:', filterErr);
      }

      const sortedLocal = localData.map(c => ({
        ...c,
        uid: activeUid,
        currentBalance: nn(c.currentBalance),
        createdAt: normalizeDate(c.createdAt),
        updatedAt: normalizeDate(c.updatedAt)
      })).sort((a, b) => b.createdAt - a.createdAt);

      setRawCustomers(sortedLocal);
      setLastFetchTs(Date.now());

      if (navigator.onLine && db) {
        try {
          const snap = await getDocs(query(collection(db, 'customers'), where('uid', '==', activeUid)));
          const cloudMap = new Map();
          snap.docs.forEach((d) => {
            const data = d.data();
            if (String(data.uid || data.userId || '').trim() === activeUid) {
              cloudMap.set(d.id, { id: d.id, ...data });
            }
          });

          const cloudList = Array.from(cloudMap.values()).map(d => ({
            ...d,
            uid: activeUid,
            currentBalance: nn(d.currentBalance),
            synced: 1,
            _synced: true,
          }));

          for (const cloudCust of cloudList) {
            await localDb.customers.put({ ...cloudCust, synced: 1, uid: activeUid });
          }

          const all = await localDb.customers.toArray();
          const mergedList = all.filter(c => c && String(c.uid || c.userId || '').trim() === activeUid);
          const sortedMerged = mergedList.map(c => ({
            ...c,
            uid: activeUid,
            currentBalance: nn(c.currentBalance),
            createdAt: normalizeDate(c.createdAt),
            updatedAt: normalizeDate(c.updatedAt)
          })).sort((a, b) => b.createdAt - a.createdAt);
          setRawCustomers(sortedMerged);
        } catch (cloudErr) {
          setFetchErrMsg(cloudErr.code === 'resource-exhausted' ? t.quotaMsg : t.offlineMsg);
        }
      } else {
        setFetchErrMsg(t.offlineMsg);
      }
    } catch (err) {
      console.error("Local database retrieval failed:", err);
    } finally {
      setLoading(false);
    }
  }, [activeUid, t.quotaMsg, t.offlineMsg]);

  /* ── 2. Realtime Multi-Device Customer Synchronization ── */
  useEffect(() => {
    if (!activeUid || !navigator.onLine || !db) return;
    try {
      const q = query(collection(db, 'customers'), where('uid', '==', activeUid));
      const unsub = onSnapshot(q, async (snap) => {
        if (snap.metadata.hasPendingWrites) return; // avoid local echo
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
            cloudDocs.forEach(c => map.set(c.id, {
              ...c,
              createdAt: normalizeDate(c.createdAt),
              updatedAt: normalizeDate(c.updatedAt)
            }));
            return Array.from(map.values()).sort((a, b) => b.createdAt - a.createdAt);
          });
        }
      }, err => console.warn('Customer live sync:', err.message));
      return () => unsub();
    } catch (e) {
      console.warn('Live listener setup failed:', e);
    }
  }, [activeUid]);

  /* ── 3. Active Loans Realtime Sync ── */
  useEffect(() => {
    if (!activeUid || !navigator.onLine || !db) return;
    try {
      const q = query(
        collection(db, `users/${activeUid}/customerLoans`),
        where('status', '==', 'active')
      );
      const unsub = onSnapshot(q,
        snap => setActiveLoans(snap.docs.map(d => ({ id: d.id, ...d.data() }))),
        err  => console.warn('Loans listener:', err.message)
      );
      return () => unsub();
    } catch (e) {
      console.warn('Loans listener failed:', e.message);
    }
  }, [activeUid]);

  useEffect(() => {
    if (!authLoading && activeUid) {
      fetchCustomers();
    }
  }, [authLoading, activeUid, fetchCustomers]);

  /* ── 4. Add Customer ── */
  const handleAdd = async (e) => {
    if (e) e.preventDefault();
    if (!newCust.name || !phoneSuffix) return alert('Name + Phone required');
    if (!activeUid) return alert(t.loginRequired);
    setIsSaving(true);
    const customerId = 'cust_' + Date.now();
    const timestamp = new Date().toISOString();
    const fullPhone = `+94${phoneSuffix}`;
    const newCustomerObj = {
      id: customerId,
      uid: activeUid,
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
      setRawCustomers(prev => [
        { ...newCustomerObj, createdAt: new Date(timestamp), updatedAt: new Date(timestamp) },
        ...prev
      ]);
      setShowAddModal(false);
      setNewCust({ name: '', phone: '', address: '', email: '', nic: '', notes: '', profilePicture: '' });
      setPhoneSuffix('');
      showToast(t.success);

      if (navigator.onLine && db) {
        try {
          await setDoc(doc(db, 'customers', customerId), {
            ...newCustomerObj,
            synced: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });
          await localDb.customers.update(customerId, { synced: 1 });
        } catch (firebaseErr) {
          console.warn("Deferred cloud synchronization:", firebaseErr.message);
        }
      }
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      setIsSaving(false);
    }
  };

  /* ── 5. Safe Delete Customer ── */
  const handleDeleteCustomer = async (cus) => {
    if (Math.abs(nn(cus.currentBalance)) > 0.01) {
      alert(t.cannotDeleteWithBal);
      return;
    }
    if (!window.confirm(`${cus.name} - ${t.confirmDelete}`)) return;
    try {
      await localDb.customers.delete(cus.id);
      setRawCustomers(prev => prev.filter(c => c.id !== cus.id));
      if (navigator.onLine && db) {
        try {
          await deleteDoc(doc(db, 'customers', cus.id));
        } catch (err) {
          console.warn('Cloud delete error:', err.message);
        }
      }
      showToast(t.deleteSuccess);
    } catch (e) {
      alert('Delete failed: ' + e.message);
    }
  };

  /* ── 6. WhatsApp Reminder ── */
  const handleSendWhatsApp = (cus) => {
    if (!cus.phone) return alert('Phone number missing!');
    let cleanPhone = cus.phone.replace(/\D/g, '');
    if (cleanPhone.startsWith('0')) cleanPhone = '94' + cleanPhone.slice(1);
    if (!cleanPhone.startsWith('94')) cleanPhone = '94' + cleanPhone;
    
    const bal = nn(cus.currentBalance);
    let msg = '';
    if (bal > 0) {
      msg = `ආයුබෝවන් ${cus.name || 'පාරිභෝගිකයාණනි'}, ඔබගේ වත්මන් ණය ශේෂය රු. ${fmt(bal)} කි. කරුණාකර හැකි ඉක්මනින් පියවීමට කාරුණික වන්න. ස්තූතියි!`;
    } else {
      msg = `ආයුබෝවන් ${cus.name || 'පාරිභෝගිකයාණනි'}, ඔබගේ ගිණුම් ශේෂය සම්පූර්ණයෙන්ම පියවා ඇත. ස්තූතියි!`;
    }
    window.open(`https://wa.me/${cleanPhone}?text=${encodeURIComponent(msg)}`, '_blank');
  };

  /* ── 7. Detail View Navigation ── */
  const handleNavigateDetail = (cusId) => {
    if (router && router.push) {
      router.push(`/customers/${cusId}`);
    } else {
      window.location.href = `/customers/${cusId}`;
    }
  };

  /* ── Contact Picker ── */
  const handleImportContact = async () => {
    const isSupported = ('contacts' in navigator && 'ContactsManager' in window);
    if (!isSupported) { showToast(t.contactPickerNotSupported); return; }
    try {
      const contacts = await navigator.contacts.select(['name', 'tel'], { multiple: false });
      if (contacts?.length > 0) {
        const contact = contacts[0];
        let cleanTel = (contact.tel?.[0] || '').replace(/\D/g, '');
        if (cleanTel.startsWith('94') && cleanTel.length === 11) cleanTel = cleanTel.substring(2);
        else if (cleanTel.startsWith('0') && cleanTel.length === 10) cleanTel = cleanTel.substring(1);
        else if (cleanTel.length > 9) cleanTel = cleanTel.slice(-9);
        setNewCust(prev => ({ ...prev, name: contact.name?.[0] || '' }));
        setPhoneSuffix(cleanTel);
        showToast('✅ Contact එක සාර්ථකව ඇතුළත් කළා!');
      }
    } catch (err) {
      showToast(t.contactPickerError);
    }
  };

  const getCustomerActiveLoan = useCallback((phone) => {
    if (!phone) return null;
    const cleanPhone = phone.replace(/\s+/g, '');
    return activeLoans.find(loan => {
      const loanPhone = (loan.customerPhone || '').replace(/\s+/g, '');
      if (!loanPhone) return false;
      return loanPhone.includes(cleanPhone) || cleanPhone.includes(loanPhone);
    });
  }, [activeLoans]);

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

  useEffect(() => { setPage(1); }, [searchTerm, showCreditOnly, sortBy, perPage, showAllView]);

  const BalBadge = ({ bal }) => {
    const b = nn(bal);
    if (b > 0.01)  return <div style={{ fontWeight: 800, color: '#dc2626', fontSize: 16 }}>Rs.{fmt(b)}</div>;
    if (b < -0.01) return <div style={{ fontWeight: 800, color: '#2563eb', fontSize: 14 }}>-Rs.{fmt(Math.abs(b))} <span style={{ fontSize: 10, background: '#eff6ff', color: '#2563eb', padding: '1px 5px', borderRadius: 8 }}>💰 {t.overpaid}</span></div>;
    return <div style={{ fontWeight: 600, color: '#16a34a', fontSize: 13, background: '#dcfce7', padding: '4px 12px', borderRadius: 20, display: 'inline-block' }}>✅ {t.settled}</div>;
  };

  if (authLoading || (loading && !customers.length)) return (
    <div style={{ padding: 40, textAlign: 'center', color: '#64748b', fontSize: 18, fontWeight: 600 }}>
      <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
      <div style={{ width: 40, height: 40, border: '4px solid #e2e8f0', borderTopColor: '#3b82f6', borderRadius: '50%', animation: 'spin .8s linear infinite', margin: '0 auto 12px' }} />
      {t.loading}
    </div>
  );

  return (
    <div style={S.container}>
      {toastMsg && (
        <div style={{ position:'fixed', top:16, left:'50%', transform:'translateX(-50%)', background:'#1e293b', color:'#fff', padding:'10px 20px', borderRadius:10, zIndex:10002, fontWeight:700, fontSize:14, boxShadow:'0 4px 20px rgba(0,0,0,0.4)', whiteSpace:'nowrap' }}>{toastMsg}</div>
      )}

      {/* Output Manager for Invoices / Receipts */}
      {outputInvoice && (
        <InvoiceOutputManager
          invoice={outputInvoice}
          initialMode={outputInvoice._isReceipt ? "whatsapp" : "print"}
          onClose={() => setOutputInvoice(null)}
        />
      )}

      {/* Edit Customer Modal */}
      {editCust && (
        <EditCustomerModal
          customer={editCust}
          t={t}
          activeUid={activeUid}
          showToast={showToast}
          onClose={() => setEditCust(null)}
          onSuccess={(upd) => {
            setRawCustomers(prev => prev.map(c => c.id === upd.id ? upd : c));
          }}
        />
      )}

      {/* Quick Bill Modal */}
      {quickBillCust && (
        <QuickBillModal
          customer={quickBillCust}
          t={t}
          user={activeUser}
          activeUid={activeUid}
          showToast={showToast}
          onClose={() => setQuickBillCust(null)}
          onSuccess={(inv) => {
            setOutputInvoice(inv);
            fetchCustomers(true);
          }}
        />
      )}

      {/* Payment Modal */}
      {paymentCust && (
        <PaymentModal customer={paymentCust} t={t} user={activeUser} activeUid={activeUid}
          onClose={() => setPaymentCust(null)}
          onSuccess={(synthetic) => { setPaymentCust(null); setOutputInvoice(synthetic); fetchCustomers(true); }} />
      )}

      {/* Credit Modal */}
      {creditCust && (
        <CreditModal customer={creditCust} t={t} user={activeUser} activeUid={activeUid}
          onClose={() => setCreditCust(null)}
          onSuccess={(synthetic) => { setCreditCust(null); setOutputInvoice(synthetic); fetchCustomers(true); }} />
      )}

      {/* Header */}
      <div style={S.header}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 28 }}>👥</span>
          <div>
            <h2 style={S.title}>{t.title}</h2>
            <p style={{ margin: 0, fontSize: 12, color: '#64748b' }}>
              {stats.total} {t.totalCustomers}
              <span style={{ marginLeft: 8, color: '#3b82f6', fontWeight: 700 }}>
                👤 {activeUser?.email?.split('@')[0] || activeUid.slice(0, 8)}
              </span>
            </p>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button onClick={() => fetchCustomers(true)} disabled={loading}
            style={{ padding: '10px 16px', background: '#f1f5f9', color: '#374151', border: '1px solid #e2e8f0', borderRadius: 10, cursor: 'pointer', fontWeight: 700, fontSize: 14 }}>
            {t.refresh}
          </button>
          <button onClick={() => setShowAddModal(true)} style={S.addBtn}>➕ {t.addNew}</button>
        </div>
      </div>

      {fetchErrMsg && (
        <div style={{ background: '#fef3c7', border: '1px solid #fde068', borderRadius: 10, padding: '10px 14px', marginBottom: 12, fontSize: 13, color: '#92400e', fontWeight: 600 }}>
          {fetchErrMsg}
        </div>
      )}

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

      {/* Filters & Control Bar */}
      <div style={{ display: 'flex', gap: 10, marginBottom: 14, flexWrap: 'wrap', alignItems: 'center', background: '#f8fafc', padding: 14, borderRadius: 12, border: '1px solid #e2e8f0' }}>
        <div style={{ position: 'relative', flex: 2, minWidth: 200 }}>
          <span style={{ position: 'absolute', left: 12, top: 12, color: '#94a3b8', pointerEvents: 'none' }}>🔍</span>
          <input type="text" placeholder={t.search} value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)}
            style={{ padding: '11px 32px 11px 38px', borderRadius: 10, border: '2px solid #e2e8f0', fontSize: 14, outline: 'none', width: '100%', boxSizing: 'border-box', background: 'white' }} />
          {searchTerm && (
            <button onClick={() => setSearchTerm('')} style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', fontSize: 16, color: '#94a3b8' }}>✕</button>
          )}
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer', background: showCreditOnly ? '#fef2f2' : 'white', padding: '8px 14px', borderRadius: 10, border: `2px solid ${showCreditOnly ? '#dc2626' : '#e2e8f0'}`, userSelect: 'none' }}>
          <input type="checkbox" checked={showCreditOnly} onChange={e => setShowCreditOnly(e.target.checked)} style={{ width: 16, height: 16, accentColor: '#dc2626' }} />
          <span style={{ color: showCreditOnly ? '#dc2626' : '#475569', fontWeight: showCreditOnly ? 700 : 500 }}>💳 {t.showCredit}</span>
        </label>
        
        <button
          onClick={() => setShowAllView(prev => !prev)}
          style={{
            padding: '9px 14px', borderRadius: 10, cursor: 'pointer', fontWeight: 700, fontSize: 13,
            border: isShowAll ? '2px solid #4f46e5' : '2px solid #e2e8f0',
            background: isShowAll ? '#eef2ff' : 'white',
            color: isShowAll ? '#4f46e5' : '#475569',
            display: 'flex', alignItems: 'center', gap: 6
          }}
        >
          {isShowAll ? t.showPaginatedBtn : `${t.showAllBtn} (${filtered.length})`}
        </button>

        <select value={sortBy} onChange={e => setSortBy(e.target.value)}
          style={{ padding: '10px 12px', borderRadius: 10, border: '2px solid #e2e8f0', fontSize: 13, outline: 'none', background: 'white', cursor: 'pointer' }}>
          <option value="balHigh">📉 {t.sortBalHigh}</option>
          <option value="balLow">📈 {t.sortBalLow}</option>
          <option value="nameAZ">🔤 {t.sortNameAZ}</option>
          <option value="nameZA">🔤 {t.sortNameZA}</option>
        </select>

        <div style={{ display: 'flex', background: '#f1f5f9', borderRadius: 8, padding: 3 }}>
          {[{ v: 'table', i: '📋' }, { v: 'cards', i: '🃏' }].map(m => (
            <button key={m.v} onClick={() => setViewMode(m.v)}
              style={{ width: 36, height: 36, border: 'none', borderRadius: 6, background: viewMode === m.v ? 'white' : 'transparent', cursor: 'pointer', fontSize: 16, boxShadow: viewMode === m.v ? '0 1px 3px rgba(0,0,0,.1)' : 'none' }}>
              {m.i}
            </button>
          ))}
        </div>
      </div>

      {/* ── TABLE VIEW ── */}
      {viewMode === 'table' && (
        <div style={{ overflowX: 'auto', borderRadius: 12, border: '1px solid #e2e8f0', background: 'white' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
            <thead>
              <tr style={{ background: '#f8fafc' }}>
                {['#', '', t.name, t.mobile, t.address, t.balance, t.action].map((h, i) => (
                  <th key={i} style={{ padding: '14px 12px', borderBottom: '2px solid #e2e8f0', color: '#475569', fontWeight: 700, fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5, textAlign: i === 5 ? 'right' : 'left' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {paged.length === 0 ? (
                <tr><td colSpan="7" style={{ padding: 50, textAlign: 'center', color: '#94a3b8' }}>
                  <div style={{ fontSize: 48, marginBottom: 12 }}>📭</div><div>{t.noData}</div>
                </td></tr>
              ) : paged.map((cus, idx) => {
                const activeLoan = getCustomerActiveLoan(cus.phone);
                const isUnsynced = cus.synced === 0 || cus.synced === false;
                const rowNumber = isShowAll ? idx + 1 : (page - 1) * effectivePerPage + idx + 1;
                return (
                  <tr key={cus.id} style={{ borderBottom: '1px solid #f1f5f9', transition: 'background 0.15s' }}
                    onMouseEnter={e => e.currentTarget.style.background = '#f8fafc'}
                    onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                    <td style={S.td}>{rowNumber}</td>
                    <td style={S.td}>
                      {cus.profilePicture ? (
                        <img src={cus.profilePicture} style={{ width: 42, height: 42, borderRadius: '50%', objectFit: 'cover', border: '2px solid #e2e8f0' }} alt="" />
                      ) : (
                        <div style={{ width: 42, height: 42, borderRadius: '50%', background: 'linear-gradient(135deg,#3b82f6,#6366f1)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 'bold', color: 'white', fontSize: 16 }}>
                          {(cus.name || '?')[0].toUpperCase()}
                        </div>
                      )}
                    </td>
                    <td style={{ ...S.td, cursor: 'pointer' }} onClick={() => handleNavigateDetail(cus.id)}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 700, color: '#1e293b', fontSize: 15 }}>{cus.name}</span>
                        {activeLoan && (
                          <span onClick={(e) => { e.stopPropagation(); router.push('/loans'); }}
                            style={{ background: '#f0fdf4', color: '#16a34a', border: '1px solid #86efac', padding: '2px 6px', borderRadius: 6, fontSize: 10, fontWeight: 800, cursor: 'pointer' }}
                            title={`Remaining: Rs.${fmt(activeLoan.remainingBalance)}`}>{t.activeLoan}</span>
                        )}
                        {isUnsynced && (
                          <span style={{ background: '#fffbeb', color: '#b45309', border: '1px solid #fde68a', padding: '2px 6px', borderRadius: 6, fontSize: 10, fontWeight: 800 }}>Offline Only</span>
                        )}
                      </div>
                      {cus.nic && <div style={{ fontSize: 11, color: '#64748b' }}>🆔 {cus.nic}</div>}
                    </td>
                    <td style={S.td}>
                      <div>{cus.phone || '-'}</div>
                      <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                        <button onClick={() => handleSendWhatsApp(cus)} title="WhatsApp"
                          style={{ padding: '2px 6px', borderRadius: 6, border: '1px solid #86efac', background: '#f0fdf4', color: '#16a34a', cursor: 'pointer', fontSize: 11, fontWeight: 700 }}>
                          💬 WA
                        </button>
                        {cus.phone && (
                          <a href={`tel:${cus.phone}`} style={{ textDecoration: 'none', padding: '2px 6px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#f8fafc', color: '#475569', fontSize: 11, fontWeight: 700 }}>
                            📞 Call
                          </a>
                        )}
                      </div>
                    </td>
                    <td style={S.td}>{cus.address || '-'}</td>
                    <td style={{ ...S.td, textAlign: 'right' }}><BalBadge bal={cus.currentBalance} /></td>
                    <td style={{ ...S.td, textAlign: 'center' }}>
                      <div style={{ display: 'flex', justifyContent: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <button onClick={e => { e.stopPropagation(); setQuickBillCust(cus); }}
                          style={{ padding: '6px 10px', borderRadius: 8, cursor: 'pointer', fontSize: 12, fontWeight: 700, background: 'linear-gradient(135deg,#4f46e5,#4338ca)', color: 'white', border: 'none', whiteSpace: 'nowrap' }}>
                          🧾 {t.quickBill}
                        </button>
                        <button onClick={e => { e.stopPropagation(); setCreditCust(cus); }}
                          style={{ padding: '6px 10px', borderRadius: 8, cursor: 'pointer', fontSize: 12, fontWeight: 700, background: '#fef2f2', color: '#dc2626', border: '1px solid #fca5a5', whiteSpace: 'nowrap' }}>
                          ➕ {t.addCreditTitle}
                        </button>
                        <button onClick={e => { e.stopPropagation(); setPaymentCust(cus); }}
                          style={{ padding: '6px 10px', borderRadius: 8, cursor: 'pointer', fontSize: 12, fontWeight: 700, background: '#dcfce7', color: '#16a34a', border: '1px solid #86efac', whiteSpace: 'nowrap' }}>
                          💰 {t.receivePayment}
                        </button>
                        <button onClick={e => { e.stopPropagation(); setEditCust(cus); }}
                          style={{ padding: '6px 8px', borderRadius: 8, cursor: 'pointer', fontSize: 13, background: '#f1f5f9', color: '#475569', border: '1px solid #cbd5e1' }} title={t.editCustomer}>
                          ✏️
                        </button>
                        <button onClick={e => { e.stopPropagation(); handleDeleteCustomer(cus); }}
                          style={{ padding: '6px 8px', borderRadius: 8, cursor: 'pointer', fontSize: 13, background: '#fff1f2', color: '#e11d48', border: '1px solid #fecdd3' }} title={t.delete}>
                          🗑️
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* ── CARDS VIEW ── */}
      {viewMode === 'cards' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(320px,1fr))', gap: 12 }}>
          {paged.length === 0 ? (
            <div style={{ gridColumn: '1/-1', textAlign: 'center', padding: 50, color: '#94a3b8' }}>
              <div style={{ fontSize: 48, marginBottom: 12 }}>📭</div><div>{t.noData}</div>
            </div>
          ) : paged.map(cus => {
            const activeLoan = getCustomerActiveLoan(cus.phone);
            const isUnsynced = cus.synced === 0 || cus.synced === false;
            return (
              <div key={cus.id} style={{ background: 'white', borderRadius: 14, padding: 16, border: '1px solid #e2e8f0', borderLeft: `5px solid ${nn(cus.currentBalance) > 0.01 ? '#dc2626' : nn(cus.currentBalance) < -0.01 ? '#2563eb' : '#16a34a'}` }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 10, cursor: 'pointer' }}
                  onClick={() => handleNavigateDetail(cus.id)}>
                  {cus.profilePicture ? (
                    <img src={cus.profilePicture} style={{ width: 48, height: 48, borderRadius: '50%', objectFit: 'cover' }} alt="" />
                  ) : (
                    <div style={{ width: 48, height: 48, borderRadius: '50%', background: 'linear-gradient(135deg,#3b82f6,#6366f1)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 'bold', color: 'white', fontSize: 20 }}>
                      {(cus.name || '?')[0].toUpperCase()}
                    </div>
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <div style={{ fontWeight: 700, fontSize: 16, color: '#1e293b', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{cus.name}</div>
                      {isUnsynced && (
                        <span style={{ fontSize: 9, background: '#fffbeb', color: '#b45309', padding: '1px 4px', borderRadius: 4, fontWeight: 800 }}>Offline</span>
                      )}
                    </div>
                    <div style={{ fontSize: 13, color: '#64748b', marginTop: 2 }}>{cus.phone || '-'}</div>
                  </div>
                  <BalBadge bal={cus.currentBalance} />
                </div>

                {activeLoan && (
                  <div 
                    onClick={() => router.push('/loans')}
                    style={{ marginBottom: 10, padding: '8px 12px', background: '#f0fdf4', border: '1px solid #86efac', borderRadius: 10, fontSize: 11, fontWeight: 700, color: '#16a34a', display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}
                  >
                    <span>💸 {t.activeLoan} ({activeLoan.collectionMethod?.toUpperCase() || '-'})</span>
                    <span>Rs.{fmt(activeLoan.remainingBalance)} ➡️</span>
                  </div>
                )}

                <div style={{ display: 'flex', gap: 8, justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button onClick={() => handleSendWhatsApp(cus)} style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid #86efac', background: '#f0fdf4', color: '#16a34a', cursor: 'pointer', fontSize: 12 }}>💬</button>
                    <button onClick={() => setEditCust(cus)} style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#f8fafc', color: '#475569', cursor: 'pointer', fontSize: 12 }}>✏️</button>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button onClick={e => { e.stopPropagation(); setQuickBillCust(cus); }}
                      style={{ padding: '7px 10px', borderRadius: 8, background: '#4f46e5', color: 'white', border: 'none', fontSize: 12, cursor: 'pointer', fontWeight: 700 }}>
                      🧾 {t.quickBill}
                    </button>
                    <button onClick={e => { e.stopPropagation(); setCreditCust(cus); }}
                      style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid #fca5a5', background: '#fef2f2', color: '#dc2626', fontSize: 12, cursor: 'pointer', fontWeight: 700 }}>
                      ➕
                    </button>
                    <button onClick={e => { e.stopPropagation(); setPaymentCust(cus); }}
                      style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid #86efac', background: '#dcfce7', color: '#16a34a', fontSize: 12, cursor: 'pointer', fontWeight: 700 }}>
                      💰
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ── PAGINATION CONTROLS ── */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, padding: '14px 16px', background: 'white', borderRadius: 12, border: '1px solid #e2e8f0', marginTop: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 12, color: '#64748b' }}>{t.perPage}:</span>
          <select 
            value={perPage} 
            onChange={e => {
              const val = e.target.value === 'all' ? 'all' : Number(e.target.value);
              setPerPage(val);
              if (val === 'all') setShowAllView(true);
              else setShowAllView(false);
            }}
            style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 12, background: 'white', fontWeight: 700, color: '#334155' }}
          >
            {[25, 50, 100, 250, 500].map(v => (
              <option key={v} value={v}>{v}</option>
            ))}
            <option value="all">සියල්ල (All {filtered.length})</option>
          </select>
        </div>
        {!isShowAll && totalPages > 1 ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1}
              style={{ padding: '7px 14px', borderRadius: 6, border: '1px solid #d1d5db', background: 'white', cursor: 'pointer', opacity: page === 1 ? 0.4 : 1, fontWeight: 700 }}>
              ◀ {t.prev}
            </button>
            <span style={{ fontSize: 13, color: '#334155', fontWeight: 700 }}>{t.page} {page} / {totalPages}</span>
            <button onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages}
              style={{ padding: '7px 14px', borderRadius: 6, border: '1px solid #d1d5db', background: 'white', cursor: 'pointer', opacity: page === totalPages ? 0.4 : 1, fontWeight: 700 }}>
              {t.next} ▶
            </button>
          </div>
        ) : (
          <span style={{ fontSize: 12, color: '#16a34a', fontWeight: 700 }}>
            {isShowAll ? `✅ සියලුම පාරිභෝගිකයින් (${filtered.length}) එකවර පෙන්වයි` : `පිටුව 1 / 1`}
          </span>
        )}
      </div>

      {/* ── ADD CUSTOMER MODAL ── */}
      {showAddModal && (
        <div style={S.overlay}>
          <div style={S.modal}>
            <div style={S.modalHead}>
              <h3 style={{ margin: 0, fontSize: 18 }}>👤 {t.addNew}</h3>
              <button onClick={() => setShowAddModal(false)} style={S.closeBtn}>✕</button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, marginBottom: 16 }}>
              <div style={{ position: 'relative', width: 85, height: 85 }}>
                {newCust.profilePicture ? (
                  <img src={newCust.profilePicture} style={{ width: 85, height: 85, borderRadius: '50%', objectFit: 'cover', border: '3px solid #3b82f6' }} alt="" />
                ) : (
                  <div style={{ width: 85, height: 85, borderRadius: '50%', background: '#f1f5f9', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 28, color: '#94a3b8', border: '1px solid #cbd5e1' }}>👤</div>
                )}
                {newCust.profilePicture && (
                  <button type="button" onClick={() => setNewCust(p => ({ ...p, profilePicture: '' }))}
                    style={{ position: 'absolute', top: 0, right: 0, background: '#ef4444', color: 'white', border: 'none', borderRadius: '50%', width: 22, height: 22, cursor: 'pointer', fontSize: 11, fontWeight: 'bold' }}>✕</button>
                )}
              </div>
              <input type="file" accept="image/*" id="add-profile-pic-input" style={{ display: 'none' }}
                onChange={(e) => handleAddLogoUpload(e, setNewCust, showToast)} />
              <button type="button" onClick={() => document.getElementById('add-profile-pic-input').click()}
                style={{ padding: '6px 12px', background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer', color: '#475569' }}>
                📷 Photo එකක් තෝරන්න
              </button>
            </div>
            <form onSubmit={handleAdd} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <button type="button" onClick={handleImportContact}
                style={{ width: '100%', padding: '12px', borderRadius: 10, background: '#f0f9ff', border: '2px solid #bfdbfe', color: '#0369a1', fontWeight: 800, fontSize: 13, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
                {t.importContact}
              </button>
              <div>
                <label style={S.label}>{t.name} *</label>
                <input style={S.input} value={newCust.name}
                  onChange={e => setNewCust({ ...newCust, name: e.target.value })}
                  required autoFocus placeholder={t.name} />
              </div>
              <div>
                <label style={S.label}>{t.mobile} *</label>
                <div style={{ display: 'flex', alignItems: 'center', border: '2px solid #e2e8f0', borderRadius: 10, overflow: 'hidden', background: 'white' }}>
                  <span style={{ padding: '10px 12px', background: '#f1f5f9', fontWeight: 'bold', color: '#475569', fontSize: 14, borderRight: '2px solid #e2e8f0' }}>+94</span>
                  <input style={{ ...S.input, border: 'none', borderRadius: 0, paddingLeft: 8 }} type="tel"
                    value={phoneSuffix} onChange={e => setPhoneSuffix(e.target.value.replace(/\D/g, ''))}
                    placeholder="771234567" required maxLength={9} />
                </div>
              </div>
              <div>
                <label style={S.label}>NIC (ජාතික හැඳුනුම්පත)</label>
                <input style={S.input} value={newCust.nic} onChange={e => setNewCust({ ...newCust, nic: e.target.value })} placeholder="NIC Number" />
              </div>
              <div>
                <label style={S.label}>{t.address}</label>
                <textarea style={{ ...S.input, height: 50, resize: 'vertical' }}
                  value={newCust.address} onChange={e => setNewCust({ ...newCust, address: e.target.value })}
                  placeholder={t.address} />
              </div>
              <div style={{ display: 'flex', gap: 12, marginTop: 8 }}>
                <button type="button" onClick={() => setShowAddModal(false)} style={S.cancelBtn}>{t.cancel}</button>
                <button type="submit" disabled={isSaving} style={{ ...S.saveBtn, opacity: isSaving ? 0.6 : 1 }}>
                  {isSaving ? `⏳ ${t.adding}` : `💾 ${t.save}`}
                </button>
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
  container: { padding: 20, maxWidth: 1400, margin: '0 auto', fontFamily: '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif' },
  header:    { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, flexWrap: 'wrap', gap: 12 },
  title:     { margin: 0, color: '#1e293b', fontSize: 24, fontWeight: 800 },
  addBtn:    { padding: '10px 20px', background: 'linear-gradient(135deg,#3b82f6,#2563eb)', color: 'white', border: 'none', borderRadius: 10, cursor: 'pointer', fontWeight: 700, fontSize: 14, boxShadow: '0 4px 12px rgba(59,130,246,0.3)', whiteSpace: 'nowrap' },
  td:        { padding: '12px 12px', color: '#334155', verticalAlign: 'middle' },
  overlay:   { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 16 },
  modal:     { background: 'white', padding: 24, borderRadius: 20, width: '100%', maxWidth: 480, maxHeight: '92vh', overflowY: 'auto', boxShadow: '0 20px 60px rgba(0,0,0,0.2)' },
  modalHead: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18, paddingBottom: 12, borderBottom: '2px solid #f1f5f9' },
  closeBtn:  { background: '#f1f5f9', border: 'none', width: 34, height: 34, borderRadius: '50%', fontSize: 16, cursor: 'pointer', color: '#64748b', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 'bold' },
  input:     { width: '100%', padding: 12, borderRadius: 10, border: '2px solid #e2e8f0', fontSize: 14, boxSizing: 'border-box', outline: 'none' },
  label:     { display: 'block', marginBottom: 5, fontWeight: 700, fontSize: 13, color: '#475569' },
  cancelBtn: { flex: 1, padding: 13, background: '#f1f5f9', color: '#64748b', border: 'none', borderRadius: 10, cursor: 'pointer', fontWeight: 700, fontSize: 14 },
  saveBtn:   { flex: 1, padding: 13, background: 'linear-gradient(135deg,#10b981,#059669)', color: 'white', border: 'none', borderRadius: 10, cursor: 'pointer', fontWeight: 700, fontSize: 14 },
  quickBtn:  { flex: 1, padding: '6px 6px', borderRadius: 8, border: '1px solid #86efac', background: '#f0fdf4', color: '#16a34a', fontSize: 11, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' },
};