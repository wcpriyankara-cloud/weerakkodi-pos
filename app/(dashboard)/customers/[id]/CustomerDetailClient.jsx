'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useUserAuth } from '@/context/UserContext';
import { localDb } from '@/lib/dexieDb';
import { db } from '@/lib/firebase';
import { 
  collection, 
  query, 
  where, 
  getDocs, 
  doc, 
  updateDoc, 
  addDoc, 
  serverTimestamp 
} from 'firebase/firestore';

// ✅ InvoiceOutputManager සෘජුවම සම්බන්ධ කිරීම
import InvoiceOutputManager from '@/components/InvoiceOutputManager';

export default function CustomerDetailClient({ customerId, lang = 'si', onClose }) {
  const { user } = useUserAuth();
  const cleanUid = user?.uid || 'anonymous';

  // Core Data States
  const [customer, setCustomer] = useState(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('invoices'); // 'overview' | 'invoices' | 'ledger' | 'loans'

  // Records Lists
  const [invoices, setInvoices] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [loans, setLoans] = useState([]);

  // ✅ InvoiceOutputManager Modal Control State
  const [selectedPrintRecord, setSelectedPrintRecord] = useState(null);

  // Quick Action Modals
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [loanModalOpen, setLoanModalOpen] = useState(false);

  // Form Inputs
  const [payAmount, setPayAmount] = useState('');
  const [payNote, setPayNote] = useState('');
  const [loanAmount, setLoanAmount] = useState('');
  const [loanNote, setLoanNote] = useState('');

  // Photo Upload Ref
  const fileInputRef = useRef(null);
  const [photoUploading, setPhotoUploading] = useState(false);

  // -------------------------------------------------------------
  // 1. Fetch Customer, Invoices, Transactions, and Loans
  // -------------------------------------------------------------
  const loadCustomerData = async () => {
    if (!customerId || !cleanUid) return;
    setLoading(true);

    try {
      let foundCustomer = null;

      // 1.1 Try Local Dexie First
      if (localDb?.customers) {
        foundCustomer = await localDb.customers.get(String(customerId));
        if (!foundCustomer && !isNaN(Number(customerId))) {
          foundCustomer = await localDb.customers.get(Number(customerId));
        }
        if (!foundCustomer) {
          foundCustomer = await localDb.customers
            .filter(c => (String(c.id) === String(customerId) || String(c.customerId) === String(customerId)) && c.uid === cleanUid)
            .first();
        }
      }

      // 1.2 Try Cloud Firestore fallback
      if (!foundCustomer && db) {
        try {
          const q = query(collection(db, 'customers'), where('uid', '==', cleanUid));
          const snap = await getDocs(q);
          const matched = snap.docs.find(d => d.id === String(customerId) || d.data().id === customerId);
          if (matched) {
            foundCustomer = { id: matched.id, ...matched.data() };
          }
        } catch (err) {
          console.warn('Cloud customer lookup fallback error:', err);
        }
      }

      setCustomer(foundCustomer || null);

      if (foundCustomer) {
        const custIdStr = String(foundCustomer.id);
        const custNameStr = String(foundCustomer.name || '').toLowerCase();

        // 1.3 Fetch Invoices / Bills
        let loadedInvoices = [];
        if (localDb?.sales) {
          const localSales = await localDb.sales
            .filter(s => s.uid === cleanUid && (
              String(s.customerId) === custIdStr || 
              (s.customerName && s.customerName.toLowerCase() === custNameStr)
            ))
            .toArray();
          loadedInvoices = localSales;
        }
        if (loadedInvoices.length === 0 && db) {
          try {
            const sq = query(
              collection(db, 'sales'),
              where('uid', '==', cleanUid),
              where('customerId', '==', custIdStr)
            );
            const sSnap = await getDocs(sq);
            loadedInvoices = sSnap.docs.map(d => ({ id: d.id, ...d.data() }));
          } catch (e) {
            console.warn('Cloud invoice fetch error:', e);
          }
        }
        loadedInvoices.sort((a, b) => new Date(b.date || b.createdAt || 0) - new Date(a.date || a.createdAt || 0));
        setInvoices(loadedInvoices);

        // 1.4 Fetch Transactions / Ledger
        let loadedTrans = [];
        if (localDb?.transactions) {
          loadedTrans = await localDb.transactions
            .filter(t => t.uid === cleanUid && (String(t.customerId) === custIdStr || t.customerName === foundCustomer.name))
            .toArray();
        }
        loadedTrans.sort((a, b) => new Date(b.date || b.createdAt || 0) - new Date(a.date || a.createdAt || 0));
        setTransactions(loadedTrans);

        // 1.5 Fetch Loans / Credits
        let loadedLoans = [];
        if (localDb?.loans) {
          loadedLoans = await localDb.loans
            .filter(l => l.uid === cleanUid && (String(l.customerId) === custIdStr || l.customerName === foundCustomer.name))
            .toArray();
        }
        loadedLoans.sort((a, b) => new Date(b.date || b.createdAt || 0) - new Date(a.date || a.createdAt || 0));
        setLoans(loadedLoans);
      }
    } catch (err) {
      console.error('Error loading customer profile:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadCustomerData();
  }, [customerId, cleanUid]);

  // -------------------------------------------------------------
  // 2. Format Date and Time Helper (දිනය සහ වේලාව)
  // -------------------------------------------------------------
  const formatDateTimeParts = (val) => {
    if (!val) return { date: '—', time: '—' };
    try {
      let d;
      if (val?.toDate && typeof val.toDate === 'function') {
        d = val.toDate();
      } else if (typeof val === 'number' || typeof val === 'string') {
        d = new Date(val);
      } else {
        d = new Date();
      }
      if (isNaN(d.getTime())) return { date: String(val), time: '' };

      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      
      let hours = d.getHours();
      const minutes = String(d.getMinutes()).padStart(2, '0');
      const seconds = String(d.getSeconds()).padStart(2, '0');
      const ampm = hours >= 12 ? 'PM' : 'AM';
      hours = hours % 12 || 12;
      const formattedHours = String(hours).padStart(2, '0');

      return {
        date: `${year}-${month}-${day}`,
        time: `${formattedHours}:${minutes}:${seconds} ${ampm}`
      };
    } catch {
      return { date: String(val), time: '' };
    }
  };

  // -------------------------------------------------------------
  // 3. Handlers to Open InvoiceOutputManager for Any Record
  // -------------------------------------------------------------
  
  // A) බිල්පතක් Print කිරීමට (Invoice)
  const handleOpenPrintForInvoice = (inv) => {
    const totalVal = Number(inv.grandTotal || inv.finalAmount || inv.total || 0);
    const paidVal = Number(inv.paidAmount || inv.cashTendered || 0);
    
    const formattedData = {
      ...inv,
      id: inv.id || inv.invoiceNo,
      invoiceNumber: inv.invoiceNo || inv.invoiceNumber || inv.id,
      customerName: inv.customerName || customer?.name || 'නම සඳහන් නොවේ',
      customerPhone: inv.customerPhone || customer?.phone || '',
      customerAddress: inv.customerAddress || customer?.address || '',
      date: inv.date || inv.createdAt || new Date().toISOString(),
      grandTotal: totalVal,
      total: totalVal,
      paidAmount: paidVal,
      balance: Math.max(0, totalVal - paidVal),
      items: Array.isArray(inv.items) && inv.items.length > 0 ? inv.items : [
        {
          name: 'විකිණුම් බිල්පත (General Sale)',
          quantity: 1,
          qty: 1,
          price: totalVal,
          total: totalVal
        }
      ],
      type: 'INVOICE'
    };
    setSelectedPrintRecord(formattedData);
  };

  // B) ගනුදෙනු ඉතිහාසයේ Record එකක් Print කිරීමට (Payment / Debt)
  const handleOpenPrintForTransaction = (tx) => {
    const isCredit = tx.type === 'CREDIT' || tx.credit;
    const amountVal = Number(tx.amount || 0);
    const prevBal = Number(tx.previousBalance || 0);
    const newBal = Number(tx.newBalance || 0);

    const formattedData = {
      id: tx.id || `TX-${Date.now()}`,
      invoiceNumber: `REC-${String(tx.id || Date.now()).slice(-6)}`,
      customerName: customer?.name || 'පාරිභෝගිකයා',
      customerPhone: customer?.phone || '',
      customerAddress: customer?.address || '',
      date: tx.date || tx.createdAt || new Date().toISOString(),
      type: isCredit ? 'PAYMENT' : 'CREDIT',
      paymentType: isCredit ? 'මුදල් ලැබීම (Payment)' : 'ණය එකතු කිරීම (Debt)',
      grandTotal: amountVal,
      total: amountVal,
      paidAmount: isCredit ? amountVal : 0,
      previousBalance: prevBal,
      newBalance: newBal,
      note: tx.note || tx.description || '',
      items: [
        {
          name: tx.note || (isCredit ? 'ණය පියවීම / මුදල් ලැබීම' : 'ණය මුදලක් එකතු කිරීම'),
          qty: 1,
          quantity: 1,
          price: amountVal,
          total: amountVal
        }
      ]
    };
    setSelectedPrintRecord(formattedData);
  };

  // C) ණය ලේඛනයේ Record එකක් Print කිරීමට (Loan Record)
  const handleOpenPrintForLoan = (loan) => {
    const loanAmt = Number(loan.amount || 0);
    const formattedData = {
      id: loan.id || `LN-${Date.now()}`,
      invoiceNumber: `LOAN-${String(loan.id || Date.now()).slice(-6)}`,
      customerName: customer?.name || 'පාරිභෝගිකයා',
      customerPhone: customer?.phone || '',
      customerAddress: customer?.address || '',
      date: loan.date || loan.createdAt || new Date().toISOString(),
      type: 'LOAN',
      grandTotal: loanAmt,
      total: loanAmt,
      paidAmount: 0,
      balance: Number(loan.balance || loanAmt),
      note: loan.note || loan.description || 'පාරිභෝගික ණය මුදලක් නිකුත් කිරීම',
      items: [
        {
          name: loan.note || 'ණය මුදල (Credit / Loan Entry)',
          qty: 1,
          quantity: 1,
          price: loanAmt,
          total: loanAmt
        }
      ]
    };
    setSelectedPrintRecord(formattedData);
  };

  // -------------------------------------------------------------
  // 4. Customer Photo Upload & Resize
  // -------------------------------------------------------------
  const handlePhotoSelect = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      alert('කරුණාකර වලංගු පින්තූර ගොනුවක් (JPG/PNG) තෝරන්න.');
      return;
    }

    setPhotoUploading(true);
    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = async () => {
        const canvas = document.createElement('canvas');
        const MAX_WIDTH = 400;
        const scaleSize = MAX_WIDTH / img.width;
        canvas.width = MAX_WIDTH;
        canvas.height = img.height * scaleSize;

        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const compressedBase64 = canvas.toDataURL('image/jpeg', 0.85);

        try {
          const updatedCustomer = { ...customer, photoUrl: compressedBase64, updatedAt: new Date().toISOString() };
          setCustomer(updatedCustomer);

          if (localDb?.customers) {
            await localDb.customers.put(updatedCustomer);
          }
          if (db && customer?.id) {
            try {
              const docRef = doc(db, 'customers', String(customer.id));
              await updateDoc(docRef, { photoUrl: compressedBase64, updatedAt: serverTimestamp() });
            } catch (cErr) {
              console.warn('Cloud photo sync failed:', cErr);
            }
          }
          alert('පාරිභෝගිකයාගේ පින්තූරය සාර්ථකව සුරකින ලදී!');
        } catch (err) {
          console.error('Photo save error:', err);
        } finally {
          setPhotoUploading(false);
        }
      };
      img.src = event.target.result;
    };
    reader.readAsDataURL(file);
  };

  // -------------------------------------------------------------
  // 5. Live Balance Calculations
  // -------------------------------------------------------------
  const currentBalance = Number(customer?.balance || customer?.creditBalance || 0);
  const numPay = parseFloat(payAmount) || 0;
  const calculatedBalanceAfterPay = Math.max(0, currentBalance - numPay);

  const numLoan = parseFloat(loanAmount) || 0;
  const calculatedBalanceAfterLoan = currentBalance + numLoan;

  // -------------------------------------------------------------
  // 6. Save Payment (මුදල් ලබාගැනීම)
  // -------------------------------------------------------------
  const handleSavePayment = async (e) => {
    e.preventDefault();
    if (!numPay || numPay <= 0) {
      alert('කරුණාකර වලංගු මුදලක් ඇතුළත් කරන්න.');
      return;
    }

    try {
      const oldBal = currentBalance;
      const newBal = calculatedBalanceAfterPay;
      const nowIso = new Date().toISOString();

      const newTx = {
        uid: cleanUid,
        customerId: String(customer.id),
        customerName: customer.name,
        type: 'CREDIT',
        amount: numPay,
        previousBalance: oldBal,
        newBalance: newBal,
        note: payNote || 'මුදල් ලබාගැනීම (Payment Received)',
        date: nowIso,
        createdAt: nowIso
      };

      if (localDb?.transactions) {
        await localDb.transactions.add(newTx);
      }

      const updatedCustomer = {
        ...customer,
        balance: newBal,
        creditBalance: newBal,
        updatedAt: nowIso
      };
      if (localDb?.customers) {
        await localDb.customers.put(updatedCustomer);
      }

      if (db) {
        try {
          await addDoc(collection(db, 'transactions'), { ...newTx, createdAt: serverTimestamp() });
          const custRef = doc(db, 'customers', String(customer.id));
          await updateDoc(custRef, {
            balance: newBal,
            creditBalance: newBal,
            updatedAt: serverTimestamp()
          });
        } catch (cloudErr) {
          console.warn('Cloud sync error on payment:', cloudErr);
        }
      }

      setCustomer(updatedCustomer);
      setTransactions([newTx, ...transactions]);
      setPaymentModalOpen(false);
      setPayAmount('');
      setPayNote('');

      // Open InvoiceOutputManager immediately
      handleOpenPrintForTransaction(newTx);
    } catch (err) {
      console.error('Payment saving failed:', err);
      alert('මුදල් සුරැකීමේදී දෝෂයක් සිදුවිය.');
    }
  };

  // -------------------------------------------------------------
  // 7. Save New Debt (ණය එකතු කිරීම)
  // -------------------------------------------------------------
  const handleSaveLoan = async (e) => {
    e.preventDefault();
    if (!numLoan || numLoan <= 0) {
      alert('කරුණාකර වලංගු ණය මුදලක් ඇතුළත් කරන්න.');
      return;
    }

    try {
      const oldBal = currentBalance;
      const newBal = calculatedBalanceAfterLoan;
      const nowIso = new Date().toISOString();

      const newTx = {
        uid: cleanUid,
        customerId: String(customer.id),
        customerName: customer.name,
        type: 'DEBIT',
        amount: numLoan,
        previousBalance: oldBal,
        newBalance: newBal,
        note: loanNote || 'ණය එකතු කිරීම (Add Debt)',
        date: nowIso,
        createdAt: nowIso
      };

      const newLoanEntry = {
        uid: cleanUid,
        customerId: String(customer.id),
        customerName: customer.name,
        amount: numLoan,
        balance: numLoan,
        status: 'UNPAID',
        note: loanNote || 'අලුත් ණය එකතු කිරීම',
        date: nowIso,
        createdAt: nowIso
      };

      if (localDb?.transactions) await localDb.transactions.add(newTx);
      if (localDb?.loans) await localDb.loans.add(newLoanEntry);

      const updatedCustomer = {
        ...customer,
        balance: newBal,
        creditBalance: newBal,
        updatedAt: nowIso
      };
      if (localDb?.customers) await localDb.customers.put(updatedCustomer);

      if (db) {
        try {
          await addDoc(collection(db, 'transactions'), { ...newTx, createdAt: serverTimestamp() });
          await addDoc(collection(db, 'loans'), { ...newLoanEntry, createdAt: serverTimestamp() });
          const custRef = doc(db, 'customers', String(customer.id));
          await updateDoc(custRef, {
            balance: newBal,
            creditBalance: newBal,
            updatedAt: serverTimestamp()
          });
        } catch (cloudErr) {
          console.warn('Cloud sync error on adding loan:', cloudErr);
        }
      }

      setCustomer(updatedCustomer);
      setTransactions([newTx, ...transactions]);
      setLoans([newLoanEntry, ...loans]);
      setLoanModalOpen(false);
      setLoanAmount('');
      setLoanNote('');

      // Open InvoiceOutputManager immediately
      handleOpenPrintForLoan(newLoanEntry);
    } catch (err) {
      console.error('Loan saving failed:', err);
      alert('ණය සුරැකීමේදී දෝෂයක් සිදුවිය.');
    }
  };

  // Loading State
  if (loading) {
    return (
      <div style={{ padding: '50px', textAlign: 'center', color: '#64748b' }}>
        <div style={{ display: 'inline-block', width: '32px', height: '32px', border: '3px solid #cbd5e1', borderTopColor: '#0284c7', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }}></div>
        <div style={{ marginTop: '12px', fontWeight: 'bold' }}>පාරිභෝගික ගිණුම් විස්තර පූරණය වෙමින් පවතී...</div>
        <style>{`@keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }`}</style>
      </div>
    );
  }

  // Not Found State
  if (!customer) {
    return (
      <div style={{ padding: '30px', textAlign: 'center', color: '#dc2626' }}>
        <h3>⚠️ පාරිභෝගිකයා හමු නොවීය!</h3>
        <p style={{ color: '#64748b' }}>අංක {customerId} දරන පාරිභෝගික ගිණුමක් හමු නොවීය.</p>
        {onClose && (
          <button onClick={onClose} style={{ padding: '8px 18px', background: '#334155', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer' }}>
            ✕ වසන්න
          </button>
        )}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: '#f8fafc', color: '#1e293b' }}>
      
      {/* ----------------- Top Header Profile ----------------- */}
      <div style={{ background: '#ffffff', borderBottom: '1px solid #e2e8f0', padding: '16px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '15px' }}>
        
        {/* Profile Avatar with Photo Upload */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <div style={{ position: 'relative', width: '68px', height: '68px' }}>
            <div 
              style={{
                width: '68px',
                height: '68px',
                borderRadius: '50%',
                overflow: 'hidden',
                background: '#f1f5f9',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                border: '2px solid #0284c7',
                boxShadow: '0 2px 6px rgba(0,0,0,0.08)'
              }}
            >
              {customer.photoUrl ? (
                <img src={customer.photoUrl} alt={customer.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              ) : (
                <span style={{ fontSize: '26px', fontWeight: 'bold', color: '#0284c7' }}>
                  {(customer.name || 'C')[0].toUpperCase()}
                </span>
              )}
            </div>

            <button
              onClick={() => fileInputRef.current?.click()}
              title="පාරිභෝගිකයාගේ පින්තූරයක් ඇතුලත් කරන්න"
              disabled={photoUploading}
              style={{
                position: 'absolute',
                bottom: '-2px',
                right: '-2px',
                background: '#0284c7',
                color: '#fff',
                border: '2px solid #fff',
                borderRadius: '50%',
                width: '26px',
                height: '26px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                fontSize: '12px'
              }}
            >
              {photoUploading ? '⏳' : '📷'}
            </button>
            <input ref={fileInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handlePhotoSelect} />
          </div>

          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <h2 style={{ margin: 0, fontSize: '20px', fontWeight: '800', color: '#0f172a' }}>{customer.name}</h2>
              <span style={{ fontSize: '11px', background: '#e0f2fe', color: '#0369a1', padding: '2px 8px', borderRadius: '12px', fontWeight: 'bold' }}>
                #{customer.id}
              </span>
            </div>
            <div style={{ fontSize: '13px', color: '#64748b', marginTop: '3px', display: 'flex', gap: '15px', flexWrap: 'wrap' }}>
              <span>📞 {customer.phone || 'දුරකථන අංකයක් නැත'}</span>
              <span>📍 {customer.address || 'ලිපිනයක් නැත'}</span>
              {customer.nic && <span>🪪 {customer.nic}</span>}
            </div>
          </div>
        </div>

        {/* Action Controls */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          
          <div style={{ background: currentBalance > 0 ? '#fef2f2' : '#f0fdf4', border: `1px solid ${currentBalance > 0 ? '#fecaca' : '#bbf7d0'}`, borderRadius: '8px', padding: '6px 14px', textAlign: 'right' }}>
            <div style={{ fontSize: '11px', color: currentBalance > 0 ? '#991b1b' : '#166534', fontWeight: 'bold' }}>වත්මන් ණය ශේෂය</div>
            <div style={{ fontSize: '18px', fontWeight: '800', color: currentBalance > 0 ? '#dc2626' : '#15803d' }}>
              රු. {currentBalance.toLocaleString('en-US', { minimumFractionDigits: 2 })}
            </div>
          </div>

          {/* Quick Pay */}
          <button
            onClick={() => setPaymentModalOpen(true)}
            style={{
              background: '#16a34a',
              color: '#fff',
              border: 'none',
              borderRadius: '8px',
              padding: '9px 14px',
              fontWeight: 'bold',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '13px'
            }}
          >
            💵 මුදල් ලබාගැනීම
          </button>

          {/* Add Debt */}
          <button
            onClick={() => setLoanModalOpen(true)}
            style={{
              background: '#ea580c',
              color: '#fff',
              border: 'none',
              borderRadius: '8px',
              padding: '9px 14px',
              fontWeight: 'bold',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '13px'
            }}
          >
            ➕ ණය එකතු කිරීම
          </button>

          {onClose && (
            <button
              onClick={onClose}
              style={{
                background: '#f1f5f9',
                border: '1px solid #cbd5e1',
                color: '#475569',
                borderRadius: '8px',
                padding: '9px 12px',
                fontWeight: 'bold',
                cursor: 'pointer',
                fontSize: '13px'
              }}
            >
              ✕ වසන්න
            </button>
          )}
        </div>
      </div>

      {/* ----------------- Navigation Tabs ----------------- */}
      <div style={{ background: '#ffffff', borderBottom: '1px solid #e2e8f0', padding: '0 20px', display: 'flex', gap: '20px' }}>
        <button
          onClick={() => setActiveTab('invoices')}
          style={{
            padding: '12px 6px',
            background: 'none',
            border: 'none',
            borderBottom: activeTab === 'invoices' ? '3px solid #0284c7' : '3px solid transparent',
            color: activeTab === 'invoices' ? '#0284c7' : '#64748b',
            fontWeight: activeTab === 'invoices' ? 'bold' : 'normal',
            cursor: 'pointer',
            fontSize: '14px'
          }}
        >
          🧾 බිල්පත් ({invoices.length})
        </button>

        <button
          onClick={() => setActiveTab('ledger')}
          style={{
            padding: '12px 6px',
            background: 'none',
            border: 'none',
            borderBottom: activeTab === 'ledger' ? '3px solid #0284c7' : '3px solid transparent',
            color: activeTab === 'ledger' ? '#0284c7' : '#64748b',
            fontWeight: activeTab === 'ledger' ? 'bold' : 'normal',
            cursor: 'pointer',
            fontSize: '14px'
          }}
        >
          📜 ගනුදෙනු ඉතිහාසය ({transactions.length})
        </button>

        <button
          onClick={() => setActiveTab('loans')}
          style={{
            padding: '12px 6px',
            background: 'none',
            border: 'none',
            borderBottom: activeTab === 'loans' ? '3px solid #0284c7' : '3px solid transparent',
            color: activeTab === 'loans' ? '#0284c7' : '#64748b',
            fontWeight: activeTab === 'loans' ? 'bold' : 'normal',
            cursor: 'pointer',
            fontSize: '14px'
          }}
        >
          💳 ණය විස්තර ({loans.length})
        </button>

        <button
          onClick={() => setActiveTab('overview')}
          style={{
            padding: '12px 6px',
            background: 'none',
            border: 'none',
            borderBottom: activeTab === 'overview' ? '3px solid #0284c7' : '3px solid transparent',
            color: activeTab === 'overview' ? '#0284c7' : '#64748b',
            fontWeight: activeTab === 'overview' ? 'bold' : 'normal',
            cursor: 'pointer',
            fontSize: '14px'
          }}
        >
          📊 දළ විශ්ලේෂණය
        </button>
      </div>

      {/* ----------------- Records Container ----------------- */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '18px' }}>

        {/* ======================================================== */}
        {/* 1. බිල්පත් (INVOICES) RECORDS TABLE                       */}
        {/* ======================================================== */}
        {activeTab === 'invoices' && (
          <div style={{ background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0', padding: '16px', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
            <h3 style={{ margin: '0 0 14px 0', fontSize: '16px', color: '#0f172a' }}>පාරිභෝගික බිල්පත් (Customer Invoices)</h3>

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
                <thead>
                  <tr style={{ background: '#f1f5f9', color: '#475569', borderBottom: '2px solid #e2e8f0' }}>
                    <th style={{ padding: '10px 12px' }}>බිල්පත් අංකය</th>
                    <th style={{ padding: '10px 12px' }}>දිනය</th>
                    <th style={{ padding: '10px 12px' }}>වේලාව</th>
                    <th style={{ padding: '10px 12px' }}>අයිතම ගණන</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>මුළු මුදල</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>ගෙවූ මුදල</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>ණය මුදල</th>
                    <th style={{ padding: '10px 12px', textAlign: 'center' }}>ක්‍රියාව (Action)</th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.length === 0 ? (
                    <tr>
                      <td colSpan="8" style={{ padding: '30px', textAlign: 'center', color: '#94a3b8' }}>
                        බිල්පත් කිසිවක් හමු නොවීය.
                      </td>
                    </tr>
                  ) : (
                    invoices.map((inv, idx) => {
                      const dt = formatDateTimeParts(inv.date || inv.createdAt);
                      const totalAmt = Number(inv.grandTotal || inv.finalAmount || inv.total || 0);
                      const paidAmt = Number(inv.paidAmount || inv.cashTendered || 0);
                      const creditAmt = Math.max(0, totalAmt - paidAmt);

                      return (
                        <tr key={inv.id || idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '10px 12px', fontWeight: 'bold', color: '#0284c7' }}>
                            #{inv.invoiceNo || inv.invoiceNumber || inv.id}
                          </td>
                          <td style={{ padding: '10px 12px', fontWeight: '600' }}>📅 {dt.date}</td>
                          <td style={{ padding: '10px 12px', color: '#475569' }}>⏰ {dt.time}</td>
                          <td style={{ padding: '10px 12px', color: '#64748b' }}>
                            {Array.isArray(inv.items) ? `${inv.items.length} අයිතම` : '1 අයිතමය'}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: '800', color: '#0f172a' }}>
                            රු. {totalAmt.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', color: '#16a34a', fontWeight: 'bold' }}>
                            රු. {paidAmt.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 'bold', color: creditAmt > 0 ? '#dc2626' : '#64748b' }}>
                            රු. {creditAmt.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                            {/* ✅ Print Button Opening InvoiceOutputManager */}
                            <button
                              onClick={() => handleOpenPrintForInvoice(inv)}
                              style={{
                                background: '#0284c7',
                                color: '#fff',
                                border: 'none',
                                borderRadius: '6px',
                                padding: '6px 12px',
                                cursor: 'pointer',
                                fontSize: '12px',
                                fontWeight: 'bold',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px'
                              }}
                            >
                              🖨️ Print
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ======================================================== */}
        {/* 2. ගනුදෙනු ඉතිහාසය (LEDGER TRANSACTIONS)                  */}
        {/* ======================================================== */}
        {activeTab === 'ledger' && (
          <div style={{ background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0', padding: '16px', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
            <h3 style={{ margin: '0 0 14px 0', fontSize: '16px', color: '#0f172a' }}>ගනුදෙනු ඉතිහාසය (Transactions History)</h3>

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
                <thead>
                  <tr style={{ background: '#f1f5f9', color: '#475569', borderBottom: '2px solid #e2e8f0' }}>
                    <th style={{ padding: '10px 12px' }}>දිනය</th>
                    <th style={{ padding: '10px 12px' }}>වේලාව</th>
                    <th style={{ padding: '10px 12px' }}>විස්තරය</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>ණය එකතු වීම් (+)</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>ලැබුණු මුදල් (-)</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>නව ශේෂය</th>
                    <th style={{ padding: '10px 12px', textAlign: 'center' }}>ක්‍රියාව (Action)</th>
                  </tr>
                </thead>
                <tbody>
                  {transactions.length === 0 ? (
                    <tr>
                      <td colSpan="7" style={{ padding: '30px', textAlign: 'center', color: '#94a3b8' }}>
                        ගනුදෙනු කිසිවක් සටහන්ව නොමැත.
                      </td>
                    </tr>
                  ) : (
                    transactions.map((tx, idx) => {
                      const dt = formatDateTimeParts(tx.date || tx.createdAt);
                      const isCredit = tx.type === 'CREDIT' || tx.credit;
                      const amt = Number(tx.amount || 0);

                      return (
                        <tr key={tx.id || idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '10px 12px', fontWeight: '600' }}>📅 {dt.date}</td>
                          <td style={{ padding: '10px 12px', color: '#475569' }}>⏰ {dt.time}</td>
                          <td style={{ padding: '10px 12px' }}>{tx.note || tx.description || (isCredit ? 'මුදල් ලැබීම' : 'ණය ලබාගැනීම')}</td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 'bold', color: '#dc2626' }}>
                            {!isCredit ? `රු. ${amt.toLocaleString('en-US', { minimumFractionDigits: 2 })}` : '—'}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 'bold', color: '#16a34a' }}>
                            {isCredit ? `රු. ${amt.toLocaleString('en-US', { minimumFractionDigits: 2 })}` : '—'}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 'bold' }}>
                            රු. {Number(tx.newBalance || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                            {/* ✅ Print Button Opening InvoiceOutputManager */}
                            <button
                              onClick={() => handleOpenPrintForTransaction(tx)}
                              style={{
                                background: '#0284c7',
                                color: '#fff',
                                border: 'none',
                                borderRadius: '6px',
                                padding: '6px 12px',
                                cursor: 'pointer',
                                fontSize: '12px',
                                fontWeight: 'bold',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px'
                              }}
                            >
                              🖨️ Print
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ======================================================== */}
        {/* 3. ණය ලේඛනය (LOANS & CREDIT)                              */}
        {/* ======================================================== */}
        {activeTab === 'loans' && (
          <div style={{ background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0', padding: '16px', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
            <h3 style={{ margin: '0 0 14px 0', fontSize: '16px', color: '#0f172a' }}>ණය ලේඛනය (Credit & Loans)</h3>

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
                <thead>
                  <tr style={{ background: '#f1f5f9', color: '#475569', borderBottom: '2px solid #e2e8f0' }}>
                    <th style={{ padding: '10px 12px' }}>දිනය</th>
                    <th style={{ padding: '10px 12px' }}>වේලාව</th>
                    <th style={{ padding: '10px 12px' }}>සටහන</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>ණය මුදල</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>ඉතිරි ශේෂය</th>
                    <th style={{ padding: '10px 12px', textAlign: 'center' }}>තත්ත්වය</th>
                    <th style={{ padding: '10px 12px', textAlign: 'center' }}>ක්‍රියාව (Action)</th>
                  </tr>
                </thead>
                <tbody>
                  {loans.length === 0 ? (
                    <tr>
                      <td colSpan="7" style={{ padding: '30px', textAlign: 'center', color: '#94a3b8' }}>
                        ණය සටහන් කිසිවක් හමු නොවීය.
                      </td>
                    </tr>
                  ) : (
                    loans.map((loan, idx) => {
                      const dt = formatDateTimeParts(loan.date || loan.createdAt);
                      const loanAmt = Number(loan.amount || 0);

                      return (
                        <tr key={loan.id || idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '10px 12px', fontWeight: '600' }}>📅 {dt.date}</td>
                          <td style={{ padding: '10px 12px', color: '#475569' }}>⏰ {dt.time}</td>
                          <td style={{ padding: '10px 12px' }}>{loan.note || loan.description || 'ණය ලබාගැනීම'}</td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 'bold', color: '#dc2626' }}>
                            රු. {loanAmt.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 'bold' }}>
                            රු. {Number(loan.balance || loanAmt).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                            <span style={{ fontSize: '11px', padding: '3px 8px', borderRadius: '10px', background: '#fee2e2', color: '#b91c1c', fontWeight: 'bold' }}>
                              {loan.status || 'UNPAID'}
                            </span>
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                            {/* ✅ Print Button Opening InvoiceOutputManager */}
                            <button
                              onClick={() => handleOpenPrintForLoan(loan)}
                              style={{
                                background: '#0284c7',
                                color: '#fff',
                                border: 'none',
                                borderRadius: '6px',
                                padding: '6px 12px',
                                cursor: 'pointer',
                                fontSize: '12px',
                                fontWeight: 'bold',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px'
                              }}
                            >
                              🖨️ Print
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ======================================================== */}
        {/* 4. දළ විශ්ලේෂණය (OVERVIEW)                                */}
        {/* ======================================================== */}
        {activeTab === 'overview' && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '16px' }}>
            <div style={{ background: '#fff', padding: '18px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '13px', color: '#64748b' }}>සම්පූර්ණ මිලදී ගැනීම්</div>
              <div style={{ fontSize: '22px', fontWeight: '800', color: '#0f172a', marginTop: '6px' }}>
                රු. {invoices.reduce((acc, cur) => acc + Number(cur.grandTotal || cur.finalAmount || cur.total || 0), 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}
              </div>
              <div style={{ fontSize: '12px', color: '#0284c7', marginTop: '4px' }}>බිල්පත් {invoices.length} ක් නිකුත් කර ඇත</div>
            </div>

            <div style={{ background: '#fff', padding: '18px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '13px', color: '#64748b' }}>ගෙවීමට ඇති ශේෂය</div>
              <div style={{ fontSize: '22px', fontWeight: '800', color: currentBalance > 0 ? '#dc2626' : '#16a34a', marginTop: '6px' }}>
                රු. {currentBalance.toLocaleString('en-US', { minimumFractionDigits: 2 })}
              </div>
              <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>ණය සීමාව: රු. {Number(customer.creditLimit || 0).toLocaleString('en-US')}</div>
            </div>
          </div>
        )}

      </div>

      {/* ======================================================== */}
      {/* 5. INVOICE OUTPUT MANAGER MODAL OVERLAY                  */}
      {/* ======================================================== */}
      {selectedPrintRecord && (
        <div 
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.7)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 999999,
            padding: '20px'
          }}
        >
          <div 
            style={{
              background: '#ffffff',
              borderRadius: '12px',
              width: '100%',
              maxWidth: '900px',
              maxHeight: '94vh',
              display: 'flex',
              flexDirection: 'column',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
              overflow: 'hidden'
            }}
          >
            {/* Modal Header */}
            <div 
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '12px 20px',
                background: '#0f172a',
                color: '#fff'
              }}
            >
              <div style={{ fontWeight: 'bold', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span>🖨️ මුද්‍රණ කළමනාකරු (Invoice Output Manager)</span>
                <span style={{ fontSize: '12px', background: '#0284c7', padding: '2px 8px', borderRadius: '4px' }}>
                  #{selectedPrintRecord.invoiceNumber || selectedPrintRecord.id}
                </span>
              </div>
              <button
                onClick={() => setSelectedPrintRecord(null)}
                style={{
                  background: 'none',
                  border: 'none',
                  color: '#fff',
                  fontSize: '20px',
                  cursor: 'pointer',
                  padding: '4px 8px'
                }}
              >
                ✕
              </button>
            </div>

            {/* Modal Body: Loading InvoiceOutputManager */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '15px' }}>
              <InvoiceOutputManager
                isOpen={Boolean(selectedPrintRecord)}
                invoiceData={selectedPrintRecord}
                saleData={selectedPrintRecord}
                data={selectedPrintRecord}
                sale={selectedPrintRecord}
                onClose={() => setSelectedPrintRecord(null)}
              />
            </div>
          </div>
        </div>
      )}

      {/* ----------------- MODAL: මුදල් ලබාගැනීම ----------------- */}
      {paymentModalOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.65)', backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10000, padding: '15px' }}>
          <div style={{ background: '#fff', borderRadius: '12px', width: '100%', maxWidth: '440px', overflow: 'hidden' }}>
            <div style={{ background: '#16a34a', color: '#fff', padding: '14px 18px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: '16px' }}>💵 මුදල් ලබාගැනීම (Payment Received)</h3>
              <button onClick={() => setPaymentModalOpen(false)} style={{ background: 'none', border: 'none', color: '#fff', fontSize: '18px', cursor: 'pointer' }}>✕</button>
            </div>
            <form onSubmit={handleSavePayment} style={{ padding: '18px' }}>
              <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '8px', padding: '12px', marginBottom: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                  <span>වත්මන් ශේෂය:</span>
                  <span style={{ fontWeight: 'bold', color: '#dc2626' }}>රු. {currentBalance.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginTop: '4px' }}>
                  <span>ගෙවන මුදල:</span>
                  <span style={{ fontWeight: 'bold', color: '#16a34a' }}>- රු. {(numPay || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '14px', fontWeight: 'bold', borderTop: '1px dashed #86efac', paddingTop: '6px', marginTop: '6px' }}>
                  <span>ගෙවීමෙන් පසු නව ශේෂය:</span>
                  <span style={{ color: calculatedBalanceAfterPay === 0 ? '#16a34a' : '#ea580c' }}>
                    රු. {calculatedBalanceAfterPay.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                  </span>
                </div>
              </div>

              <div style={{ marginBottom: '14px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px' }}>ලබාගත් මුදල (රු.):</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  autoFocus
                  required
                  placeholder="0.00"
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  style={{ width: '100%', padding: '10px 12px', borderRadius: '6px', border: '2px solid #cbd5e1', fontSize: '18px', fontWeight: 'bold', boxSizing: 'border-box' }}
                />
              </div>

              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px' }}>සටහන (Optional):</label>
                <input
                  type="text"
                  placeholder="උදා: මුදල් ගෙවීම / Cheque"
                  value={payNote}
                  onChange={(e) => setPayNote(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '13px', boxSizing: 'border-box' }}
                />
              </div>

              <div style={{ display: 'flex', gap: '10px' }}>
                <button type="button" onClick={() => setPaymentModalOpen(false)} style={{ flex: 1, padding: '10px', background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: '6px', cursor: 'pointer' }}>
                  අවලංගු කරන්න
                </button>
                <button type="submit" style={{ flex: 2, padding: '10px', background: '#16a34a', border: 'none', borderRadius: '6px', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}>
                  💾 සුරකින්න & 🖨️ Print
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ----------------- MODAL: ණය එකතු කිරීම ----------------- */}
      {loanModalOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.65)', backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10000, padding: '15px' }}>
          <div style={{ background: '#fff', borderRadius: '12px', width: '100%', maxWidth: '440px', overflow: 'hidden' }}>
            <div style={{ background: '#ea580c', color: '#fff', padding: '14px 18px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: '16px' }}>➕ ණය එකතු කිරීම (Add Debt / Credit)</h3>
              <button onClick={() => setLoanModalOpen(false)} style={{ background: 'none', border: 'none', color: '#fff', fontSize: '18px', cursor: 'pointer' }}>✕</button>
            </div>
            <form onSubmit={handleSaveLoan} style={{ padding: '18px' }}>
              <div style={{ background: '#fff7ed', border: '1px solid #fed7aa', borderRadius: '8px', padding: '12px', marginBottom: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                  <span>වත්මන් ශේෂය:</span>
                  <span style={{ fontWeight: 'bold' }}>රු. {currentBalance.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginTop: '4px' }}>
                  <span>එකතු කරන ණය මුදල:</span>
                  <span style={{ fontWeight: 'bold', color: '#ea580c' }}>+ රු. {(numLoan || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '14px', fontWeight: 'bold', borderTop: '1px dashed #fdba74', paddingTop: '6px', marginTop: '6px' }}>
                  <span>ණයෙන් පසු නව ශේෂය:</span>
                  <span style={{ color: '#dc2626' }}>
                    රු. {calculatedBalanceAfterLoan.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                  </span>
                </div>
              </div>

              <div style={{ marginBottom: '14px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px' }}>ණය මුදල (රු.):</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  autoFocus
                  required
                  placeholder="0.00"
                  value={loanAmount}
                  onChange={(e) => setLoanAmount(e.target.value)}
                  style={{ width: '100%', padding: '10px 12px', borderRadius: '6px', border: '2px solid #cbd5e1', fontSize: '18px', fontWeight: 'bold', boxSizing: 'border-box' }}
                />
              </div>

              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px' }}>ණය ලබාදුන් හේතුව:</label>
                <input
                  type="text"
                  placeholder="උදා: විශේෂ ණය මුදලක්"
                  value={loanNote}
                  onChange={(e) => setLoanNote(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '13px', boxSizing: 'border-box' }}
                />
              </div>

              <div style={{ display: 'flex', gap: '10px' }}>
                <button type="button" onClick={() => setLoanModalOpen(false)} style={{ flex: 1, padding: '10px', background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: '6px', cursor: 'pointer' }}>
                  අවලංගු කරන්න
                </button>
                <button type="submit" style={{ flex: 2, padding: '10px', background: '#ea580c', border: 'none', borderRadius: '6px', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}>
                  💾 සුරකින්න & 🖨️ Print
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
}