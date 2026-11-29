'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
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
  serverTimestamp,
  orderBy 
} from 'firebase/firestore';

export default function CustomerDetailClient({ customerId, lang = 'si', onClose }) {
  const { user } = useUserAuth();
  const cleanUid = user?.uid || 'anonymous';

  // Core Data States
  const [customer, setCustomer] = useState(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('overview'); // 'overview' | 'ledger' | 'invoices' | 'loans'

  // Records
  const [invoices, setInvoices] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [loans, setLoans] = useState([]);

  // Modals for Money In (Payment) and Money Out (Add Debt)
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [loanModalOpen, setLoanModalOpen] = useState(false);

  // Form Inputs
  const [payAmount, setPayAmount] = useState('');
  const [payNote, setPayNote] = useState('');
  const [loanAmount, setLoanAmount] = useState('');
  const [loanNote, setLoanNote] = useState('');
  const [autoPrintAfterSave, setAutoPrintAfterSave] = useState(true);

  // Photo Upload Ref
  const fileInputRef = useRef(null);
  const [photoUploading, setPhotoUploading] = useState(false);

  // Print Ref Container
  const printAreaRef = useRef(null);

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
          const q = query(
            collection(db, 'customers'),
            where('uid', '==', cleanUid)
          );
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

        // 1.3 Fetch Invoices / Bills (Local + Cloud)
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
        // Sort descending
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
  // 2. Format Date and Time Helper
  // -------------------------------------------------------------
  const formatDateTime = (val) => {
    if (!val) return '—';
    try {
      let d;
      if (val?.toDate && typeof val.toDate === 'function') {
        d = val.toDate();
      } else if (typeof val === 'number' || typeof val === 'string') {
        d = new Date(val);
      } else {
        d = new Date();
      }
      if (isNaN(d.getTime())) return String(val);

      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      
      let hours = d.getHours();
      const minutes = String(d.getMinutes()).padStart(2, '0');
      const seconds = String(d.getSeconds()).padStart(2, '0');
      const ampm = hours >= 12 ? 'PM' : 'AM';
      hours = hours % 12 || 12;
      const formattedHours = String(hours).padStart(2, '0');

      return `${year}-${month}-${day} ${formattedHours}:${minutes}:${seconds} ${ampm}`;
    } catch {
      return String(val);
    }
  };

  // -------------------------------------------------------------
  // 3. Customer Photo Upload & Resize
  // -------------------------------------------------------------
  const handlePhotoSelect = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      alert('කරුණාකර නිවැරදි පින්තූර ගොනුවක් (JPG/PNG) තෝරන්න.');
      return;
    }

    setPhotoUploading(true);
    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = async () => {
        // Compress using Canvas
        const canvas = document.createElement('canvas');
        const MAX_WIDTH = 400;
        const scaleSize = MAX_WIDTH / img.width;
        canvas.width = MAX_WIDTH;
        canvas.height = img.height * scaleSize;

        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const compressedBase64 = canvas.toDataURL('image/jpeg', 0.82);

        await updateCustomerPhoto(compressedBase64);
        setPhotoUploading(false);
      };
      img.src = event.target.result;
    };
    reader.readAsDataURL(file);
  };

  const updateCustomerPhoto = async (photoBase64) => {
    try {
      const updatedCustomer = { ...customer, photoUrl: photoBase64, updatedAt: new Date().toISOString() };
      setCustomer(updatedCustomer);

      // Save Local Dexie
      if (localDb?.customers) {
        await localDb.customers.put(updatedCustomer);
      }

      // Save Cloud Firestore
      if (db && customer?.id) {
        try {
          const docRef = doc(db, 'customers', String(customer.id));
          await updateDoc(docRef, { photoUrl: photoBase64, updatedAt: serverTimestamp() });
        } catch (cErr) {
          console.warn('Cloud photo sync failed:', cErr);
        }
      }
      alert('පාරිභෝගිකයාගේ පින්තූරය සාර්ථකව සුරකින ලදී!');
    } catch (err) {
      console.error('Failed to save customer photo:', err);
      alert('පින්තූරය සුරැකීමේදී දෝෂයක් සිදුවිය.');
    }
  };

  // -------------------------------------------------------------
  // 4. Live Calculations for Money Receipt & Loan Addition
  // -------------------------------------------------------------
  const currentBalance = Number(customer?.balance || customer?.creditBalance || 0);

  // New balance if receiving money: Current - Pay
  const numPay = parseFloat(payAmount) || 0;
  const calculatedBalanceAfterPay = Math.max(0, currentBalance - numPay);

  // New balance if adding debt: Current + Loan
  const numLoan = parseFloat(loanAmount) || 0;
  const calculatedBalanceAfterLoan = currentBalance + numLoan;

  // -------------------------------------------------------------
  // 5. Thermal Print Receipt Function (Instant <0.05s)
  // -------------------------------------------------------------
  const printThermalReceipt = ({ title, type, amount, oldBal, newBal, note }) => {
    const printWindow = window.open('', '_blank', 'width=380,height=600');
    if (!printWindow) return;

    const receiptHtml = `
      <!DOCTYPE html>
      <html>
      <head>
        <title>${title} - ${customer?.name || 'Customer'}</title>
        <meta charset="utf-8" />
        <style>
          @page { size: 80mm auto; margin: 4mm; }
          body { 
            font-family: 'Courier New', Courier, monospace, sans-serif;
            font-size: 13px; 
            margin: 0; 
            padding: 5px;
            color: #000;
          }
          .text-center { text-align: center; }
          .text-right { text-align: right; }
          .bold { font-weight: bold; }
          .border-bottom { border-bottom: 1px dashed #000; padding-bottom: 5px; margin-bottom: 5px; }
          .border-top { border-top: 1px dashed #000; padding-top: 5px; margin-top: 5px; }
          .row { display: flex; justify-content: space-between; margin: 3px 0; }
          .badge { display: inline-block; padding: 2px 6px; border: 1px solid #000; border-radius: 4px; font-weight: bold; }
        </style>
      </head>
      <body>
        <div class="text-center border-bottom">
          <h2 style="margin: 0; font-size: 18px;">WEERAKKODI POS</h2>
          <div style="font-size: 11px;">පාරිභෝගික ගිණුම් රිසිට්පත</div>
          <div style="font-size: 11px;">දිනය/වේලාව: ${formatDateTime(new Date())}</div>
        </div>

        <div style="margin: 8px 0;" class="border-bottom">
          <div><strong>පාරිභෝගිකයා:</strong> ${customer?.name || 'නම සඳහන් නොවේ'}</div>
          <div><strong>දුරකථන:</strong> ${customer?.phone || '—'}</div>
          <div><strong>ලිපිනය:</strong> ${customer?.address || '—'}</div>
        </div>

        <div class="text-center" style="margin: 8px 0;">
          <span class="badge">${type === 'PAYMENT' ? 'මුදල් ලබාගැනීම / ගෙවීම්' : 'ණය මුදලක් එකතු කිරීම'}</span>
        </div>

        <div style="margin: 10px 0;">
          <div class="row">
            <span>පෙර පැවති ශේෂය:</span>
            <span class="bold">රු. ${Number(oldBal).toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>
          </div>
          <div class="row" style="font-size: 15px;">
            <span><strong>${type === 'PAYMENT' ? 'ලබාගත් මුදල:' : 'එකතු කළ ණය මුදල:'}</strong></span>
            <span class="bold">රු. ${Number(amount).toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>
          </div>
          <div class="row border-top" style="font-size: 14px;">
            <span><strong>නව ශේෂය (New Balance):</strong></span>
            <span class="bold">රු. ${Number(newBal).toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>
          </div>
        </div>

        ${note ? `<div style="font-size: 11px; margin-top: 6px;"><strong>සටහන:</strong> ${note}</div>` : ''}

        <div class="text-center border-top" style="margin-top: 15px; font-size: 11px;">
          <div>ස්තූතියි! නැවත එන්න!</div>
          <div style="font-size: 9px; margin-top: 3px;">System Generated Receipt</div>
        </div>

        <script>
          window.onload = function() {
            window.print();
            setTimeout(function() { window.close(); }, 500);
          }
        </script>
      </body>
      </html>
    `;

    printWindow.document.open();
    printWindow.document.write(receiptHtml);
    printWindow.document.close();
  };

  // -------------------------------------------------------------
  // 6. Print Full Ledger Statement (ගනුදෙනු ඉතිහාසය Print කිරීම)
  // -------------------------------------------------------------
  const printLedgerStatement = () => {
    const printWindow = window.open('', '_blank', 'width=800,height=900');
    if (!printWindow) return;

    let runningBal = 0;
    const sortedTx = [...transactions].reverse(); // from oldest to newest for ledger math
    const rowsHtml = sortedTx.map((tx, idx) => {
      const type = tx.type || (tx.credit ? 'CREDIT' : 'DEBIT');
      const amount = Number(tx.amount || 0);
      if (type === 'DEBIT' || tx.debit) {
        runningBal += amount;
      } else {
        runningBal -= amount;
      }

      return `
        <tr>
          <td style="border: 1px solid #ccc; padding: 6px; text-align: center;">${idx + 1}</td>
          <td style="border: 1px solid #ccc; padding: 6px;">${formatDateTime(tx.date || tx.createdAt)}</td>
          <td style="border: 1px solid #ccc; padding: 6px;">${tx.description || (type === 'CREDIT' ? 'මුදල් ගෙවීම' : 'ණය ලබාගැනීම')}</td>
          <td style="border: 1px solid #ccc; padding: 6px; text-align: right; color: ${type === 'DEBIT' ? '#c00' : '#000'};">
            ${type === 'DEBIT' || tx.debit ? 'රු. ' + amount.toFixed(2) : '—'}
          </td>
          <td style="border: 1px solid #ccc; padding: 6px; text-align: right; color: ${type === 'CREDIT' ? '#090' : '#000'};">
            ${type === 'CREDIT' || tx.credit ? 'රු. ' + amount.toFixed(2) : '—'}
          </td>
          <td style="border: 1px solid #ccc; padding: 6px; text-align: right; font-weight: bold;">
            රු. ${runningBal.toFixed(2)}
          </td>
        </tr>
      `;
    }).join('');

    const statementHtml = `
      <!DOCTYPE html>
      <html>
      <head>
        <title>ගිණුම් ප්‍රකාශය - ${customer?.name}</title>
        <meta charset="utf-8" />
        <style>
          body { font-family: Arial, sans-serif; font-size: 12px; margin: 20px; color: #222; }
          .header { text-align: center; border-bottom: 2px solid #333; padding-bottom: 10px; margin-bottom: 15px; }
          .title { font-size: 20px; font-weight: bold; margin: 0; }
          .sub { font-size: 12px; color: #555; }
          .info-box { display: flex; justify-content: space-between; margin-bottom: 15px; padding: 10px; background: #f8f9fa; border: 1px solid #e2e8f0; border-radius: 6px; }
          table { width: 100%; border-collapse: collapse; margin-top: 10px; }
          th { background: #1e293b; color: #fff; padding: 8px; text-align: center; font-size: 11px; }
          .summary-card { float: right; width: 250px; margin-top: 15px; border: 1px solid #ccc; padding: 10px; border-radius: 4px; background: #fff; }
        </style>
      </head>
      <body>
        <div class="header">
          <div class="title">WEERAKKODI TRADERS / POS</div>
          <div class="sub">පාරිභෝගික ගිණුම් ප්‍රකාශය (Customer Ledger Statement)</div>
          <div class="sub">මුද්‍රිත දිනය සහ වේලාව: ${formatDateTime(new Date())}</div>
        </div>

        <div class="info-box">
          <div>
            <strong>පාරිභෝගිකයා:</strong> ${customer?.name || '—'}<br/>
            <strong>දුරකථන අංකය:</strong> ${customer?.phone || '—'}<br/>
            <strong>ලිපිනය:</strong> ${customer?.address || '—'}
          </div>
          <div style="text-align: right;">
            <strong>පාරිභෝගික අංකය (ID):</strong> #${customer?.id || '—'}<br/>
            <strong>වත්මන් මුළු ශේෂය:</strong> <span style="font-size: 16px; font-weight: bold; color: #b91c1c;">රු. ${currentBalance.toFixed(2)}</span>
          </div>
        </div>

        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>දිනය සහ වේලාව</th>
              <th>විස්තරය</th>
              <th>ණය එකතු වීම් (+)</th>
              <th>මුදල් ලැබීම් (-)</th>
              <th>ශේෂය (Balance)</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml || '<tr><td colspan="6" style="text-align: center; padding: 15px;">ගනුදෙනු කිසිවක් හමු නොවීය.</td></tr>'}
          </tbody>
        </table>

        <div class="summary-card">
          <div style="display:flex; justify-content:space-between; margin-bottom:5px;">
            <span>මුළු ණය ශේෂය:</span>
            <strong>රු. ${currentBalance.toFixed(2)}</strong>
          </div>
          <div style="border-top:1px dashed #aaa; padding-top:5px; text-align:center; font-size:10px; color:#555;">
            ගිණුම් පරීක්ෂා කර බලා තහවුරු කරන ලදී.
          </div>
        </div>

        <script>
          window.onload = function() {
            window.print();
            setTimeout(function() { window.close(); }, 600);
          }
        </script>
      </body>
      </html>
    `;

    printWindow.document.open();
    printWindow.document.write(statementHtml);
    printWindow.document.close();
  };

  // -------------------------------------------------------------
  // 7. Save Payment (මුදල් ලබාගැනීම)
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
        type: 'CREDIT', // Payment from customer
        amount: numPay,
        previousBalance: oldBal,
        newBalance: newBal,
        note: payNote || 'මුදල් ලබාගැනීම (Payment Received)',
        date: nowIso,
        createdAt: nowIso
      };

      // 1. Save Transaction to Dexie
      if (localDb?.transactions) {
        await localDb.transactions.add(newTx);
      }

      // 2. Update Customer Balance in Dexie
      const updatedCustomer = {
        ...customer,
        balance: newBal,
        creditBalance: newBal,
        updatedAt: nowIso
      };
      if (localDb?.customers) {
        await localDb.customers.put(updatedCustomer);
      }

      // 3. Save to Firebase Cloud
      if (db) {
        try {
          await addDoc(collection(db, 'transactions'), {
            ...newTx,
            createdAt: serverTimestamp()
          });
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

      // 4. Update UI State
      setCustomer(updatedCustomer);
      setTransactions([newTx, ...transactions]);

      // 5. Trigger Print if enabled
      if (autoPrintAfterSave) {
        printThermalReceipt({
          title: 'මුදල් ලැබීම් රිසිට්පත',
          type: 'PAYMENT',
          amount: numPay,
          oldBal: oldBal,
          newBal: newBal,
          note: payNote
        });
      }

      // Close & Reset
      setPaymentModalOpen(false);
      setPayAmount('');
      setPayNote('');
      alert('මුදල් ලබාගැනීම සාර්ථකව සටහන් විය!');
    } catch (err) {
      console.error('Payment saving failed:', err);
      alert('මුදල් සුරැකීමේදී දෝෂයක් සිදුවිය.');
    }
  };

  // -------------------------------------------------------------
  // 8. Save New Debt/Loan (ණය එකතු කිරීම)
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
        type: 'DEBIT', // Debt added to customer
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

      // 1. Save to Dexie
      if (localDb?.transactions) {
        await localDb.transactions.add(newTx);
      }
      if (localDb?.loans) {
        await localDb.loans.add(newLoanEntry);
      }

      // 2. Update Customer Balance in Dexie
      const updatedCustomer = {
        ...customer,
        balance: newBal,
        creditBalance: newBal,
        updatedAt: nowIso
      };
      if (localDb?.customers) {
        await localDb.customers.put(updatedCustomer);
      }

      // 3. Save to Firebase Cloud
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

      // 4. Update UI State
      setCustomer(updatedCustomer);
      setTransactions([newTx, ...transactions]);
      setLoans([newLoanEntry, ...loans]);

      // 5. Trigger Print
      if (autoPrintAfterSave) {
        printThermalReceipt({
          title: 'ණය ලබාදීම් රිසිට්පත',
          type: 'LOAN',
          amount: numLoan,
          oldBal: oldBal,
          newBal: newBal,
          note: loanNote
        });
      }

      // Close & Reset
      setLoanModalOpen(false);
      setLoanAmount('');
      setLoanNote('');
      alert('ණය මුදල සාර්ථකව එකතු විය!');
    } catch (err) {
      console.error('Loan saving failed:', err);
      alert('ණය සුරැකීමේදී දෝෂයක් සිදුවිය.');
    }
  };

  // -------------------------------------------------------------
  // Render Loading & Empty States
  // -------------------------------------------------------------
  if (loading) {
    return (
      <div style={{ padding: '40px', textAlign: 'center', color: '#64748b', fontSize: '15px' }}>
        <div style={{ display: 'inline-block', width: '30px', height: '30px', border: '3px solid #cbd5e1', borderTopColor: '#0284c7', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }}></div>
        <div style={{ marginTop: '12px', fontWeight: 'bold' }}>පාරිභෝගික විස්තර පූරණය වෙමින් පවතී...</div>
        <style>{`@keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }`}</style>
      </div>
    );
  }

  if (!customer) {
    return (
      <div style={{ padding: '30px', textAlign: 'center', color: '#dc2626' }}>
        <h3>⚠️ පාරිභෝගිකයා හමු නොවීය!</h3>
        <p style={{ color: '#64748b' }}>අංක {customerId} දරන පාරිභෝගික ගිණුමක් සොයා ගැනීමට නොහැක.</p>
        {onClose && (
          <button onClick={onClose} style={{ padding: '8px 18px', background: '#334155', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', marginTop: '10px' }}>
            වසන්න (Close)
          </button>
        )}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: '#f8fafc', color: '#1e293b' }}>
      
      {/* ----------------- Top Header Profile ----------------- */}
      <div style={{ background: '#ffffff', borderBottom: '1px solid #e2e8f0', padding: '16px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '15px' }}>
        
        {/* Left: Avatar with Upload Button + Details */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <div style={{ position: 'relative', width: '70px', height: '70px' }}>
            <div 
              style={{
                width: '70px',
                height: '70px',
                borderRadius: '50%',
                overflow: 'hidden',
                background: '#e2e8f0',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                border: '2px solid #0284c7',
                boxShadow: '0 2px 6px rgba(0,0,0,0.08)'
              }}
            >
              {customer.photoUrl ? (
                <img 
                  src={customer.photoUrl} 
                  alt={customer.name} 
                  style={{ width: '100%', height: '100%', objectFit: 'cover' }} 
                />
              ) : (
                <span style={{ fontSize: '28px', fontWeight: 'bold', color: '#0284c7' }}>
                  {(customer.name || 'C')[0].toUpperCase()}
                </span>
              )}
            </div>

            {/* Photo Upload Trigger Button */}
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
                width: '28px',
                height: '28px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                fontSize: '13px',
                boxShadow: '0 2px 4px rgba(0,0,0,0.2)'
              }}
            >
              {photoUploading ? '⏳' : '📷'}
            </button>
            <input 
              ref={fileInputRef} 
              type="file" 
              accept="image/*" 
              style={{ display: 'none' }} 
              onChange={handlePhotoSelect} 
            />
          </div>

          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <h2 style={{ margin: 0, fontSize: '20px', fontWeight: '800', color: '#0f172a' }}>{customer.name}</h2>
              <span style={{ fontSize: '11px', background: '#e0f2fe', color: '#0369a1', padding: '2px 8px', borderRadius: '12px', fontWeight: 'bold' }}>
                ID: #{customer.id}
              </span>
            </div>
            <div style={{ fontSize: '13px', color: '#64748b', marginTop: '3px', display: 'flex', gap: '15px', flexWrap: 'wrap' }}>
              <span>📞 {customer.phone || 'දුරකථන අංකයක් නැත'}</span>
              <span>📍 {customer.address || 'ලිපිනයක් නැත'}</span>
              {customer.nic && <span>🪪 {customer.nic}</span>}
            </div>
          </div>
        </div>

        {/* Right: Balance Cards and Quick Actions */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          
          <div style={{ background: currentBalance > 0 ? '#fef2f2' : '#f0fdf4', border: `1px solid ${currentBalance > 0 ? '#fecaca' : '#bbf7d0'}`, borderRadius: '8px', padding: '8px 16px', textAlign: 'right' }}>
            <div style={{ fontSize: '11px', color: currentBalance > 0 ? '#991b1b' : '#166534', fontWeight: 'bold' }}>වත්මන් ණය ශේෂය</div>
            <div style={{ fontSize: '18px', fontWeight: '800', color: currentBalance > 0 ? '#dc2626' : '#15803d' }}>
              රු. {currentBalance.toLocaleString('en-US', { minimumFractionDigits: 2 })}
            </div>
          </div>

          {/* Money In Button */}
          <button
            onClick={() => setPaymentModalOpen(true)}
            style={{
              background: '#16a34a',
              color: '#fff',
              border: 'none',
              borderRadius: '8px',
              padding: '9px 15px',
              fontWeight: 'bold',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '13px',
              boxShadow: '0 2px 4px rgba(22, 163, 74, 0.25)'
            }}
          >
            💵 මුදල් ලබාගැනීම
          </button>

          {/* Add Debt Button */}
          <button
            onClick={() => setLoanModalOpen(true)}
            style={{
              background: '#ea580c',
              color: '#fff',
              border: 'none',
              borderRadius: '8px',
              padding: '9px 15px',
              fontWeight: 'bold',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '13px',
              boxShadow: '0 2px 4px rgba(234, 88, 12, 0.25)'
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
                padding: '9px 14px',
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
          📊 දළ විශ්ලේෂණය (Overview)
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
      </div>

      {/* ----------------- Main Content Area ----------------- */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '20px' }}>

        {/* TAB 1: OVERVIEW */}
        {activeTab === 'overview' && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '16px' }}>
            <div style={{ background: '#fff', padding: '18px', borderRadius: '10px', border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
              <div style={{ fontSize: '13px', color: '#64748b' }}>සම්පූර්ණ මිලදී ගැනීම් (Total Sales)</div>
              <div style={{ fontSize: '22px', fontWeight: '800', color: '#0f172a', marginTop: '6px' }}>
                රු. {invoices.reduce((acc, cur) => acc + Number(cur.grandTotal || cur.finalAmount || cur.total || 0), 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}
              </div>
              <div style={{ fontSize: '12px', color: '#0284c7', marginTop: '4px' }}>බිල්පත් {invoices.length} ක් නිකුත් කර ඇත</div>
            </div>

            <div style={{ background: '#fff', padding: '18px', borderRadius: '10px', border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
              <div style={{ fontSize: '13px', color: '#64748b' }}>ගෙවීමට ඇති ශේෂය (Current Balance)</div>
              <div style={{ fontSize: '22px', fontWeight: '800', color: currentBalance > 0 ? '#dc2626' : '#16a34a', marginTop: '6px' }}>
                රු. {currentBalance.toLocaleString('en-US', { minimumFractionDigits: 2 })}
              </div>
              <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>ණය සීමාව: රු. {Number(customer.creditLimit || 0).toLocaleString('en-US')}</div>
            </div>

            <div style={{ background: '#fff', padding: '18px', borderRadius: '10px', border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
              <div style={{ fontSize: '13px', color: '#64748b' }}>අවසන් ගනුදෙනු දිනය</div>
              <div style={{ fontSize: '16px', fontWeight: '700', color: '#334155', marginTop: '8px' }}>
                {transactions.length > 0 ? formatDateTime(transactions[0].date || transactions[0].createdAt) : 'ගනුදෙනු නැත'}
              </div>
              <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>මුළු ගනුදෙනු: {transactions.length}</div>
            </div>
          </div>
        )}

        {/* TAB 2: LEDGER / TRANSACTIONS WITH PRINT BUTTON */}
        {activeTab === 'ledger' && (
          <div style={{ background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0', padding: '16px', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '10px' }}>
              <h3 style={{ margin: 0, fontSize: '16px', color: '#0f172a' }}>පාරිභෝගික ගනුදෙනු ඉතිහාසය (Ledger)</h3>
              
              {/* PRINT BUTTON FOR TRANSACTION HISTORY */}
              <button
                onClick={printLedgerStatement}
                style={{
                  background: '#0284c7',
                  color: '#fff',
                  border: 'none',
                  borderRadius: '6px',
                  padding: '8px 16px',
                  fontWeight: 'bold',
                  fontSize: '13px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  boxShadow: '0 2px 4px rgba(2, 132, 199, 0.25)'
                }}
              >
                🖨️ ගිණුම් ප්‍රකාශය Print කරන්න
              </button>
            </div>

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
                <thead>
                  <tr style={{ background: '#f1f5f9', color: '#475569', borderBottom: '2px solid #e2e8f0' }}>
                    <th style={{ padding: '10px 12px' }}>දිනය සහ වේලාව</th>
                    <th style={{ padding: '10px 12px' }}>විස්තරය</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>ණය එකතු වීම් (+)</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>ලැබුණු මුදල් (-)</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>පෙර ශේෂය</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>නව ශේෂය</th>
                    <th style={{ padding: '10px 12px', textAlign: 'center' }}>Print</th>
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
                      const isCredit = tx.type === 'CREDIT' || tx.credit;
                      return (
                        <tr key={tx.id || idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '10px 12px', fontWeight: '500', color: '#334155' }}>
                            {formatDateTime(tx.date || tx.createdAt)}
                          </td>
                          <td style={{ padding: '10px 12px' }}>
                            <div>{tx.note || tx.description || (isCredit ? 'මුදල් ලැබීම' : 'ණය ලබාගැනීම')}</div>
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 'bold', color: '#dc2626' }}>
                            {!isCredit ? `රු. ${Number(tx.amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}` : '—'}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 'bold', color: '#16a34a' }}>
                            {isCredit ? `රු. ${Number(tx.amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}` : '—'}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', color: '#64748b' }}>
                            රු. {Number(tx.previousBalance || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 'bold', color: '#0f172a' }}>
                            රු. {Number(tx.newBalance || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                            <button
                              onClick={() => printThermalReceipt({
                                title: isCredit ? 'මුදල් ලැබීම් රිසිට්පත' : 'ණය රිසිට්පත',
                                type: isCredit ? 'PAYMENT' : 'LOAN',
                                amount: tx.amount,
                                oldBal: tx.previousBalance || 0,
                                newBal: tx.newBalance || 0,
                                note: tx.note || tx.description
                              })}
                              style={{
                                background: '#f8fafc',
                                border: '1px solid #cbd5e1',
                                borderRadius: '4px',
                                padding: '4px 8px',
                                cursor: 'pointer',
                                fontSize: '11px'
                              }}
                            >
                              🖨️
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

        {/* TAB 3: INVOICES (WITH DATE AND TIME FOR EVERY BILL) */}
        {activeTab === 'invoices' && (
          <div style={{ background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0', padding: '16px', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
            <h3 style={{ margin: '0 0 14px 0', fontSize: '16px', color: '#0f172a' }}>නිකුත් කළ බිල්පත් (Invoices)</h3>

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
                <thead>
                  <tr style={{ background: '#f1f5f9', color: '#475569', borderBottom: '2px solid #e2e8f0' }}>
                    <th style={{ padding: '10px 12px' }}>බිල්පත් අංකය (Invoice No)</th>
                    <th style={{ padding: '10px 12px' }}>නිකුත් කළ දිනය සහ වේලාව (Date & Time)</th>
                    <th style={{ padding: '10px 12px' }}>භාණ්ඩ ගණන</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>මුළු එකතුව</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>ගෙවූ මුදල</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>ණය මුදල</th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.length === 0 ? (
                    <tr>
                      <td colSpan="6" style={{ padding: '30px', textAlign: 'center', color: '#94a3b8' }}>
                        බිල්පත් කිසිවක් හමු නොවීය.
                      </td>
                    </tr>
                  ) : (
                    invoices.map((inv, idx) => {
                      const totalAmt = Number(inv.grandTotal || inv.finalAmount || inv.total || 0);
                      const paidAmt = Number(inv.paidAmount || inv.cashTendered || 0);
                      const creditAmt = Math.max(0, totalAmt - paidAmt);

                      return (
                        <tr key={inv.id || idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '10px 12px', fontWeight: 'bold', color: '#0284c7' }}>
                            #{inv.invoiceNo || inv.invoiceNumber || inv.id}
                          </td>
                          {/* ✅ දිනය සහ වේලාව පැහැදිලිව දර්ශනය වීම */}
                          <td style={{ padding: '10px 12px', fontWeight: '600', color: '#1e293b' }}>
                            📅 {formatDateTime(inv.date || inv.createdAt)}
                          </td>
                          <td style={{ padding: '10px 12px', color: '#64748b' }}>
                            {Array.isArray(inv.items) ? `${inv.items.length} අයිතම` : '1 අයිතමය'}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 'bold' }}>
                            රු. {totalAmt.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', color: '#16a34a' }}>
                            රු. {paidAmt.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 'bold', color: creditAmt > 0 ? '#dc2626' : '#64748b' }}>
                            රු. {creditAmt.toLocaleString('en-US', { minimumFractionDigits: 2 })}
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

        {/* TAB 4: LOANS */}
        {activeTab === 'loans' && (
          <div style={{ background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0', padding: '16px', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
            <h3 style={{ margin: '0 0 14px 0', fontSize: '16px', color: '#0f172a' }}>ණය ලේඛනය (Loans & Credit List)</h3>

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
                <thead>
                  <tr style={{ background: '#f1f5f9', color: '#475569', borderBottom: '2px solid #e2e8f0' }}>
                    <th style={{ padding: '10px 12px' }}>දිනය සහ වේලාව</th>
                    <th style={{ padding: '10px 12px' }}>සටහන</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>ණය මුදල</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>ඉතිරි ශේෂය</th>
                    <th style={{ padding: '10px 12px', textAlign: 'center' }}>තත්ත්වය</th>
                  </tr>
                </thead>
                <tbody>
                  {loans.length === 0 ? (
                    <tr>
                      <td colSpan="5" style={{ padding: '30px', textAlign: 'center', color: '#94a3b8' }}>
                        විශේෂ ණය සටහන් කිසිවක් හමු නොවීය.
                      </td>
                    </tr>
                  ) : (
                    loans.map((loan, idx) => (
                      <tr key={loan.id || idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '10px 12px', fontWeight: '500' }}>{formatDateTime(loan.date || loan.createdAt)}</td>
                        <td style={{ padding: '10px 12px' }}>{loan.note || loan.description || 'ණය ලබාගැනීම'}</td>
                        <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 'bold', color: '#dc2626' }}>
                          රු. {Number(loan.amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                        </td>
                        <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 'bold' }}>
                          රු. {Number(loan.balance || loan.amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                        </td>
                        <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                          <span style={{ fontSize: '11px', padding: '3px 8px', borderRadius: '10px', background: '#fee2e2', color: '#b91c1c', fontWeight: 'bold' }}>
                            {loan.status || 'UNPAID'}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

      </div>

      {/* ----------------- MODAL 1: මුදල් ලබාගැනීම (MONEY IN / PAYMENT) ----------------- */}
      {paymentModalOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.65)', backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10000, padding: '15px' }}>
          <div style={{ background: '#fff', borderRadius: '12px', width: '100%', maxWidth: '440px', overflow: 'hidden', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.2)' }}>
            
            <div style={{ background: '#16a34a', color: '#fff', padding: '14px 18px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: '16px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                💵 මුදල් ලබාගැනීම (Payment Received)
              </h3>
              <button onClick={() => setPaymentModalOpen(false)} style={{ background: 'none', border: 'none', color: '#fff', fontSize: '18px', cursor: 'pointer' }}>✕</button>
            </div>

            <form onSubmit={handleSavePayment} style={{ padding: '18px' }}>
              
              {/* ✅ LIVE CALCULATION DISPLAY */}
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

              <div style={{ marginBottom: '14px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', color: '#334155', marginBottom: '6px' }}>
                  සටහන (Optional Note):
                </label>
                <input
                  type="text"
                  placeholder="උදා: අද දින ගෙවීම / Cheque / Bank Transfer"
                  value={payNote}
                  onChange={(e) => setPayNote(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '13px', boxSizing: 'border-box' }}
                />
              </div>

              <div style={{ marginBottom: '18px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <input 
                  type="checkbox" 
                  id="payPrintCheck" 
                  checked={autoPrintAfterSave} 
                  onChange={(e) => setAutoPrintAfterSave(e.target.checked)} 
                />
                <label htmlFor="payPrintCheck" style={{ fontSize: '13px', color: '#475569', cursor: 'pointer' }}>
                  සුරැකි පසු ස්වයංක්‍රීයව රිසිට්පත Print කරන්න (🖨️)
                </label>
              </div>

              <div style={{ display: 'flex', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setPaymentModalOpen(false)}
                  style={{ flex: 1, padding: '10px', background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: '6px', color: '#475569', fontWeight: 'bold', cursor: 'pointer' }}
                >
                  අවලංගු කරන්න
                </button>
                <button
                  type="submit"
                  style={{ flex: 2, padding: '10px', background: '#16a34a', border: 'none', borderRadius: '6px', color: '#fff', fontWeight: 'bold', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
                >
                  💾 සුරකින්න {autoPrintAfterSave && '& 🖨️ Print'}
                </button>
              </div>

            </form>
          </div>
        </div>
      )}

      {/* ----------------- MODAL 2: ණය එකතු කිරීම (ADD DEBT / LOAN) ----------------- */}
      {loanModalOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.65)', backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10000, padding: '15px' }}>
          <div style={{ background: '#fff', borderRadius: '12px', width: '100%', maxWidth: '440px', overflow: 'hidden', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.2)' }}>
            
            <div style={{ background: '#ea580c', color: '#fff', padding: '14px 18px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: '16px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                ➕ ණය එකතු කිරීම (Add Debt / Credit)
              </h3>
              <button onClick={() => setLoanModalOpen(false)} style={{ background: 'none', border: 'none', color: '#fff', fontSize: '18px', cursor: 'pointer' }}>✕</button>
            </div>

            <form onSubmit={handleSaveLoan} style={{ padding: '18px' }}>
              
              {/* ✅ LIVE CALCULATION DISPLAY */}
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

              <div style={{ marginBottom: '14px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', color: '#334155', marginBottom: '6px' }}>
                  ණය ලබාදුන් හේතුව / සටහන:
                </label>
                <input
                  type="text"
                  placeholder="උදා: විශේෂ ණය මුදලක් / අත්තිකාරම් මුදලක්"
                  value={loanNote}
                  onChange={(e) => setLoanNote(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '13px', boxSizing: 'border-box' }}
                />
              </div>

              <div style={{ marginBottom: '18px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <input 
                  type="checkbox" 
                  id="loanPrintCheck" 
                  checked={autoPrintAfterSave} 
                  onChange={(e) => setAutoPrintAfterSave(e.target.checked)} 
                />
                <label htmlFor="loanPrintCheck" style={{ fontSize: '13px', color: '#475569', cursor: 'pointer' }}>
                  සුරැකි පසු ස්වයංක්‍රීයව රිසිට්පත Print කරන්න (🖨️)
                </label>
              </div>

              <div style={{ display: 'flex', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setLoanModalOpen(false)}
                  style={{ flex: 1, padding: '10px', background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: '6px', color: '#475569', fontWeight: 'bold', cursor: 'pointer' }}
                >
                  අවලංගු කරන්න
                </button>
                <button
                  type="submit"
                  style={{ flex: 2, padding: '10px', background: '#ea580c', border: 'none', borderRadius: '6px', color: '#fff', fontWeight: 'bold', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
                >
                  💾 සුරකින්න {autoPrintAfterSave && '& 🖨️ Print'}
                </button>
              </div>

            </form>
          </div>
        </div>
      )}

    </div>
  );
}