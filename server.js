// ============================================================================
// NEUROMORPHIA: SYNAPSE WARS — Authoritative Express Server
// Cloud Run & self-hosted VPS ready (supports optional BASE_PATH & STORAGE_DRIVER).
// ============================================================================

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createStore } from './backend/store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const store = createStore();

const BASE_PATH = (process.env.BASE_PATH || '').replace(/\/+$/, '');
const router = express.Router();

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '256kb' }));

// Security headers (allow embedding only on same origin)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
  next();
});

// Simple bounded in-memory sliding-window rate limiter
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
  max: 90,
  keyFn: (req) => `ip:${req.ip || 'unknown'}`,
});
const createRoomLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 6,
  keyFn: (req) => `create:${req.user?.uid || req.ip}`,
});
const joinRoomLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 15,
  keyFn: (req) => `join:${req.user?.uid || req.ip}`,
});
const turnLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 45,
  keyFn: (req) => `turn:${req.user?.uid || req.ip}`,
});
const soloLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 6,
  keyFn: (req) => `solo:${req.user?.uid || req.ip}`,
});

router.use('/api/', ipLimiter);

async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      return res.status(401).json({ error: 'Требуется авторизация.' });
    }
    req.user = await store.verifyIdToken(match[1].trim());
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

// Health check
router.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'neuromorphia-synapse-wars',
    driver: process.env.STORAGE_DRIVER || 'firestore',
    timestamp: new Date().toISOString(),
  });
});

// Profile endpoints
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

// Room lifecycle endpoints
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

// Authenticated solo match session & logging (anti-farming)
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

const port = parseInt(process.env.PORT || '8080', 10);
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
app.listen(port, host, () => {
  console.log(`Neuromorphia Synapse Wars listening at http://localhost:${port}${BASE_PATH || ''}`);
});
