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

const getCustImg = (c) => c?.profilePicture || c?.photoUrl || DA;

const onImgErr = (e, type = 'a') => {
  e.target.onerror = null;
  e.target.src = DA;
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
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.7));
      };
      image.onerror = (err) => reject(err);
      image.src = readerEvent.target.result;
    };
    reader.onerror = (err) => reject(err);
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
  cash: 'මුදල් (Cash)',
  card: 'කාඩ්පත් (Card)',
  etransfer: 'බැංකු හුවමාරු',
  cheque: 'චෙක්පත් (Cheque)',
  selectBank: 'බැංකු ගිණුම තෝරන්න',
  paymentAmountLabel: 'ගෙවූ මුදල (Paid Amount)',
  fullPay: 'සම්පූර්ණ ගෙවීම',
  balance: 'ඉතිරි / හිඟ ශේෂය (Balance)',
  saveOnly: 'සුරකින්න (Save)',
  savePrint: 'සුරැක මුද්‍රණය (Print)',
  saveDraft: 'කෙටුම්පත (Draft)',
  newCustomer: 'නව පාරිබෝගිකයෙකු ලියාපදිංචි කිරීම',
  pickContact: 'දුරකථනයෙන් තෝරන්න',
  contactsNotSupported: 'Contacts API සහය නොදක්වයි.',
  removePhoto: 'පින්තූරය ඉවත් කරන්න',
  cancel: 'අවලංගුයි',
  createCustomer: 'පාරිබෝගිකයා සුරකින්න',
  customerCreated: '✅ පාරිබෝගිකයා සාර්ථකව සුරැකිණි!',
  itemsSearch: 'භාණ්ඩ නම හෝ Barcode එක scan කරන්න...',
  quickRestock: 'ඉක්මන් තොග මිලදී ගැනීම (Quick Restock)',
  outOfStock: 'තොග නොමැත (Out of Stock)',
  currentStock: 'දැනට ඇති තොගය',
};

export default function POSInvoice() {
  const router = useRouter();
  const { user } = useUserAuth();

  // ─── CORE POS STATES ───
  const [allItems, setAllItems] = useState([]);
  const [allCustomers, setAllCustomers] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [bankAccounts, setBankAccounts] = useState([]);
  const [safeInvoiceItems, setSafeInvoiceItems] = useState([]);

  // Customer Section States
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [customerSearch, setCustomerSearch] = useState('');
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);
  const [activeCustIdx, setActiveCustIdx] = useState(0);

  // Item Search & Scanner States
  const [itemSearch, setItemSearch] = useState('');
  const [showItemDropdown, setShowItemDropdown] = useState(false);
  const [activeItemIdx, setActiveItemIdx] = useState(0);

  // Billing & Totals States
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

  // ─── MODAL STATES ───
  const [showNewCustomerModal, setShowNewCustomerModal] = useState(false);
  const [contactPickerAvailable, setContactPickerAvailable] = useState(false);
  const [popupImage, setPopupImage] = useState(null);
  const [newCustomer, setNewCustomer] = useState({
    name: '',
    phone: '+94',
    address: '',
    creditLimit: 0,
    profilePicture: ''
  });

  // ─── QUICK RESTOCK (PURCHASE) MODAL STATES ───
  const [showQuickRestockModal, setShowQuickRestockModal] = useState(false);
  const [restockItem, setRestockItem] = useState(null);
  const [restockQty, setRestockQty] = useState(10);
  const [restockBuyingPrice, setRestockBuyingPrice] = useState(0);
  const [restockSellingPrice, setRestockSellingPrice] = useState(0);
  const [restockSupplierId, setRestockSupplierId] = useState('');
  const [restockPaymentMethod, setRestockPaymentMethod] = useState('cash');
  const [isRestocking, setIsRestocking] = useState(false);

  // ─── REFS ───
  const customerSearchInputRef = useRef(null);
  const customerSearchContainerRef = useRef(null);
  const itemSearchInputRef = useRef(null);
  const payAmountInputRef = useRef(null);
  const saveBtnRef = useRef(null);
  const printBtnRef = useRef(null);
  const activeCustRef = useRef(null);
  const activeItemRef = useRef(null);
  const photoInputRef = useRef(null);

  const showToast = (msg) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(''), 3500);
  };

  const onFocusSel = (e) => e.target.select();

  // ─── DATA LOADING (DEXIE HARD DISK + FIRESTORE SYNC) ───
  const loadInitialData = useCallback(async () => {
    try {
      await ensureDbOpen();
      const currentUid = user?.uid || 'offline_user';

      // 1. Load Items from Dexie
      if (localDb.items) {
        const diskItems = await localDb.items.toArray();
        setAllItems(diskItems || []);
      }

      // 2. Load Customers from Dexie
      if (localDb.customers) {
        const diskCustomers = await localDb.customers.toArray();
        const userCustomers = diskCustomers.filter(c => !c.uid || c.uid === currentUid || c.uid === 'offline_user');
        setAllCustomers(userCustomers);
      }

      // 3. Load Suppliers
      if (localDb.suppliers) {
        const diskSuppliers = await localDb.suppliers.toArray();
        setSuppliers(diskSuppliers || []);
      }

      // 4. Load Bank Accounts
      if (localDb.bankAccounts) {
        const diskBanks = await localDb.bankAccounts.toArray();
        setBankAccounts(diskBanks || []);
      }

      // 5. Cloud Firestore background sync if online
      if (navigator.onLine && user?.uid) {
        // Sync Items
        const qItems = query(collection(db, 'items'), where('uid', '==', user.uid));
        getDocs(qItems).then(snap => {
          if (!snap.empty) {
            const remoteItems = snap.docs.map(d => ({ ...d.data(), id: d.id, docId: d.id, synced: true }));
            localDb.items.bulkPut(remoteItems);
            setAllItems(remoteItems);
          }
        }).catch(err => console.warn('Cloud items sync warning:', err));

        // Sync Customers
        const qCust = query(collection(db, 'customers'), where('uid', '==', user.uid));
        getDocs(qCust).then(snap => {
          if (!snap.empty) {
            const remoteCust = snap.docs.map(d => ({ ...d.data(), id: d.id, customerId: d.id, synced: 1 }));
            localDb.customers.bulkPut(remoteCust);
            setAllCustomers(remoteCust);
          }
        }).catch(err => console.warn('Cloud customers sync warning:', err));
      }
    } catch (err) {
      console.warn('Initial data load error:', err);
    }
  }, [user]);

  useEffect(() => {
    loadInitialData();
    if (typeof window !== 'undefined' && 'contacts' in navigator && 'ContactsManager' in window) {
      setContactPickerAvailable(true);
    }
  }, [loadInitialData]);

  // ─── KEYBOARD SHORTCUTS ───
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (showNewCustomerModal || showQuickRestockModal) {
        if (e.key === 'Escape') {
          setShowNewCustomerModal(false);
          setShowQuickRestockModal(false);
        }
        return;
      }

      if (e.key === 'F1') {
        e.preventDefault();
        itemSearchInputRef.current?.focus();
      } else if (e.key === 'F2') {
        e.preventDefault();
        if (selectedCustomer) {
          setSelectedCustomer(null);
          setTimeout(() => customerSearchInputRef.current?.focus(), 50);
        } else {
          customerSearchInputRef.current?.focus();
        }
      } else if (e.key === 'F3') {
        e.preventDefault();
        setPaymentMethod('cash');
      } else if (e.key === 'F4') {
        e.preventDefault();
        payAmountInputRef.current?.focus();
      } else if (e.key === 'F5') {
        e.preventDefault();
        setPayAmount(finalNetAmount);
        showToast(`💵 සම්පූර්ණ ගෙවීම: Rs.${fmt(finalNetAmount)}`);
      } else if (e.key === 'F7') {
        e.preventDefault();
        handleSaveInvoice('draft');
      } else if (e.key === 'F8') {
        e.preventDefault();
        handleSaveInvoice('save');
      } else if (e.key === 'F9') {
        e.preventDefault();
        handleSaveInvoice('link');
      } else if (e.key === 'F10') {
        e.preventDefault();
        handleSaveInvoice('print');
      } else if (e.key === 'Escape') {
        setShowCustomerDropdown(false);
        setShowItemDropdown(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  // ─── FILTERED CUSTOMERS & ITEMS ───
  const filteredCustomers = useMemo(() => {
    const s = customerSearch.trim().toLowerCase();
    if (!s) return allCustomers.slice(0, 30);
    return allCustomers.filter(c => 
      (c.name || '').toLowerCase().includes(s) || 
      (c.phone || '').includes(s)
    ).slice(0, 40);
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
  const subTotal = useMemo(() => {
    return safeInvoiceItems.reduce((acc, it) => acc + (R2(it.price) * R2(it.qty)), 0);
  }, [safeInvoiceItems]);

  const totalDiscount = useMemo(() => {
    const itemDisc = safeInvoiceItems.reduce((acc, it) => acc + (R2(it.discountAmount || 0) * R2(it.qty)), 0);
    const billDisc = (subTotal * R2(billDiscountPercent)) / 100;
    return itemDisc + billDisc;
  }, [safeInvoiceItems, subTotal, billDiscountPercent]);

  const finalNetAmount = useMemo(() => {
    return Math.max(0, subTotal - totalDiscount - R2(exchangeAmount));
  }, [subTotal, totalDiscount, exchangeAmount]);

  const balance = useMemo(() => {
    return R2(payAmount) - finalNetAmount;
  }, [payAmount, finalNetAmount]);

  const invoiceProfitVal = useMemo(() => {
    const totalCost = safeInvoiceItems.reduce((acc, it) => acc + (R2(it.cost || it.buyingPrice || 0) * R2(it.qty)), 0);
    return finalNetAmount - totalCost;
  }, [safeInvoiceItems, finalNetAmount]);

  // ─── ADD ITEM TO CART (WITH OUT-OF-STOCK DETECTION) ───
  const handleAddItemToCart = (item) => {
    const currentStock = R2(item.stock ?? item.currentStock ?? 0);
    
    // Check Stock Management
    if (stockManagement && currentStock <= 0) {
      // Trigger Quick Restock Modal
      openQuickRestockModal(item);
      return;
    }

    setSafeInvoiceItems(prev => {
      const existingIdx = prev.findIndex(x => x.itemId === item.id);
      if (existingIdx >= 0) {
        const updated = [...prev];
        const newQty = updated[existingIdx].qty + 1;
        if (stockManagement && newQty > currentStock) {
          showToast(`⚠️ තොග සීමාව ඉක්මවා ඇත! ඉතිරිව ඇත්තේ: ${currentStock}`);
        }
        updated[existingIdx] = {
          ...updated[existingIdx],
          qty: newQty,
          total: newQty * updated[existingIdx].price
        };
        return updated;
      } else {
        const price = R2(item.sellingPriceRetail || item.retailPrice || item.price || 0);
        const cost = R2(item.buyingPrice || item.buyingNetPrice || item.cost || 0);
        return [
          ...prev,
          {
            itemId: item.id,
            name: item.name || item.itemName || 'Item',
            barcode: item.barcode || '',
            price: price,
            cost: cost,
            qty: 1,
            discountAmount: 0,
            total: price,
            maxStock: currentStock
          }
        ];
      }
    });

    setItemSearch('');
    setShowItemDropdown(false);
  };

  const updateCartQty = (idx, qty) => {
    const q = Math.max(1, R2(qty));
    setSafeInvoiceItems(prev => {
      const updated = [...prev];
      const item = updated[idx];
      if (stockManagement && item.maxStock != null && q > item.maxStock) {
        showToast(`⚠️ තොග සීමාව ඉක්මවා ඇත! ඉතිරිව ඇත්තේ: ${item.maxStock}`);
      }
      updated[idx] = { ...item, qty: q, total: q * item.price };
      return updated;
    });
  };

  const removeCartItem = (idx) => {
    setSafeInvoiceItems(prev => prev.filter((_, i) => i !== idx));
  };

  // ─── QUICK RESTOCK (PURCHASE) ENGINE ───
  const openQuickRestockModal = (item) => {
    setRestockItem(item);
    setRestockQty(10);
    setRestockBuyingPrice(R2(item.buyingPrice || item.buyingNetPrice || 0));
    setRestockSellingPrice(R2(item.sellingPriceRetail || item.retailPrice || item.price || 0));
    setRestockSupplierId('');
    setRestockPaymentMethod('cash');
    setShowQuickRestockModal(true);
    setShowItemDropdown(false);
  };

  const handleSaveQuickRestock = async (andAddToCart = true) => {
    if (!restockItem) return;
    const addQty = R2(restockQty);
    if (addQty <= 0) {
      alert('කරුණාකර නිවැරදි තොග ප්‍රමාණයක් ඇතුළත් කරන්න!');
      return;
    }

    setIsRestocking(true);
    try {
      await ensureDbOpen();
      const currentUid = user?.uid || 'offline_user';
      const currentUserEmail = user?.email || 'admin@pos.local';
      const nowIso = new Date().toISOString();
      const purId = `pur_quick_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      const oldStock = R2(restockItem.stock ?? restockItem.currentStock ?? 0);
      const newStock = oldStock + addQty;
      const totalCost = addQty * R2(restockBuyingPrice);

      // 1. UPDATE ITEM LOCALLY IN DEXIE
      const updatedItemFields = {
        stock: newStock,
        currentStock: newStock,
        buyingPrice: R2(restockBuyingPrice),
        buyingNetPrice: R2(restockBuyingPrice),
        sellingPriceRetail: R2(restockSellingPrice),
        retailPrice: R2(restockSellingPrice),
        synced: false,
        updatedAt: nowIso,
      };

      await localDb.items.update(restockItem.id, updatedItemFields);

      // 2. SAVE QUICK PURCHASE RECORD TO DEXIE
      const purchaseDoc = {
        id: purId,
        docId: purId,
        uid: currentUid,
        type: 'purchase',
        date: localISODate(),
        supplierId: restockSupplierId || 'cash_supplier',
        supplierName: suppliers.find(s => s.id === restockSupplierId)?.name || 'Quick Direct Purchase',
        items: [{
          itemId: restockItem.id,
          name: restockItem.name || restockItem.itemName,
          barcode: restockItem.barcode || '',
          qty: addQty,
          buyingPrice: R2(restockBuyingPrice),
          buyingNetPrice: R2(restockBuyingPrice),
          retailPrice: R2(restockSellingPrice),
          totalCost: totalCost
        }],
        totalAmount: totalCost,
        paidAmount: restockPaymentMethod === 'cash' ? totalCost : 0,
        balanceAmount: restockPaymentMethod === 'cash' ? 0 : totalCost,
        paymentMethod: restockPaymentMethod,
        notes: 'POS Quick Restock',
        createdAt: nowIso,
        updatedAt: nowIso,
        createdBy: currentUserEmail,
        synced: false
      };

      if (localDb.purchases) {
        await localDb.purchases.put(purchaseDoc);
      }

      // 3. UPDATE SUPPLIER BALANCE IF CREDIT
      if (restockPaymentMethod === 'credit' && restockSupplierId && localDb.suppliers) {
        const sup = await localDb.suppliers.get(restockSupplierId);
        if (sup) {
          const currentSupBal = R2(sup.currentBalance ?? sup.balance ?? 0);
          await localDb.suppliers.update(sup.id, {
            currentBalance: currentSupBal + totalCost,
            balance: currentSupBal + totalCost,
            synced: false,
            updatedAt: nowIso
          });
        }
      }

      // 4. CLOUD FIRESTORE ASYNC UPDATE
      if (navigator.onLine && currentUid !== 'offline_user') {
        (async () => {
          try {
            const batch = writeBatch(db);
            const itemRef = doc(db, 'items', String(restockItem.id));
            batch.set(itemRef, {
              stock: increment(addQty),
              currentStock: increment(addQty),
              buyingPrice: R2(restockBuyingPrice),
              buyingNetPrice: R2(restockBuyingPrice),
              sellingPriceRetail: R2(restockSellingPrice),
              retailPrice: R2(restockSellingPrice),
              syncedAt: serverTimestamp()
            }, { merge: true });

            const purRef = doc(db, 'purchases', purId);
            batch.set(purRef, {
              ...purchaseDoc,
              synced: true,
              serverCreatedAt: serverTimestamp()
            });

            if (restockPaymentMethod === 'credit' && restockSupplierId) {
              const supRef = doc(db, 'suppliers', String(restockSupplierId));
              batch.set(supRef, {
                currentBalance: increment(totalCost),
                balance: increment(totalCost),
                syncedAt: serverTimestamp()
              }, { merge: true });
            }

            await batch.commit();
            await localDb.items.update(restockItem.id, { synced: true });
            if (localDb.purchases) await localDb.purchases.update(purId, { synced: true });
          } catch (cloudErr) {
            console.warn('Quick restock cloud sync warning:', cloudErr);
          }
        })();
      }

      // 5. UPDATE IN-MEMORY REACT STATES INSTANTLY
      const updatedItem = {
        ...restockItem,
        stock: newStock,
        currentStock: newStock,
        buyingPrice: R2(restockBuyingPrice),
        sellingPriceRetail: R2(restockSellingPrice)
      };

      setAllItems(prev => prev.map(it => it.id === restockItem.id ? updatedItem : it));

      showToast(`📦 තොග සාර්ථකව එකතු විය! නව තොගය: ${newStock}`);
      setShowQuickRestockModal(false);

      if (andAddToCart) {
        handleAddItemToCart(updatedItem);
      }
    } catch (err) {
      alert('තොග එකතු කිරීමේදී දෝෂයක් සිදු විය: ' + err.message);
    } finally {
      setIsRestocking(false);
    }
  };

  // ─── OFFLINE-FIRST CUSTOMER CREATION (DUAL SAVE) ───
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
    if (!('contacts' in navigator && 'ContactsManager' in window)) return;
    try {
      const contacts = await navigator.contacts.select(['name', 'tel'], { multiple: false });
      if (contacts && contacts[0]) {
        const c = contacts[0];
        setNewCustomer(p => ({
          ...p,
          name: c.name?.[0] || p.name,
          phone: c.tel?.[0] || p.phone
        }));
      }
    } catch (e) {
      console.warn('Contact picker cancelled or failed:', e);
    }
  };

  const handlePhotoCapture = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const b64 = await compressImage(file);
      setNewCustomer(p => ({ ...p, profilePicture: b64 }));
    } catch (err) {
      console.warn('Image capture failed:', err);
    }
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
        updatedAt: nowIso,
      };

      // 1. Instant Optimistic UI Update (< 5ms)
      setSelectedCustomer(cd);
      setAllCustomers(prev => [cd, ...prev.filter(c => c.id !== custId)]);
      setShowNewCustomerModal(false);
      setNewCustomer({ name: '', phone: '+94', address: '', creditLimit: 0, profilePicture: '' });
      showToast(t.customerCreated);

      // 2. Save directly to PC Hard Disk (Dexie IndexedDB)
      if (localDb?.customers) {
        await localDb.customers.put(cd);
      }

      // 3. Background Cloud Sync to Firestore
      (async () => {
        try {
          if (user?.uid && navigator.onLine) {
            await setDoc(doc(db, 'customers', custId), {
              ...cd,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp()
            }, { merge: true });

            if (localDb?.customers) {
              await localDb.customers.update(custId, { synced: 1, _synced: true });
            }
          }
        } catch (cloudErr) {
          console.warn('[POSInvoice] Background cloud customer sync deferred:', cloudErr);
        }
      })();
    } catch (err) {
      alert('පාරිබෝගිකයා සුරැකීමේදී දෝෂයක් සිදු විය: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  const openCustomerDetail = (id, e) => {
    if (e) e.stopPropagation();
    router.push(`/customers/view?id=${encodeURIComponent(id)}`);
  };

  // ─── SAVE INVOICE (LOCAL HARD DISK + FIRESTORE) ───
  const handleSaveInvoice = async (mode = 'save') => {
    if (!safeInvoiceItems.length) {
      alert('කරුණාකර අවම වශයෙන් එක් භාණ්ඩයක්වත් බිල්පතට ඇතුළත් කරන්න!');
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
        items: safeInvoiceItems,
        subTotal: subTotal,
        discountTotal: totalDiscount,
        exchangeAmount: R2(exchangeAmount),
        netAmount: finalNetAmount,
        paidAmount: netPay,
        balance: balance,
        paymentMethod: paymentMethod,
        bankAccountId: selectedBankAccountId || '',
        notes: invoiceRemark || '',
        status: isDraft ? 'draft' : 'completed',
        profit: invoiceProfitVal,
        createdAt: nowIso,
        updatedAt: nowIso,
        createdBy: currentUserEmail,
        synced: false
      };

      // 1. SAVE INVOICE TO PC HARD DISK (IndexedDB)
      if (localDb.invoices) {
        await localDb.invoices.put(invoiceData);
      }

      // 2. DEDUCT ITEM STOCKS IN LOCAL DB
      if (!isDraft && stockManagement) {
        for (const item of safeInvoiceItems) {
          const localItem = await localDb.items.get(item.itemId);
          if (localItem) {
            const currentStock = R2(localItem.stock ?? localItem.currentStock ?? 0);
            const newStock = currentStock - R2(item.qty);
            await localDb.items.update(localItem.id, {
              stock: newStock,
              currentStock: newStock,
              updatedAt: nowIso,
              synced: false
            });
          }
        }
      }

      // 3. UPDATE CUSTOMER BALANCE IN LOCAL DB IF CREDIT
      if (!isDraft && selectedCustomer && isPersistedCustomer(selectedCustomer)) {
        if (balance < 0) {
          // Customer has credit / debt
          const debtAmount = Math.abs(balance);
          const currentBal = R2(selectedCustomer.currentBalance ?? selectedCustomer.balance ?? 0);
          const newBal = currentBal + debtAmount;
          await localDb.customers.update(selectedCustomer.id, {
            currentBalance: newBal,
            balance: newBal,
            updatedAt: nowIso,
            synced: 0
          });
        }
      }

      // 4. ASYNC CLOUD SYNC IF ONLINE
      if (navigator.onLine && currentUid !== 'offline_user') {
        (async () => {
          try {
            const batch = writeBatch(db);
            const invRef = doc(db, 'invoices', invId);
            batch.set(invRef, {
              ...invoiceData,
              synced: true,
              serverCreatedAt: serverTimestamp()
            });

            if (!isDraft && stockManagement) {
              for (const item of safeInvoiceItems) {
                const itemRef = doc(db, 'items', String(item.itemId));
                batch.update(itemRef, {
                  stock: increment(-R2(item.qty)),
                  currentStock: increment(-R2(item.qty)),
                  syncedAt: serverTimestamp()
                });
              }
            }

            if (!isDraft && selectedCustomer && isPersistedCustomer(selectedCustomer) && balance < 0) {
              const custRef = doc(db, 'customers', String(selectedCustomer.id));
              batch.update(custRef, {
                currentBalance: increment(Math.abs(balance)),
                balance: increment(Math.abs(balance)),
                syncedAt: serverTimestamp()
              });
            }

            await batch.commit();
            if (localDb.invoices) await localDb.invoices.update(invId, { synced: true });
          } catch (cloudErr) {
            console.warn('Invoice cloud sync deferred:', cloudErr);
          }
        })();
      }

      showToast('✅ බිල්පත සාර්ථකව සුරැකිණි!');

      // Action Handlers
      if (mode === 'print') {
        window.print();
      } else if (mode === 'link' && selectedCustomer?.phone) {
        const cleanPhone = selectedCustomer.phone.replace(/[^0-9]/g, '');
        const shareMsg = encodeURIComponent(`ගරු ${selectedCustomer.name},\nඔබගේ බිල්පත #${invoiceData.invoiceNumber} සාර්ථකව සකස් කරන ලදී.\nමුදල: Rs.${fmt(finalNetAmount)}\nස්තූතියි!`);
        window.open(`https://wa.me/${cleanPhone}?text=${shareMsg}`, '_blank');
      }

      // Reset POS Form
      setSafeInvoiceItems([]);
      setSelectedCustomer(null);
      setPayAmount(0);
      setBillDiscountPercent(0);
      setExchangeAmount(0);
      setInvoiceRemark('');
      setShowRemarkInput(false);
      loadInitialData();
    } catch (err) {
      alert('බිල්පත සුරැකීමේදී දෝෂයක් සිදු විය: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  // Keyboard navigation for customer dropdown
  const handleCustSearchKeyDown = (e) => {
    if (!showCustomerDropdown) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveCustIdx(p => (p + 1) % Math.max(1, filteredCustomers.length));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveCustIdx(p => (p - 1 + filteredCustomers.length) % Math.max(1, filteredCustomers.length));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (filteredCustomers[activeCustIdx]) {
        setSelectedCustomer(filteredCustomers[activeCustIdx]);
        setShowCustomerDropdown(false);
        setCustomerSearch('');
      } else if (customerSearch.trim()) {
        handleShowNewCustomerWithPreFill(customerSearch.trim());
      }
    }
  };

  return (
    <div style={{ maxWidth: 1380, margin: '0 auto', padding: '12px 16px', fontFamily: 'system-ui, -apple-system, sans-serif' }}>
      
      {/* TOAST NOTIFICATION */}
      {toastMsg && (
        <div style={{ position: 'fixed', bottom: 25, right: 25, zIndex: 100000, background: '#0f172a', color: 'white', padding: '12px 24px', borderRadius: 10, boxShadow: '0 10px 25px rgba(0,0,0,0.3)', fontWeight: 'bold', fontSize: 14 }}>
          {toastMsg}
        </div>
      )}

      {/* POS HEADER & STOCK TOGGLE */}
      <div className="no-print" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, background: 'white', padding: '10px 16px', borderRadius: 10, boxShadow: '0 1px 3px rgba(0,0,0,0.08)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <h2 style={{ margin: 0, fontSize: 18, color: '#1e293b' }}>🛒 POS Billing Terminal</h2>
          <span style={{ fontSize: 11, background: '#eff6ff', color: '#2563eb', padding: '3px 8px', borderRadius: 6, fontWeight: 'bold' }}>
            {navigator.onLine ? '🟢 Cloud Online' : '🟠 Offline Mode'}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 'bold', color: '#475569', cursor: 'pointer' }}>
            <input type="checkbox" checked={stockManagement} onChange={e => setStockManagement(e.target.checked)} style={{ cursor: 'pointer' }} />
            තොග පාලනය (Stock On/Off)
          </label>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1.25fr 1fr', gap: 16 }}>
        
        {/* ─── LEFT COLUMN: ITEM SEARCH, CART TABLE ─── */}
        <div>
          {/* Item Search Bar */}
          <div className="no-print" style={{ position: 'relative', marginBottom: 12 }}>
            <div style={{ position: 'relative' }}>
              <input
                ref={itemSearchInputRef}
                value={itemSearch}
                onChange={e => { setItemSearch(e.target.value); setShowItemDropdown(true); setActiveItemIdx(0); }}
                onFocus={() => setShowItemDropdown(true)}
                placeholder={`${t.itemsSearch} [F1]`}
                style={{ width: '100%', padding: 14, paddingRight: 45, borderRadius: 10, border: '2px solid #3b82f6', fontSize: 16, boxSizing: 'border-box', outline: 'none' }}
              />
              <span style={{ position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)', fontSize: 11, color: '#64748b', fontWeight: 800, background: '#f1f5f9', padding: '3px 6px', borderRadius: 4 }}>
                F1
              </span>
            </div>

            {/* Item Dropdown */}
            {showItemDropdown && (
              <div style={{ position: 'absolute', top: '105%', left: 0, right: 0, zIndex: 9000, background: 'white', borderRadius: 10, border: '1px solid #cbd5e1', boxShadow: '0 10px 25px rgba(0,0,0,0.15)', maxHeight: 340, overflowY: 'auto' }}>
                <div style={{ padding: '8px 12px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#64748b', fontWeight: 'bold' }}>
                  <span>📦 {filteredItems.length} Items Found</span>
                  <button onClick={() => setShowItemDropdown(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94a3b8' }}>✕</button>
                </div>

                {filteredItems.map((item, idx) => {
                  const stock = R2(item.stock ?? item.currentStock ?? 0);
                  const isOut = stock <= 0;
                  const price = R2(item.sellingPriceRetail || item.retailPrice || item.price || 0);
                  return (
                    <div
                      key={item.id}
                      onClick={() => handleAddItemToCart(item)}
                      style={{ padding: '10px 14px', borderBottom: '1px solid #f1f5f9', display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', background: idx === activeItemIdx ? '#eff6ff' : 'white' }}
                    >
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 15, color: '#1e293b' }}>{item.name || item.itemName}</div>
                        <div style={{ fontSize: 12, color: '#64748b' }}>
                          Code: {item.itemCode || item.barcode || 'N/A'} | මිල: <b>Rs.{fmt(price)}</b>
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 12, fontWeight: 800, padding: '3px 8px', borderRadius: 6, background: isOut ? '#fef2f2' : '#f0fdf4', color: isOut ? '#dc2626' : '#16a34a' }}>
                          Stock: {stock}
                        </span>
                        {isOut && (
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); openQuickRestockModal(item); }}
                            style={{ background: '#2563eb', color: 'white', border: 'none', padding: '4px 8px', borderRadius: 6, fontSize: 11, fontWeight: 'bold', cursor: 'pointer' }}
                          >
                            ➕ Restock
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Cart Table */}
          <div style={{ background: 'white', borderRadius: 10, padding: 12, boxShadow: '0 1px 3px rgba(0,0,0,0.08)' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13 }}>
              <thead>
                <tr style={{ borderBottom: '2px solid #e2e8f0', color: '#64748b', fontSize: 12 }}>
                  <th style={{ padding: '8px 6px' }}>#</th>
                  <th style={{ padding: '8px 6px' }}>භාණ්ඩය (Item)</th>
                  <th style={{ padding: '8px 6px', textAlign: 'right' }}>මිල</th>
                  <th style={{ padding: '8px 6px', textAlign: 'center' }}>ප්‍රමාණය</th>
                  <th style={{ padding: '8px 6px', textAlign: 'right' }}>එකතුව</th>
                  <th style={{ padding: '8px 6px', textAlign: 'center' }}>ක්‍රියා</th>
                </tr>
              </thead>
              <tbody>
                {!safeInvoiceItems.length ? (
                  <tr>
                    <td colSpan={6} style={{ textAlign: 'center', padding: 40, color: '#94a3b8' }}>
                      🛒 බිල්පත හිස්. කරුණාකර භාණ්ඩයක් තෝරන්න [F1].
                    </td>
                  </tr>
                ) : (
                  safeInvoiceItems.map((it, idx) => (
                    <tr key={it.itemId || idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '10px 6px', color: '#94a3b8' }}>{idx + 1}</td>
                      <td style={{ padding: '10px 6px' }}>
                        <div style={{ fontWeight: 700, color: '#0f172a' }}>{it.name}</div>
                        {it.barcode && <div style={{ fontSize: 11, color: '#64748b' }}>{it.barcode}</div>}
                      </td>
                      <td style={{ padding: '10px 6px', textAlign: 'right', fontWeight: 600 }}>{fmt(it.price)}</td>
                      <td style={{ padding: '10px 6px', textAlign: 'center' }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', border: '1px solid #cbd5e1', borderRadius: 6, overflow: 'hidden' }}>
                          <button onClick={() => updateCartQty(idx, it.qty - 1)} style={{ padding: '2px 8px', border: 'none', background: '#f1f5f9', cursor: 'pointer', fontWeight: 'bold' }}>-</button>
                          <input
                            type="number"
                            value={it.qty}
                            onChange={e => updateCartQty(idx, e.target.value)}
                            onFocus={onFocusSel}
                            style={{ width: 44, textAlign: 'center', border: 'none', fontWeight: 'bold', outline: 'none' }}
                          />
                          <button onClick={() => updateCartQty(idx, it.qty + 1)} style={{ padding: '2px 8px', border: 'none', background: '#f1f5f9', cursor: 'pointer', fontWeight: 'bold' }}>+</button>
                        </div>
                      </td>
                      <td style={{ padding: '10px 6px', textAlign: 'right', fontWeight: 800, color: '#1e40af' }}>{fmt(it.total)}</td>
                      <td style={{ padding: '10px 6px', textAlign: 'center' }}>
                        <button onClick={() => removeCartItem(idx)} style={{ background: 'none', border: 'none', color: '#ef4444', fontSize: 16, cursor: 'pointer' }}>✕</button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* ─── RIGHT COLUMN: CUSTOMER, TOTALS, PAYMENT ─── */}
        <div>
          
          {/* CUSTOMER SECTION WITH CLICK-TO-PROFILE */}
          <div className="no-print" style={{ background: 'white', padding: 12, borderRadius: 10, marginBottom: 15, boxShadow: '0 1px 3px rgba(0,0,0,0.08)' }}>
            <div style={{ fontSize: 14, fontWeight: 'bold', color: '#64748b', marginBottom: 5 }}>
              {t.customer} <span className="kb-shortcut-badge" style={{ fontSize: 10, background: '#e2e8f0', padding: '2px 5px', borderRadius: 4 }}>F2</span>
            </div>

            {selectedCustomer ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <img
                  src={getCustImg(selectedCustomer)}
                  alt=""
                  onError={e => onImgErr(e, 'a')}
                  onClick={() => { const img = getCustImg(selectedCustomer); if (img !== DA) setPopupImage(img); }}
                  style={{ width: 56, height: 56, borderRadius: '50%', objectFit: 'cover', border: '3px solid #3b82f6', cursor: 'pointer', flexShrink: 0 }}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <div
                      onClick={(e) => isPersistedCustomer(selectedCustomer) && openCustomerDetail(selectedCustomer.id, e)}
                      title={isPersistedCustomer(selectedCustomer) ? t.viewCustomerTip : ''}
                      style={{ fontWeight: 'bold', fontSize: 16, color: isPersistedCustomer(selectedCustomer) ? '#2563eb' : '#0f172a', cursor: isPersistedCustomer(selectedCustomer) ? 'pointer' : 'default', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                    >
                      <span>{selectedCustomer.name}</span>
                      {isPersistedCustomer(selectedCustomer) && <span style={{ fontSize: 13 }}>↗</span>}
                    </div>

                    {isPersistedCustomer(selectedCustomer) && (
                      <button
                        type="button"
                        onClick={(e) => openCustomerDetail(selectedCustomer.id, e)}
                        style={{ background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '1px 7px', borderRadius: 4, fontSize: 11, fontWeight: 800, cursor: 'pointer' }}
                      >
                        👤 විස්තර ↗
                      </button>
                    )}
                  </div>
                  {selectedCustomer.phone && <div style={{ fontSize: 13, color: '#64748b' }}>📞 {selectedCustomer.phone}</div>}
                  {selectedCustomer.currentBalance != null && (
                    <div style={{ fontSize: 12, marginTop: 2 }}>
                      {(() => {
                        const st = getBalSt(selectedCustomer.currentBalance);
                        return <span style={{ color: st.color, fontWeight: 'bold' }}>{st.icon} {st.text}</span>;
                      })()}
                    </div>
                  )}
                </div>
                <button
                  onClick={() => setSelectedCustomer(null)}
                  style={{ background: '#fee2e2', color: '#dc2626', border: 'none', padding: '6px 12px', borderRadius: 6, cursor: 'pointer', fontWeight: 'bold', fontSize: 13, flexShrink: 0 }}
                >
                  {t.changeCustomer}
                </button>
              </div>
            ) : (
              <div ref={customerSearchContainerRef} style={{ position: 'relative' }}>
                <div style={{ position: 'relative' }}>
                  <input
                    ref={customerSearchInputRef}
                    placeholder={`${t.searchCustomer} [F2]`}
                    value={customerSearch}
                    onChange={e => { setCustomerSearch(e.target.value); setShowCustomerDropdown(true); setActiveCustIdx(0); }}
                    onFocus={() => setShowCustomerDropdown(true)}
                    onKeyDown={handleCustSearchKeyDown}
                    style={{ width: '100%', padding: 12, paddingRight: 50, borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 15, boxSizing: 'border-box', outline: 'none' }}
                  />
                  <span style={{ position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)', fontSize: 10, color: '#94a3b8', fontWeight: 800, background: '#f1f5f9', padding: '2px 6px', borderRadius: 4 }}>
                    F2
                  </span>
                </div>

                {showCustomerDropdown && (
                  <div style={{ position: 'absolute', top: '105%', left: 0, right: 0, zIndex: 9000, background: 'white', borderRadius: 8, border: '1px solid #cbd5e1', boxShadow: '0 8px 20px rgba(0,0,0,0.12)', maxHeight: 280, overflowY: 'auto' }}>
                    <div style={{ padding: '8px 12px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#64748b', fontWeight: 'bold' }}>
                      <span>👤 {filteredCustomers.length} Customers</span>
                      <button onClick={() => setShowCustomerDropdown(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94a3b8' }}>✕</button>
                    </div>

                    {customerSearch.trim().length > 0 && (
                      <div
                        onClick={() => handleShowNewCustomerWithPreFill(customerSearch)}
                        style={{ padding: '10px 14px', background: '#eff6ff', fontWeight: 'bold', color: '#2563eb', borderBottom: '2px solid #bfdbfe', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
                      >
                        <span>➕</span>
                        <span>&quot;{customerSearch.trim()}&quot; {t.addAsNew}</span>
                      </div>
                    )}

                    {filteredCustomers.map((c, idx) => {
                      const st = getBalSt(c.currentBalance);
                      const isActive = idx === activeCustIdx;
                      return (
                        <div
                          key={c.id}
                          ref={isActive ? activeCustRef : null}
                          onClick={() => { setSelectedCustomer(c); setShowCustomerDropdown(false); setCustomerSearch(''); }}
                          style={{ padding: '10px 14px', borderBottom: '1px solid #f1f5f9', display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', background: isActive ? '#dbeafe' : 'white' }}
                        >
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

          {/* TOTALS & BILLING SECTION */}
          <div style={{ background: 'white', padding: 15, borderRadius: 10, boxShadow: '0 1px 3px rgba(0,0,0,0.08)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, marginBottom: 6 }}>
              <span>{t.grossTotal}</span>
              <b>{subTotal.toFixed(2)}</b>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, marginBottom: 6, color: '#ef4444' }}>
              <span>{t.discount}</span>
              <span>-{totalDiscount.toFixed(2)}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, marginBottom: 8 }}>
              <span>{t.billDiscount} %</span>
              <input
                type="number"
                inputMode="decimal"
                value={billDiscountPercent}
                onChange={e => setBillDiscountPercent(Math.min(100, Math.max(0, R2(e.target.value))))}
                onFocus={onFocusSel}
                style={{ width: 60, textAlign: 'right', border: '1px solid #cbd5e1', borderRadius: 4, padding: '4px 6px' }}
              />
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, marginBottom: 8 }}>
              <span>{t.exchange}</span>
              <input
                type="number"
                inputMode="decimal"
                value={exchangeAmount}
                onChange={e => setExchangeAmount(Math.max(0, R2(e.target.value)))}
                onFocus={onFocusSel}
                style={{ width: 90, textAlign: 'right', border: '1px solid #cbd5e1', borderRadius: 4, padding: '4px 6px' }}
              />
            </div>

            <div className="no-print" style={{ marginBottom: 6, textAlign: 'right' }}>
              <button onClick={() => setShowRemarkInput(!showRemarkInput)} style={{ background: 'none', border: 'none', color: '#3b82f6', cursor: 'pointer', fontSize: 13, fontWeight: 'bold' }}>
                {t.addRemark}
              </button>
            </div>
            {showRemarkInput && (
              <textarea
                placeholder={t.notesPlaceholder}
                value={invoiceRemark}
                onChange={e => setInvoiceRemark(e.target.value)}
                rows={2}
                style={{ width: '100%', border: '2px solid #e2e8f0', padding: 8, borderRadius: 6, marginBottom: 10, boxSizing: 'border-box' }}
              />
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 18, fontWeight: 'bold', borderTop: '1px solid #e2e8f0', paddingTop: 10, marginTop: 5 }}>
              <span>{t.netAmount}</span>
              <span>{finalNetAmount.toFixed(2)}</span>
            </div>

            {showProfit && invoiceProfitVal !== 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, fontWeight: 'bold', marginTop: 6, padding: '6px 8px', borderRadius: 6, background: invoiceProfitVal >= 0 ? '#f0fdf4' : '#fef2f2', color: invoiceProfitVal >= 0 ? '#16a34a' : '#dc2626' }}>
                <span>{invoiceProfitVal >= 0 ? '📈' : '📉'} {t.profit}:</span>
                <span>{invoiceProfitVal >= 0 ? '+' : ''}{fmt(invoiceProfitVal)}</span>
              </div>
            )}

            {/* Payment Options */}
            <div className="no-print" style={{ marginTop: 15 }}>
              <div style={{ display: 'flex', gap: 5, marginBottom: 10 }}>
                {['cash', 'card', 'etransfer', 'cheque'].map((pm, idx) => (
                  <button
                    key={pm}
                    onClick={() => setPaymentMethod(pm)}
                    style={{ flex: 1, padding: 8, fontSize: 12, fontWeight: 'bold', borderRadius: 4, border: paymentMethod === pm ? '2px solid #3b82f6' : '1px solid #e2e8f0', background: paymentMethod === pm ? '#eff6ff' : 'white', color: paymentMethod === pm ? '#3b82f6' : '#64748b', cursor: 'pointer' }}
                  >
                    {pm === 'etransfer' ? t.eTransfer : t[pm]} {idx === 0 && <span style={{ fontSize: 9, opacity: 0.8 }}>[F3]</span>}
                  </button>
                ))}
              </div>

              {paymentMethod === 'etransfer' && bankAccounts.length > 0 && (
                <select
                  value={selectedBankAccountId}
                  onChange={e => setSelectedBankAccountId(e.target.value)}
                  style={{ width: '100%', padding: 10, border: '2px solid #3b82f6', borderRadius: 8, marginBottom: 10, boxSizing: 'border-box' }}
                >
                  <option value="">-- {t.selectBank} --</option>
                  {bankAccounts.map(a => <option key={a.id} value={a.id}>🏦 {a.bankName} | {a.accountName}</option>)}
                </select>
              )}

              <div style={{ position: 'relative' }}>
                <input
                  ref={payAmountInputRef}
                  type="number"
                  inputMode="decimal"
                  value={payAmount}
                  onChange={e => setPayAmount(R2(e.target.value))}
                  onFocus={onFocusSel}
                  placeholder={`${t.paymentAmountLabel} [F4]`}
                  style={{ width: '100%', padding: 14, paddingRight: 90, borderRadius: 8, border: '2px solid #3b82f6', fontSize: 20, fontWeight: 'bold', boxSizing: 'border-box', outline: 'none' }}
                />
                <div style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', display: 'flex', gap: 4 }}>
                  <button
                    onClick={() => { setPayAmount(finalNetAmount); showToast(`💵 ${t.fullPay}: Rs.${fmt(finalNetAmount)}`); }}
                    tabIndex={-1}
                    style={{ fontSize: 10, color: '#16a34a', fontWeight: 800, background: '#f0fdf4', padding: '4px 8px', borderRadius: 4, border: '1px solid #bbf7d0', cursor: 'pointer' }}
                  >
                    F5 {t.fullPay}
                  </button>
                </div>
              </div>
            </div>

            {/* Balance Display */}
            <div style={{ marginTop: 10, padding: 12, background: balance >= 0 ? '#f0fdf4' : '#fef2f2', borderRadius: 8, textAlign: 'center' }}>
              <div style={{ fontSize: 13, color: '#64748b' }}>{t.balance}</div>
              <div style={{ fontSize: 22, fontWeight: 'bold', color: balance >= 0 ? '#16a34a' : '#dc2626' }}>
                {balance >= 0 ? `+ Rs. ${balance.toFixed(2)}` : `- Rs. ${Math.abs(balance).toFixed(2)} (ණය)`}
              </div>
            </div>

            {/* Save Buttons */}
            <div className="no-print" style={{ marginTop: 15, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <button
                ref={saveBtnRef}
                onClick={() => handleSaveInvoice('save')}
                disabled={saving || !safeInvoiceItems.length}
                style={{ padding: 14, background: !safeInvoiceItems.length ? '#ccc' : '#3b82f6', color: 'white', border: 'none', borderRadius: 8, fontSize: 15, fontWeight: 'bold', cursor: 'pointer' }}
              >
                💾 {t.saveOnly} <span style={{ fontSize: 10, opacity: 0.8 }}>[F8]</span>
              </button>
              <button
                ref={printBtnRef}
                onClick={() => handleSaveInvoice('print')}
                disabled={saving || !safeInvoiceItems.length}
                style={{ padding: 14, background: !safeInvoiceItems.length ? '#ccc' : '#16a34a', color: 'white', border: 'none', borderRadius: 8, fontSize: 15, fontWeight: 'bold', cursor: 'pointer' }}
              >
                🖨️ {t.savePrint} <span style={{ fontSize: 10, opacity: 0.8 }}>[F10]</span>
              </button>
              <button
                onClick={() => handleSaveInvoice('link')}
                disabled={saving || !safeInvoiceItems.length}
                style={{ padding: 14, background: !safeInvoiceItems.length ? '#ccc' : '#059669', color: 'white', border: 'none', borderRadius: 8, fontSize: 15, fontWeight: 'bold', cursor: 'pointer' }}
              >
                🔗 WhatsApp <span style={{ fontSize: 10, opacity: 0.8 }}>[F9]</span>
              </button>
              <button
                onClick={() => handleSaveInvoice('draft')}
                disabled={saving || !safeInvoiceItems.length}
                style={{ padding: 14, background: '#f59e0b', color: 'white', border: 'none', borderRadius: 8, fontSize: 15, fontWeight: 'bold', cursor: 'pointer' }}
              >
                📝 {t.saveDraft} <span style={{ fontSize: 10, opacity: 0.8 }}>[F7]</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* ─── MODAL 1: NEW CUSTOMER CREATION (DUAL SAVE) ─── */}
      {showNewCustomerModal && (
        <div className="no-print" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 10002, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
          <div style={{ background: 'white', padding: 20, borderRadius: 16, width: '100%', maxWidth: 380, maxHeight: '90vh', overflowY: 'auto' }}>
            <h3 style={{ margin: '0 0 16px', textAlign: 'center' }}>➕ {t.newCustomer}</h3>

            {contactPickerAvailable && (
              <button
                onClick={handlePickContact}
                style={{ width: '100%', padding: 12, marginBottom: 16, background: '#3b82f6', color: 'white', border: 'none', borderRadius: 10, fontSize: 15, fontWeight: 'bold', cursor: 'pointer' }}
              >
                📱 {t.pickContact}
              </button>
            )}

            <div style={{ textAlign: 'center', marginBottom: 16 }}>
              <div style={{ position: 'relative', display: 'inline-block' }}>
                <img src={newCustomer.profilePicture || DA} alt="" onError={e => onImgErr(e, 'a')} style={{ width: 80, height: 80, borderRadius: '50%', objectFit: 'cover', border: '3px solid #3b82f6' }} />
                <button
                  type="button"
                  onClick={() => photoInputRef.current?.click()}
                  style={{ position: 'absolute', bottom: -2, right: -2, width: 30, height: 30, borderRadius: '50%', background: '#3b82f6', color: 'white', border: '2px solid white', cursor: 'pointer' }}
                >
                  📷
                </button>
              </div>
              <input ref={photoInputRef} type="file" accept="image/*" capture="environment" onChange={handlePhotoCapture} style={{ display: 'none' }} />
            </div>

            <input
              value={newCustomer.name}
              onChange={e => setNewCustomer(p => ({ ...p, name: e.target.value }))}
              placeholder={`${t.customer} *`}
              style={{ width: '100%', padding: 12, marginBottom: 10, border: '1px solid #cbd5e1', borderRadius: 8, boxSizing: 'border-box' }}
            />
            <input
              value={newCustomer.phone}
              onChange={e => setNewCustomer(p => ({ ...p, phone: e.target.value }))}
              placeholder="Phone *"
              style={{ width: '100%', padding: 12, marginBottom: 10, border: '1px solid #cbd5e1', borderRadius: 8, boxSizing: 'border-box' }}
            />
            <input
              value={newCustomer.address}
              onChange={e => setNewCustomer(p => ({ ...p, address: e.target.value }))}
              placeholder="Address"
              style={{ width: '100%', padding: 12, marginBottom: 16, border: '1px solid #cbd5e1', borderRadius: 8, boxSizing: 'border-box' }}
            />

            <div style={{ display: 'flex', gap: 10 }}>
              <button
                type="button"
                onClick={() => { setShowNewCustomerModal(false); setNewCustomer({ name: '', phone: '+94', address: '', creditLimit: 0, profilePicture: '' }); }}
                style={{ flex: 1, padding: 14, background: '#f1f5f9', border: 'none', borderRadius: 10, cursor: 'pointer', fontWeight: 'bold', color: '#64748b' }}
              >
                {t.cancel}
              </button>
              <button
                type="button"
                onClick={handleCreateCustomer}
                disabled={saving}
                style={{ flex: 1, padding: 14, background: '#3b82f6', color: 'white', border: 'none', borderRadius: 10, cursor: 'pointer', fontWeight: 'bold' }}
              >
                {saving ? '⏳' : t.createCustomer}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── MODAL 2: QUICK RESTOCK (PURCHASE) MODAL ─── */}
      {showQuickRestockModal && restockItem && (
        <div className="no-print" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 10003, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
          <div style={{ background: 'white', padding: 22, borderRadius: 16, width: '100%', maxWidth: 440, maxHeight: '92vh', overflowY: 'auto' }}>
            <h3 style={{ margin: '0 0 10px', color: '#1e293b' }}>📦 {t.quickRestock}</h3>
            
            <div style={{ background: '#f8fafc', padding: 12, borderRadius: 8, marginBottom: 15, border: '1px solid #e2e8f0' }}>
              <div style={{ fontWeight: 'bold', fontSize: 16 }}>{restockItem.name || restockItem.itemName}</div>
              <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>
                කේතය: {restockItem.barcode || restockItem.itemCode || 'N/A'} | {t.currentStock}: <b style={{ color: '#dc2626' }}>{restockItem.stock || 0}</b>
              </div>
            </div>

            <div style={{ marginBottom: 12 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 'bold', marginBottom: 4 }}>මිලදී ගන්නා ප්‍රමාණය (Add Qty) *</label>
              <input
                type="number"
                value={restockQty}
                onChange={e => setRestockQty(e.target.value)}
                onFocus={onFocusSel}
                style={{ width: '100%', padding: 12, borderRadius: 8, border: '2px solid #3b82f6', fontSize: 18, fontWeight: 'bold', boxSizing: 'border-box' }}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 12 }}>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 'bold', marginBottom: 4 }}>ගැනුම් මිල (Cost)</label>
                <input
                  type="number"
                  value={restockBuyingPrice}
                  onChange={e => setRestockBuyingPrice(e.target.value)}
                  onFocus={onFocusSel}
                  style={{ width: '100%', padding: 10, borderRadius: 8, border: '1px solid #cbd5e1', boxSizing: 'border-box', fontWeight: 'bold' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 'bold', marginBottom: 4 }}>විකුණුම් මිල (Retail)</label>
                <input
                  type="number"
                  value={restockSellingPrice}
                  onChange={e => setRestockSellingPrice(e.target.value)}
                  onFocus={onFocusSel}
                  style={{ width: '100%', padding: 10, borderRadius: 8, border: '1px solid #cbd5e1', boxSizing: 'border-box', fontWeight: 'bold' }}
                />
              </div>
            </div>

            <div style={{ marginBottom: 12 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 'bold', marginBottom: 4 }}>සැපයුම්කරු (Supplier)</label>
              <select
                value={restockSupplierId}
                onChange={e => setRestockSupplierId(e.target.value)}
                style={{ width: '100%', padding: 10, borderRadius: 8, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
              >
                <option value="">-- ක්ෂණික මිලදී ගැනීම (Cash Supplier) --</option>
                {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>

            <div style={{ marginBottom: 16 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 'bold', marginBottom: 4 }}>ගෙවීම් ක්‍රමය</label>
              <div style={{ display: 'flex', gap: 10 }}>
                <button
                  type="button"
                  onClick={() => setRestockPaymentMethod('cash')}
                  style={{ flex: 1, padding: 8, borderRadius: 6, border: restockPaymentMethod === 'cash' ? '2px solid #16a34a' : '1px solid #cbd5e1', background: restockPaymentMethod === 'cash' ? '#f0fdf4' : 'white', fontWeight: 'bold', cursor: 'pointer' }}
                >
                  💵 Cash
                </button>
                <button
                  type="button"
                  onClick={() => setRestockPaymentMethod('credit')}
                  style={{ flex: 1, padding: 8, borderRadius: 6, border: restockPaymentMethod === 'credit' ? '2px solid #dc2626' : '1px solid #cbd5e1', background: restockPaymentMethod === 'credit' ? '#fef2f2' : 'white', fontWeight: 'bold', cursor: 'pointer' }}
                >
                  🔴 Credit (ණයට)
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 10 }}>
              <button
                type="button"
                onClick={() => setShowQuickRestockModal(false)}
                style={{ flex: 1, padding: 12, background: '#f1f5f9', border: 'none', borderRadius: 8, cursor: 'pointer', fontWeight: 'bold', color: '#64748b' }}
              >
                අවලංගුයි
              </button>
              <button
                type="button"
                onClick={() => handleSaveQuickRestock(true)}
                disabled={isRestocking}
                style={{ flex: 2, padding: 12, background: '#16a34a', color: 'white', border: 'none', borderRadius: 8, cursor: 'pointer', fontWeight: 'bold' }}
              >
                {isRestocking ? '⏳ සුරැකෙමින්...' : '➕ මිලදී ගෙන Bill එකට එක්කරන්න'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── POPUP IMAGE MODAL ─── */}
      {popupImage && (
        <div onClick={() => setPopupImage(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 10005, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
          <img src={popupImage} alt="" style={{ maxWidth: '90%', maxHeight: '80vh', borderRadius: 10 }} />
        </div>
      )}
    </div>
  );
}