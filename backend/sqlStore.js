// ============================================================================
// NEUROMORPHIA: NEURONS — Authoritative SQL Store (PostgreSQL 16 + SQLite)
// Self-hosted Russian VPS backend for motomov.ru with zero Google dependencies.
// All tables are cleanly namespaced (neurons_*) so NEURONS can share the exact
// same PostgreSQL 16 database as Neuromorphia (AtomProj/neuromorph-test).
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import pg from 'pg';

const { Pool } = pg;

export const ALLOWED_ACTIONS = new Set([
  'bazooka', 'homing', 'grenade', 'cluster', 'banana',
  'shotgun', 'bat', 'flamethrower', 'mine', 'dynamite',
  'sheep', 'airstrike', 'girder', 'rope', 'drill',
  'supernova', 'teleport', 'donkey', 'armageddon',
  'mad_herd', 'vampire_ray', 'skip', 'timeout',
]);

const ALLOWED_MAPS = new Set([
  'cortex', 'bridges', 'cavern', 'islands',
  'canyon', 'hippocampus', 'towers', 'fortress', 'random',
]);
const ALLOWED_DIFFS = new Set(['novice', 'tactician', 'genius', 'overmind']);
const ALLOWED_WINDS = new Set(['none', 'normal', 'storm']);
const ALLOWED_GRAVS = new Set(['low', 'normal', 'high']);
const ALLOWED_CRATES = new Set(['frequent', 'normal', 'off']);
const ALLOWED_HP = new Set([50, 100, 150, 200]);
const ALLOWED_TURN_TIMES = new Set([0, 15, 25, 35, 45, 60, 90]);
const TEAM_DEFAULT_NAMES = ['Дофамин', 'Адреналин', 'Серотонин', 'Ацетилхолин'];
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const DOC_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_TURNS = 150;
const DAILY_PRACTICE_XP_CAP = 500;

export function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

export function sanitizeString(val, maxLen, fallback = '') {
  if (typeof val !== 'string') return fallback;
  return val.replace(/[\u0000-\u001F\u007F<>]/g, '').trim().slice(0, maxLen);
}

export function firstAliasFromName(name) {
  const cleaned = sanitizeString(name, 48, '');
  if (!cleaned) return 'Нейрон';
  const first = cleaned.split(/\s+/)[0] || 'Нейрон';
  return first.slice(0, 18) || 'Нейрон';
}

export function sanitizePhotoURL(url) {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim().slice(0, 512);
  return /^https:\/\/[^\s]+$/.test(trimmed) ? trimmed : '';
}

function calcLevel(xp) {
  return Math.max(1, Math.floor(Math.sqrt(Math.max(0, Number(xp) || 0) / 120)) + 1);
}

function clampInt(val, min, max, fallback) {
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizePoint(pt) {
  if (!pt || typeof pt !== 'object') return null;
  const x = Number(pt.x);
  const y = Number(pt.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return {
    x: Math.round(clampNum(x, -200, 2400, 0)),
    y: Math.round(clampNum(y, -500, 1400, 0)),
  };
}

function emptyTurnStats() {
  return {
    damageByTeam: {},
    shotsByTeam: {},
    hitsByTeam: {},
    weaponsByTeam: {},
    compactTurns: [],
  };
}

function utcDayKey() {
  return new Date().toISOString().slice(0, 10);
}

function assertValidDocId(id, label = 'ID') {
  if (typeof id !== 'string' || !DOC_ID_RE.test(id)) {
    throw httpError(400, `Некорректный ${label}.`);
  }
  return id;
}

function sanitizeSettings(input = {}) {
  const mapType = ALLOWED_MAPS.has(input.mapType) ? input.mapType : 'cortex';
  const botDifficulty = ALLOWED_DIFFS.has(input.botDifficulty) ? input.botDifficulty : 'tactician';
  const windMode = ALLOWED_WINDS.has(input.windMode) ? input.windMode : 'normal';
  const gravityMode = ALLOWED_GRAVS.has(input.gravityMode) ? input.gravityMode : 'normal';
  const crateFrequency = ALLOWED_CRATES.has(input.crateFrequency) ? input.crateFrequency : 'normal';
  const hpRaw = Math.floor(Number(input.startingHp));
  const startingHp = ALLOWED_HP.has(hpRaw) ? hpRaw : 100;
  const ttRaw = Math.floor(Number(input.turnTime));
  const turnTime = ALLOWED_TURN_TIMES.has(ttRaw) ? ttRaw : 35;
  const sdRaw = Math.floor(Number(input.suddenDeathSec));
  const suddenDeathSec = [0, 120, 180, 300].includes(sdRaw) ? sdRaw : 180;

  return {
    mapType,
    neuronsPerTeam: clampInt(input.neuronsPerTeam, 2, 6, 3),
    startingHp,
    turnTime,
    botDifficulty,
    botTeams: clampInt(input.botTeams, 1, 2, 1),
    windMode,
    gravityMode,
    suddenDeathSec,
    fallDamage: input.fallDamage !== false,
    synapseFeatures: input.synapseFeatures !== false,
    crateFrequency,
  };
}

function generateRoomCode() {
  let out = '';
  const bytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i++) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

function pickFreeTeamIndex(seats, preferred = 0) {
  const used = new Set(seats.map((s) => s.teamIndex));
  if (!used.has(preferred) && preferred >= 0 && preferred <= 3) return preferred;
  for (let i = 0; i < 4; i++) {
    if (!used.has(i)) return i;
  }
  return seats.length % 4;
}

function safeJsonParse(raw, fallback) {
  if (raw == null) return fallback;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function normalizePgUrl(rawUrl) {
  // Seamlessly accept Neuromorphia's SQLAlchemy URL (postgresql+asyncpg://...) too!
  return String(rawUrl || '').replace(/^postgresql\+\w+:\/\//i, 'postgresql://');
}

function toPgParams(sql) {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS neurons_users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE,
    email_verified INTEGER NOT NULL DEFAULT 0,
    password_hash TEXT,
    max_user_id TEXT UNIQUE,
    max_username TEXT NOT NULL DEFAULT '',
    display_name TEXT NOT NULL,
    photo_url TEXT NOT NULL DEFAULT '',
    neuromorph_participant_id TEXT,
    auth_providers_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS neurons_profiles (
    uid TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    photo_url TEXT NOT NULL DEFAULT '',
    preferred_team INTEGER NOT NULL DEFAULT 0,
    level INTEGER NOT NULL DEFAULT 1,
    xp INTEGER NOT NULL DEFAULT 0,
    wins INTEGER NOT NULL DEFAULT 0,
    losses INTEGER NOT NULL DEFAULT 0,
    coop_wins INTEGER NOT NULL DEFAULT 0,
    solo_wins INTEGER NOT NULL DEFAULT 0,
    solo_matches INTEGER NOT NULL DEFAULT 0,
    solo_xp_date TEXT NOT NULL DEFAULT '',
    solo_xp_today INTEGER NOT NULL DEFAULT 0,
    last_solo_at_ms BIGINT NOT NULL DEFAULT 0,
    matches_played INTEGER NOT NULL DEFAULT 0,
    total_damage INTEGER NOT NULL DEFAULT 0,
    shots_fired INTEGER NOT NULL DEFAULT 0,
    shots_hit INTEGER NOT NULL DEFAULT 0,
    weapon_counts_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_neurons_profiles_xp ON neurons_profiles (xp DESC)`,
  `CREATE TABLE IF NOT EXISTS neurons_rooms (
    room_id TEXT PRIMARY KEY,
    code TEXT NOT NULL,
    status TEXT NOT NULL,
    mode TEXT NOT NULL,
    is_public INTEGER NOT NULL DEFAULT 1,
    max_players INTEGER NOT NULL DEFAULT 4,
    host_uid TEXT NOT NULL,
    map_seed INTEGER NOT NULL DEFAULT 0,
    settings_json TEXT NOT NULL DEFAULT '{}',
    seats_json TEXT NOT NULL DEFAULT '[]',
    member_ids_json TEXT NOT NULL DEFAULT '[]',
    turn_seq INTEGER NOT NULL DEFAULT 0,
    active_seat_idx INTEGER NOT NULL DEFAULT 0,
    turn_phase TEXT NOT NULL DEFAULT 'waiting',
    match_state_json TEXT,
    match_stats_json TEXT,
    pending_outcomes_json TEXT NOT NULL DEFAULT '{}',
    winner_team_index INTEGER,
    winner_side TEXT,
    match_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_neurons_rooms_code_status ON neurons_rooms (code, status)`,
  `CREATE INDEX IF NOT EXISTS idx_neurons_rooms_public_status ON neurons_rooms (is_public, status, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS neurons_turns (
    room_id TEXT NOT NULL,
    turn_seq INTEGER NOT NULL,
    actor_uid TEXT NOT NULL,
    seat_idx INTEGER NOT NULL,
    action_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (room_id, turn_seq)
  )`,
  `CREATE TABLE IF NOT EXISTS neurons_matches (
    match_id TEXT PRIMARY KEY,
    room_id TEXT,
    mode TEXT NOT NULL,
    map_type TEXT NOT NULL,
    map_seed INTEGER NOT NULL DEFAULT 0,
    winner_uid TEXT,
    winner_name TEXT NOT NULL DEFAULT '',
    winner_side TEXT,
    turns_played INTEGER NOT NULL DEFAULT 0,
    participant_ids_json TEXT NOT NULL DEFAULT '[]',
    players_json TEXT NOT NULL DEFAULT '[]',
    turn_summary_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_neurons_matches_created ON neurons_matches (created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS neurons_solo_sessions (
    session_id TEXT PRIMARY KEY,
    uid TEXT NOT NULL,
    map_type TEXT NOT NULL,
    bot_difficulty TEXT NOT NULL,
    bot_teams INTEGER NOT NULL DEFAULT 1,
    neurons_per_team INTEGER NOT NULL DEFAULT 4,
    starting_hp INTEGER NOT NULL DEFAULT 100,
    started_at_ms BIGINT NOT NULL,
    consumed INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS neurons_email_otps (
    email TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL,
    purpose TEXT NOT NULL DEFAULT 'login',
    attempts INTEGER NOT NULL DEFAULT 0,
    expires_at_ms BIGINT NOT NULL,
    created_at_ms BIGINT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS neurons_max_challenges (
    challenge_id TEXT PRIMARY KEY,
    token TEXT UNIQUE NOT NULL,
    short_code TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    user_id TEXT,
    max_user_json TEXT,
    expires_at_ms BIGINT NOT NULL,
    created_at_ms BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_neurons_max_short_code ON neurons_max_challenges (short_code, status)`,
];

function rowToUser(row) {
  if (!row) return null;
  return {
    uid: row.id,
    id: row.id,
    email: row.email || '',
    emailVerified: Boolean(row.email_verified),
    passwordHash: row.password_hash || null,
    maxUserId: row.max_user_id || '',
    maxUsername: row.max_username || '',
    displayName: row.display_name || 'Нейрон',
    photoURL: row.photo_url || '',
    neuromorphParticipantId: row.neuromorph_participant_id || null,
    authProviders: safeJsonParse(row.auth_providers_json, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToPublicUser(row) {
  const u = rowToUser(row);
  if (!u) return null;
  return {
    uid: u.uid,
    email: u.email,
    emailVerified: u.emailVerified,
    maxUserId: u.maxUserId,
    maxUsername: u.maxUsername,
    displayName: u.displayName,
    photoURL: u.photoURL,
    authProviders: u.authProviders,
    neuromorphParticipantId: u.neuromorphParticipantId,
  };
}

function rowToProfile(row) {
  if (!row) return null;
  return {
    uid: row.uid,
    displayName: row.display_name,
    photoURL: row.photo_url || '',
    preferredTeam: Number(row.preferred_team) || 0,
    level: Number(row.level) || 1,
    xp: Number(row.xp) || 0,
    wins: Number(row.wins) || 0,
    losses: Number(row.losses) || 0,
    coopWins: Number(row.coop_wins) || 0,
    soloWins: Number(row.solo_wins) || 0,
    soloMatches: Number(row.solo_matches) || 0,
    soloXpDate: row.solo_xp_date || '',
    soloXpToday: Number(row.solo_xp_today) || 0,
    lastSoloAtMs: Number(row.last_solo_at_ms) || 0,
    matchesPlayed: Number(row.matches_played) || 0,
    totalDamage: Number(row.total_damage) || 0,
    shotsFired: Number(row.shots_fired) || 0,
    shotsHit: Number(row.shots_hit) || 0,
    weaponCounts: safeJsonParse(row.weapon_counts_json, {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToRoom(row) {
  if (!row) return null;
  return {
    roomId: row.room_id,
    code: row.code,
    status: row.status,
    mode: row.mode,
    isPublic: Boolean(row.is_public),
    maxPlayers: Number(row.max_players) || 4,
    hostUid: row.host_uid,
    mapSeed: Number(row.map_seed) || 0,
    settings: safeJsonParse(row.settings_json, {}),
    seats: safeJsonParse(row.seats_json, []),
    memberIds: safeJsonParse(row.member_ids_json, []),
    turnSeq: Number(row.turn_seq) || 0,
    activeSeatIdx: Number(row.active_seat_idx) || 0,
    turnPhase: row.turn_phase || 'waiting',
    matchState: safeJsonParse(row.match_state_json, null),
    matchStats: safeJsonParse(row.match_stats_json, null),
    pendingOutcomes: safeJsonParse(row.pending_outcomes_json, {}),
    winnerTeamIndex: row.winner_team_index == null ? null : Number(row.winner_team_index),
    winnerSide: row.winner_side || null,
    matchId: row.match_id || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function sanitizeRoomForClient(room) {
  if (!room) return null;
  const out = { ...room };
  delete out.matchStats;
  return out;
}

export async function createSqlStore({ driver = 'sqlite', databaseUrl = '', sqlitePath = '', hub = null } = {}) {
  const isPg = driver === 'postgres';
  let pool = null;
  let sqliteDb = null;

  if (isPg) {
    const connStr = normalizePgUrl(databaseUrl || process.env.DATABASE_URL);
    if (!connStr) {
      throw new Error('STORAGE_DRIVER=postgres требует переменную окружения DATABASE_URL.');
    }
    pool = new Pool({
      connectionString: connStr,
      max: clampInt(process.env.PG_POOL_MAX, 2, 30, 10),
      idleTimeoutMillis: 30_000,
      ssl: process.env.PG_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
  } else {
    const { DatabaseSync } = await import('node:sqlite');
    const resolved = sqlitePath || process.env.SQLITE_PATH || path.join(process.cwd(), 'data', 'neurons.sqlite');
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    sqliteDb = new DatabaseSync(resolved);
    sqliteDb.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  }

  function makeExecutor(pgClient = null) {
    return {
      async all(sql, params = []) {
        if (isPg) {
          const res = await (pgClient || pool).query(toPgParams(sql), params);
          return res.rows;
        }
        return sqliteDb.prepare(sql).all(...params);
      },
      async get(sql, params = []) {
        const rows = await this.all(sql, params);
        return rows[0] || null;
      },
      async run(sql, params = []) {
        if (isPg) {
          return (pgClient || pool).query(toPgParams(sql), params);
        }
        return sqliteDb.prepare(sql).run(...params);
      },
    };
  }

  const rootDb = makeExecutor(null);

  async function withTx(fn) {
    if (isPg) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(makeExecutor(client));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {}
        throw err;
      } finally {
        client.release();
      }
    } else {
      sqliteDb.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(rootDb);
        sqliteDb.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          sqliteDb.exec('ROLLBACK');
        } catch {}
        throw err;
      }
    }
  }

  // Initialize tables & indexes
  for (const stmt of SCHEMA_STATEMENTS) {
    await rootDb.run(stmt);
  }

  function emitLobbyUpdate() {
    if (!hub) return;
    listPublicRooms()
      .then((rooms) => hub.publish('lobby', 'rooms', rooms))
      .catch(() => {});
  }

  function emitRoomUpdate(room) {
    if (!hub || !room) return;
    hub.publish(`room:${room.roomId}`, 'room', sanitizeRoomForClient(room));
  }

  function emitTurnAdded(roomId, turnDoc) {
    if (!hub || !turnDoc) return;
    hub.publish(`room:${roomId}`, 'turn', turnDoc);
  }

  function emitProfileUpdate(profile) {
    if (!hub || !profile) return;
    hub.publish(`user:${profile.uid}`, 'profile', profile);
  }

  function makeInitialProfile(uid, rawName, photoURL, now) {
    return {
      uid,
      displayName: firstAliasFromName(rawName),
      photoURL: sanitizePhotoURL(photoURL),
      preferredTeam: 0,
      level: 1,
      xp: 0,
      wins: 0,
      losses: 0,
      coopWins: 0,
      soloWins: 0,
      soloMatches: 0,
      soloXpDate: '',
      soloXpToday: 0,
      lastSoloAtMs: 0,
      matchesPlayed: 0,
      totalDamage: 0,
      shotsFired: 0,
      shotsHit: 0,
      weaponCounts: {},
      createdAt: now,
      updatedAt: now,
    };
  }

  function applyPracticeXpCap(profile, rawGain) {
    const today = utcDayKey();
    const usedToday = profile.soloXpDate === today ? Number(profile.soloXpToday) || 0 : 0;
    const remaining = Math.max(0, DAILY_PRACTICE_XP_CAP - usedToday);
    const gain = Math.min(rawGain, remaining);
    return {
      gain,
      soloXpDate: today,
      soloXpToday: usedToday + gain,
    };
  }

  async function upsertProfileTx(tx, profile) {
    const existing = await tx.get('SELECT uid FROM neurons_profiles WHERE uid = ?', [profile.uid]);
    if (!existing) {
      await tx.run(
        `INSERT INTO neurons_profiles (
          uid, display_name, photo_url, preferred_team, level, xp, wins, losses,
          coop_wins, solo_wins, solo_matches, solo_xp_date, solo_xp_today, last_solo_at_ms,
          matches_played, total_damage, shots_fired, shots_hit, weapon_counts_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          profile.uid,
          profile.displayName,
          profile.photoURL || '',
          profile.preferredTeam || 0,
          profile.level || 1,
          profile.xp || 0,
          profile.wins || 0,
          profile.losses || 0,
          profile.coopWins || 0,
          profile.soloWins || 0,
          profile.soloMatches || 0,
          profile.soloXpDate || '',
          profile.soloXpToday || 0,
          profile.lastSoloAtMs || 0,
          profile.matchesPlayed || 0,
          profile.totalDamage || 0,
          profile.shotsFired || 0,
          profile.shotsHit || 0,
          JSON.stringify(profile.weaponCounts || {}),
          profile.createdAt,
          profile.updatedAt,
        ]
      );
    } else {
      await tx.run(
        `UPDATE neurons_profiles SET
          display_name = ?, photo_url = ?, preferred_team = ?, level = ?, xp = ?,
          wins = ?, losses = ?, coop_wins = ?, solo_wins = ?, solo_matches = ?,
          solo_xp_date = ?, solo_xp_today = ?, last_solo_at_ms = ?, matches_played = ?,
          total_damage = ?, shots_fired = ?, shots_hit = ?, weapon_counts_json = ?, updated_at = ?
        WHERE uid = ?`,
        [
          profile.displayName,
          profile.photoURL || '',
          profile.preferredTeam || 0,
          profile.level || 1,
          profile.xp || 0,
          profile.wins || 0,
          profile.losses || 0,
          profile.coopWins || 0,
          profile.soloWins || 0,
          profile.soloMatches || 0,
          profile.soloXpDate || '',
          profile.soloXpToday || 0,
          profile.lastSoloAtMs || 0,
          profile.matchesPlayed || 0,
          profile.totalDamage || 0,
          profile.shotsFired || 0,
          profile.shotsHit || 0,
          JSON.stringify(profile.weaponCounts || {}),
          profile.updatedAt,
          profile.uid,
        ]
      );
    }
    return profile;
  }

  async function saveRoomTx(tx, room) {
    const existing = await tx.get('SELECT room_id FROM neurons_rooms WHERE room_id = ?', [room.roomId]);
    const vals = [
      room.code,
      room.status,
      room.mode,
      room.isPublic ? 1 : 0,
      room.maxPlayers,
      room.hostUid,
      room.mapSeed || 0,
      JSON.stringify(room.settings || {}),
      JSON.stringify(room.seats || []),
      JSON.stringify(room.memberIds || []),
      room.turnSeq || 0,
      room.activeSeatIdx || 0,
      room.turnPhase || 'waiting',
      room.matchState ? JSON.stringify(room.matchState) : null,
      room.matchStats ? JSON.stringify(room.matchStats) : null,
      JSON.stringify(room.pendingOutcomes || {}),
      room.winnerTeamIndex == null ? null : room.winnerTeamIndex,
      room.winnerSide || null,
      room.matchId || null,
      room.updatedAt,
    ];
    if (!existing) {
      await tx.run(
        `INSERT INTO neurons_rooms (
          room_id, code, status, mode, is_public, max_players, host_uid, map_seed,
          settings_json, seats_json, member_ids_json, turn_seq, active_seat_idx, turn_phase,
          match_state_json, match_stats_json, pending_outcomes_json, winner_team_index,
          winner_side, match_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [room.roomId, ...vals.slice(0, 19), room.createdAt, room.updatedAt]
      );
    } else {
      await tx.run(
        `UPDATE neurons_rooms SET
          code = ?, status = ?, mode = ?, is_public = ?, max_players = ?, host_uid = ?, map_seed = ?,
          settings_json = ?, seats_json = ?, member_ids_json = ?, turn_seq = ?, active_seat_idx = ?,
          turn_phase = ?, match_state_json = ?, match_stats_json = ?, pending_outcomes_json = ?,
          winner_team_index = ?, winner_side = ?, match_id = ?, updated_at = ?
        WHERE room_id = ?`,
        [...vals, room.roomId]
      );
    }
    return room;
  }

  async function saveMatchTx(tx, matchDoc) {
    await tx.run(
      `INSERT INTO neurons_matches (
        match_id, room_id, mode, map_type, map_seed, winner_uid, winner_name, winner_side,
        turns_played, participant_ids_json, players_json, turn_summary_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        matchDoc.matchId,
        matchDoc.roomId || null,
        matchDoc.mode,
        matchDoc.mapType,
        matchDoc.mapSeed || 0,
        matchDoc.winnerUid || null,
        matchDoc.winnerName || '',
        matchDoc.winnerSide || null,
        matchDoc.turnsPlayed || 0,
        JSON.stringify(matchDoc.participantIds || []),
        JSON.stringify(matchDoc.players || []),
        JSON.stringify(matchDoc.turnSummary || []),
        matchDoc.createdAt,
      ]
    );
    return matchDoc;
  }

  // ==================== USER / AUTH PERSISTENCE ====================
  async function findUserById(uid) {
    const row = await rootDb.get('SELECT * FROM neurons_users WHERE id = ?', [uid]);
    return rowToUser(row);
  }

  async function findUserByEmail(email) {
    const clean = String(email || '').trim().toLowerCase();
    if (!clean) return null;
    const row = await rootDb.get('SELECT * FROM neurons_users WHERE email = ?', [clean]);
    return rowToUser(row);
  }

  async function findUserByMaxId(maxUserId) {
    const clean = String(maxUserId || '').trim();
    if (!clean) return null;
    const row = await rootDb.get('SELECT * FROM neurons_users WHERE max_user_id = ?', [clean]);
    return rowToUser(row);
  }

  async function createEmailUser({ email, passwordHash = null, emailVerified = false, displayName = '' }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const now = new Date().toISOString();
    const uid = `u_${crypto.randomBytes(12).toString('hex')}`;
    const alias = firstAliasFromName(displayName || cleanEmail.split('@')[0] || 'Нейрон');

    return withTx(async (tx) => {
      const existing = await tx.get('SELECT id FROM neurons_users WHERE email = ?', [cleanEmail]);
      if (existing) throw httpError(409, 'Этот email уже зарегистрирован.');
      await tx.run(
        `INSERT INTO neurons_users (
          id, email, email_verified, password_hash, max_user_id, max_username,
          display_name, photo_url, neuromorph_participant_id, auth_providers_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, NULL, '', ?, '', NULL, ?, ?, ?)`,
        [uid, cleanEmail, emailVerified ? 1 : 0, passwordHash, alias, JSON.stringify(['email']), now, now]
      );
      const profile = makeInitialProfile(uid, alias, '', now);
      await upsertProfileTx(tx, profile);
      const userRow = await tx.get('SELECT * FROM neurons_users WHERE id = ?', [uid]);
      return { user: rowToPublicUser(userRow), profile };
    });
  }

  async function markEmailVerified(uid, passwordHash = null) {
    const now = new Date().toISOString();
    await withTx(async (tx) => {
      if (passwordHash) {
        await tx.run(
          'UPDATE neurons_users SET email_verified = 1, password_hash = ?, updated_at = ? WHERE id = ?',
          [passwordHash, now, uid]
        );
      } else {
        await tx.run('UPDATE neurons_users SET email_verified = 1, updated_at = ? WHERE id = ?', [now, uid]);
      }
    });
  }

  async function upsertMaxUser({ maxUserId, username = '', firstName = '', lastName = '', photoURL = '' }) {
    const cleanMaxId = String(maxUserId || '').trim();
    if (!cleanMaxId) throw httpError(400, 'Некорректный идентификатор MAX.');
    const rawName = [firstName, lastName].filter(Boolean).join(' ') || username || `MAX_${cleanMaxId.slice(-4)}`;
    const safePhoto = sanitizePhotoURL(photoURL);
    const now = new Date().toISOString();

    return withTx(async (tx) => {
      const existing = await tx.get('SELECT * FROM neurons_users WHERE max_user_id = ?', [cleanMaxId]);
      if (existing) {
        const providers = new Set(safeJsonParse(existing.auth_providers_json, []));
        providers.add('max');
        const nextPhoto = existing.photo_url || safePhoto;
        await tx.run(
          `UPDATE neurons_users SET max_username = ?, photo_url = ?, auth_providers_json = ?, updated_at = ? WHERE id = ?`,
          [sanitizeString(username, 64, existing.max_username || ''), nextPhoto, JSON.stringify([...providers]), now, existing.id]
        );
        const profRow = await tx.get('SELECT * FROM neurons_profiles WHERE uid = ?', [existing.id]);
        const profile = profRow
          ? rowToProfile(profRow)
          : await upsertProfileTx(tx, makeInitialProfile(existing.id, existing.display_name, nextPhoto, now));
        const updatedRow = await tx.get('SELECT * FROM neurons_users WHERE id = ?', [existing.id]);
        return { user: rowToPublicUser(updatedRow), profile };
      }

      const uid = `u_${crypto.randomBytes(12).toString('hex')}`;
      const alias = firstAliasFromName(rawName);
      await tx.run(
        `INSERT INTO neurons_users (
          id, email, email_verified, password_hash, max_user_id, max_username,
          display_name, photo_url, neuromorph_participant_id, auth_providers_json, created_at, updated_at
        ) VALUES (?, NULL, 0, NULL, ?, ?, ?, ?, NULL, ?, ?, ?)`,
        [uid, cleanMaxId, sanitizeString(username, 64, ''), alias, safePhoto, JSON.stringify(['max']), now, now]
      );
      const profile = makeInitialProfile(uid, alias, safePhoto, now);
      await upsertProfileTx(tx, profile);
      const userRow = await tx.get('SELECT * FROM neurons_users WHERE id = ?', [uid]);
      return { user: rowToPublicUser(userRow), profile };
    });
  }

  // Email OTP storage
  async function saveEmailOtp({ email, codeHash, purpose = 'login', expiresAtMs }) {
    const clean = String(email || '').trim().toLowerCase();
    const nowMs = Date.now();
    await withTx(async (tx) => {
      await tx.run('DELETE FROM neurons_email_otps WHERE email = ?', [clean]);
      await tx.run(
        `INSERT INTO neurons_email_otps (email, code_hash, purpose, attempts, expires_at_ms, created_at_ms)
         VALUES (?, ?, ?, 0, ?, ?)`,
        [clean, codeHash, purpose, expiresAtMs, nowMs]
      );
    });
  }

  async function getEmailOtp(email) {
    const clean = String(email || '').trim().toLowerCase();
    const row = await rootDb.get('SELECT * FROM neurons_email_otps WHERE email = ?', [clean]);
    if (!row) return null;
    return {
      email: row.email,
      codeHash: row.code_hash,
      purpose: row.purpose,
      attempts: Number(row.attempts) || 0,
      expiresAtMs: Number(row.expires_at_ms) || 0,
      createdAtMs: Number(row.created_at_ms) || 0,
    };
  }

  async function incrementEmailOtpAttempts(email) {
    const clean = String(email || '').trim().toLowerCase();
    await rootDb.run('UPDATE neurons_email_otps SET attempts = attempts + 1 WHERE email = ?', [clean]);
  }

  async function deleteEmailOtp(email) {
    const clean = String(email || '').trim().toLowerCase();
    await rootDb.run('DELETE FROM neurons_email_otps WHERE email = ?', [clean]);
  }

  // MAX Login Challenges
  async function createMaxChallenge({ challengeId, token, shortCode, expiresAtMs }) {
    const nowMs = Date.now();
    await withTx(async (tx) => {
      // Opportunistically clean expired challenges
      await tx.run('DELETE FROM neurons_max_challenges WHERE expires_at_ms < ?', [nowMs - 60_000]);
      await tx.run(
        `INSERT INTO neurons_max_challenges (challenge_id, token, short_code, status, user_id, max_user_json, expires_at_ms, created_at_ms)
         VALUES (?, ?, ?, 'pending', NULL, NULL, ?, ?)`,
        [challengeId, token, shortCode, expiresAtMs, nowMs]
      );
    });
  }

  async function confirmMaxChallenge({ token = '', shortCode = '', userId, maxUser }) {
    const nowMs = Date.now();
    return withTx(async (tx) => {
      let row = null;
      if (token) {
        row = await tx.get(
          `SELECT * FROM neurons_max_challenges WHERE token = ? AND status = 'pending'${isPg ? ' FOR UPDATE' : ''}`,
          [token]
        );
      } else if (shortCode) {
        row = await tx.get(
          `SELECT * FROM neurons_max_challenges WHERE short_code = ? AND status = 'pending' ORDER BY created_at_ms DESC LIMIT 1${isPg ? ' FOR UPDATE' : ''}`,
          [shortCode.toUpperCase()]
        );
      }
      if (!row) return null;
      if (Number(row.expires_at_ms) < nowMs) {
        await tx.run('UPDATE neurons_max_challenges SET status = ? WHERE challenge_id = ?', ['expired', row.challenge_id]);
        return null;
      }
      await tx.run(
        `UPDATE neurons_max_challenges SET status = 'confirmed', user_id = ?, max_user_json = ? WHERE challenge_id = ?`,
        [userId, JSON.stringify(maxUser || {}), row.challenge_id]
      );
      if (hub) {
        hub.publish(`max:${row.challenge_id}`, 'max_auth', { status: 'confirmed', challengeId: row.challenge_id });
      }
      return { challengeId: row.challenge_id, userId };
    });
  }

  async function consumeMaxChallenge(challengeId) {
    assertValidDocId(challengeId, 'challengeId');
    const nowMs = Date.now();
    return withTx(async (tx) => {
      const row = await tx.get(
        `SELECT * FROM neurons_max_challenges WHERE challenge_id = ?${isPg ? ' FOR UPDATE' : ''}`,
        [challengeId]
      );
      if (!row) return { status: 'not_found' };
      if (Number(row.expires_at_ms) < nowMs && row.status === 'pending') {
        await tx.run('UPDATE neurons_max_challenges SET status = ? WHERE challenge_id = ?', ['expired', challengeId]);
        return { status: 'expired' };
      }
      if (row.status === 'pending') return { status: 'pending' };
      if (row.status === 'consumed') return { status: 'consumed' };
      if (row.status === 'confirmed' && row.user_id) {
        await tx.run('UPDATE neurons_max_challenges SET status = ? WHERE challenge_id = ?', ['consumed', challengeId]);
        return { status: 'confirmed', userId: row.user_id };
      }
      return { status: row.status };
    });
  }

  // ==================== PROFILES ====================
  async function getProfile(uid) {
    const row = await rootDb.get('SELECT * FROM neurons_profiles WHERE uid = ?', [uid]);
    return rowToProfile(row);
  }

  async function syncProfile(decodedUser) {
    const uid = decodedUser.uid;
    const photo = sanitizePhotoURL(decodedUser.photoURL || decodedUser.picture || '');
    const now = new Date().toISOString();

    const profile = await withTx(async (tx) => {
      const row = await tx.get(
        `SELECT * FROM neurons_profiles WHERE uid = ?${isPg ? ' FOR UPDATE' : ''}`,
        [uid]
      );
      if (!row) {
        const fresh = makeInitialProfile(uid, decodedUser.displayName || decodedUser.name, photo, now);
        return upsertProfileTx(tx, fresh);
      }
      const existing = rowToProfile(row);
      if (!existing.photoURL && photo) {
        existing.photoURL = photo;
        existing.updatedAt = now;
        await upsertProfileTx(tx, existing);
      }
      return existing;
    });
    emitProfileUpdate(profile);
    return profile;
  }

  async function updateProfile(uid, input = {}) {
    const now = new Date().toISOString();
    const updated = await withTx(async (tx) => {
      const row = await tx.get(
        `SELECT * FROM neurons_profiles WHERE uid = ?${isPg ? ' FOR UPDATE' : ''}`,
        [uid]
      );
      if (!row) throw httpError(404, 'Профиль не найден.');
      const p = rowToProfile(row);
      if (input.displayName !== undefined) {
        const clean = sanitizeString(input.displayName, 20);
        if (clean.length < 2) {
          throw httpError(400, 'Никнейм должен содержать от 2 до 20 символов.');
        }
        p.displayName = clean;
        await tx.run('UPDATE neurons_users SET display_name = ?, updated_at = ? WHERE id = ?', [clean, now, uid]);
      }
      if (input.preferredTeam !== undefined) {
        p.preferredTeam = clampInt(input.preferredTeam, 0, 3, p.preferredTeam || 0);
      }
      p.updatedAt = now;
      return upsertProfileTx(tx, p);
    });
    emitProfileUpdate(updated);
    return updated;
  }

  async function getProfileOrFallbackTx(tx, uid, decodedUser) {
    const row = await tx.get('SELECT * FROM neurons_profiles WHERE uid = ?', [uid]);
    if (row) return rowToProfile(row);
    const now = new Date().toISOString();
    const created = makeInitialProfile(
      uid,
      decodedUser?.displayName || decodedUser?.name || 'Нейрон',
      decodedUser?.photoURL || decodedUser?.picture || '',
      now
    );
    return upsertProfileTx(tx, created);
  }

  // ==================== READ QUERIES (NO FIREBASE SDK!) ====================
  async function listPublicRooms() {
    const rows = await rootDb.all(
      `SELECT * FROM neurons_rooms WHERE is_public = 1 AND status = 'waiting' ORDER BY updated_at DESC LIMIT 25`
    );
    return rows.map((r) => sanitizeRoomForClient(rowToRoom(r)));
  }

  async function getRoomSnapshot(uid, roomId) {
    assertValidDocId(roomId, 'ID комнаты');
    const row = await rootDb.get('SELECT * FROM neurons_rooms WHERE room_id = ?', [roomId]);
    if (!row) throw httpError(404, 'Комната не найдена.');
    const room = rowToRoom(row);
    if (!room.isPublic && !room.memberIds.includes(uid)) {
      throw httpError(403, 'Нет доступа к приватной комнате.');
    }
    const turnRows = await rootDb.all(
      `SELECT * FROM neurons_turns WHERE room_id = ? ORDER BY turn_seq ASC LIMIT 150`,
      [roomId]
    );
    const turns = turnRows.map((tr) => ({
      turnSeq: Number(tr.turn_seq),
      actorUid: tr.actor_uid,
      seatIdx: Number(tr.seat_idx),
      action: safeJsonParse(tr.action_json, {}),
      createdAt: tr.created_at,
    }));
    return { room: sanitizeRoomForClient(room), turns };
  }

  async function getLeaderboard(limit = 20) {
    const lim = clampInt(limit, 1, 50, 20);
    const rows = await rootDb.all(
      `SELECT uid, display_name, photo_url, level, xp, wins, losses, coop_wins, matches_played
       FROM neurons_profiles ORDER BY xp DESC, wins DESC LIMIT ?`,
      [lim]
    );
    return rows.map((r) => ({
      uid: r.uid,
      displayName: r.display_name,
      photoURL: r.photo_url || '',
      level: Number(r.level) || 1,
      xp: Number(r.xp) || 0,
      wins: Number(r.wins) || 0,
      losses: Number(r.losses) || 0,
      coopWins: Number(r.coop_wins) || 0,
      matchesPlayed: Number(r.matches_played) || 0,
    }));
  }

  async function getRecentMatches(uid, limit = 20) {
    const lim = clampInt(limit, 1, 50, 20);
    const rows = await rootDb.all(
      `SELECT * FROM neurons_matches ORDER BY created_at DESC LIMIT 120`
    );
    const mine = [];
    for (const r of rows) {
      const pids = safeJsonParse(r.participant_ids_json, []);
      if (pids.includes(uid)) {
        mine.push({
          matchId: r.match_id,
          roomId: r.room_id,
          mode: r.mode,
          mapType: r.map_type,
          mapSeed: Number(r.map_seed) || 0,
          winnerUid: r.winner_uid,
          winnerName: r.winner_name,
          winnerSide: r.winner_side,
          turnsPlayed: Number(r.turns_played) || 0,
          participantIds: pids,
          players: safeJsonParse(r.players_json, []),
          turnSummary: safeJsonParse(r.turn_summary_json, []),
          createdAt: r.created_at,
        });
        if (mine.length >= lim) break;
      }
    }
    return mine;
  }

  // ==================== ROOM LIFECYCLE & AUTHORITATIVE MULTIPLAYER ====================
  async function createRoom(decodedUser, input = {}) {
    const uid = decodedUser.uid;
    const mode = input.mode === 'coop' ? 'coop' : 'pvp';
    const isPublic = input.isPublic !== false;
    const maxPlayers = mode === 'coop' ? 2 : clampInt(input.maxPlayers, 2, 4, 4);
    const settings = sanitizeSettings(input.settings || {});
    const now = new Date().toISOString();

    const room = await withTx(async (tx) => {
      const profile = await getProfileOrFallbackTx(tx, uid, decodedUser);
      const teamIndex = clampInt(input.teamIndex, 0, 3, profile.preferredTeam || 0);
      const roomId = `rm_${crypto.randomBytes(8).toString('hex')}`;
      let code = generateRoomCode();
      for (let attempt = 0; attempt < 6; attempt++) {
        const dup = await tx.get(
          `SELECT room_id FROM neurons_rooms WHERE code = ? AND status IN ('waiting', 'active') LIMIT 1`,
          [code]
        );
        if (!dup) break;
        code = generateRoomCode();
      }

      const newRoom = {
        roomId,
        code,
        status: 'waiting',
        mode,
        isPublic,
        maxPlayers,
        hostUid: uid,
        mapSeed: 0,
        settings,
        seats: [
          {
            seatIdx: 0,
            uid,
            displayName: profile.displayName,
            photoURL: profile.photoURL || '',
            teamIndex,
            side: mode === 'coop' ? 'players' : `p_${uid}`,
            isBot: false,
            ready: true,
          },
        ],
        memberIds: [uid],
        turnSeq: 0,
        activeSeatIdx: 0,
        turnPhase: 'waiting',
        matchState: null,
        matchStats: null,
        pendingOutcomes: {},
        winnerTeamIndex: null,
        winnerSide: null,
        matchId: null,
        createdAt: now,
        updatedAt: now,
      };
      await saveRoomTx(tx, newRoom);
      return newRoom;
    });

    emitLobbyUpdate();
    emitRoomUpdate(room);
    return sanitizeRoomForClient(room);
  }

  async function joinRoom(decodedUser, input = {}) {
    const uid = decodedUser.uid;
    const rawCode = sanitizeString(input.code, 10).toUpperCase().replace(/[^A-Z2-9]/g, '');
    const roomIdInput = sanitizeString(input.roomId, 128);
    if (!rawCode && !roomIdInput) {
      throw httpError(400, 'Укажите код комнаты.');
    }

    const room = await withTx(async (tx) => {
      let row = null;
      if (roomIdInput) {
        assertValidDocId(roomIdInput, 'ID комнаты');
        row = await tx.get(
          `SELECT * FROM neurons_rooms WHERE room_id = ?${isPg ? ' FOR UPDATE' : ''}`,
          [roomIdInput]
        );
      } else {
        row = await tx.get(
          `SELECT * FROM neurons_rooms WHERE code = ? AND status = 'waiting' LIMIT 1${isPg ? ' FOR UPDATE' : ''}`,
          [rawCode]
        );
      }
      if (!row) throw httpError(404, 'Комната не найдена или игра уже началась.');
      const cur = rowToRoom(row);

      if (cur.memberIds.includes(uid)) {
        if (cur.status === 'completed') throw httpError(409, 'Этот матч уже завершён.');
        return cur;
      }
      if (cur.status !== 'waiting') throw httpError(409, 'Игра в этой комнате уже началась.');
      if (cur.seats.length >= cur.maxPlayers) throw httpError(409, 'В комнате нет свободных мест.');

      const profile = await getProfileOrFallbackTx(tx, uid, decodedUser);
      const teamIndex = pickFreeTeamIndex(cur.seats, profile.preferredTeam || cur.seats.length);
      cur.seats.push({
        seatIdx: cur.seats.length,
        uid,
        displayName: profile.displayName,
        photoURL: profile.photoURL || '',
        teamIndex,
        side: cur.mode === 'coop' ? 'players' : `p_${uid}`,
        isBot: false,
        ready: false,
      });
      cur.memberIds.push(uid);
      cur.updatedAt = new Date().toISOString();
      await saveRoomTx(tx, cur);
      return cur;
    });

    emitLobbyUpdate();
    emitRoomUpdate(room);
    return sanitizeRoomForClient(room);
  }

  async function updateReady(uid, roomId, input = {}) {
    assertValidDocId(roomId, 'ID комнаты');
    const room = await withTx(async (tx) => {
      const row = await tx.get(
        `SELECT * FROM neurons_rooms WHERE room_id = ?${isPg ? ' FOR UPDATE' : ''}`,
        [roomId]
      );
      if (!row) throw httpError(404, 'Комната не найдена.');
      const cur = rowToRoom(row);
      if (cur.status !== 'waiting') throw httpError(409, 'Комната уже в игре.');

      const seatIdx = cur.seats.findIndex((s) => s.uid === uid && !s.isBot);
      if (seatIdx === -1) throw httpError(403, 'Вы не участник этой комнаты.');

      if (input.ready !== undefined) {
        cur.seats[seatIdx].ready = Boolean(input.ready);
      }
      if (input.teamIndex !== undefined) {
        const desired = clampInt(input.teamIndex, 0, 3, cur.seats[seatIdx].teamIndex);
        const takenByOther = cur.seats.some((s, idx) => idx !== seatIdx && s.teamIndex === desired);
        if (!takenByOther) cur.seats[seatIdx].teamIndex = desired;
      }
      cur.updatedAt = new Date().toISOString();
      await saveRoomTx(tx, cur);
      return cur;
    });

    emitLobbyUpdate();
    emitRoomUpdate(room);
    return sanitizeRoomForClient(room);
  }

  function buildCompletedMatchPayload(room, winnerSide, winnerTeamIndex, now, forfeitByUid = null) {
    const matchId = `m_${crypto.randomBytes(10).toString('hex')}`;
    const stats = room.matchStats || emptyTurnStats();
    const humanSeats = room.seats.filter((s) => !s.isBot);

    const winnerSeat =
      winnerTeamIndex !== null && winnerTeamIndex !== undefined
        ? room.seats.find((s) => s.teamIndex === winnerTeamIndex)
        : null;
    const winnerUid =
      winnerSide === 'coop_players'
        ? humanSeats[0]?.uid || null
        : winnerSeat && !winnerSeat.isBot
          ? winnerSeat.uid
          : null;
    const winnerName =
      winnerSide === 'coop_players'
        ? 'Команда игроков (Кооп)'
        : winnerSide === 'draw'
          ? 'Ничья'
          : winnerSeat?.displayName || TEAM_DEFAULT_NAMES[winnerTeamIndex || 0] || 'Победитель';

    const playersSummary = room.seats.map((s) => ({
      uid: s.uid,
      displayName: s.displayName,
      teamIndex: s.teamIndex,
      side: s.side,
      isBot: Boolean(s.isBot),
      damageDealt: Number(stats.damageByTeam?.[String(s.teamIndex)] || 0),
      shotsFired: Number(stats.shotsByTeam?.[String(s.teamIndex)] || 0),
      shotsHit: Number(stats.hitsByTeam?.[String(s.teamIndex)] || 0),
      forfeited: forfeitByUid === s.uid,
    }));

    const matchDoc = {
      matchId,
      roomId: room.roomId,
      mode: room.mode,
      mapType: room.settings?.mapType || 'cortex',
      mapSeed: room.mapSeed || 0,
      winnerUid,
      winnerName,
      winnerSide,
      turnsPlayed: room.turnSeq || 0,
      participantIds: humanSeats.map((s) => s.uid),
      players: playersSummary,
      turnSummary: (stats.compactTurns || []).slice(-60),
      createdAt: now,
    };

    return {
      matchDoc,
      humanSeats,
      stats,
      winnerTeamIndex,
      winnerSide,
    };
  }

  async function awardCompletedMatchProfilesTx(tx, room, fin, now, forfeitByUid = null) {
    const updatedProfiles = [];
    for (const seat of fin.humanSeats) {
      const pRow = await tx.get(
        `SELECT * FROM neurons_profiles WHERE uid = ?${isPg ? ' FOR UPDATE' : ''}`,
        [seat.uid]
      );
      if (!pRow) continue;
      const p = rowToProfile(pRow);
      const tKey = String(seat.teamIndex);
      const dmg = Number(fin.stats.damageByTeam?.[tKey] || 0);
      const shots = Number(fin.stats.shotsByTeam?.[tKey] || 0);
      const hits = Number(fin.stats.hitsByTeam?.[tKey] || 0);
      const weaponsUsed = fin.stats.weaponsByTeam?.[tKey] || {};
      const isWinner =
        fin.winnerSide !== 'draw' &&
        (fin.winnerSide === 'coop_players' ||
          (fin.winnerTeamIndex !== null && fin.winnerTeamIndex === seat.teamIndex));
      const isForfeiter = forfeitByUid === seat.uid;
      const xpGain = isForfeiter ? 0 : (isWinner ? 140 : 45) + Math.min(180, Math.round(dmg * 0.25));

      const mergedWeapons = { ...(p.weaponCounts || {}) };
      for (const [wId, cnt] of Object.entries(weaponsUsed)) {
        mergedWeapons[wId] = (Number(mergedWeapons[wId]) || 0) + (Number(cnt) || 0);
      }

      p.xp = (p.xp || 0) + xpGain;
      p.level = calcLevel(p.xp);
      p.wins = (p.wins || 0) + (isWinner ? 1 : 0);
      p.losses = (p.losses || 0) + (isWinner || fin.winnerSide === 'draw' ? 0 : 1);
      p.coopWins = (p.coopWins || 0) + (room.mode === 'coop' && fin.winnerSide === 'coop_players' ? 1 : 0);
      p.matchesPlayed = (p.matchesPlayed || 0) + 1;
      p.totalDamage = (p.totalDamage || 0) + dmg;
      p.shotsFired = (p.shotsFired || 0) + shots;
      p.shotsHit = (p.shotsHit || 0) + hits;
      p.weaponCounts = mergedWeapons;
      p.updatedAt = now;
      await upsertProfileTx(tx, p);
      updatedProfiles.push(p);
    }
    return updatedProfiles;
  }

  async function leaveRoom(uid, roomId) {
    assertValidDocId(roomId, 'ID комнаты');
    let broadcastRoom = null;
    let updatedProfiles = [];

    const result = await withTx(async (tx) => {
      const row = await tx.get(
        `SELECT * FROM neurons_rooms WHERE room_id = ?${isPg ? ' FOR UPDATE' : ''}`,
        [roomId]
      );
      if (!row) return { ok: true, deleted: true };
      const cur = rowToRoom(row);

      if (cur.status === 'completed') return { ok: true, alreadyCompleted: true };
      if (!cur.memberIds.includes(uid)) return { ok: true };

      if (cur.status === 'waiting') {
        const remainingSeats = cur.seats
          .filter((s) => s.uid !== uid)
          .map((s, idx) => ({ ...s, seatIdx: idx }));
        const remainingMembers = cur.memberIds.filter((id) => id !== uid);
        if (remainingMembers.length === 0) {
          await tx.run('DELETE FROM neurons_rooms WHERE room_id = ?', [roomId]);
          return { ok: true, closed: true };
        }
        cur.seats = remainingSeats;
        cur.memberIds = remainingMembers;
        cur.hostUid = remainingSeats[0].uid;
        cur.updatedAt = new Date().toISOString();
        await saveRoomTx(tx, cur);
        broadcastRoom = cur;
        return { ok: true };
      }

      if (cur.status === 'active') {
        const now = new Date().toISOString();
        const remainingHumans = cur.seats.filter((s) => !s.isBot && s.uid !== uid);
        if (cur.mode === 'pvp' && remainingHumans.length === 1) {
          const winner = remainingHumans[0];
          const fin = buildCompletedMatchPayload(cur, winner.side, winner.teamIndex, now, uid);
          cur.status = 'completed';
          cur.turnPhase = 'completed';
          cur.winnerTeamIndex = winner.teamIndex;
          cur.winnerSide = winner.side;
          cur.matchId = fin.matchDoc.matchId;
          cur.pendingOutcomes = {};
          cur.updatedAt = now;
          await saveRoomTx(tx, cur);
          await saveMatchTx(tx, fin.matchDoc);
          updatedProfiles = await awardCompletedMatchProfilesTx(tx, cur, fin, now, uid);
          broadcastRoom = cur;
          return { ok: true, forfeit: true, matchId: fin.matchDoc.matchId };
        }
        cur.status = 'completed';
        cur.turnPhase = 'completed';
        cur.winnerSide = 'draw';
        cur.winnerTeamIndex = null;
        cur.pendingOutcomes = {};
        cur.updatedAt = now;
        await saveRoomTx(tx, cur);
        broadcastRoom = cur;
        return { ok: true, closed: true };
      }
      return { ok: true };
    });

    emitLobbyUpdate();
    if (broadcastRoom) emitRoomUpdate(broadcastRoom);
    for (const p of updatedProfiles) emitProfileUpdate(p);
    return result;
  }

  async function startRoom(uid, roomId) {
    assertValidDocId(roomId, 'ID комнаты');
    const room = await withTx(async (tx) => {
      const row = await tx.get(
        `SELECT * FROM neurons_rooms WHERE room_id = ?${isPg ? ' FOR UPDATE' : ''}`,
        [roomId]
      );
      if (!row) throw httpError(404, 'Комната не найдена.');
      const cur = rowToRoom(row);
      if (cur.status !== 'waiting') throw httpError(409, 'Матч уже запущен.');
      if (cur.hostUid !== uid) throw httpError(403, 'Запустить игру может только хост комнаты.');

      const humanSeats = cur.seats.filter((s) => !s.isBot);
      if (cur.mode === 'pvp' && humanSeats.length < 2) {
        throw httpError(400, 'Для PvP нужно минимум 2 игрока.');
      }
      if (cur.mode === 'coop' && humanSeats.length < 1) {
        throw httpError(400, 'Нужен хотя бы 1 игрок.');
      }

      const seats = [...humanSeats];
      if (cur.mode === 'coop') {
        const botTeams = clampInt(cur.settings?.botTeams, 1, 2, 1);
        for (let i = 0; i < botTeams && seats.length < 4; i++) {
          const teamIndex = pickFreeTeamIndex(seats, i + 1);
          seats.push({
            seatIdx: seats.length,
            uid: `bot_${i + 1}`,
            displayName: `${TEAM_DEFAULT_NAMES[teamIndex]} ИИ`,
            photoURL: '',
            teamIndex,
            side: 'bots',
            isBot: true,
            ready: true,
          });
        }
      }

      const perTeam = clampInt(cur.settings?.neuronsPerTeam, 2, 6, 3);
      const startHp = clampInt(cur.settings?.startingHp, 50, 200, 100);
      const initialTeamHp = {};
      for (const s of seats) initialTeamHp[String(s.teamIndex)] = perTeam * startHp;

      cur.status = 'active';
      cur.mapSeed = crypto.randomInt(100000, 2147483640);
      cur.seats = seats;
      cur.turnSeq = 0;
      cur.activeSeatIdx = 0;
      cur.turnPhase = 'awaiting_action';
      cur.pendingOutcomes = {};
      cur.matchStats = emptyTurnStats();
      cur.matchState = { teamHp: initialTeamHp, waterLevel: 942, suddenDeath: false };
      cur.updatedAt = new Date().toISOString();
      await saveRoomTx(tx, cur);
      return cur;
    });

    emitLobbyUpdate();
    emitRoomUpdate(room);
    return sanitizeRoomForClient(room);
  }

  async function submitTurnAction(uid, roomId, input = {}) {
    assertValidDocId(roomId, 'ID комнаты');
    const action = input.action || {};
    const weaponId = sanitizeString(action.weaponId, 32);
    if (!ALLOWED_ACTIONS.has(weaponId)) {
      throw httpError(400, 'Недопустимое действие хода.');
    }

    const expectedTurnSeq = clampInt(input.expectedTurnSeq, 0, MAX_TURNS, -1);
    let updatedRoom = null;
    const res = await withTx(async (tx) => {
      const row = await tx.get(
        `SELECT * FROM neurons_rooms WHERE room_id = ?${isPg ? ' FOR UPDATE' : ''}`,
        [roomId]
      );
      if (!row) throw httpError(404, 'Комната не найдена.');
      const cur = rowToRoom(row);
      if (cur.status !== 'active') throw httpError(409, 'Матч не активен.');
      if (cur.turnPhase !== 'awaiting_action') throw httpError(409, 'Ожидается завершение предыдущего хода.');
      if (cur.turnSeq >= MAX_TURNS) throw httpError(409, 'Достигнут лимит ходов в матче.');
      if (expectedTurnSeq !== cur.turnSeq) {
        throw httpError(409, 'Ход уже был отправлен. Обновите состояние.');
      }

      const activeSeat = cur.seats[cur.activeSeatIdx];
      if (!activeSeat) throw httpError(500, 'Активный игрок не найден.');
      const isAuthorized = activeSeat.isBot ? cur.hostUid === uid : activeSeat.uid === uid;
      if (!isAuthorized) throw httpError(403, 'Сейчас ход другого игрока.');

      const newSeq = cur.turnSeq + 1;
      const now = new Date().toISOString();
      const cleanAction = {
        weaponId,
        x: Math.round(clampNum(action.x, 0, 2000, 500)),
        y: Math.round(clampNum(action.y, 0, 1000, 400)),
        facing: Number(action.facing) < 0 ? -1 : 1,
        aimAngle: clampNum(action.aimAngle, -Math.PI * 2, Math.PI * 2, 0),
        power: clampNum(action.power, 0, 1, 0.7),
        grenadeFuse: clampInt(action.grenadeFuse, 1, 5, 3),
        overdrive: Boolean(action.overdrive),
        targetPos: sanitizePoint(action.targetPos),
        homingTarget: sanitizePoint(action.homingTarget),
        neuronId: sanitizeString(action.neuronId, 64),
        portalHit: Boolean(action.portalHit),
      };

      const turnDoc = {
        turnSeq: newSeq,
        actorUid: activeSeat.uid,
        seatIdx: activeSeat.seatIdx,
        action: cleanAction,
        createdAt: now,
      };

      await tx.run(
        `INSERT INTO neurons_turns (room_id, turn_seq, actor_uid, seat_idx, action_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [roomId, newSeq, activeSeat.uid, activeSeat.seatIdx, JSON.stringify(cleanAction), now]
      );

      cur.turnSeq = newSeq;
      cur.turnPhase = 'awaiting_settle';
      cur.updatedAt = now;
      await saveRoomTx(tx, cur);
      updatedRoom = cur;
      return { turn: turnDoc, turnSeq: newSeq };
    });

    emitTurnAdded(roomId, res.turn);
    if (updatedRoom) emitRoomUpdate(updatedRoom);
    return res;
  }

  function sanitizeTeamHpMap(rawHp, seats, maxPerTeam) {
    const out = {};
    for (const s of seats) {
      const k = String(s.teamIndex);
      out[k] = clampInt(rawHp?.[k], 0, maxPerTeam, 0);
    }
    return out;
  }

  function computeServerOutcome(room, cleanTeamHp) {
    const aliveSeats = room.seats.filter((s) => (cleanTeamHp[String(s.teamIndex)] || 0) > 0);
    const aliveSides = new Set(aliveSeats.map((s) => s.side));
    if (aliveSides.size === 0) return { isOver: true, winnerSide: 'draw', winnerTeamIndex: null };
    if (aliveSides.size === 1) {
      const winSide = [...aliveSides][0];
      const winnerSide = room.mode === 'coop' && winSide === 'players' ? 'coop_players' : winSide;
      const winnerTeamIndex = winnerSide === 'coop_players' ? null : aliveSeats[0].teamIndex;
      return { isOver: true, winnerSide, winnerTeamIndex };
    }
    return { isOver: false, winnerSide: null, winnerTeamIndex: null };
  }

  async function settleTurn(uid, roomId, input = {}) {
    assertValidDocId(roomId, 'ID комнаты');
    const expectedTurnSeq = clampInt(input.turnSeq, 1, MAX_TURNS, 0);
    let broadcastRoom = null;
    let updatedProfiles = [];

    const result = await withTx(async (tx) => {
      const row = await tx.get(
        `SELECT * FROM neurons_rooms WHERE room_id = ?${isPg ? ' FOR UPDATE' : ''}`,
        [roomId]
      );
      if (!row) throw httpError(404, 'Комната не найдена.');
      const cur = rowToRoom(row);

      if (cur.status === 'completed') {
        return { room: sanitizeRoomForClient(cur), alreadyCompleted: true };
      }
      if (cur.status !== 'active') throw httpError(409, 'Матч не активен.');
      if (!cur.memberIds.includes(uid)) throw httpError(403, 'Вы не участник комнаты.');
      if (expectedTurnSeq !== cur.turnSeq) {
        throw httpError(409, 'Несоответствие номера хода.');
      }

      const activeSeat = cur.seats[cur.activeSeatIdx];
      const isTurnOwner = activeSeat.isBot ? cur.hostUid === uid : activeSeat.uid === uid;
      const now = new Date().toISOString();

      if (cur.turnPhase === 'awaiting_confirm') {
        const pending = cur.pendingOutcomes || {};
        if (!pending[uid]) {
          const perTeam = clampInt(cur.settings?.neuronsPerTeam, 2, 6, 3);
          const maxTeamHp = perTeam * clampInt(cur.settings?.startingHp, 50, 200, 100) + 200;
          const reportedHp = sanitizeTeamHpMap(input.teamHp || {}, cur.seats, maxTeamHp);
          const reported = computeServerOutcome(cur, reportedHp);
          pending[uid] = { winnerSide: reported.winnerSide, winnerTeamIndex: reported.winnerTeamIndex };
        }
        const votes = Object.values(pending);
        const first = votes[0];
        const humanCount = cur.seats.filter((s) => !s.isBot).length;
        const agreedCount = votes.filter(
          (v) => v.winnerSide === first.winnerSide && v.winnerTeamIndex === first.winnerTeamIndex
        ).length;
        const needed = Math.min(2, humanCount);

        if (agreedCount >= needed && first.winnerSide) {
          const fin = buildCompletedMatchPayload(cur, first.winnerSide, first.winnerTeamIndex, now);
          cur.status = 'completed';
          cur.turnPhase = 'completed';
          cur.winnerTeamIndex = first.winnerTeamIndex;
          cur.winnerSide = first.winnerSide;
          cur.matchId = fin.matchDoc.matchId;
          cur.pendingOutcomes = {};
          cur.updatedAt = now;
          await saveRoomTx(tx, cur);
          await saveMatchTx(tx, fin.matchDoc);
          updatedProfiles = await awardCompletedMatchProfilesTx(tx, cur, fin, now);
          broadcastRoom = cur;
          return { room: sanitizeRoomForClient(cur), match: fin.matchDoc };
        }
        cur.pendingOutcomes = pending;
        cur.updatedAt = now;
        await saveRoomTx(tx, cur);
        broadcastRoom = cur;
        return { room: sanitizeRoomForClient(cur), awaitingConfirmation: true };
      }

      if (cur.turnPhase !== 'awaiting_settle') {
        throw httpError(409, 'Сейчас не фаза фиксации результата хода.');
      }
      if (!isTurnOwner) {
        throw httpError(403, 'Завершить ход может только игрок, выполнивший его.');
      }

      const perTeam = clampInt(cur.settings?.neuronsPerTeam, 2, 6, 3);
      const startHp = clampInt(cur.settings?.startingHp, 50, 200, 100);
      const maxTeamHp = perTeam * startHp + 200;
      const prevHp = cur.matchState?.teamHp || {};
      const nextHp = sanitizeTeamHpMap(input.teamHp || {}, cur.seats, maxTeamHp);

      const turnRow = await tx.get(
        `SELECT action_json FROM neurons_turns WHERE room_id = ? AND turn_seq = ?`,
        [roomId, expectedTurnSeq]
      );
      const turnAction = turnRow ? safeJsonParse(turnRow.action_json, {}) : {};
      const weaponId = ALLOWED_ACTIONS.has(turnAction.weaponId) ? turnAction.weaponId : 'bazooka';

      let enemyDamageDelta = 0;
      for (const s of cur.seats) {
        if (s.side === activeSeat.side) continue;
        const before = Number(prevHp[String(s.teamIndex)] ?? perTeam * startHp);
        const after = Number(nextHp[String(s.teamIndex)] ?? 0);
        if (before > after) enemyDamageDelta += Math.min(350, before - after);
      }

      const stats = cur.matchStats || emptyTurnStats();
      const tKey = String(activeSeat.teamIndex);
      stats.damageByTeam[tKey] = (Number(stats.damageByTeam[tKey]) || 0) + enemyDamageDelta;
      if (weaponId !== 'timeout' && weaponId !== 'skip') {
        stats.shotsByTeam[tKey] = (Number(stats.shotsByTeam[tKey]) || 0) + 1;
        if (enemyDamageDelta > 0) {
          stats.hitsByTeam[tKey] = (Number(stats.hitsByTeam[tKey]) || 0) + 1;
        }
        stats.weaponsByTeam[tKey] = stats.weaponsByTeam[tKey] || {};
        stats.weaponsByTeam[tKey][weaponId] = (Number(stats.weaponsByTeam[tKey][weaponId]) || 0) + 1;
      }
      stats.compactTurns = [
        ...(stats.compactTurns || []).slice(-59),
        {
          s: expectedTurnSeq,
          t: activeSeat.teamIndex,
          w: weaponId,
          d: enemyDamageDelta,
          k: clampInt(input.kills, 0, 8, 0),
          p: Boolean(turnAction.portalHit),
        },
      ];

      cur.matchState = {
        teamHp: nextHp,
        waterLevel: Math.round(clampNum(input.waterLevel, 300, 960, 942)),
        suddenDeath: Boolean(input.suddenDeath),
      };
      cur.matchStats = stats;

      const outcome = computeServerOutcome(cur, nextHp);
      if (!outcome.isOver) {
        let nextSeatIdx = cur.activeSeatIdx;
        for (let step = 1; step <= cur.seats.length; step++) {
          const cand = (cur.activeSeatIdx + step) % cur.seats.length;
          const seat = cur.seats[cand];
          if ((nextHp[String(seat.teamIndex)] || 0) > 0) {
            nextSeatIdx = cand;
            break;
          }
        }
        cur.activeSeatIdx = nextSeatIdx;
        cur.turnPhase = 'awaiting_action';
        cur.updatedAt = now;
        await saveRoomTx(tx, cur);
        broadcastRoom = cur;
        return { room: sanitizeRoomForClient(cur) };
      }

      const humanCount = cur.seats.filter((s) => !s.isBot).length;
      if (humanCount >= 2) {
        cur.turnPhase = 'awaiting_confirm';
        cur.pendingOutcomes = {
          [uid]: { winnerSide: outcome.winnerSide, winnerTeamIndex: outcome.winnerTeamIndex },
        };
        cur.updatedAt = now;
        await saveRoomTx(tx, cur);
        broadcastRoom = cur;
        return { room: sanitizeRoomForClient(cur), awaitingConfirmation: true };
      }

      const fin = buildCompletedMatchPayload(cur, outcome.winnerSide, outcome.winnerTeamIndex, now);
      cur.status = 'completed';
      cur.turnPhase = 'completed';
      cur.winnerTeamIndex = outcome.winnerTeamIndex;
      cur.winnerSide = outcome.winnerSide;
      cur.matchId = fin.matchDoc.matchId;
      cur.pendingOutcomes = {};
      cur.updatedAt = now;
      await saveRoomTx(tx, cur);
      await saveMatchTx(tx, fin.matchDoc);
      updatedProfiles = await awardCompletedMatchProfilesTx(tx, cur, fin, now);
      broadcastRoom = cur;
      return { room: sanitizeRoomForClient(cur), match: fin.matchDoc };
    });

    if (broadcastRoom) emitRoomUpdate(broadcastRoom);
    for (const p of updatedProfiles) emitProfileUpdate(p);
    return result;
  }

  // ==================== SOLO MATCH SESSIONS & ANTI-FARMING ====================
  async function startSoloSession(decodedUser, input = {}) {
    const uid = decodedUser.uid;
    const settings = sanitizeSettings(input);
    const sessionId = `ss_${crypto.randomBytes(10).toString('hex')}`;
    await rootDb.run(
      `INSERT INTO neurons_solo_sessions (
        session_id, uid, map_type, bot_difficulty, bot_teams, neurons_per_team, starting_hp, started_at_ms, consumed
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      [
        sessionId,
        uid,
        settings.mapType,
        settings.botDifficulty,
        settings.botTeams,
        settings.neuronsPerTeam,
        settings.startingHp,
        Date.now(),
      ]
    );
    return { sessionId };
  }

  async function recordSoloMatch(decodedUser, input = {}) {
    const uid = decodedUser.uid;
    const sessionId = assertValidDocId(input.sessionId, 'ID сессии');
    const won = Boolean(input.won);
    const turnsPlayed = clampInt(input.turnsPlayed, 1, MAX_TURNS, 1);
    const damageDealt = clampInt(input.damageDealt, 0, 1200, 0);
    const shotsFired = clampInt(input.shotsFired, 0, turnsPlayed * 3, 0);
    const shotsHit = clampInt(input.shotsHit, 0, shotsFired, 0);

    const rawWeapons = input.weaponCounts && typeof input.weaponCounts === 'object' ? input.weaponCounts : {};
    const cleanWeapons = {};
    let weaponTotal = 0;
    for (const [k, v] of Object.entries(rawWeapons)) {
      if (ALLOWED_ACTIONS.has(k) && k !== 'timeout' && k !== 'skip') {
        const cnt = clampInt(v, 0, turnsPlayed * 2, 0);
        if (cnt > 0 && weaponTotal + cnt <= turnsPlayed * 3) {
          cleanWeapons[k] = cnt;
          weaponTotal += cnt;
        }
      }
    }

    const rawSummary = Array.isArray(input.turnSummary) ? input.turnSummary.slice(0, 60) : [];
    const turnSummary = rawSummary.map((t, idx) => ({
      s: clampInt(t?.s, 1, MAX_TURNS, idx + 1),
      t: clampInt(t?.t, 0, 3, 0),
      w: ALLOWED_ACTIONS.has(t?.w) ? t.w : 'bazooka',
      d: clampInt(t?.d, 0, 400, 0),
      k: clampInt(t?.k, 0, 8, 0),
      p: Boolean(t?.p),
    }));

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const matchId = `m_${crypto.randomBytes(10).toString('hex')}`;

    const out = await withTx(async (tx) => {
      const sRow = await tx.get(
        `SELECT * FROM neurons_solo_sessions WHERE session_id = ?${isPg ? ' FOR UPDATE' : ''}`,
        [sessionId]
      );
      if (!sRow) throw httpError(400, 'Игровая сессия не найдена.');
      if (sRow.uid !== uid) throw httpError(403, 'Чужая игровая сессия.');
      if (sRow.consumed) throw httpError(409, 'Результат этого матча уже сохранён.');

      const elapsedMs = nowMs - (Number(sRow.started_at_ms) || 0);
      if (elapsedMs < 15_000) {
        throw httpError(400, 'Матч завершился слишком быстро для начисления опыта.');
      }

      const p = await getProfileOrFallbackTx(tx, uid, decodedUser);
      if (nowMs - (p.lastSoloAtMs || 0) < 30_000) {
        throw httpError(429, 'Слишком частая отправка результатов матчей.');
      }

      const rawXp = (won ? 75 : 25) + Math.min(80, Math.round(damageDealt * 0.15));
      const capped = applyPracticeXpCap(p, rawXp);
      const mergedWeapons = { ...(p.weaponCounts || {}) };
      for (const [wId, cnt] of Object.entries(cleanWeapons)) {
        mergedWeapons[wId] = (Number(mergedWeapons[wId]) || 0) + cnt;
      }

      p.xp = (p.xp || 0) + capped.gain;
      p.level = calcLevel(p.xp);
      p.soloWins = (p.soloWins || 0) + (won ? 1 : 0);
      p.soloMatches = (p.soloMatches || 0) + 1;
      p.soloXpDate = capped.soloXpDate;
      p.soloXpToday = capped.soloXpToday;
      p.lastSoloAtMs = nowMs;
      p.matchesPlayed = (p.matchesPlayed || 0) + 1;
      p.totalDamage = (p.totalDamage || 0) + damageDealt;
      p.shotsFired = (p.shotsFired || 0) + shotsFired;
      p.shotsHit = (p.shotsHit || 0) + shotsHit;
      p.weaponCounts = mergedWeapons;
      p.updatedAt = now;

      await upsertProfileTx(tx, p);
      await tx.run('UPDATE neurons_solo_sessions SET consumed = 1 WHERE session_id = ?', [sessionId]);

      const matchDoc = {
        matchId,
        roomId: null,
        mode: 'solo',
        mapType: sRow.map_type || 'cortex',
        mapSeed: clampInt(input.mapSeed, 0, 2147483647, 0),
        winnerUid: won ? uid : null,
        winnerName: won ? p.displayName : 'ИИ Боты',
        winnerSide: won ? 'players' : 'bots',
        turnsPlayed,
        participantIds: [uid],
        players: [
          {
            uid,
            displayName: p.displayName,
            teamIndex: 0,
            side: 'players',
            isBot: false,
            damageDealt,
            shotsFired,
            shotsHit,
          },
        ],
        turnSummary,
        createdAt: now,
      };
      await saveMatchTx(tx, matchDoc);
      return { profile: p, match: matchDoc, xpGain: capped.gain };
    });

    emitProfileUpdate(out.profile);
    return out;
  }

  async function close() {
    if (pool) await pool.end();
    if (sqliteDb) sqliteDb.close();
  }

  return {
    driver: isPg ? 'postgres' : 'sqlite',
    // Auth & users
    findUserById,
    findUserByEmail,
    findUserByMaxId,
    createEmailUser,
    markEmailVerified,
    upsertMaxUser,
    saveEmailOtp,
    getEmailOtp,
    incrementEmailOtpAttempts,
    deleteEmailOtp,
    createMaxChallenge,
    confirmMaxChallenge,
    consumeMaxChallenge,
    // Profiles & reads
    getProfile,
    syncProfile,
    updateProfile,
    listPublicRooms,
    getRoomSnapshot,
    getLeaderboard,
    getRecentMatches,
    // Rooms & matches
    createRoom,
    joinRoom,
    updateReady,
    leaveRoom,
    startRoom,
    submitTurnAction,
    settleTurn,
    startSoloSession,
    recordSoloMatch,
    close,
  };
}
