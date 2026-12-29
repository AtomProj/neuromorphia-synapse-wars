// ============================================================================
// NEUROMORPHIA: SYNAPSE WARS — Hardened Authoritative Firestore Store
// Uses firebase-admin against named Firestore Enterprise DB (synapse-wars-db).
// Enforces doc ID validation, strict turn-phase machine, server-computed HP
// deltas, two-party match outcome confirmation, private room archive privacy,
// forfeit handling, revoked-token checks, and server-issued solo sessions.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const configPath = path.join(__dirname, '..', 'firebase-applet-config.json');

const ALLOWED_ACTIONS = new Set([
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

function loadFirebaseConfig() {
  return JSON.parse(fs.readFileSync(configPath, 'utf8'));
}

function calcLevel(xp) {
  return Math.max(1, Math.floor(Math.sqrt(Math.max(0, Number(xp) || 0) / 120)) + 1);
}

function sanitizeString(val, maxLen, fallback = '') {
  if (typeof val !== 'string') return fallback;
  return val.replace(/[\u0000-\u001F\u007F<>]/g, '').trim().slice(0, maxLen);
}

function firstAliasFromAuthName(name) {
  const cleaned = sanitizeString(name, 48, '');
  if (!cleaned) return 'Нейрон';
  const first = cleaned.split(/\s+/)[0] || 'Нейрон';
  return first.slice(0, 16) || 'Нейрон';
}

function sanitizePhotoURL(url) {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim().slice(0, 512);
  return /^https:\/\/[^\s]+$/.test(trimmed) ? trimmed : '';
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

export function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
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

export function createFirestoreStore() {
  const cfg = loadFirebaseConfig();
  const app = getApps().length
    ? getApps()[0]
    : initializeApp({
        credential: applicationDefault(),
        projectId: cfg.projectId,
      });

  const auth = getAuth(app);
  const db = getFirestore(app, cfg.firestoreDatabaseId || 'synapse-wars-db');

  async function verifyIdToken(token) {
    if (!token || typeof token !== 'string') {
      throw httpError(401, 'Требуется вход в аккаунт.');
    }
    try {
      return await auth.verifyIdToken(token, true);
    } catch {
      throw httpError(401, 'Сессия истекла или отозвана. Войдите снова.');
    }
  }

  function makeInitialProfile(uid, rawName, photoURL, now) {
    return {
      uid,
      displayName: firstAliasFromAuthName(rawName),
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

  async function syncProfile(decodedUser) {
    const uid = decodedUser.uid;
    const ref = db.collection('profiles').doc(uid);
    const photo = sanitizePhotoURL(decodedUser.picture || '');
    const now = new Date().toISOString();

    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) {
        const profile = makeInitialProfile(uid, decodedUser.name, photo, now);
        tx.set(ref, profile);
        return profile;
      }
      const existing = snap.data();
      const patch = { updatedAt: now };
      if (!existing.photoURL && photo) patch.photoURL = photo;
      if (existing.soloWins === undefined) patch.soloWins = 0;
      if (existing.soloMatches === undefined) patch.soloMatches = 0;
      if (Object.keys(patch).length > 1) {
        tx.update(ref, patch);
      }
      return { ...existing, ...patch };
    });
  }

  async function updateProfile(uid, input = {}) {
    const ref = db.collection('profiles').doc(uid);
    const now = new Date().toISOString();

    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw httpError(404, 'Профиль не найден.');
      const patch = { updatedAt: now };
      if (input.displayName !== undefined) {
        const name = sanitizeString(input.displayName, 20, '');
        if (name.length < 2) {
          throw httpError(400, 'Никнейм должен содержать от 2 до 20 символов.');
        }
        patch.displayName = name;
      }
      if (input.preferredTeam !== undefined) {
        patch.preferredTeam = clampInt(input.preferredTeam, 0, 3, 0);
      }
      tx.update(ref, patch);
      return { ...snap.data(), ...patch };
    });
  }

  async function getProfileOrFallback(uid, decodedUser) {
    const snap = await db.collection('profiles').doc(uid).get();
    if (snap.exists) return snap.data();
    return syncProfile(decodedUser);
  }

  async function createRoom(decodedUser, input = {}) {
    const profile = await getProfileOrFallback(decodedUser.uid, decodedUser);
    const hostedQ = await db
      .collection('rooms')
      .where('hostUid', '==', decodedUser.uid)
      .limit(15)
      .get();
    const activeWaiting = hostedQ.docs.filter((d) => d.data().status === 'waiting').length;
    if (activeWaiting >= 3) {
      throw httpError(429, 'У вас уже открыто 3 комнаты ожидания. Закройте одну из них.');
    }

    const mode = input.mode === 'coop' ? 'coop' : 'pvp';
    const isPublic = input.isPublic !== false;
    const settings = sanitizeSettings(input.settings || {});
    const maxPlayers =
      mode === 'coop'
        ? clampInt(input.maxPlayers, 2, Math.max(2, 4 - settings.botTeams), 2)
        : clampInt(input.maxPlayers, 2, 4, 2);

    const teamIndex = clampInt(profile.preferredTeam, 0, 3, 0);
    const now = new Date().toISOString();

    let room = null;
    for (let attempt = 0; attempt < 6; attempt++) {
      const code = generateRoomCode();
      const existingQ = await db.collection('rooms').where('code', '==', code).limit(10).get();
      if (existingQ.docs.some((d) => ['waiting', 'active'].includes(d.data().status))) continue;

      const roomRef = db.collection('rooms').doc();
      room = {
        roomId: roomRef.id,
        code,
        hostUid: decodedUser.uid,
        mode,
        status: 'waiting',
        isPublic,
        wasPublic: isPublic,
        isRanked: mode === 'pvp',
        maxPlayers,
        memberIds: [decodedUser.uid],
        seats: [
          {
            uid: decodedUser.uid,
            displayName: sanitizeString(profile.displayName, 20, 'Игрок'),
            photoURL: sanitizePhotoURL(profile.photoURL),
            teamIndex,
            teamName: sanitizeString(profile.displayName, 18, TEAM_DEFAULT_NAMES[teamIndex]),
            ready: true,
            side: mode === 'coop' ? 'coop_players' : `team_${teamIndex}`,
            isBot: false,
            order: 0,
          },
        ],
        settings,
        mapSeed: 0,
        turnSeq: 0,
        turnPhase: 'awaiting_action',
        activeTeamIndex: teamIndex,
        lastSnapshot: null,
        turnStats: emptyTurnStats(),
        pendingOutcome: null,
        winnerSide: '',
        winnerTeamIndex: -1,
        createdAt: now,
        updatedAt: now,
      };
      await roomRef.set(room);
      break;
    }

    if (!room) throw httpError(503, 'Не удалось создать код комнаты, попробуйте ещё раз.');
    return room;
  }

  async function joinRoom(decodedUser, input = {}) {
    const profile = await getProfileOrFallback(decodedUser.uid, decodedUser);
    let roomRef = null;
    let joinedByCode = false;

    if (typeof input.code === 'string' && input.code.trim()) {
      const code = input.code.trim().toUpperCase().replace(/[^A-Z2-9]/g, '').slice(0, 6);
      if (code.length !== 6) throw httpError(400, 'Код комнаты должен состоять из 6 символов.');
      const q = await db.collection('rooms').where('code', '==', code).limit(10).get();
      const matchDoc = q.docs.find((d) => ['waiting', 'active'].includes(d.data().status));
      if (!matchDoc) throw httpError(404, `Комната с кодом ${code} не найдена или уже завершена.`);
      roomRef = matchDoc.ref;
      joinedByCode = true;
    } else if (typeof input.roomId === 'string' && input.roomId.trim()) {
      const validId = assertValidDocId(input.roomId.trim(), 'ID комнаты');
      roomRef = db.collection('rooms').doc(validId);
    } else {
      throw httpError(400, 'Укажите код комнаты.');
    }

    const now = new Date().toISOString();
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists) throw httpError(404, 'Комната не найдена.');
      const room = snap.data();

      if (room.memberIds.includes(decodedUser.uid)) {
        return room;
      }
      if (!joinedByCode && room.isPublic !== true) {
        throw httpError(403, 'Для входа в приватную комнату нужен 6-значный код приглашения.');
      }
      if (room.status !== 'waiting') {
        throw httpError(409, 'Матч в этой комнате уже начался.');
      }
      if (room.seats.length >= room.maxPlayers) {
        throw httpError(409, 'Комната уже заполнена.');
      }

      const teamIndex = pickFreeTeamIndex(room.seats, clampInt(profile.preferredTeam, 0, 3, 0));
      const newSeat = {
        uid: decodedUser.uid,
        displayName: sanitizeString(profile.displayName, 20, 'Игрок'),
        photoURL: sanitizePhotoURL(profile.photoURL),
        teamIndex,
        teamName: sanitizeString(profile.displayName, 18, TEAM_DEFAULT_NAMES[teamIndex]),
        ready: false,
        side: room.mode === 'coop' ? 'coop_players' : `team_${teamIndex}`,
        isBot: false,
        order: room.seats.length,
      };
      const seats = [...room.seats, newSeat];
      const memberIds = Array.from(new Set([...room.memberIds, decodedUser.uid]));
      const patch = { seats, memberIds, updatedAt: now };
      tx.update(roomRef, patch);
      return { ...room, ...patch };
    });
  }

  async function updateReady(uid, roomId, input = {}) {
    const validId = assertValidDocId(roomId, 'ID комнаты');
    const roomRef = db.collection('rooms').doc(validId);
    const now = new Date().toISOString();

    return db.runTransaction(async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists) throw httpError(404, 'Комната не найдена.');
      const room = snap.data();
      if (room.status !== 'waiting') throw httpError(409, 'Нельзя менять готовность после старта.');
      const idx = room.seats.findIndex((s) => s.uid === uid && !s.isBot);
      if (idx < 0) throw httpError(403, 'Вы не состоите в этой комнате.');

      const seats = room.seats.map((s) => ({ ...s }));
      const seat = seats[idx];
      if (typeof input.ready === 'boolean') seat.ready = input.ready;
      if (input.teamIndex !== undefined) {
        const wanted = clampInt(input.teamIndex, 0, 3, seat.teamIndex);
        const takenByOther = seats.some((o, oi) => oi !== idx && o.teamIndex === wanted);
        if (!takenByOther) {
          seat.teamIndex = wanted;
          if (room.mode === 'pvp') seat.side = `team_${wanted}`;
        }
      }
      if (input.teamName !== undefined) {
        const cleaned = sanitizeString(input.teamName, 18, '');
        if (cleaned.length >= 2) seat.teamName = cleaned;
      }

      const patch = { seats, updatedAt: now };
      tx.update(roomRef, patch);
      return { ...room, ...patch };
    });
  }

  function finalizeMatchInTx(tx, roomRef, room, finalWinnerSide, stats, lastSnapshot, now, isForfeit = false) {
    const humanSeats = room.seats.filter((s) => !s.isBot);
    const winnerSeat = room.seats.find((s) => s.side === finalWinnerSide);
    const winnerTeamIndex =
      room.mode === 'pvp' && winnerSeat ? winnerSeat.teamIndex : -1;
    const winnerName =
      finalWinnerSide === 'draw'
        ? 'Ничья'
        : finalWinnerSide === 'coop_players'
          ? 'Команда игроков'
          : finalWinnerSide === 'coop_bots'
            ? 'Нейро-Боты'
            : sanitizeString(winnerSeat?.teamName || winnerSeat?.displayName || 'Победитель', 48);

    const damageByTeam = stats?.damageByTeam || {};
    const shotsByTeam = stats?.shotsByTeam || {};
    const hitsByTeam = stats?.hitsByTeam || {};
    const weaponsByTeam = stats?.weaponsByTeam || {};
    const compactTurns = Array.isArray(stats?.compactTurns) ? stats.compactTurns.slice(0, 150) : [];

    const participants = room.seats.map((s) => ({
      uid: s.uid,
      displayName: s.displayName,
      teamIndex: s.teamIndex,
      teamName: s.teamName,
      side: s.side,
      isBot: !!s.isBot,
      won: finalWinnerSide !== 'draw' && s.side === finalWinnerSide,
      damage: clampInt(damageByTeam[s.teamIndex] || 0, 0, 2000, 0),
    }));

    const matchRef = db.collection('matches').doc();
    const matchDoc = {
      matchId: matchRef.id,
      roomId: room.roomId,
      mode: room.mode,
      mapType: room.settings?.mapType || 'cortex',
      mapSeed: room.mapSeed || 0,
      participantIds: room.memberIds,
      participants,
      winnerSide: finalWinnerSide,
      winnerName: isForfeit ? `${winnerName} (неявка)` : winnerName,
      turnsPlayed: clampInt(room.turnSeq, 0, MAX_TURNS, compactTurns.length),
      turnSummary: compactTurns.slice(0, 120),
      isPublic: Boolean(room.wasPublic),
      createdAt: now,
    };
    tx.set(matchRef, matchDoc);

    const patch = {
      status: 'completed',
      isPublic: false,
      lastSnapshot: lastSnapshot || room.lastSnapshot || null,
      turnStats: stats || room.turnStats || emptyTurnStats(),
      pendingOutcome: null,
      winnerSide: finalWinnerSide,
      winnerTeamIndex,
      matchId: matchRef.id,
      updatedAt: now,
    };
    tx.update(roomRef, patch);
    return { patch, matchDoc, humanSeats, damageByTeam, shotsByTeam, hitsByTeam, weaponsByTeam, winnerTeamIndex };
  }

  async function leaveRoom(uid, roomId) {
    const validId = assertValidDocId(roomId, 'ID комнаты');
    const roomRef = db.collection('rooms').doc(validId);
    const now = new Date().toISOString();

    return db.runTransaction(async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists) return { ok: true, deleted: true };
      const room = snap.data();

      // Never mutate completed rooms or wipe match history!
      if (room.status === 'completed') {
        return { ok: true, alreadyCompleted: true };
      }
      if (!room.memberIds.includes(uid)) return { ok: true };

      const remainingSeats = room.seats.filter((s) => s.uid !== uid || s.isBot);
      const remainingHumans = remainingSeats.filter((s) => !s.isBot);

      if (room.status === 'waiting') {
        if (remainingHumans.length === 0) {
          tx.update(roomRef, {
            status: 'completed',
            isPublic: false,
            winnerSide: 'abandoned',
            updatedAt: now,
          });
          return { ok: true, closed: true };
        }
        const newHost = remainingHumans.some((s) => s.uid === room.hostUid)
          ? room.hostUid
          : remainingHumans[0].uid;
        tx.update(roomRef, {
          hostUid: newHost,
          seats: remainingSeats,
          memberIds: remainingHumans.map((s) => s.uid),
          updatedAt: now,
        });
        return { ok: true };
      }

      // Active match forfeit (preserve memberIds/seats so match logs stay readable!)
      if (room.mode === 'pvp' && remainingHumans.length === 1) {
        const winnerSeat = remainingHumans[0];
        const humanSeats = room.seats.filter((s) => !s.isBot);
        const profileRefs = humanSeats.map((s) => db.collection('profiles').doc(s.uid));
        const profileSnaps = await Promise.all(profileRefs.map((r) => tx.get(r)));

        const fin = finalizeMatchInTx(
          tx,
          roomRef,
          room,
          winnerSeat.side,
          room.turnStats || emptyTurnStats(),
          room.lastSnapshot,
          now,
          true
        );

        // Award ranked win/loss only if at least 2 turns were played
        if (room.turnSeq >= 2) {
          humanSeats.forEach((seat, idx) => {
            const pSnap = profileSnaps[idx];
            const base = pSnap.exists
              ? pSnap.data()
              : makeInitialProfile(seat.uid, seat.displayName, seat.photoURL, now);
            const won = seat.uid === winnerSeat.uid;
            const xpGain = won ? 55 : 10;
            const newXp = (Number(base.xp) || 0) + xpGain;
            tx.set(
              profileRefs[idx],
              {
                ...base,
                xp: newXp,
                level: calcLevel(newXp),
                wins: (Number(base.wins) || 0) + (won ? 1 : 0),
                losses: (Number(base.losses) || 0) + (won ? 0 : 1),
                matchesPlayed: (Number(base.matchesPlayed) || 0) + 1,
                updatedAt: now,
              },
              { merge: true }
            );
          });
        }
        return { ok: true, forfeit: true, matchId: fin.matchDoc.matchId };
      }

      if (remainingHumans.length === 0) {
        tx.update(roomRef, {
          status: 'completed',
          isPublic: false,
          winnerSide: 'abandoned',
          updatedAt: now,
        });
        return { ok: true, closed: true };
      }

      return { ok: true };
    });
  }

  async function startRoom(uid, roomId) {
    const validId = assertValidDocId(roomId, 'ID комнаты');
    const roomRef = db.collection('rooms').doc(validId);
    const now = new Date().toISOString();

    return db.runTransaction(async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists) throw httpError(404, 'Комната не найдена.');
      const room = snap.data();
      if (room.hostUid !== uid) throw httpError(403, 'Только создатель комнаты может начать бой.');
      if (room.status !== 'waiting') throw httpError(409, 'Матч уже запущен или завершён.');

      const humanSeats = room.seats.filter((s) => !s.isBot);
      if (room.mode === 'pvp' && humanSeats.length < 2) {
        throw httpError(400, 'Для PvP нужно минимум 2 игрока в комнате.');
      }

      const finalSeats = humanSeats.map((s, i) => ({
        ...s,
        side: room.mode === 'coop' ? 'coop_players' : `team_${s.teamIndex}`,
        ready: true,
        order: i,
      }));

      if (room.mode === 'coop') {
        const botCount = clampInt(room.settings?.botTeams, 1, Math.max(1, 4 - finalSeats.length), 1);
        for (let b = 0; b < botCount; b++) {
          const botTeamIdx = pickFreeTeamIndex(finalSeats, (b + 1) % 4);
          finalSeats.push({
            uid: `bot_${b + 1}`,
            displayName: `Нейро-Бот ${b + 1}`,
            photoURL: '',
            teamIndex: botTeamIdx,
            teamName: `Бот-${TEAM_DEFAULT_NAMES[botTeamIdx]}`,
            ready: true,
            side: 'coop_bots',
            isBot: true,
            order: finalSeats.length,
          });
        }
      }

      const mapSeed = crypto.randomInt(1000, 2147483000);
      const patch = {
        status: 'active',
        isPublic: false,
        isRanked: room.mode === 'pvp' || humanSeats.length >= 2,
        seats: finalSeats,
        mapSeed,
        turnSeq: 0,
        turnPhase: 'awaiting_action',
        turnStats: emptyTurnStats(),
        pendingOutcome: null,
        activeTeamIndex: finalSeats[0].teamIndex,
        lastSnapshot: null,
        updatedAt: now,
      };
      tx.update(roomRef, patch);
      return { ...room, ...patch };
    });
  }

  async function submitTurnAction(uid, roomId, input = {}) {
    const validId = assertValidDocId(roomId, 'ID комнаты');
    const roomRef = db.collection('rooms').doc(validId);
    const now = new Date().toISOString();

    if (!Number.isInteger(input.expectedTurnSeq)) {
      throw httpError(400, 'Требуется целочисленный expectedTurnSeq.');
    }

    const weaponId = ALLOWED_ACTIONS.has(input.weaponId) ? input.weaponId : 'bazooka';
    const aimAngle = clampNum(input.aimAngle, -Math.PI * 2, Math.PI * 2, -0.5);
    const extraShotAngle =
      Number.isFinite(Number(input.extraShotAngle)) && input.extraShotAngle !== null
        ? clampNum(input.extraShotAngle, -Math.PI * 2, Math.PI * 2, aimAngle)
        : null;
    const power = clampNum(input.power, 0, 1, 0.5);
    const fuse = clampInt(input.fuse, 1, 5, 3);
    const targetPos = sanitizePoint(input.targetPos);
    const startPos = sanitizePoint(input.startPos);
    const overdrive = !!input.overdrive;
    const neuronId = sanitizeString(input.neuronId, 64, '');
    const turnNumber = clampInt(input.turnNumber, 1, MAX_TURNS, 1);
    const portalUsed = !!input.portalUsed;

    return db.runTransaction(async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists) throw httpError(404, 'Комната не найдена.');
      const room = snap.data();
      if (room.status !== 'active') throw httpError(409, 'Матч не активен.');
      if (!room.memberIds.includes(uid)) throw httpError(403, 'Нет доступа к комнате.');
      if (room.turnSeq >= MAX_TURNS) throw httpError(409, 'Достигнут лимит ходов матча.');
      if (input.expectedTurnSeq !== room.turnSeq) {
        throw httpError(409, 'Состояние хода устарело. Обновите синхронизацию.');
      }
      if ((room.turnPhase || 'awaiting_action') !== 'awaiting_action') {
        throw httpError(409, 'Действие для этого хода уже отправлено.');
      }

      const activeSeat = room.seats.find((s) => s.teamIndex === room.activeTeamIndex);
      if (!activeSeat) throw httpError(409, 'Активная команда не найдена.');

      const isAllowedActor = activeSeat.isBot ? room.hostUid === uid : activeSeat.uid === uid;
      if (!isAllowedActor) {
        throw httpError(403, 'Сейчас ход другого игрока.');
      }

      const newSeq = room.turnSeq + 1;
      const turnDoc = {
        turnSeq: newSeq,
        roomId: room.roomId,
        turnNumber,
        actorUid: activeSeat.isBot ? 'bot' : uid,
        teamIndex: activeSeat.teamIndex,
        neuronId,
        isBotTurn: Boolean(activeSeat.isBot),
        startPos,
        weaponId,
        aimAngle,
        extraShotAngle,
        power,
        fuse,
        targetPos,
        overdrive,
        damageDealt: 0,
        kills: 0,
        portalUsed,
        createdAt: now,
      };

      const turnRef = roomRef.collection('turns').doc(String(newSeq));
      tx.set(turnRef, turnDoc);
      tx.update(roomRef, {
        turnSeq: newSeq,
        turnPhase: 'awaiting_settle',
        lastActionWeapon: weaponId,
        lastActionTeamIndex: activeSeat.teamIndex,
        lastActionPortal: portalUsed,
        updatedAt: now,
      });
      return { turn: turnDoc, turnSeq: newSeq };
    });
  }

  function applyProfileAwardsInTx(tx, profileRefs, profileSnaps, humanSeats, room, fin, finalWinnerSide, now) {
    humanSeats.forEach((seat, idx) => {
      const pSnap = profileSnaps[idx];
      const base = pSnap.exists
        ? pSnap.data()
        : makeInitialProfile(seat.uid, seat.displayName, seat.photoURL, now);
      const won = finalWinnerSide !== 'draw' && seat.side === finalWinnerSide;
      const dmg = clampInt(fin.damageByTeam[seat.teamIndex] || 0, 0, 2000, 0);
      const shots = clampInt(fin.shotsByTeam[seat.teamIndex] || 0, 0, MAX_TURNS, 0);
      const hits = clampInt(fin.hitsByTeam[seat.teamIndex] || 0, 0, MAX_TURNS, 0);

      const wCounts = { ...(base.weaponCounts || {}) };
      const used = fin.weaponsByTeam[seat.teamIndex] || {};
      for (const [wId, cnt] of Object.entries(used)) {
        wCounts[wId] = (Number(wCounts[wId]) || 0) + cnt;
      }

      if (room.isRanked === false) {
        // 1-human Co-op practice: capped daily XP, does NOT inflate ranked wins/coopWins
        const rawPracticeXp = Math.min(40, (won ? 35 : 15) + Math.floor(dmg * 0.08));
        const capped = applyPracticeXpCap(base, rawPracticeXp);
        const newXp = (Number(base.xp) || 0) + capped.gain;
        tx.set(
          profileRefs[idx],
          {
            ...base,
            xp: newXp,
            level: calcLevel(newXp),
            soloWins: (Number(base.soloWins) || 0) + (won ? 1 : 0),
            soloMatches: (Number(base.soloMatches) || 0) + 1,
            soloXpDate: capped.soloXpDate,
            soloXpToday: capped.soloXpToday,
            totalDamage: (Number(base.totalDamage) || 0) + dmg,
            shotsFired: (Number(base.shotsFired) || 0) + shots,
            shotsHit: (Number(base.shotsHit) || 0) + hits,
            weaponCounts: wCounts,
            updatedAt: now,
          },
          { merge: true }
        );
        return;
      }

      const xpGain = Math.min(
        300,
        (won ? 100 : 35) + Math.floor(dmg * 0.25) + (room.mode === 'coop' && won ? 25 : 0)
      );
      const newXp = (Number(base.xp) || 0) + xpGain;

      tx.set(
        profileRefs[idx],
        {
          ...base,
          xp: newXp,
          level: calcLevel(newXp),
          wins: (Number(base.wins) || 0) + (won ? 1 : 0),
          losses: (Number(base.losses) || 0) + (!won && finalWinnerSide !== 'draw' ? 1 : 0),
          coopWins: (Number(base.coopWins) || 0) + (won && room.mode === 'coop' ? 1 : 0),
          matchesPlayed: (Number(base.matchesPlayed) || 0) + 1,
          totalDamage: (Number(base.totalDamage) || 0) + dmg,
          shotsFired: (Number(base.shotsFired) || 0) + shots,
          shotsHit: (Number(base.shotsHit) || 0) + hits,
          weaponCounts: wCounts,
          updatedAt: now,
        },
        { merge: true }
      );
    });
  }

  async function settleTurn(uid, roomId, input = {}) {
    const validId = assertValidDocId(roomId, 'ID комнаты');
    const roomRef = db.collection('rooms').doc(validId);
    const now = new Date().toISOString();

    if (!Number.isInteger(input.expectedTurnSeq)) {
      throw httpError(400, 'Требуется целочисленный expectedTurnSeq.');
    }

    return db.runTransaction(async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists) throw httpError(404, 'Комната не найдена.');
      const room = snap.data();
      if (!room.memberIds.includes(uid)) throw httpError(403, 'Нет доступа к комнате.');
      if (room.status !== 'active') {
        return { room, alreadyCompleted: true };
      }
      if (input.expectedTurnSeq !== room.turnSeq) {
        throw httpError(409, 'Состояние хода устарело.');
      }

      const humanSeats = room.seats.filter((s) => !s.isBot);

      // Two-party outcome confirmation path
      if (input.confirmOutcome === true) {
        if (!room.pendingOutcome) {
          throw httpError(409, 'Нет ожидающего подтверждения результата матча.');
        }
        if (uid === room.pendingOutcome.proposedByUid) {
          throw httpError(403, 'Ожидается подтверждение соперника.');
        }
        const confirmedSide = sanitizeString(input.winnerSide, 32, '');
        if (confirmedSide !== room.pendingOutcome.winnerSide) {
          throw httpError(409, 'Указанный результат не совпадает с предложенным.');
        }
        const profileRefs = humanSeats.map((s) => db.collection('profiles').doc(s.uid));
        const profileSnaps = await Promise.all(profileRefs.map((r) => tx.get(r)));
        const fin = finalizeMatchInTx(
          tx,
          roomRef,
          room,
          room.pendingOutcome.winnerSide,
          room.turnStats || emptyTurnStats(),
          room.lastSnapshot,
          now
        );
        applyProfileAwardsInTx(tx, profileRefs, profileSnaps, humanSeats, room, fin, room.pendingOutcome.winnerSide, now);
        return { room: { ...room, ...fin.patch }, match: fin.matchDoc };
      }

      // Normal turn settle: strictly only the active controller may settle!
      const activeSeat = room.seats.find((s) => s.teamIndex === room.activeTeamIndex);
      if (!activeSeat) throw httpError(409, 'Активная команда не найдена.');
      const canSettle = activeSeat.isBot ? room.hostUid === uid : activeSeat.uid === uid;
      if (!canSettle) {
        throw httpError(403, 'Только активный игрок может завершить свой ход.');
      }
      if ((room.turnPhase || 'awaiting_action') !== 'awaiting_settle') {
        throw httpError(409, 'Сначала отправьте действие хода.');
      }

      const startHp = Number(room.settings?.startingHp) || 100;
      const prevMap = new Map();
      if (room.lastSnapshot && Array.isArray(room.lastSnapshot.neurons)) {
        for (const pn of room.lastSnapshot.neurons) {
          if (pn && typeof pn === 'object' && pn.id) prevMap.set(pn.id, pn);
        }
      }

      const rawNeurons = Array.isArray(input.neurons)
        ? input.neurons.filter((n) => n && typeof n === 'object').slice(0, 24)
        : [];
      const neuronsSnap = rawNeurons.map((n) => {
        const id = sanitizeString(n.id, 64, '');
        const prev = prevMap.get(id);
        const wasAlive = prev ? Boolean(prev.alive) : true;
        const maxAllowedHp = prev ? Math.min(startHp, Number(prev.hp) || 0) : startHp;
        const clampedHp = wasAlive ? clampInt(n.hp, 0, Math.max(0, maxAllowedHp), 0) : 0;
        const alive = wasAlive && Boolean(n.alive) && clampedHp > 0;
        return {
          id,
          x: Math.round(clampNum(n.x, -100, 2200, 0)),
          y: Math.round(clampNum(n.y, -200, 1400, 0)),
          hp: alive ? clampedHp : 0,
          alive,
        };
      });

      // Compute damage & kills strictly from validated enemy HP deltas!
      let computedDamage = 0;
      let computedKills = 0;
      const aliveSides = new Set();
      for (const sn of neuronsSnap) {
        const m = /^on_(\d+)_/.exec(sn.id);
        const seatIdx = m ? parseInt(m[1], 10) : -1;
        const seat = seatIdx >= 0 ? room.seats[seatIdx] : null;
        if (sn.alive && seat) aliveSides.add(seat.side);

        if (seat && seat.side !== activeSeat.side) {
          const prev = prevMap.get(sn.id);
          const prevHp = prev ? Number(prev.hp) || 0 : startHp;
          const prevAlive = prev ? Boolean(prev.alive) : true;
          if (prevHp > sn.hp) computedDamage += prevHp - sn.hp;
          if (prevAlive && !sn.alive) computedKills += 1;
        }
      }
      computedDamage = clampInt(computedDamage, 0, 300, 0);
      computedKills = clampInt(computedKills, 0, 12, 0);

      // Accumulate stats transactionally on the room document
      const prevStats = room.turnStats || emptyTurnStats();
      const weaponUsed = ALLOWED_ACTIONS.has(room.lastActionWeapon) ? room.lastActionWeapon : 'timeout';
      const tKey = String(activeSeat.teamIndex);
      const nextStats = {
        damageByTeam: {
          ...prevStats.damageByTeam,
          [tKey]: (Number(prevStats.damageByTeam?.[tKey]) || 0) + computedDamage,
        },
        shotsByTeam: {
          ...prevStats.shotsByTeam,
          [tKey]: (Number(prevStats.shotsByTeam?.[tKey]) || 0) + (weaponUsed !== 'timeout' ? 1 : 0),
        },
        hitsByTeam: {
          ...prevStats.hitsByTeam,
          [tKey]: (Number(prevStats.hitsByTeam?.[tKey]) || 0) + (computedDamage > 0 ? 1 : 0),
        },
        weaponsByTeam: {
          ...prevStats.weaponsByTeam,
          [tKey]: {
            ...(prevStats.weaponsByTeam?.[tKey] || {}),
            ...(weaponUsed !== 'timeout'
              ? { [weaponUsed]: (Number(prevStats.weaponsByTeam?.[tKey]?.[weaponUsed]) || 0) + 1 }
              : {}),
          },
        },
        compactTurns: [
          ...(Array.isArray(prevStats.compactTurns) ? prevStats.compactTurns.slice(0, 149) : []),
          {
            s: room.turnSeq,
            t: activeSeat.teamIndex,
            w: weaponUsed,
            d: computedDamage,
            k: computedKills,
            p: room.lastActionPortal ? 1 : 0,
          },
        ],
      };

      const nextTeamIndex = room.seats.some((s) => s.teamIndex === clampInt(input.nextTeamIndex, 0, 3, 0))
        ? clampInt(input.nextTeamIndex, 0, 3, 0)
        : room.activeTeamIndex;

      const lastSnapshot = {
        neurons: neuronsSnap,
        waterLevel: Math.round(clampNum(input.waterLevel, 200, 1200, 942)),
        wind: Math.round(clampNum(input.wind, -260, 260, 0)),
        activeTeamIndex: nextTeamIndex,
        turnNumber: clampInt(input.turnNumber, 1, MAX_TURNS, 1),
        turnSeq: room.turnSeq,
      };

      const matchEnded = Boolean(input.matchEnded);
      if (!matchEnded) {
        const patch = {
          activeTeamIndex: nextTeamIndex,
          turnPhase: 'awaiting_action',
          lastSnapshot,
          turnStats: nextStats,
          pendingOutcome: null,
          updatedAt: now,
        };
        tx.update(roomRef, patch);
        return { room: { ...room, ...patch } };
      }

      // Validate end-of-match claims against room sides & neuron snapshot
      const allowedSides = new Set([...room.seats.map((s) => s.side), 'draw']);
      const requestedSide = sanitizeString(input.winnerSide, 32, '');
      const derivedSide = aliveSides.size === 1 ? [...aliveSides][0] : aliveSides.size === 0 ? 'draw' : '';
      const finalWinnerSide = derivedSide || (allowedSides.has(requestedSide) ? requestedSide : '');
      if (aliveSides.size > 1 || !finalWinnerSide || !allowedSides.has(finalWinnerSide)) {
        throw httpError(400, 'Невозможно завершить матч: на поле остаются живые соперники.');
      }

      const winnerSeat = room.seats.find((s) => s.side === finalWinnerSide);
      const derivedWinTeamIdx = room.mode === 'pvp' && winnerSeat ? winnerSeat.teamIndex : -1;

      const callerSeat = room.seats.find((s) => s.uid === uid && !s.isBot);
      const isSelfLoss = Boolean(callerSeat && finalWinnerSide !== 'draw' && callerSeat.side !== finalWinnerSide);

      // Two-party confirmation required when 2+ humans play and caller is NOT conceding a loss
      if (humanSeats.length >= 2 && !isSelfLoss) {
        const pendingOutcome = {
          winnerSide: finalWinnerSide,
          winnerTeamIndex: derivedWinTeamIdx,
          proposedByUid: uid,
          confirmedBy: [uid],
          proposedAt: now,
        };
        const patch = {
          lastSnapshot,
          turnStats: nextStats,
          pendingOutcome,
          updatedAt: now,
        };
        tx.update(roomRef, patch);
        return { room: { ...room, ...patch }, awaitingConfirmation: true };
      }

      // Self-resignation or 1-human unranked Co-op practice: finalize immediately
      const profileRefs = humanSeats.map((s) => db.collection('profiles').doc(s.uid));
      const profileSnaps = await Promise.all(profileRefs.map((r) => tx.get(r)));
      const fin = finalizeMatchInTx(tx, roomRef, room, finalWinnerSide, nextStats, lastSnapshot, now);
      applyProfileAwardsInTx(tx, profileRefs, profileSnaps, humanSeats, room, fin, finalWinnerSide, now);
      return { room: { ...room, ...fin.patch }, match: fin.matchDoc };
    });
  }

  async function startSoloSession(decodedUser, input = {}) {
    const uid = decodedUser.uid;
    const mapType = ALLOWED_MAPS.has(input.mapType) ? input.mapType : 'cortex';
    const botDifficulty = ALLOWED_DIFFS.has(input.botDifficulty) ? input.botDifficulty : 'tactician';
    const mapSeed = clampInt(input.mapSeed, 0, 2147483647, 0);
    const ref = db.collection('soloSessions').doc();
    await ref.set({
      sessionId: ref.id,
      uid,
      mapType,
      botDifficulty,
      mapSeed,
      startedAtMs: Date.now(),
      consumed: false,
    });
    return { sessionId: ref.id };
  }

  async function recordSoloMatch(decodedUser, input = {}) {
    const uid = decodedUser.uid;
    const sessionId = assertValidDocId(input.sessionId, 'ID сессии');
    const sessionRef = db.collection('soloSessions').doc(sessionId);
    const profileRef = db.collection('profiles').doc(uid);
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();

    const won = !!input.won;
    const isDraw = !!input.isDraw;
    const mapType = ALLOWED_MAPS.has(input.mapType) ? input.mapType : 'cortex';
    const mapSeed = clampInt(input.mapSeed, 0, 2147483647, 0);
    const botDifficulty = ALLOWED_DIFFS.has(input.botDifficulty) ? input.botDifficulty : 'tactician';
    const turnsPlayed = clampInt(input.turnsPlayed, 1, 300, 1);
    const damageDealt = clampInt(input.damageDealt, 0, 1500, 0);
    const shotsFired = clampInt(input.shotsFired, 0, 150, 0);
    const shotsHit = clampInt(input.shotsHit, 0, shotsFired, 0);

    if (turnsPlayed < 2) {
      throw httpError(400, 'Слишком короткий матч для сохранения.');
    }

    const turnSummary = Array.isArray(input.turnSummary)
      ? input.turnSummary
          .filter((t) => t && typeof t === 'object')
          .slice(0, 80)
          .map((t, i) => ({
            s: clampInt(t.s, 1, 999, i + 1),
            t: clampInt(t.t, 0, 3, 0),
            w: ALLOWED_ACTIONS.has(t.w) ? t.w : 'bazooka',
            d: clampInt(t.d, 0, 300, 0),
            k: clampInt(t.k, 0, 6, 0),
            p: t.p ? 1 : 0,
          }))
      : [];

    const usedWeapons = {};
    if (input.weaponCounts && typeof input.weaponCounts === 'object') {
      for (const [k, v] of Object.entries(input.weaponCounts)) {
        if (ALLOWED_ACTIONS.has(k) && k !== 'timeout') {
          usedWeapons[k] = clampInt(v, 0, 40, 0);
        }
      }
    }

    return db.runTransaction(async (tx) => {
      const [sSnap, pSnap] = await Promise.all([tx.get(sessionRef), tx.get(profileRef)]);
      if (!sSnap.exists) throw httpError(404, 'Игровая сессия не найдена.');
      const sess = sSnap.data();
      if (sess.uid !== uid) throw httpError(403, 'Чужая игровая сессия.');
      if (sess.consumed) throw httpError(409, 'Этот матч уже сохранён.');
      if (nowMs - (Number(sess.startedAtMs) || 0) < 15000) {
        throw httpError(400, 'Матч завершён слишком быстро для начисления опыта.');
      }

      const base = pSnap.exists
        ? pSnap.data()
        : makeInitialProfile(uid, decodedUser.name || 'Игрок', decodedUser.picture || '', now);

      const cooldownOk = nowMs - (Number(base.lastSoloAtMs) || 0) >= 60000;
      const rawPracticeXp = cooldownOk ? (won ? 45 : 15) : 0;
      const capped = applyPracticeXpCap(base, rawPracticeXp);
      const newXp = (Number(base.xp) || 0) + capped.gain;

      const wCounts = { ...(base.weaponCounts || {}) };
      for (const [k, v] of Object.entries(usedWeapons)) {
        wCounts[k] = (Number(wCounts[k]) || 0) + v;
      }

      // Solo results tracked separately so they never inflate ranked PvP wins/losses!
      const updatedProfile = {
        ...base,
        xp: newXp,
        level: calcLevel(newXp),
        soloWins: (Number(base.soloWins) || 0) + (won ? 1 : 0),
        soloMatches: (Number(base.soloMatches) || 0) + 1,
        soloXpDate: capped.soloXpDate,
        soloXpToday: capped.soloXpToday,
        lastSoloAtMs: nowMs,
        totalDamage: (Number(base.totalDamage) || 0) + damageDealt,
        shotsFired: (Number(base.shotsFired) || 0) + shotsFired,
        shotsHit: (Number(base.shotsHit) || 0) + shotsHit,
        weaponCounts: wCounts,
        updatedAt: now,
      };

      const matchRef = db.collection('matches').doc();
      const matchDoc = {
        matchId: matchRef.id,
        roomId: '',
        mode: 'solo',
        mapType,
        mapSeed,
        participantIds: [uid],
        participants: [
          {
            uid,
            displayName: base.displayName,
            teamIndex: 0,
            teamName: sanitizeString(input.playerTeamName, 18, base.displayName),
            side: 'player',
            isBot: false,
            won,
            damage: damageDealt,
          },
          {
            uid: 'bot_ai',
            displayName: `Боты (${botDifficulty})`,
            teamIndex: 1,
            teamName: 'Нейро-Боты',
            side: 'bots',
            isBot: true,
            won: !won && !isDraw,
            damage: 0,
          },
        ],
        winnerSide: isDraw ? 'draw' : won ? 'player' : 'bots',
        winnerName: isDraw ? 'Ничья' : won ? base.displayName : 'Нейро-Боты',
        turnsPlayed,
        turnSummary,
        isPublic: false,
        createdAt: now,
      };

      tx.update(sessionRef, { consumed: true, matchId: matchRef.id, finishedAtMs: nowMs });
      tx.set(profileRef, updatedProfile, { merge: true });
      tx.set(matchRef, matchDoc);
      return { profile: updatedProfile, match: matchDoc, xpGain: capped.gain };
    });
  }

  return {
    config: { projectId: cfg.projectId, databaseId: cfg.firestoreDatabaseId || 'synapse-wars-db' },
    verifyIdToken,
    syncProfile,
    updateProfile,
    createRoom,
    joinRoom,
    updateReady,
    leaveRoom,
    startRoom,
    submitTurnAction,
    settleTurn,
    startSoloSession,
    recordSoloMatch,
    FieldValue,
  };
}
