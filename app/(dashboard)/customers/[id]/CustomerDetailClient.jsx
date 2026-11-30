'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useUserAuth } from '@/context/UserContext';
import localDb, { ensureDbOpen } from '@/lib/localDb';
import { db, auth } from '@/lib/firebase';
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

// ✅ InvoiceOutputManager Component එක Import කිරීම
import InvoiceOutputManager from '@/components/InvoiceOutputManager';

export default function CustomerDetailClient({ 
  customerId, 
  initialCustomer = null, 
  lang = 'si', 
  onClose 
}) {
  const { user } = useUserAuth();
  const cleanUid = user?.uid || auth?.currentUser?.uid || '';

  // Core Data States (initialCustomer ඇත්නම් 0.00s වලින් සෘජුවම පූරණය වේ)
  const [customer, setCustomer] = useState(initialCustomer);
  const [loading, setLoading] = useState(!initialCustomer);
  const [activeTab, setActiveTab] = useState('invoices'); // 'invoices' | 'ledger' | 'loans' | 'overview'

  // Records Lists
  const [invoices, setInvoices] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [loans, setLoans] = useState([]);

  // ✅ InvoiceOutputManager සඳහා තෝරාගත් Record එක
  const [selectedPrintInvoice, setSelectedPrintInvoice] = useState(null);

  // Quick Action Modals
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [loanModalOpen, setLoanModalOpen] = useState(false);

  // Form Inputs for Live Calculation
  const [payAmount, setPayAmount] = useState('');
  const [payNote, setPayNote] = useState('');
  const [loanAmount, setLoanAmount] = useState('');
  const [loanNote, setLoanNote] = useState('');

  // Photo Upload Ref
  const fileInputRef = useRef(null);
  const [photoUploading, setPhotoUploading] = useState(false);

  // -------------------------------------------------------------
  // 1. Resilient Customer & Record Discovery
  // -------------------------------------------------------------
  const loadCustomerData = async () => {
    let targetId = typeof customerId === 'object' ? (customerId?.id || customerId?.customerId) : customerId;
    if (!targetId && typeof window !== 'undefined') {
      const parts = window.location.pathname.split('/').filter(Boolean);
      targetId = parts[parts.length - 1];
    }

    if (!targetId || targetId === 'undefined' || targetId === '[id]') {
      if (!customer) setLoading(false);
      return;
    }

    try {
      await ensureDbOpen();
      let foundCustomer = customer;

      // 1.1 Dexie Customers Table Scan
      if (!foundCustomer && localDb?.customers) {
        const allCustomers = await localDb.customers.toArray();
        foundCustomer = allCustomers.find(c => 
          String(c.id) === String(targetId) ||
          String(c.customerId) === String(targetId) ||
          String(c._id) === String(targetId) ||
          (c.phone && String(c.phone) === String(targetId))
        );
      }

      // 1.2 Cloud Firestore Fallback
      if (!foundCustomer && db && navigator.onLine) {
        try {
          const snap = await getDocs(query(collection(db, 'customers'), where('id', '==', targetId)));
          if (!snap.empty) {
            foundCustomer = { id: snap.docs[0].id, ...snap.docs[0].data() };
          }
        } catch (err) {
          console.warn('Cloud customer lookup fallback notice:', err);
        }
      }

      if (foundCustomer) {
        setCustomer(foundCustomer);
        const cIdStr = String(foundCustomer.id || targetId);
        const cName = String(foundCustomer.name || '').trim().toLowerCase();
        const cPhone = String(foundCustomer.phone || '').trim();

        // 1.3 Fetch Invoices / Sales
        let loadedInvoices = [];
        if (localDb?.sales) {
          const allSales = await localDb.sales.toArray();
          loadedInvoices = allSales.filter(s => {
            const matchId = s.customerId && String(s.customerId) === cIdStr;
            const matchName = cName && s.customerName && s.customerName.trim().toLowerCase() === cName;
            const matchPhone = cPhone && s.customerPhone && String(s.customerPhone).trim() === cPhone;
            return matchId || matchName || matchPhone;
          });
        }
        loadedInvoices.sort((a, b) => new Date(b.date || b.createdAt || 0) - new Date(a.date || a.createdAt || 0));
        setInvoices(loadedInvoices);

        // 1.4 Fetch Transactions / Ledger
        let loadedTrans = [];
        if (localDb?.transactions) {
          const allTx = await localDb.transactions.toArray();
          loadedTrans = allTx.filter(t => {
            const matchId = t.customerId && String(t.customerId) === cIdStr;
            const matchName = cName && t.customerName && t.customerName.trim().toLowerCase() === cName;
            return matchId || matchName;
          });
        }
        loadedTrans.sort((a, b) => new Date(b.date || b.createdAt || 0) - new Date(a.date || a.createdAt || 0));
        setTransactions(loadedTrans);

        // 1.5 Fetch Loans
        let loadedLoans = [];
        if (localDb?.loans) {
          const allLoans = await localDb.loans.toArray();
          loadedLoans = allLoans.filter(l => {
            const matchId = l.customerId && String(l.customerId) === cIdStr;
            const matchName = cName && l.customerName && l.customerName.trim().toLowerCase() === cName;
            return matchId || matchName;
          });
        }
        loadedLoans.sort((a, b) => new Date(b.date || b.createdAt || 0) - new Date(a.date || a.createdAt || 0));
        setLoans(loadedLoans);
      }
    } catch (err) {
      console.error('Error loading customer data:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadCustomerData();
  }, [customerId, cleanUid]);

  // -------------------------------------------------------------
  // 2. Format Date and Time Helper (දිනය සහ වේලාව වෙන් කර ගැනීම)
  // -------------------------------------------------------------
  const formatDateTime = (val) => {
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
  // 3. Prepare Invoice Output Object for InvoiceOutputManager
  // -------------------------------------------------------------
  const openPrintForInvoice = (inv) => {
    const total = Number(inv.grandTotal ?? inv.finalAmount ?? inv.total ?? 0);
    const paid = Number(inv.payAmount ?? inv.paidAmount ?? inv.cashTendered ?? 0);
    const bal = Number(inv.balance ?? (paid - total));

    const invoiceDoc = {
      ...inv,
      id: inv.id || inv.invoiceNo,
      invoiceNo: inv.invoiceNo || inv.invoiceNumber || inv.id,
      customerName: inv.customerName || customer?.name || 'Cash',
      customerPhone: inv.customerPhone || customer?.phone || '',
      customerAddress: inv.customerAddress || customer?.address || '',
      customerId: inv.customerId || customer?.id || '',
      createdAt: inv.createdAt || inv.date || new Date().toISOString(),
      grossTotal: Number(inv.grossTotal || total),
      netAmount: total,
      payAmount: paid,
      balance: bal,
      paymentMethod: inv.paymentMethod || 'cash',
      items: Array.isArray(inv.items) && inv.items.length > 0 ? inv.items : [
        {
          name: 'විකිණුම් බිල්පත (General Sale)',
          qty: 1,
          sellingPrice: total,
          yourPrice: total,
          lineTotal: total
        }
      ]
    };

    setSelectedPrintInvoice(invoiceDoc);
  };

  const openPrintForPaymentReceipt = (tx) => {
    const amt = Number(tx.amount || 0);
    const prevBal = Number(tx.previousBalance || 0);
    const newBal = Number(tx.newBalance || 0);

    const receiptDoc = {
      _isReceipt: true,
      _receiptType: 'payment',
      invoiceNo: `REC-${String(tx.id || Date.now()).slice(-6)}`,
      customerId: String(customer?.id || ''),
      customerName: customer?.name || tx.customerName || 'Customer',
      customerPhone: customer?.phone || '',
      customerAddress: customer?.address || '',
      amount: amt,
      netAmount: amt,
      payAmount: amt,
      balance: 0,
      previousOutstanding: prevBal,
      newOutstanding: newBal,
      paymentMethod: 'cash',
      remarks: tx.note || tx.description || 'මුදල් ලබාගැනීම (Payment Received)',
      createdAt: tx.createdAt || tx.date || new Date().toISOString(),
      items: [
        {
          name: tx.note || 'මුදල් ලබාගැනීම (Payment Receipt)',
          qty: 1,
          sellingPrice: amt,
          yourPrice: amt,
          lineTotal: amt
        }
      ]
    };

    setSelectedPrintInvoice(receiptDoc);
  };

  const openPrintForLoanReceipt = (loan) => {
    const amt = Number(loan.amount || 0);
    const prevBal = Number(loan.previousBalance || currentBalance);
    const newBal = Number(loan.newBalance || (prevBal + amt));

    const loanDoc = {
      _isReceipt: true,
      _receiptType: 'credit',
      invoiceNo: `CRD-${String(loan.id || Date.now()).slice(-6)}`,
      customerId: String(customer?.id || ''),
      customerName: customer?.name || loan.customerName || 'Customer',
      customerPhone: customer?.phone || '',
      customerAddress: customer?.address || '',
      amount: amt,
      netAmount: amt,
      payAmount: 0,
      balance: -amt,
      previousOutstanding: prevBal,
      newOutstanding: newBal,
      paymentMethod: 'credit',
      remarks: loan.note || loan.description || 'ණය මුදලක් එකතු කිරීම',
      createdAt: loan.createdAt || loan.date || new Date().toISOString(),
      items: [
        {
          name: loan.note || 'ණය එකතු කිරීම (Credit Entry)',
          qty: 1,
          sellingPrice: amt,
          yourPrice: amt,
          lineTotal: amt
        }
      ]
    };

    setSelectedPrintInvoice(loanDoc);
  };

  // -------------------------------------------------------------
  // 4. Customer Photo Upload
  // -------------------------------------------------------------
  const handlePhotoSelect = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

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
          const updatedCustomer = { ...customer, profilePicture: compressedBase64, photoUrl: compressedBase64, updatedAt: new Date().toISOString() };
          setCustomer(updatedCustomer);

          await ensureDbOpen();
          if (localDb?.customers) {
            await localDb.customers.put(updatedCustomer);
          }
          if (db && customer?.id) {
            try {
              const docRef = doc(db, 'customers', String(customer.id));
              await updateDoc(docRef, { profilePicture: compressedBase64, photoUrl: compressedBase64, updatedAt: serverTimestamp() });
            } catch (cErr) {
              console.warn('Cloud photo update note:', cErr);
            }
          }
          alert('පින්තූරය සාර්ථකව යාවත්කාලීන විය!');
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
  // 5. Live Calculations for Money Receipt & Loan
  // -------------------------------------------------------------
  const currentBalance = Number(customer?.currentBalance ?? customer?.balance ?? customer?.creditBalance ?? 0);

  // New balance for Payment (Current - Pay)
  const numPay = parseFloat(payAmount) || 0;
  const calculatedBalanceAfterPay = Math.max(0, currentBalance - numPay);

  // New balance for Debt (Current + Loan)
  const numLoan = parseFloat(loanAmount) || 0;
  const calculatedBalanceAfterLoan = currentBalance + numLoan;

  // -------------------------------------------------------------
  // 6. Action: මුදල් ලබාගැනීම සහ Print කිරීම
  // -------------------------------------------------------------
  const handlePaymentSubmit = async (triggerPrint = true) => {
    if (!numPay || numPay <= 0) {
      alert('කරුණාකර වලංගු මුදලක් ඇතුළත් කරන්න.');
      return;
    }

    try {
      await ensureDbOpen();
      const oldBal = currentBalance;
      const newBal = calculatedBalanceAfterPay;
      const nowIso = new Date().toISOString();

      const newTx = {
        uid: cleanUid || customer.uid || 'local',
        customerId: String(customer.id),
        customerName: customer.name,
        type: 'CREDIT', // Customer paid money
        amount: numPay,
        previousBalance: oldBal,
        newBalance: newBal,
        note: payNote || 'මුදල් ලබාගැනීම (Payment Received)',
        date: nowIso,
        createdAt: nowIso
      };

      if (localDb?.transactions) await localDb.transactions.add(newTx);

      const updatedCustomer = {
        ...customer,
        currentBalance: newBal,
        balance: newBal,
        creditBalance: newBal,
        updatedAt: nowIso
      };
      if (localDb?.customers) await localDb.customers.put(updatedCustomer);

      if (db && navigator.onLine) {
        try {
          await addDoc(collection(db, 'transactions'), { ...newTx, createdAt: serverTimestamp() });
          const custRef = doc(db, 'customers', String(customer.id));
          await updateDoc(custRef, { currentBalance: newBal, balance: newBal, creditBalance: newBal, updatedAt: serverTimestamp() });
        } catch (cloudErr) {
          console.warn('Cloud sync error on payment:', cloudErr);
        }
      }

      setCustomer(updatedCustomer);
      setTransactions([newTx, ...transactions]);
      setPaymentModalOpen(false);
      setPayAmount('');
      setPayNote('');

      // ✅ Open InvoiceOutputManager Modal
      if (triggerPrint) {
        openPrintForPaymentReceipt(newTx);
      }
    } catch (err) {
      console.error('Payment save error:', err);
      alert('මුදල් සුරැකීමේදී දෝෂයක් සිදුවිය.');
    }
  };

  // -------------------------------------------------------------
  // 7. Action: ණය එකතු කිරීම සහ Print කිරීම
  // -------------------------------------------------------------
  const handleLoanSubmit = async (triggerPrint = true) => {
    if (!numLoan || numLoan <= 0) {
      alert('කරුණාකර වලංගු ණය මුදලක් ඇතුළත් කරන්න.');
      return;
    }

    try {
      await ensureDbOpen();
      const oldBal = currentBalance;
      const newBal = calculatedBalanceAfterLoan;
      const nowIso = new Date().toISOString();

      const newTx = {
        uid: cleanUid || customer.uid || 'local',
        customerId: String(customer.id),
        customerName: customer.name,
        type: 'DEBIT', // Debt added
        amount: numLoan,
        previousBalance: oldBal,
        newBalance: newBal,
        note: loanNote || 'ණය එකතු කිරීම (Add Debt)',
        date: nowIso,
        createdAt: nowIso
      };

      const newLoanEntry = {
        uid: cleanUid || customer.uid || 'local',
        customerId: String(customer.id),
        customerName: customer.name,
        amount: numLoan,
        balance: numLoan,
        status: 'UNPAID',
        note: loanNote || 'අලුත් ණය එකතු කිරීම',
        date: nowIso,
        createdAt: nowIso,
        previousBalance: oldBal,
        newBalance: newBal
      };

      if (localDb?.transactions) await localDb.transactions.add(newTx);
      if (localDb?.loans) await localDb.loans.add(newLoanEntry);

      const updatedCustomer = {
        ...customer,
        currentBalance: newBal,
        balance: newBal,
        creditBalance: newBal,
        updatedAt: nowIso
      };
      if (localDb?.customers) await localDb.customers.put(updatedCustomer);

      if (db && navigator.onLine) {
        try {
          await addDoc(collection(db, 'transactions'), { ...newTx, createdAt: serverTimestamp() });
          await addDoc(collection(db, 'loans'), { ...newLoanEntry, createdAt: serverTimestamp() });
          const custRef = doc(db, 'customers', String(customer.id));
          await updateDoc(custRef, { currentBalance: newBal, balance: newBal, creditBalance: newBal, updatedAt: serverTimestamp() });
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

      // ✅ Open InvoiceOutputManager Modal
      if (triggerPrint) {
        openPrintForLoanReceipt(newLoanEntry);
      }
    } catch (err) {
      console.error('Loan save error:', err);
      alert('ණය සුරැකීමේදී දෝෂයක් සිදුවිය.');
    }
  };

  // Loading View
  if (loading && !customer) {
    return (
      <div style={{ padding: '60px', textAlign: 'center', color: '#64748b' }}>
        <div style={{ display: 'inline-block', width: '32px', height: '32px', border: '3px solid #cbd5e1', borderTopColor: '#0284c7', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }}></div>
        <div style={{ marginTop: '12px', fontWeight: 'bold' }}>පාරිභෝගික ගිණුම් විස්තර පූරණය වෙමින් පවතී...</div>
        <style>{`@keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }`}</style>
      </div>
    );
  }

  // Not Found View
  if (!customer) {
    return (
      <div style={{ padding: '40px 20px', textAlign: 'center', background: '#fff', borderRadius: '8px', margin: '20px' }}>
        <h3 style={{ color: '#dc2626', margin: '0 0 10px 0' }}>⚠️ පාරිභෝගික ගිණුම සොයා ගැනීමට නොහැකි විය</h3>
        <p style={{ color: '#64748b', fontSize: '14px' }}>අංක {String(customerId)} දරන පාරිභෝගික දත්ත හමු නොවීය.</p>
        {onClose && (
          <button onClick={onClose} style={{ padding: '8px 20px', background: '#0284c7', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', marginTop: '10px', fontWeight: 'bold' }}>
            ✕ වසන්න (Close)
          </button>
        )}
      </div>
    );
  }

  const avatarImg = customer.profilePicture || customer.photoUrl;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: '#f8fafc', color: '#1e293b' }}>
      
      {/* ----------------- Top Header Profile ----------------- */}
      <div style={{ background: '#ffffff', borderBottom: '1px solid #e2e8f0', padding: '16px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '15px' }}>
        
        {/* Profile Avatar with Photo Upload & Details */}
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
              {avatarImg ? (
                <img src={avatarImg} alt={customer.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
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

        {/* Action Controls & Balance Display */}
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

      {/* ----------------- Tab Records Content ----------------- */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '18px' }}>

        {/* 1. බිල්පත් (INVOICES) TABLE */}
        {activeTab === 'invoices' && (
          <div style={{ background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0', padding: '16px' }}>
            <h3 style={{ margin: '0 0 14px 0', fontSize: '16px', color: '#0f172a' }}>පාරිභෝගික බිල්පත් (Customer Invoices)</h3>

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
                <thead>
                  <tr style={{ background: '#f1f5f9', color: '#475569', borderBottom: '2px solid #e2e8f0' }}>
                    <th style={{ padding: '10px 12px' }}>බිල්පත් අංකය</th>
                    <th style={{ padding: '10px 12px' }}>දිනය</th>
                    <th style={{ padding: '10px 12px' }}>වේලාව</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>මුළු මුදල</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>ගෙවූ මුදල</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>ණය මුදල</th>
                    <th style={{ padding: '10px 12px', textAlign: 'center' }}>ක්‍රියාව</th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.length === 0 ? (
                    <tr>
                      <td colSpan="7" style={{ padding: '30px', textAlign: 'center', color: '#94a3b8' }}>
                        බිල්පත් කිසිවක් හමු නොවීය.
                      </td>
                    </tr>
                  ) : (
                    invoices.map((inv, idx) => {
                      const dt = formatDateTime(inv.date || inv.createdAt);
                      const totalAmt = Number(inv.grandTotal ?? inv.finalAmount ?? inv.total ?? 0);
                      const paidAmt = Number(inv.payAmount ?? inv.paidAmount ?? inv.cashTendered ?? 0);
                      const creditAmt = Math.max(0, totalAmt - paidAmt);

                      return (
                        <tr key={inv.id || idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '10px 12px', fontWeight: 'bold', color: '#0284c7' }}>
                            #{inv.invoiceNo || inv.invoiceNumber || inv.id}
                          </td>
                          <td style={{ padding: '10px 12px', fontWeight: '600' }}>📅 {dt.date}</td>
                          <td style={{ padding: '10px 12px', color: '#475569' }}>⏰ {dt.time}</td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: '800' }}>
                            රු. {totalAmt.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', color: '#16a34a', fontWeight: 'bold' }}>
                            රු. {paidAmt.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 'bold', color: creditAmt > 0 ? '#dc2626' : '#64748b' }}>
                            රු. {creditAmt.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                            {/* ✅ Print Button -> Open InvoiceOutputManager */}
                            <button
                              onClick={() => openPrintForInvoice(inv)}
                              style={{
                                background: '#0284c7',
                                color: '#fff',
                                border: 'none',
                                borderRadius: '6px',
                                padding: '6px 14px',
                                cursor: 'pointer',
                                fontSize: '12px',
                                fontWeight: 'bold'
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

        {/* 2. ගනුදෙනු ඉතිහාසය (LEDGER) TABLE */}
        {activeTab === 'ledger' && (
          <div style={{ background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0', padding: '16px' }}>
            <h3 style={{ margin: '0 0 14px 0', fontSize: '16px', color: '#0f172a' }}>ගනුදෙනු ඉතිහාසය (Ledger)</h3>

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
                    <th style={{ padding: '10px 12px', textAlign: 'center' }}>ක්‍රියාව</th>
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
                      const dt = formatDateTime(tx.date || tx.createdAt);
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
                            {/* ✅ Print Button -> Open InvoiceOutputManager */}
                            <button
                              onClick={() => isCredit ? openPrintForPaymentReceipt(tx) : openPrintForLoanReceipt(tx)}
                              style={{
                                background: '#0284c7',
                                color: '#fff',
                                border: 'none',
                                borderRadius: '6px',
                                padding: '6px 14px',
                                cursor: 'pointer',
                                fontSize: '12px',
                                fontWeight: 'bold'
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

        {/* 3. ණය ලේඛනය (LOANS) TABLE */}
        {activeTab === 'loans' && (
          <div style={{ background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0', padding: '16px' }}>
            <h3 style={{ margin: '0 0 14px 0', fontSize: '16px', color: '#0f172a' }}>ණය ලේඛනය (Loans & Credits)</h3>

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
                    <th style={{ padding: '10px 12px', textAlign: 'center' }}>ක්‍රියාව</th>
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
                      const dt = formatDateTime(loan.date || loan.createdAt);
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
                            {/* ✅ Print Button -> Open InvoiceOutputManager */}
                            <button
                              onClick={() => openPrintForLoanReceipt(loan)}
                              style={{
                                background: '#0284c7',
                                color: '#fff',
                                border: 'none',
                                borderRadius: '6px',
                                padding: '6px 14px',
                                cursor: 'pointer',
                                fontSize: '12px',
                                fontWeight: 'bold'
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

        {/* 4. දළ විශ්ලේෂණය (OVERVIEW) */}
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
      {/* MODAL 1: මුදල් ලබාගැනීම (PAYMENT IN WITH PRINT BUTTON)    */}
      {/* ======================================================== */}
      {paymentModalOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.65)', backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10000, padding: '15px' }}>
          <div style={{ background: '#fff', borderRadius: '12px', width: '100%', maxWidth: '440px', overflow: 'hidden', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.2)' }}>
            
            <div style={{ background: '#16a34a', color: '#fff', padding: '14px 18px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: '16px' }}>💵 මුදල් ලබාගැනීම (Payment Received)</h3>
              <button onClick={() => setPaymentModalOpen(false)} style={{ background: 'none', border: 'none', color: '#fff', fontSize: '18px', cursor: 'pointer' }}>✕</button>
            </div>

            <div style={{ padding: '18px' }}>
              {/* Live Calculation Display */}
              <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '8px', padding: '12px', marginBottom: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: '#374151' }}>
                  <span>වත්මන් ශේෂය:</span>
                  <span style={{ fontWeight: 'bold', color: '#dc2626' }}>රු. {currentBalance.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: '#374151', marginTop: '4px' }}>
                  <span>ගෙවන මුදල:</span>
                  <span style={{ fontWeight: 'bold', color: '#16a34a' }}>- රු. {(numPay || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '14px', fontWeight: 'bold', color: '#0f172a', borderTop: '1px dashed #86efac', paddingTop: '6px', marginTop: '6px' }}>
                  <span>ගෙවීමෙන් පසු නව ශේෂය:</span>
                  <span style={{ color: calculatedBalanceAfterPay === 0 ? '#16a34a' : '#ea580c' }}>
                    රු. {calculatedBalanceAfterPay.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                  </span>
                </div>
              </div>

              <div style={{ marginBottom: '14px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', color: '#334155', marginBottom: '6px' }}>
                  ලබාගත් මුදල (රු.):
                </label>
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

              <div style={{ marginBottom: '18px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', color: '#334155', marginBottom: '6px' }}>
                  සටහන (Optional Note):
                </label>
                <input
                  type="text"
                  placeholder="උදා: මුදල් ගෙවීම / Cheque / Bank Transfer"
                  value={payNote}
                  onChange={(e) => setPayNote(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '13px', boxSizing: 'border-box' }}
                />
              </div>

              {/* Action Buttons: Save & Print triggers InvoiceOutputManager */}
              <div style={{ display: 'flex', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setPaymentModalOpen(false)}
                  style={{ flex: 1, padding: '11px', background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: '6px', color: '#475569', fontWeight: 'bold', cursor: 'pointer' }}
                >
                  අවලංගු කරන්න
                </button>
                <button
                  type="button"
                  onClick={() => handlePaymentSubmit(true)}
                  style={{ flex: 2, padding: '11px', background: '#16a34a', border: 'none', borderRadius: '6px', color: '#fff', fontWeight: 'bold', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', boxShadow: '0 2px 4px rgba(22, 163, 74, 0.3)' }}
                >
                  🖨️ සුරකින්න & Print කරන්න
                </button>
              </div>

            </div>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* MODAL 2: ණය එකතු කිරීම (ADD DEBT WITH PRINT BUTTON)       */}
      {/* ======================================================== */}
      {loanModalOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.65)', backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10000, padding: '15px' }}>
          <div style={{ background: '#fff', borderRadius: '12px', width: '100%', maxWidth: '440px', overflow: 'hidden', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.2)' }}>
            
            <div style={{ background: '#ea580c', color: '#fff', padding: '14px 18px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: '16px' }}>➕ ණය එකතු කිරීම (Add Debt / Credit)</h3>
              <button onClick={() => setLoanModalOpen(false)} style={{ background: 'none', border: 'none', color: '#fff', fontSize: '18px', cursor: 'pointer' }}>✕</button>
            </div>

            <div style={{ padding: '18px' }}>
              {/* Live Calculation Display */}
              <div style={{ background: '#fff7ed', border: '1px solid #fed7aa', borderRadius: '8px', padding: '12px', marginBottom: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: '#374151' }}>
                  <span>වත්මන් ශේෂය:</span>
                  <span style={{ fontWeight: 'bold' }}>රු. {currentBalance.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: '#374151', marginTop: '4px' }}>
                  <span>එකතු කරන ණය මුදල:</span>
                  <span style={{ fontWeight: 'bold', color: '#ea580c' }}>+ රු. {(numLoan || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '14px', fontWeight: 'bold', color: '#0f172a', borderTop: '1px dashed #fdba74', paddingTop: '6px', marginTop: '6px' }}>
                  <span>ණයෙන් පසු නව මුළු ශේෂය:</span>
                  <span style={{ color: '#dc2626' }}>
                    රු. {calculatedBalanceAfterLoan.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                  </span>
                </div>
              </div>

              <div style={{ marginBottom: '14px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', color: '#334155', marginBottom: '6px' }}>
                  ණය මුදල (රු.):
                </label>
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

              <div style={{ marginBottom: '18px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', color: '#334155', marginBottom: '6px' }}>
                  ණය ලබාදුන් හේතුව / සටහන:
                </label>
                <input
                  type="text"
                  placeholder="උදා: විශේෂ ණය මුදලක් / අත්තිකාරම්"
                  value={loanNote}
                  onChange={(e) => setLoanNote(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '13px', boxSizing: 'border-box' }}
                />
              </div>

              {/* Action Buttons: Save & Print triggers InvoiceOutputManager */}
              <div style={{ display: 'flex', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setLoanModalOpen(false)}
                  style={{ flex: 1, padding: '11px', background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: '6px', color: '#475569', fontWeight: 'bold', cursor: 'pointer' }}
                >
                  අවලංගු කරන්න
                </button>
                <button
                  type="button"
                  onClick={() => handleLoanSubmit(true)}
                  style={{ flex: 2, padding: '11px', background: '#ea580c', border: 'none', borderRadius: '6px', color: '#fff', fontWeight: 'bold', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', boxShadow: '0 2px 4px rgba(234, 88, 12, 0.3)' }}
                >
                  🖨️ සුරකින්න & Print කරන්න
                </button>
              </div>

            </div>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* 3. DIRECT INVOICE OUTPUT MANAGER (ZERO WRAPPER CLASH)    */}
      {/* ======================================================== */}
      {selectedPrintInvoice && (
        <InvoiceOutputManager
          invoice={selectedPrintInvoice}
          onClose={() => setSelectedPrintInvoice(null)}
          initialMode="print"
        />
      )}

    </div>
  );
}