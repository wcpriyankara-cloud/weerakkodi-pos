﻿'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { db } from '@/lib/firebase';
import localDb, { ensureDbOpen } from '@/lib/localDb';
import { useUserAuth } from '@/context/UserContext';
import {
  collection,
  doc,
  setDoc,
  writeBatch,
  increment,
  serverTimestamp,
  getDocs,
  query,
  where
} from 'firebase/firestore';

// ─── UTILITY HELPERS ───
const R2 = (v) => {
  const n = parseFloat(v);
  return isNaN(n) ? 0 : Math.round(n * 100) / 100;
};

const fmt = (v) => {
  const n = parseFloat(v);
  return isNaN(n) ? '0.00' : n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

const localISODate = (d = new Date()) => {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const DA = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60" viewBox="0 0 24 24" fill="%2394a3b8"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>';
const DAI = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60" viewBox="0 0 24 24" fill="%23cbd5e1"><path d="M21 8.5l-9-5-9 5v7l9 5 9-5v-7zM12 3.3l6.9 3.8L12 10.9 5.1 7.1 12 3.3zM5 8.6l6 3.4v7.2l-6-3.4V8.6zm8 10.6V12l6-3.4v7.2l-6 3.4z"/></svg>';

const getCustImg = (c) => c?.profilePicture || c?.photoUrl || DA;
const getItemImg = (i) => i?.imageUrl || i?.photo || i?.image || i?.picture || i?.imgUrl || DAI;

const onImgErr = (e, type = 'a') => {
  e.target.onerror = null;
  e.target.src = type === 'item' ? DAI : DA;
};

const isPersistedCustomer = (c) => {
  if (!c || !c.id) return false;
  return c.id !== 'walk_in' && c.id !== 'cash_customer' && String(c.id).trim() !== '';
};

const getBalSt = (bal) => {
  const b = R2(bal);
  if (b > 0) return { color: '#dc2626', icon: '🔴', text: `ණය: Rs.${fmt(b)}` };
  if (b < 0) return { color: '#16a34a', icon: '🟢', text: `ඉතිරි: Rs.${fmt(Math.abs(b))}` };
  return { color: '#64748b', icon: '⚪', text: 'ශේෂය: 0.00' };
};

// ─── ITEM FIELD EXTRACTORS (PACKS / BATCHES / LOCATION / PRICES) ───
const getPacks = (item) => {
  const raw = item?.packs || item?.units || [];
  if (!Array.isArray(raw)) return [];
  return raw
    .map(p => ({
      name: p.name || p.unit || p.label || 'Pack',
      qty: Math.max(1, R2(p.qty || p.multiplier || p.units || p.count || 1)),
      price: R2(p.price || p.packPrice || 0)
    }))
    .filter(p => p.qty > 1);
};

const getBatches = (item) => {
  const raw = item?.batches || [];
  if (!Array.isArray(raw)) return [];
  return raw.map(b => ({
    batchNo: b.batchNo || b.batch || b.lotNo || '',
    expiryDate: b.expiryDate || b.expiry || '',
    stock: R2(b.stock ?? b.qty ?? b.currentStock ?? 0),
    buyingPrice: R2(b.buyingPrice || b.buyingNetPrice || 0)
  })).filter(b => b.batchNo);
};

const getItemLocation = (item) =>
  item?.location || item?.rack || item?.rackNo || item?.shelf || item?.warehouseLocation || item?.binLocation || '';

const getBasePrice = (item, priceType = 'retail') => {
  if (priceType === 'wholesale') {
    return R2(item?.wholesaleYourPrice || item?.wholesalePrice || item?.sellingPriceRetail || item?.retailPrice || 0);
  }
  if (priceType === 'loose') {
    return R2(item?.looseYourPrice || item?.loosePrice || item?.sellingPriceRetail || item?.retailPrice || 0);
  }
  return R2(item?.retailYourPrice || item?.sellingPriceRetail || item?.retailPrice || item?.price || 0);
};

const getItemCost = (item) => R2(item?.buyingNetPrice || item?.buyingPrice || item?.cost || 0);
const getItemStock = (item) => R2(item?.stock ?? item?.currentStock ?? 0);

// FIFO Batch Picker (earliest expiry with stock)
const pickFifoBatch = (batches) => {
  const withStock = batches.filter(b => b.stock > 0);
  if (!withStock.length) return null;
  return [...withStock].sort((a, b) => {
    const da = a.expiryDate ? new Date(a.expiryDate).getTime() : Infinity;
    const dbb = b.expiryDate ? new Date(b.expiryDate).getTime() : Infinity;
    return da - dbb;
  })[0];
};

const getExpiryBadge = (expiryDate) => {
  if (!expiryDate) return null;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const exp = new Date(expiryDate); exp.setHours(0, 0, 0, 0);
  const diff = Math.ceil((exp - today) / 86400000);
  if (diff < 0) return { label: '🔴 කල් ඉකුත්', color: '#991b1b', bg: '#fef2f2' };
  if (diff <= 30) return { label: `🟠 දින ${diff}`, color: '#9a3412', bg: '#fff7ed' };
  if (diff <= 90) return { label: `🟡 දින ${diff}`, color: '#854d0e', bg: '#fefce8' };
  return { label: `🟢 දින ${diff}`, color: '#166534', bg: '#f0fdf4' };
};

const compressImage = (file) => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (readerEvent) => {
      const image = new Image();
      image.onload = () => {
        const canvas = document.createElement('canvas');
        const maxSize = 200;
        let width = image.width;
        let height = image.height;
        if (width > height) {
          if (width > maxSize) { height = Math.round((height * maxSize) / width); width = maxSize; }
        } else {
          if (height > maxSize) { width = Math.round((width * maxSize) / height); height = maxSize; }
        }
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d').drawImage(image, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.7));
      };
      image.onerror = reject;
      image.src = readerEvent.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
};

// ─── TRANSLATIONS ───
const t = {
  customer: 'පාරිබෝගිකයා (Customer)',
  searchCustomer: 'පාරිබෝගිකයා සොයන්න (නම / දුරකථන)...',
  addAsNew: 'නව පාරිබෝගිකයෙකු ලෙස ඇතුළත් කරන්න',
  viewCustomerTip: 'පාරිබෝගික ලෙජරය සහ විස්තර බලන්න',
  changeCustomer: 'මාරු කරන්න',
  noResults: 'සොයාගත නොහැක',
  grossTotal: 'මුළු එකතුව (Gross Total)',
  discount: 'වට්ටම් (Discount)',
  billDiscount: 'බිල්පත් වට්ටම',
  exchange: 'භාණ්ඩ හුවමාරු (Exchange)',
  addRemark: '+ සටහනක් එක්කරන්න',
  notesPlaceholder: 'බිල්පත සඳහා විශේෂ සටහනක්...',
  netAmount: 'ශුද්ධ මුදල (Net Amount)',
  profit: 'ලාභය',
  cash: 'මුදල්',
  card: 'කාඩ්',
  etransfer: 'බැංකු හුවමාරු',
  cheque: 'චෙක්',
  selectBank: 'බැංකු ගිණුම තෝරන්න',
  paymentAmountLabel: 'ගෙවූ මුදල',
  fullPay: 'සම්පූර්ණ',
  balance: 'ඉතිරි / හිඟ ශේෂය',
  saveOnly: 'සුරකින්න',
  savePrint: 'මුද්‍රණය',
  saveDraft: 'කෙටුම්පත',
  newCustomer: 'නව පාරිබෝගිකයෙකු ලියාපදිංචි කිරීම',
  pickContact: 'දුරකථනයෙන් තෝරන්න',
  cancel: 'අවලංගුයි',
  createCustomer: 'සුරකින්න',
  customerCreated: '✅ පාරිබෝගිකයා සාර්ථකව සුරැකිණි!',
  itemsSearch: 'භාණ්ඩ නම / Barcode scan කරන්න...',
  quickRestock: 'ඉක්මන් තොග මිලදී ගැනීම',
  currentStock: 'දැනට ඇති තොගය',
};

// ════════════════════════════════════════════════════════════════════════
// ─── 📷 MOBILE CAMERA BARCODE SCANNER MODAL ───
// ════════════════════════════════════════════════════════════════════════
const BarcodeScannerModal = ({ isOpen, onClose, onScan }) => {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const [error, setError] = useState('');
  const [manualCode, setManualCode] = useState('');
  const [scanning, setScanning] = useState(false);
  const [detectorSupported, setDetectorSupported] = useState(true);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(tr => tr.stop());
      streamRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    let alive = true;
    let intervalId = null;
    setError('');
    setManualCode('');

    const startCamera = async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          setError('⚠️ Camera API සහය නොදක්වයි. Manual ඇතුළත් කරන්න.');
          return;
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false
        });
        if (!alive) { stream.getTracks().forEach(tr => tr.stop()); return; }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }

        if ('BarcodeDetector' in window) {
          setDetectorSupported(true);
          setScanning(true);
          const detector = new window.BarcodeDetector({
            formats: ['ean_13', 'ean_8', 'code_128', 'code_39', 'code_93', 'upc_a', 'upc_e', 'qr_code', 'itf', 'codabar']
          });
          intervalId = setInterval(async () => {
            if (!alive || !videoRef.current || videoRef.current.readyState < 2) return;
            try {
              const codes = await detector.detect(videoRef.current);
              if (codes && codes.length > 0 && codes[0].rawValue) {
                alive = false;
                clearInterval(intervalId);
                stopCamera();
                onScan(codes[0].rawValue);
                onClose();
              }
            } catch (_) {}
          }, 280);
        } else {
          setDetectorSupported(false);
          setError('📷 Camera විවෘතයි — නමුත් මෙම device එකේ auto-detect නොමැත. Barcode එක කැමරාවට පෙන්වා, කියවූ අගය පහත manually ඇතුළත් කරන්න.');
        }
      } catch (err) {
        setError('⚠️ Camera ප්‍රවේශය ලබාගත නොහැක: ' + (err?.message || err));
      }
    };

    startCamera();
    return () => {
      alive = false;
      if (intervalId) clearInterval(intervalId);
      stopCamera();
      setScanning(false);
    };
  }, [isOpen, onClose, onScan, stopCamera]);

  if (!isOpen) return null;

  const submitManual = () => {
    const code = manualCode.trim();
    if (!code) return;
    stopCamera();
    onScan(code);
    onClose();
  };

  return (
    <div className="no-print" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 10010, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ background: 'white', borderRadius: 16, width: '100%', maxWidth: 420, overflow: 'hidden' }}>
        <div style={{ background: '#0f172a', color: 'white', padding: '12px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <b>📷 Barcode Scanner</b>
          <button onClick={() => { stopCamera(); onClose(); }} style={{ background: '#334155', border: 'none', color: 'white', borderRadius: '50%', width: 30, height: 30, cursor: 'pointer' }}>✕</button>
        </div>
        <div style={{ position: 'relative', background: 'black', minHeight: 240 }}>
          <video ref={videoRef} playsInline muted style={{ width: '100%', display: 'block', maxHeight: 320, objectFit: 'cover' }} />
          {scanning && (
            <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
              <div style={{ width: '70%', height: 100, border: '3px solid #22c55e', borderRadius: 10, boxShadow: '0 0 0 9999px rgba(0,0,0,0.35)' }} />
            </div>
          )}
        </div>
        <div style={{ padding: 14 }}>
          {error && <div style={{ fontSize: 12, color: '#92400e', background: '#fef3c7', padding: 8, borderRadius: 8, marginBottom: 10 }}>{error}</div>}
          {!detectorSupported && <div style={{ fontSize: 11, color: '#64748b', marginBottom: 8 }}>💡 Tip: USB/Bluetooth scanner එකකින් කියවූ විට කේතය ස්වයංක්‍රීයව ඇතුළත් වේ.</div>}
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              value={manualCode}
              onChange={e => setManualCode(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') submitManual(); }}
              placeholder="Barcode manually ඇතුළත් කරන්න..."
              autoFocus={!detectorSupported}
              style={{ flex: 1, padding: 12, borderRadius: 8, border: '2px solid #3b82f6', fontSize: 15, outline: 'none' }}
            />
            <button onClick={submitManual} style={{ padding: '12px 18px', background: '#3b82f6', color: 'white', border: 'none', borderRadius: 8, fontWeight: 'bold', cursor: 'pointer' }}>✔</button>
          </div>
        </div>
      </div>
    </div>
  );
};

// ════════════════════════════════════════════════════════════════════════
// ─── MAIN COMPONENT: POSInvoice ───
// ════════════════════════════════════════════════════════════════════════
export default function POSInvoice() {
  const router = useRouter();
  const { user } = useUserAuth();

  // ─── CORE STATES ───
  const [allItems, setAllItems] = useState([]);
  const [allCustomers, setAllCustomers] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [bankAccounts, setBankAccounts] = useState([]);
  const [safeInvoiceItems, setSafeInvoiceItems] = useState([]);

  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [customerSearch, setCustomerSearch] = useState('');
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);
  const [activeCustIdx, setActiveCustIdx] = useState(0);

  const [itemSearch, setItemSearch] = useState('');
  const [showItemDropdown, setShowItemDropdown] = useState(false);
  const [activeItemIdx, setActiveItemIdx] = useState(0);
  const [defaultPriceType, setDefaultPriceType] = useState('retail');

  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [selectedBankAccountId, setSelectedBankAccountId] = useState('');
  const [payAmount, setPayAmount] = useState(0);
  const [billDiscountPercent, setBillDiscountPercent] = useState(0);
  const [exchangeAmount, setExchangeAmount] = useState(0);
  const [invoiceRemark, setInvoiceRemark] = useState('');
  const [showRemarkInput, setShowRemarkInput] = useState(false);
  const [showProfit, setShowProfit] = useState(true);
  const [stockManagement, setStockManagement] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toastMsg, setToastMsg] = useState('');

  // Modals
  const [showScanner, setShowScanner] = useState(false);
  const [showNewCustomerModal, setShowNewCustomerModal] = useState(false);
  const [contactPickerAvailable, setContactPickerAvailable] = useState(false);
  const [popupImage, setPopupImage] = useState(null);
  const [newCustomer, setNewCustomer] = useState({ name: '', phone: '+94', address: '', creditLimit: 0, profilePicture: '' });

  // Quick Restock
  const [showQuickRestockModal, setShowQuickRestockModal] = useState(false);
  const [restockItem, setRestockItem] = useState(null);
  const [restockQty, setRestockQty] = useState(10);
  const [restockBuyingPrice, setRestockBuyingPrice] = useState(0);
  const [restockSellingPrice, setRestockSellingPrice] = useState(0);
  const [restockSupplierId, setRestockSupplierId] = useState('');
  const [restockPaymentMethod, setRestockPaymentMethod] = useState('cash');
  const [isRestocking, setIsRestocking] = useState(false);

  // Refs
  const customerSearchInputRef = useRef(null);
  const customerSearchContainerRef = useRef(null);
  const itemSearchInputRef = useRef(null);
  const payAmountInputRef = useRef(null);
  const saveBtnRef = useRef(null);
  const printBtnRef = useRef(null);
  const activeCustRef = useRef(null);
  const photoInputRef = useRef(null);

  const showToast = (msg) => { setToastMsg(msg); setTimeout(() => setToastMsg(''), 3500); };
  const onFocusSel = (e) => e.target.select();

  // ─── DATA LOADING (Dexie Hard Disk + Firestore Cloud) ───
  const loadInitialData = useCallback(async () => {
    try {
      await ensureDbOpen();
      const currentUid = user?.uid || 'offline_user';

      if (localDb.items) setAllItems((await localDb.items.toArray()) || []);
      if (localDb.customers) {
        const dc = await localDb.customers.toArray();
        setAllCustomers(dc.filter(c => !c.uid || c.uid === currentUid || c.uid === 'offline_user'));
      }
      if (localDb.suppliers) setSuppliers((await localDb.suppliers.toArray()) || []);
      if (localDb.bankAccounts) setBankAccounts((await localDb.bankAccounts.toArray()) || []);

      if (navigator.onLine && user?.uid) {
        getDocs(query(collection(db, 'items'), where('uid', '==', user.uid))).then(snap => {
          if (!snap.empty) {
            const remote = snap.docs.map(d => ({ ...d.data(), id: d.id, docId: d.id, synced: true }));
            localDb.items.bulkPut(remote);
            setAllItems(remote);
          }
        }).catch(() => {});
        getDocs(query(collection(db, 'customers'), where('uid', '==', user.uid))).then(snap => {
          if (!snap.empty) {
            const remote = snap.docs.map(d => ({ ...d.data(), id: d.id, customerId: d.id, synced: 1 }));
            localDb.customers.bulkPut(remote);
            setAllCustomers(remote);
          }
        }).catch(() => {});
      }
    } catch (err) {
      console.warn('Initial data load error:', err);
    }
  }, [user]);

  useEffect(() => {
    loadInitialData();
    if (typeof window !== 'undefined' && 'contacts' in navigator) setContactPickerAvailable(true);
  }, [loadInitialData]);

  // ─── KEYBOARD SHORTCUTS ───
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (showNewCustomerModal || showQuickRestockModal || showScanner) {
        if (e.key === 'Escape') { setShowNewCustomerModal(false); setShowQuickRestockModal(false); setShowScanner(false); }
        return;
      }
      if (e.key === 'F1') { e.preventDefault(); itemSearchInputRef.current?.focus(); }
      else if (e.key === 'F2') {
        e.preventDefault();
        if (selectedCustomer) { setSelectedCustomer(null); setTimeout(() => customerSearchInputRef.current?.focus(), 50); }
        else customerSearchInputRef.current?.focus();
      }
      else if (e.key === 'F3') { e.preventDefault(); setPaymentMethod('cash'); }
      else if (e.key === 'F4') { e.preventDefault(); payAmountInputRef.current?.focus(); }
      else if (e.key === 'F5') { e.preventDefault(); setPayAmount(finalNetAmount); showToast(`💵 සම්පූර්ණ ගෙවීම: Rs.${fmt(finalNetAmount)}`); }
      else if (e.key === 'F6') { e.preventDefault(); setShowScanner(true); }
      else if (e.key === 'F7') { e.preventDefault(); handleSaveInvoice('draft'); }
      else if (e.key === 'F8') { e.preventDefault(); handleSaveInvoice('save'); }
      else if (e.key === 'F9') { e.preventDefault(); handleSaveInvoice('link'); }
      else if (e.key === 'F10') { e.preventDefault(); handleSaveInvoice('print'); }
      else if (e.key === 'Escape') { setShowCustomerDropdown(false); setShowItemDropdown(false); }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  // ─── FILTERS ───
  const filteredCustomers = useMemo(() => {
    const s = customerSearch.trim().toLowerCase();
    if (!s) return allCustomers.slice(0, 30);
    return allCustomers.filter(c => (c.name || '').toLowerCase().includes(s) || (c.phone || '').includes(s)).slice(0, 40);
  }, [allCustomers, customerSearch]);

  const filteredItems = useMemo(() => {
    const s = itemSearch.trim().toLowerCase();
    if (!s) return allItems.slice(0, 25);
    return allItems.filter(i =>
      (i.name || i.itemName || '').toLowerCase().includes(s) ||
      (i.barcode || '').toLowerCase().includes(s) ||
      (i.itemCode || '').toLowerCase().includes(s)
    ).slice(0, 35);
  }, [allItems, itemSearch]);

  // ─── CART CALCULATIONS ───
  const subTotal = useMemo(() => safeInvoiceItems.reduce((acc, it) => acc + (R2(it.price) * R2(it.qty)), 0), [safeInvoiceItems]);
  const totalDiscount = useMemo(() => {
    const itemDisc = safeInvoiceItems.reduce((acc, it) => acc + (R2(it.discountAmount || 0) * R2(it.qty)), 0);
    return itemDisc + (subTotal * R2(billDiscountPercent)) / 100;
  }, [safeInvoiceItems, subTotal, billDiscountPercent]);
  const finalNetAmount = useMemo(() => Math.max(0, subTotal - totalDiscount - R2(exchangeAmount)), [subTotal, totalDiscount, exchangeAmount]);
  const balance = useMemo(() => R2(payAmount) - finalNetAmount, [payAmount, finalNetAmount]);
  const invoiceProfitVal = useMemo(() => {
    const totalCost = safeInvoiceItems.reduce((acc, it) => acc + (R2(it.cost) * R2(it.qty) * R2(it.packQty || 1)), 0);
    return finalNetAmount - totalCost;
  }, [safeInvoiceItems, finalNetAmount]);

  // ─── ADD ITEM TO CART (with batch FIFO + image + packs + location) ───
  const handleAddItemToCart = (item) => {
    const currentStock = getItemStock(item);
    if (stockManagement && currentStock <= 0) {
      openQuickRestockModal(item);
      return;
    }

    const batches = getBatches(item);
    const fifoBatch = batches.length ? pickFifoBatch(batches) : null;

    setSafeInvoiceItems(prev => {
      const existIdx = prev.findIndex(x => x.itemId === item.id && x.priceType === defaultPriceType && x.packQty === 1 && (x.batchNo || '') === (fifoBatch?.batchNo || ''));
      if (existIdx >= 0) {
        const updated = [...prev];
        const newQty = updated[existIdx].qty + 1;
        if (stockManagement && newQty * (updated[existIdx].packQty || 1) > currentStock) {
          showToast(`⚠️ තොග සීමාව ඉක්මවා ඇත! ඉතිරි: ${currentStock}`);
        }
        updated[existIdx] = { ...updated[existIdx], qty: newQty };
        return updated;
      }
      return [...prev, {
        lineId: `ln_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
        itemId: item.id,
        name: item.name || item.itemName || 'Item',
        barcode: item.barcode || '',
        image: getItemImg(item),
        location: getItemLocation(item),
        priceType: defaultPriceType,
        price: getBasePrice(item, defaultPriceType),
        cost: getItemCost(item),
        qty: 1,
        unit: 'unit',
        packQty: 1,
        packs: getPacks(item),
        batches: batches,
        batchNo: fifoBatch?.batchNo || '',
        expiryDate: fifoBatch?.expiryDate || '',
        warranty: '',
        showWarranty: false,
        discountAmount: 0,
        maxStock: currentStock,
        rawItem: {
          wholesaleYourPrice: item.wholesaleYourPrice, wholesalePrice: item.wholesalePrice,
          looseYourPrice: item.looseYourPrice, loosePrice: item.loosePrice,
          retailYourPrice: item.retailYourPrice, sellingPriceRetail: item.sellingPriceRetail,
          retailPrice: item.retailPrice, price: item.price
        }
      }];
    });

    setItemSearch('');
    setShowItemDropdown(false);
  };

  // Hardware scanner / Enter → exact barcode match
  const handleItemSearchKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const s = itemSearch.trim().toLowerCase();
      if (!s) return;
      const exact = allItems.find(i =>
        (i.barcode || '').toLowerCase() === s || (i.itemCode || '').toLowerCase() === s
      );
      if (exact) handleAddItemToCart(exact);
      else if (filteredItems.length === 1) handleAddItemToCart(filteredItems[0]);
    } else if (e.key === 'ArrowDown' && showItemDropdown) {
      e.preventDefault();
      setActiveItemIdx(p => (p + 1) % Math.max(1, filteredItems.length));
    } else if (e.key === 'ArrowUp' && showItemDropdown) {
      e.preventDefault();
      setActiveItemIdx(p => (p - 1 + filteredItems.length) % Math.max(1, filteredItems.length));
    }
  };

  // Camera scan result
  const handleScanResult = (code) => {
    const s = String(code).trim().toLowerCase();
    const found = allItems.find(i =>
      (i.barcode || '').toLowerCase() === s || (i.itemCode || '').toLowerCase() === s
    );
    if (found) {
      handleAddItemToCart(found);
      showToast(`✅ ${found.name || found.itemName} එකතු විය!`);
    } else {
      setItemSearch(code);
      setShowItemDropdown(true);
      showToast(`⚠️ Barcode "${code}" සොයාගත නොහැක — ලැයිස්තුවෙන් තෝරන්න`);
    }
  };

  // ─── CART LINE UPDATERS ───
  const updateLine = (lineId, patch) => {
    setSafeInvoiceItems(prev => prev.map(l => {
      if (l.lineId !== lineId) return l;
      const merged = { ...l, ...patch };
      return merged;
    }));
  };

  const changeLineQty = (lineId, qty) => {
    const q = Math.max(1, R2(qty));
    setSafeInvoiceItems(prev => prev.map(l => {
      if (l.lineId !== lineId) return l;
      if (stockManagement && l.maxStock != null && q * (l.packQty || 1) > l.maxStock) {
        showToast(`⚠️ තොග සීමාව ඉක්මවා ඇත! ඉතිරි: ${l.maxStock}`);
      }
      return { ...l, qty: q };
    }));
  };

  const changeLinePriceType = (lineId, type) => {
    setSafeInvoiceItems(prev => prev.map(l => {
      if (l.lineId !== lineId) return l;
      const base = getBasePrice(l.rawItem || l, type);
      const price = l.packQty > 1 ? R2(base * l.packQty) : base;
      return { ...l, priceType: type, price };
    }));
  };

  const changeLineUnit = (lineId, packName) => {
    setSafeInvoiceItems(prev => prev.map(l => {
      if (l.lineId !== lineId) return l;
      if (packName === 'unit') {
        return { ...l, unit: 'unit', packQty: 1, price: getBasePrice(l.rawItem || l, l.priceType) };
      }
      const pack = (l.packs || []).find(p => p.name === packName);
      if (!pack) return l;
      const base = getBasePrice(l.rawItem || l, l.priceType);
      const price = pack.price > 0 ? pack.price : R2(base * pack.qty);
      return { ...l, unit: pack.name, packQty: pack.qty, price };
    }));
  };

  const changeLineBatch = (lineId, batchNo) => {
    setSafeInvoiceItems(prev => prev.map(l => {
      if (l.lineId !== lineId) return l;
      const batch = (l.batches || []).find(b => b.batchNo === batchNo);
      return {
        ...l,
        batchNo,
        expiryDate: batch?.expiryDate || '',
        maxStock: batch ? batch.stock : l.maxStock,
        cost: batch?.buyingPrice > 0 ? batch.buyingPrice : l.cost
      };
    }));
  };

  const removeCartItem = (lineId) => setSafeInvoiceItems(prev => prev.filter(l => l.lineId !== lineId));

  // ─── QUICK RESTOCK ───
  const openQuickRestockModal = (item) => {
    setRestockItem(item);
    setRestockQty(10);
    setRestockBuyingPrice(getItemCost(item));
    setRestockSellingPrice(getBasePrice(item, 'retail'));
    setRestockSupplierId('');
    setRestockPaymentMethod('cash');
    setShowQuickRestockModal(true);
    setShowItemDropdown(false);
  };

  const handleSaveQuickRestock = async (andAddToCart = true) => {
    if (!restockItem) return;
    const addQty = R2(restockQty);
    if (addQty <= 0) { alert('කරුණාකර නිවැරදි තොග ප්‍රමාණයක් ඇතුළත් කරන්න!'); return; }

    setIsRestocking(true);
    try {
      await ensureDbOpen();
      const currentUid = user?.uid || 'offline_user';
      const currentUserEmail = user?.email || 'admin@pos.local';
      const nowIso = new Date().toISOString();
      const purId = `pur_quick_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      const newStock = getItemStock(restockItem) + addQty;
      const totalCost = addQty * R2(restockBuyingPrice);

      await localDb.items.update(restockItem.id, {
        stock: newStock, currentStock: newStock,
        buyingPrice: R2(restockBuyingPrice), buyingNetPrice: R2(restockBuyingPrice),
        sellingPriceRetail: R2(restockSellingPrice), retailPrice: R2(restockSellingPrice),
        synced: false, updatedAt: nowIso
      });

      const purchaseDoc = {
        id: purId, docId: purId, uid: currentUid, type: 'purchase', date: localISODate(),
        supplierId: restockSupplierId || 'cash_supplier',
        supplierName: suppliers.find(s => s.id === restockSupplierId)?.name || 'Quick Direct Purchase',
        items: [{ itemId: restockItem.id, name: restockItem.name || restockItem.itemName, qty: addQty, buyingPrice: R2(restockBuyingPrice), buyingNetPrice: R2(restockBuyingPrice), retailPrice: R2(restockSellingPrice), totalCost }],
        totalAmount: totalCost,
        paidAmount: restockPaymentMethod === 'cash' ? totalCost : 0,
        balanceAmount: restockPaymentMethod === 'cash' ? 0 : totalCost,
        paymentMethod: restockPaymentMethod, notes: 'POS Quick Restock',
        createdAt: nowIso, updatedAt: nowIso, createdBy: currentUserEmail, synced: false
      };
      if (localDb.purchases) await localDb.purchases.put(purchaseDoc);

      if (restockPaymentMethod === 'credit' && restockSupplierId && localDb.suppliers) {
        const sup = await localDb.suppliers.get(restockSupplierId);
        if (sup) {
          const sb = R2(sup.currentBalance ?? sup.balance ?? 0) + totalCost;
          await localDb.suppliers.update(sup.id, { currentBalance: sb, balance: sb, synced: false, updatedAt: nowIso });
        }
      }

      if (navigator.onLine && currentUid !== 'offline_user') {
        (async () => {
          try {
            const batch = writeBatch(db);
            batch.set(doc(db, 'items', String(restockItem.id)), {
              stock: increment(addQty), currentStock: increment(addQty),
              buyingPrice: R2(restockBuyingPrice), buyingNetPrice: R2(restockBuyingPrice),
              sellingPriceRetail: R2(restockSellingPrice), retailPrice: R2(restockSellingPrice),
              syncedAt: serverTimestamp()
            }, { merge: true });
            batch.set(doc(db, 'purchases', purId), { ...purchaseDoc, synced: true, serverCreatedAt: serverTimestamp() });
            if (restockPaymentMethod === 'credit' && restockSupplierId) {
              batch.set(doc(db, 'suppliers', String(restockSupplierId)), {
                currentBalance: increment(totalCost), balance: increment(totalCost), syncedAt: serverTimestamp()
              }, { merge: true });
            }
            await batch.commit();
            await localDb.items.update(restockItem.id, { synced: true });
            if (localDb.purchases) await localDb.purchases.update(purId, { synced: true });
          } catch (e) { console.warn('Restock cloud sync deferred:', e); }
        })();
      }

      const updatedItem = { ...restockItem, stock: newStock, currentStock: newStock, buyingPrice: R2(restockBuyingPrice), sellingPriceRetail: R2(restockSellingPrice) };
      setAllItems(prev => prev.map(it => it.id === restockItem.id ? updatedItem : it));
      showToast(`📦 තොග එකතු විය! නව තොගය: ${newStock}`);
      setShowQuickRestockModal(false);
      if (andAddToCart) handleAddItemToCart(updatedItem);
    } catch (err) {
      alert('තොග එකතු කිරීමේදී දෝෂයක්: ' + err.message);
    } finally {
      setIsRestocking(false);
    }
  };

  // ─── CUSTOMER CREATION (Dual Save) ───
  const handleShowNewCustomerWithPreFill = (text) => {
    const isNum = /^[\d+\-\s]+$/.test(text);
    setNewCustomer({ name: isNum ? '' : text, phone: isNum ? text : '+94', address: '', creditLimit: 0, profilePicture: '' });
    setShowCustomerDropdown(false);
    setShowNewCustomerModal(true);
  };

  const handlePickContact = async () => {
    if (!('contacts' in navigator)) return;
    try {
      const contacts = await navigator.contacts.select(['name', 'tel'], { multiple: false });
      if (contacts?.[0]) {
        setNewCustomer(p => ({ ...p, name: contacts[0].name?.[0] || p.name, phone: contacts[0].tel?.[0] || p.phone }));
      }
    } catch (_) {}
  };

  const handlePhotoCapture = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const b64 = await compressImage(file);
      setNewCustomer(p => ({ ...p, profilePicture: b64 }));
    } catch (_) {}
  };

  const handleCreateCustomer = async () => {
    const custName = (newCustomer.name || '').trim();
    const custPhone = (newCustomer.phone || '').trim();
    if (!custName || !custPhone || custPhone === '+94') {
      return alert('කරුණාකර නම සහ දුරකථන අංකය ඇතුළත් කරන්න!');
    }
    setSaving(true);
    try {
      await ensureDbOpen();
      const currentUid = user?.uid || 'offline_user';
      const custId = doc(collection(db, 'customers')).id;
      const nowIso = new Date().toISOString();
      const cd = {
        id: custId, customerId: custId, uid: currentUid,
        name: custName, phone: custPhone,
        address: (newCustomer.address || '').trim(),
        creditLimit: R2(newCustomer.creditLimit),
        currentBalance: 0, balance: 0, advanceBalance: 0, excessAmount: 0,
        profilePicture: newCustomer.profilePicture || '',
        synced: 0, _synced: false, createdAt: nowIso, updatedAt: nowIso
      };
      setSelectedCustomer(cd);
      setAllCustomers(prev => [cd, ...prev.filter(c => c.id !== custId)]);
      setShowNewCustomerModal(false);
      setNewCustomer({ name: '', phone: '+94', address: '', creditLimit: 0, profilePicture: '' });
      showToast(t.customerCreated);
      if (localDb?.customers) await localDb.customers.put(cd);
      (async () => {
        try {
          if (user?.uid && navigator.onLine) {
            await setDoc(doc(db, 'customers', custId), { ...cd, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }, { merge: true });
            if (localDb?.customers) await localDb.customers.update(custId, { synced: 1, _synced: true });
          }
        } catch (e) { console.warn('Cloud customer sync deferred:', e); }
      })();
    } catch (err) {
      alert('දෝෂයක්: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  const openCustomerDetail = (id, e) => {
    if (e) e.stopPropagation();
    router.push(`/customers/view?id=${encodeURIComponent(id)}`);
  };

  // ─── SAVE INVOICE (Batch-aware stock deduction + Dual Save) ───
  const handleSaveInvoice = async (mode = 'save') => {
    if (!safeInvoiceItems.length) { alert('කරුණාකර භාණ්ඩයක් බිල්පතට ඇතුළත් කරන්න!'); return; }
    setSaving(true);
    try {
      await ensureDbOpen();
      const currentUid = user?.uid || 'offline_user';
      const currentUserEmail = user?.email || 'admin@pos.local';
      const nowIso = new Date().toISOString();
      const invId = `inv_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      const netPay = R2(payAmount);
      const isDraft = mode === 'draft';

      const cleanLines = safeInvoiceItems.map(l => ({
        itemId: l.itemId, name: l.name, barcode: l.barcode, image: l.image,
        priceType: l.priceType, price: R2(l.price), cost: R2(l.cost),
        qty: R2(l.qty), unit: l.unit, packQty: R2(l.packQty || 1),
        totalUnits: R2(l.qty) * R2(l.packQty || 1),
        batchNo: l.batchNo || '', expiryDate: l.expiryDate || '',
        warranty: l.warranty || '', location: l.location || '',
        discountAmount: R2(l.discountAmount || 0),
        total: R2(l.price) * R2(l.qty)
      }));

      const invoiceData = {
        id: invId, docId: invId, uid: currentUid,
        invoiceNumber: `INV-${Date.now().toString().slice(-6)}`,
        date: localISODate(), time: new Date().toLocaleTimeString(),
        customerId: selectedCustomer?.id || 'cash_customer',
        customerName: selectedCustomer?.name || 'Cash Customer',
        customerPhone: selectedCustomer?.phone || '',
        items: cleanLines,
        subTotal, discountTotal: totalDiscount, exchangeAmount: R2(exchangeAmount),
        netAmount: finalNetAmount, paidAmount: netPay, balance,
        paymentMethod, bankAccountId: selectedBankAccountId || '',
        notes: invoiceRemark || '', status: isDraft ? 'draft' : 'completed',
        profit: invoiceProfitVal,
        createdAt: nowIso, updatedAt: nowIso, createdBy: currentUserEmail, synced: false
      };

      if (localDb.invoices) await localDb.invoices.put(invoiceData);

      // Batch + Pack aware stock deduction
      if (!isDraft && stockManagement) {
        for (const line of cleanLines) {
          const localItem = await localDb.items.get(line.itemId);
          if (!localItem) continue;
          const deduct = line.totalUnits;
          const newStock = getItemStock(localItem) - deduct;
          const updateFields = { stock: newStock, currentStock: newStock, updatedAt: nowIso, synced: false };
          if (line.batchNo && Array.isArray(localItem.batches)) {
            updateFields.batches = localItem.batches.map(b =>
              (b.batchNo || b.batch) === line.batchNo
                ? { ...b, stock: R2(b.stock ?? b.qty ?? 0) - deduct }
                : b
            );
          }
          await localDb.items.update(localItem.id, updateFields);
        }
      }

      // Customer credit update
      if (!isDraft && selectedCustomer && isPersistedCustomer(selectedCustomer) && balance < 0) {
        const debt = Math.abs(balance);
        const nb = R2(selectedCustomer.currentBalance ?? selectedCustomer.balance ?? 0) + debt;
        await localDb.customers.update(selectedCustomer.id, { currentBalance: nb, balance: nb, updatedAt: nowIso, synced: 0 });
      }

      // Cloud sync (background)
      if (navigator.onLine && currentUid !== 'offline_user') {
        (async () => {
          try {
            const batch = writeBatch(db);
            batch.set(doc(db, 'invoices', invId), { ...invoiceData, synced: true, serverCreatedAt: serverTimestamp() });
            if (!isDraft && stockManagement) {
              for (const line of cleanLines) {
                batch.set(doc(db, 'items', String(line.itemId)), {
                  stock: increment(-line.totalUnits), currentStock: increment(-line.totalUnits), syncedAt: serverTimestamp()
                }, { merge: true });
              }
            }
            if (!isDraft && selectedCustomer && isPersistedCustomer(selectedCustomer) && balance < 0) {
              batch.set(doc(db, 'customers', String(selectedCustomer.id)), {
                currentBalance: increment(Math.abs(balance)), balance: increment(Math.abs(balance)), syncedAt: serverTimestamp()
              }, { merge: true });
            }
            await batch.commit();
            if (localDb.invoices) await localDb.invoices.update(invId, { synced: true });
          } catch (e) { console.warn('Invoice cloud sync deferred:', e); }
        })();
      }

      showToast('✅ බිල්පත සාර්ථකව සුරැකිණි!');
      if (mode === 'print') window.print();
      else if (mode === 'link' && selectedCustomer?.phone) {
        const cleanPhone = selectedCustomer.phone.replace(/[^0-9]/g, '');
        const msg = encodeURIComponent(`ගරු ${selectedCustomer.name},\nඔබගේ බිල්පත #${invoiceData.invoiceNumber} සාර්ථකයි.\nමුදල: Rs.${fmt(finalNetAmount)}\nස්තූතියි!`);
        window.open(`https://wa.me/${cleanPhone}?text=${msg}`, '_blank');
      }

      setSafeInvoiceItems([]);
      setSelectedCustomer(null);
      setPayAmount(0);
      setBillDiscountPercent(0);
      setExchangeAmount(0);
      setInvoiceRemark('');
      setShowRemarkInput(false);
      loadInitialData();
    } catch (err) {
      alert('බිල්පත සුරැකීමේදී දෝෂයක්: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleCustSearchKeyDown = (e) => {
    if (!showCustomerDropdown) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActiveCustIdx(p => (p + 1) % Math.max(1, filteredCustomers.length)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActiveCustIdx(p => (p - 1 + filteredCustomers.length) % Math.max(1, filteredCustomers.length)); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (filteredCustomers[activeCustIdx]) { setSelectedCustomer(filteredCustomers[activeCustIdx]); setShowCustomerDropdown(false); setCustomerSearch(''); }
      else if (customerSearch.trim()) handleShowNewCustomerWithPreFill(customerSearch.trim());
    }
  };

  // ════════════════════════════════════════════════════════════════════════
  // ─── RENDER ───
  // ════════════════════════════════════════════════════════════════════════
  return (
    <div style={{ maxWidth: 1380, margin: '0 auto', padding: '12px 16px', fontFamily: 'system-ui, -apple-system, sans-serif' }}>

      {toastMsg && (
        <div style={{ position: 'fixed', bottom: 25, right: 25, zIndex: 100000, background: '#0f172a', color: 'white', padding: '12px 24px', borderRadius: 10, boxShadow: '0 10px 25px rgba(0,0,0,0.3)', fontWeight: 'bold', fontSize: 14 }}>
          {toastMsg}
        </div>
      )}

      {/* HEADER */}
      <div className="no-print" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, background: 'white', padding: '10px 16px', borderRadius: 10, boxShadow: '0 1px 3px rgba(0,0,0,0.08)', flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <h2 style={{ margin: 0, fontSize: 18, color: '#1e293b' }}>🛒 POS Billing Terminal</h2>
          <span style={{ fontSize: 11, background: '#eff6ff', color: '#2563eb', padding: '3px 8px', borderRadius: 6, fontWeight: 'bold' }}>
            {navigator.onLine ? '🟢 Online' : '🟠 Offline'}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          {/* DEFAULT PRICE TYPE */}
          <div style={{ display: 'flex', gap: 3, background: '#f1f5f9', padding: 3, borderRadius: 8 }}>
            {[['retail', '🏪 Retail'], ['wholesale', '🏭 Wholesale'], ['loose', '📦 Loose']].map(([v, l]) => (
              <button key={v} type="button" onClick={() => setDefaultPriceType(v)}
                style={{ padding: '5px 10px', fontSize: 11, fontWeight: 'bold', borderRadius: 6, border: 'none', cursor: 'pointer', background: defaultPriceType === v ? '#2563eb' : 'transparent', color: defaultPriceType === v ? 'white' : '#64748b' }}>
                {l}
              </button>
            ))}
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 'bold', color: '#475569', cursor: 'pointer' }}>
            <input type="checkbox" checked={stockManagement} onChange={e => setStockManagement(e.target.checked)} />
            තොග පාලනය
          </label>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr', gap: 16 }}>

        {/* ═══════ LEFT: ITEM SEARCH + CART ═══════ */}
        <div>
          {/* ITEM SEARCH + SCANNER */}
          <div className="no-print" style={{ position: 'relative', marginBottom: 12 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <div style={{ position: 'relative', flex: 1 }}>
                <input
                  ref={itemSearchInputRef}
                  value={itemSearch}
                  onChange={e => { setItemSearch(e.target.value); setShowItemDropdown(true); setActiveItemIdx(0); }}
                  onFocus={() => setShowItemDropdown(true)}
                  onKeyDown={handleItemSearchKeyDown}
                  placeholder={`${t.itemsSearch} [F1]`}
                  style={{ width: '100%', padding: 14, paddingRight: 45, borderRadius: 10, border: '2px solid #3b82f6', fontSize: 16, boxSizing: 'border-box', outline: 'none' }}
                />
                <span style={{ position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)', fontSize: 11, color: '#64748b', fontWeight: 800, background: '#f1f5f9', padding: '3px 6px', borderRadius: 4 }}>F1</span>
              </div>
              {/* 📷 CAMERA SCANNER BUTTON */}
              <button
                type="button"
                onClick={() => setShowScanner(true)}
                title="Camera Barcode Scanner [F6]"
                style={{ padding: '0 16px', background: 'linear-gradient(135deg,#f59e0b,#d97706)', color: 'white', border: 'none', borderRadius: 10, fontSize: 20, cursor: 'pointer', fontWeight: 'bold' }}
              >
                📷
              </button>
            </div>

            {/* ITEM DROPDOWN (with images, location, batches) */}
            {showItemDropdown && (
              <div style={{ position: 'absolute', top: '105%', left: 0, right: 0, zIndex: 9000, background: 'white', borderRadius: 10, border: '1px solid #cbd5e1', boxShadow: '0 10px 25px rgba(0,0,0,0.15)', maxHeight: 360, overflowY: 'auto' }}>
                <div style={{ padding: '8px 12px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#64748b', fontWeight: 'bold' }}>
                  <span>📦 {filteredItems.length} Items</span>
                  <button onClick={() => setShowItemDropdown(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94a3b8' }}>✕</button>
                </div>
                {filteredItems.map((item, idx) => {
                  const stock = getItemStock(item);
                  const isOut = stock <= 0;
                  const price = getBasePrice(item, defaultPriceType);
                  const loc = getItemLocation(item);
                  const batches = getBatches(item);
                  const packs = getPacks(item);
                  return (
                    <div key={item.id} onClick={() => handleAddItemToCart(item)}
                      style={{ padding: '8px 12px', borderBottom: '1px solid #f1f5f9', display: 'flex', gap: 10, alignItems: 'center', cursor: 'pointer', background: idx === activeItemIdx ? '#eff6ff' : 'white' }}>
                      {/* IMAGE */}
                      <img src={getItemImg(item)} alt="" onError={e => onImgErr(e, 'item')}
                        style={{ width: 46, height: 46, borderRadius: 8, objectFit: 'cover', border: '1px solid #e2e8f0', flexShrink: 0 }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: 14, color: '#1e293b', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {item.name || item.itemName}
                        </div>
                        <div style={{ fontSize: 11, color: '#64748b', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <span>Rs.{fmt(price)}</span>
                          {/* 📍 LOCATION / RACK */}
                          {loc && <span style={{ color: '#7c3aed', fontWeight: 700 }}>📍 {loc}</span>}
                          {/* 📦 PACKS */}
                          {packs.length > 0 && <span style={{ color: '#0891b2' }}>📦 {packs.map(p => p.name).join('/')}</span>}
                          {/* 🏷️ BATCHES */}
                          {batches.length > 0 && <span style={{ color: '#d97706' }}>🏷️ Batches: {batches.length}</span>}
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        <span style={{ fontSize: 11, fontWeight: 800, padding: '3px 8px', borderRadius: 6, background: isOut ? '#fef2f2' : '#f0fdf4', color: isOut ? '#dc2626' : '#16a34a' }}>
                          {stock}
                        </span>
                        {isOut && (
                          <button type="button" onClick={(e) => { e.stopPropagation(); openQuickRestockModal(item); }}
                            style={{ background: '#2563eb', color: 'white', border: 'none', padding: '4px 8px', borderRadius: 6, fontSize: 11, fontWeight: 'bold', cursor: 'pointer' }}>
                            ➕
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
                {itemSearch.trim() && !filteredItems.length && (
                  <div style={{ padding: 16, textAlign: 'center', color: '#dc2626', fontSize: 13, fontWeight: 'bold' }}>⚠️ &quot;{itemSearch}&quot; — {t.noResults}</div>
                )}
              </div>
            )}
          </div>

          {/* ─── CART (Card-based lines with all options) ─── */}
          <div style={{ background: 'white', borderRadius: 10, padding: 12, boxShadow: '0 1px 3px rgba(0,0,0,0.08)' }}>
            {!safeInvoiceItems.length ? (
              <div style={{ textAlign: 'center', padding: 40, color: '#94a3b8' }}>🛒 බිල්පත හිස්. භාණ්ඩයක් තෝරන්න [F1] හෝ Scan කරන්න [F6].</div>
            ) : (
              safeInvoiceItems.map((l, idx) => {
                const expBadge = getExpiryBadge(l.expiryDate);
                return (
                  <div key={l.lineId} style={{ borderBottom: '1px solid #f1f5f9', padding: '10px 4px' }}>
                    {/* Row 1: Image + Name + Total + Remove */}
                    <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                      <img src={l.image || DAI} alt="" onError={e => onImgErr(e, 'item')}
                        onClick={() => { if (l.image && l.image !== DAI) setPopupImage(l.image); }}
                        style={{ width: 50, height: 50, borderRadius: 8, objectFit: 'cover', border: '1px solid #e2e8f0', cursor: 'pointer', flexShrink: 0 }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: 14, color: '#0f172a' }}>{idx + 1}. {l.name}</div>
                        <div style={{ fontSize: 11, color: '#64748b', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          {l.barcode && <span>{l.barcode}</span>}
                          {l.location && <span style={{ color: '#7c3aed', fontWeight: 700 }}>📍 {l.location}</span>}
                          {l.batchNo && <span style={{ color: '#d97706', fontWeight: 700 }}>🏷️ {l.batchNo}</span>}
                          {expBadge && <span style={{ background: expBadge.bg, color: expBadge.color, padding: '1px 5px', borderRadius: 4, fontWeight: 700 }}>{expBadge.label}</span>}
                          {l.warranty && <span style={{ color: '#0891b2', fontWeight: 700 }}>🔒 {l.warranty}</span>}
                        </div>
                      </div>
                      <div style={{ textAlign: 'right', flexShrink: 0 }}>
                        <div style={{ fontWeight: 900, fontSize: 16, color: '#1e40af' }}>{fmt(l.price * l.qty)}</div>
                        <div style={{ fontSize: 10, color: '#94a3b8' }}>@{fmt(l.price)}</div>
                      </div>
                      <button onClick={() => removeCartItem(l.lineId)} style={{ background: 'none', border: 'none', color: '#ef4444', fontSize: 18, cursor: 'pointer', flexShrink: 0 }}>✕</button>
                    </div>

                    {/* Row 2: Price Type + Unit + Batch + Qty + Warranty */}
                    <div className="no-print" style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                      {/* RETAIL / WHOLESALE / LOOSE */}
                      <div style={{ display: 'flex', gap: 2, background: '#f1f5f9', padding: 2, borderRadius: 6 }}>
                        {[['retail', 'R'], ['wholesale', 'W'], ['loose', 'L']].map(([v, lbl]) => (
                          <button key={v} type="button" onClick={() => changeLinePriceType(l.lineId, v)}
                            title={v}
                            style={{ padding: '3px 8px', fontSize: 10, fontWeight: 900, borderRadius: 4, border: 'none', cursor: 'pointer',
                              background: l.priceType === v ? (v === 'retail' ? '#2563eb' : v === 'wholesale' ? '#7c3aed' : '#ea580c') : 'transparent',
                              color: l.priceType === v ? 'white' : '#64748b' }}>
                            {lbl}
                          </button>
                        ))}
                      </div>

                      {/* PACK / UNIT */}
                      {(l.packs || []).length > 0 && (
                        <select value={l.unit} onChange={e => changeLineUnit(l.lineId, e.target.value)}
                          style={{ fontSize: 11, padding: '4px 6px', borderRadius: 6, border: '1px solid #cbd5e1', fontWeight: 700, color: '#0891b2' }}>
                          <option value="unit">Unit ×1</option>
                          {l.packs.map(p => <option key={p.name} value={p.name}>📦 {p.name} ×{p.qty}</option>)}
                        </select>
                      )}

                      {/* BATCH SELECT */}
                      {(l.batches || []).length > 0 && (
                        <select value={l.batchNo} onChange={e => changeLineBatch(l.lineId, e.target.value)}
                          style={{ fontSize: 11, padding: '4px 6px', borderRadius: 6, border: '1px solid #fcd34d', fontWeight: 700, color: '#92400e', background: '#fffbeb', maxWidth: 150 }}>
                          <option value="">🏷️ Batch...</option>
                          {l.batches.map(b => <option key={b.batchNo} value={b.batchNo}>{b.batchNo} ({b.stock}){b.expiryDate ? ` ${b.expiryDate}` : ''}</option>)}
                        </select>
                      )}

                      {/* QTY STEPPER */}
                      <div style={{ display: 'inline-flex', alignItems: 'center', border: '1px solid #cbd5e1', borderRadius: 6, overflow: 'hidden' }}>
                        <button onClick={() => changeLineQty(l.lineId, l.qty - 1)} style={{ padding: '3px 10px', border: 'none', background: '#f1f5f9', cursor: 'pointer', fontWeight: 'bold' }}>−</button>
                        <input type="number" value={l.qty} onChange={e => changeLineQty(l.lineId, e.target.value)} onFocus={onFocusSel}
                          style={{ width: 46, textAlign: 'center', border: 'none', fontWeight: 'bold', outline: 'none', fontSize: 13 }} />
                        <button onClick={() => changeLineQty(l.lineId, l.qty + 1)} style={{ padding: '3px 10px', border: 'none', background: '#f1f5f9', cursor: 'pointer', fontWeight: 'bold' }}>+</button>
                      </div>

                      {/* WARRANTY TOGGLE */}
                      <button type="button" onClick={() => updateLine(l.lineId, { showWarranty: !l.showWarranty })}
                        style={{ fontSize: 10, padding: '4px 8px', borderRadius: 6, border: l.warranty ? '1px solid #0891b2' : '1px solid #cbd5e1', background: l.warranty ? '#ecfeff' : 'white', color: l.warranty ? '#0891b2' : '#64748b', fontWeight: 700, cursor: 'pointer' }}>
                        🔒 වගකීම
                      </button>
                    </div>

                    {/* Row 3: Warranty Input */}
                    {l.showWarranty && (
                      <div className="no-print" style={{ marginTop: 6 }}>
                        <input value={l.warranty} onChange={e => updateLine(l.lineId, { warranty: e.target.value })}
                          placeholder="🔒 වගකීම (උදා: 1 Year / 6 Months / No Warranty)"
                          style={{ width: '100%', padding: 8, borderRadius: 6, border: '1px solid #67e8f9', background: '#ecfeff', fontSize: 12, boxSizing: 'border-box', outline: 'none' }} />
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* ═══════ RIGHT: CUSTOMER + TOTALS + PAYMENT ═══════ */}
        <div>
          {/* CUSTOMER SECTION */}
          <div className="no-print" style={{ background: 'white', padding: 12, borderRadius: 10, marginBottom: 15, boxShadow: '0 1px 3px rgba(0,0,0,0.08)' }}>
            <div style={{ fontSize: 14, fontWeight: 'bold', color: '#64748b', marginBottom: 5 }}>
              {t.customer} <span style={{ fontSize: 10, background: '#e2e8f0', padding: '2px 5px', borderRadius: 4 }}>F2</span>
            </div>
            {selectedCustomer ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <img src={getCustImg(selectedCustomer)} alt="" onError={e => onImgErr(e, 'a')}
                  onClick={() => { const img = getCustImg(selectedCustomer); if (img !== DA) setPopupImage(img); }}
                  style={{ width: 56, height: 56, borderRadius: '50%', objectFit: 'cover', border: '3px solid #3b82f6', cursor: 'pointer', flexShrink: 0 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <div onClick={(e) => isPersistedCustomer(selectedCustomer) && openCustomerDetail(selectedCustomer.id, e)}
                      style={{ fontWeight: 'bold', fontSize: 16, color: isPersistedCustomer(selectedCustomer) ? '#2563eb' : '#0f172a', cursor: isPersistedCustomer(selectedCustomer) ? 'pointer' : 'default' }}>
                      {selectedCustomer.name} {isPersistedCustomer(selectedCustomer) && <span style={{ fontSize: 12 }}>↗</span>}
                    </div>
                    {isPersistedCustomer(selectedCustomer) && (
                      <button type="button" onClick={(e) => openCustomerDetail(selectedCustomer.id, e)}
                        style={{ background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '1px 7px', borderRadius: 4, fontSize: 11, fontWeight: 800, cursor: 'pointer' }}>
                        👤 විස්තර ↗
                      </button>
                    )}
                  </div>
                  {selectedCustomer.phone && <div style={{ fontSize: 13, color: '#64748b' }}>📞 {selectedCustomer.phone}</div>}
                  {selectedCustomer.currentBalance != null && (
                    <div style={{ fontSize: 12, marginTop: 2 }}>
                      {(() => { const st = getBalSt(selectedCustomer.currentBalance); return <span style={{ color: st.color, fontWeight: 'bold' }}>{st.icon} {st.text}</span>; })()}
                    </div>
                  )}
                </div>
                <button onClick={() => setSelectedCustomer(null)}
                  style={{ background: '#fee2e2', color: '#dc2626', border: 'none', padding: '6px 12px', borderRadius: 6, cursor: 'pointer', fontWeight: 'bold', fontSize: 12, flexShrink: 0 }}>
                  {t.changeCustomer}
                </button>
              </div>
            ) : (
              <div ref={customerSearchContainerRef} style={{ position: 'relative' }}>
                <input ref={customerSearchInputRef} placeholder={`${t.searchCustomer} [F2]`} value={customerSearch}
                  onChange={e => { setCustomerSearch(e.target.value); setShowCustomerDropdown(true); setActiveCustIdx(0); }}
                  onFocus={() => setShowCustomerDropdown(true)} onKeyDown={handleCustSearchKeyDown}
                  style={{ width: '100%', padding: 12, borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 15, boxSizing: 'border-box', outline: 'none' }} />
                {showCustomerDropdown && (
                  <div style={{ position: 'absolute', top: '105%', left: 0, right: 0, zIndex: 9000, background: 'white', borderRadius: 8, border: '1px solid #cbd5e1', boxShadow: '0 8px 20px rgba(0,0,0,0.12)', maxHeight: 280, overflowY: 'auto' }}>
                    <div style={{ padding: '8px 12px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#64748b', fontWeight: 'bold' }}>
                      <span>👤 {filteredCustomers.length} Customers</span>
                      <button onClick={() => setShowCustomerDropdown(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94a3b8' }}>✕</button>
                    </div>
                    {customerSearch.trim().length > 0 && (
                      <div onClick={() => handleShowNewCustomerWithPreFill(customerSearch)}
                        style={{ padding: '10px 14px', background: '#eff6ff', fontWeight: 'bold', color: '#2563eb', borderBottom: '2px solid #bfdbfe', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}>
                        ➕ &quot;{customerSearch.trim()}&quot; {t.addAsNew}
                      </div>
                    )}
                    {filteredCustomers.map((c, idx) => {
                      const st = getBalSt(c.currentBalance);
                      return (
                        <div key={c.id} onClick={() => { setSelectedCustomer(c); setShowCustomerDropdown(false); setCustomerSearch(''); }}
                          style={{ padding: '10px 14px', borderBottom: '1px solid #f1f5f9', display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', background: idx === activeCustIdx ? '#dbeafe' : 'white' }}>
                          <img src={getCustImg(c)} alt="" onError={e => onImgErr(e, 'a')} style={{ width: 36, height: 36, borderRadius: '50%', objectFit: 'cover' }} />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontWeight: 600, fontSize: 14 }}>{c.name}</div>
                            <div style={{ fontSize: 12, color: '#64748b' }}>{c.phone} | <span style={{ color: st.color, fontWeight: 'bold' }}>{st.text}</span></div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* TOTALS */}
          <div style={{ background: 'white', padding: 15, borderRadius: 10, boxShadow: '0 1px 3px rgba(0,0,0,0.08)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, marginBottom: 6 }}><span>{t.grossTotal}</span><b>{subTotal.toFixed(2)}</b></div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, marginBottom: 6, color: '#ef4444' }}><span>{t.discount}</span><span>-{totalDiscount.toFixed(2)}</span></div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, marginBottom: 8 }}>
              <span>{t.billDiscount} %</span>
              <input type="number" inputMode="decimal" value={billDiscountPercent} onChange={e => setBillDiscountPercent(Math.min(100, Math.max(0, R2(e.target.value))))} onFocus={onFocusSel}
                style={{ width: 60, textAlign: 'right', border: '1px solid #cbd5e1', borderRadius: 4, padding: '4px 6px' }} />
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, marginBottom: 8 }}>
              <span>{t.exchange}</span>
              <input type="number" inputMode="decimal" value={exchangeAmount} onChange={e => setExchangeAmount(Math.max(0, R2(e.target.value)))} onFocus={onFocusSel}
                style={{ width: 90, textAlign: 'right', border: '1px solid #cbd5e1', borderRadius: 4, padding: '4px 6px' }} />
            </div>
            <div className="no-print" style={{ marginBottom: 6, textAlign: 'right' }}>
              <button onClick={() => setShowRemarkInput(!showRemarkInput)} style={{ background: 'none', border: 'none', color: '#3b82f6', cursor: 'pointer', fontSize: 13, fontWeight: 'bold' }}>{t.addRemark}</button>
            </div>
            {showRemarkInput && (
              <textarea placeholder={t.notesPlaceholder} value={invoiceRemark} onChange={e => setInvoiceRemark(e.target.value)} rows={2}
                style={{ width: '100%', border: '2px solid #e2e8f0', padding: 8, borderRadius: 6, marginBottom: 10, boxSizing: 'border-box' }} />
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 18, fontWeight: 'bold', borderTop: '1px solid #e2e8f0', paddingTop: 10, marginTop: 5 }}>
              <span>{t.netAmount}</span><span>{finalNetAmount.toFixed(2)}</span>
            </div>
            {showProfit && invoiceProfitVal !== 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, fontWeight: 'bold', marginTop: 6, padding: '6px 8px', borderRadius: 6, background: invoiceProfitVal >= 0 ? '#f0fdf4' : '#fef2f2', color: invoiceProfitVal >= 0 ? '#16a34a' : '#dc2626' }}>
                <span>{invoiceProfitVal >= 0 ? '📈' : '📉'} {t.profit}:</span><span>{invoiceProfitVal >= 0 ? '+' : ''}{fmt(invoiceProfitVal)}</span>
              </div>
            )}

            {/* PAYMENT */}
            <div className="no-print" style={{ marginTop: 15 }}>
              <div style={{ display: 'flex', gap: 5, marginBottom: 10 }}>
                {['cash', 'card', 'etransfer', 'cheque'].map((pm, idx) => (
                  <button key={pm} onClick={() => setPaymentMethod(pm)}
                    style={{ flex: 1, padding: 8, fontSize: 12, fontWeight: 'bold', borderRadius: 4, border: paymentMethod === pm ? '2px solid #3b82f6' : '1px solid #e2e8f0', background: paymentMethod === pm ? '#eff6ff' : 'white', color: paymentMethod === pm ? '#3b82f6' : '#64748b', cursor: 'pointer' }}>
                    {pm === 'etransfer' ? t.eTransfer : t[pm]} {idx === 0 && <span style={{ fontSize: 9, opacity: 0.8 }}>[F3]</span>}
                  </button>
                ))}
              </div>
              {paymentMethod === 'etransfer' && bankAccounts.length > 0 && (
                <select value={selectedBankAccountId} onChange={e => setSelectedBankAccountId(e.target.value)}
                  style={{ width: '100%', padding: 10, border: '2px solid #3b82f6', borderRadius: 8, marginBottom: 10, boxSizing: 'border-box' }}>
                  <option value="">-- {t.selectBank} --</option>
                  {bankAccounts.map(a => <option key={a.id} value={a.id}>🏦 {a.bankName} | {a.accountName}</option>)}
                </select>
              )}
              <div style={{ position: 'relative' }}>
                <input ref={payAmountInputRef} type="number" inputMode="decimal" value={payAmount} onChange={e => setPayAmount(R2(e.target.value))} onFocus={onFocusSel}
                  placeholder={`${t.paymentAmountLabel} [F4]`}
                  style={{ width: '100%', padding: 14, paddingRight: 90, borderRadius: 8, border: '2px solid #3b82f6', fontSize: 20, fontWeight: 'bold', boxSizing: 'border-box', outline: 'none' }} />
                <div style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)' }}>
                  <button onClick={() => { setPayAmount(finalNetAmount); showToast(`💵 ${t.fullPay}: Rs.${fmt(finalNetAmount)}`); }} tabIndex={-1}
                    style={{ fontSize: 10, color: '#16a34a', fontWeight: 800, background: '#f0fdf4', padding: '4px 8px', borderRadius: 4, border: '1px solid #bbf7d0', cursor: 'pointer' }}>
                    F5 {t.fullPay}
                  </button>
                </div>
              </div>
            </div>

            <div style={{ marginTop: 10, padding: 12, background: balance >= 0 ? '#f0fdf4' : '#fef2f2', borderRadius: 8, textAlign: 'center' }}>
              <div style={{ fontSize: 13, color: '#64748b' }}>{t.balance}</div>
              <div style={{ fontSize: 22, fontWeight: 'bold', color: balance >= 0 ? '#16a34a' : '#dc2626' }}>
                {balance >= 0 ? `+ Rs. ${balance.toFixed(2)}` : `- Rs. ${Math.abs(balance).toFixed(2)} (ණය)`}
              </div>
            </div>

            {/* SAVE BUTTONS */}
            <div className="no-print" style={{ marginTop: 15, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <button ref={saveBtnRef} onClick={() => handleSaveInvoice('save')} disabled={saving || !safeInvoiceItems.length}
                style={{ padding: 14, background: !safeInvoiceItems.length ? '#ccc' : '#3b82f6', color: 'white', border: 'none', borderRadius: 8, fontSize: 15, fontWeight: 'bold', cursor: 'pointer' }}>
                💾 {t.saveOnly} [F8]
              </button>
              <button ref={printBtnRef} onClick={() => handleSaveInvoice('print')} disabled={saving || !safeInvoiceItems.length}
                style={{ padding: 14, background: !safeInvoiceItems.length ? '#ccc' : '#16a34a', color: 'white', border: 'none', borderRadius: 8, fontSize: 15, fontWeight: 'bold', cursor: 'pointer' }}>
                🖨️ {t.savePrint} [F10]
              </button>
              <button onClick={() => handleSaveInvoice('link')} disabled={saving || !safeInvoiceItems.length}
                style={{ padding: 14, background: !safeInvoiceItems.length ? '#ccc' : '#059669', color: 'white', border: 'none', borderRadius: 8, fontSize: 15, fontWeight: 'bold', cursor: 'pointer' }}>
                🔗 WhatsApp [F9]
              </button>
              <button onClick={() => handleSaveInvoice('draft')} disabled={saving || !safeInvoiceItems.length}
                style={{ padding: 14, background: '#f59e0b', color: 'white', border: 'none', borderRadius: 8, fontSize: 15, fontWeight: 'bold', cursor: 'pointer' }}>
                📝 {t.saveDraft} [F7]
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 📷 BARCODE SCANNER MODAL */}
      <BarcodeScannerModal isOpen={showScanner} onClose={() => setShowScanner(false)} onScan={handleScanResult} />

      {/* NEW CUSTOMER MODAL */}
      {showNewCustomerModal && (
        <div className="no-print" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 10002, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
          <div style={{ background: 'white', padding: 20, borderRadius: 16, width: '100%', maxWidth: 380, maxHeight: '90vh', overflowY: 'auto' }}>
            <h3 style={{ margin: '0 0 16px', textAlign: 'center' }}>➕ {t.newCustomer}</h3>
            {contactPickerAvailable && (
              <button onClick={handlePickContact} style={{ width: '100%', padding: 12, marginBottom: 16, background: '#3b82f6', color: 'white', border: 'none', borderRadius: 10, fontSize: 15, fontWeight: 'bold', cursor: 'pointer' }}>
                📱 {t.pickContact}
              </button>
            )}
            <div style={{ textAlign: 'center', marginBottom: 16 }}>
              <div style={{ position: 'relative', display: 'inline-block' }}>
                <img src={newCustomer.profilePicture || DA} alt="" onError={e => onImgErr(e, 'a')} style={{ width: 80, height: 80, borderRadius: '50%', objectFit: 'cover', border: '3px solid #3b82f6' }} />
                <button type="button" onClick={() => photoInputRef.current?.click()}
                  style={{ position: 'absolute', bottom: -2, right: -2, width: 30, height: 30, borderRadius: '50%', background: '#3b82f6', color: 'white', border: '2px solid white', cursor: 'pointer' }}>📷</button>
              </div>
              <input ref={photoInputRef} type="file" accept="image/*" capture="environment" onChange={handlePhotoCapture} style={{ display: 'none' }} />
            </div>
            <input value={newCustomer.name} onChange={e => setNewCustomer(p => ({ ...p, name: e.target.value }))} placeholder={`${t.customer} *`}
              style={{ width: '100%', padding: 12, marginBottom: 10, border: '1px solid #cbd5e1', borderRadius: 8, boxSizing: 'border-box' }} />
            <input value={newCustomer.phone} onChange={e => setNewCustomer(p => ({ ...p, phone: e.target.value }))} placeholder="Phone *"
              style={{ width: '100%', padding: 12, marginBottom: 10, border: '1px solid #cbd5e1', borderRadius: 8, boxSizing: 'border-box' }} />
            <input value={newCustomer.address} onChange={e => setNewCustomer(p => ({ ...p, address: e.target.value }))} placeholder="Address"
              style={{ width: '100%', padding: 12, marginBottom: 16, border: '1px solid #cbd5e1', borderRadius: 8, boxSizing: 'border-box' }} />
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="button" onClick={() => { setShowNewCustomerModal(false); setNewCustomer({ name: '', phone: '+94', address: '', creditLimit: 0, profilePicture: '' }); }}
                style={{ flex: 1, padding: 14, background: '#f1f5f9', border: 'none', borderRadius: 10, cursor: 'pointer', fontWeight: 'bold', color: '#64748b' }}>{t.cancel}</button>
              <button type="button" onClick={handleCreateCustomer} disabled={saving}
                style={{ flex: 1, padding: 14, background: '#3b82f6', color: 'white', border: 'none', borderRadius: 10, cursor: 'pointer', fontWeight: 'bold' }}>
                {saving ? '⏳' : t.createCustomer}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* QUICK RESTOCK MODAL */}
      {showQuickRestockModal && restockItem && (
        <div className="no-print" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 10003, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
          <div style={{ background: 'white', padding: 22, borderRadius: 16, width: '100%', maxWidth: 440, maxHeight: '92vh', overflowY: 'auto' }}>
            <h3 style={{ margin: '0 0 10px', color: '#1e293b' }}>📦 {t.quickRestock}</h3>
            <div style={{ background: '#f8fafc', padding: 12, borderRadius: 8, marginBottom: 15, border: '1px solid #e2e8f0', display: 'flex', gap: 10, alignItems: 'center' }}>
              <img src={getItemImg(restockItem)} alt="" onError={e => onImgErr(e, 'item')} style={{ width: 46, height: 46, borderRadius: 8, objectFit: 'cover' }} />
              <div>
                <div style={{ fontWeight: 'bold', fontSize: 15 }}>{restockItem.name || restockItem.itemName}</div>
                <div style={{ fontSize: 12, color: '#64748b' }}>{t.currentStock}: <b style={{ color: '#dc2626' }}>{getItemStock(restockItem)}</b></div>
              </div>
            </div>
            <div style={{ marginBottom: 12 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 'bold', marginBottom: 4 }}>මිලදී ගන්නා ප්‍රමාණය *</label>
              <input type="number" value={restockQty} onChange={e => setRestockQty(e.target.value)} onFocus={onFocusSel}
                style={{ width: '100%', padding: 12, borderRadius: 8, border: '2px solid #3b82f6', fontSize: 18, fontWeight: 'bold', boxSizing: 'border-box' }} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 12 }}>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 'bold', marginBottom: 4 }}>ගැනුම් මිල</label>
                <input type="number" value={restockBuyingPrice} onChange={e => setRestockBuyingPrice(e.target.value)} onFocus={onFocusSel}
                  style={{ width: '100%', padding: 10, borderRadius: 8, border: '1px solid #cbd5e1', boxSizing: 'border-box', fontWeight: 'bold' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 'bold', marginBottom: 4 }}>විකුණුම් මිල</label>
                <input type="number" value={restockSellingPrice} onChange={e => setRestockSellingPrice(e.target.value)} onFocus={onFocusSel}
                  style={{ width: '100%', padding: 10, borderRadius: 8, border: '1px solid #cbd5e1', boxSizing: 'border-box', fontWeight: 'bold' }} />
              </div>
            </div>
            <div style={{ marginBottom: 12 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 'bold', marginBottom: 4 }}>සැපයුම්කරු</label>
              <select value={restockSupplierId} onChange={e => setRestockSupplierId(e.target.value)}
                style={{ width: '100%', padding: 10, borderRadius: 8, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}>
                <option value="">-- ක්ෂණික (Cash) --</option>
                {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <div style={{ marginBottom: 16, display: 'flex', gap: 10 }}>
              <button type="button" onClick={() => setRestockPaymentMethod('cash')}
                style={{ flex: 1, padding: 8, borderRadius: 6, border: restockPaymentMethod === 'cash' ? '2px solid #16a34a' : '1px solid #cbd5e1', background: restockPaymentMethod === 'cash' ? '#f0fdf4' : 'white', fontWeight: 'bold', cursor: 'pointer' }}>💵 Cash</button>
              <button type="button" onClick={() => setRestockPaymentMethod('credit')}
                style={{ flex: 1, padding: 8, borderRadius: 6, border: restockPaymentMethod === 'credit' ? '2px solid #dc2626' : '1px solid #cbd5e1', background: restockPaymentMethod === 'credit' ? '#fef2f2' : 'white', fontWeight: 'bold', cursor: 'pointer' }}>🔴 Credit</button>
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="button" onClick={() => setShowQuickRestockModal(false)}
                style={{ flex: 1, padding: 12, background: '#f1f5f9', border: 'none', borderRadius: 8, cursor: 'pointer', fontWeight: 'bold', color: '#64748b' }}>අවලංගුයි</button>
              <button type="button" onClick={() => handleSaveQuickRestock(true)} disabled={isRestocking}
                style={{ flex: 2, padding: 12, background: '#16a34a', color: 'white', border: 'none', borderRadius: 8, cursor: 'pointer', fontWeight: 'bold' }}>
                {isRestocking ? '⏳ සුරැකෙමින්...' : '➕ මිලදී ගෙන Bill එකට'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* POPUP IMAGE */}
      {popupImage && (
        <div onClick={() => setPopupImage(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 10005, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
          <img src={popupImage} alt="" style={{ maxWidth: '90%', maxHeight: '80vh', borderRadius: 10 }} />
        </div>
      )}
    </div>
  );
}