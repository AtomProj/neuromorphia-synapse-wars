// ============================================================================
// NEUROMORPHIA: NEURONS (Нейронс) — Self-Hosted Russian VPS Express Server
// Ready for motomov.ru standalone or unified under BASE_PATH=/neurons alongside
// Neuromorphia (FastAPI + PostgreSQL 16).
// Zero Google/Firebase dependencies: Email + MAX auth, PostgreSQL/SQLite, SSE!
// ============================================================================

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createRealtimeHub } from './backend/realtimeHub.js';
import { createStore } from './backend/store.js';
import { createAuthService } from './backend/authService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_PATH = (process.env.BASE_PATH || '').replace(/\/+$/, '');

export async function createAppServer() {
  const hub = createRealtimeHub();
  const store = await createStore({ hub });
  const auth = createAuthService(store);
  auth.startMaxPollingIfEnabled();

  const app = express();
  const router = express.Router();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));

  // Security headers (permit MAX Mini App embedding only when MAX_BOT_TOKEN is active)
  const frameAncestors = process.env.MAX_BOT_TOKEN
    ? "frame-ancestors 'self' https://max.ru https://*.max.ru"
    : "frame-ancestors 'self'";

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (!process.env.MAX_BOT_TOKEN) {
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    }
    res.setHeader('Content-Security-Policy', frameAncestors);
    next();
  });

  // Bounded sliding-window rate limiter
  function createRateLimiter({ windowMs, max, keyFn, message }) {
    const buckets = new Map();
    return (req, res, next) => {
      const now = Date.now();
      if (buckets.size > 5000) {
        for (const [k, arr] of buckets) {
          const fresh = arr.filter((ts) => now - ts < windowMs);
          if (fresh.length === 0) buckets.delete(k);
          else buckets.set(k, fresh);
        }
      }
      const key = keyFn(req);
      const list = (buckets.get(key) || []).filter((ts) => now - ts < windowMs);
      if (list.length >= max) {
        return res.status(429).json({ error: message || 'Слишком много запросов. Подождите немного.' });
      }
      list.push(now);
      buckets.set(key, list);
      next();
    };
  }

  const ipLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 140,
    keyFn: (req) => `ip:${req.ip || 'unknown'}`,
  });
  const authLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 20,
    keyFn: (req) => `auth:${req.ip || 'unknown'}`,
    message: 'Слишком много попыток входа. Попробуйте через минуту.',
  });
  const otpLimiter = createRateLimiter({
    windowMs: 10 * 60_000,
    max: 8,
    keyFn: (req) => `otp:${req.ip || 'unknown'}`,
    message: 'Слишком много запросов кода. Подождите немного.',
  });
  const createRoomLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 8,
    keyFn: (req) => `create:${req.user?.uid || req.ip}`,
  });
  const joinRoomLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 20,
    keyFn: (req) => `join:${req.user?.uid || req.ip}`,
  });
  const turnLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 60,
    keyFn: (req) => `turn:${req.user?.uid || req.ip}`,
  });
  const soloLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 8,
    keyFn: (req) => `solo:${req.user?.uid || req.ip}`,
  });

  router.use('/api/', ipLimiter);

  async function requireAuth(req, res, next) {
    try {
      req.user = await auth.authenticateRequest(req);
      next();
    } catch (err) {
      res.status(err.status || 401).json({ error: err.message || 'Ошибка авторизации.' });
    }
  }

  function asyncHandler(fn) {
    return (req, res, next) => {
      Promise.resolve(fn(req, res, next)).catch((err) => {
        const status = Number.isInteger(err.status) ? err.status : 500;
        if (status >= 500) {
          console.error(`[API ERROR] ${req.method} ${req.originalUrl}:`, err);
        }
        res.status(status).json({
          error: status >= 500 ? 'Внутренняя ошибка сервера.' : err.message,
        });
      });
    };
  }

  // ==================== HEALTH & PUBLIC AUTH CONFIG ====================
  router.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'neuromorphia-neurons',
      appName: 'NEURONS',
      driver: store.driver,
      basePath: BASE_PATH || '/',
      sse: hub.stats(),
      timestamp: new Date().toISOString(),
    });
  });

  router.get('/api/auth/config', (_req, res) => {
    res.json(auth.getPublicConfig());
  });

  router.get(
    '/api/auth/me',
    asyncHandler(async (req, res) => {
      try {
        const user = await auth.authenticateRequest(req);
        const profile = await store.syncProfile(user);
        res.json({ authenticated: true, user, profile });
      } catch {
        res.json({ authenticated: false, user: null, profile: null });
      }
    })
  );

  router.post('/api/auth/logout', (req, res) => {
    auth.clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  // ==================== EMAIL AUTH (PASSWORD + OTP) ====================
  router.post(
    '/api/auth/email/register',
    authLimiter,
    asyncHandler(async (req, res) => {
      const { user, profile, token } = await auth.registerEmail(req.body || {});
      auth.setSessionCookie(req, res, token);
      res.status(201).json({ user, profile, token });
    })
  );

  router.post(
    '/api/auth/email/login',
    authLimiter,
    asyncHandler(async (req, res) => {
      const { user, profile, token } = await auth.loginEmail(req.body || {});
      auth.setSessionCookie(req, res, token);
      res.json({ user, profile, token });
    })
  );

  router.post(
    '/api/auth/email/send-code',
    otpLimiter,
    asyncHandler(async (req, res) => {
      const result = await auth.sendEmailOtp(req.body || {});
      res.json(result);
    })
  );

  router.post(
    '/api/auth/email/verify-code',
    authLimiter,
    asyncHandler(async (req, res) => {
      const { user, profile, token } = await auth.verifyEmailOtp(req.body || {});
      auth.setSessionCookie(req, res, token);
      res.json({ user, profile, token });
    })
  );

  // ==================== MAX MESSENGER AUTH (BOT + MINI APP) ====================
  router.post(
    '/api/auth/max/start',
    authLimiter,
    asyncHandler(async (_req, res) => {
      const challenge = await auth.startMaxLogin();
      res.status(201).json(challenge);
    })
  );

  router.get(
    '/api/auth/max/status/:challengeId',
    asyncHandler(async (req, res) => {
      const result = await auth.pollMaxChallenge(req.params.challengeId);
      if (result.status === 'authenticated' && result.token) {
        auth.setSessionCookie(req, res, result.token);
      }
      res.json(result);
    })
  );

  router.post(
    '/api/auth/max/webhook',
    asyncHandler(async (req, res) => {
      if (!auth.verifyMaxWebhookSecret(req)) {
        return res.status(403).json({ error: 'Invalid MAX webhook secret.' });
      }
      const result = await auth.handleMaxUpdate(req.body || {});
      res.json({ ok: true, ...result });
    })
  );

  router.post(
    '/api/auth/max/webapp',
    authLimiter,
    asyncHandler(async (req, res) => {
      const initData = req.body?.initData || '';
      const { user, profile, token } = await auth.loginMaxWebApp(initData);
      auth.setSessionCookie(req, res, token);
      res.json({ user, profile, token });
    })
  );

  // ==================== PROFILE, LEADERBOARD & MATCH LOGS ====================
  router.post(
    '/api/profile/sync',
    requireAuth,
    asyncHandler(async (req, res) => {
      const profile = await store.syncProfile(req.user);
      res.json({ profile });
    })
  );

  router.patch(
    '/api/profile',
    requireAuth,
    asyncHandler(async (req, res) => {
      const profile = await store.updateProfile(req.user.uid, req.body || {});
      res.json({ profile });
    })
  );

  router.get(
    '/api/leaderboard',
    asyncHandler(async (_req, res) => {
      const rows = await store.getLeaderboard(20);
      res.json({ rows });
    })
  );

  router.get(
    '/api/matches/recent',
    requireAuth,
    asyncHandler(async (req, res) => {
      const matches = await store.getRecentMatches(req.user.uid, 20);
      res.json({ matches });
    })
  );

  // ==================== ROOM READS & SSE REALTIME STREAMS ====================
  router.get(
    '/api/rooms/public',
    requireAuth,
    asyncHandler(async (_req, res) => {
      const rooms = await store.listPublicRooms();
      res.json({ rooms });
    })
  );

  router.get(
    '/api/rooms/:roomId',
    requireAuth,
    asyncHandler(async (req, res) => {
      const snapshot = await store.getRoomSnapshot(req.user.uid, req.params.roomId);
      res.json(snapshot);
    })
  );

  router.get(
    '/api/events/lobby',
    requireAuth,
    asyncHandler(async (req, res) => {
      const rooms = await store.listPublicRooms();
      hub.addClient('lobby', req, res, [{ event: 'rooms', data: rooms }]);
    })
  );

  router.get(
    '/api/events/rooms/:roomId',
    requireAuth,
    asyncHandler(async (req, res) => {
      const snap = await store.getRoomSnapshot(req.user.uid, req.params.roomId);
      const initial = [{ event: 'room', data: snap.room }];
      for (const turn of snap.turns) {
        initial.push({ event: 'turn', data: turn });
      }
      hub.addClient(`room:${req.params.roomId}`, req, res, initial);
    })
  );

  router.get(
    '/api/events/profile',
    requireAuth,
    asyncHandler(async (req, res) => {
      const profile = await store.syncProfile(req.user);
      hub.addClient(`user:${req.user.uid}`, req, res, [{ event: 'profile', data: profile }]);
    })
  );

  // ==================== ROOM & MATCH MUTATIONS ====================
  router.post(
    '/api/rooms',
    requireAuth,
    createRoomLimiter,
    asyncHandler(async (req, res) => {
      const room = await store.createRoom(req.user, req.body || {});
      res.status(201).json({ room });
    })
  );

  router.post(
    '/api/rooms/join',
    requireAuth,
    joinRoomLimiter,
    asyncHandler(async (req, res) => {
      const room = await store.joinRoom(req.user, req.body || {});
      res.json({ room });
    })
  );

  router.post(
    '/api/rooms/:roomId/ready',
    requireAuth,
    asyncHandler(async (req, res) => {
      const room = await store.updateReady(req.user.uid, req.params.roomId, req.body || {});
      res.json({ room });
    })
  );

  router.post(
    '/api/rooms/:roomId/leave',
    requireAuth,
    asyncHandler(async (req, res) => {
      const result = await store.leaveRoom(req.user.uid, req.params.roomId);
      res.json(result);
    })
  );

  router.post(
    '/api/rooms/:roomId/start',
    requireAuth,
    asyncHandler(async (req, res) => {
      const room = await store.startRoom(req.user.uid, req.params.roomId);
      res.json({ room });
    })
  );

  router.post(
    '/api/rooms/:roomId/action',
    requireAuth,
    turnLimiter,
    asyncHandler(async (req, res) => {
      const result = await store.submitTurnAction(req.user.uid, req.params.roomId, req.body || {});
      res.json(result);
    })
  );

  router.post(
    '/api/rooms/:roomId/settle',
    requireAuth,
    turnLimiter,
    asyncHandler(async (req, res) => {
      const result = await store.settleTurn(req.user.uid, req.params.roomId, req.body || {});
      res.json(result);
    })
  );

  // Authenticated solo match session & logging
  router.post(
    '/api/matches/solo/start',
    requireAuth,
    soloLimiter,
    asyncHandler(async (req, res) => {
      const result = await store.startSoloSession(req.user, req.body || {});
      res.status(201).json(result);
    })
  );

  router.post(
    '/api/matches/solo',
    requireAuth,
    soloLimiter,
    asyncHandler(async (req, res) => {
      const result = await store.recordSoloMatch(req.user, req.body || {});
      res.status(201).json(result);
    })
  );

  // Serve static compiled frontend from ./public
  const publicDir = path.join(__dirname, 'public');
  router.use(express.static(publicDir, { maxAge: '5m' }));

  router.get('*', (req, res) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'API endpoint not found.' });
    }
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  app.use(BASE_PATH || '/', router);

  return { app, store, auth, hub };
}

// Direct CLI launch (only when executed directly, not imported by tests)
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { app, store, auth } = await createAppServer();
  const port = parseInt(process.env.PORT || '8080', 10);
  const host = process.env.HOST || '0.0.0.0';
  const server = app.listen(port, host, () => {
    console.log(
      `NEUROMORPHIA · NEURONS (${store.driver}) listening at http://${host}:${port}${BASE_PATH || ''}`
    );
  });

  const shutdown = async () => {
    auth.stopBackgroundTasks();
    server.close();
    await store.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
