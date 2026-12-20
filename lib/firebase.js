import { initializeApp, getApps, getApp } from "firebase/app";
import { getAuth, GoogleAuthProvider, setPersistence, indexedDBLocalPersistence } from "firebase/auth";
import { 
  initializeFirestore, 
  getFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  disableNetwork,
  enableNetwork,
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

setLogLevel("silent");

// Singleton App Instance
export const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

// Singleton Firestore Instance
let firestoreDb;
try {
  firestoreDb = initializeFirestore(app, {
    experimentalForceLongPolling: true,
    useFetchStreams: false,
    localCache: persistentLocalCache({
      tabManager: persistentMultipleTabManager(),
    }),
  });
} catch (e) {
  firestoreDb = getFirestore(app);
}

export const db = firestoreDb;
export const firestore = firestoreDb;

export const auth = getAuth(app);

// Electron Network Resume & Socket Recovery Handler
if (typeof window !== "undefined") {
  setPersistence(auth, indexedDBLocalPersistence).catch(() => {});

  let isReconnecting = false;
  const resetAndReconnectNetwork = async () => {
    if (isReconnecting || !firestoreDb) return;
    isReconnecting = true;
    try {
      // පැරණි suspended socket එක close කර අලුත් channel එකක් open කිරීම
      await disableNetwork(firestoreDb).catch(() => {});
      await enableNetwork(firestoreDb).catch(() => {});
    } catch (err) {
      // Background reconnect errors silently ignore කරයි
    } finally {
      isReconnecting = false;
    }
  };

  const handleOffline = async () => {
    if (!firestoreDb) return;
    try {
      await disableNetwork(firestoreDb).catch(() => {});
    } catch (err) {
      // Ignore
    }
  };

  window.addEventListener("online", resetAndReconnectNetwork);
  window.addEventListener("offline", handleOffline);

  // පරිගණකය Sleep වී නැවත On වූ විට හෝ Window එක Focus වූ විට Reconnect වීම
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && navigator.onLine) {
      resetAndReconnectNetwork();
    }
  });
}

export const storage = getStorage(app);
export const googleProvider = new GoogleAuthProvider();

export function getDb() {
  if (firestoreDb && typeof firestoreDb === 'object') return firestoreDb;
  try {
    return getFirestore(app);
  } catch (e) {
    return firestoreDb;
  }
}

export default firestoreDb;