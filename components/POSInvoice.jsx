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
const DAI = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60" viewBox="0 0 24 24" fill="%2364748b"><rect width="24" height="24" rx="4" fill="%23f1f5f9"/><path d="M21 8.5l-9-5-9 5v7l9 5 9-5v-7zM12 3.3l6.9 3.8L12 10.9 5.1 7.1 12 3.3zM5 8.6l6 3.4v7.2l-6-3.4V8.6zm8 10.6V12l6-3.4v7.2l-6 3.4z"/></svg>';

// ─── 1. ROBUST IMAGE EXTRACTOR ───
const normalizeImgSrc = (val) => {
  if (!val) return '';
  if (typeof val === 'object') {
    val = val.url || val.src || val.data || val.base64 || val.imageUrl || val.imageURL || val.downloadURL || val.preview || '';
  }
  if (typeof val !== 'string') return '';
  const s = val.trim();
  if (!s || s === 'null' || s === 'undefined') return '';
  if (
    s.startsWith('data:image') ||
    s.startsWith('http://') ||
    s.startsWith('https://') ||
    s.startsWith('blob:') ||
    s.startsWith('/')
  ) {
    return s;
  }
  if (s.startsWith('/9j/')) return `data:image/jpeg;base64,${s}`;
  if (s.startsWith('iVBOR')) return `data:image/png;base64,${s}`;
  if (s.startsWith('R0lGOD')) return `data:image/gif;base64,${s}`;
  if (s.startsWith('UklGR')) return `data:image/webp;base64,${s}`;
  if (s.length > 100 && /^[A-Za-z0-9+/=\r\n]+$/.test(s.slice(0, 120))) {
    return `data:image/jpeg;base64,${s}`;
  }
  return s;
};

const getCustImg = (c) => {
  if (!c) return DA;
  return normalizeImgSrc(c.profilePicture || c.photoUrl || c.photoURL || c.image || c.photo || c.avatar) || DA;
};

const getItemImg = (item) => {
  if (!item) return DAI;
  const candidates = [
    item.imageUrl,
    item.imageURL,
    item.image,
    item.itemImage,
    item.itemPhoto,
    item.photo,
    item.photoUrl,
    item.photoURL,
    item.picture,
    item.profilePicture,
    item.thumbnail,
    item.thumb,
    item.img,
    item.imgUrl,
    item.base64,
    item.base64Image,
    item.imageBase64,
    item.dataUrl,
    ...(Array.isArray(item.images) ? item.images : []),
    ...(Array.isArray(item.photos) ? item.photos : []),
    ...(Array.isArray(item.imageUrls) ? item.imageUrls : []),
  ];
  for (const c of candidates) {
    const src = normalizeImgSrc(c);
    if (src) return src;
  }
  return DAI;
};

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

// ─── 2. UNIVERSAL RACK / LOCATION EXTRACTOR ───
const getItemLocation = (item) => {
  if (!item || typeof item !== 'object') return '';
  const parts = [];
  const directKeys = [
    'rack', 'rackNo', 'rackNumber', 'rackName', 'rackId',
    'shelf', 'shelfNo', 'shelfNumber', 'shelfName',
    'location', 'itemLocation', 'storeLocation', 'warehouseLocation', 'shopLocation', 'storageLocation', 'locationName',
    'bin', 'binNo', 'binLocation', 'binNumber',
    'row', 'rowNo', 'rowNumber', 'column', 'colNo',
    'section', 'zone', 'aisle', 'place', 'position',
    'cupboard', 'almirah', 'drawer', 'room', 'floor', 'stand', 'boxNo'
  ];
  for (const key of directKeys) {
    const val = item[key];
    if (val !== undefined && val !== null && val !== '') {
      if (typeof val === 'string' || typeof val === 'number') {
        const str = String(val).trim();
        if (str && str !== 'null' && str !== 'undefined' && !parts.includes(str)) {
          parts.push(str);
        }
      } else if (typeof val === 'object' && !Array.isArray(val)) {
        Object.entries(val).forEach(([k, v]) => {
          if (v !== undefined && v !== null && String(v).trim() !== '') {
            const s = `${k}: ${String(v).trim()}`;
            if (!parts.includes(s)) parts.push(s);
          }
        });
      } else if (Array.isArray(val)) {
        val.forEach((v) => {
          const s = typeof v === 'object' ? (v.name || v.rack || v.location || v.label || '') : String(v || '');
          if (s.trim() && !parts.includes(s.trim())) parts.push(s.trim());
        });
      }
    }
  }
  Object.keys(item).forEach((k) => {
    if (/rack|shelf|locat|bin|aisle|cupboard|almirah|drawer|stand/i.test(k) && !directKeys.includes(k)) {
      const v = item[k];
      if ((typeof v === 'string' || typeof v === 'number') && String(v).trim()) {
        const s = String(v).trim();
        if (!parts.includes(s)) parts.push(s);
      }
    }
  });
  if (parts.length === 0 && item.stocks && typeof item.stocks === 'object') {
    const stockKeys = Object.entries(item.stocks)
      .filter(([k, v]) => k && k !== 'Main_Store' && k !== 'undefined' && R2(v) > 0)
      .map(([k, v]) => `${k.replace(/_/g, ' ')} (${v})`);
    if (stockKeys.length > 0) return stockKeys.join(', ');
  }
  return parts.join(' | ');
};

// ─── 3. UNIVERSAL PRICE EXTRACTORS ───
const getTierPrice = (obj, tier = 'retail') => {
  if (!obj) return 0;
  const retail = R2(
    obj.retailYourPrice ||
    obj.sellingPriceRetail ||
    obj.retailPrice ||
    obj.sellingPrice ||
    obj.price ||
    obj.unitPrice ||
    obj.mrp ||
    0
  );
  if (tier === 'wholesale') {
    const ws = R2(
      obj.wholesaleYourPrice ||
      obj.sellingPriceWholesale ||
      obj.wholesalePrice ||
      obj.wholeSalePrice ||
      obj.wsPrice ||
      0
    );
    return ws > 0 ? ws : retail;
  }
  if (tier === 'loose') {
    const ls = R2(
      obj.looseYourPrice ||
      obj.sellingPriceLoose ||
      obj.loosePrice ||
      obj.looseSellingPrice ||
      0
    );
    return ls > 0 ? ls : retail;
  }
  return retail;
};

const getItemCost = (obj) => R2(obj?.buyingNetPrice || obj?.buyingPrice || obj?.costPrice || obj?.cost || 0);
const getItemStock = (obj) => R2(obj?.stock ?? obj?.currentStock ?? obj?.qty ?? obj?.availableStock ?? 0);

// ─── 4. ITEM PACKS / UNITS EXTRACTOR (STRICTLY SAVED PACKS ONLY) ───
const getItemPacks = (item) => {
  if (!item || typeof item !== 'object') return [];
  const list = [];
  const seenNames = new Set();

  const addPack = (id, name, qty, price) => {
    const cleanName = String(name || '').trim();
    if (!cleanName) return;
    const lower = cleanName.toLowerCase();
    if (seenNames.has(lower)) return;
    seenNames.add(lower);
    list.push({
      id: String(id),
      name: cleanName,
      qty: R2(qty) > 0 ? R2(qty) : 1,
      customPrice: R2(price) > 0 ? R2(price) : 0,
    });
  };

  const baseUnitName = String(item.unit || item.unitType || item.baseUnit || '').trim();

  // 1. Array fields: packs / units / packOptions / packaging / multiUnits / packList
  const rawArr = item.packs || item.units || item.packOptions || item.packaging || item.multiUnits || item.packList || [];
  if (Array.isArray(rawArr) && rawArr.length > 0) {
    rawArr.forEach((p, idx) => {
      if (typeof p === 'string' && p.trim()) {
        addPack(`arr_${idx}_${p}`, p.trim(), 1, 0);
      } else if (typeof p === 'object' && p !== null) {
        const pName = p.name || p.unit || p.unitName || p.label || p.packName || '';
        const pQty = p.qty || p.multiplier || p.packSize || p.units || p.count || p.packQty || 1;
        const pPrice = p.price || p.packPrice || p.sellingPrice || p.retailPrice || p.retailYourPrice || 0;
        if (pName) {
          addPack(p.id || `arr_${idx}_${pName}`, pName, pQty, pPrice);
        }
      }
    });
  }

  // 2. Loose / secondary unit if explicitly defined
  const looseUnit = String(item.looseUnit || item.subUnit || item.secondaryUnit || '').trim();
  if (looseUnit) {
    const loosePrice = R2(item.looseYourPrice || item.sellingPriceLoose || item.loosePrice || 0);
    const looseQty = R2(item.looseMultiplier || item.subUnitMultiplier || item.subUnitQty || 1);
    addPack(`loose_${looseUnit}`, looseUnit, looseQty, loosePrice);
  }

  // 3. Flat fields: packSize, boxQty, cartonQty
  const singlePackQty = R2(item.packSize || item.qtyPerPack || item.unitsPerPack || item.packQty || item.piecesPerPack || 0);
  if (singlePackQty > 1) {
    const pName = item.packName || item.packUnitName || `Pack (×${singlePackQty})`;
    addPack(`pack_single_${singlePackQty}`, pName, singlePackQty, item.packPrice || item.packSellingPrice || 0);
  }

  const boxQty = R2(item.boxQty || item.unitsPerBox || item.piecesPerBox || item.boxSize || 0);
  if (boxQty > 1) {
    addPack(`box_${boxQty}`, `Box / පෙට්ටිය (×${boxQty})`, boxQty, item.boxPrice || 0);
  }

  const cartonQty = R2(item.cartonQty || item.unitsPerCarton || item.cartonSize || 0);
  if (cartonQty > 1) {
    addPack(`carton_${cartonQty}`, `Carton / කාටූන් (×${cartonQty})`, cartonQty, item.cartonPrice || 0);
  }

  // 4. Base Unit
  if (baseUnitName) {
    const lowerBase = baseUnitName.toLowerCase();
    if (!seenNames.has(lowerBase)) {
      list.unshift({
        id: 'unit_base_1',
        name: `${baseUnitName} (×1)`,
        qty: 1,
        customPrice: 0,
      });
      seenNames.add(lowerBase);
    }
  } else if (list.length === 0) {
    list.push({
      id: 'unit_1',
      name: 'Unit (ඒකකය)',
      qty: 1,
      customPrice: 0,
    });
  }

  return list;
};

// Calculate effective price for a specific pack / unit
const getPackPrice = (item, chosenTier, activeBatch, pack) => {
  if (pack?.customPrice && pack.customPrice > 0) {
    return pack.customPrice;
  }
  const isLoose = /loose|කिलो|කිලෝ|kg|gram|ග්‍රෑම්|looseunit/i.test(pack?.name || '') || pack?.id?.startsWith('loose_');
  if (isLoose) {
    const loosePrice = activeBatch?.loosePrice || getTierPrice(item, 'loose');
    if (loosePrice > 0) return loosePrice;
  }
  const unitBase =
    chosenTier === 'wholesale'
      ? activeBatch?.wholesalePrice || getTierPrice(item, 'wholesale')
      : chosenTier === 'loose'
      ? activeBatch?.loosePrice || getTierPrice(item, 'loose')
      : activeBatch?.retailPrice || getTierPrice(item, 'retail');
  return R2(unitBase * (pack?.qty || 1));
};

// ─── 5. UNIVERSAL BATCHES BUILDER ───
const buildItemBatches = (item, allPurchases = []) => {
  if (!item) return [];
  const batches = [];
  const seenKeys = new Set();
  const rawBatches = item.batches || item.stockBatches || item.lots || item.batchList || [];
  if (Array.isArray(rawBatches)) {
    rawBatches.forEach((b, idx) => {
      const bNo = String(b.batchNo || b.batch || b.lotNo || b.id || `BATCH-${idx + 1}`).trim();
      const key = `${bNo}_${b.expiryDate || ''}_${R2(b.retailYourPrice || b.retailPrice || b.sellingPrice || 0)}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      batches.push({
        batchId: b.id || `emb_${idx}_${bNo}`,
        batchNo: bNo,
        date: b.date || b.createdAt || '',
        supplierName: b.supplierName || '',
        expiryDate: b.expiryDate || b.expiry || '',
        stock: R2(b.stock ?? b.remainingQty ?? b.qty ?? b.currentStock ?? 0),
        buyingPrice: getItemCost(b) || getItemCost(item),
        retailPrice: getTierPrice(b, 'retail') || getTierPrice(item, 'retail'),
        loosePrice: getTierPrice(b, 'loose') || getTierPrice(item, 'loose'),
        wholesalePrice: getTierPrice(b, 'wholesale') || getTierPrice(item, 'wholesale'),
        warranty: b.warranty || item.warranty || '',
        source: 'item'
      });
    });
  }
  const itemIdStr = String(item.id || item.docId || '');
  const itemBarcode = String(item.barcode || '').trim();
  allPurchases.forEach((pur) => {
    if (!pur || pur.type === 'purchase-return' || pur.type === 'purchase_returns') return;
    const purItems = Array.isArray(pur.items) ? pur.items : [];
    purItems.forEach((pi, idx) => {
      const piId = String(pi.itemId || pi.id || '');
      const piBarcode = String(pi.barcode || '').trim();
      const isMatch =
        (itemIdStr && piId === itemIdStr) ||
        (itemBarcode && piBarcode && piBarcode === itemBarcode);
      if (!isMatch) return;
      const bNo = String(pi.batchNo || pur.refNo || `PUR-${String(pur.date || '').slice(5)}-${idx + 1}`).trim();
      const rPrice = getTierPrice(pi, 'retail') || getTierPrice(item, 'retail');
      const key = `${pur.id}_${idx}_${bNo}_${rPrice}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      batches.push({
        batchId: `${pur.id}_${idx}`,
        purchaseId: pur.id,
        batchNo: bNo,
        date: pur.date || '',
        supplierName: pur.supplierName || '',
        expiryDate: pi.expiryDate || '',
        stock: R2(pi.remainingQty ?? pi.qty ?? 0),
        buyingPrice: getItemCost(pi) || getItemCost(item),
        retailPrice: rPrice,
        loosePrice: getTierPrice(pi, 'loose') || getTierPrice(item, 'loose'),
        wholesalePrice: getTierPrice(pi, 'wholesale') || getTierPrice(item, 'wholesale'),
        warranty: pi.warranty || item.warranty || '',
        source: 'purchase'
      });
    });
  });
  batches.sort((a, b) => {
    if (a.expiryDate && b.expiryDate) return new Date(a.expiryDate) - new Date(b.expiryDate);
    if (a.date && b.date) return new Date(b.date) - new Date(a.date);
    return 0;
  });
  const masterBatch = {
    batchId: 'MASTER',
    batchNo: item.batchNo || 'ප්‍රධාන තොගය (Main)',
    date: '',
    supplierName: '',
    expiryDate: item.expiryDate || '',
    stock: getItemStock(item),
    buyingPrice: getItemCost(item),
    retailPrice: getTierPrice(item, 'retail'),
    loosePrice: getTierPrice(item, 'loose'),
    wholesalePrice: getTierPrice(item, 'wholesale'),
    warranty: item.warranty || item.warrantyPeriod || '',
    source: 'master'
  };
  return [masterBatch, ...batches];
};

const getExpiryBadge = (expiryDate) => {
  if (!expiryDate) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const exp = new Date(expiryDate);
  if (isNaN(exp.getTime())) return null;
  exp.setHours(0, 0, 0, 0);
  const diff = Math.ceil((exp - today) / 86400000);
  if (diff < 0) return { label: `🔴 කල් ඉකුත් (${expiryDate})`, color: '#991b1b', bg: '#fef2f2' };
  if (diff <= 30) return { label: `🟠 දින ${diff} (${expiryDate})`, color: '#9a3412', bg: '#fff7ed' };
  if (diff <= 90) return { label: `🟡 දින ${diff} (${expiryDate})`, color: '#854d0e', bg: '#fefce8' };
  return { label: `🟢 ${expiryDate}`, color: '#166534', bg: '#f0fdf4' };
};

const WARRANTY_PRESETS = [
  '',
  'වගකීමක් නැත (No Warranty)',
  'දින 7 (7 Days)',
  'දින 14 (14 Days)',
  'මාස 1 (1 Month)',
  'මාස 3 (3 Months)',
  'මාස 6 (6 Months)',
  'වසර 1 (1 Year)',
  'වසර 2 (2 Years)',
  'වසර 3 (3 Years)',
  'වසර 5 (5 Years)',
  'Lifetime Warranty'
];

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
          if (width > maxSize) {
            height = Math.round((height * maxSize) / width);
            width = maxSize;
          }
        } else {
          if (height > maxSize) {
            width = Math.round((width * maxSize) / height);
            height = maxSize;
          }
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

const playScanBeep = () => {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1046, ctx.currentTime);
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.1);
  } catch (_) {}
};

// ════════════════════════════════════════════════════════════════════════
// ─── 📷 BARCODE SCANNER MODAL ───
// ════════════════════════════════════════════════════════════════════════
const BarcodeScannerModal = ({ isOpen, onClose, onScan }) => {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const photoInputRef = useRef(null);
  const zxingReaderRef = useRef(null);
  const [statusMsg, setStatusMsg] = useState('කැමරාව ආරම්භ වෙමින්...');
  const [manualCode, setManualCode] = useState('');
  const [facingMode, setFacingMode] = useState('environment');
  const [torchOn, setTorchOn] = useState(false);
  const [isScanning, setIsScanning] = useState(false);

  const stopAll = useCallback(() => {
    try {
      if (zxingReaderRef.current) {
        zxingReaderRef.current.reset();
        zxingReaderRef.current = null;
      }
    } catch (_) {}
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    }
    setIsScanning(false);
  }, []);

  const ensureZXingLoaded = () => {
    return new Promise((resolve) => {
      if (typeof window !== 'undefined' && window.ZXing) return resolve(window.ZXing);
      const existing = document.getElementById('zxing-cdn-script');
      if (existing) {
        existing.addEventListener('load', () => resolve(window.ZXing));
        return;
      }
      const s = document.createElement('script');
      s.id = 'zxing-cdn-script';
      s.src = 'https://unpkg.com/@zxing/library@0.20.0/umd/index.min.js';
      s.async = true;
      s.onload = () => resolve(window.ZXing);
      s.onerror = () => resolve(null);
      document.head.appendChild(s);
    });
  };

  useEffect(() => {
    if (!isOpen) return;
    let alive = true;
    let detectTimer = null;
    setManualCode('');
    setTorchOn(false);

    const startScanner = async () => {
      stopAll();
      setStatusMsg('📷 කැමරාව සම්බන්ධ කරමින්...');
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setStatusMsg('⚠️ සජීවී කැමරාව අවහිර කර ඇත (HTTP). පහත "📸 ඡායාරූපයකින් Scan" භාවිතා කරන්න.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facingMode },
            width: { ideal: 1280 },
            height: { ideal: 720 }
          },
          audio: false
        });
        if (!alive) {
          stream.getTracks().forEach((tr) => tr.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setIsScanning(true);
        if ('BarcodeDetector' in window) {
          setStatusMsg('🟢 Barcode එක කොටුව තුළට යොමු කරන්න...');
          const detector = new window.BarcodeDetector({
            formats: ['ean_13', 'ean_8', 'code_128', 'code_39', 'code_93', 'upc_a', 'upc_e', 'qr_code', 'itf', 'codabar']
          });
          detectTimer = setInterval(async () => {
            if (!alive || !videoRef.current || videoRef.current.readyState < 2) return;
            try {
              const results = await detector.detect(videoRef.current);
              if (results && results.length > 0 && results[0].rawValue) {
                const code = results[0].rawValue;
                alive = false;
                clearInterval(detectTimer);
                playScanBeep();
                stopAll();
                onScan(code);
                onClose();
              }
            } catch (_) {}
          }, 220);
        } else {
          setStatusMsg('⏳ Barcode Engine සූදානම් කරමින්...');
          const ZXing = await ensureZXingLoaded();
          if (!alive) return;
          if (ZXing && ZXing.BrowserMultiFormatReader && videoRef.current) {
            setStatusMsg('🟢 Barcode එක කැමරාවට යොමු කරන්න...');
            const codeReader = new ZXing.BrowserMultiFormatReader();
            zxingReaderRef.current = codeReader;
            codeReader.decodeFromVideoElement(videoRef.current, (result) => {
              if (result && alive) {
                alive = false;
                playScanBeep();
                stopAll();
                onScan(result.getText());
                onClose();
              }
            });
          } else {
            setStatusMsg('ℹ️ පහත "📸 ඡායාරූපයකින් Scan" හෝ Barcode අංකය ඇතුළත් කරන්න.');
          }
        }
      } catch (err) {
        setStatusMsg('⚠️ කැමරාව විවෘත කළ නොහැක: පහත "📸 ඡායාරූපයකින් Scan" ඔබන්න.');
      }
    };

    startScanner();
    return () => {
      alive = false;
      if (detectTimer) clearInterval(detectTimer);
      stopAll();
    };
  }, [isOpen, facingMode, onClose, onScan, stopAll]);

  const toggleTorch = async () => {
    try {
      const track = streamRef.current?.getVideoTracks()?.[0];
      if (!track) return;
      const next = !torchOn;
      await track.applyConstraints({ advanced: [{ torch: next }] });
      setTorchOn(next);
    } catch (_) {
      alert('මෙම දුරකථනයේ Flash පහසුකම සහය නොදක්වයි.');
    }
  };

  const handlePhotoScan = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setStatusMsg('⏳ ඡායාරූපයෙන් Barcode කියවමින්...');
    try {
      const bitmap = await createImageBitmap(file);
      if ('BarcodeDetector' in window) {
        const detector = new window.BarcodeDetector();
        const codes = await detector.detect(bitmap);
        if (codes && codes.length > 0 && codes[0].rawValue) {
          playScanBeep();
          stopAll();
          onScan(codes[0].rawValue);
          onClose();
          return;
        }
      }
      const ZXing = await ensureZXingLoaded();
      if (ZXing && ZXing.BrowserMultiFormatReader) {
        const reader = new ZXing.BrowserMultiFormatReader();
        const imgUrl = URL.createObjectURL(file);
        try {
          const result = await reader.decodeFromImageUrl(imgUrl);
          URL.revokeObjectURL(imgUrl);
          if (result && result.getText()) {
            playScanBeep();
            stopAll();
            onScan(result.getText());
            onClose();
            return;
          }
        } catch (_) {
          URL.revokeObjectURL(imgUrl);
        }
      }
      setStatusMsg('❌ Barcode එක පැහැදිලි නැත. නැවත ලංකර ඡායාරූපයක් ගන්න.');
    } catch (err) {
      setStatusMsg('⚠️ ඡායාරූපය කියවීමට නොහැකි විය.');
    }
  };

  if (!isOpen) return null;

  const submitManual = () => {
    const code = manualCode.trim();
    if (!code) return;
    playScanBeep();
    stopAll();
    onScan(code);
    onClose();
  };

  return (
    <div className="no-print" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 10020, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 14 }}>
      <div style={{ background: 'white', borderRadius: 16, width: '100%', maxWidth: 440, overflow: 'hidden', boxShadow: '0 20px 50px rgba(0,0,0,0.5)' }}>
        <div style={{ background: '#0f172a', color: 'white', padding: '12px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <b style={{ fontSize: 16 }}>📷 ජංගම දුරකථන Barcode Scanner</b>
          <button onClick={() => { stopAll(); onClose(); }} style={{ background: '#ef4444', border: 'none', color: 'white', borderRadius: '50%', width: 32, height: 32, cursor: 'pointer', fontWeight: 'bold' }}>✕</button>
        </div>
        <div style={{ position: 'relative', background: '#000', minHeight: 240, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <video ref={videoRef} playsInline muted style={{ width: '100%', maxHeight: 300, objectFit: 'cover', display: 'block' }} />
          {isScanning && (
            <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
              <div style={{ width: '78%', height: 110, border: '3px solid #22c55e', borderRadius: 12, boxShadow: '0 0 0 9999px rgba(0,0,0,0.4)' }} />
            </div>
          )}
          <div style={{ position: 'absolute', bottom: 10, right: 10, display: 'flex', gap: 8 }}>
            <button type="button" onClick={() => setFacingMode((p) => (p === 'environment' ? 'user' : 'environment'))} style={{ padding: '6px 12px', borderRadius: 8, border: 'none', background: 'rgba(15,23,42,0.85)', color: 'white', fontSize: 12, fontWeight: 'bold', cursor: 'pointer' }}>
              🔄 Camera
            </button>
            <button type="button" onClick={toggleTorch} style={{ padding: '6px 12px', borderRadius: 8, border: 'none', background: torchOn ? '#eab308' : 'rgba(15,23,42,0.85)', color: torchOn ? '#000' : 'white', fontSize: 12, fontWeight: 'bold', cursor: 'pointer' }}>
              🔦 Flash
            </button>
          </div>
        </div>
        <div style={{ padding: 16 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#1e40af', background: '#eff6ff', padding: '8px 10px', borderRadius: 8, marginBottom: 12, textAlign: 'center' }}>
            {statusMsg}
          </div>
          <input ref={photoInputRef} type="file" accept="image/*" capture="environment" onChange={handlePhotoScan} style={{ display: 'none' }} />
          <button
            type="button"
            onClick={() => photoInputRef.current?.click()}
            style={{ width: '100%', padding: 12, marginBottom: 12, borderRadius: 10, border: '2px solid #f59e0b', background: '#fffbeb', color: '#b45309', fontWeight: 800, fontSize: 14, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
          >
            📸 කැමරා ඡායාරූපයකින් Scan කරන්න (Mobile Capture)
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') submitManual(); }}
              placeholder="Barcode අංකය Type කරන්න හෝ Scan කරන්න..."
              style={{ flex: 1, padding: 12, borderRadius: 8, border: '2px solid #3b82f6', fontSize: 15, outline: 'none' }}
            />
            <button type="button" onClick={submitManual} style={{ padding: '12px 18px', background: '#2563eb', color: 'white', border: 'none', borderRadius: 8, fontWeight: 'bold', cursor: 'pointer' }}>
              එක් කරන්න
            </button>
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
  const authCtx = useUserAuth();
  const user = authCtx?.user || null;

  // ─── CORE DATA STATES ───
  const [allItems, setAllItems] = useState([]);
  const [allPurchases, setAllPurchases] = useState([]);
  const [allCustomers, setAllCustomers] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [bankAccounts, setBankAccounts] = useState([]);
  const [safeInvoiceItems, setSafeInvoiceItems] = useState([]);

  // Customer States
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [customerSearch, setCustomerSearch] = useState('');
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);
  const [activeCustIdx, setActiveCustIdx] = useState(0);

  // Item Search & Global Tier
  const [itemSearch, setItemSearch] = useState('');
  const [showItemDropdown, setShowItemDropdown] = useState(false);
  const [activeItemIdx, setActiveItemIdx] = useState(0);
  const [defaultPriceType, setDefaultPriceType] = useState('retail');

  // Billing & Payment States
  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [selectedBankAccountId, setSelectedBankAccountId] = useState('');
  const [payAmount, setPayAmount] = useState(0);
  const [billDiscountPercent, setBillDiscountPercent] = useState(0);
  const [exchangeAmount, setExchangeAmount] = useState(0);
  const [invoiceRemark, setInvoiceRemark] = useState('');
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
  const [batchModalLineId, setBatchModalLineId] = useState(null);

  // Pack / Unit Selection Modal State (When adding item with multiple packs)
  const [packSelectModalData, setPackSelectModalData] = useState(null);

  // Quick Restock Modal States
  const [showQuickRestockModal, setShowQuickRestockModal] = useState(false);
  const [restockItem, setRestockItem] = useState(null);
  const [restockQty, setRestockQty] = useState(10);
  const [restockBuyingPrice, setRestockBuyingPrice] = useState(0);
  const [restockSellingPrice, setRestockSellingPrice] = useState(0);
  const [restockWholesalePrice, setRestockWholesalePrice] = useState(0);
  const [restockLoosePrice, setRestockLoosePrice] = useState(0);
  const [restockBatchNo, setRestockBatchNo] = useState('');
  const [restockExpiryDate, setRestockExpiryDate] = useState('');
  const [restockRack, setRestockRack] = useState('');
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
  const photoInputRef = useRef(null);

  const showToast = (msg) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(''), 3500);
  };

  const onFocusSel = (e) => e.target.select();

  // ─── LOAD ALL DATA ───
  const loadInitialData = useCallback(async () => {
    try {
      await ensureDbOpen();
      const currentUid = user?.uid || 'offline_user';

      if (localDb.items) {
        const diskItems = await localDb.items.toArray();
        setAllItems(diskItems || []);
      }

      const combinedPurchases = [];
      if (localDb.purchases) {
        const p1 = await localDb.purchases.toArray();
        combinedPurchases.push(...p1);
      }
      if (localDb.purchaseInvoices) {
        const p2 = await localDb.purchaseInvoices.toArray();
        combinedPurchases.push(...p2);
      }
      setAllPurchases(combinedPurchases);

      if (localDb.customers) {
        const dc = await localDb.customers.toArray();
        setAllCustomers(dc.filter((c) => !c.uid || c.uid === currentUid || c.uid === 'offline_user'));
      }

      if (localDb.suppliers) setSuppliers((await localDb.suppliers.toArray()) || []);
      if (localDb.bankAccounts) setBankAccounts((await localDb.bankAccounts.toArray()) || []);

      if (typeof window !== 'undefined' && navigator.onLine && user?.uid) {
        getDocs(query(collection(db, 'items'), where('uid', '==', user.uid)))
          .then((snap) => {
            if (!snap.empty) {
              const remote = snap.docs.map((d) => ({ ...d.data(), id: d.id, docId: d.id, synced: true }));
              localDb.items.bulkPut(remote);
              setAllItems(remote);
            }
          })
          .catch(() => {});

        getDocs(query(collection(db, 'purchases'), where('uid', '==', user.uid)))
          .then((snap) => {
            if (!snap.empty && localDb.purchases) {
              const remoteP = snap.docs.map((d) => ({ ...d.data(), id: d.id, docId: d.id, synced: true }));
              localDb.purchases.bulkPut(remoteP);
              setAllPurchases((prev) => {
                const map = new Map();
                [...prev, ...remoteP].forEach((x) => map.set(x.id, x));
                return Array.from(map.values());
              });
            }
          })
          .catch(() => {});

        getDocs(query(collection(db, 'customers'), where('uid', '==', user.uid)))
          .then((snap) => {
            if (!snap.empty) {
              const remoteC = snap.docs.map((d) => ({ ...d.data(), id: d.id, customerId: d.id, synced: 1 }));
              localDb.customers.bulkPut(remoteC);
              setAllCustomers((prev) => {
                const map = new Map();
                prev.forEach((c) => map.set(c.id, c));
                remoteC.forEach((c) => map.set(c.id, { ...c, ...map.get(c.id) }));
                return Array.from(map.values());
              });
            }
          })
          .catch(() => {});
      }
    } catch (err) {
      console.warn('Initial data load warning:', err);
    }
  }, [user]);

  useEffect(() => {
    loadInitialData();
    if (typeof window !== 'undefined' && 'contacts' in navigator) {
      setContactPickerAvailable(true);
    }
  }, [loadInitialData]);

  // ─── KEYBOARD SHORTCUTS ───
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (packSelectModalData || showNewCustomerModal || showQuickRestockModal || showScanner || batchModalLineId) {
        if (e.key === 'Escape') {
          setPackSelectModalData(null);
          setShowNewCustomerModal(false);
          setShowQuickRestockModal(false);
          setShowScanner(false);
          setBatchModalLineId(null);
        }
        return;
      }
      if (e.key === 'F1') { e.preventDefault(); itemSearchInputRef.current?.focus(); }
      else if (e.key === 'F2') {
        e.preventDefault();
        if (selectedCustomer) {
          setSelectedCustomer(null);
          setTimeout(() => customerSearchInputRef.current?.focus(), 50);
        } else {
          customerSearchInputRef.current?.focus();
        }
      }
      else if (e.key === 'F3') { e.preventDefault(); setPaymentMethod('cash'); }
      else if (e.key === 'F4') { e.preventDefault(); payAmountInputRef.current?.focus(); }
      else if (e.key === 'F5') { e.preventDefault(); setPayAmount(finalNetAmount); showToast(`💵 සම්පූර්ණ ගෙවීම: Rs.${fmt(finalNetAmount)}`); }
      else if (e.key === 'F6') { e.preventDefault(); setShowScanner(true); }
      else if (e.key === 'F7') { e.preventDefault(); handleSaveInvoice('draft'); }
      else if (e.key === 'F8') { e.preventDefault(); handleSaveInvoice('save'); }
      else if (e.key === 'F9') { e.preventDefault(); handleSaveInvoice('link'); }
      else if (e.key === 'F10') { e.preventDefault(); handleSaveInvoice('print'); }
      else if (e.key === 'Escape') {
        setShowCustomerDropdown(false);
        setShowItemDropdown(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  // ─── MULTI-TOKEN OUT-OF-ORDER SEARCH FILTERS ("සිමෙ ලං" -> "ලංවා සිමෙන්ති") ───
  const filteredCustomers = useMemo(() => {
    const s = customerSearch.trim().toLowerCase();
    if (!s) return allCustomers.slice(0, 30);
    const tokens = s.split(/\s+/).filter(Boolean);
    return allCustomers
      .filter((c) => {
        const full = `${c.name || ''} ${c.phone || ''} ${c.address || ''} ${c.nic || ''}`.toLowerCase();
        return tokens.every((token) => full.includes(token));
      })
      .slice(0, 40);
  }, [allCustomers, customerSearch]);

  const filteredItems = useMemo(() => {
    const s = itemSearch.trim().toLowerCase();
    if (!s) return allItems.slice(0, 25);
    const tokens = s.split(/\s+/).filter(Boolean);
    return allItems
      .filter((i) => {
        const name = (i.name || i.itemName || '').toLowerCase();
        const sinName = (i.sinhalaName || i.itemSinhalaName || i.sinName || '').toLowerCase();
        const barcode = (i.barcode || '').toLowerCase();
        const itemCode = (i.itemCode || '').toLowerCase();
        const loc = getItemLocation(i).toLowerCase();
        const category = (i.category || '').toLowerCase();
        const brand = (i.brand || i.genericName || '').toLowerCase();
        const desc = (i.description || '').toLowerCase();
        const fullText = `${name} ${sinName} ${barcode} ${itemCode} ${loc} ${category} ${brand} ${desc}`;
        return tokens.every((token) => fullText.includes(token));
      })
      .slice(0, 35);
  }, [allItems, itemSearch]);

  // ─── TOTALS & PROFIT CALCULATIONS ───
  const subTotal = useMemo(
    () => safeInvoiceItems.reduce((acc, it) => acc + R2(it.price) * R2(it.qty), 0),
    [safeInvoiceItems]
  );

  const totalDiscount = useMemo(() => {
    const itemDisc = safeInvoiceItems.reduce((acc, it) => acc + R2(it.discountAmount || 0) * R2(it.qty), 0);
    return itemDisc + (subTotal * R2(billDiscountPercent)) / 100;
  }, [safeInvoiceItems, subTotal, billDiscountPercent]);

  const finalNetAmount = useMemo(
    () => Math.max(0, subTotal - totalDiscount - R2(exchangeAmount)),
    [subTotal, totalDiscount, exchangeAmount]
  );

  const balance = useMemo(() => R2(payAmount) - finalNetAmount, [payAmount, finalNetAmount]);

  const invoiceProfitVal = useMemo(() => {
    const totalCost = safeInvoiceItems.reduce(
      (acc, it) => acc + R2(it.cost) * R2(it.qty) * R2(it.packQty || 1),
      0
    );
    return finalNetAmount - totalCost;
  }, [safeInvoiceItems, finalNetAmount]);

  // ─── ADD ITEM TO CART (With Batches, Chosen Pack, Top-of-Cart LIFO Order) ───
  const handleAddItemToCart = (item, chosenTier = defaultPriceType, chosenBatch = null, chosenPack = null) => {
    const currentStock = getItemStock(item);
    if (stockManagement && currentStock <= 0) {
      openQuickRestockModal(item);
      return;
    }

    const itemBatches = buildItemBatches(item, allPurchases);
    const activeBatch =
      chosenBatch ||
      itemBatches.find((b) => b.source === 'purchase' && b.stock > 0) ||
      itemBatches[0];
    const packOptions = getItemPacks(item);

    // If item has multiple packs and no pack was explicitly chosen: OPEN PACK SELECT MODAL!
    if (!chosenPack && packOptions.length > 1) {
      setItemSearch('');
      setShowItemDropdown(false);
      setPackSelectModalData({
        item,
        chosenTier,
        chosenBatch: activeBatch,
        packOptions
      });
      return;
    }

    const activePack = chosenPack || packOptions[0] || { id: 'unit_1', name: 'Unit (×1)', qty: 1, customPrice: 0 };
    const linePrice = getPackPrice(item, chosenTier, activeBatch, activePack);
    const unitCost = activeBatch?.buyingPrice || getItemCost(item);

    setSafeInvoiceItems((prev) => {
      // Find if line with same item + priceTier + pack + batch already exists
      const existIdx = prev.findIndex(
        (x) =>
          x.itemId === item.id &&
          x.priceType === chosenTier &&
          x.packId === activePack.id &&
          x.batchId === activeBatch?.batchId
      );

      if (existIdx >= 0) {
        const existingLine = prev[existIdx];
        const newQty = R2(existingLine.qty + 1);
        if (stockManagement && newQty * (existingLine.packQty || 1) > currentStock) {
          showToast(`⚠️ තොග සීමාව ඉක්මවා ඇත! ඉතිරි: ${currentStock}`);
        }
        const updatedLine = { ...existingLine, qty: newQty };
        // Bring updated item to the TOP of the cart list
        const remaining = prev.filter((_, idx) => idx !== existIdx);
        return [updatedLine, ...remaining];
      }

      const newLine = {
        lineId: `ln_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        itemId: item.id,
        name: item.name || item.itemName || 'Item',
        barcode: item.barcode || item.itemCode || '',
        image: getItemImg(item),
        location: getItemLocation(item),
        priceType: chosenTier,
        baseRetailPrice: activeBatch?.retailPrice || getTierPrice(item, 'retail'),
        baseLoosePrice: activeBatch?.loosePrice || getTierPrice(item, 'loose'),
        baseWholesalePrice: activeBatch?.wholesalePrice || getTierPrice(item, 'wholesale'),
        price: linePrice,
        cost: unitCost,
        qty: 1,
        packId: activePack.id,
        unitName: activePack.name,
        packQty: activePack.qty || 1,
        packs: packOptions,
        batches: itemBatches,
        batchId: activeBatch?.batchId || 'MASTER',
        batchNo: activeBatch?.batchNo || 'ප්‍රධාන තොගය',
        expiryDate: activeBatch?.expiryDate || item.expiryDate || '',
        warranty: activeBatch?.warranty || item.warranty || item.warrantyPeriod || '',
        discountAmount: 0,
        maxStock: currentStock,
      };

      // PREPEND: Last added item appears at the TOP (ඉහලින්)
      return [newLine, ...prev];
    });

    setItemSearch('');
    setShowItemDropdown(false);
    showToast(`✅ ${item.name || item.itemName} (${activePack.name}) බිල්පතට එක් විය!`);
  };

  const handleQuickSetRack = async (itemId, currentLoc) => {
    const newLoc = prompt('📍 භාණ්ඩය තිබෙන ස්ථානය / රාක්ක අංකය ඇතුළත් කරන්න (උදා: Rack A-02):', currentLoc || '');
    if (newLoc === null) return;
    const trimmed = newLoc.trim();
    try {
      await ensureDbOpen();
      await localDb.items.update(itemId, { location: trimmed, rack: trimmed, synced: false });
      setAllItems((prev) => prev.map((it) => (it.id === itemId ? { ...it, location: trimmed, rack: trimmed } : it)));
      setSafeInvoiceItems((prev) => prev.map((l) => (l.itemId === itemId ? { ...l, location: trimmed } : l)));
      if (navigator.onLine && user?.uid) {
        setDoc(doc(db, 'items', String(itemId)), { location: trimmed, rack: trimmed, syncedAt: serverTimestamp() }, { merge: true }).catch(() => {});
      }
      showToast(`📍 රාක්කය "${trimmed}" ලෙස සුරැකිණි!`);
    } catch (e) {
      alert('රාක්කය සුරැකීමේ දෝෂයක්: ' + e.message);
    }
  };

  // Cart Line Updaters
  const updateLine = (lineId, patch) => {
    setSafeInvoiceItems((prev) => prev.map((l) => (l.lineId === lineId ? { ...l, ...patch } : l)));
  };

  const changeLineQty = (lineId, qty) => {
    const q = Math.max(0.01, R2(qty));
    setSafeInvoiceItems((prev) =>
      prev.map((l) => {
        if (l.lineId !== lineId) return l;
        if (stockManagement && l.maxStock != null && q * (l.packQty || 1) > l.maxStock) {
          showToast(`⚠️ තොග සීමාව ඉක්මවා ඇත! ඉතිරි: ${l.maxStock}`);
        }
        return { ...l, qty: q };
      })
    );
  };

  const changeLinePriceType = (lineId, tier) => {
    setSafeInvoiceItems((prev) =>
      prev.map((l) => {
        if (l.lineId !== lineId) return l;
        const currentPack = (l.packs || []).find((p) => p.id === l.packId);
        const itemObj = allItems.find((it) => it.id === l.itemId);
        const batchObj = (l.batches || []).find((b) => b.batchId === l.batchId);
        const nextPrice = getPackPrice(itemObj, tier, batchObj, currentPack || { qty: l.packQty, customPrice: 0 });
        return {
          ...l,
          priceType: tier,
          price: nextPrice
        };
      })
    );
  };

  const changeLinePack = (lineId, packId) => {
    setSafeInvoiceItems((prev) =>
      prev.map((l) => {
        if (l.lineId !== lineId) return l;
        const foundPack = (l.packs || []).find((p) => p.id === packId);
        if (!foundPack) return l;
        const itemObj = allItems.find((it) => it.id === l.itemId);
        const batchObj = (l.batches || []).find((b) => b.batchId === l.batchId);
        const nextPrice = getPackPrice(itemObj, l.priceType, batchObj, foundPack);
        return {
          ...l,
          packId: foundPack.id,
          unitName: foundPack.name,
          packQty: foundPack.qty || 1,
          price: nextPrice
        };
      })
    );
  };

  const changeLineBatch = (lineId, batchId) => {
    setSafeInvoiceItems((prev) =>
      prev.map((l) => {
        if (l.lineId !== lineId) return l;
        const b = (l.batches || []).find((x) => x.batchId === batchId);
        if (!b) return l;
        const currentPack = (l.packs || []).find((p) => p.id === l.packId);
        const itemObj = allItems.find((it) => it.id === l.itemId);
        const nextPrice = getPackPrice(itemObj, l.priceType, b, currentPack || { qty: l.packQty, customPrice: 0 });
        return {
          ...l,
          batchId: b.batchId,
          batchNo: b.batchNo,
          expiryDate: b.expiryDate || '',
          baseRetailPrice: b.retailPrice,
          baseLoosePrice: b.loosePrice,
          baseWholesalePrice: b.wholesalePrice,
          cost: b.buyingPrice,
          price: nextPrice,
          warranty: b.warranty || l.warranty
        };
      })
    );
  };

  const removeCartItem = (lineId) => setSafeInvoiceItems((prev) => prev.filter((l) => l.lineId !== lineId));

  const handleScanResult = (code) => {
    const s = String(code).trim().toLowerCase();
    const found = allItems.find(
      (i) => (i.barcode || '').toLowerCase() === s || (i.itemCode || '').toLowerCase() === s
    );
    if (found) {
      handleAddItemToCart(found);
    } else {
      setItemSearch(code);
      setShowItemDropdown(true);
      showToast(`⚠️ Barcode "${code}" හමු නොවීය`);
    }
  };

  const handleItemSearchKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const s = itemSearch.trim().toLowerCase();
      if (!s) return;
      const exact = allItems.find(
        (i) => (i.barcode || '').toLowerCase() === s || (i.itemCode || '').toLowerCase() === s
      );
      if (exact) handleAddItemToCart(exact);
      else if (filteredItems.length === 1) handleAddItemToCart(filteredItems[0]);
    } else if (e.key === 'ArrowDown' && showItemDropdown) {
      e.preventDefault();
      setActiveItemIdx((p) => (p + 1) % Math.max(1, filteredItems.length));
    } else if (e.key === 'ArrowUp' && showItemDropdown) {
      e.preventDefault();
      setActiveItemIdx((p) => (p - 1 + filteredItems.length) % Math.max(1, filteredItems.length));
    }
  };

  // ─── QUICK RESTOCK ENGINE ───
  const openQuickRestockModal = (item) => {
    setRestockItem(item);
    setRestockQty(10);
    setRestockBuyingPrice(getItemCost(item));
    setRestockSellingPrice(getTierPrice(item, 'retail'));
    setRestockWholesalePrice(getTierPrice(item, 'wholesale'));
    setRestockLoosePrice(getTierPrice(item, 'loose'));
    setRestockBatchNo(`BATCH-${localISODate().replace(/-/g, '')}`);
    setRestockExpiryDate(item.expiryDate || '');
    setRestockRack(getItemLocation(item));
    setRestockSupplierId('');
    setRestockPaymentMethod('cash');
    setShowQuickRestockModal(true);
    setShowItemDropdown(false);
  };

  const handleSaveQuickRestock = async (andAddToCart = true) => {
    if (!restockItem) return;
    const addQty = R2(restockQty);
    if (addQty <= 0) {
      alert('කරුණාකර මිලදී ගන්නා ප්‍රමාණය ඇතුළත් කරන්න!');
      return;
    }
    setIsRestocking(true);
    try {
      await ensureDbOpen();
      const currentUid = user?.uid || 'offline_user';
      const currentUserEmail = user?.email || 'admin@pos.local';
      const nowIso = new Date().toISOString();
      const purId = `purchase_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      const newStock = getItemStock(restockItem) + addQty;
      const totalCost = addQty * R2(restockBuyingPrice);

      const newBatchEntry = {
        id: purId,
        batchNo: restockBatchNo || `B-${Date.now().toString().slice(-4)}`,
        date: localISODate(),
        expiryDate: restockExpiryDate || '',
        stock: addQty,
        qty: addQty,
        remainingQty: addQty,
        buyingPrice: R2(restockBuyingPrice),
        buyingNetPrice: R2(restockBuyingPrice),
        retailPrice: R2(restockSellingPrice),
        retailYourPrice: R2(restockSellingPrice),
        wholesalePrice: R2(restockWholesalePrice || restockSellingPrice),
        wholesaleYourPrice: R2(restockWholesalePrice || restockSellingPrice),
        loosePrice: R2(restockLoosePrice || restockSellingPrice),
        looseYourPrice: R2(restockLoosePrice || restockSellingPrice),
      };

      const existingBatches = Array.isArray(restockItem.batches) ? restockItem.batches : [];
      const updatedItemFields = {
        stock: newStock,
        currentStock: newStock,
        buyingPrice: R2(restockBuyingPrice),
        buyingNetPrice: R2(restockBuyingPrice),
        sellingPriceRetail: R2(restockSellingPrice),
        retailPrice: R2(restockSellingPrice),
        retailYourPrice: R2(restockSellingPrice),
        wholesalePrice: R2(restockWholesalePrice || restockSellingPrice),
        wholesaleYourPrice: R2(restockWholesalePrice || restockSellingPrice),
        loosePrice: R2(restockLoosePrice || restockSellingPrice),
        looseYourPrice: R2(restockLoosePrice || restockSellingPrice),
        location: restockRack || getItemLocation(restockItem),
        rack: restockRack || getItemLocation(restockItem),
        batches: [newBatchEntry, ...existingBatches],
        synced: false,
        updatedAt: nowIso
      };

      await localDb.items.update(restockItem.id, updatedItemFields);

      const purchaseDoc = {
        id: purId,
        docId: purId,
        uid: currentUid,
        userId: currentUid,
        type: 'purchase',
        date: localISODate(),
        refNo: restockBatchNo || '',
        supplierId: restockSupplierId || 'cash_supplier',
        supplierName: suppliers.find((s) => s.id === restockSupplierId)?.name || 'Quick POS Purchase',
        items: [
          {
            id: restockItem.id,
            itemId: restockItem.id,
            name: restockItem.name || restockItem.itemName,
            barcode: restockItem.barcode || '',
            batchNo: newBatchEntry.batchNo,
            expiryDate: restockExpiryDate || '',
            qty: addQty,
            remainingQty: addQty,
            buyingPrice: R2(restockBuyingPrice),
            buyingNetPrice: R2(restockBuyingPrice),
            retailPrice: R2(restockSellingPrice),
            retailYourPrice: R2(restockSellingPrice),
            wholesalePrice: R2(restockWholesalePrice || restockSellingPrice),
            wholesaleYourPrice: R2(restockWholesalePrice || restockSellingPrice),
            loosePrice: R2(restockLoosePrice || restockSellingPrice),
            looseYourPrice: R2(restockLoosePrice || restockSellingPrice),
            totalCost
          }
        ],
        totalAmount: totalCost,
        paidAmount: restockPaymentMethod === 'cash' ? totalCost : 0,
        balanceAmount: restockPaymentMethod === 'cash' ? 0 : totalCost,
        currentBalance: restockPaymentMethod === 'cash' ? 0 : totalCost,
        paymentMethod: restockPaymentMethod,
        notes: 'POS Quick Restock',
        createdAt: nowIso,
        updatedAt: nowIso,
        createdBy: currentUserEmail,
        synced: false
      };

      if (localDb.purchases) await localDb.purchases.put(purchaseDoc);

      if (navigator.onLine && currentUid !== 'offline_user') {
        (async () => {
          try {
            const batch = writeBatch(db);
            batch.set(doc(db, 'items', String(restockItem.id)), {
              ...updatedItemFields,
              stock: increment(addQty),
              currentStock: increment(addQty),
              syncedAt: serverTimestamp()
            }, { merge: true });
            batch.set(doc(db, 'purchases', purId), { ...purchaseDoc, synced: true, serverCreatedAt: serverTimestamp() });
            await batch.commit();
            await localDb.items.update(restockItem.id, { synced: true });
          } catch (_) {}
        })();
      }

      const updatedItem = { ...restockItem, ...updatedItemFields };
      setAllItems((prev) => prev.map((it) => (it.id === restockItem.id ? updatedItem : it)));
      setAllPurchases((prev) => [purchaseDoc, ...prev]);
      setShowQuickRestockModal(false);
      showToast(`📦 තොග එකතු විය! නව තොගය: ${newStock}`);

      if (andAddToCart) {
        handleAddItemToCart(updatedItem, defaultPriceType);
      }
    } catch (err) {
      alert('තොග මිලදී ගැනීම සුරැකීමේ දෝෂයක්: ' + err.message);
    } finally {
      setIsRestocking(false);
    }
  };

  // ─── NEW CUSTOMER CREATION ───
  const handleShowNewCustomerWithPreFill = (text) => {
    const isNum = /^[\d+\-\s]+$/.test(text);
    setNewCustomer({
      name: isNum ? '' : text,
      phone: isNum ? text : '+94',
      address: '',
      creditLimit: 0,
      profilePicture: ''
    });
    setShowCustomerDropdown(false);
    setShowNewCustomerModal(true);
  };

  const handlePickContact = async () => {
    if (!('contacts' in navigator)) return;
    try {
      const contacts = await navigator.contacts.select(['name', 'tel'], { multiple: false });
      if (contacts?.[0]) {
        setNewCustomer((p) => ({
          ...p,
          name: contacts[0].name?.[0] || p.name,
          phone: contacts[0].tel?.[0] || p.phone
        }));
      }
    } catch (_) {}
  };

  const handlePhotoCapture = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const b64 = await compressImage(file);
      setNewCustomer((p) => ({ ...p, profilePicture: b64 }));
    } catch (_) {}
  };

  const handleCreateCustomer = async () => {
    const custName = (newCustomer.name || '').trim();
    const custPhone = (newCustomer.phone || '').trim();
    if (!custName || !custPhone || custPhone === '+94') {
      return alert('කරුණාකර පාරිබෝගිකයාගේ නම සහ දුරකථන අංකය ඇතුළත් කරන්න!');
    }
    setSaving(true);
    try {
      await ensureDbOpen();
      const currentUid = user?.uid || 'offline_user';
      const custId = doc(collection(db, 'customers')).id;
      const nowIso = new Date().toISOString();
      const cd = {
        id: custId,
        customerId: custId,
        uid: currentUid,
        name: custName,
        phone: custPhone,
        address: (newCustomer.address || '').trim(),
        creditLimit: R2(newCustomer.creditLimit),
        currentBalance: 0,
        balance: 0,
        advanceBalance: 0,
        excessAmount: 0,
        profilePicture: newCustomer.profilePicture || '',
        synced: 0,
        _synced: false,
        createdAt: nowIso,
        updatedAt: nowIso
      };
      setSelectedCustomer(cd);
      setAllCustomers((prev) => [cd, ...prev.filter((c) => c.id !== custId)]);
      setShowNewCustomerModal(false);
      setNewCustomer({ name: '', phone: '+94', address: '', creditLimit: 0, profilePicture: '' });
      showToast('✅ පාරිබෝගිකයා PC Hard Disk සහ Cloud හි සුරැකිණි!');

      if (localDb?.customers) await localDb.customers.put(cd);

      (async () => {
        try {
          if (user?.uid && navigator.onLine) {
            await setDoc(
              doc(db, 'customers', custId),
              { ...cd, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
              { merge: true }
            );
            if (localDb?.customers) await localDb.customers.update(custId, { synced: 1, _synced: true });
          }
        } catch (e) {
          console.warn('Cloud customer sync deferred:', e);
        }
      })();
    } catch (err) {
      alert('පාරිබෝගිකයා සුරැකීමේ දෝෂයක්: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  const openCustomerDetail = (id, e) => {
    if (e) e.stopPropagation();
    router.push(`/customers/view?id=${encodeURIComponent(id)}`);
  };

  // ─── SAVE INVOICE ───
  const handleSaveInvoice = async (mode = 'save') => {
    if (!safeInvoiceItems.length) {
      alert('කරුණාකර බිල්පතට භාණ්ඩයක් ඇතුළත් කරන්න!');
      return;
    }
    setSaving(true);
    try {
      await ensureDbOpen();
      const currentUid = user?.uid || 'offline_user';
      const currentUserEmail = user?.email || 'admin@pos.local';
      const nowIso = new Date().toISOString();
      const invId = `inv_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      const netPay = R2(payAmount);
      const isDraft = mode === 'draft';

      const cleanLines = safeInvoiceItems.map((l) => ({
        itemId: l.itemId,
        name: l.name,
        barcode: l.barcode,
        image: l.image,
        location: l.location || '',
        priceType: l.priceType,
        price: R2(l.price),
        cost: R2(l.cost),
        qty: R2(l.qty),
        unitName: l.unitName,
        packQty: R2(l.packQty || 1),
        totalUnitsDeducted: R2(l.qty) * R2(l.packQty || 1),
        batchId: l.batchId || '',
        batchNo: l.batchNo || '',
        expiryDate: l.expiryDate || '',
        warranty: l.warranty || '',
        discountAmount: R2(l.discountAmount || 0),
        total: R2(l.price) * R2(l.qty)
      }));

      const invoiceData = {
        id: invId,
        docId: invId,
        uid: currentUid,
        invoiceNumber: `INV-${Date.now().toString().slice(-6)}`,
        date: localISODate(),
        time: new Date().toLocaleTimeString(),
        customerId: selectedCustomer?.id || 'cash_customer',
        customerName: selectedCustomer?.name || 'Cash Customer',
        customerPhone: selectedCustomer?.phone || '',
        items: cleanLines,
        subTotal,
        discountTotal: totalDiscount,
        exchangeAmount: R2(exchangeAmount),
        netAmount: finalNetAmount,
        paidAmount: netPay,
        balance,
        paymentMethod,
        bankAccountId: selectedBankAccountId || '',
        notes: invoiceRemark || '',
        status: isDraft ? 'draft' : 'completed',
        profit: invoiceProfitVal,
        createdAt: nowIso,
        updatedAt: nowIso,
        createdBy: currentUserEmail,
        synced: false
      };

      if (localDb.invoices) await localDb.invoices.put(invoiceData);

      if (!isDraft && stockManagement) {
        for (const line of cleanLines) {
          const localItem = await localDb.items.get(line.itemId);
          if (localItem) {
            const deduct = line.totalUnitsDeducted;
            const newStock = getItemStock(localItem) - deduct;
            await localDb.items.update(localItem.id, {
              stock: newStock,
              currentStock: newStock,
              updatedAt: nowIso,
              synced: false
            });
          }
        }
      }

      if (!isDraft && selectedCustomer && isPersistedCustomer(selectedCustomer) && balance < 0) {
        const debt = Math.abs(balance);
        const nb = R2(selectedCustomer.currentBalance ?? selectedCustomer.balance ?? 0) + debt;
        await localDb.customers.update(selectedCustomer.id, {
          currentBalance: nb,
          balance: nb,
          updatedAt: nowIso,
          synced: 0
        });
      }

      if (navigator.onLine && currentUid !== 'offline_user') {
        (async () => {
          try {
            const batch = writeBatch(db);
            batch.set(doc(db, 'invoices', invId), {
              ...invoiceData,
              synced: true,
              serverCreatedAt: serverTimestamp()
            });

            if (!isDraft && stockManagement) {
              for (const line of cleanLines) {
                batch.set(
                  doc(db, 'items', String(line.itemId)),
                  {
                    stock: increment(-line.totalUnitsDeducted),
                    currentStock: increment(-line.totalUnitsDeducted),
                    syncedAt: serverTimestamp()
                  },
                  { merge: true }
                );
              }
            }

            if (!isDraft && selectedCustomer && isPersistedCustomer(selectedCustomer) && balance < 0) {
              batch.set(
                doc(db, 'customers', String(selectedCustomer.id)),
                {
                  currentBalance: increment(Math.abs(balance)),
                  balance: increment(Math.abs(balance)),
                  syncedAt: serverTimestamp()
                },
                { merge: true }
              );
            }
            await batch.commit();
            if (localDb.invoices) await localDb.invoices.update(invId, { synced: true });
          } catch (_) {}
        })();
      }

      showToast('✅ බිල්පත සාර්ථකව සුරැකිණි!');
      if (mode === 'print') window.print();
      else if (mode === 'link' && selectedCustomer?.phone) {
        const cleanPhone = selectedCustomer.phone.replace(/[^0-9]/g, '');
        const msg = encodeURIComponent(
          `ගරු ${selectedCustomer.name},\nඔබගේ බිල්පත #${invoiceData.invoiceNumber}\nමුදල: Rs.${fmt(finalNetAmount)}\nස්තූතියි!`
        );
        window.open(`https://wa.me/${cleanPhone}?text=${msg}`, '_blank');
      }

      setSafeInvoiceItems([]);
      setSelectedCustomer(null);
      setPayAmount(0);
      setBillDiscountPercent(0);
      setExchangeAmount(0);
      setInvoiceRemark('');
      loadInitialData();
    } catch (err) {
      alert('බිල්පත සුරැකීමේ දෝෂයක්: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  const activeBatchLine = useMemo(
    () => safeInvoiceItems.find((l) => l.lineId === batchModalLineId) || null,
    [safeInvoiceItems, batchModalLineId]
  );

  return (
    <div style={{ maxWidth: 1420, margin: '0 auto', padding: '10px 14px', fontFamily: 'system-ui, -apple-system, sans-serif' }}>
      {toastMsg && (
        <div className="no-print" style={{ position: 'fixed', bottom: 25, right: 25, zIndex: 100000, background: '#0f172a', color: 'white', padding: '12px 24px', borderRadius: 10, boxShadow: '0 10px 25px rgba(0,0,0,0.3)', fontWeight: 'bold', fontSize: 14 }}>
          {toastMsg}
        </div>
      )}

      {/* ─── TOP HEADER BAR ─── */}
      <div className="no-print" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, background: 'white', padding: '10px 16px', borderRadius: 12, boxShadow: '0 1px 3px rgba(0,0,0,0.08)', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <h2 style={{ margin: 0, fontSize: 18, color: '#0f172a' }}>🛒 POS Billing</h2>
          <span style={{ fontSize: 11, background: '#eff6ff', color: '#2563eb', padding: '4px 8px', borderRadius: 6, fontWeight: 'bold' }}>
            {typeof window !== 'undefined' && navigator.onLine ? '🟢 Online' : '🟠 Offline'}
          </span>
        </div>

        {/* GLOBAL RETAIL / LOOSE / WHOLESALE SELECTOR */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, background: '#f1f5f9', padding: 4, borderRadius: 10 }}>
          {[
            { id: 'retail', label: '🏪 RETAIL (සිල්ලර)', color: '#2563eb' },
            { id: 'loose', label: '📦 LOOSE (ලූස්)', color: '#ea580c' },
            { id: 'wholesale', label: '🏭 WHOLESALE (තොග)', color: '#7c3aed' }
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setDefaultPriceType(t.id)}
              style={{
                padding: '7px 14px',
                fontSize: 12,
                fontWeight: 800,
                borderRadius: 8,
                border: 'none',
                cursor: 'pointer',
                background: defaultPriceType === t.id ? t.color : 'transparent',
                color: defaultPriceType === t.id ? 'white' : '#475569',
                transition: 'all 0.15s'
              }}
            >
              {t.label}
            </button>
          ))}
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 'bold', color: '#334155', cursor: 'pointer' }}>
          <input type="checkbox" checked={stockManagement} onChange={(e) => setStockManagement(e.target.checked)} />
          තොග පාලනය (Stock On/Off)
        </label>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1.38fr 1fr', gap: 16 }}>
        {/* ═══════ LEFT COLUMN: SEARCH + CART ═══════ */}
        <div>
          {/* SEARCH BAR (MOBILE VISIBLE WITH 16PX FONT & OUT-OF-ORDER SEARCH) */}
          <div className="no-print" style={{ position: 'relative', marginBottom: 12 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <div style={{ position: 'relative', flex: 1 }}>
                <input
                  ref={itemSearchInputRef}
                  value={itemSearch}
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck="false"
                  onChange={(e) => {
                    setItemSearch(e.target.value);
                    setShowItemDropdown(true);
                    setActiveItemIdx(0);
                  }}
                  onFocus={() => setShowItemDropdown(true)}
                  onKeyDown={handleItemSearchKeyDown}
                  placeholder="භාණ්ඩයේ නම (උදා: සිමෙ ලං), Barcode හෝ රාක්කය... [F1]"
                  style={{
                    width: '100%',
                    padding: '13px 48px 13px 14px',
                    borderRadius: 10,
                    border: '2px solid #3b82f6',
                    fontSize: 16,
                    color: '#0f172a',
                    fontWeight: 700,
                    background: '#ffffff',
                    boxSizing: 'border-box',
                    outline: 'none'
                  }}
                />
                <span style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', fontSize: 11, color: '#64748b', fontWeight: 800, background: '#f1f5f9', padding: '3px 6px', borderRadius: 4 }}>
                  F1
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowScanner(true)}
                title="ජංගම දුරකථන Barcode Scanner [F6]"
                style={{ padding: '0 18px', background: 'linear-gradient(135deg,#f59e0b,#d97706)', color: 'white', border: 'none', borderRadius: 10, fontSize: 15, fontWeight: 800, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}
              >
                📷 Scan
              </button>
            </div>

            {/* ITEM SEARCH DROPDOWN */}
            {showItemDropdown && (
              <div style={{ position: 'absolute', top: '105%', left: 0, right: 0, zIndex: 9000, background: 'white', borderRadius: 12, border: '2px solid #cbd5e1', boxShadow: '0 12px 30px rgba(0,0,0,0.18)', maxHeight: 420, overflowY: 'auto' }}>
                <div style={{ padding: '8px 14px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#475569', fontWeight: 'bold', position: 'sticky', top: 0, zIndex: 2 }}>
                  <span>📦 භාණ්ඩ {filteredItems.length} ක් හමුවිය {itemSearch.trim() && `("${itemSearch.trim()}")`}</span>
                  <button onClick={() => setShowItemDropdown(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 16, color: '#64748b' }}>✕</button>
                </div>

                {filteredItems.map((item, idx) => {
                  const stock = getItemStock(item);
                  const isOut = stock <= 0;
                  const loc = getItemLocation(item);
                  const itemBatches = buildItemBatches(item, allPurchases);
                  const rPrice = getTierPrice(item, 'retail');
                  const lPrice = getTierPrice(item, 'loose');
                  const wPrice = getTierPrice(item, 'wholesale');
                  const itemPacks = getItemPacks(item);
                  const hasMultiPacks = itemPacks.length > 1;

                  return (
                    <div
                      key={item.id}
                      onClick={() => handleAddItemToCart(item, defaultPriceType)}
                      style={{ padding: '10px 14px', borderBottom: '1px solid #f1f5f9', display: 'flex', gap: 12, alignItems: 'center', cursor: 'pointer', background: idx === activeItemIdx ? '#eff6ff' : 'white' }}
                    >
                      <img
                        src={getItemImg(item)}
                        alt=""
                        onError={(e) => onImgErr(e, 'item')}
                        onClick={(e) => {
                          e.stopPropagation();
                          const img = getItemImg(item);
                          if (img !== DAI) setPopupImage(img);
                        }}
                        style={{ width: 54, height: 54, borderRadius: 10, objectFit: 'cover', border: '2px solid #e2e8f0', flexShrink: 0 }}
                      />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 800, fontSize: 15, color: '#0f172a', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span>{item.name || item.itemName}</span>
                          {loc ? (
                            <span style={{ fontSize: 11, background: '#f3e8ff', color: '#6b21a8', padding: '2px 8px', borderRadius: 6, fontWeight: 800 }}>
                              📍 රාක්කය: {loc}
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleQuickSetRack(item.id, '');
                              }}
                              style={{ fontSize: 10, background: '#f8fafc', color: '#64748b', border: '1px dashed #cbd5e1', padding: '1px 6px', borderRadius: 4, cursor: 'pointer' }}
                            >
                              📍 +Rack
                            </button>
                          )}
                        </div>

                        {/* Price Badges */}
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                          <span
                            onClick={(e) => { e.stopPropagation(); handleAddItemToCart(item, 'retail'); }}
                            style={{ fontSize: 11, background: '#dbeafe', color: '#1e40af', padding: '2px 7px', borderRadius: 5, fontWeight: 700 }}
                          >
                            🏪 Retail: Rs.{fmt(rPrice)}
                          </span>
                          <span
                            onClick={(e) => { e.stopPropagation(); handleAddItemToCart(item, 'loose'); }}
                            style={{ fontSize: 11, background: '#ffedd5', color: '#c2410c', padding: '2px 7px', borderRadius: 5, fontWeight: 700 }}
                          >
                            📦 Loose: Rs.{fmt(lPrice)}
                          </span>
                          <span
                            onClick={(e) => { e.stopPropagation(); handleAddItemToCart(item, 'wholesale'); }}
                            style={{ fontSize: 11, background: '#f3e8ff', color: '#6b21a8', padding: '2px 7px', borderRadius: 5, fontWeight: 700 }}
                          >
                            🏭 Wholesale: Rs.{fmt(wPrice)}
                          </span>
                          <span style={{ fontSize: 11, background: '#fef3c7', color: '#92400e', padding: '2px 7px', borderRadius: 5, fontWeight: 700 }}>
                            📦 Batches: {itemBatches.length}
                          </span>
                        </div>

                        {/* Quick Pack / Unit direct buttons in search result */}
                        {hasMultiPacks && (
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6, alignItems: 'center' }}>
                            <span style={{ fontSize: 11, fontWeight: 800, color: '#0891b2' }}>📦 ඒකකය තෝරන්න:</span>
                            {itemPacks.map((pk) => (
                              <button
                                key={pk.id}
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleAddItemToCart(item, defaultPriceType, null, pk);
                                }}
                                style={{
                                  fontSize: 11,
                                  padding: '3px 8px',
                                  borderRadius: 6,
                                  border: '1px solid #06b6d4',
                                  background: '#ecfeff',
                                  color: '#0e7490',
                                  fontWeight: 800,
                                  cursor: 'pointer'
                                }}
                              >
                                📦 {pk.name}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 5, flexShrink: 0 }}>
                        <span style={{ fontSize: 12, fontWeight: 800, padding: '3px 9px', borderRadius: 6, background: isOut ? '#fef2f2' : '#f0fdf4', color: isOut ? '#dc2626' : '#16a34a' }}>
                          Stock: {stock}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openQuickRestockModal(item);
                          }}
                          style={{ background: '#2563eb', color: 'white', border: 'none', padding: '4px 8px', borderRadius: 6, fontSize: 11, fontWeight: 'bold', cursor: 'pointer' }}
                        >
                          ➕ තොග ගන්න
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* ─── CART ITEMS LIST (LIFO Order: Newest on Top) ─── */}
          <div style={{ background: 'white', borderRadius: 12, padding: 12, boxShadow: '0 1px 3px rgba(0,0,0,0.08)' }}>
            {!safeInvoiceItems.length ? (
              <div style={{ textAlign: 'center', padding: 45, color: '#94a3b8', fontSize: 15 }}>
                🛒 බිල්පත හිස්. භාණ්ඩයක් සොයන්න [F1] හෝ 📷 Scan කරන්න [F6].
              </div>
            ) : (
              safeInvoiceItems.map((l, idx) => {
                const expBadge = getExpiryBadge(l.expiryDate);
                const hasPacks = Array.isArray(l.packs) && l.packs.length > 1;

                return (
                  <div key={l.lineId} style={{ border: '1px solid #e2e8f0', borderRadius: 12, padding: 12, marginBottom: 10, background: '#ffffff' }}>
                    {/* ROW 1: Image + Title + Location + Unit Price + Qty Stepper + Total + Delete */}
                    <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                      <img
                        src={l.image || DAI}
                        alt=""
                        onError={(e) => onImgErr(e, 'item')}
                        onClick={() => { if (l.image && l.image !== DAI) setPopupImage(l.image); }}
                        style={{ width: 56, height: 56, borderRadius: 10, objectFit: 'cover', border: '2px solid #cbd5e1', cursor: 'pointer', flexShrink: 0 }}
                      />
                      <div style={{ flex: 1, minWidth: 160 }}>
                        <div style={{ fontWeight: 800, fontSize: 15, color: '#0f172a' }}>
                          {idx + 1}. {l.name}
                        </div>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4, alignItems: 'center' }}>
                          {l.barcode && <span style={{ fontSize: 11, color: '#64748b' }}>#{l.barcode}</span>}
                          <span
                            onClick={() => handleQuickSetRack(l.itemId, l.location)}
                            title="රාක්ක අංකය වෙනස් කිරීමට Click කරන්න"
                            style={{ fontSize: 11, background: l.location ? '#f3e8ff' : '#f1f5f9', color: l.location ? '#6b21a8' : '#64748b', padding: '2px 8px', borderRadius: 6, fontWeight: 800, cursor: 'pointer' }}
                          >
                            📍 {l.location ? `රාක්කය: ${l.location}` : '+ රාක්කය එක් කරන්න'}
                          </span>
                          {expBadge && (
                            <span style={{ fontSize: 11, background: expBadge.bg, color: expBadge.color, padding: '2px 7px', borderRadius: 6, fontWeight: 800 }}>
                              {expBadge.label}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Editable Unit Price */}
                      <div style={{ textAlign: 'right' }}>
                        <div style={{ fontSize: 10, color: '#64748b', fontWeight: 700 }}>ඒකක මිල (Rs.)</div>
                        <input
                          type="number"
                          value={l.price}
                          onChange={(e) => updateLine(l.lineId, { price: R2(e.target.value) })}
                          onFocus={onFocusSel}
                          style={{ width: 88, padding: '5px 6px', textAlign: 'right', fontWeight: 800, fontSize: 14, border: '1px solid #93c5fd', borderRadius: 6 }}
                        />
                      </div>

                      {/* Qty Stepper */}
                      <div style={{ display: 'inline-flex', alignItems: 'center', border: '2px solid #3b82f6', borderRadius: 8, overflow: 'hidden', background: '#eff6ff' }}>
                        <button type="button" onClick={() => changeLineQty(l.lineId, l.qty - 1)} style={{ padding: '6px 11px', border: 'none', background: '#dbeafe', cursor: 'pointer', fontWeight: 900, fontSize: 15 }}>−</button>
                        <input
                          type="number"
                          value={l.qty}
                          onChange={(e) => changeLineQty(l.lineId, e.target.value)}
                          onFocus={onFocusSel}
                          style={{ width: 48, textAlign: 'center', border: 'none', background: 'transparent', fontWeight: 900, fontSize: 15, outline: 'none' }}
                        />
                        <button type="button" onClick={() => changeLineQty(l.lineId, l.qty + 1)} style={{ padding: '6px 11px', border: 'none', background: '#dbeafe', cursor: 'pointer', fontWeight: 900, fontSize: 15 }}>+</button>
                      </div>

                      {/* Line Total */}
                      <div style={{ textAlign: 'right', minWidth: 90 }}>
                        <div style={{ fontWeight: 900, fontSize: 17, color: '#1e40af' }}>Rs.{fmt(l.price * l.qty)}</div>
                        {l.packQty !== 1 && (
                          <div style={{ fontSize: 10, color: '#0891b2', fontWeight: 700 }}>
                            මුළු ඒකක: {R2(l.qty * l.packQty)}
                          </div>
                        )}
                      </div>

                      <button type="button" onClick={() => removeCartItem(l.lineId)} style={{ background: '#fee2e2', border: 'none', color: '#dc2626', borderRadius: 8, width: 32, height: 32, fontSize: 16, cursor: 'pointer', fontWeight: 'bold' }}>✕</button>
                    </div>

                    {/* ROW 2: PRICE TIERS + (ONLY SAVED PACKS IF EXIST) + BATCHES */}
                    <div className="no-print" style={{ display: 'grid', gridTemplateColumns: hasPacks ? 'repeat(auto-fit, minmax(180px, 1fr))' : 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8, marginTop: 10, paddingTop: 8, borderTop: '1px dashed #e2e8f0' }}>
                      {/* Price Tier Selector */}
                      <div>
                        <div style={{ fontSize: 10, fontWeight: 800, color: '#64748b', marginBottom: 3 }}>මිල කාණ්ඩය (Price Tier)</div>
                        <div style={{ display: 'flex', gap: 4 }}>
                          {[
                            { id: 'retail', label: 'RETAIL', color: '#2563eb' },
                            { id: 'loose', label: 'LOOSE', color: '#ea580c' },
                            { id: 'wholesale', label: 'WHOLESALE', color: '#7c3aed' }
                          ].map((tier) => (
                            <button
                              key={tier.id}
                              type="button"
                              onClick={() => changeLinePriceType(l.lineId, tier.id)}
                              style={{
                                flex: 1,
                                padding: '6px 4px',
                                fontSize: 10,
                                fontWeight: 900,
                                borderRadius: 6,
                                border: l.priceType === tier.id ? `2px solid ${tier.color}` : '1px solid #cbd5e1',
                                background: l.priceType === tier.id ? tier.color : '#f8fafc',
                                color: l.priceType === tier.id ? 'white' : '#475569',
                                cursor: 'pointer'
                              }}
                            >
                              {tier.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* 📦 PACK / UNIT SELECTOR: STRICTLY ONLY IF ITEM HAS CONFIGURED/SAVED PACKS */}
                      {hasPacks && (
                        <div>
                          <div style={{ fontSize: 10, fontWeight: 800, color: '#0891b2', marginBottom: 3 }}>📦 Pack / Unit තෝරන්න:</div>
                          <select
                            value={l.packId}
                            onChange={(e) => changeLinePack(l.lineId, e.target.value)}
                            style={{ width: '100%', padding: '6px 8px', borderRadius: 6, border: '2px solid #06b6d4', background: '#ecfeff', color: '#0e7490', fontSize: 12, fontWeight: 800, cursor: 'pointer' }}
                          >
                            {l.packs.map((p) => (
                              <option key={p.id} value={p.id}>
                                📦 {p.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {/* Batches Selector */}
                      <div>
                        <div style={{ fontSize: 10, fontWeight: 800, color: '#b45309', marginBottom: 3 }}>
                          📦 Batches (තොග කාණ්ඩ: {(l.batches || []).length})
                        </div>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <select
                            value={l.batchId}
                            onChange={(e) => changeLineBatch(l.lineId, e.target.value)}
                            style={{ flex: 1, padding: '6px 8px', borderRadius: 6, border: '2px solid #f59e0b', background: '#fffbeb', color: '#92400e', fontSize: 12, fontWeight: 800, cursor: 'pointer' }}
                          >
                            {(l.batches || []).map((b) => (
                              <option key={b.batchId} value={b.batchId}>
                                🏷️ {b.batchNo} | Stock:{b.stock} | Rs.{fmt(b.retailPrice)} {b.expiryDate ? `| Exp:${b.expiryDate}` : ''}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => setBatchModalLineId(l.lineId)}
                            title="සියලුම Batches ලැයිස්තුව බලන්න"
                            style={{ padding: '6px 10px', borderRadius: 6, border: '2px solid #f59e0b', background: '#fef3c7', color: '#92400e', fontWeight: 900, fontSize: 11, cursor: 'pointer', flexShrink: 0 }}
                          >
                            📦 තෝරන්න
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* ROW 3: WARRANTY SELECTOR & SERIAL NUMBER */}
                    <div className="no-print" style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center', flexWrap: 'wrap', background: '#f8fafc', padding: '6px 8px', borderRadius: 8 }}>
                      <span style={{ fontSize: 11, fontWeight: 800, color: '#0f766e' }}>🛡️ වගකීම (Warranty):</span>
                      <select
                        value={WARRANTY_PRESETS.includes(l.warranty) ? l.warranty : ''}
                        onChange={(e) => updateLine(l.lineId, { warranty: e.target.value })}
                        style={{ padding: '5px 8px', borderRadius: 6, border: '1px solid #99f6e4', background: '#f0fdfa', color: '#0f766e', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}
                      >
                        <option value="">-- වගකීම් කාලය තෝරන්න --</option>
                        {WARRANTY_PRESETS.filter(Boolean).map((w) => (
                          <option key={w} value={w}>{w}</option>
                        ))}
                      </select>
                      <input
                        value={l.warranty || ''}
                        onChange={(e) => updateLine(l.lineId, { warranty: e.target.value })}
                        placeholder="වගකීම් විස්තරය හෝ Serial / IMEI අංකය..."
                        style={{ flex: 1, minWidth: 160, padding: '5px 10px', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 12 }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* ═══════ RIGHT COLUMN: CUSTOMER + TOTALS + PAYMENT ═══════ */}
        <div>
          {/* CUSTOMER SECTION */}
          <div className="no-print" style={{ background: 'white', padding: 12, borderRadius: 12, marginBottom: 14, boxShadow: '0 1px 3px rgba(0,0,0,0.08)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <span style={{ fontSize: 13, fontWeight: 'bold', color: '#64748b' }}>👤 පාරිබෝගිකයා [F2]</span>
              <button
                type="button"
                onClick={() => handleShowNewCustomerWithPreFill('')}
                style={{ background: '#eff6ff', color: '#2563eb', border: '1px solid #bfdbfe', borderRadius: 6, padding: '3px 10px', fontSize: 12, fontWeight: 800, cursor: 'pointer' }}
              >
                ➕ නව පාරිබෝගිකයෙකු
              </button>
            </div>

            {selectedCustomer ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <img
                  src={getCustImg(selectedCustomer)}
                  alt=""
                  onError={(e) => onImgErr(e, 'a')}
                  onClick={() => { const img = getCustImg(selectedCustomer); if (img !== DA) setPopupImage(img); }}
                  style={{ width: 54, height: 54, borderRadius: '50%', objectFit: 'cover', border: '3px solid #3b82f6', cursor: 'pointer' }}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span
                      onClick={(e) => isPersistedCustomer(selectedCustomer) && openCustomerDetail(selectedCustomer.id, e)}
                      style={{ fontWeight: 800, fontSize: 16, color: '#2563eb', cursor: 'pointer' }}
                    >
                      {selectedCustomer.name} ↗
                    </span>
                    {isPersistedCustomer(selectedCustomer) && (
                      <button
                        type="button"
                        onClick={(e) => openCustomerDetail(selectedCustomer.id, e)}
                        style={{ background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '2px 8px', borderRadius: 4, fontSize: 11, fontWeight: 800, cursor: 'pointer' }}
                      >
                        👤 විස්තර ↗
                      </button>
                    )}
                  </div>
                  {selectedCustomer.phone && <div style={{ fontSize: 13, color: '#64748b' }}>📞 {selectedCustomer.phone}</div>}
                  <div style={{ fontSize: 12, marginTop: 2 }}>
                    {(() => {
                      const st = getBalSt(selectedCustomer.currentBalance);
                      return <span style={{ color: st.color, fontWeight: 'bold' }}>{st.icon} {st.text}</span>;
                    })()}
                  </div>
                </div>
                <button
                  onClick={() => setSelectedCustomer(null)}
                  style={{ background: '#fee2e2', color: '#dc2626', border: 'none', padding: '6px 12px', borderRadius: 6, cursor: 'pointer', fontWeight: 'bold', fontSize: 12 }}
                >
                  මාරු කරන්න
                </button>
              </div>
            ) : (
              <div ref={customerSearchContainerRef} style={{ position: 'relative' }}>
                <input
                  ref={customerSearchInputRef}
                  placeholder="පාරිබෝගිකයා සොයන්න (නම / දුරකථන)... [F2]"
                  value={customerSearch}
                  onChange={(e) => {
                    setCustomerSearch(e.target.value);
                    setShowCustomerDropdown(true);
                    setActiveCustIdx(0);
                  }}
                  onFocus={() => setShowCustomerDropdown(true)}
                  style={{ width: '100%', padding: 11, borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 14, boxSizing: 'border-box' }}
                />
                {showCustomerDropdown && (
                  <div style={{ position: 'absolute', top: '105%', left: 0, right: 0, zIndex: 9000, background: 'white', borderRadius: 8, border: '1px solid #cbd5e1', boxShadow: '0 8px 20px rgba(0,0,0,0.12)', maxHeight: 260, overflowY: 'auto' }}>
                    {customerSearch.trim().length > 0 && (
                      <div
                        onClick={() => handleShowNewCustomerWithPreFill(customerSearch)}
                        style={{ padding: '10px 14px', background: '#eff6ff', fontWeight: 'bold', color: '#2563eb', borderBottom: '2px solid #bfdbfe', cursor: 'pointer' }}
                      >
                        ➕ &quot;{customerSearch.trim()}&quot; නව පාරිබෝගිකයෙකු ලෙස එක් කරන්න
                      </div>
                    )}
                    {filteredCustomers.map((c, idx) => {
                      const st = getBalSt(c.currentBalance);
                      return (
                        <div
                          key={c.id}
                          onClick={() => {
                            setSelectedCustomer(c);
                            setShowCustomerDropdown(false);
                            setCustomerSearch('');
                          }}
                          style={{ padding: '8px 12px', borderBottom: '1px solid #f1f5f9', display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', background: idx === activeCustIdx ? '#dbeafe' : 'white' }}
                        >
                          <img src={getCustImg(c)} alt="" onError={(e) => onImgErr(e, 'a')} style={{ width: 36, height: 36, borderRadius: '50%', objectFit: 'cover' }} />
                          <div style={{ flex: 1 }}>
                            <div style={{ fontWeight: 700, fontSize: 14 }}>{c.name}</div>
                            <div style={{ fontSize: 12, color: '#64748b' }}>
                              {c.phone} | <span style={{ color: st.color, fontWeight: 'bold' }}>{st.text}</span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* TOTALS & PAYMENT SECTION */}
          <div style={{ background: 'white', padding: 15, borderRadius: 12, boxShadow: '0 1px 3px rgba(0,0,0,0.08)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, marginBottom: 6 }}>
              <span>මුළු එකතුව (Gross Total)</span>
              <b>{subTotal.toFixed(2)}</b>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, marginBottom: 6, color: '#ef4444' }}>
              <span>වට්ටම් (Discount)</span>
              <span>-{totalDiscount.toFixed(2)}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, marginBottom: 8 }}>
              <span>බිල්පත් වට්ටම %</span>
              <input
                type="number"
                value={billDiscountPercent}
                onChange={(e) => setBillDiscountPercent(Math.min(100, Math.max(0, R2(e.target.value))))}
                onFocus={onFocusSel}
                style={{ width: 65, textAlign: 'right', border: '1px solid #cbd5e1', borderRadius: 6, padding: '4px 6px' }}
              />
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, marginBottom: 8 }}>
              <span>භාණ්ඩ හුවමාරු (Exchange)</span>
              <input
                type="number"
                value={exchangeAmount}
                onChange={(e) => setExchangeAmount(Math.max(0, R2(e.target.value)))}
                onFocus={onFocusSel}
                style={{ width: 90, textAlign: 'right', border: '1px solid #cbd5e1', borderRadius: 6, padding: '4px 6px' }}
              />
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 19, fontWeight: 900, borderTop: '2px solid #e2e8f0', paddingTop: 10, marginTop: 6, color: '#0f172a' }}>
              <span>ශුද්ධ මුදල (Net)</span>
              <span>Rs. {finalNetAmount.toFixed(2)}</span>
            </div>

            {showProfit && invoiceProfitVal !== 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, fontWeight: 'bold', marginTop: 6, padding: '6px 8px', borderRadius: 6, background: invoiceProfitVal >= 0 ? '#f0fdf4' : '#fef2f2', color: invoiceProfitVal >= 0 ? '#16a34a' : '#dc2626' }}>
                <span>{invoiceProfitVal >= 0 ? '📈' : '📉'} ලාභය (Profit):</span>
                <span>{invoiceProfitVal >= 0 ? '+' : ''}{fmt(invoiceProfitVal)}</span>
              </div>
            )}

            <div className="no-print" style={{ marginTop: 14 }}>
              <div style={{ display: 'flex', gap: 5, marginBottom: 10 }}>
                {[
                  ['cash', '💵 මුදල්'],
                  ['card', '💳 කාඩ්'],
                  ['etransfer', '🏦 බැංකු'],
                  ['cheque', '📜 චෙක්']
                ].map(([pm, label]) => (
                  <button
                    key={pm}
                    type="button"
                    onClick={() => setPaymentMethod(pm)}
                    style={{
                      flex: 1,
                      padding: 8,
                      fontSize: 12,
                      fontWeight: 'bold',
                      borderRadius: 6,
                      border: paymentMethod === pm ? '2px solid #2563eb' : '1px solid #cbd5e1',
                      background: paymentMethod === pm ? '#eff6ff' : 'white',
                      color: paymentMethod === pm ? '#2563eb' : '#475569',
                      cursor: 'pointer'
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div style={{ position: 'relative' }}>
                <input
                  ref={payAmountInputRef}
                  type="number"
                  value={payAmount}
                  onChange={(e) => setPayAmount(R2(e.target.value))}
                  onFocus={onFocusSel}
                  placeholder="ගෙවූ මුදල [F4]"
                  style={{ width: '100%', padding: 14, paddingRight: 95, borderRadius: 8, border: '2px solid #2563eb', fontSize: 20, fontWeight: 900, boxSizing: 'border-box' }}
                />
                <button
                  type="button"
                  onClick={() => setPayAmount(finalNetAmount)}
                  style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', fontSize: 11, color: '#16a34a', fontWeight: 800, background: '#dcfce7', padding: '6px 10px', borderRadius: 6, border: '1px solid #86efac', cursor: 'pointer' }}
                >
                  F5 Full
                </button>
              </div>
            </div>

            <div style={{ marginTop: 10, padding: 10, background: balance >= 0 ? '#f0fdf4' : '#fef2f2', borderRadius: 8, textAlign: 'center' }}>
              <div style={{ fontSize: 12, color: '#64748b' }}>ඉතිරි / හිඟ ශේෂය (Balance)</div>
              <div style={{ fontSize: 22, fontWeight: 900, color: balance >= 0 ? '#16a34a' : '#dc2626' }}>
                {balance >= 0 ? `Rs. ${balance.toFixed(2)}` : `- Rs. ${Math.abs(balance).toFixed(2)} (ණය)`}
              </div>
            </div>

            <div className="no-print" style={{ marginTop: 14, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <button
                ref={saveBtnRef}
                type="button"
                onClick={() => handleSaveInvoice('save')}
                disabled={saving || !safeInvoiceItems.length}
                style={{ padding: 14, background: !safeInvoiceItems.length ? '#cbd5e1' : '#2563eb', color: 'white', border: 'none', borderRadius: 8, fontSize: 15, fontWeight: 'bold', cursor: 'pointer' }}
              >
                💾 සුරකින්න [F8]
              </button>
              <button
                ref={printBtnRef}
                type="button"
                onClick={() => handleSaveInvoice('print')}
                disabled={saving || !safeInvoiceItems.length}
                style={{ padding: 14, background: !safeInvoiceItems.length ? '#cbd5e1' : '#16a34a', color: 'white', border: 'none', borderRadius: 8, fontSize: 15, fontWeight: 'bold', cursor: 'pointer' }}
              >
                🖨️ මුද්‍රණය [F10]
              </button>
              <button
                type="button"
                onClick={() => handleSaveInvoice('link')}
                disabled={saving || !safeInvoiceItems.length}
                style={{ padding: 12, background: !safeInvoiceItems.length ? '#cbd5e1' : '#059669', color: 'white', border: 'none', borderRadius: 8, fontSize: 14, fontWeight: 'bold', cursor: 'pointer' }}
              >
                🔗 WhatsApp [F9]
              </button>
              <button
                type="button"
                onClick={() => handleSaveInvoice('draft')}
                disabled={saving || !safeInvoiceItems.length}
                style={{ padding: 12, background: '#f59e0b', color: 'white', border: 'none', borderRadius: 8, fontSize: 14, fontWeight: 'bold', cursor: 'pointer' }}
              >
                📝 Draft [F7]
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* ─── MODAL: PACK / UNIT SELECTION MODAL (When adding item with multiple units) ─── */}
      {packSelectModalData && (
        <div className="no-print" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.65)', zIndex: 10025, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: 'white', borderRadius: 16, width: '100%', maxWidth: 440, overflow: 'hidden', boxShadow: '0 20px 50px rgba(0,0,0,0.4)' }}>
            <div style={{ background: '#0f172a', color: 'white', padding: '14px 18px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <b style={{ fontSize: 16 }}>📦 Pack / Unit තෝරන්න</b>
                <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 2 }}>
                  {packSelectModalData.item.name || packSelectModalData.item.itemName}
                </div>
              </div>
              <button onClick={() => setPackSelectModalData(null)} style={{ background: '#ef4444', border: 'none', color: 'white', borderRadius: '50%', width: 32, height: 32, cursor: 'pointer', fontWeight: 'bold' }}>✕</button>
            </div>
            <div style={{ padding: 18 }}>
              <p style={{ margin: '0 0 14px', fontSize: 13, color: '#475569', fontWeight: 600 }}>
                බිල්පතට එකතු කිරීමට අවශ්‍ය Pack / Unit එක මත ක්ලික් කරන්න:
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {packSelectModalData.packOptions.map((pk, i) => {
                  const pkPrice = getPackPrice(
                    packSelectModalData.item,
                    packSelectModalData.chosenTier,
                    packSelectModalData.chosenBatch,
                    pk
                  );
                  return (
                    <button
                      key={pk.id || i}
                      type="button"
                      autoFocus={i === 0}
                      onClick={() => {
                        const { item, chosenTier, chosenBatch } = packSelectModalData;
                        setPackSelectModalData(null);
                        handleAddItemToCart(item, chosenTier, chosenBatch, pk);
                      }}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '14px 16px',
                        borderRadius: 12,
                        border: '2px solid #06b6d4',
                        background: '#f0fdfa',
                        color: '#0f766e',
                        cursor: 'pointer',
                        textAlign: 'left'
                      }}
                    >
                      <div>
                        <div style={{ fontSize: 16, fontWeight: 900 }}>📦 {pk.name}</div>
                        {pk.qty > 1 && (
                          <div style={{ fontSize: 11, opacity: 0.85, marginTop: 2 }}>
                            ඒකක ගණන: ×{pk.qty}
                          </div>
                        )}
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <div style={{ fontSize: 16, fontWeight: 900 }}>Rs. {fmt(pkPrice)}</div>
                        <span style={{ fontSize: 10, textTransform: 'uppercase', fontWeight: 800 }}>
                          {packSelectModalData.chosenTier}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ─── MODAL: FULL BATCH SELECTION MODAL ─── */}
      {activeBatchLine && (
        <div className="no-print" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.65)', zIndex: 10015, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: 'white', borderRadius: 16, width: '100%', maxWidth: 640, maxHeight: '88vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{ background: '#0f172a', color: 'white', padding: '14px 18px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <b>📦 තොග කාණ්ඩය (Batch) තෝරන්න — {activeBatchLine.name}</b>
              <button onClick={() => setBatchModalLineId(null)} style={{ background: '#ef4444', border: 'none', color: 'white', borderRadius: '50%', width: 30, height: 30, cursor: 'pointer' }}>✕</button>
            </div>
            <div style={{ padding: 16, overflowY: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ background: '#f1f5f9', textAlign: 'left' }}>
                    <th style={{ padding: 10 }}>Batch / දිනය</th>
                    <th style={{ padding: 10 }}>කල් ඉකුත්වීම</th>
                    <th style={{ padding: 10, textAlign: 'center' }}>තොගය</th>
                    <th style={{ padding: 10, textAlign: 'right' }}>Retail</th>
                    <th style={{ padding: 10, textAlign: 'right' }}>Loose</th>
                    <th style={{ padding: 10, textAlign: 'right' }}>Wholesale</th>
                    <th style={{ padding: 10, textAlign: 'center' }}>තෝරන්න</th>
                  </tr>
                </thead>
                <tbody>
                  {(activeBatchLine.batches || []).map((b) => (
                    <tr key={b.batchId} style={{ borderBottom: '1px solid #e2e8f0', background: activeBatchLine.batchId === b.batchId ? '#eff6ff' : 'white' }}>
                      <td style={{ padding: 10 }}>
                        <b>{b.batchNo}</b>
                        {b.date && <div style={{ fontSize: 11, color: '#64748b' }}>📅 {b.date}</div>}
                        {b.supplierName && <div style={{ fontSize: 11, color: '#64748b' }}>🏢 {b.supplierName}</div>}
                      </td>
                      <td style={{ padding: 10 }}>{b.expiryDate || '-'}</td>
                      <td style={{ padding: 10, textAlign: 'center', fontWeight: 800, color: b.stock > 0 ? '#16a34a' : '#dc2626' }}>{b.stock}</td>
                      <td style={{ padding: 10, textAlign: 'right', fontWeight: 700 }}>Rs.{fmt(b.retailPrice)}</td>
                      <td style={{ padding: 10, textAlign: 'right', color: '#ea580c', fontWeight: 700 }}>Rs.{fmt(b.loosePrice)}</td>
                      <td style={{ padding: 10, textAlign: 'right', color: '#7c3aed', fontWeight: 700 }}>Rs.{fmt(b.wholesalePrice)}</td>
                      <td style={{ padding: 10, textAlign: 'center' }}>
                        <button
                          type="button"
                          onClick={() => {
                            changeLineBatch(activeBatchLine.lineId, b.batchId);
                            setBatchModalLineId(null);
                          }}
                          style={{ padding: '6px 12px', background: '#2563eb', color: 'white', border: 'none', borderRadius: 6, fontWeight: 'bold', cursor: 'pointer' }}
                        >
                          ✔ තෝරන්න
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ─── MODAL: CAMERA BARCODE SCANNER ─── */}
      <BarcodeScannerModal isOpen={showScanner} onClose={() => setShowScanner(false)} onScan={handleScanResult} />

      {/* ─── MODAL: NEW CUSTOMER ─── */}
      {showNewCustomerModal && (
        <div className="no-print" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', zIndex: 10002, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
          <div style={{ background: 'white', padding: 20, borderRadius: 16, width: '100%', maxWidth: 380 }}>
            <h3 style={{ margin: '0 0 14px', textAlign: 'center' }}>➕ නව පාරිබෝගිකයෙකු ලියාපදිංචි කිරීම</h3>
            {contactPickerAvailable && (
              <button onClick={handlePickContact} style={{ width: '100%', padding: 10, marginBottom: 12, background: '#2563eb', color: 'white', border: 'none', borderRadius: 8, fontWeight: 'bold', cursor: 'pointer' }}>
                📱 දුරකථනයෙන් තෝරන්න
              </button>
            )}
            <div style={{ textAlign: 'center', marginBottom: 12 }}>
              <div style={{ position: 'relative', display: 'inline-block' }}>
                <img src={newCustomer.profilePicture || DA} alt="" onError={(e) => onImgErr(e, 'a')} style={{ width: 76, height: 76, borderRadius: '50%', objectFit: 'cover', border: '3px solid #3b82f6' }} />
                <button type="button" onClick={() => photoInputRef.current?.click()} style={{ position: 'absolute', bottom: -2, right: -2, width: 28, height: 28, borderRadius: '50%', background: '#2563eb', color: 'white', border: '2px solid white', cursor: 'pointer' }}>📷</button>
              </div>
              <input ref={photoInputRef} type="file" accept="image/*" capture="environment" onChange={handlePhotoCapture} style={{ display: 'none' }} />
            </div>
            <input value={newCustomer.name} onChange={(e) => setNewCustomer((p) => ({ ...p, name: e.target.value }))} placeholder="පාරිබෝගිකයාගේ නම *" style={{ width: '100%', padding: 11, marginBottom: 10, border: '1px solid #cbd5e1', borderRadius: 8, boxSizing: 'border-box' }} />
            <input value={newCustomer.phone} onChange={(e) => setNewCustomer((p) => ({ ...p, phone: e.target.value }))} placeholder="දුරකථන අංකය *" style={{ width: '100%', padding: 11, marginBottom: 10, border: '1px solid #cbd5e1', borderRadius: 8, boxSizing: 'border-box' }} />
            <input value={newCustomer.address} onChange={(e) => setNewCustomer((p) => ({ ...p, address: e.target.value }))} placeholder="ලිපිනය" style={{ width: '100%', padding: 11, marginBottom: 14, border: '1px solid #cbd5e1', borderRadius: 8, boxSizing: 'border-box' }} />
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="button" onClick={() => setShowNewCustomerModal(false)} style={{ flex: 1, padding: 12, background: '#f1f5f9', border: 'none', borderRadius: 8, fontWeight: 'bold', cursor: 'pointer' }}>අවලංගුයි</button>
              <button type="button" onClick={handleCreateCustomer} disabled={saving} style={{ flex: 1, padding: 12, background: '#2563eb', color: 'white', border: 'none', borderRadius: 8, fontWeight: 'bold', cursor: 'pointer' }}>
                {saving ? '⏳' : 'සුරකින්න'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── MODAL: QUICK STOCK PURCHASE / RESTOCK ─── */}
      {showQuickRestockModal && restockItem && (
        <div className="no-print" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 10012, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: 'white', padding: 20, borderRadius: 16, width: '100%', maxWidth: 480, maxHeight: '92vh', overflowY: 'auto' }}>
            <h3 style={{ margin: '0 0 12px', color: '#0f172a' }}>📦 ඉක්මන් තොග මිලදී ගැනීම (Quick Restock)</h3>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', background: '#f8fafc', padding: 10, borderRadius: 10, marginBottom: 12, border: '1px solid #e2e8f0' }}>
              <img src={getItemImg(restockItem)} alt="" onError={(e) => onImgErr(e, 'item')} style={{ width: 48, height: 48, borderRadius: 8, objectFit: 'cover' }} />
              <div>
                <div style={{ fontWeight: 800 }}>{restockItem.name || restockItem.itemName}</div>
                <div style={{ fontSize: 12, color: '#dc2626', fontWeight: 700 }}>දැනට පවතින තොගය: {getItemStock(restockItem)}</div>
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 800, marginBottom: 4 }}>මිලදී ගන්නා ප්‍රමාණය (Qty) *</label>
                <input type="number" value={restockQty} onChange={(e) => setRestockQty(e.target.value)} onFocus={onFocusSel} style={{ width: '100%', padding: 10, borderRadius: 8, border: '2px solid #2563eb', fontWeight: 900, fontSize: 16, boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 800, marginBottom: 4 }}>ගැනුම් මිල (Buying Cost)</label>
                <input type="number" value={restockBuyingPrice} onChange={(e) => setRestockBuyingPrice(e.target.value)} onFocus={onFocusSel} style={{ width: '100%', padding: 10, borderRadius: 8, border: '1px solid #cbd5e1', fontWeight: 800, boxSizing: 'border-box' }} />
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8, marginBottom: 10 }}>
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 800, color: '#2563eb', marginBottom: 4 }}>🏪 Retail මිල</label>
                <input type="number" value={restockSellingPrice} onChange={(e) => setRestockSellingPrice(e.target.value)} onFocus={onFocusSel} style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #93c5fd', fontWeight: 800, boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 800, color: '#ea580c', marginBottom: 4 }}>📦 Loose මිල</label>
                <input type="number" value={restockLoosePrice} onChange={(e) => setRestockLoosePrice(e.target.value)} onFocus={onFocusSel} style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #fdba74', fontWeight: 800, boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 800, color: '#7c3aed', marginBottom: 4 }}>🏭 Wholesale</label>
                <input type="number" value={restockWholesalePrice} onChange={(e) => setRestockWholesalePrice(e.target.value)} onFocus={onFocusSel} style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #c4b5fd', fontWeight: 800, boxSizing: 'border-box' }} />
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8, marginBottom: 12 }}>
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 800, marginBottom: 4 }}>🏷️ Batch අංකය</label>
                <input value={restockBatchNo} onChange={(e) => setRestockBatchNo(e.target.value)} style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1', boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 800, marginBottom: 4 }}>📅 කල් ඉකුත්වීම</label>
                <input type="date" value={restockExpiryDate} onChange={(e) => setRestockExpiryDate(e.target.value)} style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1', boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 800, marginBottom: 4 }}>📍 රාක්කය (Rack)</label>
                <input value={restockRack} onChange={(e) => setRestockRack(e.target.value)} placeholder="Rack A1" style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1', boxSizing: 'border-box' }} />
              </div>
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="button" onClick={() => setShowQuickRestockModal(false)} style={{ flex: 1, padding: 12, background: '#f1f5f9', border: 'none', borderRadius: 8, fontWeight: 'bold', cursor: 'pointer' }}>අවලංගුයි</button>
              <button type="button" onClick={() => handleSaveQuickRestock(true)} disabled={isRestocking} style={{ flex: 2, padding: 12, background: '#16a34a', color: 'white', border: 'none', borderRadius: 8, fontWeight: 'bold', cursor: 'pointer' }}>
                {isRestocking ? '⏳ සුරැකෙමින්...' : '➕ තොගය එක් කර බිල්පතට ගන්න'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* FULLSCREEN IMAGE POPUP */}
      {popupImage && (
        <div onClick={() => setPopupImage(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 10050, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
          <img src={popupImage} alt="" style={{ maxWidth: '92%', maxHeight: '85vh', borderRadius: 12 }} />
        </div>
      )}
    </div>
  );
}