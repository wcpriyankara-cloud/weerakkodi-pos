// lib/planManager.js

export const PlanManager = {
  // Plan Status එක ලබාගැනීම
  getPlanStatus() {
    if (typeof window === 'undefined') {
      return { isPaid: false, isCloudEnabled: false, tier: 'FREE_LOCAL_DUAL' };
    }

    const savedPlan = localStorage.getItem('weerakkodi_pos_tier'); // 'free' or 'pro'
    const isPaid = savedPlan === 'pro' || savedPlan === 'paid';

    return {
      isPaid,
      isCloudEnabled: isPaid, // Free අයට Cloud Sync 100% OFF වේ
      tier: isPaid ? 'PAID_CLOUD_SYNC' : 'FREE_LOCAL_DUAL',
    };
  },

  // Plan එක Pro/Free ලෙස වෙනස් කිරීම (License / Payment Activation එකේදී)
  setPlanTier(tier = 'free') {
    if (typeof window !== 'undefined') {
      localStorage.setItem('weerakkodi_pos_tier', tier);
      window.dispatchEvent(new Event('weerakkodi-plan-changed'));
    }
  },

  // Free Tier එකේදැයි පරීක්ෂා කිරීම
  isFreeTier() {
    return !this.getPlanStatus().isPaid;
  }
};