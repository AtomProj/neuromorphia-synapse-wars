// ============================================================================
// NEUROMORPHIA: NEURONS — Russian VPS Authentication Service (Email + MAX)
// Supports:
//   1. Email + Password (scrypt, works immediately with zero external deps)
//   2. Email 6-digit OTP code via SMTP (Yandex/Mail.ru/Beget/Timeweb/Postfix)
//   3. MAX Messenger Bot Deeplink + Webhook / Long Polling (platform-api2.max.ru)
//   4. MAX Mini App WebApp initData HMAC-SHA256 validation (dev.max.ru)
// Session cookies use HMAC-SHA256 signed payload (v1.<b64>.<sig>) so Python
// FastAPI Neuromorphia can verify the exact same cookie with SESSION_SECRET!
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { httpError, sanitizeString } from './sqlStore.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SESSION_TTL_SEC = 30 * 24 * 60 * 60; // 30 days
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const OTP_RESEND_COOLDOWN_MS = 45 * 1000;
const MAX_CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const SHORT_CODE_ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function resolveSessionSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) {
    return process.env.SESSION_SECRET;
  }
  const secretPath = path.join(process.cwd(), 'data', '.session_secret');
  try {
    if (fs.existsSync(secretPath)) {
      const saved = fs.readFileSync(secretPath, 'utf8').trim();
      if (saved.length >= 32) return saved;
    }
    fs.mkdirSync(path.dirname(secretPath), { recursive: true });
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretPath, generated, { mode: 0o600 });
    console.warn(
      '[AUTH] SESSION_SECRET не задан в .env — сгенерирован локальный ключ в data/.session_secret. Для продакшна на motomov.ru задайте SESSION_SECRET в .env!'
    );
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hex] = parts;
  try {
    const expected = Buffer.from(hex, 'hex');
    const actual = crypto.scryptSync(String(password), salt, expected.length, { N: 16384, r: 8, p: 1 });
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function parseCookies(headerVal) {
  const out = {};
  if (!headerVal || typeof headerVal !== 'string') return out;
  for (const part of headerVal.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

function randomShortCode(len = 6) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += SHORT_CODE_ALPHA[bytes[i] % SHORT_CODE_ALPHA.length];
  }
  return out;
}

/**
 * Validates MAX Mini App initData using the official HMAC-SHA256 spec
 * documented at https://dev.max.ru/docs/webapps/validation/
 */
export function verifyMaxWebAppInitData(rawInitData, botToken, maxAgeSec = 86_400) {
  if (!botToken) throw httpError(503, 'MAX бот не настроен на сервере (MAX_BOT_TOKEN).');
  if (!rawInitData || typeof rawInitData !== 'string') {
    throw httpError(400, 'Отсутствуют данные MAX WebApp (initData).');
  }

  let dataStr = rawInitData.trim();
  if (dataStr.startsWith('#')) dataStr = dataStr.slice(1);
  // Handle full fragment like "WebAppData=user%3D...%26hash%3D..."
  const outer = new URLSearchParams(dataStr);
  if (outer.has('WebAppData')) {
    dataStr = outer.get('WebAppData') || '';
  }

  const params = new URLSearchParams(dataStr);
  const receivedHash = params.get('hash');
  if (!receivedHash || !/^[0-9a-f]{64}$/i.test(receivedHash)) {
    throw httpError(401, 'Некорректная подпись MAX WebApp.');
  }

  const entries = [];
  for (const [k, v] of params.entries()) {
    if (k === 'hash') continue;
    entries.push([k, v]);
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const launchParams = entries.map(([k, v]) => `${k}=${v}`).join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const computedHex = crypto.createHmac('sha256', secretKey).update(launchParams).digest('hex');

  const expectedBuf = Buffer.from(computedHex, 'hex');
  const receivedBuf = Buffer.from(receivedHash.toLowerCase(), 'hex');
  if (expectedBuf.length !== receivedBuf.length || !crypto.timingSafeEqual(expectedBuf, receivedBuf)) {
    throw httpError(401, 'Проверка подписи MAX WebApp не пройдена.');
  }

  const authDate = Number(params.get('auth_date') || 0);
  if (authDate > 0 && Math.abs(Math.floor(Date.now() / 1000) - authDate) > maxAgeSec) {
    throw httpError(401, 'Сессия MAX WebApp устарела. Переоткройте мини-приложение.');
  }

  let userObj = null;
  const userJson = params.get('user');
  if (userJson) {
    try {
      userObj = JSON.parse(userJson);
    } catch {
      throw httpError(400, 'Не удалось прочитать профиль пользователя MAX.');
    }
  }
  if (!userObj || (userObj.id == null && userObj.user_id == null)) {
    throw httpError(400, 'В данных MAX WebApp отсутствует пользователь.');
  }

  return {
    maxUserId: String(userObj.id ?? userObj.user_id),
    username: sanitizeString(userObj.username || '', 64),
    firstName: sanitizeString(userObj.first_name || '', 48),
    lastName: sanitizeString(userObj.last_name || '', 48),
    photoURL: typeof (userObj.photo_url || userObj.avatar_url) === 'string'
      ? (userObj.photo_url || userObj.avatar_url)
      : '',
  };
}

export function createAuthService(store) {
  const sessionSecret = resolveSessionSecret();
  const cookieName = process.env.SESSION_COOKIE_NAME || 'neuromorphia_session';
  const publicUrl = (process.env.PUBLIC_URL || 'https://motomov.ru').replace(/\/+$/, '');

  // SMTP configuration (Yandex / Mail.ru / Selectel / Beget / Timeweb / local Postfix)
  const smtpHost = (process.env.SMTP_HOST || '').trim();
  const smtpPort = Number(process.env.SMTP_PORT || 465);
  const smtpSecure = process.env.SMTP_SECURE !== undefined ? process.env.SMTP_SECURE === 'true' : smtpPort === 465;
  const smtpUser = (process.env.SMTP_USER || '').trim();
  const smtpPass = process.env.SMTP_PASS || '';
  const smtpFrom = (process.env.SMTP_FROM || (smtpUser ? `NEURONS <${smtpUser}>` : 'NEURONS <noreply@motomov.ru>')).trim();
  const devLogOtp = process.env.DEV_LOG_OTP === 'true';

  let mailer = null;
  if (smtpHost) {
    mailer = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: smtpSecure,
      auth: smtpUser ? { user: smtpUser, pass: smtpPass } : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
    });
  }

  // MAX Messenger Bot API configuration (https://dev.max.ru/docs-api/)
  const maxBotToken = (process.env.MAX_BOT_TOKEN || '').trim();
  const maxBotUsername = (process.env.MAX_BOT_USERNAME || '').trim().replace(/^@/, '');
  const maxWebhookSecret = (process.env.MAX_WEBHOOK_SECRET || '').trim();
  const maxApiBase = (process.env.MAX_API_BASE || 'https://platform-api2.max.ru').replace(/\/+$/, '');

  function getPublicConfig() {
    return {
      appName: 'NEURONS',
      domain: publicUrl,
      authMode: 'vps',
      providers: {
        emailPassword: true,
        emailOtp: Boolean(mailer || devLogOtp),
        maxBot: Boolean(maxBotToken && maxBotUsername),
        maxWebApp: Boolean(maxBotToken),
      },
      maxBotUsername: maxBotUsername || null,
    };
  }

  function signSessionToken(user) {
    const nowSec = Math.floor(Date.now() / 1000);
    const payload = {
      sub: user.uid || user.id,
      name: user.displayName || 'Нейрон',
      email: user.email || '',
      max: user.maxUserId || '',
      iat: nowSec,
      exp: nowSec + SESSION_TTL_SEC,
    };
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', sessionSecret).update(`v1.${body}`).digest('base64url');
    return `v1.${body}.${sig}`;
  }

  function verifySessionToken(token) {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== 'v1') return null;
    const [, body, sig] = parts;
    const expected = crypto.createHmac('sha256', sessionSecret).update(`v1.${body}`).digest();
    let actual;
    try {
      actual = Buffer.from(sig, 'base64url');
    } catch {
      return null;
    }
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      return null;
    }
    let payload;
    try {
      payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    if (!payload?.sub || !payload.exp || payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  }

  function extractTokenFromRequest(req) {
    const authHeader = req.headers.authorization || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match) return match[1].trim();
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[cookieName]) return cookies[cookieName];
    return null;
  }

  function setSessionCookie(req, res, token) {
    const isSecure =
      req.secure ||
      req.headers['x-forwarded-proto'] === 'https' ||
      (process.env.COOKIE_SECURE === 'true');
    const parts = [
      `${cookieName}=${encodeURIComponent(token)}`,
      'HttpOnly',
      'Path=/',
      'SameSite=Lax',
      `Max-Age=${SESSION_TTL_SEC}`,
    ];
    if (isSecure) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  function clearSessionCookie(req, res) {
    const isSecure =
      req.secure ||
      req.headers['x-forwarded-proto'] === 'https' ||
      (process.env.COOKIE_SECURE === 'true');
    const parts = [
      `${cookieName}=`,
      'HttpOnly',
      'Path=/',
      'SameSite=Lax',
      'Max-Age=0',
    ];
    if (isSecure) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  async function authenticateRequest(req) {
    const token = extractTokenFromRequest(req);
    if (!token) throw httpError(401, 'Требуется вход в аккаунт.');
    const payload = verifySessionToken(token);
    if (!payload) throw httpError(401, 'Сессия истекла или недействительна. Войдите снова.');
    const user = await store.findUserById(payload.sub);
    if (!user) throw httpError(401, 'Аккаунт не найден. Войдите снова.');
    return {
      uid: user.uid,
      email: user.email,
      emailVerified: user.emailVerified,
      maxUserId: user.maxUserId,
      maxUsername: user.maxUsername,
      displayName: user.displayName,
      name: user.displayName,
      photoURL: user.photoURL,
      picture: user.photoURL,
      authProviders: user.authProviders,
    };
  }

  // ==================== EMAIL AUTH ====================
  function normalizeEmail(raw) {
    const clean = String(raw || '').trim().toLowerCase();
    if (!clean || clean.length > 120 || !EMAIL_RE.test(clean)) {
      throw httpError(400, 'Укажите корректный адрес электронной почты.');
    }
    return clean;
  }

  async function registerEmail({ email, password, displayName }) {
    const cleanEmail = normalizeEmail(email);
    const pwd = String(password || '');
    if (pwd.length < 6 || pwd.length > 128) {
      throw httpError(400, 'Пароль должен содержать от 6 до 128 символов.');
    }
    const cleanName = sanitizeString(displayName, 20);
    if (displayName && cleanName.length < 2) {
      throw httpError(400, 'Никнейм должен содержать от 2 до 20 символов.');
    }
    const passwordHash = hashPassword(pwd);
    const { user, profile } = await store.createEmailUser({
      email: cleanEmail,
      passwordHash,
      emailVerified: false,
      displayName: cleanName,
    });
    const token = signSessionToken(user);
    return { user, profile, token };
  }

  async function loginEmail({ email, password }) {
    const cleanEmail = normalizeEmail(email);
    const pwd = String(password || '');
    if (!pwd) throw httpError(400, 'Введите пароль.');
    const userRow = await store.findUserByEmail(cleanEmail);
    if (!userRow || !userRow.passwordHash || !verifyPassword(pwd, userRow.passwordHash)) {
      throw httpError(401, 'Неверный email или пароль.');
    }
    const publicUser = {
      uid: userRow.uid,
      email: userRow.email,
      emailVerified: userRow.emailVerified,
      maxUserId: userRow.maxUserId,
      maxUsername: userRow.maxUsername,
      displayName: userRow.displayName,
      photoURL: userRow.photoURL,
      authProviders: userRow.authProviders,
    };
    const profile = await store.syncProfile(publicUser);
    const token = signSessionToken(publicUser);
    return { user: publicUser, profile, token };
  }

  function hashOtp(email, code) {
    return crypto.createHmac('sha256', sessionSecret).update(`${email}:${code}`).digest('hex');
  }

  async function sendEmailOtp({ email }) {
    const cleanEmail = normalizeEmail(email);
    if (!mailer && !devLogOtp) {
      throw httpError(
        503,
        'Отправка писем на сервере ещё не подключена (задайте SMTP_HOST в .env). Используйте вход по Email + паролю.'
      );
    }

    const existing = await store.getEmailOtp(cleanEmail);
    if (existing && Date.now() - existing.createdAtMs < OTP_RESEND_COOLDOWN_MS) {
      const waitSec = Math.ceil((OTP_RESEND_COOLDOWN_MS - (Date.now() - existing.createdAtMs)) / 1000);
      throw httpError(429, `Повторная отправка кода доступна через ${waitSec} сек.`);
    }

    const code = String(crypto.randomInt(100000, 1000000));
    await store.saveEmailOtp({
      email: cleanEmail,
      codeHash: hashOtp(cleanEmail, code),
      purpose: 'login',
      expiresAtMs: Date.now() + OTP_TTL_MS,
    });

    if (mailer) {
      await mailer.sendMail({
        from: smtpFrom,
        to: cleanEmail,
        subject: `Код входа в NEURONS (Neuromorphia): ${code}`,
        text: `Ваш одноразовый код для входа в NEURONS (${publicUrl}): ${code}\nКод действует 10 минут. Если вы не запрашивали код, просто проигнорируйте это письмо.`,
        html: `
          <div style="font-family:system-ui,-apple-system,sans-serif;max-width:460px;margin:0 auto;padding:24px;background:#071720;color:#eef7f8;border-radius:16px;border:1px solid #1e4252">
            <div style="font-size:12px;letter-spacing:2px;color:#38d9c0;font-weight:800">NEUROMORPHIA · NEURONS</div>
            <h2 style="margin:8px 0 12px;font-size:20px">Код подтверждения входа</h2>
            <p style="color:#93b5be;font-size:14px;line-height:1.5">Введите этот 6-значный код на сайте <strong>${publicUrl}</strong>:</p>
            <div style="font-family:monospace;font-size:30px;font-weight:900;letter-spacing:8px;padding:16px;text-align:center;background:#0d2533;border-radius:12px;color:#fef08a;margin:16px 0">${code}</div>
            <p style="color:#93b5be;font-size:12px;margin:0">Код действует 10 минут. Если это были не вы, просто удалите письмо.</p>
          </div>
        `,
      });
    } else if (devLogOtp) {
      console.log(`[DEV EMAIL OTP] ${cleanEmail} -> ${code}`);
    }

    return { ok: true, ttlSec: Math.round(OTP_TTL_MS / 1000) };
  }

  async function verifyEmailOtp({ email, code, displayName = '', newPassword = '' }) {
    const cleanEmail = normalizeEmail(email);
    const cleanCode = String(code || '').replace(/\D/g, '').slice(0, 6);
    if (cleanCode.length !== 6) {
      throw httpError(400, 'Введите 6-значный код из письма.');
    }

    const otp = await store.getEmailOtp(cleanEmail);
    if (!otp || otp.expiresAtMs < Date.now()) {
      await store.deleteEmailOtp(cleanEmail);
      throw httpError(400, 'Код истёк или не найден. Запросите новый код.');
    }
    if (otp.attempts >= 5) {
      await store.deleteEmailOtp(cleanEmail);
      throw httpError(429, 'Слишком много неверных попыток. Запросите новый код.');
    }

    const expected = Buffer.from(otp.codeHash, 'hex');
    const actual = Buffer.from(hashOtp(cleanEmail, cleanCode), 'hex');
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      await store.incrementEmailOtpAttempts(cleanEmail);
      throw httpError(401, 'Неверный код подтверждения.');
    }

    await store.deleteEmailOtp(cleanEmail);

    let userRow = await store.findUserByEmail(cleanEmail);
    let user;
    let profile;
    const nextPwdHash = newPassword && String(newPassword).length >= 6 ? hashPassword(newPassword) : null;

    if (!userRow) {
      const created = await store.createEmailUser({
        email: cleanEmail,
        passwordHash: nextPwdHash,
        emailVerified: true,
        displayName: sanitizeString(displayName, 20),
      });
      user = created.user;
      profile = created.profile;
    } else {
      await store.markEmailVerified(userRow.uid, nextPwdHash);
      user = {
        uid: userRow.uid,
        email: userRow.email,
        emailVerified: true,
        maxUserId: userRow.maxUserId,
        maxUsername: userRow.maxUsername,
        displayName: userRow.displayName,
        photoURL: userRow.photoURL,
        authProviders: userRow.authProviders,
      };
      profile = await store.syncProfile(user);
    }

    const token = signSessionToken(user);
    return { user, profile, token };
  }

  // ==================== MAX MESSENGER AUTH (max.ru) ====================
  async function sendMaxMessage(chatId, text) {
    if (!maxBotToken || !chatId) return;
    try {
      const url = `${maxApiBase}/messages?chat_id=${encodeURIComponent(String(chatId))}`;
      await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: maxBotToken, // Official MAX Bot API spec: NO "Bearer " prefix!
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ text }),
      });
    } catch (err) {
      console.warn('[MAX API] sendMessage failed:', err.message);
    }
  }

  async function startMaxLogin() {
    if (!maxBotToken || !maxBotUsername) {
      throw httpError(
        503,
        'Авторизация через MAX ещё не подключена на сервере (задайте MAX_BOT_TOKEN и MAX_BOT_USERNAME в .env).'
      );
    }
    const challengeId = `mc_${crypto.randomBytes(12).toString('hex')}`;
    const token = `login_${crypto.randomBytes(12).toString('hex')}`;
    const shortCode = randomShortCode(6);
    await store.createMaxChallenge({
      challengeId,
      token,
      shortCode,
      expiresAtMs: Date.now() + MAX_CHALLENGE_TTL_MS,
    });
    const deeplink = `https://max.ru/${encodeURIComponent(maxBotUsername)}?start=${encodeURIComponent(token)}`;
    return {
      challengeId,
      deeplink,
      shortCode,
      botUsername: maxBotUsername,
      expiresInSec: Math.round(MAX_CHALLENGE_TTL_MS / 1000),
    };
  }

  async function handleMaxUpdate(update) {
    if (!update || typeof update !== 'object') return { handled: false };
    const type = update.update_type;

    let token = '';
    let shortCode = '';
    let rawUser = null;
    let chatId = null;

    if (type === 'bot_started') {
      const payload = typeof update.payload === 'string' ? update.payload.trim() : '';
      if (payload.startsWith('login_')) token = payload;
      else if (/^[A-Z2-9]{6}$/i.test(payload)) shortCode = payload.toUpperCase();
      rawUser = update.user || null;
      chatId = update.chat_id || null;
    } else if (type === 'message_created') {
      const msg = update.message || {};
      const text = typeof msg.body?.text === 'string' ? msg.body.text.trim() : '';
      rawUser = msg.sender || update.user || null;
      chatId = msg.recipient?.chat_id || update.chat_id || null;

      const mStart = text.match(/^(?:\/start|\/login)\s+(login_[a-f0-9]+)$/i);
      const mCode = text.match(/^(?:\/login\s+)?([A-Z2-9]{6})$/i);
      if (mStart) token = mStart[1];
      else if (mCode) shortCode = mCode[1].toUpperCase();
    }

    if ((!token && !shortCode) || !rawUser) {
      return { handled: false };
    }

    const maxUserId = String(rawUser.user_id ?? rawUser.id ?? '').trim();
    if (!maxUserId) return { handled: false };

    const { user } = await store.upsertMaxUser({
      maxUserId,
      username: rawUser.username || '',
      firstName: rawUser.first_name || rawUser.name || '',
      lastName: rawUser.last_name || '',
      photoURL: rawUser.avatar_url || rawUser.full_avatar_url || rawUser.photo_url || '',
    });

    const confirmed = await store.confirmMaxChallenge({
      token,
      shortCode,
      userId: user.uid,
      maxUser: { maxUserId, username: rawUser.username || '', firstName: rawUser.first_name || '' },
    });

    if (confirmed) {
      if (chatId) {
        await sendMaxMessage(
          chatId,
          `✅ Вход в NEURONS (${publicUrl}) подтверждён!\nВернитесь в браузер — аккаунт ${user.displayName} уже подключён.`
        );
      }
      return { handled: true, confirmed: true, challengeId: confirmed.challengeId };
    }
    if (chatId) {
      await sendMaxMessage(
        chatId,
        '⚠️ Ссылка или код входа устарели. Нажмите «Войти через MAX» на сайте ещё раз.'
      );
    }
    return { handled: true, confirmed: false };
  }

  function verifyMaxWebhookSecret(req) {
    if (!maxWebhookSecret) return true;
    const incoming = String(req.headers['x-max-bot-api-secret'] || '');
    const a = Buffer.from(maxWebhookSecret, 'utf8');
    const b = Buffer.from(incoming, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  async function pollMaxChallenge(challengeId) {
    const res = await store.consumeMaxChallenge(challengeId);
    if (res.status !== 'confirmed' || !res.userId) {
      return { status: res.status };
    }
    const userRow = await store.findUserById(res.userId);
    if (!userRow) return { status: 'not_found' };
    const user = {
      uid: userRow.uid,
      email: userRow.email,
      emailVerified: userRow.emailVerified,
      maxUserId: userRow.maxUserId,
      maxUsername: userRow.maxUsername,
      displayName: userRow.displayName,
      photoURL: userRow.photoURL,
      authProviders: userRow.authProviders,
    };
    const profile = await store.syncProfile(user);
    const token = signSessionToken(user);
    return { status: 'authenticated', user, profile, token };
  }

  async function loginMaxWebApp(initData) {
    const verified = verifyMaxWebAppInitData(initData, maxBotToken);
    const { user, profile } = await store.upsertMaxUser(verified);
    const token = signSessionToken(user);
    return { user, profile, token };
  }

  // Optional Long Polling loop for MAX Bot (useful during local/staging testing before HTTPS Webhook!)
  let pollingStop = false;
  function startMaxPollingIfEnabled() {
    if (process.env.MAX_POLLING !== 'true' || !maxBotToken) return;
    let marker = null;
    console.log(`[MAX] Long Polling enabled against ${maxApiBase}/updates`);
    const loop = async () => {
      while (!pollingStop) {
        try {
          const qs = new URLSearchParams({ timeout: '25', types: 'bot_started,message_created' });
          if (marker != null) qs.set('marker', String(marker));
          const resp = await fetch(`${maxApiBase}/updates?${qs.toString()}`, {
            headers: { Authorization: maxBotToken },
          });
          if (resp.ok) {
            const data = await resp.json();
            if (data.marker != null) marker = data.marker;
            for (const upd of data.updates || []) {
              await handleMaxUpdate(upd);
            }
          } else {
            await new Promise((r) => setTimeout(r, 4000));
          }
        } catch (err) {
          console.warn('[MAX Polling] error:', err.message);
          await new Promise((r) => setTimeout(r, 5000));
        }
      }
    };
    loop();
  }

  function stopBackgroundTasks() {
    pollingStop = true;
  }

  return {
    cookieName,
    getPublicConfig,
    signSessionToken,
    verifySessionToken,
    setSessionCookie,
    clearSessionCookie,
    authenticateRequest,
    registerEmail,
    loginEmail,
    sendEmailOtp,
    verifyEmailOtp,
    startMaxLogin,
    handleMaxUpdate,
    verifyMaxWebhookSecret,
    pollMaxChallenge,
    loginMaxWebApp,
    startMaxPollingIfEnabled,
    stopBackgroundTasks,
  };
}
