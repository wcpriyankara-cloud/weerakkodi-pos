// lib/dualStorageManager.js
import localDb from './localDb';
import { PlanManager } from './planManager';

let saveDebounceTimer = null;

export const DualStorageManager = {
  /**
   * සියලුම Dexie Tables තනි Master JSON File එකක් ලෙස Hard Disk එකේ Save කරයි
   */
  async syncToMasterDiskJson() {
    if (typeof window === 'undefined' || !window.electronAPI?.saveMasterJson) {
      return;
    }

    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = setTimeout(async () => {
      try {
        const [
          invoices,
          customers,
          products,
          loans,
          customerPayments,
          customerTransactions,
          businessProfile,
          categories
        ] = await Promise.all([
          localDb.invoices ? localDb.invoices.toArray() : [],
          localDb.customers ? localDb.customers.toArray() : [],
          localDb.products ? localDb.products.toArray() : [],
          localDb.loans ? localDb.loans.toArray() : [],
          localDb.customerPayments ? localDb.customerPayments.toArray() : [],
          localDb.customerTransactions ? localDb.customerTransactions.toArray() : [],
          localDb.businessProfile ? localDb.businessProfile.toArray() : [],
          localDb.categories ? localDb.categories.toArray() : [],
        ]);

        const masterPayload = {
          appName: 'Weerakkodi POS System',
          version: '13.0',
          lastBackupDate: new Date().toISOString(),
          planTier: PlanManager.getPlanStatus().tier,
          tables: {
            invoices,
            customers,
            products,
            loans,
            customerPayments,
            customerTransactions,
            businessProfile,
            categories,
          }
        };

        const jsonString = JSON.stringify(masterPayload, null, 2);
        const res = await window.electronAPI.saveMasterJson(jsonString);

        if (res?.success) {
          console.log('🛡️ [Dual-Storage] Hard Disk JSON Master Backup Updated:', res.path);
        }
      } catch (err) {
        console.error('❌ [Dual-Storage] Failed to save Hard Disk JSON backup:', err);
      }
    }, 1200); // 1.2s Debounce (Disk wear & performance optimization)
  },

  /**
   * App එක Startup වන විට IndexedDB එක පරීක්ෂා කර, එය හිස් නම් Hard Disk JSON File එකෙන් Auto-Restore කරයි
   */
  async autoRestoreIfNeeded() {
    if (typeof window === 'undefined' || !window.electronAPI?.loadMasterJson) return;

    try {
      const customerCount = await localDb.customers.count();
      const invoiceCount = await localDb.invoices.count();

      // IndexedDB එකේ දත්ත නොමැති නම් පමණක් Restore ක්‍රියාත්මක වේ
      if (customerCount === 0 && invoiceCount === 0) {
        console.warn('⚠️ [Dual-Storage] Local IndexedDB is empty! Checking for Hard Disk Master JSON backup...');
        const res = await window.electronAPI.loadMasterJson();

        if (res?.success && res.data) {
          const parsed = JSON.parse(res.data);
          const tables = parsed.tables || parsed.data;

          if (tables) {
            await localDb.transaction('rw', [
              localDb.invoices,
              localDb.customers,
              localDb.products,
              localDb.loans,
              localDb.customerPayments,
              localDb.customerTransactions,
              localDb.businessProfile
            ], async () => {
              if (tables.invoices?.length) await localDb.invoices.bulkPut(tables.invoices);
              if (tables.customers?.length) await localDb.customers.bulkPut(tables.customers);
              if (tables.products?.length) await localDb.products.bulkPut(tables.products);
              if (tables.loans?.length) await localDb.loans.bulkPut(tables.loans);
              if (tables.customerPayments?.length) await localDb.customerPayments.bulkPut(tables.customerPayments);
              if (tables.customerTransactions?.length) await localDb.customerTransactions.bulkPut(tables.customerTransactions);
              if (tables.businessProfile?.length) await localDb.businessProfile.bulkPut(tables.businessProfile);
            });

            console.log('✅ [Dual-Storage] 100% Data Auto-Restored from PC Hard Disk JSON File!');
            window.dispatchEvent(new Event('local-db-updated'));
          }
        }
      }
    } catch (err) {
      console.error('❌ [Dual-Storage] Auto-Restore failed:', err);
    }
  }
};