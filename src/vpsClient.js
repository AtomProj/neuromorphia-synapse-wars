// ============================================================================
// NEUROMORPHIA: NEURONS (Нейронс) — Lightweight VPS Client (Email + MAX + SSE)
// Zero Google/Firebase dependencies. Runs natively on motomov.ru (root or
// /neurons subpath via auto-detected BASE_PATH).
// ============================================================================

(function () {
  const BASE_PATH = (() => {
    try {
      const p = window.location.pathname || '';
      if (p === '/' || p === '') return '';
      if (p.endsWith('/index.html')) return p.slice(0, -'/index.html'.length);
      return p.endsWith('/') ? p.slice(0, -1) : p;
    } catch {
      return '';
    }
  })();

  let currentUser = null;
  let currentProfile = null;
  let serverAvailable = false;
  let authConfig = {
    appName: 'NEURONS',
    authMode: 'vps',
    providers: {
      emailPassword: true,
      emailOtp: false,
      maxBot: false,
      maxWebApp: false,
    },
    maxBotUsername: null,
  };

  const authListeners = new Set();
  let profileES = null;
  let lobbyES = null;
  let lobbyPollTimer = null;
  let roomES = null;
  let roomPollTimer = null;
  let pendingInviteCode = null;

  try {
    const params = new URLSearchParams(window.location.search);
    const rc = params.get('room');
    if (rc) {
      pendingInviteCode = rc.toUpperCase().replace(/[^A-Z2-9]/g, '').slice(0, 6);
    }
  } catch {}

  function notifyAuthState() {
    for (const fn of authListeners) {
      try {
        fn({
          user: currentUser,
          profile: currentProfile,
          serverAvailable,
          authConfig,
        });
      } catch (err) {
        console.error('[CloudSync listener error]', err);
      }
    }
  }

  function closeProfileStream() {
    if (profileES) {
      profileES.close();
      profileES = null;
    }
  }

  function closeLobbyStream() {
    if (lobbyES) {
      lobbyES.close();
      lobbyES = null;
    }
    if (lobbyPollTimer) {
      clearInterval(lobbyPollTimer);
      lobbyPollTimer = null;
    }
  }

  function unsubscribeRoom() {
    if (roomES) {
      roomES.close();
      roomES = null;
    }
    if (roomPollTimer) {
      clearInterval(roomPollTimer);
      roomPollTimer = null;
    }
  }

  function cleanupStreams() {
    closeProfileStream();
    closeLobbyStream();
    unsubscribeRoom();
  }

  async function apiFetch(endpoint, options = {}) {
    const url = `${BASE_PATH}${endpoint}`;
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    const resp = await fetch(url, {
      ...options,
      credentials: 'same-origin',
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

  function startProfileStream() {
    closeProfileStream();
    if (!currentUser || typeof EventSource === 'undefined') return;
    try {
      profileES = new EventSource(`${BASE_PATH}/api/events/profile`, { withCredentials: true });
      profileES.addEventListener('profile', (ev) => {
        try {
          currentProfile = JSON.parse(ev.data);
          notifyAuthState();
        } catch {}
      });
      profileES.onerror = () => {
        // EventSource auto-reconnects; if logged out, stop silently
        if (!currentUser) closeProfileStream();
      };
    } catch {}
  }

  function applySession(user, profile) {
    currentUser = user || null;
    currentProfile = profile || null;
    if (currentUser) startProfileStream();
    else cleanupStreams();
    notifyAuthState();
  }

  function detectMaxInitData() {
    try {
      if (window.WebApp && typeof window.WebApp.initData === 'string' && window.WebApp.initData.includes('hash=')) {
        return window.WebApp.initData;
      }
      const hash = window.location.hash || '';
      if (hash.includes('WebAppData=')) {
        return hash;
      }
    } catch {}
    return '';
  }

  async function bootstrap() {
    try {
      const cfgResp = await fetch(`${BASE_PATH}/api/auth/config`, { credentials: 'same-origin' });
      if (!cfgResp.ok) throw new Error('offline');
      authConfig = await cfgResp.json();
      serverAvailable = true;

      // 1. Check existing HttpOnly session cookie
      const me = await apiFetch('/api/auth/me', { method: 'GET' });
      if (me?.authenticated && me.user) {
        applySession(me.user, me.profile);
        return;
      }

      // 2. Auto sign-in if opened inside MAX Mini App!
      const maxInit = detectMaxInitData();
      if (maxInit && authConfig?.providers?.maxWebApp) {
        try {
          if (window.WebApp && typeof window.WebApp.ready === 'function') {
            window.WebApp.ready();
          }
          const res = await apiFetch('/api/auth/max/webapp', {
            method: 'POST',
            body: { initData: maxInit },
          });
          applySession(res.user, res.profile);
          return;
        } catch (err) {
          console.warn('[MAX WebApp auto-auth skipped]:', err.message);
        }
      }
      notifyAuthState();
    } catch {
      serverAvailable = false;
      notifyAuthState();
    }
  }

  async function registerEmail({ email, password, displayName }) {
    const res = await apiFetch('/api/auth/email/register', {
      method: 'POST',
      body: { email, password, displayName },
    });
    applySession(res.user, res.profile);
    return { ok: true, user: res.user, profile: res.profile };
  }

  async function loginEmail({ email, password }) {
    const res = await apiFetch('/api/auth/email/login', {
      method: 'POST',
      body: { email, password },
    });
    applySession(res.user, res.profile);
    return { ok: true, user: res.user, profile: res.profile };
  }

  async function sendEmailCode(email) {
    return apiFetch('/api/auth/email/send-code', {
      method: 'POST',
      body: { email },
    });
  }

  async function verifyEmailCode({ email, code, displayName, newPassword }) {
    const res = await apiFetch('/api/auth/email/verify-code', {
      method: 'POST',
      body: { email, code, displayName, newPassword },
    });
    applySession(res.user, res.profile);
    return { ok: true, user: res.user, profile: res.profile };
  }

  async function startMaxLogin() {
    return apiFetch('/api/auth/max/start', { method: 'POST', body: {} });
  }

  async function pollMaxStatus(challengeId) {
    const res = await apiFetch(`/api/auth/max/status/${encodeURIComponent(challengeId)}`, { method: 'GET' });
    if (res.status === 'authenticated' && res.user) {
      applySession(res.user, res.profile);
    }
    return res;
  }

  async function signOut() {
    cleanupStreams();
    try {
      await apiFetch('/api/auth/logout', { method: 'POST', body: {} });
    } catch {}
    applySession(null, null);
  }

  function subscribeLobbyRooms(onUpdate) {
    closeLobbyStream();
    if (!currentUser) {
      onUpdate([]);
      return () => {};
    }

    const fetchOnce = () => {
      apiFetch('/api/rooms/public', { method: 'GET' })
        .then((res) => onUpdate(res.rooms || []))
        .catch(() => {});
    };

    if (typeof EventSource !== 'undefined') {
      try {
        lobbyES = new EventSource(`${BASE_PATH}/api/events/lobby`, { withCredentials: true });
        lobbyES.addEventListener('rooms', (ev) => {
          try {
            onUpdate(JSON.parse(ev.data) || []);
          } catch {}
        });
        lobbyES.onerror = () => {
          // Graceful polling fallback while SSE reconnects
          if (!lobbyPollTimer && currentUser) {
            lobbyPollTimer = setInterval(fetchOnce, 4500);
          }
        };
      } catch {
        fetchOnce();
        lobbyPollTimer = setInterval(fetchOnce, 4000);
      }
    } else {
      fetchOnce();
      lobbyPollTimer = setInterval(fetchOnce, 4000);
    }

    return () => closeLobbyStream();
  }

  function subscribeRoom(roomId, onRoom, onTurn) {
    unsubscribeRoom();
    if (!currentUser || !roomId) return;

    const seenSeq = new Set();
    const deliverTurn = (t) => {
      if (t && !seenSeq.has(t.turnSeq)) {
        seenSeq.add(t.turnSeq);
        onTurn?.(t);
      }
    };

    const syncSnapshot = () => {
      apiFetch(`/api/rooms/${encodeURIComponent(roomId)}`, { method: 'GET' })
        .then((snap) => {
          if (snap?.room) onRoom?.(snap.room);
          for (const t of snap?.turns || []) deliverTurn(t);
        })
        .catch(() => {});
    };

    if (typeof EventSource !== 'undefined') {
      try {
        roomES = new EventSource(`${BASE_PATH}/api/events/rooms/${encodeURIComponent(roomId)}`, {
          withCredentials: true,
        });
        roomES.addEventListener('room', (ev) => {
          try {
            const room = JSON.parse(ev.data);
            if (room) onRoom?.(room);
          } catch {}
        });
        roomES.addEventListener('turn', (ev) => {
          try {
            deliverTurn(JSON.parse(ev.data));
          } catch {}
        });
        roomES.onerror = () => {
          if (!roomPollTimer && currentUser) {
            roomPollTimer = setInterval(syncSnapshot, 2200);
          }
        };
      } catch {
        syncSnapshot();
        roomPollTimer = setInterval(syncSnapshot, 2000);
      }
    } else {
      syncSnapshot();
      roomPollTimer = setInterval(syncSnapshot, 2000);
    }
  }

  async function fetchLeaderboard() {
    try {
      const res = await apiFetch('/api/leaderboard', { method: 'GET' });
      return res.rows || [];
    } catch {
      return [];
    }
  }

  async function fetchRecentMatches() {
    if (!currentUser) return [];
    try {
      const res = await apiFetch('/api/matches/recent', { method: 'GET' });
      return res.matches || [];
    } catch {
      return [];
    }
  }

  window.CloudSync = {
    isConfigured: () => serverAvailable,
    isServerAvailable: () => serverAvailable,
    getAuthConfig: () => authConfig,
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
      fn({ user: currentUser, profile: currentProfile, serverAvailable, authConfig });
      return () => authListeners.delete(fn);
    },
    // Auth methods (Email + MAX)
    registerEmail,
    loginEmail,
    sendEmailCode,
    verifyEmailCode,
    startMaxLogin,
    pollMaxStatus,
    signOut,
    // Profile, Rooms & Multiplayer API
    updateProfile: async (patch) => {
      const res = await apiFetch('/api/profile', { method: 'PATCH', body: patch });
      if (res?.profile) {
        currentProfile = res.profile;
        if (currentUser) currentUser.displayName = res.profile.displayName;
        notifyAuthState();
      }
      return res;
    },
    createRoom: (opts) => apiFetch('/api/rooms', { method: 'POST', body: opts }),
    joinRoom: (opts) => apiFetch('/api/rooms/join', { method: 'POST', body: opts }),
    updateReady: (roomId, opts) =>
      apiFetch(`/api/rooms/${encodeURIComponent(roomId)}/ready`, { method: 'POST', body: opts }),
    leaveRoom: (roomId) =>
      apiFetch(`/api/rooms/${encodeURIComponent(roomId)}/leave`, { method: 'POST', body: {} }),
    startRoom: (roomId) =>
      apiFetch(`/api/rooms/${encodeURIComponent(roomId)}/start`, { method: 'POST', body: {} }),
    submitTurnAction: (roomId, action) =>
      apiFetch(`/api/rooms/${encodeURIComponent(roomId)}/action`, { method: 'POST', body: action }),
    settleTurn: (roomId, payload) =>
      apiFetch(`/api/rooms/${encodeURIComponent(roomId)}/settle`, { method: 'POST', body: payload }),
    startSoloSession: (opts) => apiFetch('/api/matches/solo/start', { method: 'POST', body: opts }),
    recordSoloMatch: async (summary) => {
      const res = await apiFetch('/api/matches/solo', { method: 'POST', body: summary });
      if (res?.profile) {
        currentProfile = res.profile;
        notifyAuthState();
      }
      return res;
    },
    subscribeLobbyRooms,
    subscribeRoom,
    unsubscribeRoom,
    fetchLeaderboard,
    fetchRecentMatches,
  };

  bootstrap();
})();
