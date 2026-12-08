﻿'use client';
import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Search, Plus, Minus, Trash2, ShoppingCart, User, CreditCard,
  Printer, CheckCircle2, AlertTriangle, RefreshCw, X, ChevronDown,
  Layers, Package, PauseCircle, PlayCircle, Barcode, DollarSign,
  Percent, ArrowRight, Eye, ShieldCheck, Tag, Sparkles, AlertCircle,
  FileText, CornerDownLeft, ArrowDownCircle, Check, Send,
  Maximize2, Minimize2, ChevronRight, Settings, Grid, List,
  Smartphone, Award, CircleDot, Info, Calendar, Phone, MapPin,
  Clock, Hash, HelpCircle, Flame, Zap, ArrowUpRight, Shield, SlidersHorizontal
} from 'lucide-react';
import { useUserAuth } from '../context/UserContext';
import { db, localDb } from '../lib/firebase';
import {
  collection, doc, getDoc, getDocs, setDoc, updateDoc,
  query, where, orderBy, limit, onSnapshot, serverTimestamp,
  runTransaction, writeBatch, increment
} from 'firebase/firestore';
import { motion, AnimatePresence } from 'framer-motion';
import confetti from 'canvas-confetti';
import InvoiceOutputManager from './InvoiceOutputManager';

// Helpers
const R2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const FNum = (v) => Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// --- Dynamic Pack & Unit Calculator according to RETAIL / WHOLESALE / LOOSE ---
export const getItemPacks = (item, tier = 'retail') => {
  if (!item) return [];
  const rawRetailPrice = Number(item.sellingPrice || item.retailPrice || item.price || item.unitPrice || 0);
  const rawWholesalePrice = Number(
    item.wholesalePrice || item.wholesaleRate || item.tradePrice ||
    (rawRetailPrice > 0 ? rawRetailPrice : 0)
  );
  const rawLoosePrice = Number(
    item.loosePrice || item.retailLoosePrice || item.subUnitPrice || 0
  );
  const rawWholesaleLoosePrice = Number(
    item.wholesaleLoosePrice || item.tradeLoosePrice ||
    (rawLoosePrice > 0 ? rawLoosePrice : 0)
  );

  const baseUnit = String(item.uom || item.unit || item.baseUnit || 'Unit').trim() || 'Unit';
  const looseUnit = String(
    item.looseUnit || item.subUnit || item.secondaryUnit ||
    (baseUnit.toLowerCase() === 'bag' ? 'kg' : (baseUnit.toLowerCase() === 'box' ? 'pcs' : 'Unit'))
  ).trim();
  const packMultiplier = Number(item.packMultiplier || item.packSize || item.multiplier || item.conversionFactor || item.unitsPerPack || 1);

  const packs = [];

  const resolvePrice = (pRetail, pWholesale, pLoose) => {
    const ret = Number(pRetail || 0);
    const who = Number(pWholesale || (ret > 0 ? ret : 0));
    const loo = Number(pLoose || (ret > 0 ? ret : 0));
    if (tier === 'wholesale') return who > 0 ? who : ret;
    if (tier === 'loose') return loo > 0 ? loo : ret;
    return ret;
  };

  const rawPacks = Array.isArray(item.packs) && item.packs.length > 0 ? item.packs
    : Array.isArray(item.packSizes) && item.packSizes.length > 0 ? item.packSizes
    : Array.isArray(item.units) && item.units.length > 0 ? item.units
    : Array.isArray(item.conversions) && item.conversions.length > 0 ? item.conversions
    : [];

  if (rawPacks.length > 0) {
    rawPacks.forEach((p, idx) => {
      if (!p) return;
      const pName = String(p.name || p.unit || p.uom || p.label || `Pack ${idx + 1}`).trim();
      const pMult = Number(p.multiplier || p.factor || p.qty || p.packSize || 1);
      
      const pRetail = Number(p.retailPrice ?? p.price ?? p.sellingPrice ?? (rawRetailPrice * (pMult / packMultiplier)));
      const pWholesale = Number(p.wholesalePrice ?? p.tradePrice ?? (rawWholesalePrice * (pMult / packMultiplier)));
      const pLoose = Number(p.loosePrice ?? (rawLoosePrice > 0 ? rawLoosePrice * pMult : (pRetail / (pMult > 0 ? pMult : 1))));

      const activePrice = resolvePrice(pRetail, pWholesale, pLoose);

      packs.push({
        id: String(p.id || p.barcode || `${item.id}_pack_${idx}`),
        name: pName,
        unit: pName,
        multiplier: pMult,
        barcode: p.barcode || '',
        retailPrice: pRetail,
        wholesalePrice: pWholesale,
        loosePrice: pLoose,
        price: activePrice,
        isBase: idx === 0 && pMult === 1,
        isLoose: pName.toLowerCase().includes('loose') || pMult < packMultiplier,
        tier: tier
      });
    });
  } else {
    // 1. Base Pack (e.g., 50kg Bag, Box, etc.)
    const basePackRetail = rawRetailPrice;
    const basePackWholesale = rawWholesalePrice;
    const basePackLoose = rawLoosePrice > 0 ? (rawLoosePrice * packMultiplier) : rawRetailPrice;
    const baseActivePrice = resolvePrice(basePackRetail, basePackWholesale, basePackLoose);

    packs.push({
      id: `${item.id}_base`,
      name: packMultiplier > 1 ? `${baseUnit} (${packMultiplier} ${looseUnit})` : baseUnit,
      unit: baseUnit,
      multiplier: packMultiplier,
      barcode: item.barcode || '',
      retailPrice: basePackRetail,
      wholesalePrice: basePackWholesale,
      loosePrice: basePackLoose,
      price: baseActivePrice,
      isBase: true,
      isLoose: false,
      tier: tier
    });

    // 2. Auto Loose Unit if item has loosePrice or packMultiplier > 1 or distinct loose unit
    const hasLooseDefinition = (rawLoosePrice > 0) || (packMultiplier > 1) || (item.hasLoose === true) || (item.allowLoose === true) || (looseUnit && looseUnit.toLowerCase() !== baseUnit.toLowerCase());
    
    if (hasLooseDefinition) {
      const looseRetail = rawLoosePrice > 0 ? rawLoosePrice : (packMultiplier > 0 ? (rawRetailPrice / packMultiplier) : rawRetailPrice);
      const looseWholesale = rawWholesaleLoosePrice > 0 ? rawWholesaleLoosePrice : (packMultiplier > 0 ? (rawWholesalePrice / packMultiplier) : rawWholesalePrice);
      const looseLoose = looseRetail;
      const looseActivePrice = resolvePrice(looseRetail, looseWholesale, looseLoose);

      packs.push({
        id: `${item.id}_loose`,
        name: `1 ${looseUnit} (Loose / ලිහිල්)`,
        unit: looseUnit,
        multiplier: 1,
        barcode: item.looseBarcode || item.barcode || '',
        retailPrice: looseRetail,
        wholesalePrice: looseWholesale,
        loosePrice: looseLoose,
        price: looseActivePrice,
        isBase: false,
        isLoose: true,
        tier: tier
      });
    }
  }

  return packs;
};

export default function POSInvoice() {
  const { user, businessProfile, activeRegister } = useUserAuth();

  // Core State
  const [items, setItems] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [itemSearch, setItemSearch] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [invoiceItems, setInvoiceItems] = useState([]); // LIFO: newest index 0
  const [heldInvoices, setHeldInvoices] = useState([]);
  const [recentInvoices, setRecentInvoices] = useState([]);

  // Modes & Calculations
  const [globalPriceTier, setGlobalPriceTier] = useState('retail'); // 'retail' | 'wholesale' | 'loose'
  const [paymentMethod, setPaymentMethod] = useState('cash'); // cash, card, credit, multiple
  const [paidAmount, setPaidAmount] = useState('');
  const [invoiceDiscount, setInvoiceDiscount] = useState(0);
  const [invoiceDiscountType, setInvoiceDiscountType] = useState('amount'); // 'amount' | 'percent'
  const [salesRep, setSalesRep] = useState('');
  const [salesRepsList, setSalesRepsList] = useState([]);
  const [deliveryNotes, setDeliveryNotes] = useState('');
  const [notes, setNotes] = useState('');

  // UI / Modals
  const [showItemDropdown, setShowItemDropdown] = useState(false);
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [showCustomerModal, setShowCustomerModal] = useState(false);
  const [showHoldModal, setShowHoldModal] = useState(false);
  const [showRecentModal, setShowRecentModal] = useState(false);
  const [showReturnModal, setShowReturnModal] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [activeBarcode, setActiveBarcode] = useState('');

  // Upfront Pack Selection Modal with Tier Tabs
  const [packModalData, setPackModalData] = useState(null); // { item, packs, selectedTier }

  // Print & Receipt
  const [lastInvoiceData, setLastInvoiceData] = useState(null);
  const [showOutputManager, setShowOutputManager] = useState(false);

  // Focus & Barcode Refs
  const itemSearchInputRef = useRef(null);
  const barcodeBufferRef = useRef('');
  const lastKeyTimeRef = useRef(0);

  // -------------------------------------------------------------
  // 1. Load Local & Cloud Catalog Data
  // -------------------------------------------------------------
  useEffect(() => {
    let unsubscribeItems = () => {};
    let unsubscribeCustomers = () => {};

    const loadLocalData = async () => {
      try {
        if (localDb?.items) {
          const cachedItems = await localDb.items.toArray();
          if (cachedItems.length > 0) setItems(cachedItems);
        }
        if (localDb?.customers) {
          const cachedCust = await localDb.customers.toArray();
          if (cachedCust.length > 0) setCustomers(cachedCust);
        }
      } catch (err) {
        console.warn('Dexie cache read fallback:', err);
      }
    };
    loadLocalData();

    // Firestore Sync
    try {
      const qItems = query(collection(db, 'items'), where('status', '==', 'active'), limit(800));
      unsubscribeItems = onSnapshot(qItems, (snap) => {
        const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        if (list.length > 0) {
          setItems(list);
          localDb?.items?.bulkPut(list).catch(() => {});
        }
      }, (e) => console.log('Offline items mode:', e.message));

      const qCust = query(collection(db, 'customers'), limit(300));
      unsubscribeCustomers = onSnapshot(qCust, (snap) => {
        const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        if (list.length > 0) {
          setCustomers(list);
          localDb?.customers?.bulkPut(list).catch(() => {});
        }
      }, (e) => console.log('Offline customers mode:', e.message));
    } catch (e) {
      console.warn('Firestore real-time error:', e);
    }

    return () => {
      unsubscribeItems();
      unsubscribeCustomers();
    };
  }, []);

  // -------------------------------------------------------------
  // 2. Hardware Barcode Scanner & F1-F12 Keyboard Shortcuts
  // -------------------------------------------------------------
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'F2') {
        e.preventDefault();
        itemSearchInputRef.current?.focus();
        return;
      }
      if (e.key === 'F4') {
        e.preventDefault();
        if (invoiceItems.length > 0) setShowPaymentModal(true);
        return;
      }
      if (e.key === 'F8') {
        e.preventDefault();
        setShowHoldModal(true);
        return;
      }
      if (e.key === 'Escape') {
        setShowPaymentModal(false);
        setShowCustomerModal(false);
        setPackModalData(null);
        setShowItemDropdown(false);
        return;
      }

      // Scanner fast buffer detection
      const now = Date.now();
      if (now - lastKeyTimeRef.current > 80) {
        barcodeBufferRef.current = '';
      }
      lastKeyTimeRef.current = now;

      if (e.key === 'Enter') {
        if (barcodeBufferRef.current.length >= 3) {
          const scannedCode = barcodeBufferRef.current.trim();
          handleBarcodeScanned(scannedCode);
          barcodeBufferRef.current = '';
        }
      } else if (e.key.length === 1) {
        barcodeBufferRef.current += e.key;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [items, invoiceItems, globalPriceTier]);

  const handleBarcodeScanned = (code) => {
    if (!code) return;
    const clean = code.toLowerCase().trim();
    
    // Find matching item or pack barcode
    for (const item of items) {
      const itemBarcode = String(item.barcode || '').toLowerCase().trim();
      const packs = getItemPacks(item, globalPriceTier);
      
      const matchedPack = packs.find(p => String(p.barcode || '').toLowerCase().trim() === clean);
      if (matchedPack) {
        handleAddItem(item, matchedPack, globalPriceTier);
        return;
      }
      if (itemBarcode === clean) {
        if (packs.length > 1) {
          setPackModalData({ item, packs, selectedTier: globalPriceTier });
        } else {
          handleAddItem(item, packs[0], globalPriceTier);
        }
        return;
      }
    }
  };

  // -------------------------------------------------------------
  // 3. Line Enrichment & Adding Items (LIFO Prepend)
  // -------------------------------------------------------------
  const enrichLine = (line) => {
    const qty = R2(line.qty || line.quantity || 1);
    const unitPrice = R2(
      (line.yourPrice && line.yourPrice > 0) ? line.yourPrice :
      (line.sellingPrice && line.sellingPrice > 0) ? line.sellingPrice :
      (line.price && line.price > 0) ? line.price :
      (line.unitPrice && line.unitPrice > 0) ? line.unitPrice :
      (line.rate && line.rate > 0) ? line.rate : 0
    );
    const discount = R2(line.discount || 0);
    const discountType = line.discountType || 'amount';

    let itemDiscountAmount = discountType === 'percent' ? R2(unitPrice * (discount / 100)) : discount;
    const netUnitPrice = Math.max(0, R2(unitPrice - itemDiscountAmount));
    const lineTotal = R2(netUnitPrice * qty);

    return {
      ...line,
      qty,
      quantity: qty,
      unitPrice,
      sellingPrice: unitPrice,
      price: unitPrice,
      yourPrice: unitPrice,
      rate: unitPrice,
      netPrice: netUnitPrice,
      discountAmount: itemDiscountAmount,
      lineTotal,
      total: lineTotal,
      amount: lineTotal
    };
  };

  const handleAddItem = (item, chosenPack = null, tier = globalPriceTier) => {
    if (!item) return;
    const packs = getItemPacks(item, tier);

    // If multiple packs exist and none chosen yet, show Upfront Pack Modal
    if (!chosenPack && packs.length > 1) {
      setItemSearch('');
      setShowItemDropdown(false);
      setPackModalData({ item, packs, selectedTier: tier });
      return;
    }

    const chosen = chosenPack || packs[0] || {
      id: `${item.id}_base`,
      name: item.uom || 'Unit',
      unit: item.uom || 'Unit',
      multiplier: 1,
      price: Number(item.sellingPrice || item.price || 0)
    };

    const finalUnitPrice = R2(chosen.price > 0 ? chosen.price : (item.sellingPrice || item.price || 0));

    const newLine = enrichLine({
      itemId: item.id,
      id: `${item.id}_${chosen.id || chosen.unit}`,
      itemCode: item.itemCode || item.code || '',
      itemName: item.itemName || item.name || 'Unnamed Item',
      barcode: chosen.barcode || item.barcode || '',
      uom: chosen.unit || item.uom || 'Unit',
      packId: chosen.id,
      packName: chosen.name,
      packMultiplier: chosen.multiplier || 1,
      tier: tier,
      priceMode: tier,
      qty: 1,
      quantity: 1,
      unitPrice: finalUnitPrice,
      sellingPrice: finalUnitPrice,
      price: finalUnitPrice,
      yourPrice: finalUnitPrice,
      rate: finalUnitPrice,
      costPrice: Number(item.costPrice || item.cost || 0),
      discount: 0,
      discountType: 'amount',
      availableStock: Number(item.stockQty ?? item.quantityOnHand ?? item.currentStock ?? 999),
      warrantyMonths: item.warrantyMonths || 0,
      hasBatches: Boolean(item.hasBatches || item.batches?.length > 0),
      allPacks: packs
    });

    // LIFO Insertion: New item placed at index 0 (Top of bill)
    setInvoiceItems(prev => {
      if (!Array.isArray(prev)) return [newLine];
      const existIdx = prev.findIndex(i =>
        i && i.itemId === item.id &&
        (i.packId || i.uom) === (chosen.id || chosen.unit) &&
        (i.tier || 'retail') === tier &&
        !i.warrantyCode?.trim()
      );
      if (existIdx >= 0) {
        const existing = prev[existIdx];
        const updated = enrichLine({
          ...existing,
          qty: R2(existing.qty + 1),
          quantity: R2(existing.qty + 1)
        });
        const remaining = prev.filter((_, idx) => idx !== existIdx);
        return [updated, ...remaining];
      }
      return [newLine, ...prev];
    });

    setItemSearch('');
    setShowItemDropdown(false);
    setPackModalData(null);
  };

  const handleLineQtyChange = (index, delta) => {
    setInvoiceItems(prev => {
      const copy = [...prev];
      const line = copy[index];
      if (!line) return prev;
      const newQty = R2(Math.max(0.01, line.qty + delta));
      copy[index] = enrichLine({ ...line, qty: newQty });
      return copy;
    });
  };

  const handleLinePriceChange = (index, newPrice) => {
    setInvoiceItems(prev => {
      const copy = [...prev];
      const line = copy[index];
      if (!line) return prev;
      const priceVal = R2(Math.max(0, Number(newPrice) || 0));
      copy[index] = enrichLine({
        ...line,
        unitPrice: priceVal,
        sellingPrice: priceVal,
        price: priceVal,
        yourPrice: priceVal,
        rate: priceVal
      });
      return copy;
    });
  };

  const handleLinePackChange = (index, newPackId) => {
    setInvoiceItems(prev => {
      const copy = [...prev];
      const line = copy[index];
      if (!line) return prev;
      const rawItem = items.find(i => i.id === line.itemId);
      const packs = getItemPacks(rawItem, line.tier || globalPriceTier);
      const selectedPack = packs.find(p => p.id === newPackId) || packs[0];
      if (!selectedPack) return prev;

      copy[index] = enrichLine({
        ...line,
        packId: selectedPack.id,
        packName: selectedPack.name,
        uom: selectedPack.unit,
        packMultiplier: selectedPack.multiplier,
        unitPrice: selectedPack.price,
        sellingPrice: selectedPack.price,
        price: selectedPack.price,
        yourPrice: selectedPack.price,
        rate: selectedPack.price
      });
      return copy;
    });
  };

  const handleLineTierChange = (index, newTier) => {
    setInvoiceItems(prev => {
      const copy = [...prev];
      const line = copy[index];
      if (!line) return prev;
      const rawItem = items.find(i => i.id === line.itemId);
      const packs = getItemPacks(rawItem, newTier);
      const matchedPack = packs.find(p => p.id === line.packId || p.unit === line.uom) || packs[0];

      copy[index] = enrichLine({
        ...line,
        tier: newTier,
        priceMode: newTier,
        unitPrice: matchedPack.price,
        sellingPrice: matchedPack.price,
        price: matchedPack.price,
        yourPrice: matchedPack.price,
        rate: matchedPack.price
      });
      return copy;
    });
  };

  const handleRemoveLine = (index) => {
    setInvoiceItems(prev => prev.filter((_, i) => i !== index));
  };

  // -------------------------------------------------------------
  // 4. Calculations (Subtotal, Discount, Grand Total, Balance)
  // -------------------------------------------------------------
  const subtotal = useMemo(() => {
    return R2(invoiceItems.reduce((acc, i) => acc + (Number(i.lineTotal) || 0), 0));
  }, [invoiceItems]);

  const totalDiscount = useMemo(() => {
    if (invoiceDiscountType === 'percent') {
      return R2(subtotal * ((Number(invoiceDiscount) || 0) / 100));
    }
    return R2(Number(invoiceDiscount) || 0);
  }, [subtotal, invoiceDiscount, invoiceDiscountType]);

  const grandTotal = useMemo(() => {
    return Math.max(0, R2(subtotal - totalDiscount));
  }, [subtotal, totalDiscount]);

  const changeAmount = useMemo(() => {
    const paid = Number(paidAmount) || 0;
    return R2(Math.max(0, paid - grandTotal));
  }, [paidAmount, grandTotal]);

  const dueAmount = useMemo(() => {
    const paid = Number(paidAmount) || 0;
    return R2(Math.max(0, grandTotal - paid));
  }, [paidAmount, grandTotal]);

  // -------------------------------------------------------------
  // 5. Filtered Search Results
  // -------------------------------------------------------------
  const filteredItems = useMemo(() => {
    if (!itemSearch.trim()) return [];
    const q = itemSearch.toLowerCase().trim();
    return items.filter(i => {
      const name = String(i.itemName || i.name || '').toLowerCase();
      const code = String(i.itemCode || i.code || '').toLowerCase();
      const barcode = String(i.barcode || '').toLowerCase();
      return name.includes(q) || code.includes(q) || barcode.includes(q);
    }).slice(0, 15);
  }, [items, itemSearch]);

  const filteredCustomers = useMemo(() => {
    if (!customerSearch.trim()) return [];
    const q = customerSearch.toLowerCase().trim();
    return customers.filter(c => {
      const name = String(c.customerName || c.name || '').toLowerCase();
      const phone = String(c.phone || c.mobile || '').toLowerCase();
      return name.includes(q) || phone.includes(q);
    }).slice(0, 10);
  }, [customers, customerSearch]);

  // -------------------------------------------------------------
  // 6. Complete Invoice & Dual Local/Cloud Save
  // -------------------------------------------------------------
  const handleCompleteSale = async () => {
    if (invoiceItems.length === 0) return;
    setIsProcessing(true);

    try {
      const invoiceNumber = `INV-${Date.now().toString().slice(-6)}`;
      const timestamp = new Date().toISOString();

      // Build payload with all price aliases populated
      const invoicePayload = {
        invoiceNumber,
        invoiceDate: timestamp,
        createdAt: serverTimestamp(),
        cashierId: user?.uid || 'offline',
        cashierName: user?.displayName || user?.email || 'Cashier',
        registerId: activeRegister?.id || 'reg_1',
        customer: selectedCustomer ? {
          id: selectedCustomer.id,
          name: selectedCustomer.customerName || selectedCustomer.name,
          phone: selectedCustomer.phone || '',
          address: selectedCustomer.address || ''
        } : null,
        items: invoiceItems.map(i => ({
          itemId: i.itemId,
          itemCode: i.itemCode || '',
          itemName: i.itemName,
          uom: i.uom || 'Unit',
          packName: i.packName || '',
          packMultiplier: i.packMultiplier || 1,
          tier: i.tier || 'retail',
          qty: i.qty,
          quantity: i.qty,
          unitPrice: i.unitPrice,
          sellingPrice: i.unitPrice,
          price: i.unitPrice,
          yourPrice: i.unitPrice,
          rate: i.unitPrice,
          netPrice: i.netPrice || i.unitPrice,
          discount: i.discount || 0,
          discountAmount: i.discountAmount || 0,
          lineTotal: i.lineTotal,
          total: i.lineTotal,
          amount: i.lineTotal,
          costPrice: i.costPrice || 0
        })),
        pricingTier: globalPriceTier,
        subtotal,
        discount: totalDiscount,
        discountType: invoiceDiscountType,
        grandTotal,
        total: grandTotal,
        netTotal: grandTotal,
        paidAmount: Number(paidAmount) || grandTotal,
        changeAmount,
        dueAmount,
        paymentMethod,
        status: dueAmount > 0 ? 'partial' : 'paid',
        notes,
        businessProfile: {
          name: businessProfile?.businessName || 'WEERAKKODI ENTERPRISES',
          phone: businessProfile?.phone || '',
          address: businessProfile?.address || '',
          receiptHeader: businessProfile?.receiptHeader || '',
          receiptFooter: businessProfile?.receiptFooter || 'Thank You! Come Again.'
        }
      };

      // 1. Instant save to Dexie LocalDb (Hard Disk)
      try {
        if (localDb?.invoices) {
          await localDb.invoices.put({ ...invoicePayload, synced: false });
        }
      } catch (localErr) {
        console.warn('Local invoice save error:', localErr);
      }

      // 2. Cloud Firestore Save
      try {
        const invRef = doc(collection(db, 'invoices'), invoiceNumber);
        await setDoc(invRef, invoicePayload);
      } catch (cloudErr) {
        console.warn('Firestore cloud sync pending (saved locally):', cloudErr.message);
      }

      // Confetti & Open Thermal Print
      confetti({ particleCount: 45, spread: 60, origin: { y: 0.85 } });
      setLastInvoiceData(invoicePayload);
      setShowOutputManager(true);
      setShowPaymentModal(false);

      // Reset
      setInvoiceItems([]);
      setSelectedCustomer(null);
      setPaidAmount('');
      setInvoiceDiscount(0);
      setNotes('');
    } catch (err) {
      console.error('Invoice execution error:', err);
      alert('Error finalizing invoice: ' + err.message);
    } finally {
      setIsProcessing(false);
    }
  };

  // -------------------------------------------------------------
  // 7. Render UI
  // -------------------------------------------------------------
  return (
    <div className="flex flex-col lg:flex-row h-screen bg-slate-950 text-slate-100 overflow-hidden font-sans">
      
      {/* LEFT SECTION: Search, Item Table, and Cart Actions */}
      <div className="flex-1 flex flex-col h-full border-r border-slate-800 bg-slate-900/60 overflow-hidden">
        
        {/* Top Action Bar */}
        <div className="p-3 bg-slate-900 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
          
          {/* Item Search Input */}
          <div className="relative flex-1 min-w-[280px]">
            <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
              <Search className="w-4 h-4" />
            </div>
            <input
              ref={itemSearchInputRef}
              type="text"
              className="w-full pl-9 pr-8 py-2 bg-slate-800 border border-slate-700 rounded-lg text-sm text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-transparent"
              placeholder="Search Items by Name, Code, Barcode (F2)..."
              value={itemSearch}
              onChange={(e) => {
                setItemSearch(e.target.value);
                setShowItemDropdown(true);
              }}
              onFocus={() => setShowItemDropdown(true)}
            />
            {itemSearch && (
              <button
                onClick={() => { setItemSearch(''); setShowItemDropdown(false); }}
                className="absolute inset-y-0 right-0 pr-2.5 flex items-center text-slate-400 hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            )}

            {/* Search Dropdown with Quick Pack Pills */}
            <AnimatePresence>
              {showItemDropdown && filteredItems.length > 0 && (
                <motion.div
                  initial={{ opacity: 0, y: -5 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -5 }}
                  className="absolute left-0 right-0 top-full mt-1.5 bg-slate-800 border border-slate-700 rounded-xl shadow-2xl z-50 max-h-96 overflow-y-auto divide-y divide-slate-700/60"
                >
                  {filteredItems.map((item) => {
                    const packs = getItemPacks(item, globalPriceTier);
                    return (
                      <div
                        key={item.id}
                        className="p-2.5 hover:bg-slate-700/70 transition-colors flex items-center justify-between gap-2 cursor-pointer"
                        onClick={() => handleAddItem(item, null, globalPriceTier)}
                      >
                        <div className="flex-1 min-w-0">
                          <div className="font-semibold text-sm text-slate-100 truncate">{item.itemName || item.name}</div>
                          <div className="text-xs text-slate-400 flex items-center gap-2 mt-0.5">
                            <span className="bg-slate-900 px-1.5 py-0.5 rounded text-slate-300 font-mono">{item.itemCode || 'N/A'}</span>
                            <span>Stock: <strong className="text-emerald-400">{item.stockQty ?? 0}</strong></span>
                          </div>
                        </div>

                        {/* Quick Pack/Unit Pill Buttons */}
                        <div className="flex items-center gap-1.5 flex-wrap justify-end" onClick={(e) => e.stopPropagation()}>
                          {packs.map((p) => (
                            <button
                              key={p.id}
                              onClick={() => handleAddItem(item, p, globalPriceTier)}
                              className="px-2 py-1 bg-emerald-500/10 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 rounded-md text-xs font-medium transition-all"
                            >
                              {p.name}: <strong className="text-white">රු. {FNum(p.price)}</strong>
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Pricing Tier Selector (Retail / Wholesale / Loose) */}
          <div className="flex items-center bg-slate-800 p-1 rounded-lg border border-slate-700 text-xs font-semibold">
            <button
              onClick={() => setGlobalPriceTier('retail')}
              className={`px-3 py-1.5 rounded-md transition-all ${globalPriceTier === 'retail' ? 'bg-emerald-600 text-white shadow' : 'text-slate-400 hover:text-slate-200'}`}
            >
              🏷️ Retail
            </button>
            <button
              onClick={() => setGlobalPriceTier('wholesale')}
              className={`px-3 py-1.5 rounded-md transition-all ${globalPriceTier === 'wholesale' ? 'bg-blue-600 text-white shadow' : 'text-slate-400 hover:text-slate-200'}`}
            >
              📦 Wholesale
            </button>
            <button
              onClick={() => setGlobalPriceTier('loose')}
              className={`px-3 py-1.5 rounded-md transition-all ${globalPriceTier === 'loose' ? 'bg-amber-600 text-white shadow' : 'text-slate-400 hover:text-slate-200'}`}
            >
              ⚖️ Loose
            </button>
          </div>
        </div>

        {/* INVOICE ITEMS TABLE (LIFO Display) */}
        <div className="flex-1 overflow-y-auto p-2">
          {invoiceItems.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-slate-500 space-y-3">
              <ShoppingCart className="w-16 h-16 stroke-1 text-slate-600" />
              <div className="text-center">
                <p className="font-semibold text-slate-400 text-base">Invoice Cart is Empty</p>
                <p className="text-xs text-slate-500 mt-1">Scan barcode or search items (F2) to start billing</p>
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              {invoiceItems.map((line, idx) => (
                <div
                  key={line.id || idx}
                  className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-3 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 hover:border-slate-600 transition-all shadow-sm"
                >
                  {/* Item Details & Unit Selector */}
                  <div className="flex-1 min-w-[200px]">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-sm text-slate-100">{line.itemName}</span>
                      
                      {/* Line Tier Badge Toggle */}
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                        line.tier === 'wholesale' ? 'bg-blue-500/20 text-blue-300 border border-blue-500/30' :
                        line.tier === 'loose' ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30' :
                        'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                      }`}>
                        {line.tier || 'retail'}
                      </span>
                    </div>

                    {/* Unit / Pack Switcher */}
                    <div className="flex items-center gap-2 mt-1.5">
                      {line.allPacks && line.allPacks.length > 1 ? (
                        <select
                          value={line.packId}
                          onChange={(e) => handleLinePackChange(idx, e.target.value)}
                          className="bg-slate-900 border border-slate-700 text-slate-200 text-xs rounded px-2 py-0.5 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                        >
                          {line.allPacks.map(p => (
                            <option key={p.id} value={p.id}>
                              {p.name} (රු. {FNum(p.price)})
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-xs text-slate-400 bg-slate-900/80 px-2 py-0.5 rounded border border-slate-800">
                          Unit: <strong className="text-slate-300">{line.uom}</strong>
                        </span>
                      )}

                      {/* Tier Switch Buttons for Cart Row */}
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => handleLineTierChange(idx, 'retail')}
                          className={`px-1.5 py-0.5 rounded text-[10px] ${line.tier === 'retail' ? 'bg-emerald-600 text-white font-bold' : 'text-slate-400 hover:bg-slate-700'}`}
                        >
                          Ret
                        </button>
                        <button
                          onClick={() => handleLineTierChange(idx, 'wholesale')}
                          className={`px-1.5 py-0.5 rounded text-[10px] ${line.tier === 'wholesale' ? 'bg-blue-600 text-white font-bold' : 'text-slate-400 hover:bg-slate-700'}`}
                        >
                          Who
                        </button>
                        <button
                          onClick={() => handleLineTierChange(idx, 'loose')}
                          className={`px-1.5 py-0.5 rounded text-[10px] ${line.tier === 'loose' ? 'bg-amber-600 text-white font-bold' : 'text-slate-400 hover:bg-slate-700'}`}
                        >
                          Loo
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Price & Qty Controls */}
                  <div className="flex items-center gap-3">
                    {/* Price Input */}
                    <div className="text-right">
                      <div className="text-[11px] text-slate-400">Unit Price</div>
                      <input
                        type="number"
                        className="w-20 px-1.5 py-0.5 bg-slate-900 border border-slate-700 rounded text-right font-mono text-xs text-slate-200 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                        value={line.unitPrice}
                        onChange={(e) => handleLinePriceChange(idx, e.target.value)}
                      />
                    </div>

                    {/* Quantity Modifier */}
                    <div className="flex items-center bg-slate-900 border border-slate-700 rounded-lg p-0.5">
                      <button
                        onClick={() => handleLineQtyChange(idx, -1)}
                        className="w-7 h-7 flex items-center justify-center text-slate-400 hover:text-white hover:bg-slate-800 rounded transition-colors"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <input
                        type="number"
                        className="w-12 text-center bg-transparent text-sm font-bold font-mono text-slate-100 focus:outline-none"
                        value={line.qty}
                        onChange={(e) => {
                          const val = Math.max(0.01, Number(e.target.value) || 1);
                          setInvoiceItems(prev => {
                            const c = [...prev];
                            c[idx] = enrichLine({ ...c[idx], qty: val });
                            return c;
                          });
                        }}
                      />
                      <button
                        onClick={() => handleLineQtyChange(idx, 1)}
                        className="w-7 h-7 flex items-center justify-center text-slate-400 hover:text-white hover:bg-slate-800 rounded transition-colors"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {/* Total & Delete */}
                    <div className="text-right min-w-[90px]">
                      <div className="text-[11px] text-slate-400">Total</div>
                      <div className="font-bold font-mono text-sm text-emerald-400">
                        රු. {FNum(line.lineTotal)}
                      </div>
                    </div>

                    <button
                      onClick={() => handleRemoveLine(idx)}
                      className="p-1.5 text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 rounded-lg transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* RIGHT SECTION: Customer Info, Payment Summary, Finalize */}
      <div className="w-full lg:w-96 bg-slate-900 border-t lg:border-t-0 lg:border-l border-slate-800 flex flex-col justify-between p-4 overflow-y-auto">
        <div className="space-y-4">
          
          {/* Customer Selection Card */}
          <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-3">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                <User className="w-3.5 h-3.5 text-emerald-400" /> Customer Info
              </span>
              {selectedCustomer && (
                <button
                  onClick={() => setSelectedCustomer(null)}
                  className="text-[11px] text-rose-400 hover:underline"
                >
                  Clear
                </button>
              )}
            </div>

            {selectedCustomer ? (
              <div className="bg-slate-900 p-2.5 rounded-lg border border-slate-700/60">
                <div className="font-bold text-sm text-slate-100">{selectedCustomer.customerName || selectedCustomer.name}</div>
                <div className="text-xs text-slate-400 flex items-center gap-2 mt-0.5">
                  <Phone className="w-3 h-3 text-slate-500" /> {selectedCustomer.phone || 'No phone'}
                </div>
              </div>
            ) : (
              <div className="relative">
                <input
                  type="text"
                  placeholder="Search Customer (Name / Phone)..."
                  className="w-full px-3 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  value={customerSearch}
                  onChange={(e) => {
                    setCustomerSearch(e.target.value);
                    setShowCustomerDropdown(true);
                  }}
                  onFocus={() => setShowCustomerDropdown(true)}
                />

                {showCustomerDropdown && filteredCustomers.length > 0 && (
                  <div className="absolute left-0 right-0 top-full mt-1 bg-slate-800 border border-slate-700 rounded-lg shadow-xl z-50 max-h-48 overflow-y-auto divide-y divide-slate-700">
                    {filteredCustomers.map(c => (
                      <div
                        key={c.id}
                        className="p-2 hover:bg-slate-700 text-xs cursor-pointer flex justify-between"
                        onClick={() => {
                          setSelectedCustomer(c);
                          setCustomerSearch('');
                          setShowCustomerDropdown(false);
                        }}
                      >
                        <span className="font-semibold text-slate-200">{c.customerName || c.name}</span>
                        <span className="text-slate-400">{c.phone || ''}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Bill Summary Calculations */}
          <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-3.5 space-y-2.5">
            <div className="flex justify-between text-xs text-slate-300">
              <span>Subtotal ({invoiceItems.length} items)</span>
              <span className="font-mono font-semibold">රු. {FNum(subtotal)}</span>
            </div>

            <div className="flex items-center justify-between text-xs text-slate-300">
              <span>Discount</span>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  className="w-16 px-1.5 py-0.5 bg-slate-900 border border-slate-700 rounded text-right font-mono text-xs text-slate-200"
                  value={invoiceDiscount}
                  onChange={(e) => setInvoiceDiscount(Math.max(0, Number(e.target.value) || 0))}
                />
                <button
                  onClick={() => setInvoiceDiscountType(prev => prev === 'amount' ? 'percent' : 'amount')}
                  className="px-1.5 py-0.5 bg-slate-700 text-[10px] font-bold rounded text-slate-300"
                >
                  {invoiceDiscountType === 'amount' ? 'රු' : '%'}
                </button>
              </div>
            </div>

            <div className="border-t border-slate-700/80 pt-2 flex justify-between items-baseline">
              <span className="font-bold text-slate-200 text-sm">Grand Total</span>
              <span className="font-bold font-mono text-emerald-400 text-xl">රු. {FNum(grandTotal)}</span>
            </div>
          </div>

          {/* Payment Method Quick Selector */}
          <div className="grid grid-cols-3 gap-2">
            {['cash', 'card', 'credit'].map((method) => (
              <button
                key={method}
                onClick={() => setPaymentMethod(method)}
                className={`py-2 px-1 rounded-lg border text-xs font-bold uppercase transition-all ${
                  paymentMethod === method
                    ? 'bg-emerald-600 border-emerald-500 text-white shadow-lg'
                    : 'bg-slate-800 border-slate-700 text-slate-400 hover:bg-slate-700'
                }`}
              >
                {method}
              </button>
            ))}
          </div>

          {/* Paid Amount & Change Calculation */}
          <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-300">Paid Amount (රු.)</span>
              <input
                type="number"
                placeholder={FNum(grandTotal)}
                className="w-32 px-2 py-1 bg-slate-900 border border-slate-700 rounded-lg text-right font-mono text-sm text-emerald-400 font-bold focus:outline-none focus:ring-1 focus:ring-emerald-500"
                value={paidAmount}
                onChange={(e) => setPaidAmount(e.target.value)}
              />
            </div>

            <div className="flex justify-between text-xs pt-1 border-t border-slate-700/60">
              <span className="text-slate-400">Change Due:</span>
              <span className="font-mono font-bold text-emerald-400">රු. {FNum(changeAmount)}</span>
            </div>

            {dueAmount > 0 && (
              <div className="flex justify-between text-xs">
                <span className="text-rose-400 font-semibold">Credit Balance:</span>
                <span className="font-mono font-bold text-rose-400">රු. {FNum(dueAmount)}</span>
              </div>
            )}
          </div>
        </div>

        {/* Complete Checkout Button */}
        <div className="pt-4">
          <button
            disabled={invoiceItems.length === 0 || isProcessing}
            onClick={handleCompleteSale}
            className={`w-full py-3.5 rounded-xl font-bold text-sm tracking-wide shadow-xl flex items-center justify-center gap-2 transition-all ${
              invoiceItems.length === 0 || isProcessing
                ? 'bg-slate-800 text-slate-500 cursor-not-allowed'
                : 'bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white shadow-emerald-900/30'
            }`}
          >
            {isProcessing ? (
              <RefreshCw className="w-5 h-5 animate-spin" />
            ) : (
              <>
                <CheckCircle2 className="w-5 h-5" /> Complete Sale (F4)
              </>
            )}
          </button>
        </div>
      </div>

      {/* ========================================================= */}
      {/* UPFRONT PACK / UNIT MODAL WITH RETAIL / WHOLESALE / LOOSE */}
      {/* ========================================================= */}
      <AnimatePresence>
        {packModalData && (
          <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-lg overflow-hidden shadow-2xl"
            >
              {/* Modal Header */}
              <div className="p-4 bg-slate-800/80 border-b border-slate-700 flex items-center justify-between">
                <div>
                  <h3 className="font-bold text-base text-slate-100">{packModalData.item.itemName || packModalData.item.name}</h3>
                  <p className="text-xs text-slate-400">Select required Unit, Pack & Pricing Mode</p>
                </div>
                <button
                  onClick={() => setPackModalData(null)}
                  className="p-1.5 text-slate-400 hover:text-white rounded-lg bg-slate-700/50"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Dynamic Pricing Tier Tabs (Retail / Wholesale / Loose) */}
              <div className="p-4 bg-slate-950/60 border-b border-slate-800">
                <div className="text-xs font-semibold text-slate-400 mb-2">Select Pricing Tier:</div>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    onClick={() => {
                      const updatedPacks = getItemPacks(packModalData.item, 'retail');
                      setPackModalData(prev => ({ ...prev, selectedTier: 'retail', packs: updatedPacks }));
                    }}
                    className={`py-2 px-3 rounded-xl border text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
                      packModalData.selectedTier === 'retail'
                        ? 'bg-emerald-600 border-emerald-500 text-white shadow-lg'
                        : 'bg-slate-800 border-slate-700 text-slate-400 hover:bg-slate-700'
                    }`}
                  >
                    🏷️ Retail (සිල්ලර)
                  </button>

                  <button
                    onClick={() => {
                      const updatedPacks = getItemPacks(packModalData.item, 'wholesale');
                      setPackModalData(prev => ({ ...prev, selectedTier: 'wholesale', packs: updatedPacks }));
                    }}
                    className={`py-2 px-3 rounded-xl border text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
                      packModalData.selectedTier === 'wholesale'
                        ? 'bg-blue-600 border-blue-500 text-white shadow-lg'
                        : 'bg-slate-800 border-slate-700 text-slate-400 hover:bg-slate-700'
                    }`}
                  >
                    📦 Wholesale (තොග)
                  </button>

                  <button
                    onClick={() => {
                      const updatedPacks = getItemPacks(packModalData.item, 'loose');
                      setPackModalData(prev => ({ ...prev, selectedTier: 'loose', packs: updatedPacks }));
                    }}
                    className={`py-2 px-3 rounded-xl border text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
                      packModalData.selectedTier === 'loose'
                        ? 'bg-amber-600 border-amber-500 text-white shadow-lg'
                        : 'bg-slate-800 border-slate-700 text-slate-400 hover:bg-slate-700'
                    }`}
                  >
                    ⚖️ Loose (ලිහිල්)
                  </button>
                </div>
              </div>

              {/* Calculated Pack & Unit Options List */}
              <div className="p-4 space-y-2.5 max-h-80 overflow-y-auto">
                {packModalData.packs.map((pack) => (
                  <div
                    key={pack.id}
                    onClick={() => handleAddItem(packModalData.item, pack, packModalData.selectedTier)}
                    className="p-3 bg-slate-800 border border-slate-700 hover:border-emerald-500 rounded-xl cursor-pointer transition-all flex items-center justify-between group"
                  >
                    <div>
                      <div className="font-bold text-sm text-slate-100 group-hover:text-emerald-300">
                        {pack.name}
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5">
                        Multiplier: <strong className="text-slate-300 font-mono">{pack.multiplier}</strong> | Tier: <strong className="text-emerald-400 uppercase">{packModalData.selectedTier}</strong>
                      </div>
                    </div>

                    <div className="text-right">
                      <div className="font-mono font-bold text-base text-emerald-400">
                        රු. {FNum(pack.price)}
                      </div>
                      <span className="text-[10px] text-slate-400">Click to Select</span>
                    </div>
                  </div>
                ))}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Print Receipt / Output Modal */}
      {showOutputManager && lastInvoiceData && (
        <InvoiceOutputManager
          invoice={lastInvoiceData}
          onClose={() => setShowOutputManager(false)}
        />
      )}
    </div>
  );
}