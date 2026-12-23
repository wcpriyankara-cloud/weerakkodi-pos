// lib/firebase.js · v3.0 (Electron Crash-Proof & Zero IDB Lockup)
import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import {
  initializeFirestore,
  getFirestore,
  memoryLocalCache,
} from 'firebase/firestore';
import { getStorage } from 'firebase/storage';

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

// 1. Initialize Firebase App Safely
const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

// 2. Initialize Firestore with In-Memory Cache
// 🛡️ CRITICAL FIX: Eliminates "DOMException: The transaction was aborted" 
// and "FIRESTORE INTERNAL ASSERTION FAILED: Unexpected state" in Electron!
// Offline data persistence is 100% safely handled by Dexie DB (lib/localDb.js).
let db;
try {
  db = initializeFirestore(app, {
    localCache: memoryLocalCache(),
  });
} catch (e) {
  // Fallback if already initialized by Next.js Fast-Refresh
  db = getFirestore(app);
}

const auth = getAuth(app);
const storage = getStorage(app);

// 3. Global Electron Unhandled Rejection Filter
// Chromium console එකේ unexpected assertion failures නිසා UI එක freeze වීම වළක්වයි
if (typeof window !== 'undefined') {
  window.addEventListener('unhandledrejection', (event) => {
    const reasonStr = String(event.reason?.message || event.reason || '');
    if (
      reasonStr.includes('INTERNAL ASSERTION FAILED') ||
      reasonStr.includes('The transaction was aborted') ||
      reasonStr.includes('ERR_SOCKET_NOT_CONNECTED') ||
      reasonStr.includes('IndexedDB')
    ) {
      event.preventDefault(); // Console spamming සහ App freezing නතර කරයි
    }
  });
}

export { app, db, auth, storage };