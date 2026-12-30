/**
 * CHESSVERSE — Authoritative Hardened Backend Server
 * Node.js + Express + Socket.IO + Firebase Admin SDK + chess.js
 *
 * Security guarantees implemented here (cannot be bypassed from browser DevTools):
 * - Genuine admin authorization via Firebase Auth custom claims (decoded.admin === true)
 * - Gemini TTS API proxy using process.env.GEMINI_API_KEY (never exposed to browser)
 * - Authoritative economy (coins, XP, daily bonus, shop purchases, redeem codes, quotas)
 * - Authoritative multiplayer (chess.js move validation, server-side clocks, room access,
 *   disconnect grace timer, server-side Elo updates on rated game end)
 * - Rate limiting, strict CORS allowlist, Helmet headers, Zod request validation, audit logs
 */

'use strict';

const crypto = require('crypto');
const http = require('http');

// Allow unit tests to import pure security helpers even when npm deps aren't installed.
function sanitizeText(input, maxLen = 400) {
  return String(input ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function normalizeUsername(u) {
  return String(u ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '')
    .slice(0, 24);
}

const VALID_COACH_VOICES = Object.freeze({
  magnus: 'Orus', kasparov: 'Fenrir', fischer: 'Charon', judit: 'Aoede',
  hikaru: 'Puck', caruana: 'Iapetus', giri: 'Achird', ding: 'Umbriel',
  nepo: 'Algenib', capablanca: 'Schedar', tal: 'Enceladus', karpov: 'Rasalgethi',
  kramnik: 'Zubenelgenubi', wesley: 'Sadaltager', botvinnik: 'Gacrux',
  shirov: 'Sadachbia', alpha: 'Algieba', club: 'Puck', mentor: 'Charon', rising: 'Achird',
});

function validateCoachId(id) {
  const clean = String(id ?? '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(VALID_COACH_VOICES, clean) ? clean : 'mentor';
}

function parseTimeControl(tc) {
  const match = String(tc ?? '5+0').trim().match(/^(\d{1,2})\+(\d{1,2})$/);
  if (!match) return null;
  const mins = Number(match[1]);
  const inc = Number(match[2]);
  if (mins < 1 || mins > 60 || inc < 0 || inc > 30) return null;
  return { label: `${mins}+${inc}`, initialMs: mins * 60 * 1000, incMs: inc * 1000 };
}

function computeEloDelta(ratingA, ratingB, scoreA, kFactor = 32) {
  const rA = Number.isFinite(Number(ratingA)) ? Number(ratingA) : 800;
  const rB = Number.isFinite(Number(ratingB)) ? Number(ratingB) : 800;
  const sA = scoreA === 1 ? 1 : scoreA === 0 ? 0 : 0.5;
  const expectedA = 1 / (1 + Math.pow(10, (rB - rA) / 400));
  return Math.round(kFactor * (sA - expectedA));
}

function isOriginAllowed(origin, allowedList) {
  if (!origin) return true; // non-browser clients (curl/healthchecks)
  return allowedList.includes(String(origin).trim());
}

// Authoritative shop item catalog (never trust client-submitted prices)
const SHOP_CATALOG = Object.freeze({
  board_obsidian: { price: 250, type: 'board' },
  board_marble: { price: 400, type: 'board' },
  board_emerald: { price: 500, type: 'board' },
  pieces_gold: { price: 350, type: 'pieces' },
  pieces_crystal: { price: 600, type: 'pieces' },
  theme_midnight: { price: 300, type: 'theme' },
  avatar_crown: { price: 450, type: 'avatar' },
  avatar_sovereign: { price: 900, type: 'avatar' },
});

const MISSION_REWARDS = Object.freeze({
  daily_win: { coins: 50, xp: 40 },
  daily_puzzle: { coins: 35, xp: 30 },
  play_3: { coins: 75, xp: 60 },
  coach_lesson: { coins: 40, xp: 35 },
});

const CHAT_PROFANITY_PATTERNS = [
  /\b(fuck|shit|bitch|asshole|cunt|nigger|faggot|retard|kys)\b/i,
  /https?:\/\/\S+/i, // block spam links in chat
];

function checkChatMessage(text) {
  const clean = sanitizeText(text, 400);
  if (!clean) return { ok: false, reason: 'Empty message.' };
  for (const rx of CHAT_PROFANITY_PATTERNS) {
    if (rx.test(clean)) return { ok: false, reason: 'Message violates chat safety policy.' };
  }
  return { ok: true, clean };
}

module.exports._helpers = {
  sanitizeText,
  normalizeUsername,
  validateCoachId,
  parseTimeControl,
  computeEloDelta,
  isOriginAllowed,
  checkChatMessage,
  VALID_COACH_VOICES,
  SHOP_CATALOG,
  MISSION_REWARDS,
};

if (require.main !== module) {
  // Imported for unit testing; do not start HTTP listener.
  return;
}

// ---------------- FULL SERVER BOOTSTRAP ----------------
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const admin = require('firebase-admin');
const { Server } = require('socket.io');
const { Chess } = require('chess.js');
const { z } = require('zod');

const PORT = Number(process.env.PORT || 8080);
const DISCONNECT_GRACE_MS = Math.max(10000, Number(process.env.DISCONNECT_GRACE_MS || 20000));
const ALLOWED_ORIGINS = String(
  process.env.ALLOWED_ORIGINS || 'https://chess-d8972.web.app,https://chess-d8972.firebaseapp.com'
)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

// Firebase Admin SDK init
if (!admin.apps.length) {
  const projectId = process.env.FIREBASE_PROJECT_ID || 'chess-d8972';
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    const svc = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    admin.initializeApp({
      credential: admin.credential.cert(svc),
      projectId: svc.project_id || projectId,
    });
  } else {
    admin.initializeApp({
      credential: admin.credential.applicationDefault(),
      projectId,
    });
  }
}
const db = admin.firestore();
const fbAuth = admin.auth();

// Express security setup
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(
  cors({
    origin(origin, cb) {
      if (isOriginAllowed(origin, ALLOWED_ORIGINS)) return cb(null, true);
      return cb(new Error('CORS origin not allowed'));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);
app.use(express.json({ limit: '64kb' }));

// Rate limiters
const winMs = Number(process.env.RATE_LIMIT_WINDOW_MS || 60000);
const generalLimiter = rateLimit({ windowMs: winMs, max: Number(process.env.RATE_LIMIT_MAX_GENERAL || 120), standardHeaders: true, legacyHeaders: false });
const ttsLimiter = rateLimit({ windowMs: winMs, max: Number(process.env.RATE_LIMIT_MAX_TTS || 12), standardHeaders: true, legacyHeaders: false, message: { error: 'Too many TTS requests. Please wait a moment.' } });
const redeemLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: Number(process.env.RATE_LIMIT_MAX_REDEEM || 5), standardHeaders: true, legacyHeaders: false, message: { error: 'Too many redeem attempts. Please try again later.' } });
const economyLimiter = rateLimit({ windowMs: winMs, max: 30, standardHeaders: true, legacyHeaders: false });

app.use('/api/', generalLimiter);

// Audit logging helper
async function writeAudit(action, actorUid, details = {}) {
  try {
    await db.collection('audit_logs').add({
      action: sanitizeText(action, 64),
      actorUid: String(actorUid || 'system'),
      details,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch (err) {
    console.error('[AUDIT_ERR]', err.message);
  }
}

// Auth middlewares
async function requireAuth(req, res, next) {
  const hdr = String(req.headers.authorization || '');
  if (!hdr.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing Authorization Bearer token.' });
  }
  const token = hdr.slice(7).trim();
  if (!token) return res.status(401).json({ error: 'Empty Bearer token.' });
  try {
    const decoded = await fbAuth.verifyIdToken(token, true);
    req.user = decoded;
    return next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.admin !== true) {
    return res.status(403).json({ error: 'Admin privileges required.' });
  }
  return next();
}

async function resolvePlayerKey(uid) {
  const snap = await db.collection('players').where('uid', '==', uid).limit(1).get();
  if (!snap.empty) return snap.docs[0].id;
  return null;
}

// Health check
app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'chessverse-backend', time: new Date().toISOString() });
});

// ---------------- 1. AUTHORITATIVE PRO & ADMIN STATUS ----------------
app.get('/api/pro/status', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const isAdmin = req.user.admin === true;
    const doc = await db.collection('pro_memberships').doc(uid).get();
    let membership = doc.exists ? doc.data() : null;
    let activePro = isAdmin;
    if (membership && membership.isPro === true) {
      const expMs = membership.proExpiresAt ? new Date(membership.proExpiresAt).getTime() : 0;
      activePro = !expMs || expMs > Date.now();
    }
    return res.json({
      uid,
      isAdmin,
      isPro: activePro,
      proGrantedBy: membership?.proGrantedBy || null,
      proExpiresAt: membership?.proExpiresAt || null,
      proNote: membership?.proNote || null,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Could not verify membership status.' });
  }
});

// ---------------- 2. SECURE GEMINI TTS PROXY ----------------
const ttsSchema = z.object({
  text: z.string().min(1).max(600),
  coachId: z.string().max(32).optional(),
});

app.post('/api/tts', requireAuth, ttsLimiter, async (req, res) => {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(503).json({ error: 'Server TTS voice engine is not configured.' });
  }
  const parsed = ttsSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid TTS request.' });
  }
  const text = sanitizeText(parsed.data.text, 600);
  const coachId = validateCoachId(parsed.data.coachId);
  const voiceName = VALID_COACH_VOICES[coachId] || 'Charon';
  const model = process.env.GEMINI_TTS_MODEL || 'gemini-2.5-flash-preview-tts';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
        },
      }),
    });
    if (!resp.ok) {
      return res.status(502).json({ error: 'Voice synthesis service returned an error.' });
    }
    const data = await resp.json();
    const b64 = data?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (!b64) return res.status(502).json({ error: 'No audio returned by voice service.' });
    return res.json({ audioBase64: b64, sampleRate: 24000, voiceName });
  } catch (err) {
    return res.status(502).json({ error: 'Failed to reach voice synthesis service.' });
  }
});

// ---------------- 3. AUTHORITATIVE REDEEM CODES ----------------
const redeemSchema = z.object({ code: z.string().min(4).max(40).regex(/^[A-Za-z0-9_-]+$/) });

app.post('/api/redeem', requireAuth, redeemLimiter, async (req, res) => {
  const parsed = redeemSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid redeem code format.' });
  const code = parsed.data.code.toUpperCase();
  const uid = req.user.uid;
  const playerKey = await resolvePlayerKey(uid);
  const nowIso = new Date().toISOString();

  try {
    const result = await db.runTransaction(async (tx) => {
      const codeRef = db.collection('redeem_codes').doc(code);
      const proRef = db.collection('pro_memberships').doc(uid);
      const codeSnap = await tx.get(codeRef);
      if (!codeSnap.exists) throw new Error('INVALID_CODE');
      const d = codeSnap.data() || {};
      if (d.disabled === true || d.active === false) throw new Error('CODE_DISABLED');

      const maxUses = Math.max(1, Math.floor(Number(d.maxUses) || 1));
      const usedCount = Math.max(0, Math.floor(Number(d.usedCount) || (d.used ? 1 : 0)));
      const redeemedUids = Array.isArray(d.redeemedUids) ? d.redeemedUids : [];
      if (redeemedUids.includes(uid)) throw new Error('USER_ALREADY_REDEEMED');
      if (usedCount >= maxUses || (d.used === true && !d.maxUses)) throw new Error('ALREADY_USED');

      const proSnap = await tx.get(proRef);
      const existing = proSnap.exists ? proSnap.data() : {};
      const days = Math.max(0, Math.floor(Number(d.days) || 0));
      let expiresAt = null;
      if (days > 0) {
        const existingExp = existing.proExpiresAt ? new Date(existing.proExpiresAt).getTime() : 0;
        const baseMs = existingExp > Date.now() ? existingExp : Date.now();
        expiresAt = new Date(baseMs + days * 86400000).toISOString();
      }

      const nextUsedCount = usedCount + 1;
      tx.update(codeRef, {
        usedCount: nextUsedCount,
        used: nextUsedCount >= maxUses,
        redeemedUids: [...redeemedUids, uid],
        redeemedAt: nowIso,
      });

      const membershipPayload = {
        uid,
        username: playerKey || uid,
        isPro: true,
        proGrantedBy: `Redeem (${code})`,
        proGrantedAt: nowIso,
        proExpiresAt: expiresAt,
        proNote: sanitizeText(d.note || `${days || 'Lifetime'} VIP Code`, 120),
        source: 'redeem-code',
        updatedAt: nowIso,
      };
      tx.set(proRef, membershipPayload, { merge: true });

      if (playerKey) {
        tx.set(
          db.collection('players').doc(playerKey),
          {
            isPro: true,
            proGrantedBy: membershipPayload.proGrantedBy,
            proGrantedAt: nowIso,
            proExpiresAt: expiresAt,
            proNote: membershipPayload.proNote,
            updatedAt: nowIso,
          },
          { merge: true }
        );
      }
      return membershipPayload;
    });

    await writeAudit('redeem_used', uid, { code, expiresAt: result.proExpiresAt });
    return res.json({ ok: true, membership: result });
  } catch (err) {
    const msg = String(err.message || '');
    const map = {
      INVALID_CODE: [404, 'Invalid redeem code.'],
      CODE_DISABLED: [403, 'This redeem code is currently disabled.'],
      USER_ALREADY_REDEEMED: [409, 'You have already redeemed this code.'],
      ALREADY_USED: [409, 'This code has reached its usage limit.'],
    };
    const [status, text] = map[msg] || [500, 'Could not process redeem code.'];
    return res.status(status).json({ error: text });
  }
});

// ---------------- 4. AUTHORITATIVE ECONOMY (SHOP, BONUS, MISSIONS, QUOTAS) ----------------
app.post('/api/shop/purchase', requireAuth, economyLimiter, async (req, res) => {
  const itemId = String(req.body?.itemId || '').trim();
  const item = SHOP_CATALOG[itemId];
  if (!item) return res.status(400).json({ error: 'Unknown shop item.' });

  const playerKey = await resolvePlayerKey(req.user.uid);
  if (!playerKey) return res.status(404).json({ error: 'Player profile not found.' });

  try {
    const out = await db.runTransaction(async (tx) => {
      const ref = db.collection('players').doc(playerKey);
      const snap = await tx.get(ref);
      const data = snap.data() || {};
      const owned = Array.isArray(data.ownedItems) ? data.ownedItems : [];
      if (owned.includes(itemId)) throw new Error('ALREADY_OWNED');
      const coins = Math.max(0, Math.floor(Number(data.coins) || 0));
      if (coins < item.price) throw new Error('INSUFFICIENT_COINS');
      const nextCoins = coins - item.price;
      const nextOwned = [...owned, itemId];
      tx.set(ref, { coins: nextCoins, ownedItems: nextOwned, updatedAt: new Date().toISOString() }, { merge: true });
      return { coins: nextCoins, ownedItems: nextOwned };
    });
    await writeAudit('shop_purchase', req.user.uid, { itemId, price: item.price });
    return res.json({ ok: true, ...out });
  } catch (err) {
    if (err.message === 'ALREADY_OWNED') return res.status(409).json({ error: 'Item already owned.' });
    if (err.message === 'INSUFFICIENT_COINS') return res.status(402).json({ error: 'Insufficient coins.' });
    return res.status(500).json({ error: 'Purchase failed.' });
  }
});

app.post('/api/daily-bonus', requireAuth, economyLimiter, async (req, res) => {
  const playerKey = await resolvePlayerKey(req.user.uid);
  if (!playerKey) return res.status(404).json({ error: 'Player profile not found.' });
  const bonusCoins = 25;
  const nowMs = Date.now();
  try {
    const out = await db.runTransaction(async (tx) => {
      const ref = db.collection('players').doc(playerKey);
      const snap = await tx.get(ref);
      const data = snap.data() || {};
      const lastMs = Number(data.lastDailyBonusMs || 0);
      if (nowMs - lastMs < 24 * 60 * 60 * 1000) throw new Error('COOLDOWN');
      const coins = Math.max(0, Math.floor(Number(data.coins) || 0)) + bonusCoins;
      tx.set(ref, { coins, lastDailyBonusMs: nowMs, updatedAt: new Date(nowMs).toISOString() }, { merge: true });
      return { coins, granted: bonusCoins };
    });
    return res.json({ ok: true, ...out });
  } catch (err) {
    if (err.message === 'COOLDOWN') return res.status(429).json({ error: 'Daily bonus already claimed.' });
    return res.status(500).json({ error: 'Failed to claim daily bonus.' });
  }
});

app.post('/api/missions/claim', requireAuth, economyLimiter, async (req, res) => {
  const missionId = String(req.body?.missionId || '').trim();
  const reward = MISSION_REWARDS[missionId];
  if (!reward) return res.status(400).json({ error: 'Unknown mission.' });
  const playerKey = await resolvePlayerKey(req.user.uid);
  if (!playerKey) return res.status(404).json({ error: 'Player profile not found.' });

  const dayKey = new Date().toISOString().slice(0, 10);
  try {
    const out = await db.runTransaction(async (tx) => {
      const ref = db.collection('players').doc(playerKey);
      const snap = await tx.get(ref);
      const data = snap.data() || {};
      const claimed = data.claimedMissions?.[dayKey] || [];
      if (claimed.includes(missionId)) throw new Error('ALREADY_CLAIMED');
      const coins = Math.max(0, Math.floor(Number(data.coins) || 0)) + reward.coins;
      const xp = Math.max(0, Math.floor(Number(data.xp) || 0)) + reward.xp;
      const level = Math.floor(xp / 250) + 1;
      tx.set(
        ref,
        {
          coins,
          xp,
          level,
          [`claimedMissions.${dayKey}`]: admin.firestore.FieldValue.arrayUnion(missionId),
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
      return { coins, xp, level, reward };
    });
    return res.json({ ok: true, ...out });
  } catch (err) {
    if (err.message === 'ALREADY_CLAIMED') return res.status(409).json({ error: 'Mission reward already claimed today.' });
    return res.status(500).json({ error: 'Could not claim mission reward.' });
  }
});

// ---------------- 5. AUTHORITATIVE ADMIN ENDPOINTS (CUSTOM CLAIMS ONLY) ----------------
app.post('/api/admin/pro/grant', requireAuth, requireAdmin, async (req, res) => {
  const schema = z.object({
    targetUid: z.string().min(6).max(128),
    days: z.number().int().min(0).max(3650).default(30),
    note: z.string().max(120).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid request payload.' });

  const { targetUid, days, note } = parsed.data;
  const nowIso = new Date().toISOString();
  const expiresAt = days > 0 ? new Date(Date.now() + days * 86400000).toISOString() : null;
  const playerKey = await resolvePlayerKey(targetUid);
  const payload = {
    uid: targetUid,
    username: playerKey || targetUid,
    isPro: true,
    proGrantedBy: `Admin (${req.user.uid})`,
    proGrantedAt: nowIso,
    proExpiresAt: expiresAt,
    proNote: sanitizeText(note || 'Admin VIP Grant', 120),
    source: 'admin-grant',
    updatedAt: nowIso,
  };
  await db.collection('pro_memberships').doc(targetUid).set(payload, { merge: true });
  if (playerKey) await db.collection('players').doc(playerKey).set(payload, { merge: true });
  await writeAudit('admin_pro_grant', req.user.uid, { targetUid, days });
  return res.json({ ok: true, membership: payload });
});

app.post('/api/admin/pro/revoke', requireAuth, requireAdmin, async (req, res) => {
  const targetUid = String(req.body?.targetUid || '').trim();
  if (!targetUid) return res.status(400).json({ error: 'targetUid required.' });
  const nowIso = new Date().toISOString();
  const playerKey = await resolvePlayerKey(targetUid);
  await db.collection('pro_memberships').doc(targetUid).set({ isPro: false, proExpiresAt: nowIso, updatedAt: nowIso }, { merge: true });
  if (playerKey) await db.collection('players').doc(playerKey).set({ isPro: false, proExpiresAt: nowIso, updatedAt: nowIso }, { merge: true });
  await writeAudit('admin_pro_revoke', req.user.uid, { targetUid });
  return res.json({ ok: true });
});

app.post('/api/admin/redeem-codes', requireAuth, requireAdmin, async (req, res) => {
  const schema = z.object({
    code: z.string().min(4).max(40).regex(/^[A-Za-z0-9_-]+$/),
    days: z.number().int().min(0).max(3650).default(30),
    maxUses: z.number().int().min(1).max(10000).default(1),
    note: z.string().max(120).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid redeem code definition.' });
  const code = parsed.data.code.toUpperCase();
  await db.collection('redeem_codes').doc(code).set({
    code,
    days: parsed.data.days,
    maxUses: parsed.data.maxUses,
    usedCount: 0,
    used: false,
    disabled: false,
    note: sanitizeText(parsed.data.note || '', 120),
    redeemedUids: [],
    createdBy: req.user.uid,
    createdAt: new Date().toISOString(),
  });
  await writeAudit('admin_redeem_create', req.user.uid, { code, days: parsed.data.days, maxUses: parsed.data.maxUses });
  return res.json({ ok: true, code });
});

app.post('/api/admin/announcement', requireAuth, requireAdmin, async (req, res) => {
  const text = sanitizeText(req.body?.text || '', 500);
  await db.collection('site_config').doc('announcement').set({
    text,
    updatedBy: req.user.uid,
    updatedAt: new Date().toISOString(),
  });
  await writeAudit('admin_announcement', req.user.uid, { length: text.length });
  return res.json({ ok: true, text });
});

app.post('/api/admin/chat/unlock', requireAuth, requireAdmin, async (req, res) => {
  const username = normalizeUsername(req.body?.username || '');
  if (!username) return res.status(400).json({ error: 'Valid username required.' });
  await db.collection('players').doc(username).set(
    { chatStrikes: 0, chatLockedUntil: null, chatLockReason: null, updatedAt: new Date().toISOString() },
    { merge: true }
  );
  await writeAudit('admin_chat_unlock', req.user.uid, { username });
  return res.json({ ok: true });
});

app.get('/api/admin/audit-logs', requireAuth, requireAdmin, async (req, res) => {
  const snap = await db.collection('audit_logs').orderBy('createdAt', 'desc').limit(100).get();
  return res.json({ logs: snap.docs.map((d) => ({ id: d.id, ...d.data() })) });
});

// ---------------- 6. AUTHORITATIVE MULTIPLAYER (SOCKET.IO + CHESS.JS) ----------------
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin(origin, cb) {
      if (isOriginAllowed(origin, ALLOWED_ORIGINS)) return cb(null, true);
      return cb(new Error('CORS origin not allowed'));
    },
    credentials: true,
  },
});

// Active authoritative games kept in memory + persisted to Firestore
const activeGames = new Map();
const matchmakingQueues = new Map(); // tcLabel -> Array<{ socketId, uid, username, rating }>

function serializeGame(g) {
  return {
    matchId: g.matchId,
    fen: g.chess.fen(),
    seq: g.seq,
    turn: g.chess.turn(),
    whiteMs: Math.max(0, Math.round(g.whiteMs)),
    blackMs: Math.max(0, Math.round(g.blackMs)),
    white: { uid: g.whiteUid, username: g.whiteName, rating: g.whiteRating },
    black: { uid: g.blackUid, username: g.blackName, rating: g.blackRating },
    timeControl: g.tc.label,
    status: g.status,
    winner: g.winner,
    reason: g.reason,
    drawOfferBy: g.drawOfferBy,
    lastMove: g.lastMove,
  };
}

function deductClock(g, nowMs) {
  const elapsed = Math.max(0, nowMs - g.turnStartedAtMs);
  if (g.chess.turn() === 'w') g.whiteMs = Math.max(0, g.whiteMs - elapsed);
  else g.blackMs = Math.max(0, g.blackMs - elapsed);
  g.turnStartedAtMs = nowMs;
  if (g.whiteMs === 0) return { flagged: 'w', winner: 'b' };
  if (g.blackMs === 0) return { flagged: 'b', winner: 'w' };
  return null;
}

async function finishGame(g, winnerColor, reason) {
  if (g.status === 'ended') return;
  g.status = 'ended';
  g.winner = winnerColor || null;
  g.reason = sanitizeText(reason, 64);
  if (g.disconnectTimers.w) clearTimeout(g.disconnectTimers.w);
  if (g.disconnectTimers.b) clearTimeout(g.disconnectTimers.b);

  const payload = serializeGame(g);
  io.to(g.matchId).emit('game:ended', payload);

  // Authoritative Firestore persistence + Elo/XP/coin update for rated authenticated games
  try {
    await db.collection('live_games').doc(g.matchId).set(
      { ...payload, updatedAt: new Date().toISOString() },
      { merge: true }
    );
    if (g.whiteKey && g.blackKey && g.whiteUid && g.blackUid && g.whiteUid !== g.blackUid) {
      const scoreW = winnerColor === 'w' ? 1 : winnerColor === 'b' ? 0 : 0.5;
      await db.runTransaction(async (tx) => {
        const wRef = db.collection('players').doc(g.whiteKey);
        const bRef = db.collection('players').doc(g.blackKey);
        const [wSnap, bSnap] = await Promise.all([tx.get(wRef), tx.get(bRef)]);
        if (!wSnap.exists || !bSnap.exists) return;
        const w = wSnap.data() || {};
        const b = bSnap.data() || {};
        const deltaW = computeEloDelta(w.rating, b.rating, scoreW);
        const deltaB = computeEloDelta(b.rating, w.rating, 1 - scoreW);
        const rewardW = scoreW === 1 ? 30 : scoreW === 0.5 ? 12 : 5;
        const rewardB = scoreW === 0 ? 30 : scoreW === 0.5 ? 12 : 5;
        tx.set(wRef, {
          rating: Math.max(100, (Number(w.rating) || 800) + deltaW),
          wins: (Number(w.wins) || 0) + (scoreW === 1 ? 1 : 0),
          losses: (Number(w.losses) || 0) + (scoreW === 0 ? 1 : 0),
          draws: (Number(w.draws) || 0) + (scoreW === 0.5 ? 1 : 0),
          coins: Math.max(0, (Number(w.coins) || 0) + rewardW),
          xp: Math.max(0, (Number(w.xp) || 0) + (scoreW === 1 ? 40 : 15)),
        }, { merge: true });
        tx.set(bRef, {
          rating: Math.max(100, (Number(b.rating) || 800) + deltaB),
          wins: (Number(b.wins) || 0) + (scoreW === 0 ? 1 : 0),
          losses: (Number(b.losses) || 0) + (scoreW === 1 ? 1 : 0),
          draws: (Number(b.draws) || 0) + (scoreW === 0.5 ? 1 : 0),
          coins: Math.max(0, (Number(b.coins) || 0) + rewardB),
          xp: Math.max(0, (Number(b.xp) || 0) + (scoreW === 0 ? 40 : 15)),
        }, { merge: true });
      });
    }
  } catch (err) {
    console.error('[GAME_FINISH_ERR]', err.message);
  }
}

// Socket.IO auth middleware (verify Firebase ID token)
io.use(async (socket, next) => {
  const token = String(socket.handshake.auth?.token || '').trim();
  if (!token) {
    return next(new Error('Authentication required for online multiplayer.'));
  }
  try {
    const decoded = await fbAuth.verifyIdToken(token, true);
    socket.user = {
      uid: decoded.uid,
      username: sanitizeText(decoded.name || socket.handshake.auth?.guestName || 'Player', 24),
    };
    socket.playerKey = await resolvePlayerKey(decoded.uid);
    return next();
  } catch (err) {
    return next(new Error('Invalid authentication token.'));
  }
});

io.on('connection', (socket) => {
  socket.on('queue:join', async (payload = {}) => {
    const tc = parseTimeControl(payload.timeControl || '5+0');
    if (!tc) return socket.emit('error:msg', { message: 'Invalid time control.' });
    const q = matchmakingQueues.get(tc.label) || [];
    if (q.some((p) => p.uid === socket.user.uid)) return;

    const pSnap = socket.playerKey ? await db.collection('players').doc(socket.playerKey).get() : null;
    const rating = Number(pSnap?.data()?.rating) || 800;

    if (q.length > 0) {
      const opp = q.shift();
      matchmakingQueues.set(tc.label, q);
      const matchId = 'cv_' + crypto.randomBytes(8).toString('hex');
      const whiteFirst = crypto.randomInt(0, 2) === 0;
      const g = {
        matchId,
        chess: new Chess(),
        seq: 0,
        tc,
        whiteUid: whiteFirst ? opp.uid : socket.user.uid,
        blackUid: whiteFirst ? socket.user.uid : opp.uid,
        whiteKey: whiteFirst ? opp.playerKey : socket.playerKey,
        blackKey: whiteFirst ? socket.playerKey : opp.playerKey,
        whiteName: whiteFirst ? opp.username : socket.user.username,
        blackName: whiteFirst ? socket.user.username : opp.username,
        whiteRating: whiteFirst ? opp.rating : rating,
        blackRating: whiteFirst ? rating : opp.rating,
        whiteMs: tc.initialMs,
        blackMs: tc.initialMs,
        turnStartedAtMs: Date.now(),
        status: 'active',
        winner: null,
        reason: null,
        drawOfferBy: null,
        lastMove: null,
        disconnectTimers: { w: null, b: null },
      };
      activeGames.set(matchId, g);
      await db.collection('live_games').doc(matchId).set(serializeGame(g));
      const oppSock = io.sockets.sockets.get(opp.socketId);
      if (oppSock) oppSock.join(matchId);
      socket.join(matchId);
      io.to(matchId).emit('match:found', serializeGame(g));
    } else {
      q.push({ socketId: socket.id, uid: socket.user.uid, playerKey: socket.playerKey, username: socket.user.username, rating });
      matchmakingQueues.set(tc.label, q);
      socket.emit('queue:waiting', { timeControl: tc.label });
    }
  });

  socket.on('game:join', ({ matchId } = {}) => {
    const g = activeGames.get(String(matchId || ''));
    if (!g) return socket.emit('error:msg', { message: 'Game not found.' });
    const myColor = socket.user.uid === g.whiteUid ? 'w' : socket.user.uid === g.blackUid ? 'b' : null;
    if (!myColor) return socket.emit('error:msg', { message: 'Not authorized for this game room.' });
    if (g.disconnectTimers[myColor]) {
      clearTimeout(g.disconnectTimers[myColor]);
      g.disconnectTimers[myColor] = null;
    }
    socket.join(g.matchId);
    socket.emit('game:state', serializeGame(g));
    socket.to(g.matchId).emit('opponent:reconnected', { color: myColor });
  });

  socket.on('game:move', ({ matchId, from, to, promotion } = {}) => {
    const g = activeGames.get(String(matchId || ''));
    if (!g || g.status !== 'active') return;
    const myColor = socket.user.uid === g.whiteUid ? 'w' : socket.user.uid === g.blackUid ? 'b' : null;
    if (!myColor || g.chess.turn() !== myColor) {
      return socket.emit('error:msg', { message: 'Not your turn.' });
    }
    const nowMs = Date.now();
    const flag = deductClock(g, nowMs);
    if (flag) return finishGame(g, flag.winner, 'timeout');

    let move;
    try {
      move = g.chess.move({
        from: String(from || '').toLowerCase(),
        to: String(to || '').toLowerCase(),
        promotion: promotion ? String(promotion).toLowerCase() : undefined,
      });
    } catch (e) {
      move = null;
    }
    if (!move) return socket.emit('error:msg', { message: 'Illegal move rejected by server.' });

    if (myColor === 'w') g.whiteMs += g.tc.incMs;
    else g.blackMs += g.tc.incMs;
    g.seq += 1;
    g.lastMove = { from: move.from, to: move.to, san: move.san, promotion: move.promotion || null };
    g.drawOfferBy = null;

    io.to(g.matchId).emit('game:update', serializeGame(g));

    if (g.chess.isCheckmate()) return finishGame(g, myColor, 'checkmate');
    if (g.chess.isStalemate()) return finishGame(g, null, 'stalemate');
    if (g.chess.isThreefoldRepetition()) return finishGame(g, null, 'repetition');
    if (g.chess.isInsufficientMaterial()) return finishGame(g, null, 'insufficient material');
    if (g.chess.isDraw()) return finishGame(g, null, 'draw');
  });

  socket.on('game:resign', ({ matchId } = {}) => {
    const g = activeGames.get(String(matchId || ''));
    if (!g || g.status !== 'active') return;
    const myColor = socket.user.uid === g.whiteUid ? 'w' : socket.user.uid === g.blackUid ? 'b' : null;
    if (!myColor) return;
    finishGame(g, myColor === 'w' ? 'b' : 'w', 'resignation');
  });

  socket.on('game:draw:offer', ({ matchId } = {}) => {
    const g = activeGames.get(String(matchId || ''));
    if (!g || g.status !== 'active') return;
    const myColor = socket.user.uid === g.whiteUid ? 'w' : socket.user.uid === g.blackUid ? 'b' : null;
    if (!myColor) return;
    g.drawOfferBy = myColor;
    socket.to(g.matchId).emit('game:draw:offered', { by: myColor });
  });

  socket.on('game:draw:accept', ({ matchId } = {}) => {
    const g = activeGames.get(String(matchId || ''));
    if (!g || g.status !== 'active' || !g.drawOfferBy) return;
    const myColor = socket.user.uid === g.whiteUid ? 'w' : socket.user.uid === g.blackUid ? 'b' : null;
    if (!myColor || g.drawOfferBy === myColor) return;
    finishGame(g, null, 'mutual agreement');
  });

  socket.on('disconnect', () => {
    for (const [k, q] of matchmakingQueues.entries()) {
      matchmakingQueues.set(k, q.filter((p) => p.socketId !== socket.id));
    }
    for (const g of activeGames.values()) {
      if (g.status !== 'active') continue;
      const myColor = socket.user.uid === g.whiteUid ? 'w' : socket.user.uid === g.blackUid ? 'b' : null;
      if (!myColor) continue;
      if (g.disconnectTimers[myColor]) clearTimeout(g.disconnectTimers[myColor]);
      io.to(g.matchId).emit('opponent:disconnected', { color: myColor, graceMs: DISCONNECT_GRACE_MS });
      g.disconnectTimers[myColor] = setTimeout(() => {
        if (g.status === 'active') finishGame(g, myColor === 'w' ? 'b' : 'w', 'abandonment');
      }, DISCONNECT_GRACE_MS);
    }
  });
});

server.listen(PORT, () => {
  console.log(`[CHESSVERSE] Authoritative secure backend listening on port ${PORT}`);
});
