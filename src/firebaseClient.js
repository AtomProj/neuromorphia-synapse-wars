// ============================================================================
// NEUROMORPHIA: SYNAPSE WARS — Client Auth, Realtime Sync & API Bridge
// Bundled into ./public/firebase-client.js via Bun (ESM -> browser bundle).
// Strictly gates all Firestore reads inside onAuthStateChanged; uses
// signInWithPopup (Google Sign-In only) and sends ID tokens to /api/*.
// ============================================================================

import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut as fbSignOut,
  onAuthStateChanged,
} from 'firebase/auth';
import {
  getFirestore,
  collection,
  doc,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  getDocs,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app, firebaseConfig.firestoreDatabaseId || 'synapse-wars-db');
const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: 'select_account' });

const BASE_PATH = (() => {
  try {
    const p = window.location.pathname;
    if (p.endsWith('/index.html')) return p.slice(0, -'/index.html'.length);
    return p.endsWith('/') ? p.slice(0, -1) : '';
  } catch {
    return '';
  }
})();

let currentUser = null;
let currentProfile = null;
let authListeners = new Set();
let profileUnsub = null;
let lobbyRoomsUnsub = null;
let activeRoomUnsub = null;
let activeTurnsUnsub = null;
let pendingInviteCode = null;
let serverAvailable = true;

try {
  const params = new URLSearchParams(window.location.search);
  const rc = params.get('room');
  if (rc) {
    pendingInviteCode = rc.toUpperCase().replace(/[^A-Z2-9]/g, '').slice(0, 6);
  }
} catch {}

function logFirestoreError(err, operationType, path) {
  const info = {
    operationType,
    path,
    code: err?.code || 'unknown',
    message: err?.message || String(err),
    authUid: auth.currentUser?.uid || null,
  };
  console.error('[CloudSync Firestore Error]', JSON.stringify(info));
}

function notifyAuthState() {
  for (const fn of authListeners) {
    try {
      fn({ user: currentUser, profile: currentProfile, serverAvailable });
    } catch (e) {
      console.error('[CloudSync listener error]', e);
    }
  }
}

function cleanupUserListeners() {
  if (profileUnsub) {
    profileUnsub();
    profileUnsub = null;
  }
  if (lobbyRoomsUnsub) {
    lobbyRoomsUnsub();
    lobbyRoomsUnsub = null;
  }
  unsubscribeRoom();
}

function unsubscribeRoom() {
  if (activeRoomUnsub) {
    activeRoomUnsub();
    activeRoomUnsub = null;
  }
  if (activeTurnsUnsub) {
    activeTurnsUnsub();
    activeTurnsUnsub = null;
  }
}

async function apiFetch(endpoint, options = {}) {
  const url = `${BASE_PATH}${endpoint}`;
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (auth.currentUser) {
    const token = await auth.currentUser.getIdToken();
    headers.Authorization = `Bearer ${token}`;
  }
  const resp = await fetch(url, {
    ...options,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  let data = null;
  try {
    data = await resp.json();
  } catch {
    data = null;
  }
  if (!resp.ok) {
    const msg = data?.error || `Ошибка запроса (${resp.status})`;
    const err = new Error(msg);
    err.status = resp.status;
    throw err;
  }
  return data;
}

function startProfileListener(uid) {
  if (profileUnsub) profileUnsub();
  const path = `profiles/${uid}`;
  profileUnsub = onSnapshot(
    doc(db, 'profiles', uid),
    (snap) => {
      if (snap.exists()) {
        currentProfile = snap.data();
        notifyAuthState();
      }
    },
    (err) => logFirestoreError(err, 'onSnapshot', path)
  );
}

// Verify backend availability silently on load
fetch(`${BASE_PATH}/api/health`)
  .then((r) => {
    serverAvailable = r.ok;
    notifyAuthState();
  })
  .catch(() => {
    serverAvailable = false;
    notifyAuthState();
  });

onAuthStateChanged(auth, async (user) => {
  cleanupUserListeners();
  currentUser = user || null;
  currentProfile = null;
  notifyAuthState();

  if (!user) return;

  try {
    const res = await apiFetch('/api/profile/sync', { method: 'POST', body: {} });
    if (auth.currentUser?.uid !== user.uid) return;
    currentProfile = res.profile || null;
    notifyAuthState();
  } catch (err) {
    if (auth.currentUser?.uid !== user.uid) return;
    console.warn('[CloudSync] profile sync failed:', err.message);
  }
  if (auth.currentUser?.uid !== user.uid) return;
  startProfileListener(user.uid);
});

async function signIn() {
  // Normalize 127.0.0.1 -> localhost so popup auth origins stay consistent
  if (window.location.hostname === '127.0.0.1') {
    const nextUrl = window.location.href.replace('://127.0.0.1', '://localhost');
    return {
      ok: false,
      error: 'Для входа откройте адрес через localhost.',
      openExternalUrl: nextUrl,
    };
  }
  try {
    const cred = await signInWithPopup(auth, provider);
    return { ok: true, user: cred.user };
  } catch (err) {
    const code = err?.code || '';
    if (code === 'auth/popup-closed-by-user') {
      return { ok: false, cancelled: true, error: 'Вход отменён.' };
    }
    const isPopupOrFrameIssue =
      code === 'auth/popup-blocked' ||
      code === 'auth/operation-not-supported-in-this-environment' ||
      code === 'auth/unauthorized-domain';
    return {
      ok: false,
      code,
      error:
        code === 'auth/unauthorized-domain'
          ? 'Домен ещё подключается (подождите до 60 сек) или откройте ссылку в новой вкладке.'
          : isPopupOrFrameIssue
            ? 'Браузер заблокировал окно входа. Откройте игру в отдельной вкладке браузера.'
            : err?.message || 'Не удалось выполнить вход через Google.',
      openExternalUrl: isPopupOrFrameIssue ? window.location.href : null,
    };
  }
}

async function signOut() {
  cleanupUserListeners();
  currentProfile = null;
  await fbSignOut(auth);
}

function subscribeLobbyRooms(onUpdate) {
  if (lobbyRoomsUnsub) {
    lobbyRoomsUnsub();
    lobbyRoomsUnsub = null;
  }
  if (!auth.currentUser) {
    onUpdate([]);
    return () => {};
  }
  const q = query(
    collection(db, 'rooms'),
    where('isPublic', '==', true),
    limit(25)
  );
  lobbyRoomsUnsub = onSnapshot(
    q,
    (snap) => {
      const rooms = snap.docs
        .map((d) => d.data())
        .filter((r) => r.status === 'waiting')
        .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
      onUpdate(rooms);
    },
    (err) => {
      logFirestoreError(err, 'onSnapshot', 'rooms?status=waiting&isPublic=true');
      onUpdate([]);
    }
  );
  return () => {
    if (lobbyRoomsUnsub) {
      lobbyRoomsUnsub();
      lobbyRoomsUnsub = null;
    }
  };
}

function subscribeRoom(roomId, onRoom, onTurn) {
  unsubscribeRoom();
  if (!auth.currentUser || !roomId) return;

  const seenSeq = new Set();
  const rPath = `rooms/${roomId}`;
  activeRoomUnsub = onSnapshot(
    doc(db, 'rooms', roomId),
    (snap) => {
      if (snap.exists()) onRoom(snap.data());
    },
    (err) => logFirestoreError(err, 'onSnapshot', rPath)
  );

  const tPath = `rooms/${roomId}/turns`;
  const tQuery = query(collection(db, 'rooms', roomId, 'turns'), orderBy('turnSeq', 'asc'), limit(150));
  activeTurnsUnsub = onSnapshot(
    tQuery,
    (snap) => {
      snap.docChanges().forEach((chg) => {
        if (chg.type === 'added') {
          const data = chg.doc.data();
          if (data && !seenSeq.has(data.turnSeq)) {
            seenSeq.add(data.turnSeq);
            onTurn?.(data);
          }
        }
      });
    },
    (err) => logFirestoreError(err, 'onSnapshot', tPath)
  );
}

async function fetchLeaderboard() {
  if (!auth.currentUser) return [];
  try {
    const q = query(collection(db, 'profiles'), orderBy('xp', 'desc'), limit(20));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data());
  } catch (err) {
    logFirestoreError(err, 'getDocs', 'profiles');
    return [];
  }
}

async function fetchRecentMatches() {
  if (!auth.currentUser) return [];
  const uid = auth.currentUser.uid;
  try {
    const q = query(
      collection(db, 'matches'),
      where('participantIds', 'array-contains', uid),
      limit(20)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data())
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  } catch (err) {
    logFirestoreError(err, 'getDocs', 'matches');
    return [];
  }
}

window.CloudSync = {
  isConfigured: () => Boolean(firebaseConfig?.projectId && serverAvailable),
  isServerAvailable: () => serverAvailable,
  getUser: () => currentUser,
  getProfile: () => currentProfile,
  getPendingInviteCode: () => pendingInviteCode,
  clearPendingInviteCode: () => {
    pendingInviteCode = null;
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('room')) {
        url.searchParams.delete('room');
        window.history.replaceState({}, '', url.toString());
      }
    } catch {}
  },
  onAuthChange(fn) {
    authListeners.add(fn);
    fn({ user: currentUser, profile: currentProfile, serverAvailable });
    return () => authListeners.delete(fn);
  },
  signIn,
  signOut,
  updateProfile: (patch) => apiFetch('/api/profile', { method: 'PATCH', body: patch }),
  createRoom: (opts) => apiFetch('/api/rooms', { method: 'POST', body: opts }),
  joinRoom: (opts) => apiFetch('/api/rooms/join', { method: 'POST', body: opts }),
  updateReady: (roomId, opts) => apiFetch(`/api/rooms/${encodeURIComponent(roomId)}/ready`, { method: 'POST', body: opts }),
  leaveRoom: (roomId) => apiFetch(`/api/rooms/${encodeURIComponent(roomId)}/leave`, { method: 'POST', body: {} }),
  startRoom: (roomId) => apiFetch(`/api/rooms/${encodeURIComponent(roomId)}/start`, { method: 'POST', body: {} }),
  submitTurnAction: (roomId, action) => apiFetch(`/api/rooms/${encodeURIComponent(roomId)}/action`, { method: 'POST', body: action }),
  settleTurn: (roomId, payload) => apiFetch(`/api/rooms/${encodeURIComponent(roomId)}/settle`, { method: 'POST', body: payload }),
  startSoloSession: (opts) => apiFetch('/api/matches/solo/start', { method: 'POST', body: opts }),
  recordSoloMatch: (summary) => apiFetch('/api/matches/solo', { method: 'POST', body: summary }),
  subscribeLobbyRooms,
  subscribeRoom,
  unsubscribeRoom,
  fetchLeaderboard,
  fetchRecentMatches,
};
