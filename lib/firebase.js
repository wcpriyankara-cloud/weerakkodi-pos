// lib/firebase.js
import { initializeApp, getApps, getApp } from 'firebase/app';
import { 
  initializeFirestore, 
  memoryLocalCache, 
  getFirestore,
  disableNetwork,
  enableNetwork 
} from 'firebase/firestore';
import { getAuth } from 'firebase/auth';

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

// 1. Initialize App safely
const app = !getApps().length ? initializeApp(firebaseConfig) : getApp();

// 2. Initialize Firestore using memory cache (prevents Electron IndexedDB transaction collisions)
let db;
try {
  db = initializeFirestore(app, {
    localCache: memoryLocalCache(),
  });
} catch (e) {
  db = getFirestore(app);
}

const auth = getAuth(app);

// 3. Global Quota Circuit Breaker & Electron Error Suppression
if (typeof window !== 'undefined') {
  let isQuotaExceeded = false;

  // Global Unhandled Promise Rejection Handler
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event?.reason;
    const msg = typeof reason === 'string' ? reason : reason?.message || '';

    // If quota is exhausted or write stream choked, trip the circuit breaker
    if (
      msg.includes('resource-exhausted') || 
      msg.includes('Quota exceeded') ||
      msg.includes('Write stream exhausted')
    ) {
      if (!isQuotaExceeded) {
        isQuotaExceeded = true;
        console.warn('⚠️ [Firebase Circuit Breaker] Daily Cloud Quota Exceeded. Switching seamlessly to 100% Offline Dexie DB.');
        try {
          // Disables Firebase background retry loops so memory stream doesn't choke Electron
          disableNetwork(db).catch(() => {});
        } catch (_) {}
      }
      // Suppress unhandled rejection from bubbling to Electron UI crash
      event.preventDefault();
      return;
    }

    // Filter IndexedDB / Electron internal transaction collision noise
    if (
      msg.includes('INTERNAL ASSERTION FAILED') ||
      msg.includes('The transaction was aborted') ||
      msg.includes('ERR_SOCKET_NOT_CONNECTED') ||
      msg.includes('IndexedDB')
    ) {
      event.preventDefault();
    }
  });

  // Export helper to check quota status across app
  window.__isFirebaseQuotaExceeded = () => isQuotaExceeded;
  window.__resetFirebaseQuotaBreaker = () => {
    isQuotaExceeded = false;
    try {
      enableNetwork(db).catch(() => {});
    } catch (_) {}
  };
}

export { app, db, auth };
export default app;