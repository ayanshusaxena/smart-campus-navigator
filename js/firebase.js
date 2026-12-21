// js/firebase.js
// Firebase initialization — loaded before all other scripts

const FIREBASE_CONFIG = window.FIREBASE_CONFIG;

if (!FIREBASE_CONFIG || ['apiKey', 'authDomain', 'projectId', 'appId'].some(
  key => typeof FIREBASE_CONFIG[key] !== 'string' || !FIREBASE_CONFIG[key].trim()
)) {
  throw new Error('Firebase local configuration is missing. Complete js/firebase.local.js.');
}

// Initialize Firebase app
firebase.initializeApp(FIREBASE_CONFIG);

// Global references used by other scripts
const db = firebase.firestore();
const auth = firebase.auth();
const googleProvider = new firebase.auth.GoogleAuthProvider();

// Current user state — updated by auth.js
window.__CNS_currentUser = null;
window.__CNS_isAdmin = false;

// Role documents are managed only by the Firebase project owner.
async function hasAdminAccess(user) {
  if (!user) return false;
  try {
    const role = await db.collection('admins').doc(user.uid).get({ source: 'server' });
    return role.exists && role.data().active === true;
  } catch (err) {
    console.warn('[CNS] Admin role unavailable:', err.code || 'unknown');
    return false;
  }
}
