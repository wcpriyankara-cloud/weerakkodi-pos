﻿'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { 
  Search, Plus, Minus, Trash2, ShoppingCart, UserPlus, CreditCard, 
  RotateCcw, Printer, CheckCircle, AlertTriangle, ShieldCheck, 
  Barcode, Layers, MapPin, Tag, Smartphone, RefreshCw, X, Camera,
  PackagePlus, ArrowRight, DollarSign, Calendar, Eye, ZoomIn, FileText
} from 'lucide-react';
import { db } from '../lib/firebase';
import { 
  collection, getDocs, doc, setDoc, updateDoc, 
  increment, addDoc, serverTimestamp, query, where, limit 
} from 'firebase/firestore';
import { localDb } from '../lib/dexieDb';
import { useUserAuth } from '../context/UserContext';

// Helper: Format LKR Currency
const formatCurrency = (val) => {
  const num = Number(val) || 0;
  return num.toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

// Helper: Normalize Images (Base64, URL, fallback)
const normalizeImgSrc = (img) => {
  if (!img || typeof img !== 'string') return null;
  const trimmed = img.trim();
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('data:image/')) {
    return trimmed;
  }
  if (trimmed.startsWith('/9j/') || trimmed.startsWith('iVBORw0KGgo')) {
    return `data:image/jpeg;base64,${trimmed}`;
  }
  return trimmed;
};

// Helper: Extract any valid image from an item object
const getItemImg = (item) => {
  if (!item) return null;
  return (
    normalizeImgSrc(item.imageUrl) ||
    normalizeImgSrc(item.imageURL) ||
    normalizeImgSrc(item.image) ||
    normalizeImgSrc(item.itemImage) ||
    normalizeImgSrc(item.photo) ||
    normalizeImgSrc(item.picture) ||
    normalizeImgSrc(item.thumbnail) ||
    normalizeImgSrc(item.base64) ||
    (Array.isArray(item.images) && item.images.length > 0 ? normalizeImgSrc(item.images[0]) : null) ||
    (Array.isArray(item.photos) && item.photos.length > 0 ? normalizeImgSrc(item.photos[0]) : null) ||
    null
  );
};

// Helper: Extract Rack / Shelf location across multiple field schemas
const getItemRackLocation = (item) => {
  if (!item) return 'නොමැත (Unassigned)';
  if (item.rack && String(item.rack).trim()) return String(item.rack).trim();
  if (item.location && String(item.location).trim()) return String(item.location).trim();
  if (item.shelf && String(item.shelf).trim()) return String(item.shelf).trim();
  if (item.bin && String(item.bin).trim()) return String(item.bin).trim();
  if (item.cupboard && String(item.cupboard).trim()) return String(item.cupboard).trim();
  if (item.rackNo && String(item.rackNo).trim()) return String(item.rackNo).trim();
  if (item.stocks && typeof item.stocks === 'object') {
    for (const key of Object.keys(item.stocks)) {
      const st = item.stocks[key];
      if (st && (st.rack || st.location)) return String(st.rack || st.location).trim();
    }
  }
  return 'නොමැත (Unassigned)';
};

// Helper: Get Price by Selected Tier
const getTierPrice = (obj, tier = 'retail') => {
  if (!obj) return 0;
  const retail = Number(obj.retailYourPrice ?? obj.sellingPriceRetail ?? obj.retailPrice ?? obj.sellingPrice ?? obj.price ?? 0);
  const loose = Number(obj.looseYourPrice ?? obj.sellingPriceLoose ?? obj.loosePrice ?? 0);
  const wholesale = Number(obj.wholesaleYourPrice ?? obj.sellingPriceWholesale ?? obj.wholesalePrice ?? 0);

  if (tier === 'loose') return loose > 0 ? loose : retail;
  if (tier === 'wholesale') return wholesale > 0 ? wholesale : retail;
  return retail;
};

// Helper: Extract ONLY the Packs/Units actually saved in the item record
const getItemSavedPacks = (item) => {
  if (!item) return [];
  const rawList = 
    (Array.isArray(item.packs) && item.packs.length > 0 ? item.packs : null) ||
    (Array.isArray(item.packList) && item.packList.length > 0 ? item.packList : null) ||
    (Array.isArray(item.units) && item.units.length > 0 ? item.units : null) ||
    (Array.isArray(item.packOptions) && item.packOptions.length > 0 ? item.packOptions : null) ||
    (Array.isArray(item.packages) && item.packages.length > 0 ? item.packages : null) ||
    [];

  if (rawList.length === 0) return [];

  return rawList.map((p, idx) => {
    if (typeof p === 'string') {
      return {
        id: `pk_${idx}_${p}`,
        name: p,
        multiplier: 1,
        retailPrice: 0,
        wholesalePrice: 0,
        loosePrice: 0
      };
    }
    const name = p.name || p.packName || p.title || p.unitName || p.label || `Pack ${idx + 1}`;
    const multiplier = Number(p.multiplier || p.packSize || p.qty || p.packQty || p.unitsCount || p.count || 1);
    const retailPrice = Number(p.retailYourPrice ?? p.sellingPriceRetail ?? p.retailPrice ?? p.sellingPrice ?? p.price ?? 0);
    const wholesalePrice = Number(p.wholesaleYourPrice ?? p.sellingPriceWholesale ?? p.wholesalePrice ?? 0);
    const loosePrice = Number(p.looseYourPrice ?? p.sellingPriceLoose ?? p.loosePrice ?? 0);

    return {
      id: p.id || `pk_${idx}_${name}`,
      name: name,
      multiplier: multiplier > 0 ? multiplier : 1,
      retailPrice: retailPrice,
      wholesalePrice: wholesalePrice,
      loosePrice: loosePrice
    };
  });
};

// Helper: Calculate pack price according to active tier
const getPackPrice = (pack, baseUnitPrice, tier) => {
  if (!pack) return baseUnitPrice;
  if (tier === 'wholesale' && pack.wholesalePrice > 0) return pack.wholesalePrice;
  if (tier === 'loose' && pack.loosePrice > 0) return pack.loosePrice;
  if (pack.retailPrice > 0) return pack.retailPrice;
  return baseUnitPrice * (pack.multiplier || 1);
};

// Helper: Build Batches from Item & Purchase history
const buildItemBatches = (item, allPurchases = []) => {
  if (!item) return [];
  const batches = [];
  const seen = new Set();

  if (Array.isArray(item.batches)) {
    item.batches.forEach((b, idx) => {
      const bNo = b.batchNo || b.batch || `BATCH-${idx + 1}`;
      if (!seen.has(bNo)) {
        seen.add(bNo);
        batches.push({
          batchNo: bNo,
          qty: Number(b.qty || b.stock || b.remainingQty || 0),
          buyingPrice: Number(b.buyingPrice || b.buyingNetPrice || item.buyingPrice || 0),
          retailPrice: Number(b.retailYourPrice || b.sellingPriceRetail || b.retailPrice || item.sellingPriceRetail || item.sellingPrice || 0),
          wholesalePrice: Number(b.wholesaleYourPrice || b.sellingPriceWholesale || b.wholesalePrice || item.sellingPriceWholesale || 0),
          loosePrice: Number(b.looseYourPrice || b.sellingPriceLoose || b.loosePrice || item.sellingPriceLoose || 0),
          expiryDate: b.expiryDate || b.expDate || null,
          source: 'Item Batches'
        });
      }
    });
  }

  const itemIdStr = String(item.id || item._id || '');
  const itemBarcode = String(item.barcode || '');

  allPurchases.forEach(p => {
    const pItems = Array.isArray(p.items) ? p.items : (Array.isArray(p.lines) ? p.lines : []);
    pItems.forEach((pi, idx) => {
      const match = (pi.itemId && String(pi.itemId) === itemIdStr) ||
                    (pi.id && String(pi.id) === itemIdStr) ||
                    (itemBarcode && pi.barcode && String(pi.barcode) === itemBarcode) ||
                    (pi.name && pi.name === item.name);
      if (match) {
        const bNo = pi.batchNo || pi.batch || p.invoiceNo || `PUR-${p.id ? String(p.id).slice(-4) : idx + 1}`;
        if (!seen.has(bNo)) {
          seen.add(bNo);
          batches.push({
            batchNo: bNo,
            qty: Number(pi.remainingQty ?? pi.qty ?? pi.quantity ?? 0),
            buyingPrice: Number(pi.buyingNetPrice ?? pi.buyingPrice ?? pi.costPrice ?? item.buyingPrice ?? 0),
            retailPrice: Number(pi.retailYourPrice ?? pi.sellingPriceRetail ?? pi.retailPrice ?? item.sellingPriceRetail ?? item.sellingPrice ?? 0),
            wholesalePrice: Number(pi.wholesaleYourPrice ?? pi.sellingPriceWholesale ?? pi.wholesalePrice ?? item.sellingPriceWholesale ?? 0),
            loosePrice: Number(pi.looseYourPrice ?? pi.sellingPriceLoose ?? pi.loosePrice ?? item.sellingPriceLoose ?? 0),
            expiryDate: pi.expiryDate || pi.expDate || p.expiryDate || null,
            purchaseDate: p.purchaseDate || p.date || p.createdAt || null,
            supplierName: p.supplierName || p.supplier || '',
            source: 'Purchases'
          });
        }
      }
    });
  });

  if (batches.length === 0) {
    batches.push({
      batchNo: item.batchNo || 'MASTER-STOCK',
      qty: Number(item.stockQty ?? item.stock ?? item.quantity ?? 0),
      buyingPrice: Number(item.buyingPrice ?? 0),
      retailPrice: Number(item.sellingPriceRetail ?? item.sellingPrice ?? item.retailPrice ?? item.price ?? 0),
      wholesalePrice: Number(item.sellingPriceWholesale ?? item.wholesalePrice ?? 0),
      loosePrice: Number(item.sellingPriceLoose ?? item.loosePrice ?? 0),
      expiryDate: item.expiryDate || null,
      source: 'Master'
    });
  }

  return batches;
};

// Multi-Token Search Matcher (e.g. "සිමෙ ලං" matches "ලංවා සිමෙන්ති")
const matchesMultiToken = (haystack, queryStr) => {
  if (!queryStr || !queryStr.trim()) return true;
  const tokens = queryStr.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const text = (haystack || '').toLowerCase();
  return tokens.every(token => text.includes(token));
};

export default function POSInvoice() {
  const { user } = useUserAuth();

  // Master Data States
  const [items, setItems] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [purchases, setPurchases] = useState([]);
  const [loading, setLoading] = useState(true);

  // Cart & Transaction States
  const [cart, setCart] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [globalPriceTier, setGlobalPriceTier] = useState('retail'); // 'retail' | 'loose' | 'wholesale'
  const [enableStockDeduction, setEnableStockDeduction] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Payment Form States
  const [paidAmount, setPaidAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('CASH'); // CASH, CARD, CREDIT, CHEQUE, ONLINE
  const [discountPercent, setDiscountPercent] = useState('');
  const [discountAmount, setDiscountAmount] = useState('');
  const [notes, setNotes] = useState('');
  const [lastInvoice, setLastInvoice] = useState(null);

  // UI Modal States
  const [showNewCustomerModal, setShowNewCustomerModal] = useState(false);
  const [showQuickRestockModal, setShowQuickRestockModal] = useState(false);
  const [restockItem, setRestockItem] = useState(null);
  const [showBarcodeScanner, setShowBarcodeScanner] = useState(false);
  const [popupImage, setPopupImage] = useState(null);
  const [batchModalLineId, setBatchModalLineId] = useState(null);

  // New Customer Form State
  const [newCustomer, setNewCustomer] = useState({
    name: '',
    phone: '',
    nic: '',
    address: '',
    creditLimit: 0,
    photoUrl: ''
  });

  // Quick Restock Form State
  const [restockForm, setRestockForm] = useState({
    batchNo: '',
    addQty: 10,
    buyingPrice: 0,
    retailPrice: 0,
    wholesalePrice: 0,
    loosePrice: 0,
    rack: '',
    expiryDate: '',
    supplierName: 'Direct Cash Purchase'
  });

  const searchInputRef = useRef(null);

  // 1. Initial Data Load from Dexie Hard Disk + Cloud Sync
  const loadMasterData = useCallback(async () => {
    try {
      setLoading(true);
      
      // Load from Local Hard Disk Dexie
      let localItems = await localDb.items?.toArray() || [];
      let localCusts = await localDb.customers?.toArray() || [];
      let localPurchases = [];
      if (localDb.purchases) {
        localPurchases = await localDb.purchases.toArray();
      }
      if (localDb.purchaseInvoices) {
        const pInvs = await localDb.purchaseInvoices.toArray();
        localPurchases = [...localPurchases, ...pInvs];
      }

      if (localItems.length > 0) setItems(localItems);
      if (localCusts.length > 0) setCustomers(localCusts);
      if (localPurchases.length > 0) setPurchases(localPurchases);

      // Cloud Background Refresh
      if (navigator.onLine) {
        getDocs(collection(db, 'items')).then(snap => {
          const cloudItems = snap.docs.map(d => ({ id: d.id, ...d.data() }));
          if (cloudItems.length > 0) {
            setItems(cloudItems);
            localDb.items?.bulkPut(cloudItems).catch(() => {});
          }
        }).catch(() => {});

        getDocs(collection(db, 'customers')).then(snap => {
          const cloudCusts = snap.docs.map(d => ({ id: d.id, ...d.data() }));
          if (cloudCusts.length > 0) {
            setCustomers(cloudCusts);
            localDb.customers?.bulkPut(cloudCusts).catch(() => {});
          }
        }).catch(() => {});

        getDocs(collection(db, 'purchases')).then(snap => {
          const cloudPurchases = snap.docs.map(d => ({ id: d.id, ...d.data() }));
          if (cloudPurchases.length > 0) {
            setPurchases(cloudPurchases);
            localDb.purchases?.bulkPut(cloudPurchases).catch(() => {});
          }
        }).catch(() => {});
      }
    } catch (err) {
      console.error('Master data load error:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMasterData();
  }, [loadMasterData]);

  // Focus Search input on mount
  useEffect(() => {
    if (searchInputRef.current) {
      searchInputRef.current.focus();
    }
  }, []);

  // Multi-Token Search Filter (e.g. "සිමෙ ලං" matches "ලංවා සිමෙන්ති")
  const filteredItems = useMemo(() => {
    if (!searchQuery.trim()) return [];
    
    return items.filter(it => {
      const name = it.name || it.itemName || '';
      const sinhalaName = it.sinhalaName || it.itemSinhalaName || it.sinName || '';
      const barcode = it.barcode || it.code || it.itemCode || '';
      const category = it.category || '';
      const rack = getItemRackLocation(it);
      const generic = it.genericName || it.brand || '';
      const description = it.description || '';

      const haystack = `${name} ${sinhalaName} ${barcode} ${category} ${rack} ${generic} ${description}`;
      return matchesMultiToken(haystack, searchQuery);
    }).slice(0, 50);
  }, [items, searchQuery]);

  // Add Item to Cart
  const addToCart = useCallback((item, customTier = null, customQty = 1) => {
    const tier = customTier || globalPriceTier;
    const unitPrice = getTierPrice(item, tier);
    const availableBatches = buildItemBatches(item, purchases);
    const defaultBatch = availableBatches[0] || null;
    const rack = getItemRackLocation(item);
    const img = getItemImg(item);
    const savedPacks = getItemSavedPacks(item);

    setCart(prev => {
      const existingIdx = prev.findIndex(ci => ci.itemId === item.id && ci.selectedTier === tier && ci.selectedPackId === 'BASE_UNIT');
      if (existingIdx > -1) {
        const updated = [...prev];
        const existing = updated[existingIdx];
        const newQty = existing.qty + customQty;
        updated[existingIdx] = {
          ...existing,
          qty: newQty,
          lineTotal: newQty * existing.unitPrice - (existing.lineDiscount || 0)
        };
        return updated;
      }

      const newLine = {
        lineId: `${item.id}_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        itemId: item.id,
        name: item.name || item.itemName || 'භාණ්ඩය',
        sinhalaName: item.sinhalaName || item.itemSinhalaName || '',
        barcode: item.barcode || '',
        rack: rack,
        image: img,
        unit: item.unit || 'Unit',
        // Packs strictly from item master data:
        hasPacks: savedPacks.length > 0,
        availablePacks: savedPacks,
        selectedPackId: 'BASE_UNIT',
        selectedPackName: item.unit || 'Unit',
        packMultiplier: 1,
        qty: customQty,
        selectedTier: tier,
        baseUnitPrice: unitPrice,
        unitPrice: unitPrice,
        buyingPrice: Number(defaultBatch?.buyingPrice || item.buyingPrice || 0),
        selectedBatch: defaultBatch ? defaultBatch.batchNo : 'DEFAULT',
        availableBatches: availableBatches,
        warrantyMonths: Number(item.warrantyMonths || item.warranty || 0),
        serialNumbers: '',
        lineDiscount: 0,
        lineTotal: customQty * unitPrice,
        maxStock: Number(item.stockQty ?? item.stock ?? item.quantity ?? 99999),
        rawItem: item
      };
      return [newLine, ...prev];
    });

    setSearchQuery('');
    if (searchInputRef.current) {
      searchInputRef.current.focus();
    }
  }, [globalPriceTier, purchases]);

  // Barcode Auto Match
  const handleBarcodeEntered = useCallback((code) => {
    if (!code) return;
    const clean = code.trim();
    const matched = items.find(it => 
      String(it.barcode || '').trim().toLowerCase() === clean.toLowerCase() ||
      String(it.id || '').trim().toLowerCase() === clean.toLowerCase()
    );
    if (matched) {
      addToCart(matched);
      return true;
    }
    return false;
  }, [items, addToCart]);

  // Cart Line Updates
  const updateCartLineQty = (lineId, newQty) => {
    const q = Math.max(0.001, Number(newQty) || 0);
    setCart(prev => prev.map(line => {
      if (line.lineId === lineId) {
        return {
          ...line,
          qty: q,
          lineTotal: q * line.unitPrice - (line.lineDiscount || 0)
        };
      }
      return line;
    }));
  };

  const updateCartLinePrice = (lineId, newPrice) => {
    const p = Math.max(0, Number(newPrice) || 0);
    setCart(prev => prev.map(line => {
      if (line.lineId === lineId) {
        return {
          ...line,
          unitPrice: p,
          lineTotal: line.qty * p - (line.lineDiscount || 0)
        };
      }
      return line;
    }));
  };

  // Price Tier Change (Retail, Loose, Wholesale)
  const updateCartLineTier = (lineId, newTier) => {
    setCart(prev => prev.map(line => {
      if (line.lineId === lineId) {
        const basePrice = getTierPrice(line.rawItem, newTier);
        let finalPrice = basePrice;
        if (line.selectedPackId !== 'BASE_UNIT') {
          const pack = line.availablePacks.find(p => p.id === line.selectedPackId);
          finalPrice = getPackPrice(pack, basePrice, newTier);
        }
        return {
          ...line,
          selectedTier: newTier,
          baseUnitPrice: basePrice,
          unitPrice: finalPrice,
          lineTotal: line.qty * finalPrice - (line.lineDiscount || 0)
        };
      }
      return line;
    }));
  };

  // Pack / Unit Selection Handler (Only for items that possess saved packs)
  const handlePackChange = (lineId, packId) => {
    setCart(prev => prev.map(line => {
      if (line.lineId === lineId) {
        if (packId === 'BASE_UNIT') {
          const basePrice = getTierPrice(line.rawItem, line.selectedTier);
          return {
            ...line,
            selectedPackId: 'BASE_UNIT',
            selectedPackName: line.unit || 'Unit',
            packMultiplier: 1,
            unitPrice: basePrice,
            lineTotal: line.qty * basePrice - (line.lineDiscount || 0)
          };
        } else {
          const pack = line.availablePacks.find(p => p.id === packId);
          if (pack) {
            const basePrice = getTierPrice(line.rawItem, line.selectedTier);
            const packPrice = getPackPrice(pack, basePrice, line.selectedTier);
            return {
              ...line,
              selectedPackId: pack.id,
              selectedPackName: pack.name,
              packMultiplier: pack.multiplier,
              unitPrice: packPrice,
              lineTotal: line.qty * packPrice - (line.lineDiscount || 0)
            };
          }
        }
      }
      return line;
    }));
  };

  const updateCartLineBatch = (lineId, batchNo) => {
    setCart(prev => prev.map(line => {
      if (line.lineId === lineId) {
        const found = line.availableBatches.find(b => b.batchNo === batchNo);
        const p = found ? getTierPrice(found, line.selectedTier) : line.unitPrice;
        const bp = found ? found.buyingPrice : line.buyingPrice;
        return {
          ...line,
          selectedBatch: batchNo,
          unitPrice: p > 0 ? p : line.unitPrice,
          buyingPrice: bp,
          lineTotal: line.qty * (p > 0 ? p : line.unitPrice) - (line.lineDiscount || 0)
        };
      }
      return line;
    }));
  };

  const updateCartLineWarranty = (lineId, months, serials) => {
    setCart(prev => prev.map(line => {
      if (line.lineId === lineId) {
        return {
          ...line,
          warrantyMonths: months !== undefined ? Number(months) : line.warrantyMonths,
          serialNumbers: serials !== undefined ? serials : line.serialNumbers
        };
      }
      return line;
    }));
  };

  const removeCartLine = (lineId) => {
    setCart(prev => prev.filter(line => line.lineId !== lineId));
  };

  const clearCart = () => {
    setCart([]);
    setSelectedCustomer(null);
    setPaidAmount('');
    setDiscountPercent('');
    setDiscountAmount('');
    setNotes('');
  };

  // Inline Quick Rack Set
  const handleQuickSetRack = async (itemId, newRack) => {
    if (!newRack) return;
    const rackClean = newRack.trim();
    
    // Update local state
    setItems(prev => prev.map(it => it.id === itemId ? { ...it, rack: rackClean, location: rackClean } : it));
    setCart(prev => prev.map(ci => ci.itemId === itemId ? { ...ci, rack: rackClean } : ci));

    // Save Local Dexie + Firestore
    try {
      const it = items.find(i => i.id === itemId);
      if (it) {
        const updated = { ...it, rack: rackClean, location: rackClean };
        await localDb.items?.put(updated);
        if (navigator.onLine) {
          await updateDoc(doc(db, 'items', itemId), { rack: rackClean, location: rackClean });
        }
      }
    } catch (err) {
      console.error('Rack update error:', err);
    }
  };

  // Financial Computations
  const subTotal = useMemo(() => {
    return cart.reduce((sum, item) => sum + (Number(item.lineTotal) || 0), 0);
  }, [cart]);

  const totalDiscount = useMemo(() => {
    let d = 0;
    if (discountAmount && Number(discountAmount) > 0) {
      d += Number(discountAmount);
    }
    if (discountPercent && Number(discountPercent) > 0) {
      d += (subTotal * Number(discountPercent)) / 100;
    }
    return Math.min(d, subTotal);
  }, [subTotal, discountAmount, discountPercent]);

  const netTotal = useMemo(() => {
    return Math.max(0, subTotal - totalDiscount);
  }, [subTotal, totalDiscount]);

  const effectivePaid = useMemo(() => {
    if (paymentMethod === 'CREDIT') return 0;
    if (!paidAmount) return netTotal; // Default full payment
    return Number(paidAmount) || 0;
  }, [paidAmount, paymentMethod, netTotal]);

  const balanceDue = useMemo(() => {
    return Math.max(0, netTotal - effectivePaid);
  }, [netTotal, effectivePaid]);

  const changeGiven = useMemo(() => {
    return Math.max(0, effectivePaid - netTotal);
  }, [effectivePaid, netTotal]);

  // 2. Dual Save Customer Creation (IndexedDB + Firestore)
  const handleSaveCustomer = async (e) => {
    e.preventDefault();
    if (!newCustomer.name.trim()) {
      alert('කරුණාකර පාරිභෝගිකයාගේ නම ඇතුළත් කරන්න.');
      return;
    }

    try {
      const custDocRef = doc(collection(db, 'customers'));
      const custId = custDocRef.id;

      const custData = {
        id: custId,
        name: newCustomer.name.trim(),
        phone: newCustomer.phone.trim(),
        nic: newCustomer.nic.trim(),
        address: newCustomer.address.trim(),
        creditLimit: Number(newCustomer.creditLimit) || 0,
        currentCredit: 0,
        photoUrl: newCustomer.photoUrl || '',
        createdAt: new Date().toISOString()
      };

      // 1. Instant Local Dexie Save (Works 100% Offline)
      await localDb.customers?.put(custData);

      // Optimistic UI update
      setCustomers(prev => [custData, ...prev]);
      setSelectedCustomer(custData);
      setShowNewCustomerModal(false);
      setNewCustomer({ name: '', phone: '', nic: '', address: '', creditLimit: 0, photoUrl: '' });

      // 2. Cloud Firestore Save
      if (navigator.onLine) {
        setDoc(custDocRef, { ...custData, createdAt: serverTimestamp() }).catch(err => {
          console.warn('Background customer cloud sync failed:', err);
        });
      }
    } catch (err) {
      console.error('Error saving customer:', err);
      alert('පාරිභෝගිකයා සුරැකීමේදී දෝෂයක් ඇති විය.');
    }
  };

  // Compress photo for customer
  const handlePhotoUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const MAX_WIDTH = 300;
        const scaleSize = MAX_WIDTH / img.width;
        canvas.width = MAX_WIDTH;
        canvas.height = img.height * scaleSize;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const compressedBase64 = canvas.toDataURL('image/jpeg', 0.7);
        setNewCustomer(prev => ({ ...prev, photoUrl: compressedBase64 }));
      };
      img.src = event.target.result;
    };
    reader.readAsDataURL(file);
  };

  // 3. Quick Stock Restock Execution (Dual Save)
  const handleExecuteQuickRestock = async (e) => {
    e.preventDefault();
    if (!restockItem) return;

    try {
      const addQty = Number(restockForm.addQty) || 0;
      if (addQty <= 0) {
        alert('කරුණාකර වලංගු ප්‍රමාණයක් ඇතුළත් කරන්න.');
        return;
      }

      const batchNo = restockForm.batchNo.trim() || `QUICK-RESTOCK-${Date.now().toString().slice(-6)}`;
      const retailPrice = Number(restockForm.retailPrice) || Number(restockItem.sellingPriceRetail || restockItem.sellingPrice || 0);
      const wholesalePrice = Number(restockForm.wholesalePrice) || Number(restockItem.sellingPriceWholesale || 0);
      const loosePrice = Number(restockForm.loosePrice) || Number(restockItem.sellingPriceLoose || 0);
      const buyingPrice = Number(restockForm.buyingPrice) || Number(restockItem.buyingPrice || 0);
      const rack = restockForm.rack.trim() || getItemRackLocation(restockItem);

      const newBatchObj = {
        batchNo: batchNo,
        qty: addQty,
        remainingQty: addQty,
        buyingPrice: buyingPrice,
        buyingNetPrice: buyingPrice,
        retailYourPrice: retailPrice,
        wholesaleYourPrice: wholesalePrice,
        looseYourPrice: loosePrice,
        expiryDate: restockForm.expiryDate || null,
        addedAt: new Date().toISOString()
      };

      const updatedBatches = [...(restockItem.batches || []), newBatchObj];
      const newStockTotal = (Number(restockItem.stockQty || restockItem.stock || 0)) + addQty;

      const updatedItem = {
        ...restockItem,
        stockQty: newStockTotal,
        stock: newStockTotal,
        sellingPriceRetail: retailPrice,
        sellingPrice: retailPrice,
        sellingPriceWholesale: wholesalePrice,
        sellingPriceLoose: loosePrice,
        buyingPrice: buyingPrice,
        rack: rack,
        location: rack,
        batches: updatedBatches
      };

      // Purchase Record
      const purchaseDocRef = doc(collection(db, 'purchases'));
      const purchaseId = purchaseDocRef.id;
      const purchaseRecord = {
        id: purchaseId,
        invoiceNo: `RESTOCK-${Date.now().toString().slice(-6)}`,
        supplierName: restockForm.supplierName || 'Direct Restock',
        purchaseDate: new Date().toISOString().split('T')[0],
        totalAmount: addQty * buyingPrice,
        items: [{
          itemId: restockItem.id,
          name: restockItem.name,
          barcode: restockItem.barcode || '',
          batchNo: batchNo,
          qty: addQty,
          remainingQty: addQty,
          buyingNetPrice: buyingPrice,
          retailYourPrice: retailPrice,
          wholesaleYourPrice: wholesalePrice,
          looseYourPrice: loosePrice,
          expiryDate: restockForm.expiryDate || null
        }],
        createdAt: new Date().toISOString()
      };

      // 1. Instant Local Dexie Update
      await localDb.items?.put(updatedItem);
      await localDb.purchases?.put(purchaseRecord);

      // Optimistic state updates
      setItems(prev => prev.map(it => it.id === restockItem.id ? updatedItem : it));
      setPurchases(prev => [purchaseRecord, ...prev]);

      // If item is already in cart, update cart batch & maxStock
      setCart(prev => prev.map(ci => {
        if (ci.itemId === restockItem.id) {
          const freshBatches = buildItemBatches(updatedItem, [purchaseRecord, ...purchases]);
          return {
            ...ci,
            maxStock: newStockTotal,
            availableBatches: freshBatches,
            selectedBatch: batchNo,
            unitPrice: retailPrice,
            buyingPrice: buyingPrice,
            rack: rack
          };
        }
        return ci;
      }));

      // 2. Cloud Update
      if (navigator.onLine) {
        updateDoc(doc(db, 'items', restockItem.id), {
          stockQty: increment(addQty),
          sellingPriceRetail: retailPrice,
          sellingPrice: retailPrice,
          sellingPriceWholesale: wholesalePrice,
          sellingPriceLoose: loosePrice,
          buyingPrice: buyingPrice,
          rack: rack,
          location: rack,
          batches: updatedBatches
        }).catch(err => console.warn('Cloud item restock sync error:', err));

        setDoc(purchaseDocRef, { ...purchaseRecord, createdAt: serverTimestamp() }).catch(err => {
          console.warn('Cloud purchase sync error:', err);
        });
      }

      setShowQuickRestockModal(false);
      setRestockItem(null);
      alert(`✅ ${restockItem.name} සඳහා අලුත් තොග ප්‍රමාණය (${addQty}) සාර්ථකව ඇතුළත් විය!`);
    } catch (err) {
      console.error('Quick restock error:', err);
      alert('තොග යාවත්කාලීන කිරීමේදී දෝෂයක් ඇති විය.');
    }
  };

  // 4. Submit & Print POS Invoice (Dual Save)
  const handleCheckout = async () => {
    if (cart.length === 0) {
      alert('කරුණාකර බිල්පතට භාණ්ඩ ඇතුළත් කරන්න.');
      return;
    }

    if (paymentMethod === 'CREDIT' && !selectedCustomer) {
      alert('ණය (Credit) ගනුදෙනු සඳහා පාරිභෝගිකයෙකු තෝරා ගැනීම අනිවාර්ය වේ.');
      return;
    }

    try {
      setIsSubmitting(true);

      const invoiceDocRef = doc(collection(db, 'invoices'));
      const invoiceId = invoiceDocRef.id;
      const invoiceNo = `INV-${Date.now().toString().slice(-6)}`;
      const invoiceDate = new Date().toISOString();

      const invoiceData = {
        id: invoiceId,
        invoiceNo: invoiceNo,
        date: invoiceDate,
        createdAt: invoiceDate,
        cashierId: user?.uid || 'offline-cashier',
        cashierName: user?.displayName || user?.name || 'Cashier',
        customer: selectedCustomer ? {
          id: selectedCustomer.id,
          name: selectedCustomer.name,
          phone: selectedCustomer.phone || '',
          address: selectedCustomer.address || ''
        } : null,
        items: cart.map(item => ({
          itemId: item.itemId,
          name: item.name,
          sinhalaName: item.sinhalaName,
          barcode: item.barcode,
          unit: item.unit,
          selectedPackId: item.selectedPackId,
          selectedPackName: item.selectedPackName,
          packMultiplier: item.packMultiplier,
          qty: item.qty,
          effectiveDeductionQty: item.qty * item.packMultiplier,
          unitPrice: item.unitPrice,
          buyingPrice: item.buyingPrice,
          lineDiscount: item.lineDiscount,
          lineTotal: item.lineTotal,
          selectedTier: item.selectedTier,
          selectedBatch: item.selectedBatch,
          rack: item.rack,
          warrantyMonths: item.warrantyMonths,
          serialNumbers: item.serialNumbers
        })),
        subTotal: subTotal,
        totalDiscount: totalDiscount,
        netTotal: netTotal,
        paidAmount: effectivePaid,
        balanceDue: balanceDue,
        changeGiven: changeGiven,
        paymentMethod: paymentMethod,
        notes: notes,
        stockDeducted: enableStockDeduction
      };

      // 1. Save Invoice to Local Dexie
      await localDb.invoices?.put(invoiceData);

      // 2. Deduct Stock if enabled
      if (enableStockDeduction) {
        for (const item of cart) {
          const qtyToDeduct = item.qty * item.packMultiplier;
          const currentItem = items.find(it => it.id === item.itemId);
          if (currentItem) {
            const currentStock = Number(currentItem.stockQty ?? currentItem.stock ?? 0);
            const newStock = Math.max(0, currentStock - qtyToDeduct);
            
            // Adjust batch stock
            let updatedBatches = Array.isArray(currentItem.batches) ? [...currentItem.batches] : [];
            if (item.selectedBatch && item.selectedBatch !== 'DEFAULT' && item.selectedBatch !== 'MASTER-STOCK') {
              updatedBatches = updatedBatches.map(b => {
                if (b.batchNo === item.selectedBatch) {
                  return { ...b, qty: Math.max(0, (Number(b.qty || 0)) - qtyToDeduct) };
                }
                return b;
              });
            }

            const updatedItemRecord = {
              ...currentItem,
              stockQty: newStock,
              stock: newStock,
              batches: updatedBatches
            };

            await localDb.items?.put(updatedItemRecord);
            setItems(prev => prev.map(it => it.id === item.itemId ? updatedItemRecord : it));

            // Background Cloud Stock Sync
            if (navigator.onLine) {
              updateDoc(doc(db, 'items', item.itemId), {
                stockQty: increment(-qtyToDeduct),
                batches: updatedBatches
              }).catch(() => {});
            }
          }
        }
      }

      // 3. Update Customer Credit if balanceDue > 0
      if (selectedCustomer && balanceDue > 0) {
        const newCredit = (Number(selectedCustomer.currentCredit) || 0) + balanceDue;
        const updatedCust = { ...selectedCustomer, currentCredit: newCredit };
        await localDb.customers?.put(updatedCust);
        setCustomers(prev => prev.map(c => c.id === selectedCustomer.id ? updatedCust : c));

        if (navigator.onLine) {
          updateDoc(doc(db, 'customers', selectedCustomer.id), {
            currentCredit: increment(balanceDue)
          }).catch(() => {});
        }
      }

      // 4. Background Cloud Invoice Save
      if (navigator.onLine) {
        setDoc(invoiceDocRef, { ...invoiceData, createdAt: serverTimestamp() }).catch(err => {
          console.warn('Background invoice cloud sync failed:', err);
        });
      }

      setLastInvoice(invoiceData);
      clearCart();
    } catch (err) {
      console.error('Checkout error:', err);
      alert('බිල්පත නිකුත් කිරීමේදී දෝෂයක් ඇති විය.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col lg:flex-row h-screen w-full bg-slate-100 dark:bg-slate-950 text-slate-800 dark:text-slate-100 overflow-hidden font-sans">
      
      {/* ================= LEFT SECTION: ITEM SEARCH & CATALOG ================= */}
      <div className="flex-1 flex flex-col h-full border-r border-slate-200 dark:border-slate-800 overflow-hidden bg-slate-50 dark:bg-slate-900/50">
        
        {/* Top Control Bar */}
        <div className="p-3 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shadow-sm flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            
            {/* Global Price Tier Selector */}
            <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-300 dark:border-slate-700">
              <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 px-2 flex items-center gap-1">
                <Tag className="w-3.5 h-3.5" /> මිළ:
              </span>
              <button
                type="button"
                onClick={() => setGlobalPriceTier('retail')}
                className={`px-3 py-1 text-xs font-bold rounded-lg transition-all ${
                  globalPriceTier === 'retail'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                RETAIL (සිල්ලර)
              </button>
              <button
                type="button"
                onClick={() => setGlobalPriceTier('loose')}
                className={`px-3 py-1 text-xs font-bold rounded-lg transition-all ${
                  globalPriceTier === 'loose'
                    ? 'bg-amber-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                LOOSE (ලිහිල්)
              </button>
              <button
                type="button"
                onClick={() => setGlobalPriceTier('wholesale')}
                className={`px-3 py-1 text-xs font-bold rounded-lg transition-all ${
                  globalPriceTier === 'wholesale'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                WHOLESALE (තොග)
              </button>
            </div>

            {/* Quick Actions */}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowBarcodeScanner(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 rounded-xl hover:bg-indigo-100 text-xs font-bold transition-all shadow-sm"
              >
                <Camera className="w-4 h-4 text-indigo-600" />
                <span>📷 Barcode Scanner</span>
              </button>

              <button
                type="button"
                onClick={loadMasterData}
                title="Refresh Master Data"
                className="p-2 text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 rounded-xl bg-slate-100 dark:bg-slate-800"
              >
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {/* High-Visibility Mobile-Ready Search Bar (Multi-Token Search: "සිමෙ ලං" -> "ලංවා සිමෙන්ති") */}
          <div className="relative w-full">
            <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-indigo-600 dark:text-indigo-400">
              <Search className="w-5 h-5" />
            </div>
            <input
              ref={searchInputRef}
              type="text"
              inputMode="search"
              autoComplete="off"
              autoCorrect="off"
              spellCheck="false"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && searchQuery.trim()) {
                  const directMatched = handleBarcodeEntered(searchQuery);
                  if (!directMatched && filteredItems.length > 0) {
                    addToCart(filteredItems[0]);
                  }
                }
              }}
              placeholder="භාණ්ඩයේ නම, සිංහල නම (උදා: සිමෙ ලං), Barcode, Rack සොයන්න..."
              className="w-full pl-11 pr-24 py-3.5 text-base md:text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 font-bold border-2 border-indigo-500/80 focus:border-indigo-600 focus:ring-4 focus:ring-indigo-500/20 rounded-xl shadow-inner outline-none transition-all"
              style={{ fontSize: '16px' }}
            />
            {searchQuery && (
              <div className="absolute inset-y-0 right-0 pr-2 flex items-center gap-1.5">
                <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-indigo-100 dark:bg-indigo-900/80 text-indigo-700 dark:text-indigo-300 hidden sm:inline-block">
                  {filteredItems.length} හමුවුණා
                </span>
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="p-1.5 text-slate-400 hover:text-rose-500 transition-colors rounded-lg bg-slate-100 dark:bg-slate-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>

          {/* Active Search Query Tag */}
          {searchQuery.trim() && (
            <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400 px-1 pt-0.5">
              <span className="truncate">
                🔍 සෙවුම: <strong className="text-indigo-600 dark:text-indigo-400 font-extrabold">"{searchQuery}"</strong> ({filteredItems.length} ක් හමුවිය)
              </span>
              <span className="text-[11px] text-slate-400 font-medium hidden md:inline">
                Enter ඔබන්න (පළමු අයිතමය තෝරා ගැනීමට)
              </span>
            </div>
          )}
        </div>

        {/* Search Results / Item Grid */}
        <div className="flex-1 overflow-y-auto p-3">
          {searchQuery.trim() ? (
            filteredItems.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2.5">
                {filteredItems.map(item => {
                  const img = getItemImg(item);
                  const rack = getItemRackLocation(item);
                  const retailP = getTierPrice(item, 'retail');
                  const looseP = getTierPrice(item, 'loose');
                  const wholesaleP = getTierPrice(item, 'wholesale');
                  const currentTierPrice = getTierPrice(item, globalPriceTier);
                  const stock = Number(item.stockQty ?? item.stock ?? item.quantity ?? 0);
                  const isOutOfStock = stock <= 0;

                  return (
                    <div
                      key={item.id}
                      className={`flex flex-col justify-between p-3 rounded-xl border bg-white dark:bg-slate-900 transition-all hover:shadow-md ${
                        isOutOfStock 
                          ? 'border-rose-300 dark:border-rose-900/60 bg-rose-50/20 dark:bg-rose-950/10' 
                          : 'border-slate-200 dark:border-slate-800 hover:border-indigo-400'
                      }`}
                    >
                      <div className="flex gap-2.5">
                        {/* Thumbnail */}
                        <div 
                          onClick={() => img && setPopupImage(img)}
                          className={`w-14 h-14 rounded-lg flex-shrink-0 flex items-center justify-center overflow-hidden border border-slate-200 dark:border-slate-800 ${
                            img ? 'cursor-pointer hover:opacity-80 bg-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-400'
                          }`}
                        >
                          {img ? (
                            <img src={img} alt={item.name} className="w-full h-full object-cover" />
                          ) : (
                            <Layers className="w-6 h-6" />
                          )}
                        </div>

                        {/* Details */}
                        <div className="flex-1 min-w-0">
                          <h4 className="text-sm font-bold text-slate-800 dark:text-slate-100 truncate" title={item.name}>
                            {item.name}
                          </h4>
                          {item.sinhalaName && (
                            <p className="text-xs text-indigo-600 dark:text-indigo-400 font-medium truncate">
                              {item.sinhalaName}
                            </p>
                          )}
                          
                          {/* Rack & Stock */}
                          <div className="flex items-center gap-2 mt-1 text-[11px] flex-wrap">
                            <span className="flex items-center gap-1 font-semibold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700">
                              <MapPin className="w-3 h-3 text-rose-500" /> {rack}
                            </span>
                            <span className={`px-1.5 py-0.5 rounded font-bold ${
                              stock > 5 
                                ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400' 
                                : stock > 0 
                                ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-400' 
                                : 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-400'
                            }`}>
                              තොග: {stock} {item.unit || 'Unit'}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Pricing Bar */}
                      <div className="mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
                        <div>
                          <div className="text-[10px] text-slate-400 uppercase font-bold">
                            {globalPriceTier} PRICE
                          </div>
                          <div className="text-sm font-extrabold text-indigo-600 dark:text-indigo-400">
                            Rs. {formatCurrency(currentTierPrice)}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5">
                          {isOutOfStock && (
                            <button
                              type="button"
                              onClick={() => {
                                setRestockItem(item);
                                setRestockForm(prev => ({
                                  ...prev,
                                  retailPrice: retailP,
                                  wholesalePrice: wholesaleP,
                                  loosePrice: looseP,
                                  buyingPrice: Number(item.buyingPrice || 0),
                                  rack: rack !== 'නොමැත (Unassigned)' ? rack : ''
                                }));
                                setShowQuickRestockModal(true);
                              }}
                              className="px-2 py-1 text-xs font-bold rounded-lg bg-rose-600 text-white hover:bg-rose-700 flex items-center gap-1 shadow-sm"
                            >
                              <PackagePlus className="w-3.5 h-3.5" /> Restock
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => addToCart(item)}
                            className="px-3 py-1 text-xs font-bold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white flex items-center gap-1 shadow-sm"
                          >
                            <Plus className="w-3.5 h-3.5" /> එකතු කරන්න
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="h-full flex flex-col items-center justify-center text-slate-400 p-8 text-center">
                <Search className="w-12 h-12 text-slate-300 dark:text-slate-700 mb-2" />
                <p className="font-semibold text-slate-600 dark:text-slate-400">
                  "{searchQuery}" සඳහා කිසිදු භාණ්ඩයක් හමු නොවීය.
                </p>
                <p className="text-xs text-slate-400 mt-1">
                  භාණ්ඩයේ සිංහල නම, ඉංග්‍රීසි නම, Barcode හෝ Rack අංකය පරීක්ෂා කරන්න.
                </p>
              </div>
            )
          ) : (
            <div className="h-full flex flex-col items-center justify-center text-slate-400 p-8 text-center">
              <ShoppingCart className="w-16 h-16 text-indigo-300 dark:text-indigo-900/60 mb-3" />
              <h3 className="text-base font-bold text-slate-700 dark:text-slate-300">
                POS බිල්පත් කවුළුව සූදානම්
              </h3>
              <p className="text-xs text-slate-500 max-w-sm mt-1">
                භාණ්ඩ සෙවීම සඳහා ඉහත සෙවුම් තීරුවේ ටයිප් කරන්න (උදා: <span className="font-bold text-indigo-500">සිමෙ ලං</span>), Barcode ස්කෑන් කරන්න, හෝ පාරිභෝගිකයා තෝරන්න.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* ================= RIGHT SECTION: BILLING CART & CHECKOUT ================= */}
      <div className="w-full lg:w-[480px] xl:w-[540px] flex flex-col h-full bg-white dark:bg-slate-900 shadow-xl overflow-hidden">
        
        {/* Customer Header Bar */}
        <div className="p-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex items-center justify-between gap-2">
          <div className="flex-1 min-w-0">
            {selectedCustomer ? (
              <div className="flex items-center gap-2">
                {selectedCustomer.photoUrl ? (
                  <img 
                    src={selectedCustomer.photoUrl} 
                    alt={selectedCustomer.name} 
                    onClick={() => setPopupImage(selectedCustomer.photoUrl)}
                    className="w-8 h-8 rounded-full object-cover border border-indigo-400 cursor-pointer"
                  />
                ) : (
                  <div className="w-8 h-8 rounded-full bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 flex items-center justify-center font-bold text-xs">
                    {selectedCustomer.name.charAt(0).toUpperCase()}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                      {selectedCustomer.name}
                    </span>
                    <button 
                      onClick={() => setSelectedCustomer(null)}
                      className="text-rose-500 hover:text-rose-700 text-[10px] font-bold"
                    >
                      (ඉවත් කරන්න)
                    </button>
                  </div>
                  <div className="text-[10px] text-slate-500 flex gap-2">
                    <span>📞 {selectedCustomer.phone || 'දුරකථන නැත'}</span>
                    <span>ණය: Rs. {formatCurrency(selectedCustomer.currentCredit || 0)}</span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <select
                  value=""
                  onChange={(e) => {
                    const c = customers.find(cust => cust.id === e.target.value);
                    if (c) setSelectedCustomer(c);
                  }}
                  className="w-full text-xs font-semibold py-1.5 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 focus:outline-none focus:border-indigo-500"
                >
                  <option value="">👤 පාරිභෝගිකයා තෝරන්න (Select Customer)</option>
                  {customers.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.name} {c.phone ? `(${c.phone})` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setShowNewCustomerModal(true)}
            className="px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold flex items-center gap-1 shadow-sm whitespace-nowrap"
          >
            <UserPlus className="w-3.5 h-3.5" /> + අලුත්
          </button>
        </div>

        {/* Cart Item Lines */}
        <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
          {cart.length > 0 ? (
            cart.map((line) => (
              <div
                key={line.lineId}
                className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 space-y-2"
              >
                {/* Line Title & Delete */}
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0">
                    {line.image && (
                      <img
                        src={line.image}
                        alt={line.name}
                        onClick={() => setPopupImage(line.image)}
                        className="w-10 h-10 rounded object-cover border border-slate-200 dark:border-slate-800 flex-shrink-0 cursor-pointer"
                      />
                    )}
                    <div className="min-w-0">
                      <h4 className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                        {line.name}
                      </h4>
                      {line.sinhalaName && (
                        <p className="text-[11px] text-indigo-600 dark:text-indigo-400 font-medium truncate">
                          {line.sinhalaName}
                        </p>
                      )}
                      <div className="flex items-center gap-2 mt-0.5 text-[10px] text-slate-500">
                        <span className="flex items-center gap-0.5">
                          <MapPin className="w-3 h-3 text-rose-500" /> {line.rack}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const newRack = prompt('අලුත් Rack / Shelf අංකය ඇතුළත් කරන්න:', line.rack !== 'නොමැත (Unassigned)' ? line.rack : '');
                            if (newRack !== null) handleQuickSetRack(line.itemId, newRack);
                          }}
                          className="text-[10px] text-indigo-600 dark:text-indigo-400 hover:underline font-bold"
                        >
                          📍 Rack වෙනස්
                        </button>
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => removeCartLine(line.lineId)}
                    className="p-1 text-slate-400 hover:text-rose-500 transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>

                {/* 📦 Pack / Unit Selector (ONLY VISIBLE IF ITEM HAS SAVED PACKS IN MASTER RECORD) */}
                {line.hasPacks && line.availablePacks && line.availablePacks.length > 0 && (
                  <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 bg-indigo-50/60 dark:bg-indigo-950/30 p-2 rounded-lg border border-indigo-200/60 dark:border-indigo-800/60">
                    <label className="text-[11px] font-bold text-indigo-900 dark:text-indigo-300 whitespace-nowrap flex items-center gap-1">
                      <Layers className="w-3.5 h-3.5 text-indigo-600" /> 📦 Pack / Unit තෝරන්න:
                    </label>
                    <select
                      value={line.selectedPackId || 'BASE_UNIT'}
                      onChange={(e) => handlePackChange(line.lineId, e.target.value)}
                      className="flex-1 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-xs font-bold py-1.5 px-2 rounded border border-indigo-300 dark:border-indigo-700 focus:ring-2 focus:ring-indigo-500 outline-none"
                    >
                      {/* Base Unit */}
                      <option value="BASE_UNIT">
                        🔹 {line.unit || 'Unit / Pcs'} (×1) - Rs. {formatCurrency(getTierPrice(line.rawItem, line.selectedTier))}
                      </option>
                      
                      {/* Only saved packs belonging strictly to this item */}
                      {line.availablePacks.map((pk) => {
                        const pkPrice = getPackPrice(pk, getTierPrice(line.rawItem, line.selectedTier), line.selectedTier);
                        return (
                          <option key={pk.id} value={pk.id}>
                            📦 {pk.name} (×{pk.multiplier}) - Rs. {formatCurrency(pkPrice)}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                )}

                {/* Batch Selector & Price Tier */}
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                      📦 Batch (තොග කාණ්ඩය):
                    </label>
                    <div className="flex gap-1">
                      <select
                        value={line.selectedBatch}
                        onChange={(e) => updateCartLineBatch(line.lineId, e.target.value)}
                        className="w-full bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-semibold py-1 px-2 rounded border border-slate-300 dark:border-slate-700"
                      >
                        {line.availableBatches.map(b => (
                          <option key={b.batchNo} value={b.batchNo}>
                            {b.batchNo} ({b.qty} left)
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => setBatchModalLineId(line.lineId)}
                        className="px-2 py-1 text-[10px] font-bold bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 rounded"
                        title="සියලුම Batches බලන්න"
                      >
                        තෝරන්න
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                      මිළ කාණ්ඩය (Tier):
                    </label>
                    <select
                      value={line.selectedTier}
                      onChange={(e) => updateCartLineTier(line.lineId, e.target.value)}
                      className="w-full bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-bold py-1 px-2 rounded border border-slate-300 dark:border-slate-700"
                    >
                      <option value="retail">Retail (සිල්ලර)</option>
                      <option value="loose">Loose (ලිහිල්)</option>
                      <option value="wholesale">Wholesale (තොග)</option>
                    </select>
                  </div>
                </div>

                {/* Quantity & Unit Price & Total */}
                <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200 dark:border-slate-800">
                  {/* Qty Counter */}
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => updateCartLineQty(line.lineId, line.qty - 1)}
                      className="p-1 rounded bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 text-slate-700 dark:text-slate-200"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <input
                      type="number"
                      step="any"
                      min="0.001"
                      value={line.qty}
                      onChange={(e) => updateCartLineQty(line.lineId, e.target.value)}
                      className="w-16 text-center py-1 text-xs font-bold rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                    <button
                      type="button"
                      onClick={() => updateCartLineQty(line.lineId, line.qty + 1)}
                      className="p-1 rounded bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 text-slate-700 dark:text-slate-200"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Unit Price */}
                  <div className="flex items-center gap-1">
                    <span className="text-[10px] text-slate-400">@ Rs.</span>
                    <input
                      type="number"
                      step="any"
                      value={line.unitPrice}
                      onChange={(e) => updateCartLinePrice(line.lineId, e.target.value)}
                      className="w-20 text-right py-1 px-1.5 text-xs font-bold rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                  </div>

                  {/* Line Total */}
                  <div className="text-right">
                    <span className="text-xs font-extrabold text-indigo-600 dark:text-indigo-400">
                      Rs. {formatCurrency(line.lineTotal)}
                    </span>
                  </div>
                </div>

                {/* Warranty & Serial Number Entry */}
                <div className="flex items-center gap-2 pt-1 border-t border-dashed border-slate-200 dark:border-slate-800">
                  <div className="flex items-center gap-1">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                    <input
                      type="number"
                      placeholder="Warranty (Months)"
                      value={line.warrantyMonths || ''}
                      onChange={(e) => updateCartLineWarranty(line.lineId, e.target.value, undefined)}
                      className="w-20 py-0.5 px-1.5 text-[10px] font-semibold rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                    <span className="text-[10px] text-slate-400">Months</span>
                  </div>

                  <input
                    type="text"
                    placeholder="Serial Nos / IMEI (Optional)..."
                    value={line.serialNumbers || ''}
                    onChange={(e) => updateCartLineWarranty(line.lineId, undefined, e.target.value)}
                    className="flex-1 py-0.5 px-1.5 text-[10px] font-semibold rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
              </div>
            ))
          ) : (
            <div className="h-full flex flex-col items-center justify-center text-slate-400 p-6 text-center">
              <ShoppingCart className="w-12 h-12 text-slate-300 dark:text-slate-700 mb-2" />
              <p className="text-xs font-bold text-slate-500">බිල්පත හිස්ව පවතී (Cart is empty)</p>
            </div>
          )}
        </div>

        {/* Financial Summary & Checkout Form */}
        <div className="p-3 bg-slate-50 dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
          
          {/* Subtotal, Discount & Net Total */}
          <div className="space-y-1 text-xs">
            <div className="flex justify-between text-slate-600 dark:text-slate-400">
              <span>එකතුව (Subtotal):</span>
              <span className="font-bold">Rs. {formatCurrency(subTotal)}</span>
            </div>

            {/* Discount Row */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-600 dark:text-slate-400">වට්ටම (Discount):</span>
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  placeholder="%"
                  value={discountPercent}
                  onChange={(e) => {
                    setDiscountPercent(e.target.value);
                    setDiscountAmount('');
                  }}
                  className="w-14 py-0.5 px-1.5 text-xs text-right font-bold rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                />
                <span className="text-[11px] text-slate-400">% හෝ</span>
                <input
                  type="number"
                  placeholder="Rs."
                  value={discountAmount}
                  onChange={(e) => {
                    setDiscountAmount(e.target.value);
                    setDiscountPercent('');
                  }}
                  className="w-20 py-0.5 px-1.5 text-xs text-right font-bold rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                />
              </div>
            </div>

            {/* Net Total */}
            <div className="flex justify-between items-center pt-1 border-t border-slate-300 dark:border-slate-700 text-sm font-extrabold text-slate-900 dark:text-slate-100">
              <span>ශුද්ධ එකතුව (Net Total):</span>
              <span className="text-lg text-indigo-600 dark:text-indigo-400 font-black">
                Rs. {formatCurrency(netTotal)}
              </span>
            </div>
          </div>

          {/* Payment Method & Paid Amount */}
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div>
              <label className="block text-[10px] font-bold text-slate-500 mb-0.5">ගෙවීම් ක්‍රමය:</label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                className="w-full py-1.5 px-2 text-xs font-bold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              >
                <option value="CASH">💵 මුදල් (Cash)</option>
                <option value="CARD">💳 කාඩ්පත් (Card)</option>
                <option value="CREDIT">📝 ණය (Credit)</option>
                <option value="ONLINE">📱 Online / Transfer</option>
                <option value="CHEQUE">🏛️ චෙක්පත් (Cheque)</option>
              </select>
            </div>

            <div>
              <label className="block text-[10px] font-bold text-slate-500 mb-0.5">ලැබුණු මුදල (Paid):</label>
              <input
                type="number"
                step="any"
                placeholder={formatCurrency(netTotal)}
                value={paidAmount}
                onChange={(e) => setPaidAmount(e.target.value)}
                className="w-full py-1.5 px-2 text-xs font-bold text-right rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              />
            </div>
          </div>

          {/* Change & Balance */}
          <div className="flex items-center justify-between text-xs px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800">
            <span className="text-slate-500 font-semibold">
              {paymentMethod === 'CREDIT' ? 'ණය එකතුව (Credit Due):' : 'ඉතිරි මුදල (Change):'}
            </span>
            <span className={`font-black ${paymentMethod === 'CREDIT' || balanceDue > 0 ? 'text-amber-600' : 'text-emerald-600'}`}>
              Rs. {formatCurrency(paymentMethod === 'CREDIT' || balanceDue > 0 ? balanceDue : changeGiven)}
            </span>
          </div>

          {/* Checkout & Stock Deduct Toggle */}
          <div className="flex items-center justify-between gap-2 pt-1">
            <label className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-400 cursor-pointer">
              <input
                type="checkbox"
                checked={enableStockDeduction}
                onChange={(e) => setEnableStockDeduction(e.target.checked)}
                className="rounded text-indigo-600 focus:ring-indigo-500"
              />
              <span>තොග අඩු කරන්න (Deduct Stock)</span>
            </label>

            <button
              type="button"
              onClick={clearCart}
              className="text-xs text-rose-500 hover:text-rose-700 font-bold"
            >
              Cancel
            </button>
          </div>

          <button
            type="button"
            disabled={cart.length === 0 || isSubmitting}
            onClick={handleCheckout}
            className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-400 text-white font-black text-sm rounded-xl shadow-lg transition-all flex items-center justify-center gap-2"
          >
            {isSubmitting ? (
              <RefreshCw className="w-5 h-5 animate-spin" />
            ) : (
              <>
                <CheckCircle className="w-5 h-5" />
                <span>බිල්පත නිකුත් කරන්න (PRINT / ISSUE INVOICE)</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* ================= MODAL: 👤 CREATE NEW CUSTOMER (OFFLINE FIRST DUAL SAVE) ================= */}
      {showNewCustomerModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-md w-full border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden animate-in fade-in zoom-in-95">
            <div className="p-4 bg-indigo-600 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <UserPlus className="w-5 h-5" />
                <h3 className="font-bold text-sm">අලුත් පාරිභෝගිකයෙකු එකතු කිරීම</h3>
              </div>
              <button 
                onClick={() => setShowNewCustomerModal(false)}
                className="text-white/80 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveCustomer} className="p-4 space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  නම (Customer Name) *
                </label>
                <input
                  type="text"
                  required
                  value={newCustomer.name}
                  onChange={(e) => setNewCustomer({ ...newCustomer, name: e.target.value })}
                  placeholder="පාරිභෝගිකයාගේ නම..."
                  className="w-full py-2 px-3 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 outline-none focus:border-indigo-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    දුරකථන අංකය
                  </label>
                  <input
                    type="tel"
                    value={newCustomer.phone}
                    onChange={(e) => setNewCustomer({ ...newCustomer, phone: e.target.value })}
                    placeholder="07xxxxxxxx"
                    className="w-full py-2 px-3 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 outline-none focus:border-indigo-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    ජා.හැ. අංකය (NIC)
                  </label>
                  <input
                    type="text"
                    value={newCustomer.nic}
                    onChange={(e) => setNewCustomer({ ...newCustomer, nic: e.target.value })}
                    placeholder="NIC..."
                    className="w-full py-2 px-3 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  ලිපිනය (Address)
                </label>
                <textarea
                  rows={2}
                  value={newCustomer.address}
                  onChange={(e) => setNewCustomer({ ...newCustomer, address: e.target.value })}
                  placeholder="ලිපිනය..."
                  className="w-full py-1.5 px-3 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 outline-none focus:border-indigo-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-2 items-center">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    ණය සීමාව (Credit Limit)
                  </label>
                  <input
                    type="number"
                    value={newCustomer.creditLimit}
                    onChange={(e) => setNewCustomer({ ...newCustomer, creditLimit: e.target.value })}
                    placeholder="0.00"
                    className="w-full py-2 px-3 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 outline-none focus:border-indigo-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    ඡායාරූපය (Photo)
                  </label>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handlePhotoUpload}
                    className="w-full text-[10px] text-slate-500 file:py-1 file:px-2 file:rounded file:border-0 file:bg-indigo-50 file:text-indigo-700 font-semibold"
                  />
                </div>
              </div>

              <div className="pt-2 flex justify-end gap-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowNewCustomerModal(false)}
                  className="px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-400 hover:bg-slate-100 rounded-lg"
                >
                  අවලංගුයි
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 text-xs font-bold bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 shadow-sm"
                >
                  සුරකින්න (Save Customer)
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ================= MODAL: 📦 QUICK RESTOCK / DIRECT PURCHASE ================= */}
      {showQuickRestockModal && restockItem && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-lg w-full border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden animate-in fade-in zoom-in-95">
            <div className="p-4 bg-rose-600 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <PackagePlus className="w-5 h-5" />
                <h3 className="font-bold text-sm">ක්ෂණික තොග එකතු කිරීම (Quick Restock)</h3>
              </div>
              <button 
                onClick={() => {
                  setShowQuickRestockModal(false);
                  setRestockItem(null);
                }}
                className="text-white/80 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleExecuteQuickRestock} className="p-4 space-y-3">
              <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 flex items-center gap-2.5">
                {getItemImg(restockItem) && (
                  <img src={getItemImg(restockItem)} alt={restockItem.name} className="w-10 h-10 rounded object-cover" />
                )}
                <div>
                  <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100">{restockItem.name}</h4>
                  <p className="text-[11px] text-rose-600 font-semibold">වත්මන් තොගය: {Number(restockItem.stockQty || 0)} {restockItem.unit || 'Unit'}</p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    එකතු කරන ප්‍රමාණය (Qty) *
                  </label>
                  <input
                    type="number"
                    step="any"
                    required
                    min="1"
                    value={restockForm.addQty}
                    onChange={(e) => setRestockForm({ ...restockForm, addQty: e.target.value })}
                    className="w-full py-2 px-3 text-xs font-bold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Batch අංකය
                  </label>
                  <input
                    type="text"
                    value={restockForm.batchNo}
                    onChange={(e) => setRestockForm({ ...restockForm, batchNo: e.target.value })}
                    placeholder={`BATCH-${Date.now().toString().slice(-4)}`}
                    className="w-full py-2 px-3 text-xs font-bold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[10px] font-bold text-slate-500 mb-1">ගැණුම් මිල (Cost):</label>
                  <input
                    type="number"
                    step="any"
                    value={restockForm.buyingPrice}
                    onChange={(e) => setRestockForm({ ...restockForm, buyingPrice: e.target.value })}
                    className="w-full py-1.5 px-2 text-xs font-bold rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-500 mb-1">සිල්ලර මිල (Retail):</label>
                  <input
                    type="number"
                    step="any"
                    value={restockForm.retailPrice}
                    onChange={(e) => setRestockForm({ ...restockForm, retailPrice: e.target.value })}
                    className="w-full py-1.5 px-2 text-xs font-bold rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-500 mb-1">තොග මිල (Wholesale):</label>
                  <input
                    type="number"
                    step="any"
                    value={restockForm.wholesalePrice}
                    onChange={(e) => setRestockForm({ ...restockForm, wholesalePrice: e.target.value })}
                    className="w-full py-1.5 px-2 text-xs font-bold rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Rack / Shelf ස්ථානය
                  </label>
                  <input
                    type="text"
                    value={restockForm.rack}
                    onChange={(e) => setRestockForm({ ...restockForm, rack: e.target.value })}
                    placeholder="Rack A1, Shelf 2..."
                    className="w-full py-1.5 px-2.5 text-xs font-semibold rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    කල් ඉකුත්වීමේ දිනය (Expiry)
                  </label>
                  <input
                    type="date"
                    value={restockForm.expiryDate}
                    onChange={(e) => setRestockForm({ ...restockForm, expiryDate: e.target.value })}
                    className="w-full py-1.5 px-2.5 text-xs font-semibold rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
              </div>

              <div className="pt-2 flex justify-end gap-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowQuickRestockModal(false)}
                  className="px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-400 hover:bg-slate-100 rounded-lg"
                >
                  අවලංගුයි
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 text-xs font-bold bg-rose-600 text-white rounded-lg hover:bg-rose-700 shadow-sm"
                >
                  තොග යාවත්කාලීන කරන්න (Update Stock)
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ================= MODAL: 📷 MOBILE BARCODE SCANNER ================= */}
      {showBarcodeScanner && (
        <BarcodeScannerModal
          onClose={() => setShowBarcodeScanner(false)}
          onScan={(code) => {
            const found = handleBarcodeEntered(code);
            if (found) {
              setShowBarcodeScanner(false);
            } else {
              setSearchQuery(code);
              setShowBarcodeScanner(false);
            }
          }}
        />
      )}

      {/* ================= MODAL: 📦 BATCH SELECTION TABLE ================= */}
      {batchModalLineId && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-xl w-full border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
            <div className="p-4 bg-slate-800 text-white flex items-center justify-between">
              <h3 className="font-bold text-sm flex items-center gap-2">
                <Layers className="w-5 h-5 text-indigo-400" /> සියලුම තොග කාණ්ඩ (Available Batches)
              </h3>
              <button onClick={() => setBatchModalLineId(null)} className="text-white/80 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 max-h-96 overflow-y-auto">
              {(() => {
                const line = cart.find(ci => ci.lineId === batchModalLineId);
                if (!line || !line.availableBatches.length) {
                  return <p className="text-center text-xs text-slate-500 py-4">Batches නොමැත.</p>;
                }

                return (
                  <div className="space-y-2">
                    {line.availableBatches.map(b => (
                      <div
                        key={b.batchNo}
                        onClick={() => {
                          updateCartLineBatch(line.lineId, b.batchNo);
                          setBatchModalLineId(null);
                        }}
                        className={`p-3 rounded-xl border flex items-center justify-between cursor-pointer transition-all ${
                          line.selectedBatch === b.batchNo
                            ? 'border-indigo-600 bg-indigo-50/50 dark:bg-indigo-950/40'
                            : 'border-slate-200 dark:border-slate-800 hover:border-slate-400'
                        }`}
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-slate-900 dark:text-slate-100">{b.batchNo}</span>
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-semibold">
                              {b.source}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-1 flex gap-3">
                            <span>තොගය: <strong>{b.qty}</strong></span>
                            <span>ගැණුම්: Rs. {formatCurrency(b.buyingPrice)}</span>
                            {b.expiryDate && <span className="text-rose-500">Exp: {b.expiryDate}</span>}
                          </div>
                        </div>

                        <div className="text-right">
                          <div className="text-xs font-black text-indigo-600 dark:text-indigo-400">
                            Rs. {formatCurrency(getTierPrice(b, line.selectedTier))}
                          </div>
                          <button className="mt-1 text-[10px] px-2 py-0.5 bg-indigo-600 text-white font-bold rounded">
                            තෝරන්න
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* ================= MODAL: 🖼️ IMAGE FULL VIEW ================= */}
      {popupImage && (
        <div 
          onClick={() => setPopupImage(null)}
          className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-4 cursor-pointer"
        >
          <div className="relative max-w-lg max-h-[80vh] p-2 bg-white dark:bg-slate-900 rounded-2xl shadow-2xl">
            <img src={popupImage} alt="Preview" className="max-w-full max-h-[75vh] object-contain rounded-xl" />
            <button 
              onClick={() => setPopupImage(null)}
              className="absolute top-4 right-4 p-1.5 bg-slate-950/70 text-white rounded-full hover:bg-slate-950"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
      )}

      {/* ================= MODAL: 🖨️ LAST INVOICE SUCCESS & PRINT RECEIPT ================= */}
      {lastInvoice && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-md w-full border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
            <div className="p-4 bg-emerald-600 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CheckCircle className="w-5 h-5" />
                <h3 className="font-bold text-sm">බිල්පත සාර්ථකව නිකුත් විය ({lastInvoice.invoiceNo})</h3>
              </div>
              <button onClick={() => setLastInvoice(null)} className="text-white/80 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 space-y-3 text-xs">
              <div className="text-center py-2 border-b border-slate-200 dark:border-slate-800">
                <h4 className="font-extrabold text-sm text-slate-800 dark:text-slate-100">WEERAKKODI ENTERPRISES</h4>
                <p className="text-[10px] text-slate-500">Invoice: {lastInvoice.invoiceNo} | {new Date(lastInvoice.date).toLocaleString()}</p>
                {lastInvoice.customer && (
                  <p className="text-[11px] font-bold text-indigo-600 mt-1">Customer: {lastInvoice.customer.name}</p>
                )}
              </div>

              <div className="space-y-1 max-h-48 overflow-y-auto">
                {lastInvoice.items.map((it, i) => (
                  <div key={i} className="flex justify-between py-1 border-b border-dashed border-slate-200 dark:border-slate-800">
                    <div>
                      <span className="font-bold">{it.name}</span>
                      <div className="text-[10px] text-slate-400">
                        {it.qty} {it.selectedPackId !== 'BASE_UNIT' ? `[${it.selectedPackName}]` : (it.unit || '')} × Rs. {formatCurrency(it.unitPrice)}
                      </div>
                    </div>
                    <span className="font-bold">Rs. {formatCurrency(it.lineTotal)}</span>
                  </div>
                ))}
              </div>

              <div className="pt-2 space-y-1 font-bold border-t border-slate-200 dark:border-slate-800">
                <div className="flex justify-between text-slate-500">
                  <span>Subtotal:</span>
                  <span>Rs. {formatCurrency(lastInvoice.subTotal)}</span>
                </div>
                {lastInvoice.totalDiscount > 0 && (
                  <div className="flex justify-between text-rose-500">
                    <span>Discount:</span>
                    <span>- Rs. {formatCurrency(lastInvoice.totalDiscount)}</span>
                  </div>
                )}
                <div className="flex justify-between text-sm text-slate-900 dark:text-slate-100">
                  <span>Net Total:</span>
                  <span className="text-indigo-600">Rs. {formatCurrency(lastInvoice.netTotal)}</span>
                </div>
                <div className="flex justify-between text-emerald-600">
                  <span>Paid ({lastInvoice.paymentMethod}):</span>
                  <span>Rs. {formatCurrency(lastInvoice.paidAmount)}</span>
                </div>
                {lastInvoice.balanceDue > 0 && (
                  <div className="flex justify-between text-amber-600">
                    <span>Balance Due (Credit):</span>
                    <span>Rs. {formatCurrency(lastInvoice.balanceDue)}</span>
                  </div>
                )}
              </div>

              <div className="pt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="flex-1 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-bold flex items-center justify-center gap-1.5 shadow"
                >
                  <Printer className="w-4 h-4" /> බිල්පත Print කරන්න
                </button>
                <button
                  type="button"
                  onClick={() => setLastInvoice(null)}
                  className="px-4 py-2 bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 rounded-lg font-bold"
                >
                  වසන්න
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

// ================= COMPONENT: 📷 MOBILE PHONE BARCODE SCANNER MODAL =================
function BarcodeScannerModal({ onClose, onScan }) {
  const [scannerError, setScannerError] = useState(null);
  const [manualCode, setManualCode] = useState('');
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const fileInputRef = useRef(null);

  useEffect(() => {
    let active = true;

    async function startCamera() {
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          throw new Error('Camera access not supported on this browser.');
        }

        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false
        });

        if (!active) {
          stream.getTracks().forEach(t => t.stop());
          return;
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.setAttribute('playsinline', 'true');
          videoRef.current.play();
        }

        // Native BarcodeDetector API Check
        if ('BarcodeDetector' in window) {
          const barcodeDetector = new window.BarcodeDetector({
            formats: ['qr_code', 'ean_13', 'ean_8', 'code_128', 'code_39', 'upc_a', 'upc_e']
          });

          const detectInterval = setInterval(async () => {
            if (!active || !videoRef.current) {
              clearInterval(detectInterval);
              return;
            }
            try {
              if (videoRef.current.readyState === videoRef.current.HAVE_ENOUGH_DATA) {
                const barcodes = await barcodeDetector.detect(videoRef.current);
                if (barcodes.length > 0 && barcodes[0].rawValue) {
                  clearInterval(detectInterval);
                  onScan(barcodes[0].rawValue);
                }
              }
            } catch (_) {}
          }, 400);
        } else {
          // Fallback: Dynamically load ZXing if BarcodeDetector is not native
          if (!window.ZXing) {
            const script = document.createElement('script');
            script.src = 'https://unpkg.com/@zxing/library@0.20.0/umd/index.min.js';
            script.onload = () => {
              if (active && window.ZXing) {
                const codeReader = new window.ZXing.BrowserMultiFormatReader();
                codeReader.decodeFromVideoDevice(null, videoRef.current, (result, err) => {
                  if (result && active) {
                    codeReader.reset();
                    onScan(result.getText());
                  }
                });
              }
            };
            document.body.appendChild(script);
          }
        }
      } catch (err) {
        console.warn('Live camera stream error:', err);
        setScannerError('කැමරාවට ඍජුවම සම්බන්ධ විය නොහැක. පහතින් ඡායාරූපයක් ගන්න හෝ Barcode අංකය ඇතුළත් කරන්න.');
      }
    }

    startCamera();

    return () => {
      active = false;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop());
      }
    };
  }, [onScan]);

  // Decode from file/photo capture fallback
  const handlePhotoCaptured = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      if ('BarcodeDetector' in window) {
        const barcodeDetector = new window.BarcodeDetector({
          formats: ['qr_code', 'ean_13', 'ean_8', 'code_128', 'code_39', 'upc_a', 'upc_e']
        });
        const img = await createImageBitmap(file);
        const barcodes = await barcodeDetector.detect(img);
        if (barcodes.length > 0 && barcodes[0].rawValue) {
          onScan(barcodes[0].rawValue);
          return;
        }
      }

      // If ZXing is loaded
      if (window.ZXing) {
        const codeReader = new window.ZXing.BrowserMultiFormatReader();
        const url = URL.createObjectURL(file);
        const result = await codeReader.decodeFromImageUrl(url);
        if (result) {
          onScan(result.getText());
          return;
        }
      }

      alert('ඡායාරූපයෙන් Barcode එකක් හඳුනා ගැනීමට නොහැකි විය. කරුණාකර අංකය ඇතුළත් කරන්න.');
    } catch (err) {
      alert('Barcode එකක් හඳුනා ගැනීමට නොහැකි විය. කරුණාකර අංකය ඇතුළත් කරන්න.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-sm w-full border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col">
        <div className="p-4 bg-indigo-600 text-white flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Camera className="w-5 h-5" />
            <h3 className="font-bold text-sm">ජංගම Barcode Scanner</h3>
          </div>
          <button onClick={onClose} className="text-white/80 hover:text-white">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 space-y-3 flex flex-col items-center">
          {/* Live Video Viewport */}
          <div className="w-full h-56 bg-black rounded-xl overflow-hidden relative flex items-center justify-center">
            <video ref={videoRef} className="w-full h-full object-cover" />
            <div className="absolute inset-x-8 inset-y-12 border-2 border-indigo-400 border-dashed rounded-lg pointer-events-none animate-pulse"></div>
          </div>

          {scannerError && (
            <p className="text-xs text-rose-500 text-center font-medium">{scannerError}</p>
          )}

          {/* Photo Capture Fallback Button */}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={handlePhotoCaptured}
            className="hidden"
          />
          
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="w-full py-2 px-3 bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 font-bold text-xs rounded-xl border border-indigo-200 dark:border-indigo-800 flex items-center justify-center gap-2 shadow-sm"
          >
            <Camera className="w-4 h-4" /> ඡායාරූපයක් ගෙන ස්කෑන් කරන්න (Photo Scan)
          </button>

          {/* Manual Input Fallback */}
          <div className="w-full pt-2 border-t border-slate-200 dark:border-slate-800">
            <label className="block text-[11px] font-bold text-slate-500 mb-1">හෝ Barcode අංකය ඇතුළත් කරන්න:</label>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && manualCode.trim()) {
                    onScan(manualCode.trim());
                  }
                }}
                placeholder="Barcode අංකය..."
                className="flex-1 py-1.5 px-2.5 text-xs font-bold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              />
              <button
                type="button"
                onClick={() => manualCode.trim() && onScan(manualCode.trim())}
                className="px-3 py-1.5 bg-indigo-600 text-white text-xs font-bold rounded-lg"
              >
                හරි
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}