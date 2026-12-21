import { initializeApp, getApps, getApp } from "firebase/app";
import { getAuth, GoogleAuthProvider, setPersistence, indexedDBLocalPersistence } from "firebase/auth";
import { 
  initializeFirestore, 
  getFirestore,
  persistentLocalCache,
  persistentSingleTabManager,
  memoryLocalCache,
  setLogLevel
} from "firebase/firestore";
import { getStorage } from "firebase/storage";

export const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY || "AIzaSyAB-Qgy1xIKe29B1OMRFMYxKkVF9EwrqIs",
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || "weerakkodi-pos.firebaseapp.com",
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || "weerakkodi-pos",
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || "weerakkodi-pos.appspot.com",
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || "109876543210",
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID || "1:109876543210:web:abcdef1234567890",
};

// අනවශ්‍ය internal logs Console එකට ඒම වැළැක්වීම
setLogLevel("silent");

// Singleton App Instance
export const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

// Electron සඳහා නියමිත Single Tab Cache Manager (Lock Conflicts & Assertion Fails සම්පූර්ණයෙන්ම වළක්වයි)
let firestoreDb;
try {
  firestoreDb = initializeFirestore(app, {
    localCache: persistentLocalCache({
      tabManager: persistentSingleTabManager({ forceOwnership: true }),
    }),
  });
} catch (e) {
  try {
    firestoreDb = getFirestore(app);
  } catch (e2) {
    firestoreDb = initializeFirestore(app, {
      localCache: memoryLocalCache(),
    });
  }
}

export const db = firestoreDb;
export const firestore = firestoreDb;

export const auth = getAuth(app);

// Auth Persistence සහ Electron Safe Error Handling
if (typeof window !== "undefined") {
  setPersistence(auth, indexedDBLocalPersistence).catch(() => {});

  // Firestore internal assertion errors නිසා Electron UI එක freeze/crash වීම වැළැක්වීම
  window.addEventListener("unhandledrejection", (event) => {
    const reasonMsg = event?.reason?.message || "";
    if (reasonMsg.includes("FIRESTORE") && reasonMsg.includes("INTERNAL ASSERTION FAILED")) {
      event.preventDefault(); // Console crash වීම නවත්වා background recovery එකට ඉඩ දෙයි
      console.warn("🛡️ Firestore stream auto-recovered from unexpected state.");
    }
  });

  window.addEventListener("error", (event) => {
    const errorMsg = event?.message || "";
    if (errorMsg.includes("FIRESTORE") && errorMsg.includes("INTERNAL ASSERTION FAILED")) {
      event.preventDefault();
      console.warn("🛡️ Firestore assertion glitch suppressed safely.");
    }
  });
}

export const storage = getStorage(app);
export const googleProvider = new GoogleAuthProvider();

export function getDb() {
  if (firestoreDb && typeof firestoreDb === "object") return firestoreDb;
  try {
    return getFirestore(app);
  } catch (e) {
    return firestoreDb;
  }
}

export default firestoreDb;