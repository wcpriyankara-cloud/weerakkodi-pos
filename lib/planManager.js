// lib/planManager.js
import { db } from './firebase';
import { doc, getDoc, setDoc, collection, query, where, getDocs } from 'firebase/firestore';

export const SUPER_ADMIN_EMAIL = 'wcpriyankara@gmail.com';

export const PlanManager = {
  // 1. පරිශීලකයා Super Admin ද යන්න පරීක්ෂා කිරීම
  isSuperAdmin(userEmail) {
    if (!userEmail) return false;
    return String(userEmail).trim().toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase();
  },

  // 2. Local State එකෙන් Plan එක කියවීම
  getPlanStatus() {
    if (typeof window === 'undefined') {
      return { isPaid: false, isCloudEnabled: false, tier: 'FREE_LOCAL_DUAL', isSuperAdmin: false };
    }

    const savedPlan = localStorage.getItem('weerakkodi_pos_tier'); // 'pro' or 'free'
    const adminFlag = localStorage.getItem('weerakkodi_is_superadmin') === 'true';
    const isPaid = savedPlan === 'pro' || adminFlag;

    return {
      isPaid,
      isCloudEnabled: isPaid,
      isSuperAdmin: adminFlag,
      tier: isPaid ? 'PAID_CLOUD_SYNC' : 'FREE_LOCAL_DUAL',
      expiryDate: localStorage.getItem('weerakkodi_pro_expiry') || null,
    };
  },

  // 3. 🛡️ Firebase Server එකෙන් Pro License එක Live Verify කිරීම
  async verifyUserSubscription(user) {
    if (!user || !user.email) {
      this.setLocalPlan('free', false);
      return { isPaid: false, isCloudEnabled: false };
    }

    const userEmail = String(user.email).trim().toLowerCase();
    const userUid = String(user.uid || '').trim();

    // 👑 Super Admin bypass — Always PRO
    if (this.isSuperAdmin(userEmail)) {
      this.setLocalPlan('pro', true, '2099-12-31');
      return { isPaid: true, isCloudEnabled: true, isSuperAdmin: true };
    }

    try {
      if (!db || typeof navigator !== 'undefined' && !navigator.onLine) {
        return this.getPlanStatus();
      }

      // Check Firestore subscriptions collection by UID or Email
      let isApprovedPro = false;
      let validUntil = null;

      // Check by UID first
      if (userUid) {
        const subDoc = await getDoc(doc(db, 'subscriptions', userUid));
        if (subDoc.exists()) {
          const data = subDoc.data();
          if (data.status === 'active' && (!data.validUntil || new Date(data.validUntil) > new Date())) {
            isApprovedPro = true;
            validUntil = data.validUntil;
          }
        }
      }

      // Fallback: Check by Email
      if (!isApprovedPro && userEmail) {
        const q = query(collection(db, 'subscriptions'), where('email', '==', userEmail), where('status', '==', 'active'));
        const snap = await getDocs(q);
        if (!snap.empty) {
          const data = snap.docs[0].data();
          if (!data.validUntil || new Date(data.validUntil) > new Date()) {
            isApprovedPro = true;
            validUntil = data.validUntil;
          }
        }
      }

      if (isApprovedPro) {
        this.setLocalPlan('pro', false, validUntil);
        return { isPaid: true, isCloudEnabled: true, validUntil };
      } else {
        this.setLocalPlan('free', false);
        return { isPaid: false, isCloudEnabled: false };
      }
    } catch (err) {
      console.warn('[PlanManager] Subscription verification fallback to local cache:', err?.message);
      return this.getPlanStatus();
    }
  },

  // 4. LocalStorage එකෙහි සුරැකීම
  setLocalPlan(tier = 'free', isSuperAdmin = false, expiry = '') {
    if (typeof window !== 'undefined') {
      localStorage.setItem('weerakkodi_pos_tier', tier);
      localStorage.setItem('weerakkodi_is_superadmin', isSuperAdmin ? 'true' : 'false');
      if (expiry) localStorage.setItem('weerakkodi_pro_expiry', expiry);
      else localStorage.removeItem('weerakkodi_pro_expiry');
      window.dispatchEvent(new Event('weerakkodi-plan-changed'));
    }
  }
};