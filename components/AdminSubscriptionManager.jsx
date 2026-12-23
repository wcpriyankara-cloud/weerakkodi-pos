'use client';
// components/AdminSubscriptionManager.jsx
// 👑 Exclusive Super Admin Pro Licensing Console for wcpriyankara@gmail.com

import React, { useState, useEffect, useCallback } from 'react';
import { db } from '@/lib/firebase';
import { collection, getDocs, doc, setDoc, deleteDoc, serverTimestamp } from 'firebase/firestore';
import { SUPER_ADMIN_EMAIL } from '@/lib/planManager';

export default function AdminSubscriptionManager({ currentUser }) {
  const userEmail = String(currentUser?.email || '').trim().toLowerCase();
  const isSuperAdmin = userEmail === SUPER_ADMIN_EMAIL.toLowerCase();

  const [subscriptions, setSubscriptions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [targetEmail, setTargetEmail] = useState('');
  const [targetUid, setTargetUid] = useState('');
  const [durationMonths, setDurationMonths] = useState('12'); // Default 1 Year
  const [notes, setNotes] = useState('');
  const [actionMsg, setActionMsg] = useState('');

  // 1. Pro Users ලැයිස්තුව Cloud එකෙන් ලබාගැනීම
  const fetchSubscriptions = useCallback(async () => {
    if (!isSuperAdmin || !db) return;
    setLoading(true);
    try {
      const snap = await getDocs(collection(db, 'subscriptions'));
      const list = [];
      snap.forEach((d) => list.push({ id: d.id, ...d.data() }));
      setSubscriptions(list);
    } catch (err) {
      console.error('Error fetching subscriptions:', err);
    } finally {
      setLoading(false);
    }
  }, [isSuperAdmin]);

  useEffect(() => {
    if (isSuperAdmin) {
      fetchSubscriptions();
    }
  }, [isSuperAdmin, fetchSubscriptions]);

  // Super Admin නොවේ නම් කිසිවක් පෙන්වන්නේ නැත (100% Hidden & Protected)
  if (!isSuperAdmin) return null;

  // 2. පාරිභෝගිකයෙකුට Pro License එක ලබා දීම
  const handleGrantPro = async (e) => {
    e.preventDefault();
    if (!targetEmail.trim()) {
      alert('කරුණාකර පාරිභෝගිකයාගේ Email ලිපිනය ඇතුළත් කරන්න.');
      return;
    }

    const cleanEmail = targetEmail.trim().toLowerCase();
    const docId = targetUid.trim() || cleanEmail.replace(/[^a-zA-Z0-9]/g, '_');

    let validUntilDate = new Date();
    if (durationMonths === 'lifetime') {
      validUntilDate = new Date('2099-12-31');
    } else {
      validUntilDate.setMonth(validUntilDate.getMonth() + parseInt(durationMonths, 10));
    }

    try {
      setActionMsg('⏳ Pro License සක්‍රීය වෙමින් පවතී...');
      await setDoc(doc(db, 'subscriptions', docId), {
        email: cleanEmail,
        uid: targetUid.trim() || null,
        status: 'active',
        plan: 'pro_cloud_sync',
        approvedBy: SUPER_ADMIN_EMAIL,
        validUntil: validUntilDate.toISOString(),
        notes: notes.trim() || 'Payment Verified',
        updatedAt: serverTimestamp(),
      });

      setActionMsg(`✅ සාර්ථකයි! ${cleanEmail} සඳහා Pro Cloud Sync සක්‍රීය කරන ලදී.`);
      setTargetEmail('');
      setTargetUid('');
      setNotes('');
      fetchSubscriptions();
    } catch (err) {
      setActionMsg('❌ දෝෂයකි: ' + err.message);
    }
  };

  // 3. Pro License එක අහෝසි කිරීම (Revoke / Deactivate)
  const handleRevokePro = async (subId, email) => {
    if (!window.confirm(`⚠️ ${email} ගිණුමේ Pro Cloud Sync අයිතිය අහෝසි (Revoke) කිරීමට අවශ්‍යද?`)) return;

    try {
      await deleteDoc(doc(db, 'subscriptions', subId));
      alert(`✅ ${email} ගිණුමේ Pro License එක අහෝසි කරන ලදී.`);
      fetchSubscriptions();
    } catch (err) {
      alert('❌ අහෝසි කිරීම අසාර්ථකයි: ' + err.message);
    }
  };

  return (
    <div style={{ marginTop: '24px', background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)', border: '2px solid #38bdf8', borderRadius: '16px', padding: '24px', color: '#fff' }}>
      
      {/* Admin Console Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(56,189,248,0.3)', paddingBottom: '14px', marginBottom: '18px' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '18px', color: '#38bdf8', display: 'flex', alignItems: 'center', gap: '8px' }}>
            👑 Super Admin Pro License Console
          </h3>
          <span style={{ fontSize: '12px', color: '#94a3b8' }}>
            Logged as Master Admin: <strong>{SUPER_ADMIN_EMAIL}</strong>
          </span>
        </div>
        <button onClick={fetchSubscriptions} style={{ padding: '6px 14px', background: '#38bdf8', color: '#000', border: 'none', borderRadius: '6px', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer' }}>
          🔄 Refresh Pro Users ({subscriptions.length})
        </button>
      </div>

      {/* Grant License Form */}
      <form onSubmit={handleGrantPro} style={{ background: 'rgba(255,255,255,0.05)', padding: '16px', borderRadius: '12px', marginBottom: '20px' }}>
        <h4 style={{ margin: '0 0 12px 0', fontSize: '14px', color: '#fbbf24' }}>
          ➕ නව පාරිභෝගිකයෙකුට Cloud Sync (Pro) සක්‍රීය කරන්න:
        </h4>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', marginBottom: '12px' }}>
          <div>
            <label style={{ fontSize: '11px', color: '#cbd5e1' }}>User Email (අනිවාර්යයි)*</label>
            <input
              type="email"
              required
              placeholder="customer@gmail.com"
              value={targetEmail}
              onChange={(e) => setTargetEmail(e.target.value)}
              style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid #475569', background: '#0f172a', color: '#fff', boxSizing: 'border-box' }}
            />
          </div>
          <div>
            <label style={{ fontSize: '11px', color: '#cbd5e1' }}>Duration (වලංගු කාලය)</label>
            <select
              value={durationMonths}
              onChange={(e) => setDurationMonths(e.target.value)}
              style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid #475569', background: '#0f172a', color: '#fff', boxSizing: 'border-box' }}
            >
              <option value="1">මාස 1 (1 Month)</option>
              <option value="3">මාස 3 (3 Months)</option>
              <option value="6">මාස 6 (6 Months)</option>
              <option value="12">වසර 1 (1 Year - Standard)</option>
              <option value="lifetime">Lifetime (සදාකාලික)</option>
            </select>
          </div>
          <div>
            <label style={{ fontSize: '11px', color: '#cbd5e1' }}>Payment / Slip Reference</label>
            <input
              type="text"
              placeholder="Bank Slip #00124"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid #475569', background: '#0f172a', color: '#fff', boxSizing: 'border-box' }}
            />
          </div>
        </div>
        <button type="submit" style={{ padding: '10px 20px', background: '#22c55e', color: '#000', border: 'none', borderRadius: '8px', fontWeight: 'bold', fontSize: '13px', cursor: 'pointer' }}>
          ⚡ Activate Pro Cloud Sync
        </button>
      </form>

      {actionMsg && (
        <div style={{ marginBottom: '16px', padding: '10px', background: actionMsg.startsWith('✅') ? 'rgba(34,197,94,0.2)' : 'rgba(239,68,68,0.2)', border: '1px solid #334155', borderRadius: '8px', fontSize: '12px' }}>
          {actionMsg}
        </div>
      )}

      {/* Subscribed Users Table */}
      <h4 style={{ margin: '0 0 10px 0', fontSize: '14px', color: '#38bdf8' }}>
        📋 දැනට Pro License ලබාදී ඇති පාරිභෝගිකයන්:
      </h4>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
          <thead>
            <tr style={{ background: '#1e293b', textAlign: 'left', color: '#94a3b8' }}>
              <th style={{ padding: '8px' }}>User Email</th>
              <th style={{ padding: '8px' }}>Status</th>
              <th style={{ padding: '8px' }}>Valid Until</th>
              <th style={{ padding: '8px' }}>Notes / Payment</th>
              <th style={{ padding: '8px' }}>Action</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={5} style={{ padding: '16px', textAlign: 'center' }}>⏳ Loading Pro Users...</td></tr>
            ) : subscriptions.length === 0 ? (
              <tr><td colSpan={5} style={{ padding: '16px', textAlign: 'center', color: '#94a3b8' }}>දැනට කිසිදු Pro පාරිභෝගිකයෙකු නැත.</td></tr>
            ) : (
              subscriptions.map((s) => {
                const isExpired = s.validUntil && new Date(s.validUntil) < new Date();
                return (
                  <tr key={s.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                    <td style={{ padding: '8px', fontWeight: 'bold' }}>{s.email}</td>
                    <td style={{ padding: '8px' }}>
                      <span style={{ padding: '2px 8px', borderRadius: '4px', fontSize: '10px', background: isExpired ? '#ef4444' : '#22c55e', color: isExpired ? '#fff' : '#000', fontWeight: 'bold' }}>
                        {isExpired ? 'EXPIRED' : 'ACTIVE PRO'}
                      </span>
                    </td>
                    <td style={{ padding: '8px', color: '#fbbf24' }}>
                      {s.validUntil ? new Date(s.validUntil).toLocaleDateString('si-LK') : 'Lifetime'}
                    </td>
                    <td style={{ padding: '8px', color: '#cbd5e1' }}>{s.notes || '-'}</td>
                    <td style={{ padding: '8px' }}>
                      <button onClick={() => handleRevokePro(s.id, s.email)} style={{ background: '#ef4444', color: '#fff', border: 'none', padding: '4px 8px', borderRadius: '4px', fontSize: '11px', cursor: 'pointer', fontWeight: 'bold' }}>
                        Revoke ✖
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
  );
}