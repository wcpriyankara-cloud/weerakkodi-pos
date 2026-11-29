'use client';

// app/(dashboard)/customers/[id]/CustomerDetailClient.jsx
// v4 — Editable Customer + Loan/Invoice/Return History + Quick Bill via InvoiceOutputManager
// ✅ Strict UID isolation (logged-in user only)
// ✅ Offline-First Dexie (PC Hard Disk) + Firebase Dual Save
// ✅ Instant Print <0.05s via InvoiceOutputManager, non-blocking background sync
// ✅ Uses @/context/UserContext (NOT UserAuthContext)

import React, {
  useState, useEffect, useRef, useCallback, useMemo, memo
} from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useUserAuth } from '@/context/UserContext';
import InvoiceOutputManager from '@/components/InvoiceOutputManager';

import { db as cloudDb } from '@/lib/firebase';
import {
  doc, collection, query, where, orderBy, getDocs, setDoc,
  serverTimestamp, updateDoc, deleteDoc,
  Timestamp, onSnapshot
} from 'firebase/firestore';

import * as LocalDbModule from '@/lib/localDb';
const localDb = LocalDbModule.localDb || LocalDbModule.default;
const ensureDbOpen = LocalDbModule.ensureDbOpen || (async () => localDb);

/* ══════════════════════════════════════════════════════════════
   UTILITIES
══════════════════════════════════════════════════════════════ */
const nn  = v => parseFloat(v) || 0;
const fmt = v => nn(v).toLocaleString('en-US', {
  minimumFractionDigits: 2, maximumFractionDigits: 2
});
const formatCurrency = v => `Rs. ${fmt(v)}`;

const PAYMENT_METHODS = [
  { value: 'cash',   icon: '💵', si: 'මුදල්',      en: 'Cash' },
  { value: 'bank',   icon: '🏦', si: 'බැංකු මාරු', en: 'Bank Transfer' },
  { value: 'cheque', icon: '📝', si: 'චෙක්පත',    en: 'Cheque' },
];

const pad2 = (n) => String(n).padStart(2, '0');
const nowHHMM24 = () => { const d = new Date(); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

const validateAmount = v => {
  const n = parseFloat(v);
  if (isNaN(n) || n <= 0) return 'වලංගු මුදලක් ඇතුළු කරන්න';
  if (n > 10000000) return 'ඉතා විශාල මුදලකි';
  return null;
};

const formatPhoneWithCode = phone => {
  if (!phone) return '+94';
  let c = String(phone).replace(/\s+/g, '').replace(/-/g, '');
  if (c.startsWith('+94')) return c;
  if (c.startsWith('94') && c.length >= 11) return '+' + c;
  if (c.startsWith('0')) return '+94' + c.substring(1);
  return '+94' + c;
};

const handlePhoneInput = value => {
  if (!value) return '';
  value = String(value);
  if (!value.startsWith('+94')) {
    const d = value.replace(/[^0-9]/g, '');
    if (d.startsWith('94')) return '+' + d;
    if (d.startsWith('0')) return '+94' + d.substring(1);
    if (!d) return '';
    return '+94' + d;
  }
  return value;
};

const extractValidTimestamp = (data, fallbackDate) => {
  if (!data) return Date.now();
  if (data.timestamp && typeof data.timestamp === 'number') return data.timestamp;
  if (data.createdAt?.toDate) { try { return data.createdAt.toDate().getTime(); } catch {} }
  if (data.timestamp?.toDate) { try { return data.timestamp.toDate().getTime(); } catch {} }
  if (fallbackDate) { const p = new Date(fallbackDate + 'T00:00:00').getTime(); if (!isNaN(p)) return p; }
  return Date.now();
};

const getAccurateTime = (savedTime, tsMs) => {
  if (savedTime && savedTime !== '-' && String(savedTime).includes(':')) return savedTime;
  try {
    return new Date(tsMs).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
  } catch { return '-'; }
};

const safeTableArray = async (table) => {
  if (!table) return [];
  try { return await table.toArray(); } catch { return []; }
};

/* ─── TRANSLATIONS ───────────────────────────────────────── */
const translations = {
  si: {
    title: 'පාරිභෝගික විස්තර', balance: 'වත්මන් ශේෂය', addCredit: 'ණය එකතු කරන්න',
    getPayment: 'මුදල් ලබාගන්න', transactionHistory: 'ගනුදෙනු ඉතිහාසය',
    date: 'දිනය / වේලාව', description: 'විස්තරය', credit: 'ණය (Credit)',
    payment: 'ගෙවීම (Payment)', runningBalance: 'ශේෂය', save: 'සුරකින්න',
    cancel: 'අවලංගු', amount: 'මුදල', note: 'සටහන', loading: 'පූරණය වෙමින්...',
    uploadReceipt: 'රිසිට් (Optional)', viewReport: 'වාර්තාව', remind: 'මතක් කරන්න',
    editCustomer: '✏️ සංශෝධනය', deleteCustomer: '🗑️ මකන්න', editTitle: 'පාරිභෝගිකයා සංශෝධනය',
    customerName: 'නම *', phone: 'දුරකථනය *', address: 'ලිපිනය',
    customerEmail: 'Email', customerNIC: 'NIC / හැඳුනුම්පත්', customerNotes: 'සටහන්',
    updateSuccess: '✅ යාවත්කාලීන විය!', deleteConfirm: 'මෙම පාරිභෝගිකයා මකා දමන්නද?',
    editTxn: 'ගනුදෙනුව සංස්කරණය', deleteTxn: 'මකන්න',
    confirmDeleteTxn: 'ගනුදෙනුව මකා දැමීමට?', updateTxn: 'යාවත්කාලීන',
    totalCredits: 'මුළු ණය', totalPayments: 'මුළු ගෙවීම්',
    paymentMethod: 'ගෙවීම් ක්‍රමය', bankAccount: 'බැංකු ගිණුම',
    selectBankAccount: 'බැංකු ගිණුම තෝරන්න *', noBankAccounts: 'බැංකු ගිණුම් නොමැත.',
    addCreditTitle: '➕ ණය එකතු කිරීම', receivePaymentTitle: '💰 මුදල් ලබාගැනීම',
    creditDescription: 'ණය විස්තරය', paymentDescription: 'ගෙවීම් විස්තරය',
    creditAmount: 'ණය මුදල', paymentAmount: 'ලැබෙන මුදල', saveCredit: '➕ ණය එකතු කරන්න',
    savePayment: '💰 ලබාගන්න', processing: 'සකසමින්...',
    cash: '💵 මුදල්', bank: '🏦 බැංකු', cheque: '📝 චෙක්',
    creditAdded: '✅ ණය සාර්ථකව එකතු විය!', paymentReceived: '✅ මුදල් ලැබීම සාර්ථකයි!',
    loginRequired: 'Login අවශ්‍යයි', loginPrompt: 'මෙම පිටුව බැලීමට පළමුව Login වන්න.',
    loginBtn: 'Login පිටුවට යන්න', accessDenied: '⛔ ප්‍රවේශය ප්‍රතික්ෂේපයි',
    accessDeniedMsg: 'මෙම පාරිභෝගිකයා ඔබගේ ගිණුමට අයත් නොවේ.', backToCustomers: '← ආපසු',
    noTransactions: 'ගනුදෙනු නොමැත',
    tabTxns: '📋 ගනුදෙනු', tabLoans: '💰 ණය ඉතිහාසය', tabInvoices: '🧾 බිල්පත්', tabReturns: '↩️ Returns',
    noLoans: 'ණය වාර්තා නොමැත', noInvoices: 'බිල්පත් නොමැත', noReturns: 'Return වාර්තා නොමැත',
    newBill: '🧾 New Bill', quickBillTitle: '🧾 ක්ෂණික බිල්පත් නිකුත් කිරීම',
    searchPlaceholder: 'භාණ්ඩය සොයන්න (නම / කේතය)...', cartEmpty: 'භාණ්ඩ තෝරා නැත',
    cartTotal: 'එකතුව', discount: 'වට්ටම', netTotal: 'ශුද්ධ එකතුව', paidAmount: 'ලැබෙන මුදල',
    outstandingLabel: 'ඉතිරි ණය', issueAndPrint: '🧾 බිල හදලා Print කරන්න',
    fullPaidBtn: 'සම්පූර්ණ ගෙවීම', creditBtn: 'සම්පූර්ණ ණය (0)',
    printBill: '🖨️ Print', invoiceNo: 'බිල් අංකය', status: 'තත්ත්වය',
    paid: 'ගෙවූ', balanceDue: 'ඉතිරි', call: '📞 Call', whatsapp: '💬 WhatsApp',
    saveChanges: '💾 වෙනස්කම් සුරකින්න', requiredField: 'අනිවාර්යයි',
    billIssued: '✅ බිල සාර්ථකව නිකුත් විය!', loanStatusPending: '⏳ ඉතිරි', loanStatusPaid: '✅ ගෙවා අවසන්',
    totalInvoices: 'මුළු බිල්පත්', totalOutstanding: 'මුළු ඉතිරි ණය', totalReturns: 'මුළු Returns',
    qty: 'ප්‍රමාණය', price: 'මිල', remove: '✕', selectItems: 'භාණ්ඩ තෝරන්න', cart: '🛒 කරත්තය'
  },
  en: {
    title: 'Customer Details', balance: 'Current Balance', addCredit: 'Add Credit',
    getPayment: 'Get Payment', transactionHistory: 'Transaction History',
    date: 'Date / Time', description: 'Description', credit: 'Credit',
    payment: 'Payment', runningBalance: 'Balance', save: 'Save', cancel: 'Cancel',
    amount: 'Amount', note: 'Note', loading: 'Loading...',
    uploadReceipt: 'Upload Receipt (Optional)', viewReport: 'View Report',
    remind: 'Remind', editCustomer: '✏️ Edit', deleteCustomer: '🗑️ Delete',
    editTitle: 'Edit Customer', customerName: 'Name *', phone: 'Phone *', address: 'Address',
    customerEmail: 'Email', customerNIC: 'NIC', customerNotes: 'Notes',
    updateSuccess: '✅ Updated!', deleteConfirm: 'Delete this customer?',
    editTxn: 'Edit Transaction', deleteTxn: 'Delete', confirmDeleteTxn: 'Delete this transaction?',
    updateTxn: 'Update', totalCredits: 'Total Credits', totalPayments: 'Total Payments',
    paymentMethod: 'Payment Method', bankAccount: 'Bank Account',
    selectBankAccount: 'Select Bank Account *', noBankAccounts: 'No bank accounts.',
    addCreditTitle: '➕ Add Credit Entry', receivePaymentTitle: '💰 Receive Payment',
    creditDescription: 'Credit Description', paymentDescription: 'Payment Description',
    creditAmount: 'Credit Amount', paymentAmount: 'Payment Amount',
    saveCredit: '➕ Add Credit', savePayment: '💰 Receive', processing: 'Processing...',
    cash: 'Cash', bank: 'Bank Transfer', cheque: 'Cheque',
    creditAdded: 'Credit added successfully!', paymentReceived: 'Payment received successfully!',
    loginRequired: 'Login Required', loginPrompt: 'Please login to view this page.',
    loginBtn: 'Go to Login', accessDenied: '⛔ Access Denied',
    accessDeniedMsg: 'This customer does not belong to your account.', backToCustomers: '← Back',
    noTransactions: 'No transactions',
    tabTxns: '📋 Transactions', tabLoans: '💰 Loans', tabInvoices: '🧾 Invoices', tabReturns: '↩️ Returns',
    noLoans: 'No loans', noInvoices: 'No invoices', noReturns: 'No returns',
    newBill: '🧾 New Bill', quickBillTitle: '🧾 Quick Bill Issue',
    searchPlaceholder: 'Search item (name / code)...', cartEmpty: 'No items selected',
    cartTotal: 'Total', discount: 'Discount', netTotal: 'Net Total', paidAmount: 'Paid Amount',
    outstandingLabel: 'Outstanding', issueAndPrint: '🧾 Issue & Print Bill',
    fullPaidBtn: 'Full Paid', creditBtn: 'Full Credit (0)',
    printBill: '🖨️ Print', invoiceNo: 'Invoice No', status: 'Status',
    paid: 'Paid', balanceDue: 'Due', call: '📞 Call', whatsapp: '💬 WhatsApp',
    saveChanges: '💾 Save Changes', requiredField: 'Required',
    billIssued: '✅ Bill issued successfully!', loanStatusPending: '⏳ Pending', loanStatusPaid: '✅ Paid',
    totalInvoices: 'Total Invoices', totalOutstanding: 'Total Outstanding', totalReturns: 'Total Returns',
    qty: 'Qty', price: 'Price', remove: '✕', selectItems: 'Select Items', cart: '🛒 Cart'
  }
};

/* ─── HOOKS ──────────────────────────────────────────────── */
function useToast() {
  const [toast, setToast] = useState(null);
  const timerRef = useRef(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; if (timerRef.current) clearTimeout(timerRef.current); };
  }, []);
  const showToast = useCallback((msg, type = 'success') => {
    if (!mountedRef.current) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    setToast({ msg, type });
    timerRef.current = setTimeout(() => { if (mountedRef.current) setToast(null); }, 3500);
  }, []);
  return { toast, showToast };
}

function useBankAccounts(uid) {
  const [bankAccounts, setBankAccounts] = useState([]);
  const [bankLoading, setBankLoading] = useState(true);
  useEffect(() => {
    if (!uid || !cloudDb) {
      setBankLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        // Try user-scoped sub-collection first, then root collection with uid filter
        let accounts = [];
        try {
          const snap = await getDocs(query(collection(cloudDb, `users/${uid}/bankAccounts`), orderBy('createdAt', 'desc')));
          accounts = snap.docs.map(d => ({ id: d.id, ...d.data(), currentBalance: nn(d.data().currentBalance) }));
        } catch {}
        if (!accounts.length) {
          try {
            const snap2 = await getDocs(query(collection(cloudDb, 'bankAccounts'), where('uid', '==', uid)));
            accounts = snap2.docs.map(d => ({ id: d.id, ...d.data(), currentBalance: nn(d.data().currentBalance) }));
          } catch {}
        }
        // Local fallback
        if (!accounts.length && localDb?.bankAccounts) {
          const localAll = await safeTableArray(localDb.bankAccounts);
          accounts = localAll.filter(a => String(a.uid || a.userId || '').trim() === String(uid).trim());
        }
        if (!cancelled) setBankAccounts(accounts.filter(a => a.isActive !== false));
      } catch (e) { console.warn('Bank accounts fetch:', e.message); }
      finally { if (!cancelled) setBankLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [uid]);
  return { bankAccounts, bankLoading };
}

/* ─── TOAST COMPONENT ────────────────────────────────────── */
const Toast = memo(function Toast({ toast }) {
  if (!toast) return null;
  return (
    <div role="alert" style={{
      position: 'fixed', top: 20, right: 20, zIndex: 9999,
      padding: '14px 24px', borderRadius: 12, color: 'white',
      fontWeight: 700, fontSize: 14, maxWidth: 340,
      boxShadow: '0 8px 24px rgba(0,0,0,0.15)',
      background: toast.type === 'success'
        ? 'linear-gradient(135deg,#10b981,#059669)'
        : 'linear-gradient(135deg,#ef4444,#dc2626)',
      animation: 'slideIn 0.3s ease'
    }}>
      {toast.msg}
    </div>
  );
});

/* ─── TRANSACTION MODAL (Credit / Payment) ───────────────── */
const TransactionModal = memo(function TransactionModal({
  show, type, customer, onClose, onConfirm,
  isProcessing, bankAccounts, bankLoading, t, lang
}) {
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(new Date().toISOString().split('T')[0]);
  const [method, setMethod] = useState('cash');
  const [bankId, setBankId] = useState('');
  const [amountErr, setAmountErr] = useState('');
  const [bankErr, setBankErr] = useState('');
  const isCredit = type === 'credit';
  const isBank = method === 'bank';

  useEffect(() => {
    if (show) {
      setAmount(''); setNote(''); setDate(new Date().toISOString().split('T')[0]);
      setMethod('cash'); setBankId(''); setAmountErr(''); setBankErr('');
    }
  }, [show]);

  useEffect(() => {
    if (isBank && bankAccounts.length > 0 && !bankId) setBankId(bankAccounts[0].id);
  }, [isBank, bankAccounts, bankId]);

  const selectedBank = isBank ? bankAccounts.find(a => a.id === bankId) : null;
  const amt = nn(amount);

  const handleConfirm = () => {
    const err = validateAmount(amount);
    if (err) { setAmountErr(err); return; }
    if (isBank && !bankId) { setBankErr(t.selectBankAccount); return; }
    onConfirm({
      type, amount: amt, note, date, method,
      bankAccountId: isBank ? bankId : null,
      bankAccountName: selectedBank ? `${selectedBank.bankName || ''} - ${selectedBank.accountName || selectedBank.accountNo || ''}` : null,
    });
  };

  if (!show || !customer) return null;
  const headerColor = isCredit ? '#dc2626' : '#16a34a';

  return (
    <div style={styles.modalOverlay} onClick={isProcessing ? undefined : onClose}>
      <div style={{ ...styles.modal, maxWidth: 500, padding: 0, maxHeight: '90vh', overflowY: 'auto' }} onClick={e => e.stopPropagation()}>
        <div style={{ padding: '16px 20px', background: headerColor, color: 'white', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderRadius: '16px 16px 0 0', position: 'sticky', top: 0, zIndex: 1 }}>
          <h3 style={{ margin: 0, fontSize: 16 }}>{isCredit ? t.addCreditTitle : t.receivePaymentTitle}</h3>
          <button onClick={onClose} disabled={isProcessing} style={{ background: 'rgba(255,255,255,0.2)', border: 'none', color: 'white', borderRadius: '50%', width: 28, height: 28, cursor: 'pointer', fontSize: 14 }}>✕</button>
        </div>
        <div style={{ padding: 20 }}>
          <div style={{ background: '#f8fafc', borderRadius: 10, padding: '10px 14px', marginBottom: 16, border: '1px solid #e2e8f0' }}>
            <div style={{ fontWeight: 700, color: '#1e293b' }}>{customer.name}</div>
            <div style={{ marginTop: 6, display: 'flex', justifyContent: 'space-between', background: nn(customer.currentBalance) > 0 ? '#fef2f2' : '#f0fdf4', padding: '6px 10px', borderRadius: 8 }}>
              <span style={{ fontSize: 13, color: '#64748b' }}>{t.balance}:</span>
              <span style={{ fontWeight: 800, color: nn(customer.currentBalance) > 0 ? '#dc2626' : '#16a34a' }}>{formatCurrency(customer.currentBalance)}</span>
            </div>
          </div>
          <div style={{ marginBottom: 12 }}>
            <label style={styles.formLabel}>{t.date}</label>
            <input type="date" value={date} onChange={e => setDate(e.target.value)} style={{ ...styles.input, marginBottom: 0 }} disabled={isProcessing} />
          </div>
          <div style={{ marginBottom: 12 }}>
            <label style={styles.formLabel}>{isCredit ? t.creditDescription : t.paymentDescription}</label>
            <input type="text" value={note} onChange={e => setNote(e.target.value)} style={{ ...styles.input, marginBottom: 0 }} placeholder={isCredit ? 'Items / Services...' : 'Payment details...'} disabled={isProcessing} />
          </div>
          <div style={{ marginBottom: 12 }}>
            <label style={styles.formLabel}>{isCredit ? t.creditAmount : t.paymentAmount} *</label>
            <input type="number" step="0.01" min="0.01" autoFocus value={amount}
              onChange={e => { setAmount(e.target.value); setAmountErr(e.target.value ? validateAmount(e.target.value) || '' : ''); }}
              style={{ ...styles.input, marginBottom: 0, fontSize: 22, fontWeight: 800, color: headerColor, borderColor: amountErr ? '#ef4444' : '#e2e8f0' }}
              placeholder="0.00" disabled={isProcessing} />
            {amountErr && <p style={{ margin: '4px 0 0', fontSize: 11, color: '#ef4444', fontWeight: 600 }}>{amountErr}</p>}
          </div>
          <div style={{ marginBottom: 16 }}>
            <label style={styles.formLabel}>{t.paymentMethod}</label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 8 }}>
              {PAYMENT_METHODS.map(pm => {
                const sel = method === pm.value;
                const c = pm.value === 'cash' ? '#16a34a' : pm.value === 'bank' ? '#3b82f6' : '#f59e0b';
                return (
                  <button key={pm.value} onClick={() => { setMethod(pm.value); setBankErr(''); }} disabled={isProcessing}
                    style={{ padding: '10px 6px', borderRadius: 10, border: sel ? `2px solid ${c}` : '2px solid #e2e8f0', background: sel ? `${c}12` : 'white', cursor: 'pointer', fontWeight: sel ? 700 : 500, fontSize: 13, color: sel ? c : '#64748b', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                    <span style={{ fontSize: 20 }}>{pm.icon}</span>
                    <span>{lang === 'si' ? pm.si : pm.en}</span>
                  </button>
                );
              })}
            </div>
            {isBank && (
              <div style={{ marginTop: 10 }}>
                <label style={styles.formLabel}>{t.bankAccount}</label>
                {bankLoading ? <div style={{ fontSize: 12, color: '#64748b' }}>Loading...</div> :
                  bankAccounts.length === 0 ? <div style={{ fontSize: 12, color: '#ef4444' }}>{t.noBankAccounts}</div> :
                  <select value={bankId} onChange={e => setBankId(e.target.value)} style={{ ...styles.input, marginBottom: 0 }} disabled={isProcessing}>
                    {bankAccounts.map(a => (
                      <option key={a.id} value={a.id}>{a.bankName || 'Bank'} - {a.accountName || a.accountNo || a.id} (Rs.{fmt(a.currentBalance)})</option>
                    ))}
                  </select>
                }
                {bankErr && <p style={{ margin: '4px 0 0', fontSize: 11, color: '#ef4444', fontWeight: 600 }}>{bankErr}</p>}
              </div>
            )}
          </div>
          <button onClick={handleConfirm} disabled={isProcessing || !!amountErr}
            style={{ width: '100%', padding: 14, background: headerColor, color: 'white', border: 'none', borderRadius: 10, fontWeight: 'bold', fontSize: 16, cursor: isProcessing ? 'not-allowed' : 'pointer', opacity: isProcessing ? 0.7 : 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
            {isProcessing ? t.processing : isCredit ? t.saveCredit : t.savePayment}
          </button>
        </div>
      </div>
    </div>
  );
});

/* ─── EDIT CUSTOMER MODAL ─────────────────────────────────── */
const EditCustomerModal = memo(function EditCustomerModal({ show, customer, onClose, onSave, isProcessing, t }) {
  const [form, setForm] = useState({ name: '', phone: '', address: '', email: '', nic: '', notes: '' });
  const [err, setErr] = useState('');

  useEffect(() => {
    if (show && customer) {
      setForm({
        name: customer.name || '',
        phone: customer.phone || '',
        address: customer.address || '',
        email: customer.email || '',
        nic: customer.nic || customer.nicNo || '',
        notes: customer.notes || customer.remark || '',
      });
      setErr('');
    }
  }, [show, customer]);

  if (!show) return null;

  const handleSave = () => {
    if (!form.name.trim()) { setErr('නම අනිවාර්යයි / Name required'); return; }
    if (!form.phone.trim()) { setErr('දුරකථනය අනිවාර්යයි / Phone required'); return; }
    onSave(form);
  };

  return (
    <div style={styles.modalOverlay} onClick={isProcessing ? undefined : onClose}>
      <div style={{ ...styles.modal, maxWidth: 520, padding: 0, maxHeight: '90vh', overflowY: 'auto' }} onClick={e => e.stopPropagation()}>
        <div style={{ padding: '16px 20px', background: '#3b82f6', color: 'white', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderRadius: '16px 16px 0 0', position: 'sticky', top: 0, zIndex: 1 }}>
          <h3 style={{ margin: 0, fontSize: 16 }}>✏️ {t.editTitle}</h3>
          <button onClick={onClose} disabled={isProcessing} style={{ background: 'rgba(255,255,255,0.2)', border: 'none', color: 'white', borderRadius: '50%', width: 28, height: 28, cursor: 'pointer', fontSize: 14 }}>✕</button>
        </div>
        <div style={{ padding: 20 }}>
          <div style={{ marginBottom: 12 }}>
            <label style={styles.formLabel}>{t.customerName}</label>
            <input value={form.name} onChange={e => setForm(p => ({ ...p, name: e.target.value }))} style={styles.input} placeholder="පාරිභෝගික නම" disabled={isProcessing} />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div>
              <label style={styles.formLabel}>{t.phone}</label>
              <input value={form.phone} onChange={e => setForm(p => ({ ...p, phone: e.target.value }))} style={styles.input} placeholder="07XXXXXXXX" disabled={isProcessing} />
            </div>
            <div>
              <label style={styles.formLabel}>{t.customerNIC}</label>
              <input value={form.nic} onChange={e => setForm(p => ({ ...p, nic: e.target.value }))} style={styles.input} placeholder="NIC" disabled={isProcessing} />
            </div>
          </div>
          <div style={{ marginBottom: 4 }}>
            <label style={styles.formLabel}>{t.address}</label>
            <textarea value={form.address} onChange={e => setForm(p => ({ ...p, address: e.target.value }))} style={{ ...styles.input, minHeight: 60, resize: 'vertical' }} placeholder="ලිපිනය" disabled={isProcessing} />
          </div>
          <div style={{ marginBottom: 4 }}>
            <label style={styles.formLabel}>{t.customerEmail}</label>
            <input value={form.email} onChange={e => setForm(p => ({ ...p, email: e.target.value }))} style={styles.input} placeholder="email@example.com" disabled={isProcessing} />
          </div>
          <div style={{ marginBottom: 4 }}>
            <label style={styles.formLabel}>{t.customerNotes}</label>
            <textarea value={form.notes} onChange={e => setForm(p => ({ ...p, notes: e.target.value }))} style={{ ...styles.input, minHeight: 50, resize: 'vertical' }} placeholder="සටහන්..." disabled={isProcessing} />
          </div>
          {err && <p style={{ fontSize: 12, color: '#ef4444', fontWeight: 700 }}>{err}</p>}
          <div style={{ display: 'flex', gap: 10, marginTop: 10 }}>
            <button onClick={onClose} disabled={isProcessing} style={{ flex: 1, padding: 12, background: '#f1f5f9', border: '1px solid #e2e8f0', borderRadius: 10, fontWeight: 700, cursor: 'pointer' }}>{t.cancel}</button>
            <button onClick={handleSave} disabled={isProcessing} style={{ flex: 2, padding: 12, background: '#3b82f6', color: 'white', border: 'none', borderRadius: 10, fontWeight: 800, cursor: 'pointer', opacity: isProcessing ? 0.7 : 1 }}>{isProcessing ? t.processing : t.saveChanges}</button>
          </div>
        </div>
      </div>
    </div>
  );
});

/* ─── QUICK BILL MODAL (New Invoice + Instant Print) ───────── */
const QuickBillModal = memo(function QuickBillModal({ show, customer, allItems, onClose, onConfirm, isProcessing, t }) {
  const [search, setSearch] = useState('');
  const [cart, setCart] = useState([]);
  const [discount, setDiscount] = useState('');
  const [payAmount, setPayAmount] = useState('');
  const [method, setMethod] = useState('cash');
  const [note, setNote] = useState('');

  useEffect(() => {
    if (show) {
      setSearch(''); setCart([]); setDiscount(''); setPayAmount(''); setMethod('cash'); setNote('');
    }
  }, [show]);

  const filtered = useMemo(() => {
    if (!search.trim()) return (allItems || []).slice(0, 30);
    const s = search.toLowerCase().trim();
    return (allItems || []).filter(it =>
      String(it.name || '').toLowerCase().includes(s) ||
      String(it.code || '').toLowerCase().includes(s) ||
      String(it.barcode || '').includes(search.trim())
    ).slice(0, 30);
  }, [search, allItems]);

  const gross = useMemo(() => cart.reduce((s, c) => s + nn(c.price) * nn(c.qty), 0), [cart]);
  const disc = nn(discount);
  const net = Math.max(0, gross - disc);
  const payVal = payAmount === '' ? net : nn(payAmount);
  const outstanding = Math.max(0, net - payVal);

  const addToCart = (item) => {
    const price = nn(item.sellingPrice ?? item.yourPrice ?? item.price ?? 0);
    const stock = nn(item.currentStock ?? item.stock ?? 999999);
    setCart(prev => {
      const ex = prev.find(c => String(c.id) === String(item.id));
      if (ex) {
        return prev.map(c => String(c.id) === String(item.id) ? { ...c, qty: nn(c.qty) + 1 } : c);
      }
      return [...prev, { id: item.id, name: item.name || 'Item', code: item.code || '', price, qty: 1, stock }];
    });
  };

  const changeQty = (id, delta) => {
    setCart(prev => prev.map(c => {
      if (String(c.id) !== String(id)) return c;
      const nq = Math.max(1, nn(c.qty) + delta);
      return { ...c, qty: nq };
    }));
  };

  const removeLine = (id) => setCart(prev => prev.filter(c => String(c.id) !== String(id)));

  if (!show) return null;

  return (
    <div style={styles.modalOverlay} onClick={isProcessing ? undefined : onClose}>
      <div style={{ ...styles.modal, maxWidth: 720, padding: 0, maxHeight: '92vh', overflowY: 'auto' }} onClick={e => e.stopPropagation()}>
        <div style={{ padding: '16px 20px', background: '#7c3aed', color: 'white', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderRadius: '16px 16px 0 0', position: 'sticky', top: 0, zIndex: 2 }}>
          <h3 style={{ margin: 0, fontSize: 16 }}>{t.quickBillTitle} — {customer?.name || ''}</h3>
          <button onClick={onClose} disabled={isProcessing} style={{ background: 'rgba(255,255,255,0.2)', border: 'none', color: 'white', borderRadius: '50%', width: 28, height: 28, cursor: 'pointer', fontSize: 14 }}>✕</button>
        </div>
        <div style={{ padding: 16, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
          {/* Left: Items */}
          <div>
            <label style={styles.formLabel}>{t.selectItems}</label>
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder={t.searchPlaceholder} style={{ ...styles.input, marginBottom: 8 }} disabled={isProcessing} />
            <div style={{ maxHeight: 320, overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: 10 }}>
              {filtered.length === 0 && <div style={{ padding: 16, fontSize: 12, color: '#94a3b8', textAlign: 'center' }}>No items</div>}
              {filtered.map(it => (
                <div key={it.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 10px', borderBottom: '1px solid #f1f5f9' }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 13, fontWeight: 700, color: '#1e293b' }}>{it.name}</div>
                    <div style={{ fontSize: 11, color: '#64748b' }}>Rs.{fmt(it.sellingPrice ?? it.yourPrice ?? it.price ?? 0)} • Stock: {nn(it.currentStock ?? it.stock ?? 0)}</div>
                  </div>
                  <button onClick={() => addToCart(it)} disabled={isProcessing} style={{ background: '#7c3aed', color: 'white', border: 'none', borderRadius: 8, padding: '6px 10px', fontWeight: 800, cursor: 'pointer', fontSize: 12 }}>+ Add</button>
                </div>
              ))}
            </div>
          </div>
          {/* Right: Cart */}
          <div>
            <label style={styles.formLabel}>{t.cart} ({cart.length})</label>
            <div style={{ minHeight: 120, maxHeight: 200, overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: 10, marginBottom: 10, background: '#f8fafc' }}>
              {cart.length === 0 && <div style={{ padding: 20, textAlign: 'center', fontSize: 12, color: '#94a3b8' }}>{t.cartEmpty}</div>}
              {cart.map(c => (
                <div key={c.id} style={{ padding: '8px 10px', borderBottom: '1px solid #e2e8f0', background: 'white' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ fontSize: 12, fontWeight: 700, flex: 1 }}>{c.name}</div>
                    <button onClick={() => removeLine(c.id)} style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', fontWeight: 800 }}>{t.remove}</button>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <button onClick={() => changeQty(c.id, -1)} style={{ width: 24, height: 24, borderRadius: 6, border: '1px solid #e2e8f0', cursor: 'pointer', fontWeight: 800 }}>-</button>
                      <span style={{ fontSize: 13, fontWeight: 800, minWidth: 24, textAlign: 'center' }}>{c.qty}</span>
                      <button onClick={() => changeQty(c.id, 1)} style={{ width: 24, height: 24, borderRadius: 6, border: '1px solid #e2e8f0', cursor: 'pointer', fontWeight: 800 }}>+</button>
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 800 }}>Rs.{fmt(nn(c.price) * nn(c.qty))}</div>
                  </div>
                </div>
              ))}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 8 }}>
              <div>
                <label style={styles.formLabel}>{t.discount}</label>
                <input type="number" value={discount} onChange={e => setDiscount(e.target.value)} placeholder="0.00" style={{ ...styles.input, marginBottom: 0 }} disabled={isProcessing} />
              </div>
              <div>
                <label style={styles.formLabel}>{t.paidAmount}</label>
                <input type="number" value={payAmount} onChange={e => setPayAmount(e.target.value)} placeholder={fmt(net)} style={{ ...styles.input, marginBottom: 0 }} disabled={isProcessing} />
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
              <button onClick={() => setPayAmount(String(net.toFixed(2)))} disabled={isProcessing} style={{ flex: 1, padding: 6, fontSize: 11, fontWeight: 800, borderRadius: 8, border: '1px solid #16a34a', background: '#f0fdf4', color: '#16a34a', cursor: 'pointer' }}>{t.fullPaidBtn}</button>
              <button onClick={() => setPayAmount('0')} disabled={isProcessing} style={{ flex: 1, padding: 6, fontSize: 11, fontWeight: 800, borderRadius: 8, border: '1px solid #dc2626', background: '#fef2f2', color: '#dc2626', cursor: 'pointer' }}>{t.creditBtn}</button>
            </div>
            <div style={{ background: '#f8fafc', borderRadius: 10, padding: 10, border: '1px solid #e2e8f0', fontSize: 12, marginBottom: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>{t.cartTotal}:</span><strong>Rs.{fmt(gross)}</strong></div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>{t.netTotal}:</span><strong style={{ fontSize: 15, color: '#7c3aed' }}>Rs.{fmt(net)}</strong></div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>{t.outstandingLabel}:</span><strong style={{ color: outstanding > 0 ? '#dc2626' : '#16a34a' }}>Rs.{fmt(outstanding)}</strong></div>
            </div>
            <div style={{ marginBottom: 8 }}>
              <label style={styles.formLabel}>{t.paymentMethod}</label>
              <div style={{ display: 'flex', gap: 6 }}>
                {PAYMENT_METHODS.map(pm => (
                  <button key={pm.value} onClick={() => setMethod(pm.value)} disabled={isProcessing}
                    style={{ flex: 1, padding: '8px 4px', borderRadius: 8, border: method === pm.value ? '2px solid #7c3aed' : '2px solid #e2e8f0', background: method === pm.value ? '#ede9fe' : 'white', cursor: 'pointer', fontSize: 12, fontWeight: method === pm.value ? 800 : 500 }}>
                    {pm.icon} {pm.en}
                  </button>
                ))}
              </div>
            </div>
            <input value={note} onChange={e => setNote(e.target.value)} placeholder={t.note} style={{ ...styles.input, marginBottom: 8 }} disabled={isProcessing} />
            <button
              onClick={() => {
                if (!cart.length) return;
                onConfirm({ cart, gross, discount: disc, net, pay: payVal, method, note });
              }}
              disabled={isProcessing || !cart.length}
              style={{ width: '100%', padding: 13, background: '#7c3aed', color: 'white', border: 'none', borderRadius: 10, fontWeight: 800, fontSize: 14, cursor: isProcessing ? 'wait' : 'pointer', opacity: isProcessing ? 0.7 : 1 }}>
              {isProcessing ? t.processing : t.issueAndPrint}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});

/* ─── MAIN COMPONENT ─────────────────────────────────────── */
export default function CustomerDetailClient({ lang: propLang = 'si' }) {
  const params = useParams();
  const id = Array.isArray(params?.id) ? params.id[0] : params?.id;
  const router = useRouter();

  const [lang] = useState(propLang);
  const t = useMemo(() => translations[lang] || translations.en, [lang]);
  const { user, loading: authLoading } = useUserAuth();
  const { bankAccounts, bankLoading } = useBankAccounts(user?.uid);

  const [isPortalMode, setIsPortalMode] = useState(false);
  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.pathname.includes('/portal/')) {
      setIsPortalMode(true);
    }
  }, []);

  const { toast, showToast } = useToast();
  const [customer, setCustomer] = useState(null);
  const [transactions, setTransactions] = useState([]);
  const [loans, setLoans] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [returnsList, setReturnsList] = useState([]);
  const [allItems, setAllItems] = useState([]);
  const [activeTab, setActiveTab] = useState('txns');
  const [loading, setLoading] = useState(true);
  const [isProcessing, setIsProcessing] = useState(false);
  const [receiptInvoice, setReceiptInvoice] = useState(null);
  const [selectedInvoice, setSelectedInvoice] = useState(null);
  const [showEdit, setShowEdit] = useState(false);
  const [showQuickBill, setShowQuickBill] = useState(false);
  const [accessDenied, setAccessDenied] = useState(false);

  const [modals, setModals] = useState({ txn: false, txnType: 'credit' });
  const openModal = useCallback((key, extra = {}) => setModals(p => ({ ...p, [key]: true, ...extra })), []);
  const closeModal = useCallback(key => setModals(p => ({ ...p, [key]: false })), []);

  /* ══════════════════════════════════════════════════════════
     🔐 OFFLINE-FIRST FETCH — WITH UID OWNERSHIP CHECK
  ══════════════════════════════════════════════════════════ */
  const fetchCustomerAndTxns = useCallback(async () => {
    if (!id || !user?.uid) return;
    setAccessDenied(false);
    try { await ensureDbOpen(); } catch {}

    // 1. Read Customer from Local Dexie
    let currentCustomer = null;
    try {
      if (localDb?.customers) {
        const lc = await localDb.customers.get(String(id));
        if (lc) {
          if (lc.uid && String(lc.uid).trim() !== String(user.uid).trim() && !isPortalMode) {
            setAccessDenied(true);
            setLoading(false);
            return;
          }
          currentCustomer = lc;
          setCustomer(lc);
        } else if (navigator.onLine && cloudDb) {
          // Try cloud fallback
          try {
            const { getDoc } = await import('firebase/firestore');
            const snap = await getDoc(doc(cloudDb, 'customers', String(id)));
            if (snap.exists()) {
              const cd = { id: snap.id, ...snap.data() };
              if (cd.uid && String(cd.uid).trim() !== String(user.uid).trim() && !isPortalMode) {
                setAccessDenied(true);
                setLoading(false);
                return;
              }
              currentCustomer = cd;
              setCustomer(cd);
              try { await localDb.customers.put({ ...cd, synced: 1 }); } catch {}
            }
          } catch {}
        }
      }
    } catch (e) { console.error("Local read error", e); }

    // 2. Load transactions (STRICT UID + customerId)
    try {
      let localTxns = [];
      if (localDb?.customerTransactions) {
        const all = await safeTableArray(localDb.customerTransactions);
        localTxns = all.filter(tx =>
          String(tx.customerId || '').trim() === String(id).trim() &&
          (!tx.uid || String(tx.uid || tx.userId || '').trim() === String(user.uid).trim() || String(tx.uid || '').trim() === '')
        );
        // Enforce strict: if uid exists and mismatched, drop. If no uid, keep as legacy mine.
        localTxns = localTxns.filter(tx => {
          const tu = String(tx.uid || tx.userId || '').trim();
          return !tu || tu === String(user.uid).trim();
        });
      }

      // Cloud sync merge (STRICT UID)
      if (typeof navigator !== 'undefined' && navigator.onLine && cloudDb) {
        try {
          const q = query(collection(cloudDb, 'customerTransactions'), where('customerId', '==', String(id)));
          const snap = await getDocs(q);
          const cloudTxns = snap.docs.map(d => ({ id: d.id, ...d.data() }))
            .filter(r => {
              const ru = String(r.uid || r.userId || '').trim();
              return !ru || ru === String(user.uid).trim();
            });
          if (cloudTxns.length && localDb?.customerTransactions) {
            await localDb.customerTransactions.bulkPut(cloudTxns.map(c => ({ ...c, synced: 1 }))).catch(() => {});
            const all2 = await safeTableArray(localDb.customerTransactions);
            localTxns = all2.filter(tx => {
              if (String(tx.customerId || '').trim() !== String(id).trim()) return false;
              const tu = String(tx.uid || tx.userId || '').trim();
              return !tu || tu === String(user.uid).trim();
            });
          } else if (cloudTxns.length) {
            localTxns = cloudTxns;
          }
        } catch (cloudErr) {}
      }

      const formatted = localTxns.map(dt => {
        const ts = extractValidTimestamp(dt, dt.date);
        return {
          id: dt.id, type: dt.type, amount: nn(dt.amount), date: dt.date,
          time: getAccurateTime(dt.time, ts), note: dt.note || dt.description || '', source: dt.source || 'manual',
          timestamp: ts, runningBalance: 0
        };
      });

      formatted.sort((a, b) => a.timestamp - b.timestamp);
      let runBal = nn(currentCustomer?.initialBalance || 0);
      formatted.forEach(txn => {
        if (txn.type === 'credit') runBal += txn.amount;
        else if (txn.type === 'payment') runBal -= txn.amount;
        txn.runningBalance = runBal;
      });

      formatted.sort((a, b) => b.timestamp - a.timestamp);
      setTransactions(formatted);
    } catch (err) {
      console.warn('Txns fetch error', err);
    } finally {
      setLoading(false);
    }
  }, [id, user?.uid, isPortalMode]);

  /* ── LOANS HISTORY (STRICT UID) ── */
  const fetchLoans = useCallback(async () => {
    if (!id || !user?.uid) return;
    try {
      let localLoans = [];
      if (localDb?.customerLoans) {
        const all = await safeTableArray(localDb.customerLoans);
        localLoans = all.filter(l =>
          String(l.customerId || l.customer_id || '').trim() === String(id).trim() &&
          String(l.uid || l.userId || '').trim() === String(user.uid).trim()
        );
      }
      if (typeof navigator !== 'undefined' && navigator.onLine && cloudDb) {
        try {
          const q = query(collection(cloudDb, 'customerLoans'), where('customerId', '==', String(id)));
          const snap = await getDocs(q);
          const mineCloud = snap.docs.map(d => ({ id: d.id, ...d.data() }))
            .filter(r => String(r.uid || r.userId || '').trim() === String(user.uid).trim());
          if (mineCloud.length && localDb?.customerLoans) {
            await localDb.customerLoans.bulkPut(mineCloud.map(r => ({ ...r, synced: 1 }))).catch(() => {});
            const all2 = await safeTableArray(localDb.customerLoans);
            localLoans = all2.filter(l =>
              String(l.customerId || '').trim() === String(id).trim() &&
              String(l.uid || l.userId || '').trim() === String(user.uid).trim()
            );
          } else if (mineCloud.length && !localDb?.customerLoans) {
            localLoans = mineCloud;
          } else if (mineCloud.length && !localLoans.length) {
            localLoans = mineCloud;
          }
        } catch {}
      }
      localLoans.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
      setLoans(localLoans);
    } catch {}
  }, [id, user?.uid]);

  /* ── INVOICES HISTORY (STRICT UID) ── */
  const fetchInvoices = useCallback(async () => {
    if (!id || !user?.uid) return;
    try {
      const matchFn = (inv) => {
        const cMatch = String(inv.customerId || '').trim() === String(id).trim();
        const uMatch = String(inv.uid || inv.userId || '').trim() === String(user.uid).trim();
        return cMatch && uMatch;
      };
      let localInvs = [];
      if (localDb?.invoices) {
        const all = await safeTableArray(localDb.invoices);
        localInvs = all.filter(matchFn);
        // Fallback: phone match if customerId missing but same uid + phone
        if (!localInvs.length && customer?.phone) {
          const ph = String(customer.phone).replace(/\s/g, '');
          const byPhone = all.filter(inv =>
            String(inv.customerPhone || '').replace(/\s/g, '') === ph &&
            String(inv.uid || inv.userId || '').trim() === String(user.uid).trim()
          );
          if (byPhone.length) localInvs = byPhone;
        }
      }
      if (typeof navigator !== 'undefined' && navigator.onLine && cloudDb) {
        try {
          const q = query(collection(cloudDb, 'invoices'), where('customerId', '==', String(id)));
          const snap = await getDocs(q);
          const mineCloud = snap.docs.map(d => ({ id: d.id, ...d.data() }))
            .filter(r => String(r.uid || r.userId || '').trim() === String(user.uid).trim());
          if (mineCloud.length && localDb?.invoices) {
            await localDb.invoices.bulkPut(mineCloud.map(r => ({ ...r, synced: 1 }))).catch(() => {});
            const all2 = await safeTableArray(localDb.invoices);
            localInvs = all2.filter(matchFn);
          } else if (mineCloud.length && !localInvs.length) {
            localInvs = mineCloud;
          }
        } catch {}
      }
      localInvs.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
      setInvoices(localInvs);
    } catch {}
  }, [id, user?.uid, customer?.phone]);

  /* ── RETURNS HISTORY (STRICT UID, multi-table) ── */
  const fetchReturns = useCallback(async () => {
    if (!id || !user?.uid) return;
    const localTables = ['salesReturns', 'saleReturns', 'customerReturns', 'returns'];
    let combined = [];
    try {
      for (const tblName of localTables) {
        try {
          const tbl = localDb?.[tblName];
          if (!tbl) continue;
          const all = await safeTableArray(tbl);
          const mine = all.filter(r =>
            String(r.customerId || r.customer_id || '').trim() === String(id).trim() &&
            String(r.uid || r.userId || '').trim() === String(user.uid).trim()
          );
          combined.push(...mine.map(r => ({ ...r, _sourceTable: tblName })));
        } catch {}
      }
      // Also try hyphen variants
      for (const tblName of ['sale-returns', 'sales-returns']) {
        try {
          const tbl = localDb?.[tblName];
          if (!tbl) continue;
          const all = await safeTableArray(tbl);
          const mine = all.filter(r =>
            String(r.customerId || '').trim() === String(id).trim() &&
            String(r.uid || r.userId || '').trim() === String(user.uid).trim()
          );
          combined.push(...mine.map(r => ({ ...r, _sourceTable: tblName })));
        } catch {}
      }
      if (typeof navigator !== 'undefined' && navigator.onLine && cloudDb) {
        const colsToTry = ['salesReturns', 'saleReturns', 'customerReturns', 'returns'];
        for (const colName of colsToTry) {
          try {
            const q = query(collection(cloudDb, colName), where('customerId', '==', String(id)));
            const snap = await getDocs(q);
            const cloudRows = snap.docs.map(d => ({ id: d.id, ...d.data(), _sourceTable: colName }))
              .filter(r => String(r.uid || r.userId || '').trim() === String(user.uid).trim());
            for (const cr of cloudRows) {
              if (!combined.find(x => String(x.id) === String(cr.id))) combined.push(cr);
            }
            try {
              const localTbl = localDb?.[colName];
              if (localTbl && cloudRows.length) {
                await localTbl.bulkPut(cloudRows.map(r => ({ ...r, synced: 1 }))).catch(() => {});
              }
            } catch {}
          } catch {}
        }
      }
      combined.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
      setReturnsList(combined);
    } catch {}
  }, [id, user?.uid]);

  /* ── ITEMS FOR QUICK BILL (STRICT UID) ── */
  const fetchItems = useCallback(async () => {
    if (!user?.uid) return;
    try {
      if (!localDb?.items) return;
      const all = await safeTableArray(localDb.items);
      const mine = all.filter(r => String(r.uid || r.userId || '').trim() === String(user.uid).trim());
      setAllItems(mine);
    } catch {}
  }, [user?.uid]);

  useEffect(() => {
    fetchCustomerAndTxns();
  }, [fetchCustomerAndTxns]);

  useEffect(() => {
    if (!user?.uid) return;
    fetchLoans();
    fetchInvoices();
    fetchReturns();
    fetchItems();
  }, [fetchLoans, fetchInvoices, fetchReturns, fetchItems, user?.uid]);

  /* ─── TRANSACTION CONFIRM (OFFLINE FIRST WITH AUTO-SYNC) ── */
  const handleTransactionConfirm = useCallback(async ({
    type, amount, note, date, method, bankAccountId, bankAccountName
  }) => {
    if (!customer || isProcessing || !user?.uid) return;
    setIsProcessing(true);

    const isCredit = type === 'credit';
    const now = new Date();
    const timeStr = nowHHMM24();
    const refNo = `${isCredit ? 'CRD' : 'PAY'}${now.getTime().toString(36).toUpperCase().slice(-8)}`;
    const curBal = nn(customer.currentBalance);
    const newBalance = isCredit ? curBal + amount : curBal - amount;

    const txnId = `ctxn_${Date.now()}`;
    const cashTxnId = `cash_${Date.now()}`;

    const txnData = {
      id: txnId, uid: user.uid, userId: user.uid, customerId: String(id), customerName: customer.name || '', type, amount, date,
      time: timeStr, note: note || (isCredit ? t.addCredit : t.getPayment), source: isCredit ? 'manual_credit' : 'manual',
      timestamp: now.getTime(), createdBy: user.email || 'Unknown', newCustomerBalance: newBalance,
      synced: 0
    };

    const cashTxnData = {
      id: cashTxnId, type: isCredit ? 'out' : 'in', category: isCredit ? 'customerCredit' : 'invoicePayment',
      source: isCredit ? 'customerCredit' : 'invoicePayment',
      description: isCredit
        ? `👤 ${customer.name || 'Customer'} — ණය ලබාදීම${note ? ' | ' + note : ''}`
        : `💵 පාරිභෝගික ගෙවීම් ලැබීම [${customer.name || 'Customer'}]${note ? ' | ' + note : ''}`,
      amount, paymentMethod: method, customerId: String(id), customerName: customer.name,
      customerPhone: customer.phone || '', customerTxnId: txnId, reference: refNo, notes: note || '',
      previousOutstanding: curBal, newOutstanding: newBalance, date, time: timeStr,
      timestamp: now.getTime(), createdBy: user.email || 'Unknown', uid: user.uid, userId: user.uid, synced: 0
    };

    try {
      // 1. LOCAL SAVE TO PC HARD DISK (instant)
      if (localDb) {
        if (localDb.customers) {
          await localDb.customers.put({
            ...customer,
            currentBalance: newBalance,
            uid: user.uid,
            userId: user.uid,
            updatedAt: new Date().toISOString(),
            synced: 0,
          }).catch(() => {});
        }
        if (localDb.customerTransactions) {
          await localDb.customerTransactions.put(txnData).catch(() => {});
        }
        if (localDb.cashTransactions) {
          await localDb.cashTransactions.put(cashTxnData).catch(() => {});
        }
        // If credit, also mirror to customerLoans for loan history
        if (isCredit && localDb.customerLoans) {
          await localDb.customerLoans.put({
            id: `loan_${Date.now()}`,
            uid: user.uid, userId: user.uid,
            customerId: String(id), customerName: customer.name || '',
            customerPhone: customer.phone || '',
            amount, totalAmount: amount, paidAmount: 0, balance: amount,
            status: 'pending', date, time: timeStr, timestamp: now.getTime(),
            note: note || t.addCredit, source: 'manual_credit', txnId,
            createdBy: user.email || 'Unknown', synced: 0
          }).catch(() => {});
        }
      }

      setCustomer(prev => prev ? { ...prev, currentBalance: newBalance } : prev);
      showToast(isCredit ? t.creditAdded : t.paymentReceived);
      closeModal('txn');

      // 2. IMMEDIATE PRINT (<0.05s) — set receipt BEFORE cloud push
      const methodMap = { cash: 'cash', bank: 'etransfer', card: 'card', cheque: 'cheque' };
      const synthetic = {
        _isReceipt: true, _receiptType: isCredit ? 'credit' : 'payment', id: txnId, invoiceNo: refNo, invoiceCode: `${isCredit ? 'CRD' : 'PAY'}-${refNo}`,
        customerName: customer.name || '', customerPhone: customer.phone || '', customerAddress: customer.address || '', customerId: String(id),
        customerCurrentBalance: newBalance, previousOutstanding: curBal, newOutstanding: newBalance,
        items: [{ name: isCredit ? 'ණය ඇතුළු කිරීම' : 'ගෙවීම් රිසිට්පත', nameSi: isCredit ? 'ණය' : 'ගෙවීම', qty: 1, sellingPrice: amount, yourPrice: amount, lineTotal: amount, uom: 'unit', warrantyCode: '' }],
        grossTotal: amount, totalDiscount: 0, billDiscount: 0, billDiscountPercent: 0, exchangeAmount: 0, netAmount: amount, payAmount: isCredit ? 0 : amount, balance: isCredit ? -amount : 0,
        paymentMethod: methodMap[method] || 'cash', remarks: note || '', invoiceRemark: note || '', _docType: isCredit ? 'credit_receipt' : 'payment_receipt', createdAt: Timestamp ? Timestamp.fromDate(now) : now,
        date, time: timeStr, timestamp: now.getTime(), uid: user.uid
      };
      setReceiptInvoice(synthetic);

      // 3. NON-BLOCKING CLOUD PUSH
      if (typeof navigator !== 'undefined' && navigator.onLine && cloudDb) {
        setTimeout(() => {
          setDoc(doc(cloudDb, 'customerTransactions', txnId), { ...txnData, synced: 1, createdAt: serverTimestamp() }).then(() => {
            try { localDb.customerTransactions.update(txnId, { synced: 1 }).catch(() => {}); } catch {}
          }).catch(() => {});
          updateDoc(doc(cloudDb, 'customers', String(id)), { currentBalance: newBalance, updatedAt: serverTimestamp() }).catch(() => {
            setDoc(doc(cloudDb, 'customers', String(id)), { currentBalance: newBalance, uid: user.uid, updatedAt: serverTimestamp() }, { merge: true }).catch(() => {});
          });
          try {
            if (localDb?.cashTransactions) {
              setDoc(doc(cloudDb, 'cashTransactions', cashTxnId), { ...cashTxnData, synced: 1, createdAt: serverTimestamp() }).catch(() => {});
            }
          } catch {}
        }, 10);
      }

      // Refresh lists in background
      setTimeout(() => { fetchCustomerAndTxns(); fetchLoans(); }, 300);
    } catch (err) {
      showToast('❌ ' + (err.message || err), 'error');
    } finally {
      setIsProcessing(false);
    }
  }, [customer, isProcessing, id, user, t, showToast, closeModal, fetchCustomerAndTxns, fetchLoans]);

  /* ─── EDIT CUSTOMER SAVE (DUAL SAVE) ── */
  const handleEditSave = useCallback(async (formData) => {
    if (!customer || !user?.uid) return;
    setIsProcessing(true);
    try {
      const updated = {
        ...customer,
        name: formData.name.trim(),
        phone: formData.phone.trim(),
        address: formData.address || '',
        email: formData.email || '',
        nic: formData.nic || '',
        nicNo: formData.nic || '',
        notes: formData.notes || '',
        remark: formData.notes || '',
        uid: user.uid,
        userId: user.uid,
        updatedAt: new Date().toISOString(),
        synced: 0,
      };
      if (localDb?.customers) {
        await localDb.customers.put(updated).catch(() => {});
      }
      setCustomer(updated);
      setShowEdit(false);
      showToast(t.updateSuccess);

      if (typeof navigator !== 'undefined' && navigator.onLine && cloudDb) {
        setTimeout(() => {
          setDoc(doc(cloudDb, 'customers', String(id)), { ...updated, synced: 1, updatedAt: serverTimestamp() }, { merge: true })
            .then(() => { try { localDb.customers.update(String(id), { synced: 1 }).catch(() => {}); } catch {} })
            .catch(() => {});
        }, 10);
      }
    } catch (e) {
      showToast('❌ ' + (e.message || e), 'error');
    } finally {
      setIsProcessing(false);
    }
  }, [customer, user, id, t, showToast]);

  /* ─── DELETE CUSTOMER ── */
  const handleDeleteCustomer = useCallback(async () => {
    if (!customer || !user?.uid) return;
    if (!window.confirm(t.deleteConfirm)) return;
    setIsProcessing(true);
    try {
      if (localDb?.customers) {
        await localDb.customers.delete(String(id)).catch(() => {});
      }
      if (typeof navigator !== 'undefined' && navigator.onLine && cloudDb) {
        try { await deleteDoc(doc(cloudDb, 'customers', String(id))); } catch {}
      }
      router.push('/customers');
    } catch (e) {
      showToast('❌ ' + (e.message || e), 'error');
    } finally {
      setIsProcessing(false);
    }
  }, [customer, user, id, t, router, showToast]);

  /* ─── QUICK BILL CONFIRM (OFFLINE-FIRST + INSTANT PRINT) ── */
  const handleQuickBillConfirm = useCallback(async ({ cart, gross, discount, net, pay, method, note }) => {
    if (!customer || !user?.uid || !cart.length) return;
    setIsProcessing(true);
    const now = new Date();
    const dateStr = now.toISOString().split('T')[0];
    const timeStr = nowHHMM24();
    const invoiceId = `inv_${Date.now()}`;
    const invoiceNo = `INV${now.getTime().toString(36).toUpperCase().slice(-6)}`;
    const curBal = nn(customer.currentBalance);
    const outstanding = Math.max(0, nn(net) - nn(pay));
    const newBalance = curBal + outstanding;
    const payAmount = nn(pay);

    const normItems = cart.map(c => ({
      id: c.id, itemId: c.id, name: c.name, nameSi: c.name, code: c.code || '',
      qty: nn(c.qty), quantity: nn(c.qty),
      sellingPrice: nn(c.price), yourPrice: nn(c.price), price: nn(c.price),
      lineTotal: nn(c.price) * nn(c.qty), uom: 'unit', warrantyCode: ''
    }));

    const methodMap = { cash: 'cash', bank: 'etransfer', cheque: 'cheque' };

    const invoiceLocal = {
      id: invoiceId, invoiceNo, invoiceCode: invoiceNo,
      customerId: String(id), customerName: customer.name || '', customerPhone: customer.phone || '', customerAddress: customer.address || '',
      items: normItems,
      grossTotal: nn(gross), totalDiscount: nn(discount), billDiscount: nn(discount), billDiscountPercent: gross ? (nn(discount) / nn(gross) * 100) : 0,
      netAmount: nn(net), payAmount: payAmount, cashReceived: payAmount,
      balance: payAmount - nn(net), outstanding, change: Math.max(0, payAmount - nn(net)),
      paymentMethod: methodMap[method] || 'cash', paymentMethodRaw: method,
      remarks: note || '', invoiceRemark: note || '',
      date: dateStr, time: timeStr, timestamp: now.getTime(), createdAt: now.toISOString(),
      createdBy: user.email || 'Unknown', uid: user.uid, userId: user.uid,
      synced: 0, source: 'customer_detail_quick_bill',
      previousOutstanding: curBal, newOutstanding: newBalance,
      status: outstanding > 0 ? 'partial' : 'paid'
    };

    try {
      // 1) LOCAL SAVES (fast, sequential but local-only)
      if (localDb?.invoices) {
        await localDb.invoices.put(invoiceLocal).catch(() => {});
      }
      // Stock decrement (local)
      if (localDb?.items) {
        for (const c of cart) {
          try {
            const it = await localDb.items.get(c.id);
            if (it) {
              const curStock = nn(it.currentStock ?? it.stock ?? 0);
              await localDb.items.update(c.id, { currentStock: curStock - nn(c.qty), stock: curStock - nn(c.qty), synced: 0 }).catch(() => {});
            }
          } catch {}
        }
      }
      // Customer balance update (local)
      if (localDb?.customers) {
        await localDb.customers.put({ ...customer, currentBalance: newBalance, uid: user.uid, userId: user.uid, updatedAt: new Date().toISOString(), synced: 0 }).catch(() => {});
      }
      // CustomerTransactions + Loan + Cash (local)
      const txnInvId = `ctxn_${Date.now()}_inv`;
      if (localDb?.customerTransactions) {
        await localDb.customerTransactions.put({
          id: txnInvId, uid: user.uid, userId: user.uid, customerId: String(id), customerName: customer.name || '',
          type: 'credit', amount: nn(net), date: dateStr, time: timeStr, timestamp: now.getTime(),
          note: `🧾 Invoice ${invoiceNo}${note ? ' | ' + note : ''}`, source: 'invoice', invoiceId, invoiceNo,
          newCustomerBalance: newBalance, createdBy: user.email || 'Unknown', synced: 0
        }).catch(() => {});
        if (payAmount > 0) {
          await localDb.customerTransactions.put({
            id: `ctxn_${Date.now()}_pay`, uid: user.uid, userId: user.uid, customerId: String(id), customerName: customer.name || '',
            type: 'payment', amount: payAmount, date: dateStr, time: timeStr, timestamp: now.getTime() + 1,
            note: `💵 Invoice ${invoiceNo} payment`, source: 'invoice_payment', invoiceId, invoiceNo,
            newCustomerBalance: newBalance, createdBy: user.email || 'Unknown', synced: 0
          }).catch(() => {});
        }
      }
      if (outstanding > 0 && localDb?.customerLoans) {
        await localDb.customerLoans.put({
          id: `loan_${Date.now()}`, uid: user.uid, userId: user.uid,
          customerId: String(id), customerName: customer.name || '', customerPhone: customer.phone || '',
          amount: outstanding, totalAmount: nn(net), paidAmount: payAmount, balance: outstanding,
          status: 'pending', date: dateStr, time: timeStr, timestamp: now.getTime(),
          note: `🧾 Invoice ${invoiceNo}${note ? ' | ' + note : ''}`, source: 'invoice',
          invoiceId, invoiceNo, createdBy: user.email || 'Unknown', synced: 0
        }).catch(() => {});
      }
      if (payAmount > 0 && localDb?.cashTransactions) {
        await localDb.cashTransactions.put({
          id: `cash_${Date.now()}`, type: 'in', category: 'invoicePayment', source: 'invoicePayment',
          description: `🧾 Invoice ${invoiceNo} [${customer.name || 'Customer'}]`, amount: payAmount,
          paymentMethod: method, customerId: String(id), customerName: customer.name || '',
          invoiceId, invoiceNo, reference: invoiceNo, date: dateStr, time: timeStr, timestamp: now.getTime(),
          previousOutstanding: curBal, newOutstanding: newBalance,
          createdBy: user.email || 'Unknown', uid: user.uid, userId: user.uid, synced: 0
        }).catch(() => {});
      }

      // 2) INSTANT PRINT — no await before this except local puts
      setCustomer(prev => prev ? { ...prev, currentBalance: newBalance } : prev);
      setShowQuickBill(false);
      showToast(t.billIssued);

      const printable = {
        ...invoiceLocal,
        _isReceipt: false, _docType: 'invoice',
        createdAt: Timestamp ? Timestamp.fromDate(now) : now,
        customerCurrentBalance: newBalance,
      };
      setSelectedInvoice(printable);

      // 3) NON-BLOCKING CLOUD PUSH
      if (typeof navigator !== 'undefined' && navigator.onLine && cloudDb) {
        setTimeout(() => {
          setDoc(doc(cloudDb, 'invoices', invoiceId), { ...invoiceLocal, synced: 1, createdAt: serverTimestamp() }).then(() => {
            try { localDb.invoices.update(invoiceId, { synced: 1 }).catch(() => {}); } catch {}
          }).catch(() => {});
          updateDoc(doc(cloudDb, 'customers', String(id)), { currentBalance: newBalance, updatedAt: serverTimestamp() }).catch(() => {
            setDoc(doc(cloudDb, 'customers', String(id)), { currentBalance: newBalance, uid: user.uid, updatedAt: serverTimestamp() }, { merge: true }).catch(() => {});
          });
          setDoc(doc(cloudDb, 'customerTransactions', txnInvId), {
            uid: user.uid, customerId: String(id), customerName: customer.name || '', type: 'credit', amount: nn(net),
            date: dateStr, time: timeStr, timestamp: now.getTime(), note: `🧾 Invoice ${invoiceNo}`, source: 'invoice',
            invoiceId, invoiceNo, synced: 1, createdAt: serverTimestamp()
          }).catch(() => {});
          if (outstanding > 0) {
            setDoc(doc(cloudDb, 'customerLoans', `loan_${invoiceId}`), {
              uid: user.uid, customerId: String(id), customerName: customer.name || '', amount: outstanding,
              totalAmount: nn(net), paidAmount: payAmount, balance: outstanding, status: 'pending',
              date: dateStr, timestamp: now.getTime(), invoiceId, invoiceNo, synced: 1, createdAt: serverTimestamp()
            }).catch(() => {});
          }
        }, 10);
      }

      setTimeout(() => { fetchCustomerAndTxns(); fetchLoans(); fetchInvoices(); }, 400);
    } catch (e) {
      showToast('❌ ' + (e.message || e), 'error');
    } finally {
      setIsProcessing(false);
    }
  }, [customer, user, id, t, showToast, fetchCustomerAndTxns, fetchLoans, fetchInvoices]);

  const totalCredits = useMemo(() => transactions.filter(x => x.type === 'credit').reduce((s, x) => s + x.amount, 0), [transactions]);
  const totalPayments = useMemo(() => transactions.filter(x => x.type === 'payment').reduce((s, x) => s + x.amount, 0), [transactions]);
  const curBal = nn(customer?.currentBalance);
  const totalLoanOutstanding = useMemo(() => loans.reduce((s, l) => s + nn(l.balance ?? l.amount ?? 0), 0), [loans]);
  const totalInvoiceOutstanding = useMemo(() => invoices.reduce((s, inv) => s + nn(inv.outstanding ?? Math.max(0, nn(inv.netAmount) - nn(inv.payAmount))), 0), [invoices]);

  if (authLoading || loading) return <div style={styles.loadingContainer}>{t.loading}</div>;

  if (!user?.uid && !isPortalMode) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f8fafc', padding: 20 }}>
        <div style={{ background: 'white', borderRadius: 20, padding: 40, maxWidth: 400, width: '100%', textAlign: 'center', boxShadow: '0 10px 40px rgba(0,0,0,0.08)' }}>
          <div style={{ fontSize: 48, marginBottom: 16 }}>🔒</div>
          <h2 style={{ fontSize: 20, fontWeight: 800, color: '#1e293b', marginBottom: 8 }}>{t.loginRequired}</h2>
          <p style={{ fontSize: 14, color: '#64748b', marginBottom: 20 }}>{t.loginPrompt}</p>
          <a href="/" style={{ display: 'inline-block', padding: '12px 24px', background: '#3b82f6', color: 'white', borderRadius: 10, fontWeight: 700, textDecoration: 'none' }}>{t.loginBtn}</a>
        </div>
      </div>
    );
  }

  if (accessDenied) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f8fafc', padding: 20 }}>
        <div style={{ background: 'white', borderRadius: 20, padding: 40, maxWidth: 400, width: '100%', textAlign: 'center', boxShadow: '0 10px 40px rgba(0,0,0,0.08)' }}>
          <div style={{ fontSize: 48, marginBottom: 16 }}>⛔</div>
          <h2 style={{ fontSize: 20, fontWeight: 800, color: '#dc2626', marginBottom: 8 }}>{t.accessDenied}</h2>
          <p style={{ fontSize: 14, color: '#64748b', marginBottom: 20 }}>{t.accessDeniedMsg}</p>
          <button onClick={() => router.push('/customers')} style={{ padding: '12px 24px', background: '#3b82f6', color: 'white', borderRadius: 10, fontWeight: 700, border: 'none', cursor: 'pointer' }}>{t.backToCustomers}</button>
        </div>
      </div>
    );
  }

  if (!customer) return <div style={styles.loadingContainer}>Customer not found</div>;

  const waNumber = formatPhoneWithCode(customer.phone).replace('+', '');

  return (
    <div style={styles.container}>
      <Toast toast={toast} />

      {!isPortalMode && (
        <button onClick={() => router.push('/customers')} style={{ marginBottom: 16, padding: '8px 16px', background: '#f1f5f9', border: '1px solid #e2e8f0', borderRadius: 8, cursor: 'pointer', fontWeight: 600, fontSize: 13, color: '#475569' }}>
          {t.backToCustomers}
        </button>
      )}

      {/* ── HEADER CARD WITH EDIT ── */}
      <div style={styles.headerCard}>
        <div style={{ width: 90, height: 90, borderRadius: '50%', background: 'linear-gradient(135deg,#3b82f6,#6366f1)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontWeight: 'bold', color: 'white', fontSize: 32, marginBottom: 12 }}>
          {(customer.name || '?')[0].toUpperCase()}
        </div>
        <h1 style={{ margin: '0 0 4px', fontSize: 22 }}>{customer.name}</h1>
        <p style={{ margin: '0 0 2px', color: '#475569', fontWeight: 600 }}>{formatPhoneWithCode(customer.phone)}</p>
        {customer.address && <p style={{ margin: '0 0 2px', fontSize: 13, color: '#64748b' }}>📍 {customer.address}</p>}
        {(customer.email || customer.nic || customer.nicNo) && (
          <p style={{ margin: '0 0 4px', fontSize: 12, color: '#64748b' }}>
            {customer.email ? `✉️ ${customer.email}  ` : ''}{(customer.nic || customer.nicNo) ? `🪪 ${customer.nic || customer.nicNo}` : ''}
          </p>
        )}

        <div style={{ background: curBal > 0 ? '#fef2f2' : curBal < 0 ? '#eff6ff' : '#f0fdf4', border: `2px solid ${curBal > 0 ? '#fecaca' : curBal < 0 ? '#bfdbfe' : '#bbf7d0'}`, borderRadius: 12, padding: 15, margin: '10px 0', textAlign: 'center' }}>
          <small style={{ color: '#64748b' }}>{t.balance}</small>
          <h2 style={{ color: curBal > 0 ? '#dc2626' : curBal < 0 ? '#2563eb' : '#16a34a', fontSize: 32, margin: '5px 0' }}>Rs. {fmt(Math.abs(curBal))}</h2>
        </div>

        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
          <div style={{ flex: 1, background: '#fef2f2', padding: 8, borderRadius: 8, textAlign: 'center' }}><div style={{ fontSize: 10, color: '#dc2626', fontWeight: 600 }}>{t.totalCredits}</div><div style={{ fontSize: 14, fontWeight: 800, color: '#dc2626' }}>Rs.{fmt(totalCredits)}</div></div>
          <div style={{ flex: 1, background: '#f0fdf4', padding: 8, borderRadius: 8, textAlign: 'center' }}><div style={{ fontSize: 10, color: '#16a34a', fontWeight: 600 }}>{t.totalPayments}</div><div style={{ fontSize: 14, fontWeight: 800, color: '#16a34a' }}>Rs.{fmt(totalPayments)}</div></div>
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
          <div style={{ flex: 1, background: '#fffbeb', padding: 8, borderRadius: 8, textAlign: 'center', border: '1px solid #fde68a' }}><div style={{ fontSize: 10, color: '#92400e', fontWeight: 600 }}>{t.totalInvoices} ({invoices.length})</div><div style={{ fontSize: 13, fontWeight: 800, color: '#92400e' }}>Rs.{fmt(totalInvoiceOutstanding)} {t.balanceDue}</div></div>
          <div style={{ flex: 1, background: '#faf5ff', padding: 8, borderRadius: 8, textAlign: 'center', border: '1px solid #e9d5ff' }}><div style={{ fontSize: 10, color: '#7c3aed', fontWeight: 600 }}>{t.totalReturns} ({returnsList.length})</div><div style={{ fontSize: 13, fontWeight: 800, color: '#7c3aed' }}>Rs.{fmt(returnsList.reduce((s, r) => s + nn(r.totalAmount ?? r.amount ?? r.netAmount ?? 0), 0))}</div></div>
        </div>

        {!isPortalMode && (
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button onClick={() => setShowEdit(true)} style={{ flex: 1, padding: 10, background: '#dbeafe', color: '#1d4ed8', border: '1px solid #bfdbfe', borderRadius: 10, fontWeight: 800, cursor: 'pointer', fontSize: 13 }}>{t.editCustomer}</button>
            <a href={`tel:${customer.phone || ''}`} style={{ flex: 1, padding: 10, background: '#dcfce7', color: '#15803d', border: '1px solid #bbf7d0', borderRadius: 10, fontWeight: 800, cursor: 'pointer', fontSize: 13, textDecoration: 'none', textAlign: 'center' }}>{t.call}</a>
            <a href={`https://wa.me/${waNumber}`} target="_blank" rel="noreferrer" style={{ flex: 1, padding: 10, background: '#dcfce7', color: '#15803d', border: '1px solid #bbf7d0', borderRadius: 10, fontWeight: 800, cursor: 'pointer', fontSize: 13, textDecoration: 'none', textAlign: 'center' }}>{t.whatsapp}</a>
            <button onClick={handleDeleteCustomer} disabled={isProcessing} style={{ flex: 1, padding: 10, background: '#fee2e2', color: '#dc2626', border: '1px solid #fecaca', borderRadius: 10, fontWeight: 800, cursor: 'pointer', fontSize: 13 }}>{t.deleteCustomer}</button>
          </div>
        )}
      </div>

      {/* ── ACTION BUTTONS ── */}
      <div style={styles.actionGrid}>
        {!isPortalMode && (
          <>
            <button onClick={() => openModal('txn', { txnType: 'credit' })} style={styles.actionBtn('#fee2e2', '#dc2626')}>➕ {t.addCredit}</button>
            <button onClick={() => openModal('txn', { txnType: 'payment' })} style={styles.actionBtn('#dcfce7', '#16a34a')}>💰 {t.getPayment}</button>
            <button onClick={() => setShowQuickBill(true)} style={styles.actionBtn('#ede9fe', '#7c3aed')}>🧾 {t.newBill}</button>
          </>
        )}
      </div>

      {/* ── TABS ── */}
      <div style={{ display: 'flex', gap: 6, marginBottom: 12, overflowX: 'auto' }}>
        {[
          { key: 'txns', label: `${t.tabTxns} (${transactions.length})` },
          { key: 'loans', label: `${t.tabLoans} (${loans.length})` },
          { key: 'invoices', label: `${t.tabInvoices} (${invoices.length})` },
          { key: 'returns', label: `${t.tabReturns} (${returnsList.length})` },
        ].map(tab => (
          <button key={tab.key} onClick={() => setActiveTab(tab.key)}
            style={{
              flex: 1, whiteSpace: 'nowrap', padding: '10px 12px', borderRadius: 10, fontWeight: 800, fontSize: 13, cursor: 'pointer',
              background: activeTab === tab.key ? '#1e293b' : 'white', color: activeTab === tab.key ? 'white' : '#475569',
              border: '1px solid #e2e8f0'
            }}>
            {tab.label}
          </button>
        ))}
      </div>

      {/* ── TAB: TRANSACTIONS ── */}
      {activeTab === 'txns' && (
        <div style={styles.listContainer}>
          <h3 style={{ marginTop: 0 }}>📋 {t.transactionHistory}</h3>
          {transactions.length === 0 ? (
            <div style={{ padding: 30, textAlign: 'center', color: '#94a3b8' }}>{t.noTransactions}</div>
          ) : transactions.map((txn, i) => (
            <div key={txn.id + '_' + i} style={{ padding: 14, borderBottom: '1px solid #e2e8f0', background: txn.type === 'payment' ? '#f0fdf4' : '#fff', borderRadius: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 800, color: '#1e293b', fontSize: 14 }}>{txn.date} <span style={{ fontWeight: 400, color: '#64748b', fontSize: 12 }}>⏱ {txn.time}</span></div>
                  <div style={{ fontSize: 13, color: '#334155', marginTop: 4 }}>{txn.note}</div>
                  <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>{txn.source} {txn.invoiceNo ? `• ${txn.invoiceNo}` : ''}</div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontWeight: 900, fontSize: 17, color: txn.type === 'credit' ? '#dc2626' : '#16a34a' }}>
                    {txn.type === 'credit' ? '+' : '-'}Rs. {fmt(txn.amount)}
                  </div>
                  <div style={{ fontSize: 11, marginTop: 4, fontWeight: 'bold', color: '#475569' }}>{t.runningBalance}: Rs. {fmt(txn.runningBalance)}</div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ── TAB: LOANS ── */}
      {activeTab === 'loans' && (
        <div style={styles.listContainer}>
          <h3 style={{ marginTop: 0 }}>💰 {t.tabLoans} — {t.outstandingLabel}: Rs.{fmt(totalLoanOutstanding)}</h3>
          {loans.length === 0 ? (
            <div style={{ padding: 30, textAlign: 'center', color: '#94a3b8' }}>{t.noLoans}</div>
          ) : loans.map((ln, i) => {
            const bal = nn(ln.balance ?? ln.amount ?? 0);
            const isPaid = bal <= 0 || ln.status === 'paid';
            return (
              <div key={ln.id + '_' + i} style={{ padding: 14, borderBottom: '1px solid #e2e8f0', background: isPaid ? '#f0fdf4' : '#fffbeb', borderRadius: 8, marginBottom: 6, border: '1px solid #f1f5f9' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 800, fontSize: 13 }}>{ln.date || ''} {ln.invoiceNo ? `• 🧾 ${ln.invoiceNo}` : ''}</div>
                    <div style={{ fontSize: 12, color: '#475569', marginTop: 4 }}>{ln.note || ln.description || ''}</div>
                    <div style={{ fontSize: 11, color: '#64748b', marginTop: 4 }}>{t.paid}: Rs.{fmt(ln.paidAmount ?? 0)} • Total: Rs.{fmt(ln.totalAmount ?? ln.amount ?? 0)}</div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontWeight: 900, fontSize: 16, color: isPaid ? '#16a34a' : '#dc2626' }}>Rs.{fmt(bal)}</div>
                    <div style={{ fontSize: 11, fontWeight: 800, marginTop: 4, background: isPaid ? '#16a34a' : '#f59e0b', color: 'white', padding: '2px 8px', borderRadius: 20, display: 'inline-block' }}>{isPaid ? t.loanStatusPaid : t.loanStatusPending}</div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ── TAB: INVOICES ── */}
      {activeTab === 'invoices' && (
        <div style={styles.listContainer}>
          <h3 style={{ marginTop: 0 }}>🧾 {t.tabInvoices} — {t.balanceDue}: Rs.{fmt(totalInvoiceOutstanding)}</h3>
          {invoices.length === 0 ? (
            <div style={{ padding: 30, textAlign: 'center', color: '#94a3b8' }}>{t.noInvoices}</div>
          ) : invoices.map((inv, i) => {
            const net = nn(inv.netAmount ?? inv.total ?? 0);
            const paid = nn(inv.payAmount ?? inv.paidAmount ?? 0);
            const due = nn(inv.outstanding ?? Math.max(0, net - paid));
            return (
              <div key={inv.id + '_' + i} style={{ padding: 14, border: '1px solid #e2e8f0', borderRadius: 10, marginBottom: 8, background: '#f8fafc' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center' }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 900, fontSize: 14, color: '#1e293b' }}>🧾 {inv.invoiceNo || inv.invoiceCode || inv.id}</div>
                    <div style={{ fontSize: 12, color: '#64748b' }}>{inv.date || ''} {inv.time ? `• ${inv.time}` : ''} • {(inv.items || []).length} items</div>
                    <div style={{ fontSize: 12, marginTop: 4 }}>Total: <strong>Rs.{fmt(net)}</strong> • {t.paid}: <strong style={{ color: '#16a34a' }}>Rs.{fmt(paid)}</strong> • {t.balanceDue}: <strong style={{ color: due > 0 ? '#dc2626' : '#16a34a' }}>Rs.{fmt(due)}</strong></div>
                  </div>
                  <button onClick={() => setSelectedInvoice(inv)} style={{ padding: '8px 12px', background: '#1e293b', color: 'white', border: 'none', borderRadius: 8, fontWeight: 800, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }}>{t.printBill}</button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ── TAB: RETURNS ── */}
      {activeTab === 'returns' && (
        <div style={styles.listContainer}>
          <h3 style={{ marginTop: 0 }}>↩️ {t.tabReturns}</h3>
          {returnsList.length === 0 ? (
            <div style={{ padding: 30, textAlign: 'center', color: '#94a3b8' }}>{t.noReturns}</div>
          ) : returnsList.map((rt, i) => (
            <div key={rt.id + '_' + i} style={{ padding: 14, border: '1px solid #e2e8f0', borderRadius: 10, marginBottom: 8, background: '#fff' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 800, fontSize: 13 }}>↩️ {rt.returnNo || rt.invoiceNo || rt.id}</div>
                  <div style={{ fontSize: 12, color: '#64748b' }}>{rt.date || ''} {rt.time ? `• ${rt.time}` : ''}</div>
                  <div style={{ fontSize: 12, color: '#475569', marginTop: 4 }}>{rt.reason || rt.note || rt.description || ''}</div>
                  {Array.isArray(rt.items) && rt.items.length > 0 && (
                    <div style={{ fontSize: 11, color: '#64748b', marginTop: 4 }}>{rt.items.map(it => `${it.name || 'Item'} x${it.qty || it.quantity || 1}`).join(', ')}</div>
                  )}
                </div>
                <div style={{ textAlign: 'right', fontWeight: 900, fontSize: 15, color: '#7c3aed' }}>Rs.{fmt(rt.totalAmount ?? rt.amount ?? rt.netAmount ?? 0)}</div>
              </div>
            </div>
          ))}
        </div>
      )}

      <TransactionModal
        show={modals.txn} type={modals.txnType} customer={customer}
        onClose={() => closeModal('txn')} onConfirm={handleTransactionConfirm}
        isProcessing={isProcessing} bankAccounts={bankAccounts} bankLoading={bankLoading} t={t} lang={lang}
      />

      <EditCustomerModal
        show={showEdit} customer={customer}
        onClose={() => setShowEdit(false)} onSave={handleEditSave}
        isProcessing={isProcessing} t={t}
      />

      <QuickBillModal
        show={showQuickBill} customer={customer} allItems={allItems}
        onClose={() => setShowQuickBill(false)} onConfirm={handleQuickBillConfirm}
        isProcessing={isProcessing} t={t}
      />

      {receiptInvoice && <InvoiceOutputManager invoice={receiptInvoice} onClose={() => setReceiptInvoice(null)} initialMode="whatsapp" />}
      {selectedInvoice && <InvoiceOutputManager invoice={selectedInvoice} onClose={() => setSelectedInvoice(null)} initialMode="print" />}
    </div>
  );
}

/* ─── STYLES ─────────────────────────────────────────────── */
const styles = {
  container: { padding: 20, maxWidth: 900, margin: '0 auto', fontFamily: 'sans-serif', paddingBottom: 50 },
  loadingContainer: { padding: 40, textAlign: 'center', color: '#64748b', fontSize: 16 },
  headerCard: { textAlign: 'center', padding: 24, background: 'linear-gradient(135deg,#f8fafc,#f1f5f9)', borderRadius: 16, marginBottom: 16, border: '2px solid #e2e8f0' },
  actionGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 12, marginBottom: 14 },
  actionBtn: (bg, color) => ({ padding: 14, background: bg, color, border: 'none', borderRadius: 12, fontWeight: 800, cursor: 'pointer', fontSize: 14, display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'center' }),
  listContainer: { background: 'white', padding: 18, borderRadius: 16, border: '1px solid #e2e8f0', boxShadow: '0 4px 15px rgba(0,0,0,0.05)' },
  modalOverlay: { position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 2000, padding: 12 },
  modal: { background: 'white', padding: 25, borderRadius: 16, width: '100%', maxWidth: 400 },
  input: { width: '100%', padding: 12, border: '2px solid #e2e8f0', borderRadius: 10, marginBottom: 12, fontSize: 14, boxSizing: 'border-box' },
  formLabel: { display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 5, color: '#334155' },
};