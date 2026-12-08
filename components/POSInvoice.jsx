﻿'use client';
// components/POSInvoice.jsx
// ✅ Ultra-Fast Optimistic Dual-Save (PC Hard Disk + Background Cloud)
// ✅ Instant Print (< 0.05s) with Fixed Zero-Price Issue (All price aliases provided)
// ✅ Upfront Pack / Unit Selection Modal + Dropdown Unit Buttons
// ✅ LIFO Cart Ordering (Newly added item always on TOP of invoice)
// ✅ Language-aware + Quota-safe & Multi-Tenant Isolated
// ✅ Direct Click to Customer Detail Page (/customers/view?id=...)

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import { db } from '@/shared/firebase-config';
import { useUserAuth } from '@/context/UserContext';
import { localDb } from '@/lib/localDb';
import {
  collection, onSnapshot, doc, increment, writeBatch,
  addDoc, serverTimestamp, query, where, getDoc
} from 'firebase/firestore';
import MobileBarcodeScanner from './MobileBarcodeScanner';
import InvoiceOutputManager from './InvoiceOutputManager';

/* ══════════════════════════════════════════════════════════════
   STYLES
   ══════════════════════════════════════════════════════════════ */
const printStyles = `@media print { .no-print { display: none !important; } }`;
const inputFixStyles = `
  input[type=number]::-webkit-outer-spin-button,
  input[type=number]::-webkit-inner-spin-button{-webkit-appearance:none;margin:0}
  input[type=number]{-moz-appearance:textfield;appearance:textfield}
`;
const badgeStyles = `
  @keyframes badgePop{0%{transform:scale(0)}60%{transform:scale(1.3)}100%{transform:scale(1)}}
  @keyframes glowPulse{0%,100%{box-shadow:0 0 4px rgba(22,163,74,0.3)}50%{box-shadow:0 0 14px rgba(22,163,74,0.6)}}
  @keyframes pendingGlow{0%,100%{box-shadow:0 0 4px rgba(245,158,11,0.3)}50%{box-shadow:0 0 14px rgba(245,158,11,0.6)}}
`;
const keyboardStyles = `
  .kb-active-item{background:#dbeafe!important;border-left:4px solid #2563eb!important;transition:background 0.1s}
  .kb-active-cust{background:#dbeafe!important;border-left:4px solid #2563eb!important;transition:background 0.1s}
  .kb-shortcut-badge{display:inline-block;font-size:9px;font-weight:900;padding:1px 5px;border-radius:3px;background:#334155;color:#e2e8f0;margin-left:4px;vertical-align:middle;letter-spacing:0.5px}
  .kb-help-bar{display:flex;gap:6px;flex-wrap:wrap;padding:6px 10px;background:linear-gradient(135deg,#1e293b,#334155);border-radius:8px;margin-bottom:10px;align-items:center}
  .kb-help-bar span{font-size:10px;padding:3px 7px;border-radius:4px;font-weight:700;white-space:nowrap}
  .kb-help-key{background:#475569;color:#f1f5f9;border:1px solid #64748b}
  .kb-help-desc{color:#cbd5e1;padding:3px 2px!important}
  .cust-link:hover{color:#1d4ed8!important; text-decoration: underline!important;}
`;

/* ══════════════════════════════════════════════════════════════
   TRANSLATIONS
   ══════════════════════════════════════════════════════════════ */
const TRANSLATIONS = {
  si: {
    title: 'නව ඉන්වොයිසය', searchItem: 'භාණ්ඩය සොයන්න...', sellingPrice: 'මිල (MRP)',
    retail: 'RETAIL', loose: 'LOOSE', wholesale: 'WHOLESALE', yourPrice: 'අපේ මිල',
    qty: 'ප්‍රමාණය', discPct: 'Disc %', discAmt: 'Disc Amt', lineTotal: 'එකතුව',
    noData: 'දත්ත නැත', customer: 'පාරිභෝගිකයා',
    searchCustomer: 'නම/දුරකථන සොයන්න (0xx හෝ +94xx)',
    grossTotal: 'මුළු එකතුව', discount: 'වට්ටම', billDiscount: 'බිල්පත් වට්ටම',
    netAmount: 'ශුද්ධ මුදල', cash: 'මුදල්', card: 'කාඩ්', eTransfer: 'E-Transfer',
    cheque: 'චෙක්', balance: 'ශේෂය', saveOnly: 'සුරකින්න', savePrint: 'Print',
    saveDraft: 'Draft', successMsg: 'සාර්ථකයි!', customerRequired: 'පාරිභෝගිකයෙකු තෝරන්න!',
    stockExceeded: 'තොග සීමාව ඉක්මවා ඇත', newCustomer: '➕ නව පාරිභෝගික',
    createCustomer: 'සාදන්න', cancel: 'අවලංගු', barcodeNotFound: 'භාණ්ඩය හමු නොවීය!',
    cashCustomer: 'Cash Customer', invoiceListPage: 'ඉන්වොයිස් ලැයිස්තුව',
    addRemark: '📝 සටහන', stock: 'තොග', totalStock: 'Total', afterBill: 'Bill පසු',
    available: 'Available', showBatches: '📦 Batches', hideBatches: '📦 සඟවන්න',
    warrantyCode: 'කේතය', warrantyPeriod: 'කාලය', warrantyExpires: 'අවසන්',
    selectBank: 'බැංකුව තෝරන්න', profit: 'ලාභය', exchange: 'හුවමාරු මුදල',
    allocated: 'Use', pickContact: '📱 Contacts',
    contactsNotSupported: '📱 Contacts API නොමැත',
    whatsappSent: '📲 WhatsApp යැවීය!', noPhoneForWhatsapp: '⚠️ දුරකථන අංකයක් නැත',
    packUnitSelect: '📦 Pack / Unit තෝරන්න', warrantyDetails: '🛡️ වගකීම',
    batchesLabel: '📦 Batches', paymentAmountLabel: 'ගෙවන මුදල',
    changeCustomer: 'Change', removePhoto: '✕ ඉවත් කරන්න',
    addAsNew: 'නව පාරිභෝගිකයෙකු ලෙස එක් කරන්න', noResults: 'ප්‍රතිඵල නැත',
    loadingItems: 'භාණ්ඩ පූරණය වෙමින්...', approvedLabel: 'Approved',
    pendingLabel: 'Pending', returnLabel: 'Return', clearInvoice: 'බිල්පත ඉවත්',
    scannerBtn: 'Barcode Scanner', notesPlaceholder: 'සටහන්...',
    stockOff: '🔓 Stock OFF', stockOn: '🔒 Stock ON',
    noOtherUnits: '📦 වෙනත් Units නොමැත', removed: 'ඉවත් විය',
    invoiceCleared: 'Invoice cleared', fullPay: 'Full', maxLabel: 'Max',
    lastBatchPrice: 'Last Batch Price',
    orderLoaded: 'Approved ඇණවුම load විය — භාණ්ඩ',
    orderItemsNotFound: '⚠️ Order items not found in catalog',
    mixedLabel: 'Mixed', selectBankPlease: '⚠️ Please select bank!',
    creditLabel: 'credit', orderLabel: 'Order',
    customerCreated: '✅ Customer created!', imageError: '❌ Photo error',
    viewCustomerTip: 'පාරිභෝගික ගිණුම් විස්තර සහ ගනුදෙනු ඉතිහාසය බලන්න',
    selectPackTitle: '📦 Pack / Unit තෝරන්න',
    selectPackDesc: 'මෙම භාණ්ඩය සඳහා අවශ්‍ය ඒකකය හෝ පැකේජය තෝරන්න:',
  },
  en: {
    title: 'New Invoice', searchItem: 'Search item...', sellingPrice: 'Price (MRP)',
    retail: 'RETAIL', loose: 'LOOSE', wholesale: 'WHOLESALE', yourPrice: 'Your Price',
    qty: 'Qty', discPct: 'Disc %', discAmt: 'Disc Amt', lineTotal: 'Total',
    noData: 'No data', customer: 'Customer',
    searchCustomer: 'Search name/phone (0xx or +94xx)',
    grossTotal: 'Gross Total', discount: 'Discount', billDiscount: 'Bill Discount',
    netAmount: 'Net Amount', cash: 'Cash', card: 'Card', eTransfer: 'E-Transfer',
    cheque: 'Cheque', balance: 'Balance', saveOnly: 'Save', savePrint: 'Print',
    saveDraft: 'Draft', successMsg: 'Success!', customerRequired: 'Please select a customer!',
    stockExceeded: 'Stock limit exceeded', newCustomer: '➕ New Customer',
    createCustomer: 'Create', cancel: 'Cancel', barcodeNotFound: 'Item not found!',
    cashCustomer: 'Cash Customer', invoiceListPage: 'Invoice List',
    addRemark: '📝 Remark', stock: 'Stock', totalStock: 'Total', afterBill: 'After Bill',
    available: 'Available', showBatches: '📦 Batches', hideBatches: '📦 Hide',
    warrantyCode: 'Code', warrantyPeriod: 'Period', warrantyExpires: 'Expires',
    selectBank: 'Select Bank', profit: 'Profit', exchange: 'Exchange',
    allocated: 'Use', pickContact: '📱 Contacts',
    contactsNotSupported: '📱 Contacts API not available',
    whatsappSent: '📲 WhatsApp sent!', noPhoneForWhatsapp: '⚠️ No phone number',
    packUnitSelect: '📦 Select Pack / Unit', warrantyDetails: '🛡️ Warranty',
    batchesLabel: '📦 Batches', paymentAmountLabel: 'Payment Amount',
    changeCustomer: 'Change', removePhoto: '✕ Remove',
    addAsNew: 'Add as new customer', noResults: 'No results',
    loadingItems: 'Loading items...', approvedLabel: 'Approved',
    pendingLabel: 'Pending', returnLabel: 'Return', clearInvoice: 'Clear invoice',
    scannerBtn: 'Barcode Scanner', notesPlaceholder: 'Notes...',
    stockOff: '🔓 Stock OFF', stockOn: '🔒 Stock ON',
    noOtherUnits: '📦 No other units', removed: 'removed',
    invoiceCleared: 'Invoice cleared', fullPay: 'Full', maxLabel: 'Max',
    lastBatchPrice: 'Last Batch Price',
    orderLoaded: 'Approved order loaded — items',
    orderItemsNotFound: '⚠️ Order items not found in catalog',
    mixedLabel: 'Mixed', selectBankPlease: '⚠️ Please select bank!',
    creditLabel: 'credit', orderLabel: 'Order',
    customerCreated: '✅ Customer created!', imageError: '❌ Photo error',
    viewCustomerTip: 'View customer ledger and transaction history',
    selectPackTitle: '📦 Select Pack / Unit',
    selectPackDesc: 'Please select the desired unit or pack for this item:',
  },
};

/* ══════════════════════════════════════════════════════════════
   MATH & FORMATTING HELPERS
   ══════════════════════════════════════════════════════════════ */
const R2 = (v) => { const n = parseFloat(v); return isNaN(n) ? 0 : Math.round(n * 100) / 100; };
const fmt = (v) => R2(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtQ = (v) => { const n = R2(v); return n % 1 === 0 ? String(n) : n.toFixed(2); };
const fmtDate = (v) => {
  if (!v) return '-';
  const d = v.toDate ? v.toDate() : new Date(v);
  return isNaN(d.getTime()) ? '-' : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' });
};
const normalizePhone = (phone) => {
  if (!phone) return '';
  let d = String(phone).replace(/[^\d]/g, '');
  if (d.startsWith('94') && d.length > 9) d = d.substring(2);
  if (d.startsWith('0')) d = d.substring(1);
  return d;
};

/* ══════════════════════════════════════════════════════════════
   CACHE
   ══════════════════════════════════════════════════════════════ */
const CACHE_KEY_ITEMS = 'pos_items_cache';
const CACHE_KEY_CUSTOMERS = 'pos_customers_cache';
const CACHE_TTL = 1000 * 60 * 30;
const saveCache = (key, data) => {
  if (typeof window === 'undefined') return;
  try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), d: data.slice(0, 500) })); } catch {}
};
const loadCache = (key) => {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const { t, d } = JSON.parse(raw);
    if (Date.now() - t > CACHE_TTL) return null;
    return d;
  } catch { return null; }
};

/* ══════════════════════════════════════════════════════════════
   PACK / UNIT & PRICE EXTRACTION (ROCK-SOLID)
   ══════════════════════════════════════════════════════════════ */
const getConvRate = (conv) => {
  if (!conv) return 0;
  return R2(conv.rate ?? conv.factor ?? conv.conversionRate ?? conv.ratio ?? 0);
};

const getOriginalPrice = (item, pt = 'retail') => {
  if (!item) return 0;
  if (pt === 'wholesale') {
    const p = R2(item.sellingPriceWholesale || item.wholesalePrice || item.wholesaleSellingPrice || 0);
    if (p > 0) return p;
  }
  if (pt === 'loose') {
    const p = R2(item.sellingPriceLoose || item.loosePrice || item.looseSellingPrice || 0);
    if (p > 0) return p;
  }
  return R2(item.sellingPriceRetail || item.retailPrice || item.sellingPrice || item.price || item.mrp || item.unitPrice || 0);
};

const getItemDisc = (item, pt = 'retail') => {
  if (!item) return 0;
  if (pt === 'wholesale') return R2(item.wholesaleDiscount || 0);
  if (pt === 'loose') return R2(item.looseDiscount || 0);
  return R2(item.retailDiscount || item.discPercent || item.discount || 0);
};

const getYourPrice = (item, pt = 'retail') => {
  if (!item) return 0;
  if (pt === 'wholesale') {
    const yp = R2(item.wholesaleYourPrice || 0);
    if (yp > 0) return yp;
  }
  if (pt === 'loose') {
    const yp = R2(item.looseYourPrice || 0);
    if (yp > 0) return yp;
  }
  const ryp = R2(item.retailYourPrice || 0);
  if (ryp > 0) return ryp;
  const op = getOriginalPrice(item, pt);
  const disc = getItemDisc(item, pt);
  return op > 0 ? R2(op - (op * disc / 100)) : 0;
};

const getBaseUnit = (i) => i?.packSize || i?.uomName || i?.uom || i?.unit || 'unit';
const getSinhala = (i) => i?.sinhalaName || i?.nameSi || '';
const getRack = (i) => i?.rackName || i?.rack || i?.rackNo || i?.location || '';
const getWarrantyInfo = (item) => ({ code: item?.warrantyCode || '', period: item?.warrantyPeriod || '' });
const getItemAvailableUnits = (item) => Array.isArray(item?.availableUnits) ? item.availableUnits : (item?.conversions || []);

// Extract available Packs & Units for an item
const getItemPacks = (item) => {
  if (!item) return [];
  const list = [];
  const bu = getBaseUnit(item);
  const baseMRP = getOriginalPrice(item, 'retail');
  const baseYP = getYourPrice(item, 'retail') || baseMRP;

  // 1. Base Unit / Retail Pack
  list.push({
    id: 'base',
    name: bu,
    unit: bu,
    factor: 1,
    sellingPrice: baseMRP,
    yourPrice: baseYP,
    priceType: 'retail',
    isBase: true,
  });

  // 2. Saved Packs Array (if defined)
  const rawPacks = Array.isArray(item.packs) ? item.packs : (Array.isArray(item.packSizes) ? item.packSizes : []);
  rawPacks.forEach((p, idx) => {
    if (!p) return;
    const pName = (p.name || p.packName || p.title || `Pack ${idx + 1}`).trim();
    const pUnit = (p.unit || p.uom || pName).trim();
    const pFactor = R2(p.factor || p.rate || p.qty || 1);
    const pPrice = R2(p.price || p.sellingPrice || p.customPrice || (baseMRP * (pFactor || 1)));
    const pYP = R2(p.yourPrice || p.netPrice || pPrice);
    if (!list.some(x => x.name.toLowerCase() === pName.toLowerCase())) {
      list.push({
        id: `pack_${idx}_${p.id || pName}`,
        name: pName,
        unit: pUnit,
        factor: pFactor > 0 ? pFactor : 1,
        sellingPrice: pPrice,
        yourPrice: pYP,
        priceType: p.priceType || 'retail',
        isPack: true,
      });
    }
  });

  // 3. Saved Conversions / Available Units
  const convs = getItemAvailableUnits(item);
  convs.forEach((c, idx) => {
    if (!c) return;
    const toName = (c.toUnitName || c.toUnit || c.unit || c.name || '').trim();
    if (!toName || toName.toLowerCase() === bu.toLowerCase()) return;
    const rate = R2(c.rate ?? c.factor ?? c.conversionRate ?? 1);
    let cPrice = R2(c.sellingPrice || c.price || 0);
    if (cPrice <= 0) cPrice = rate > 0 ? R2(baseMRP / rate) : baseMRP;
    let cYP = R2(c.yourPrice || c.netPrice || 0);
    if (cYP <= 0) cYP = rate > 0 && baseYP > 0 ? R2(baseYP / rate) : cPrice;
    if (!list.some(x => x.name.toLowerCase() === toName.toLowerCase())) {
      list.push({
        id: `conv_${idx}_${toName}`,
        name: toName,
        unit: toName,
        factor: rate > 0 ? rate : 1,
        sellingPrice: cPrice,
        yourPrice: cYP,
        priceType: 'retail',
        isConversion: true,
      });
    }
  });

  // 4. Loose Unit & Price (e.g. Cement Bag vs. kg)
  const loosePrice = R2(item.sellingPriceLoose || item.loosePrice || item.looseSellingPrice || 0);
  const looseUnit = (item.looseUnit || item.looseUom || 'Loose / කිලෝ').trim();
  if (loosePrice > 0 || item.looseUnit) {
    if (!list.some(x => x.priceType === 'loose' || x.unit.toLowerCase() === looseUnit.toLowerCase())) {
      const looseYP = R2(item.looseYourPrice || (loosePrice > 0 ? loosePrice - (loosePrice * getItemDisc(item, 'loose') / 100) : loosePrice));
      list.push({
        id: 'loose',
        name: looseUnit,
        unit: looseUnit,
        factor: 1,
        sellingPrice: loosePrice > 0 ? loosePrice : baseMRP,
        yourPrice: looseYP > 0 ? looseYP : (loosePrice > 0 ? loosePrice : baseYP),
        priceType: 'loose',
        isLoose: true,
      });
    }
  }

  // 5. Wholesale (if distinct from retail)
  const wholesalePrice = R2(item.sellingPriceWholesale || item.wholesalePrice || 0);
  if (wholesalePrice > 0 && wholesalePrice !== baseMRP) {
    const wsYP = R2(item.wholesaleYourPrice || (wholesalePrice - (wholesalePrice * getItemDisc(item, 'wholesale') / 100)));
    list.push({
      id: 'wholesale',
      name: `${bu} (Wholesale)`,
      unit: bu,
      factor: 1,
      sellingPrice: wholesalePrice,
      yourPrice: wsYP > 0 ? wsYP : wholesalePrice,
      priceType: 'wholesale',
      isWholesale: true,
    });
  }

  return list;
};

const calcPricesForUom = (item, priceType, uomFactor) => {
  const f = Math.max(0.0001, R2(uomFactor || 1));
  const baseMRP = getOriginalPrice(item, priceType);
  const baseDisc = getItemDisc(item, priceType);
  let baseYP = getYourPrice(item, priceType);
  if ((!baseYP || baseYP <= 0) && baseMRP > 0) {
    baseYP = R2(baseMRP - (baseMRP * baseDisc / 100));
  }
  const unitMRP = R2(baseMRP / f);
  const unitYP = R2(baseYP / f);
  return {
    sellingPrice: unitMRP,
    yourPrice: unitYP,
    discountPercent: baseDisc,
    discAmount: R2(unitMRP - unitYP),
  };
};

/* ══════════════════════════════════════════════════════════════
   BATCH HELPERS
   ══════════════════════════════════════════════════════════════ */
const getBatchPrice = (batch, pt = 'retail') => {
  if (!batch) return { original: 0, discount: 0, net: 0 };
  let o = 0, d = 0;
  switch (pt) {
    case 'wholesale':
      o = R2(batch.wholesalePrice || batch.sellingPriceWholesale || 0);
      d = R2(batch.wholesaleDiscount || 0); break;
    case 'loose':
      o = R2(batch.loosePrice || batch.sellingPriceLoose || 0);
      d = R2(batch.looseDiscount || 0); break;
    default:
      o = R2(batch.retailPrice || batch.sellingPriceRetail || 0);
      d = R2(batch.retailDiscount || 0);
  }
  return { original: o, discount: d, net: R2(o - (o * d / 100)) };
};

const getDocStock = (item) => {
  if (!item) return 0;
  if (item.stocks && typeof item.stocks === 'object') {
    const keys = Object.keys(item.stocks);
    if (keys.length > 0) {
      const t = keys.reduce((s, k) => s + R2(item.stocks[k]), 0);
      if (t >= 0) return R2(t);
    }
  }
  if (item.currentStock != null && item.currentStock !== '') return R2(item.currentStock);
  if (item.stock != null && item.stock !== '') return R2(item.stock);
  return 0;
};

const getBatchRemainingInfo = (bi) => {
  if (!bi) return { remaining: 0, isTracked: false };
  const p = R2(bi.qty || bi.quantity || 0);
  if (bi.remainingQty !== undefined && bi.remainingQty !== null && bi.remainingQty !== '') {
    return { remaining: Math.max(0, R2(bi.remainingQty)), isTracked: true };
  }
  return { remaining: p, isTracked: false };
};
const getBatchRemaining = (bi) => getBatchRemainingInfo(bi).remaining;
const getBatchTime = (b) => b?.createdAt?.toDate?.()?.getTime?.() || new Date(b?.date || 0).getTime() || 0;

const extractBatches = (itemId, sources) => {
  if (!itemId || !sources) return [];
  const batches = [];
  ['purchases', 'purchaseInvoices', 'stockIn'].forEach(col => {
    const invs = sources[col];
    if (!Array.isArray(invs)) return;
    invs.forEach(inv => {
      if (!inv || !Array.isArray(inv.items)) return;
      inv.items.forEach((item, idx) => {
        if (!item) return;
        const id = item.itemId || item.id;
        if (id !== itemId) return;
        const ri = getBatchRemainingInfo(item);
        if (ri.remaining <= 0) return;
        batches.push({
          batchId: `${inv.id}_${idx}`, invoiceId: inv.id, invoiceCollection: col,
          itemIndex: idx, supplierName: inv.supplierName || 'Unknown',
          date: inv.date || inv.createdAt, createdAt: inv.createdAt,
          qty: R2(item.qty || item.quantity || 0), remainingQty: ri.remaining, isTracked: ri.isTracked,
          buyingNetPrice: R2(item.buyingNetPrice || item.netPrice || item.unitPrice || 0),
          retailPrice: R2(item.retailPrice || item.sellingPriceRetail || 0),
          retailDiscount: R2(item.retailDiscount || 0),
          wholesalePrice: R2(item.wholesalePrice || item.sellingPriceWholesale || 0),
          wholesaleDiscount: R2(item.wholesaleDiscount || 0),
          loosePrice: R2(item.loosePrice || item.sellingPriceLoose || 0),
          looseDiscount: R2(item.looseDiscount || 0),
        });
      });
    });
  });
  batches.sort((a, b) => getBatchTime(b) - getBatchTime(a));
  return batches;
};

const allocateFIFO = (batches, need, preferredId = '') => {
  if (!need || need <= 0 || !Array.isArray(batches))
    return { allocations: [], allocated: 0, shortage: R2(need || 0) };
  const fifo = [...batches.filter(b => R2(b.remainingQty) > 0)].sort((a, b) => getBatchTime(a) - getBatchTime(b));
  let ordered = fifo;
  if (preferredId) { const p = fifo.find(b => b.batchId === preferredId); if (p) ordered = [p, ...fifo.filter(b => b.batchId !== preferredId)]; }
  let rem = R2(need);
  const allocs = [];
  for (const b of ordered) {
    if (rem <= 0) break;
    const a = R2(b.remainingQty);
    if (a <= 0) continue;
    const u = R2(Math.min(a, rem));
    if (u <= 0) continue;
    allocs.push({ ...b, allocatedQty: u });
    rem = R2(rem - u);
  }
  return { allocations: allocs, allocated: R2(need - rem), shortage: R2(rem) };
};

/* ══════════════════════════════════════════════════════════════
   IMAGES
   ══════════════════════════════════════════════════════════════ */
const DP = "data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Crect width='100' height='100' fill='%23e2e8f0' rx='10'/%3E%3Cpath d='M35 60l10-10 10 10 15-15 10 15' stroke='%2394a3b8' stroke-width='4' fill='none'/%3E%3Ccircle cx='65' cy='40' r='5' fill='%2394a3b8'/%3E%3C/svg%3E";
const DA = "data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Ccircle cx='50' cy='50' r='50' fill='%23dbeafe'/%3E%3Ccircle cx='50' cy='35' r='15' fill='%233b82f6'/%3E%3Cpath d='M20 80a30 30 0 0 1 60 0' stroke='%233b82f6' stroke-width='8' fill='none'/%3E%3C/svg%3E";
const getItemImg = (i) => (i?.picture || i?.images?.[0] || i?.photoURL || i?.imageUrl || '').trim() || DP;
const getCustImg = (c) => (c?.profilePicture || c?.photoURL || c?.image || c?.picture || '').trim() || DA;
const onImgErr = (e, type = 'p') => { e.currentTarget.onerror = null; e.currentTarget.src = type === 'a' ? DA : DP; };

const isPersistedCustomer = (cust) => !!cust?.id && cust.id !== 'CASH_CUSTOMER' && cust.id !== 'TEMP_ORDER_CUSTOMER';

/* ══════════════════════════════════════════════════════════════
   PAYLOAD BUILDERS (WITH ALL PRICE ALIASES TO PREVENT 0.00 PRINT)
   ══════════════════════════════════════════════════════════════ */
const snapshotInvoiceState = ({ safeInvoiceItems, selectedCustomer, finalNetAmount, payAmount, balance, paymentMethod, subTotal, billDiscountPercent, billDiscount, exchangeAmount, totalDiscount, invoiceRemark, selectedBankAccountId, selectedBankAccount }) => {
  const fc = selectedCustomer || { id: 'CASH_CUSTOMER', name: 'Cash Customer', phone: '', address: '' };
  return {
    items: safeInvoiceItems.map(i => {
      const sp = R2(i.sellingPrice || i.price || i.unitPrice || 0);
      const yp = R2(i.yourPrice || sp);
      const q = R2(i.qty || 1);
      const lt = R2(i.lineTotal || (yp * q));
      return {
        ...i,
        sellingPrice: sp,
        price: yp,
        unitPrice: yp,
        rate: yp,
        yourPrice: yp,
        qty: q,
        quantity: q,
        lineTotal: lt,
        total: lt,
        amount: lt,
      };
    }),
    customer: { ...fc },
    netAmount: R2(finalNetAmount),
    grandTotal: R2(finalNetAmount),
    totalAmount: R2(finalNetAmount),
    subTotal: R2(subTotal),
    grossTotal: R2(subTotal),
    payAmount: R2(payAmount),
    paidAmount: R2(payAmount),
    balance: R2(balance),
    paymentMethod,
    billDiscountPercent: R2(billDiscountPercent),
    billDiscount: R2(billDiscount),
    exchangeAmount: R2(exchangeAmount),
    totalDiscount: R2(totalDiscount),
    remark: invoiceRemark || '',
    bankAccountId: selectedBankAccountId || '',
    bankAccount: selectedBankAccount ? { ...selectedBankAccount } : null,
    bankInfo: paymentMethod === 'etransfer' && selectedBankAccount ? { bankAccountId: selectedBankAccount.id, bankName: selectedBankAccount.bankName || '' } : {}
  };
};

const buildInvoicePayload = ({ user, snap, invoiceNo, actionType, mode, isFullCredit }) => ({
  uid: user.uid,
  customerId: snap.customer.id,
  customerName: snap.customer.name,
  customerPhone: snap.customer.phone || '',
  customerAddress: snap.customer.address || '',
  invoiceNo,
  items: snap.items.map(i => ({
    itemId: i.itemId || i.id,
    name: i.name,
    nameSi: i.nameSi || i.sinhalaName || '',
    sellingPrice: R2(i.sellingPrice),
    price: R2(i.yourPrice || i.sellingPrice),
    unitPrice: R2(i.yourPrice || i.sellingPrice),
    rate: R2(i.yourPrice || i.sellingPrice),
    yourPrice: R2(i.yourPrice || i.sellingPrice),
    qty: R2(i.qty || 1),
    quantity: R2(i.qty || 1),
    discountPercent: R2(i.discountPercent || 0),
    discAmount: R2(i.discAmount || 0),
    lineTotal: R2(i.lineTotal),
    total: R2(i.lineTotal),
    amount: R2(i.lineTotal),
    priceType: i.priceType || 'retail',
    uom: i.uom || i.pack || i.unit || 'unit',
    unit: i.uom || i.pack || i.unit || 'unit',
    pack: i.uom || i.pack || i.unit || 'unit',
    packId: i.packId || '',
    packName: i.packName || '',
    uomFactor: R2(i.uomFactor || 1),
    negativeStock: !!i.negativeStock,
    warrantyCode: i.warrantyCode || '',
    warrantyPeriod: i.warrantyPeriod || '',
    preferredBatchId: i.preferredBatchId || '',
    avgBatchCost: R2(i.avgBatchCost || 0),
    allocatedCostTotal: R2(i.allocatedCostTotal || 0),
    mixedBatchPricing: !!i.mixedBatchPricing,
    batchAllocations: (i.batchAllocations || []).map(a => ({
      batchId: a.batchId || '',
      invoiceId: a.invoiceId || '',
      invoiceCollection: a.invoiceCollection || '',
      itemIndex: a.itemIndex ?? -1,
      supplierName: a.supplierName || '',
      buyingNetPrice: R2(a.buyingNetPrice || 0),
      allocatedQty: R2(a.allocatedQty || 0),
      sellOriginalPrice: R2(a.sellOriginalPrice || 0),
      sellDiscountPercent: R2(a.sellDiscountPercent || 0),
      sellNetPrice: R2(a.sellNetPrice || 0),
      allocatedLineTotal: R2(a.allocatedLineTotal || 0),
    })),
  })),
  grossTotal: snap.subTotal,
  subTotal: snap.subTotal,
  billDiscountPercent: snap.billDiscountPercent,
  billDiscount: snap.billDiscount,
  exchangeAmount: snap.exchangeAmount,
  totalDiscount: snap.totalDiscount,
  netAmount: snap.netAmount,
  grandTotal: snap.netAmount,
  totalAmount: snap.netAmount,
  paymentMethod: isFullCredit ? 'credit' : snap.paymentMethod,
  payAmount: snap.payAmount,
  paidAmount: snap.payAmount,
  balance: snap.balance,
  itemCount: snap.items.length,
  createdAt: serverTimestamp(),
  mode,
  status: actionType === 'draft' ? 'draft' : 'completed',
  remarks: snap.remark,
  ...snap.bankInfo,
});

const buildOutputInvoicePayload = ({ invoiceId, invoiceNo, user, snap, isFullCredit, actionType, custWithKey }) => ({
  id: invoiceId,
  invoiceId,
  invoiceNo,
  uid: user.uid,
  customerId: snap.customer.id,
  customerName: snap.customer.name,
  customerPhone: snap.customer.phone || '',
  customerAddress: snap.customer.address || '',
  portalAccessKey: custWithKey?.portalAccessKey || '',
  items: snap.items.map(i => {
    const finalUnitPrice = R2(
      (i.yourPrice && i.yourPrice > 0) ? i.yourPrice :
      (i.sellingPrice && i.sellingPrice > 0) ? i.sellingPrice :
      (i.price && i.price > 0) ? i.price :
      (i.unitPrice && i.unitPrice > 0) ? i.unitPrice :
      (i.lineTotal && i.qty > 0) ? (i.lineTotal / i.qty) : 0
    );
    const finalSellingPrice = R2(i.sellingPrice > 0 ? i.sellingPrice : finalUnitPrice);
    const finalQty = R2(i.qty || 1);
    const finalLineTotal = R2(i.lineTotal > 0 ? i.lineTotal : (finalUnitPrice * finalQty));
    const activeUom = i.uom || i.pack || i.unit || 'unit';
    return {
      itemId: i.itemId || i.id,
      id: i.itemId || i.id,
      name: i.name,
      nameSi: i.nameSi || i.sinhalaName || '',
      sellingPrice: finalSellingPrice,
      price: finalUnitPrice,
      unitPrice: finalUnitPrice,
      rate: finalUnitPrice,
      netPrice: finalUnitPrice,
      yourPrice: finalUnitPrice,
      qty: finalQty,
      quantity: finalQty,
      discountPercent: R2(i.discountPercent || 0),
      discAmount: R2(i.discAmount || 0),
      lineTotal: finalLineTotal,
      total: finalLineTotal,
      amount: finalLineTotal,
      subTotal: finalLineTotal,
      priceType: i.priceType || 'retail',
      uom: activeUom,
      unit: activeUom,
      pack: activeUom,
      packName: i.packName || activeUom,
      warrantyCode: i.warrantyCode || '',
      warrantyPeriod: i.warrantyPeriod || '',
      mixedBatchPricing: !!i.mixedBatchPricing,
      batchAllocations: (i.batchAllocations || []).map(a => ({
        batchId: a.batchId || '',
        allocatedQty: R2(R2(a.allocatedQty || 0) * R2(i.uomFactor || 1)),
        sellNetPrice: R2(a.sellNetPrice || 0),
        allocatedLineTotal: R2(a.allocatedLineTotal || 0),
      })),
    };
  }),
  grossTotal: snap.subTotal,
  subTotal: snap.subTotal,
  billDiscountPercent: snap.billDiscountPercent,
  billDiscount: snap.billDiscount,
  exchangeAmount: snap.exchangeAmount,
  totalDiscount: snap.totalDiscount,
  netAmount: snap.netAmount,
  grandTotal: snap.netAmount,
  totalAmount: snap.netAmount,
  payAmount: snap.payAmount,
  paidAmount: snap.payAmount,
  balance: snap.balance,
  paymentMethod: isFullCredit ? 'credit' : snap.paymentMethod,
  remarks: snap.remark,
  createdAt: new Date(),
  date: new Date().toISOString().split('T')[0],
  initialMode: actionType === 'link' ? 'share' : 'print',
});

/* ══════════════════════════════════════════════════════════════
   MAIN POS INVOICE COMPONENT
   ══════════════════════════════════════════════════════════════ */
export default function POSInvoice({ mode = 'invoice', lang: initialLang = 'si' }) {
  const [lang, setLangState] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('language') || initialLang || 'si';
    return initialLang || 'si';
  });

  const t = TRANSLATIONS[lang] || TRANSLATIONS.si;
  const { user } = useUserAuth();
  const searchParams = useSearchParams();

  /* ── Refs ── */
  const lastScannedRef = useRef('');
  const lastScannedTimeRef = useRef(0);
  const customerSearchContainerRef = useRef(null);
  const itemSearchContainerRef = useRef(null);
  const isMountedRef = useRef(true);
  const savingRef = useRef(false);
  const itemSearchInputRef = useRef(null);
  const customerSearchInputRef = useRef(null);
  const payAmountInputRef = useRef(null);
  const qtyInputRefs = useRef({});
  const lastAddedLineIdRef = useRef(null);

  /* ── Data state ── */
  const [allItems, setAllItems] = useState(() => loadCache(CACHE_KEY_ITEMS) || []);
  const [allCustomers, setAllCustomers] = useState(() => loadCache(CACHE_KEY_CUSTOMERS) || []);
  const [dataReady, setDataReady] = useState(() => !!(loadCache(CACHE_KEY_ITEMS)?.length));
  const [purchaseSources, setPurchaseSources] = useState({ purchases: [], purchaseInvoices: [], stockIn: [] });
  const [bankAccounts, setBankAccounts] = useState([]);

  /* ── Invoice state ── */
  const [invoiceItems, setInvoiceItems] = useState([]);
  const [itemSearch, setItemSearch] = useState('');
  const [showItemDropdown, setShowItemDropdown] = useState(false);
  const [showScanner, setShowScanner] = useState(false);
  const [lastScannedDisplay, setLastScannedDisplay] = useState('');
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);
  const [customerSearch, setCustomerSearch] = useState('');
  const [billDiscountPercent, setBillDiscountPercent] = useState(0);
  const [billDiscount, setBillDiscount] = useState(0);
  const [exchangeAmount, setExchangeAmount] = useState(0);
  const [invoiceRemark, setInvoiceRemark] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [payAmount, setPayAmount] = useState(0);
  const [selectedBankAccountId, setSelectedBankAccountId] = useState('');
  const [stockControlEnabled, setStockControlEnabled] = useState(true);

  /* ── Modals & UI ── */
  const [packModalData, setPackModalData] = useState(null); // { item, packs }
  const [saving, setSaving] = useState(false);
  const [toastMsg, setToastMsg] = useState('');
  const [outputInvoice, setOutputInvoice] = useState(null);
  const [activeItemIdx, setActiveItemIdx] = useState(0);
  const [activeCustIdx, setActiveCustIdx] = useState(0);

  const showToast = useCallback((msg) => { setToastMsg(msg); setTimeout(() => setToastMsg(''), 3000); }, []);

  // Customer Detail Page Link
  const openCustomerDetail = useCallback((customerId, e) => {
    if (e) { e.stopPropagation(); e.preventDefault(); }
    if (!customerId || customerId === 'CASH_CUSTOMER' || customerId === 'TEMP_ORDER_CUSTOMER') return;
    const url = `/customers/view?id=${encodeURIComponent(customerId)}`;
    if (typeof window !== 'undefined') window.open(url, '_blank') || (window.location.href = url);
  }, []);

  /* ── Listeners ── */
  useEffect(() => {
    if (!user?.uid) return;
    const unsubs = [];
    unsubs.push(onSnapshot(query(collection(db, 'items'), where('uid', '==', user.uid)), s => {
      const data = s.docs.map(d => ({ id: d.id, ...d.data() }));
      setAllItems(data); setDataReady(true);
      saveCache(CACHE_KEY_ITEMS, data);
    }));
    unsubs.push(onSnapshot(query(collection(db, 'customers'), where('uid', '==', user.uid)), s => {
      const data = s.docs.map(d => ({ id: d.id, ...d.data() }));
      setAllCustomers(data);
      saveCache(CACHE_KEY_CUSTOMERS, data);
    }));
    unsubs.push(onSnapshot(collection(db, `users/${user.uid}/bankAccounts`), snap => {
      const accs = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(a => a.isActive !== false);
      setBankAccounts(accs);
      setSelectedBankAccountId(prev => prev || (accs[0]?.id ?? ''));
    }));
    return () => unsubs.forEach(u => u());
  }, [user?.uid]);

  /* ── Calculations ── */
  const calcLineTotals = useCallback((item) => {
    const sp = R2(item?.sellingPrice || item?.price || item?.unitPrice || 0);
    const q = R2(item?.qty || 1);
    const da = Math.max(0, Math.min(R2(item?.discAmount || 0), sp));
    let yp = R2(item?.yourPrice || 0);
    if (yp <= 0) yp = Math.max(0, R2(sp - da));
    if (yp <= 0 && sp > 0) yp = sp;
    const lt = R2(yp * q);
    return {
      ...item,
      sellingPrice: sp,
      price: yp,
      unitPrice: yp,
      rate: yp,
      netPrice: yp,
      qty: q,
      quantity: q,
      discAmount: da,
      yourPrice: yp,
      lineTotal: lt,
      total: lt,
      amount: lt,
      subTotal: lt,
    };
  }, []);

  const enrichLine = useCallback((draft) => {
    try {
      if (!draft) return draft;
      let line = calcLineTotals({ ...draft });
      const batches = Array.isArray(line?.allBatches) ? line.allBatches : [];
      const f = Math.max(0.0001, R2(line?.uomFactor || 1));
      const needBase = R2(R2(line?.qty || 1) / f);
      const { allocations, allocated, shortage } = allocateFIFO(batches, needBase, line?.preferredBatchId || '');
      const costTotal = R2(allocations.reduce((s, a) => s + R2(a.buyingNetPrice) * R2(a.allocatedQty), 0));
      return {
        ...line,
        batchAllocations: allocations,
        allocatedQty: allocated,
        allocationShortage: shortage,
        allocatedCostTotal: costTotal,
        avgBatchCost: allocated > 0 ? R2(costTotal / allocated) : 0,
        selectedBatch: allocations[0] || null,
      };
    } catch {
      return draft ? calcLineTotals(draft) : draft;
    }
  }, [calcLineTotals]);

  const safeInvoiceItems = useMemo(() => Array.isArray(invoiceItems) ? invoiceItems.filter(i => i?.itemId) : [], [invoiceItems]);

  const getItemTotalStock = useCallback((itemOrId) => {
    if (!itemOrId) return 0;
    const itemId = typeof itemOrId === 'string' ? itemOrId : itemOrId.id;
    const live = allItems.find(i => i.id === itemId);
    return live ? getDocStock(live) : 0;
  }, [allItems]);

  const getAvailableStock = useCallback((itemId, excludeKey = null) => {
    const total = getItemTotalStock(itemId);
    const reserved = safeInvoiceItems.reduce((sum, line) => {
      if (!line || line.itemId !== itemId) return sum;
      if (excludeKey && (line.lineId || line.itemId) === excludeKey) return sum;
      const lf = Math.max(0.0001, R2(line.uomFactor || 1));
      return sum + R2(R2(line.qty) / lf);
    }, 0);
    return R2(total - reserved);
  }, [getItemTotalStock, safeInvoiceItems]);

  /* ══════════════════════════════════════════════════════════════
     ADD ITEM WITH PACK (LIFO - Top of the list)
     ══════════════════════════════════════════════════════════════ */
  const addItemWithPack = useCallback((item, packOption = null) => {
    if (!item?.id) return;
    const packs = getItemPacks(item);

    // If item has multiple packs and no specific pack was chosen, trigger upfront modal
    if (!packOption && packs.length > 1) {
      setItemSearch('');
      setShowItemDropdown(false);
      setPackModalData({ item, packs });
      return;
    }

    const chosen = packOption || packs[0] || {
      id: 'base',
      name: getBaseUnit(item),
      unit: getBaseUnit(item),
      factor: 1,
      sellingPrice: getOriginalPrice(item, 'retail'),
      yourPrice: getYourPrice(item, 'retail'),
      priceType: 'retail'
    };

    const batches = extractBatches(item.id, purchaseSources);
    const avail = getAvailableStock(item.id);
    const bu = getBaseUnit(item);
    const iu = getItemAvailableUnits(item);
    const factor = chosen.factor > 0 ? chosen.factor : 1;

    let sp = R2(chosen.sellingPrice);
    let yp = R2(chosen.yourPrice);
    if (sp <= 0) {
      const pd = calcPricesForUom(item, chosen.priceType || 'retail', factor);
      sp = pd.sellingPrice;
      yp = pd.yourPrice;
    }
    if (yp <= 0) yp = sp;
    const da = Math.max(0, R2(sp - yp));
    const dp = sp > 0 ? R2((da / sp) * 100) : 0;

    const nid = `${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    lastAddedLineIdRef.current = nid;

    const newLine = enrichLine({
      itemId: item.id,
      name: item.name,
      nameSi: getSinhala(item),
      photoURL: getItemImg(item),
      sellingPrice: sp,
      price: yp,
      unitPrice: yp,
      rate: yp,
      netPrice: yp,
      yourPrice: yp,
      discAmount: da,
      discountPercent: dp,
      qty: 1,
      quantity: 1,
      lineTotal: yp,
      total: yp,
      amount: yp,
      maxStock: getItemTotalStock(item),
      priceType: chosen.priceType || 'retail',
      originalItem: item,
      rack: getRack(item),
      uom: chosen.unit || bu,
      unit: chosen.unit || bu,
      pack: chosen.unit || bu,
      packId: chosen.id,
      packName: chosen.name,
      uomName: bu,
      availableUnits: iu,
      uomFactor: factor,
      warrantyCode: getWarrantyInfo(item).code,
      warrantyPeriod: getWarrantyInfo(item).period,
      lineId: nid,
      allBatches: batches,
      preferredBatchId: '',
      manualPriceOverride: false,
      negativeStock: avail <= 0,
    });

    // ✅ LIFO: Prepend to top of array!
    setInvoiceItems(prev => {
      if (!Array.isArray(prev)) return [newLine];
      const existIdx = prev.findIndex(i =>
        i && i.itemId === item.id &&
        (i.packId || i.uom) === (chosen.id || chosen.unit) &&
        !i.warrantyCode?.trim()
      );
      if (existIdx >= 0) {
        const existing = prev[existIdx];
        const updated = enrichLine({
          ...existing,
          qty: R2(existing.qty + 1),
          quantity: R2(existing.qty + 1),
          allBatches: batches
        });
        const remaining = prev.filter((_, idx) => idx !== existIdx);
        return [updated, ...remaining]; // Move updated item to index 0 (top)
      }
      return [newLine, ...prev]; // Prepend new item to index 0 (top)
    });

    setItemSearch('');
    setShowItemDropdown(false);
    setPackModalData(null);
  }, [purchaseSources, getAvailableStock, getItemTotalStock, enrichLine]);

  // General add item wrapper
  const addItemToInvoice = useCallback((item) => {
    addItemWithPack(item, null);
  }, [addItemWithPack]);

  // Change Pack / Unit for an existing line item in the cart
  const handleLinePackChange = useCallback((lineKey, newPackId) => {
    setInvoiceItems(prev => {
      if (!Array.isArray(prev)) return prev;
      return prev.map(line => {
        if ((line.lineId || line.itemId) !== lineKey) return line;
        const packs = getItemPacks(line.originalItem || line);
        const chosen = packs.find(p => p.id === newPackId) || packs[0];
        if (!chosen) return line;

        let sp = R2(chosen.sellingPrice);
        let yp = R2(chosen.yourPrice);
        if (sp <= 0) {
          const pd = calcPricesForUom(line.originalItem, chosen.priceType || 'retail', chosen.factor || 1);
          sp = pd.sellingPrice;
          yp = pd.yourPrice;
        }
        if (yp <= 0) yp = sp;
        const da = Math.max(0, R2(sp - yp));
        const dp = sp > 0 ? R2((da / sp) * 100) : 0;

        const updated = {
          ...line,
          packId: chosen.id,
          packName: chosen.name,
          uom: chosen.unit,
          unit: chosen.unit,
          pack: chosen.unit,
          uomFactor: chosen.factor || 1,
          priceType: chosen.priceType || 'retail',
          sellingPrice: sp,
          yourPrice: yp,
          price: yp,
          unitPrice: yp,
          rate: yp,
          netPrice: yp,
          discAmount: da,
          discountPercent: dp,
          manualPriceOverride: false,
        };
        return enrichLine(updated);
      });
    });
  }, [enrichLine]);

  /* ── Line field updates ── */
  const updateItemField = useCallback((key, field, value) => {
    setInvoiceItems(prev => {
      if (!Array.isArray(prev)) return prev;
      return prev.map(item => {
        if (!item || (item.lineId || item.itemId) !== key) return item;
        let u = { ...item };
        if (field === 'qty') {
          const req = R2(value);
          if (req <= 0) return item;
          u.qty = req;
          u.quantity = req;
          return enrichLine(u);
        }
        if (field === 'sellingPrice') {
          const sp = R2(value);
          u.sellingPrice = sp;
          u.yourPrice = sp;
          u.price = sp;
          u.unitPrice = sp;
          u.rate = sp;
          return enrichLine(u);
        }
        if (field === 'discountPercent') {
          const p = Math.max(0, Math.min(100, R2(value)));
          u.discountPercent = p;
          u.discAmount = R2(u.sellingPrice * (p / 100));
          u.yourPrice = R2(u.sellingPrice - u.discAmount);
          u.price = u.yourPrice;
          u.unitPrice = u.yourPrice;
          return enrichLine(u);
        }
        u[field] = value;
        return enrichLine(u);
      });
    });
  }, [enrichLine]);

  const removeItem = useCallback((key) => {
    setInvoiceItems(prev => Array.isArray(prev) ? prev.filter(i => (i.lineId || i.itemId) !== key) : prev);
  }, []);

  /* ── Search Filters ── */
  const filteredItems = useMemo(() => {
    const s = itemSearch.toLowerCase().trim();
    if (!s) return [];
    return allItems.filter(i => {
      const x = [i.name, i.sinhalaName, i.nameSi, i.itemCode, i.barcode, getRack(i)].filter(Boolean).join(' ').toLowerCase();
      return s.split(/\s+/).every(w => x.includes(w));
    }).slice(0, 40);
  }, [allItems, itemSearch]);

  const filteredCustomers = useMemo(() => {
    const raw = customerSearch.trim();
    if (!raw) return allCustomers.slice(0, 20);
    const lower = raw.toLowerCase(), terms = lower.split(/\s+/);
    const isDigits = /^[\d\+\s\-]+$/.test(raw), normSearch = normalizePhone(raw);
    return allCustomers.filter(c => {
      if (isDigits && c.phone && normalizePhone(c.phone).includes(normSearch)) return true;
      const tx = [c.name, c.phone].filter(Boolean).join(' ').toLowerCase();
      return terms.every(term => tx.includes(term));
    }).slice(0, 20);
  }, [allCustomers, customerSearch]);

  /* ── Totals ── */
  const subTotal = useMemo(() => R2(safeInvoiceItems.reduce((s, i) => s + R2(i.sellingPrice) * R2(i.qty), 0)), [safeInvoiceItems]);
  const totalItemDiscount = useMemo(() => R2(safeInvoiceItems.reduce((s, i) => s + R2(i.discAmount) * R2(i.qty), 0)), [safeInvoiceItems]);
  const totalDiscount = useMemo(() => R2(totalItemDiscount + R2(billDiscount)), [totalItemDiscount, billDiscount]);
  const finalNetAmount = useMemo(() => R2(Math.max(0, subTotal - totalDiscount - R2(exchangeAmount))), [subTotal, totalDiscount, exchangeAmount]);
  const balance = useMemo(() => R2(R2(payAmount) - finalNetAmount), [payAmount, finalNetAmount]);
  const isFullyPaid = balance >= -0.01;
  const selectedBankAccount = useMemo(() => bankAccounts.find(a => a.id === selectedBankAccountId) || null, [bankAccounts, selectedBankAccountId]);

  useEffect(() => {
    setBillDiscount(billDiscountPercent > 0 ? R2(subTotal * (billDiscountPercent / 100)) : 0);
  }, [subTotal, billDiscountPercent]);

  /* ── Clear Form ── */
  const clearForm = useCallback(() => {
    setInvoiceItems([]); setBillDiscountPercent(0); setBillDiscount(0); setExchangeAmount(0); setPayAmount(0);
    setPaymentMethod('cash'); setInvoiceRemark(''); setSelectedCustomer(null);
    setCustomerSearch(''); setItemSearch(''); setShowItemDropdown(false); setPackModalData(null);
    setTimeout(() => itemSearchInputRef.current?.focus(), 150);
  }, []);

  /* ══════════════════════════════════════════════════════════════
     ⚡ SAVE INVOICE (INSTANT PRINT + DUAL-SAVE)
     ══════════════════════════════════════════════════════════════ */
  const handleSaveInvoice = useCallback(async (actionType) => {
    if (!safeInvoiceItems.length || savingRef.current) return;
    if (paymentMethod === 'etransfer' && !selectedBankAccountId) return showToast(t.selectBankPlease);
    if (actionType !== 'draft' && !isFullyPaid && !isPersistedCustomer(selectedCustomer)) {
      return showToast(`⚠️ ${t.customerRequired}`);
    }

    savingRef.current = true;
    setSaving(true);

    const snap = snapshotInvoiceState({
      safeInvoiceItems, selectedCustomer, finalNetAmount, payAmount,
      balance, paymentMethod, subTotal, billDiscountPercent, billDiscount,
      exchangeAmount, totalDiscount, invoiceRemark, selectedBankAccountId, selectedBankAccount
    });

    const now = new Date();
    const timestampStr = now.toISOString();
    const invoiceId = `inv_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const invoiceNo = `INV-${Date.now().toString().slice(-6)}`;
    const isFullCredit = snap.payAmount < 1 && snap.netAmount > 0;

    // 1. ⚡ INSTANT PRINT OUTPUT PAYLOAD TRIGGER
    if (actionType === 'print' || actionType === 'link') {
      const outputPayload = buildOutputInvoicePayload({
        invoiceId, invoiceNo, user, snap, isFullCredit, actionType, custWithKey: snap.customer
      });
      setOutputInvoice(outputPayload);
    }

    // 2. ⚡ INSTANT LOCAL HARD DISK PERSISTENCE (Dexie)
    try {
      if (localDb?.invoices) {
        await localDb.invoices.put({
          id: invoiceId, invoiceNo, uid: user.uid,
          customerId: snap.customer.id, customerName: snap.customer.name,
          grandTotal: snap.netAmount, totalAmount: snap.netAmount, netAmount: snap.netAmount,
          subTotal: snap.subTotal, paidAmount: snap.payAmount, payAmount: snap.payAmount,
          balance: snap.balance, paymentMethod: isFullCredit ? 'credit' : snap.paymentMethod,
          status: actionType === 'draft' ? 'draft' : 'completed',
          items: snap.items, remarks: snap.remark || '',
          synced: 0, _synced: false, createdAt: timestampStr, updatedAt: timestampStr,
        });
      }
    } catch (e) {
      console.warn('Local hard drive save error:', e);
    }

    // 3. UI RESET FOR NEXT CUSTOMER
    clearForm();
    showToast(`✅ ${t.successMsg}`);
    savingRef.current = false;
    setSaving(false);

    // 4. 🌐 BACKGROUND CLOUD FIRESTORE SYNC
    (async () => {
      try {
        const fbBatch = writeBatch(db);
        const invDocRef = doc(collection(db, actionType === 'draft' ? 'drafts' : 'invoices'), invoiceId);
        fbBatch.set(invDocRef, buildInvoicePayload({ user, snap, invoiceNo, actionType, mode, isFullCredit }));
        if (actionType !== 'draft') {
          snap.items.forEach(i => {
            const f = Math.max(0.0001, R2(i.uomFactor || 1));
            const qtyBase = R2(R2(i.qty || 1) / f);
            fbBatch.update(doc(db, 'items', i.itemId), {
              stock: increment(-qtyBase),
              currentStock: increment(-qtyBase),
              'stocks.Main_Store': increment(-qtyBase)
            });
          });
          if (isPersistedCustomer(snap.customer) && snap.balance < -0.01) {
            fbBatch.update(doc(db, 'customers', snap.customer.id), {
              currentBalance: increment(Math.abs(snap.balance))
            });
          }
        }
        await fbBatch.commit();
        if (localDb?.invoices) await localDb.invoices.update(invoiceId, { synced: 1, _synced: true });
      } catch (cloudErr) {
        console.error('Cloud Sync deferred to local cache:', cloudErr);
      }
    })();
  }, [
    safeInvoiceItems, paymentMethod, selectedBankAccountId, selectedCustomer,
    isFullyPaid, finalNetAmount, payAmount, balance, subTotal, billDiscountPercent,
    billDiscount, exchangeAmount, totalDiscount, invoiceRemark, selectedBankAccount,
    user, mode, clearForm, showToast, t
  ]);

  /* ── Keyboard Shortcuts ── */
  useEffect(() => {
    const h = (e) => {
      if (packModalData || outputInvoice) return;
      if (e.key === 'F1') { e.preventDefault(); itemSearchInputRef.current?.focus(); return; }
      if (e.key === 'F2') { e.preventDefault(); customerSearchInputRef.current?.focus(); return; }
      if (e.key === 'F4') { e.preventDefault(); payAmountInputRef.current?.focus(); return; }
      if (e.key === 'F5') { e.preventDefault(); setPayAmount(finalNetAmount); showToast(`💵 Full Pay: Rs.${fmt(finalNetAmount)}`); return; }
      if (e.key === 'F6') { e.preventDefault(); setShowScanner(p => !p); return; }
      if (e.key === 'F7') { e.preventDefault(); safeInvoiceItems.length && handleSaveInvoice('draft'); return; }
      if (e.key === 'F8') { e.preventDefault(); safeInvoiceItems.length && handleSaveInvoice('save'); return; }
      if (e.key === 'F9') { e.preventDefault(); safeInvoiceItems.length && handleSaveInvoice('link'); return; }
      if (e.key === 'F10') { e.preventDefault(); safeInvoiceItems.length && handleSaveInvoice('print'); return; }
      if (e.key === 'F12') { e.preventDefault(); safeInvoiceItems.length && clearForm(); return; }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [packModalData, outputInvoice, safeInvoiceItems, finalNetAmount, handleSaveInvoice, clearForm, showToast]);

  return (
    <div style={{ padding: 10, backgroundColor: '#f8fafc', minHeight: '100vh', paddingBottom: 100 }}>
      <style>{printStyles}</style>
      <style>{inputFixStyles}</style>
      <style>{badgeStyles}</style>
      <style>{keyboardStyles}</style>

      {toastMsg && (
        <div style={{ position: 'fixed', top: 20, left: '50%', transform: 'translateX(-50%)', background: '#334155', color: '#fff', padding: '10px 20px', borderRadius: 8, zIndex: 9999, maxWidth: '90%', textAlign: 'center', boxShadow: '0 4px 12px rgba(0,0,0,0.2)' }}>
          {toastMsg}
        </div>
      )}

      {/* Invoice Output Manager (Instant Print / Thermal Receipt) */}
      {outputInvoice && (
        <InvoiceOutputManager
          invoice={outputInvoice}
          initialMode={outputInvoice.initialMode || 'print'}
          onClose={() => setOutputInvoice(null)}
        />
      )}

      {/* Keyboard Helper Bar */}
      <div className="no-print kb-help-bar">
        <span style={{ color: '#fbbf24', fontSize: 11, fontWeight: 900, marginRight: 4 }}>⌨️</span>
        {[['F1', 'භාණ්ඩ'], ['F2', 'පාරිභෝගික'], ['F4', 'ගෙවීම'], ['F5', 'Full'], ['F6', 'Scan'], ['F7', 'Draft'], ['F8', 'Save'], ['F9', 'WA'], ['F10', 'Print'], ['F12', 'Clear']].map(([k, d]) => (
          <React.Fragment key={k}><span className="kb-help-key">{k}</span><span className="kb-help-desc">{d}</span></React.Fragment>
        ))}
      </div>

      {/* HEADER */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 6 }}>
        <h2 style={{ margin: 0, fontSize: 20, color: '#1e293b' }}>🧾 {t.title}</h2>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <button onClick={() => setStockControlEnabled(p => !p)} style={{ padding: '7px 11px', borderRadius: 8, fontSize: 12, fontWeight: 800, cursor: 'pointer', border: 'none', background: stockControlEnabled ? '#f0fdf4' : '#fffbeb', color: stockControlEnabled ? '#16a34a' : '#b45309' }}>{stockControlEnabled ? '🔒 Stock ON' : '🔓 Stock OFF'}</button>
          <button onClick={() => { window.location.href = '/invoice-list'; }} style={{ background: '#3b82f6', color: 'white', border: 'none', padding: '7px 11px', borderRadius: 8, fontSize: 12, fontWeight: 'bold', cursor: 'pointer' }}>📋 {t.invoiceListPage}</button>
          {safeInvoiceItems.length > 0 && (
            <button onClick={clearForm} style={{ background: '#fee2e2', color: '#dc2626', border: 'none', padding: '7px 11px', borderRadius: 8, fontSize: 12, fontWeight: 'bold', cursor: 'pointer' }}>🗑️ Clear [F12]</button>
          )}
        </div>
      </div>

      {/* BARCODE SCANNER BUTTON */}
      <div className="no-print" style={{ marginBottom: 10 }}>
        <button onClick={() => setShowScanner(true)} style={{ width: '100%', padding: 13, background: 'linear-gradient(135deg,#22c55e,#16a34a)', color: 'white', border: 'none', borderRadius: 10, fontWeight: 'bold', fontSize: 15, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
          📷 {t.scannerBtn} <span className="kb-shortcut-badge">F6</span>
        </button>
      </div>
      <MobileBarcodeScanner isOpen={showScanner} onClose={() => setShowScanner(false)} onScan={(code) => {
        const item = allItems.find(i => (i.barcode || '').trim().toLowerCase() === code.trim().toLowerCase() || (i.itemCode || '').trim().toLowerCase() === code.trim().toLowerCase());
        if (item) addItemToInvoice(item); else showToast(`❌ ${t.barcodeNotFound}: ${code}`);
      }} />

      {/* SEARCH ITEM INPUT */}
      <div ref={itemSearchContainerRef} className="no-print" style={{ marginBottom: 10, position: 'relative' }}>
        <input
          ref={itemSearchInputRef}
          placeholder={`${t.searchItem} [F1]`}
          value={itemSearch}
          onChange={e => { setItemSearch(e.target.value); setShowItemDropdown(true); }}
          onFocus={() => { if (itemSearch) setShowItemDropdown(true); }}
          style={{ width: '100%', padding: 14, borderRadius: 8, border: '2px solid #3b82f6', fontSize: 16, boxSizing: 'border-box', outline: 'none' }}
        />
        {showItemDropdown && itemSearch && filteredItems.length > 0 && (
          <div style={{ position: 'absolute', width: '100%', background: 'white', border: '1px solid #cbd5e1', borderRadius: 8, zIndex: 100, maxHeight: '55vh', overflowY: 'auto', boxShadow: '0 8px 24px rgba(0,0,0,0.15)' }}>
            <div style={{ padding: '8px 12px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', fontSize: 12, color: '#64748b', fontWeight: 600, display: 'flex', justifyContent: 'space-between' }}>
              <span>🔍 {filteredItems.length} items</span>
              <button onClick={() => setShowItemDropdown(false)} style={{ background: 'none', border: 'none', fontSize: 16, color: '#94a3b8', cursor: 'pointer' }}>✕</button>
            </div>
            {filteredItems.map(i => {
              const packs = getItemPacks(i);
              const op = getOriginalPrice(i);
              return (
                <div key={i.id} onClick={() => addItemToInvoice(i)} style={{ padding: '12px', borderBottom: '1px solid #f1f5f9', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 10 }}>
                  <img src={getItemImg(i)} alt="" onError={e => onImgErr(e)} style={{ width: 44, height: 44, borderRadius: 6, objectFit: 'cover' }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 15, color: '#0f172a' }}>{i.name}</div>
                    {getSinhala(i) && <div style={{ fontSize: 13, color: '#1d4ed8' }}>{getSinhala(i)}</div>}
                    <div style={{ fontSize: 13, fontWeight: 800, color: '#16a34a', marginTop: 2 }}>Rs.{fmt(op)}</div>
                    {/* Direct Unit / Pack selection pills inside dropdown */}
                    {packs.length > 1 && (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                        {packs.map(p => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              addItemWithPack(i, p);
                            }}
                            style={{
                              background: p.isLoose ? '#fef3c7' : p.isWholesale ? '#f3e8ff' : '#e0f2fe',
                              border: p.isLoose ? '1px solid #f59e0b' : p.isWholesale ? '1px solid #a855f7' : '1px solid #38bdf8',
                              color: p.isLoose ? '#92400e' : p.isWholesale ? '#6b21a8' : '#0369a1',
                              padding: '4px 8px', borderRadius: 6, fontSize: 11, fontWeight: 800, cursor: 'pointer'
                            }}
                          >
                            {p.isLoose ? '⚖️' : '📦'} {p.name}: Rs.{fmt(p.yourPrice || p.sellingPrice)}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <span style={{ fontSize: 22, color: '#3b82f6', fontWeight: 900 }}>＋</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 📦 UPFRONT PACK / UNIT SELECTION MODAL */}
      {packModalData && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.65)', backdropFilter: 'blur(3px)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: 'white', borderRadius: 14, width: '100%', maxWidth: 480, overflow: 'hidden', boxShadow: '0 20px 40px rgba(0,0,0,0.25)', animation: 'badgePop 0.2s ease-out' }}>
            <div style={{ padding: '16px 20px', background: 'linear-gradient(135deg,#1e293b,#334155)', color: 'white' }}>
              <h3 style={{ margin: 0, fontSize: 17, display: 'flex', alignItems: 'center', gap: 6 }}>
                {t.selectPackTitle}
              </h3>
              <p style={{ margin: '4px 0 0', fontSize: 13, color: '#94a3b8' }}>
                {packModalData.item.name} {getSinhala(packModalData.item) ? `(${getSinhala(packModalData.item)})` : ''}
              </p>
            </div>
            <div style={{ padding: 18, maxHeight: '60vh', overflowY: 'auto' }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#475569', marginBottom: 12 }}>
                {t.selectPackDesc}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
                {packModalData.packs.map(p => (
                  <div
                    key={p.id}
                    onClick={() => addItemWithPack(packModalData.item, p)}
                    style={{
                      padding: 14, borderRadius: 10, cursor: 'pointer',
                      border: p.isLoose ? '2px solid #f59e0b' : p.isWholesale ? '2px solid #8b5cf6' : '2px solid #3b82f6',
                      background: p.isLoose ? '#fffbeb' : p.isWholesale ? '#f5f3ff' : '#eff6ff',
                      transition: 'transform 0.1s, box-shadow 0.1s',
                      display: 'flex', flexDirection: 'column', gap: 4
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: 14, fontWeight: 800, color: '#1e293b' }}>
                        {p.isLoose ? '⚖️' : '📦'} {p.name}
                      </span>
                      <span style={{ fontSize: 9, fontWeight: 900, padding: '2px 6px', borderRadius: 4, background: p.isLoose ? '#f59e0b' : '#3b82f6', color: 'white' }}>
                        {p.priceType.toUpperCase()}
                      </span>
                    </div>
                    <div style={{ fontSize: 18, fontWeight: 900, color: '#15803d', marginTop: 4 }}>
                      Rs.{fmt(p.yourPrice || p.sellingPrice)}
                    </div>
                    <div style={{ fontSize: 11, color: '#64748b' }}>
                      1 {p.unit}
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div style={{ padding: '12px 18px', background: '#f8fafc', borderTop: '1px solid #e2e8f0', textAlign: 'right' }}>
              <button
                type="button"
                onClick={() => setPackModalData(null)}
                style={{ padding: '8px 18px', borderRadius: 8, border: '1px solid #cbd5e1', background: 'white', color: '#475569', fontWeight: 700, cursor: 'pointer' }}
              >
                {t.cancel}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 🧾 INVOICE CART ITEMS (LIFO - TOP DISPLAY) */}
      <div style={{ background: 'white', borderRadius: 10, border: '1px solid #e2e8f0', overflow: 'hidden', marginBottom: 12 }}>
        <div style={{ padding: '10px 14px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', fontWeight: 800, fontSize: 14, display: 'flex', justifyContent: 'space-between', color: '#334155' }}>
          <span>භාණ්ඩ ලැයිස්තුව ({safeInvoiceItems.length})</span>
          <span>එකතුව: Rs.{fmt(subTotal)}</span>
        </div>
        {safeInvoiceItems.length === 0 ? (
          <div style={{ padding: 30, textAlign: 'center', color: '#94a3b8', fontSize: 14 }}>
            භාණ්ඩ එකතු කර නොමැත. [F1] ඔබා භාණ්ඩයක් තෝරන්න.
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13 }}>
              <thead>
                <tr style={{ background: '#f1f5f9', borderBottom: '1px solid #cbd5e1', color: '#475569' }}>
                  <th style={{ padding: '8px 10px', width: 30 }}>#</th>
                  <th style={{ padding: '8px 10px' }}>භාණ්ඩය / Pack & Unit</th>
                  <th style={{ padding: '8px 10px', width: 110 }}>මිල (MRP)</th>
                  <th style={{ padding: '8px 10px', width: 90 }}>Disc %</th>
                  <th style={{ padding: '8px 10px', width: 120 }}>ප්‍රමාණය (Qty)</th>
                  <th style={{ padding: '8px 10px', width: 110, textAlign: 'right' }}>එකතුව</th>
                  <th style={{ padding: '8px 10px', width: 40, textAlign: 'center' }}>✕</th>
                </tr>
              </thead>
              <tbody>
                {safeInvoiceItems.map((line, idx) => {
                  const key = line.lineId || line.itemId;
                  const packs = getItemPacks(line.originalItem || line);
                  return (
                    <tr key={key} style={{ borderBottom: '1px solid #f1f5f9', background: idx === 0 ? '#f0fdf4' : 'white' }}>
                      <td style={{ padding: '10px 10px', fontWeight: 700, color: '#94a3b8' }}>{idx + 1}</td>
                      <td style={{ padding: '10px 10px' }}>
                        <div style={{ fontWeight: 700, fontSize: 14, color: '#0f172a' }}>{line.name}</div>
                        {line.nameSi && <div style={{ fontSize: 12, color: '#1d4ed8' }}>{line.nameSi}</div>}
                        
                        {/* 📦 INLINE PACK / UNIT SELECTOR */}
                        <div style={{ marginTop: 4, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          {packs.length > 1 ? (
                            <select
                              value={line.packId || line.uom || ''}
                              onChange={(e) => handleLinePackChange(key, e.target.value)}
                              style={{
                                background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: 6,
                                padding: '3px 6px', fontSize: 12, fontWeight: 800, color: '#1e40af', cursor: 'pointer', outline: 'none'
                              }}
                            >
                              {packs.map(p => (
                                <option key={p.id} value={p.id}>
                                  {p.name} — Rs.{fmt(p.yourPrice || p.sellingPrice)}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span style={{ fontSize: 11, fontWeight: 800, background: '#f1f5f9', color: '#475569', padding: '2px 6px', borderRadius: 4 }}>
                              📦 {line.uom || 'Unit'}
                            </span>
                          )}
                        </div>
                      </td>
                      <td style={{ padding: '10px 10px' }}>
                        <input
                          type="number"
                          value={line.sellingPrice}
                          onChange={(e) => updateItemField(key, 'sellingPrice', e.target.value)}
                          style={{ width: '100%', padding: '6px 8px', borderRadius: 6, border: '1px solid #cbd5e1', fontWeight: 700, fontSize: 13 }}
                        />
                      </td>
                      <td style={{ padding: '10px 10px' }}>
                        <input
                          type="number"
                          value={line.discountPercent || ''}
                          onChange={(e) => updateItemField(key, 'discountPercent', e.target.value)}
                          placeholder="0"
                          style={{ width: '100%', padding: '6px 8px', borderRadius: 6, border: '1px solid #cbd5e1', fontWeight: 700, fontSize: 13 }}
                        />
                      </td>
                      <td style={{ padding: '10px 10px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                          <input
                            ref={el => { qtyInputRefs.current[key] = el; }}
                            type="number"
                            value={line.qty}
                            onChange={(e) => updateItemField(key, 'qty', e.target.value)}
                            style={{ width: 65, padding: '6px 8px', borderRadius: 6, border: '2px solid #3b82f6', fontWeight: 800, fontSize: 14, textAlign: 'center' }}
                          />
                          <span style={{ fontSize: 11, fontWeight: 700, color: '#64748b' }}>{line.uom || ''}</span>
                        </div>
                      </td>
                      <td style={{ padding: '10px 10px', textAlign: 'right', fontWeight: 900, color: '#0f172a', fontSize: 14 }}>
                        Rs.{fmt(line.lineTotal)}
                      </td>
                      <td style={{ padding: '10px 10px', textAlign: 'center' }}>
                        <button
                          type="button"
                          onClick={() => removeItem(key)}
                          style={{ background: '#fee2e2', border: 'none', color: '#dc2626', width: 26, height: 26, borderRadius: 6, cursor: 'pointer', fontWeight: 900 }}
                        >
                          ✕
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* CHECKOUT SECTION */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12 }}>
        {/* CUSTOMER SEARCH & SELECT */}
        <div ref={customerSearchContainerRef} style={{ background: 'white', padding: 14, borderRadius: 10, border: '1px solid #e2e8f0', position: 'relative' }}>
          <div style={{ fontSize: 13, fontWeight: 800, color: '#334155', marginBottom: 6 }}>
            👤 {t.customer} [F2]
          </div>
          {selectedCustomer ? (
            <div style={{ background: '#eff6ff', padding: '10px 12px', borderRadius: 8, border: '1px solid #bfdbfe', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <span
                  onClick={(e) => openCustomerDetail(selectedCustomer.id, e)}
                  className="cust-link"
                  style={{ fontWeight: 800, fontSize: 15, color: '#1d4ed8', cursor: 'pointer' }}
                  title={t.viewCustomerTip}
                >
                  {selectedCustomer.name} ↗
                </span>
                <div style={{ fontSize: 12, color: '#64748b' }}>{selectedCustomer.phone || 'No phone'}</div>
              </div>
              <button onClick={() => setSelectedCustomer(null)} style={{ background: '#fee2e2', color: '#dc2626', border: 'none', padding: '4px 8px', borderRadius: 6, fontSize: 11, fontWeight: 800, cursor: 'pointer' }}>Change</button>
            </div>
          ) : (
            <input
              ref={customerSearchInputRef}
              placeholder={`${t.searchCustomer} [F2]`}
              value={customerSearch}
              onChange={e => { setCustomerSearch(e.target.value); setShowCustomerDropdown(true); }}
              onFocus={() => { if (customerSearch) setShowCustomerDropdown(true); }}
              style={{ width: '100%', padding: 10, borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 14, boxSizing: 'border-box' }}
            />
          )}

          {showCustomerDropdown && customerSearch && (
            <div style={{ position: 'absolute', width: '92%', background: 'white', border: '1px solid #cbd5e1', borderRadius: 8, zIndex: 100, maxHeight: 200, overflowY: 'auto', boxShadow: '0 8px 16px rgba(0,0,0,0.1)' }}>
              {filteredCustomers.map(c => (
                <div key={c.id} onClick={() => { setSelectedCustomer(c); setShowCustomerDropdown(false); setCustomerSearch(''); }} style={{ padding: 10, borderBottom: '1px solid #f1f5f9', cursor: 'pointer' }}>
                  <div style={{ fontWeight: 700, fontSize: 14 }}>{c.name}</div>
                  <div style={{ fontSize: 12, color: '#64748b' }}>{c.phone}</div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* PAYMENT METHOD & TOTALS */}
        <div style={{ background: 'white', padding: 14, borderRadius: 10, border: '1px solid #e2e8f0' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6, marginBottom: 10 }}>
            {['cash', 'card', 'etransfer', 'cheque'].map(m => (
              <button
                key={m}
                type="button"
                onClick={() => setPaymentMethod(m)}
                style={{
                  padding: '8px 4px', borderRadius: 6, border: 'none',
                  background: paymentMethod === m ? '#16a34a' : '#f1f5f9',
                  color: paymentMethod === m ? 'white' : '#475569',
                  fontWeight: 800, fontSize: 11, cursor: 'pointer', textTransform: 'uppercase'
                }}
              >
                {t[m] || m}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, fontWeight: 900, marginBottom: 8, color: '#0f172a' }}>
            <span>{t.netAmount}:</span>
            <span style={{ fontSize: 18, color: '#16a34a' }}>Rs.{fmt(finalNetAmount)}</span>
          </div>

          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              ref={payAmountInputRef}
              type="number"
              placeholder={`${t.paymentAmountLabel} [F4]`}
              value={payAmount || ''}
              onChange={e => setPayAmount(R2(e.target.value))}
              style={{ flex: 1, padding: 10, borderRadius: 8, border: '2px solid #16a34a', fontSize: 16, fontWeight: 900 }}
            />
            <button
              type="button"
              onClick={() => setPayAmount(finalNetAmount)}
              style={{ padding: '10px 14px', background: '#dcfce7', border: '1px solid #86efac', color: '#166534', borderRadius: 8, fontWeight: 900, cursor: 'pointer' }}
            >
              Full [F5]
            </button>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, fontWeight: 700, marginTop: 8, color: balance < 0 ? '#dc2626' : '#16a34a' }}>
            <span>{t.balance}:</span>
            <span>Rs.{fmt(balance)}</span>
          </div>
        </div>
      </div>

      {/* ACTION BUTTONS (BOTTOM FIXED BAR) */}
      <div className="no-print" style={{ position: 'fixed', bottom: 0, left: 0, right: 0, background: 'white', padding: '10px 16px', borderTop: '1px solid #cbd5e1', display: 'flex', gap: 8, zIndex: 90 }}>
        <button
          type="button"
          disabled={saving || !safeInvoiceItems.length}
          onClick={() => handleSaveInvoice('save')}
          style={{ flex: 1, padding: 14, borderRadius: 10, border: 'none', background: '#3b82f6', color: 'white', fontWeight: 900, fontSize: 15, cursor: 'pointer' }}
        >
          💾 {t.saveOnly} [F8]
        </button>
        <button
          type="button"
          disabled={saving || !safeInvoiceItems.length}
          onClick={() => handleSaveInvoice('print')}
          style={{ flex: 2, padding: 14, borderRadius: 10, border: 'none', background: 'linear-gradient(135deg,#16a34a,#15803d)', color: 'white', fontWeight: 900, fontSize: 16, cursor: 'pointer' }}
        >
          🖨️ {t.savePrint} [F10]
        </button>
      </div>
    </div>
  );
}