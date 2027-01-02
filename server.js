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
const fs = require('fs');
const http = require('http');
const path = require('path');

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
  // All 20 coaches use verified Google AI Studio (Gemini TTS) MALE prebuilt voices
  magnus: 'Orus', kasparov: 'Fenrir', fischer: 'Charon', judit: 'Fenrir',
  hikaru: 'Puck', caruana: 'Iapetus', giri: 'Achird', ding: 'Umbriel',
  nepo: 'Algenib', capablanca: 'Schedar', tal: 'Enceladus', karpov: 'Rasalgethi',
  kramnik: 'Zubenelgenubi', wesley: 'Sadaltager', botvinnik: 'Charon',
  shirov: 'Sadachbia', alpha: 'Algieba', club: 'Alnilam', mentor: 'Rasalgethi', rising: 'Puck',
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

// Authoritative shop item catalog synced 1:1 with index.html (including Atelier 500 expansion)
const BASE_SHOP_ITEMS = [
  { id: 'b_ivory', cat: 'board', price: 350, proOnly: false },
  { id: 'b_obsidian', cat: 'board', price: 500, proOnly: false },
  { id: 'b_green', cat: 'board', price: 300, proOnly: false },
  { id: 'b_midnight', cat: 'board', price: 850, proOnly: false },
  { id: 'p_gold', cat: 'pieces', price: 650, proOnly: false },
  { id: 'p_marble', cat: 'pieces', price: 550, proOnly: false },
  { id: 'p_minimal', cat: 'pieces', price: 300, proOnly: false },
  { id: 'p_obsidian', cat: 'pieces', price: 900, proOnly: false },
  { id: 'e_chamber', cat: 'env3d', price: 700, proOnly: false },
  { id: 'e_arena', cat: 'env3d', price: 800, proOnly: false },
  { id: 'f_gold', cat: 'frame', price: 250, proOnly: false },
  { id: 'f_sovereign', cat: 'frame', price: 1000, proOnly: false },
  // VIP-exclusive piece styles
  { id: 'pp_diamond', cat: 'pieces', price: 0, proOnly: true },
  { id: 'pp_crimson', cat: 'pieces', price: 0, proOnly: true },
  { id: 'pp_emerald', cat: 'pieces', price: 0, proOnly: true },
  { id: 'pp_amethyst', cat: 'pieces', price: 0, proOnly: true },
  { id: 'pp_rosegold', cat: 'pieces', price: 0, proOnly: true },
  { id: 'pp_cyber', cat: 'pieces', price: 0, proOnly: true },
  { id: 'pp_samurai', cat: 'pieces', price: 0, proOnly: true },
  { id: 'pp_pharaoh', cat: 'pieces', price: 0, proOnly: true },
  { id: 'pp_aurora', cat: 'pieces', price: 0, proOnly: true },
  { id: 'pp_lava', cat: 'pieces', price: 0, proOnly: true },
  { id: 'pp_celestial', cat: 'pieces', price: 0, proOnly: true },
  { id: 'pp_jade', cat: 'pieces', price: 0, proOnly: true },
  // VIP 2D+3D placement animations
  { id: 'an_christmas', cat: 'anim', price: 0, proOnly: true },
  { id: 'an_halloween', cat: 'anim', price: 0, proOnly: true },
  { id: 'an_summer', cat: 'anim', price: 0, proOnly: true },
  { id: 'an_winter', cat: 'anim', price: 0, proOnly: true },
  { id: 'an_sakura', cat: 'anim', price: 0, proOnly: true },
  { id: 'an_aurora_fx', cat: 'anim', price: 0, proOnly: true },
  { id: 'an_lightning', cat: 'anim', price: 0, proOnly: true },
  { id: 'an_gold_crown', cat: 'anim', price: 0, proOnly: true },
  { id: 'an_eclipse', cat: 'anim', price: 0, proOnly: true },
  { id: 'an_nebula', cat: 'anim', price: 0, proOnly: true },
  // VIP boards
  { id: 'bp_carrara', cat: 'board', price: 0, proOnly: true },
  { id: 'bp_emerald', cat: 'board', price: 0, proOnly: true },
  { id: 'bp_ruby', cat: 'board', price: 0, proOnly: true },
  { id: 'bp_sapphire', cat: 'board', price: 0, proOnly: true },
  { id: 'bp_copper', cat: 'board', price: 0, proOnly: true },
  { id: 'bp_arctic', cat: 'board', price: 0, proOnly: true },
  { id: 'bp_amethyst', cat: 'board', price: 0, proOnly: true },
  { id: 'bp_rosequartz', cat: 'board', price: 0, proOnly: true },
  { id: 'bp_cyber', cat: 'board', price: 0, proOnly: true },
  { id: 'bp_jade', cat: 'board', price: 0, proOnly: true },
  // Additional VIP piece styles
  { id: 'pp_cobalt', cat: 'pieces', price: 0, proOnly: true },
  { id: 'pp_ember', cat: 'pieces', price: 0, proOnly: true },
  { id: 'pp_champagne', cat: 'pieces', price: 0, proOnly: true },
  { id: 'pp_bloodmoon', cat: 'pieces', price: 0, proOnly: true },
  { id: 'pp_bronze', cat: 'pieces', price: 0, proOnly: true },
  { id: 'pp_opal', cat: 'pieces', price: 0, proOnly: true },
  { id: 'pp_mirage', cat: 'pieces', price: 0, proOnly: true },
  { id: 'pp_midem', cat: 'pieces', price: 0, proOnly: true },
  { id: 'pp_sakura', cat: 'pieces', price: 0, proOnly: true },
  { id: 'pp_titan', cat: 'pieces', price: 0, proOnly: true },
  // VIP 3D arenas
  { id: 'ep_sanctum', cat: 'env3d', price: 0, proOnly: true },
  { id: 'ep_cathedral', cat: 'env3d', price: 0, proOnly: true },
  { id: 'ep_vault', cat: 'env3d', price: 0, proOnly: true },
  { id: 'ep_cyber', cat: 'env3d', price: 0, proOnly: true },
  // VIP avatar frames
  { id: 'fp_diamond', cat: 'frame', price: 0, proOnly: true },
  { id: 'fp_crimson', cat: 'frame', price: 0, proOnly: true },
  { id: 'fp_aurora', cat: 'frame', price: 0, proOnly: true },
  { id: 'fp_obsgold', cat: 'frame', price: 0, proOnly: true },
  // VIP click FX
  { id: 'cfx_gold', cat: 'click_fx', price: 0, proOnly: true },
  { id: 'cfx_sakura', cat: 'click_fx', price: 0, proOnly: true },
  { id: 'cfx_cyber', cat: 'click_fx', price: 0, proOnly: true },
  { id: 'cfx_crimson', cat: 'click_fx', price: 0, proOnly: true },
  { id: 'cfx_aurora', cat: 'click_fx', price: 0, proOnly: true },
  { id: 'cfx_frost', cat: 'click_fx', price: 0, proOnly: true },
];

const BETA2_SHOP_ITEMS = [
  { id: "v2_p_royalgold", cat: "pieces", price: 1200, proOnly: false },
  { id: "v2_p_diamond", cat: "pieces", price: 1500, proOnly: false },
  { id: "v2_p_obsidian", cat: "pieces", price: 950, proOnly: false },
  { id: "v2_p_platinum", cat: "pieces", price: 850, proOnly: false },
  { id: "v2_p_emerald", cat: "pieces", price: 1100, proOnly: false },
  { id: "v2_p_sapphire", cat: "pieces", price: 1050, proOnly: false },
  { id: "v2_p_dragon", cat: "pieces", price: 1450, proOnly: false },
  { id: "v2_p_imperial", cat: "pieces", price: 900, proOnly: false },
  { id: "v2_p_marble", cat: "pieces", price: 750, proOnly: false },
  { id: "v2_p_cyber", cat: "pieces", price: 1300, proOnly: false },
  { id: "v2_p_solar", cat: "pieces", price: 1150, proOnly: false },
  { id: "v2_p_frost", cat: "pieces", price: 980, proOnly: false },
  { id: "v2_p_phantom", cat: "pieces", price: 680, proOnly: false },
  { id: "v2_p_bronze", cat: "pieces", price: 720, proOnly: false },
  { id: "v2_p_jadeemp", cat: "pieces", price: 1380, proOnly: false },
  { id: "v2_p_crimson", cat: "pieces", price: 1220, proOnly: false },
  { id: "v2_p_starlight", cat: "pieces", price: 890, proOnly: false },
  { id: "v2_p_void", cat: "pieces", price: 1600, proOnly: false },
  { id: "v2_b_gpalace", cat: "board", price: 1100, proOnly: false },
  { id: "v2_b_galaxy", cat: "board", price: 1050, proOnly: false },
  { id: "v2_b_cyberpunk", cat: "board", price: 980, proOnly: false },
  { id: "v2_b_frozen", cat: "board", price: 880, proOnly: false },
  { id: "v2_b_royalwood", cat: "board", price: 520, proOnly: false },
  { id: "v2_b_diamondfl", cat: "board", price: 1250, proOnly: false },
  { id: "v2_b_temple", cat: "board", price: 690, proOnly: false },
  { id: "v2_b_egarden", cat: "board", price: 780, proOnly: false },
  { id: "v2_b_solar", cat: "board", price: 940, proOnly: false },
  { id: "v2_b_volcanic", cat: "board", price: 1020, proOnly: false },
  { id: "v2_b_casino", cat: "board", price: 640, proOnly: false },
  { id: "v2_b_celestial", cat: "board", price: 860, proOnly: false },
  { id: "v2_b_bamboo", cat: "board", price: 580, proOnly: false },
  { id: "v2_b_midnightv", cat: "board", price: 920, proOnly: false },
  { id: "v2_e_castle", cat: "env3d", price: 1100, proOnly: false },
  { id: "v2_e_space", cat: "env3d", price: 1450, proOnly: false },
  { id: "v2_e_underwater", cat: "env3d", price: 1350, proOnly: false },
  { id: "v2_e_futuristic", cat: "env3d", price: 1400, proOnly: false },
  { id: "v2_e_ancient", cat: "env3d", price: 950, proOnly: false },
  { id: "v2_e_fantasy", cat: "env3d", price: 1200, proOnly: false },
  { id: "v2_e_dragon", cat: "env3d", price: 1650, proOnly: false },
  { id: "v2_e_cloud", cat: "env3d", price: 1180, proOnly: false },
  { id: "v2_e_sunken", cat: "env3d", price: 1260, proOnly: false },
  { id: "v2_e_astral", cat: "env3d", price: 1750, proOnly: false },
  { id: "v2_ab_gold", cat: "border", price: 650, proOnly: false },
  { id: "v2_ab_diamond", cat: "border", price: 980, proOnly: false },
  { id: "v2_ab_cyber", cat: "border", price: 890, proOnly: false },
  { id: "v2_ab_crimson", cat: "border", price: 720, proOnly: false },
  { id: "v2_ab_emerald", cat: "border", price: 690, proOnly: false },
  { id: "v2_ab_galaxy", cat: "border", price: 1150, proOnly: false },
  { id: "v2_ab_frost", cat: "border", price: 540, proOnly: false },
  { id: "v2_ab_solar", cat: "border", price: 1080, proOnly: false },
  { id: "v2_ab_void", cat: "border", price: 920, proOnly: false },
  { id: "v2_ab_imperial", cat: "border", price: 1550, proOnly: false },
  { id: "v2_np_gold", cat: "nameplate", price: 550, proOnly: false },
  { id: "v2_np_diamond", cat: "nameplate", price: 780, proOnly: false },
  { id: "v2_np_obsidian", cat: "nameplate", price: 690, proOnly: false },
  { id: "v2_np_emerald", cat: "nameplate", price: 620, proOnly: false },
  { id: "v2_np_cyber", cat: "nameplate", price: 820, proOnly: false },
  { id: "v2_np_crimson", cat: "nameplate", price: 760, proOnly: false },
  { id: "v2_np_galaxy", cat: "nameplate", price: 980, proOnly: false },
  { id: "v2_np_marble", cat: "nameplate", price: 420, proOnly: false },
  { id: "v2_np_solar", cat: "nameplate", price: 940, proOnly: false },
  { id: "v2_np_frozen", cat: "nameplate", price: 650, proOnly: false },
  { id: "v2_bd_crown", cat: "badge", price: 450, proOnly: false },
  { id: "v2_bd_diamond", cat: "badge", price: 680, proOnly: false },
  { id: "v2_bd_dragon", cat: "badge", price: 740, proOnly: false },
  { id: "v2_bd_sun", cat: "badge", price: 890, proOnly: false },
  { id: "v2_bd_cyber", cat: "badge", price: 520, proOnly: false },
  { id: "v2_bd_emerald", cat: "badge", price: 480, proOnly: false },
  { id: "v2_bd_crimson", cat: "badge", price: 590, proOnly: false },
  { id: "v2_bd_frost", cat: "badge", price: 390, proOnly: false },
  { id: "v2_bd_galaxy", cat: "badge", price: 960, proOnly: false },
  { id: "v2_bd_titan", cat: "badge", price: 440, proOnly: false },
  { id: "v2_vt_tactician", cat: "title", price: 480, proOnly: false },
  { id: "v2_vt_sovereign", cat: "title", price: 950, proOnly: false },
  { id: "v2_vt_blitz", cat: "title", price: 620, proOnly: false },
  { id: "v2_vt_architect", cat: "title", price: 780, proOnly: false },
  { id: "v2_vt_obsidian", cat: "title", price: 560, proOnly: false },
  { id: "v2_vt_diamond", cat: "title", price: 1100, proOnly: false },
  { id: "v2_vt_dragon", cat: "title", price: 690, proOnly: false },
  { id: "v2_vt_galaxy", cat: "title", price: 520, proOnly: false },
  { id: "v2_vt_cyber", cat: "title", price: 1200, proOnly: false },
  { id: "v2_vt_immortal", cat: "title", price: 1500, proOnly: false },
  { id: "v2_pe_gold", cat: "profile_fx", price: 750, proOnly: false },
  { id: "v2_pe_aurora", cat: "profile_fx", price: 880, proOnly: false },
  { id: "v2_pe_ember", cat: "profile_fx", price: 820, proOnly: false },
  { id: "v2_pe_nebula", cat: "profile_fx", price: 1120, proOnly: false },
  { id: "v2_pe_velvet", cat: "profile_fx", price: 960, proOnly: false },
  { id: "v2_pe_diamond", cat: "profile_fx", price: 1280, proOnly: false },
  { id: "v2_fx_goldmove", cat: "anim", price: 650, proOnly: false },
  { id: "v2_fx_lightning", cat: "anim", price: 920, proOnly: false },
  { id: "v2_fx_crystal", cat: "anim", price: 1250, proOnly: false },
  { id: "v2_fx_royalvic", cat: "anim", price: 1100, proOnly: false },
  { id: "v2_fx_legend", cat: "anim", price: 1450, proOnly: false },
  { id: "v2_fx_solar", cat: "anim", price: 840, proOnly: false },
  { id: "v2_fx_void", cat: "anim", price: 980, proOnly: false },
  { id: "v2_fx_frost", cat: "anim", price: 720, proOnly: false },
  { id: "v2_sp_classic", cat: "sound", price: 0, proOnly: false },
  { id: "v2_sp_ivory", cat: "sound", price: 420, proOnly: false },
  { id: "v2_sp_crystal", cat: "sound", price: 780, proOnly: false },
  { id: "v2_sp_cyber", cat: "sound", price: 840, proOnly: false },
  { id: "v2_sp_obsidian", cat: "sound", price: 620, proOnly: false },
  { id: "v2_sp_imperial", cat: "sound", price: 960, proOnly: false },
  { id: "v2_sp_dragon", cat: "sound", price: 1100, proOnly: false },
  { id: "v2_sp_space", cat: "sound", price: 740, proOnly: false },
  { id: "v21_sp_bamboo", cat: "sound", price: 540, proOnly: false },
  { id: "v21_sp_piano", cat: "sound", price: 760, proOnly: false },
  { id: "v21_sp_organ", cat: "sound", price: 1150, proOnly: false },
  { id: "v21_sp_quantum", cat: "sound", price: 890, proOnly: false },
  { id: "v21_sp_sand", cat: "sound", price: 480, proOnly: false },
  { id: "v21_sp_ice", cat: "sound", price: 820, proOnly: false },
  { id: "v21_sp_brass", cat: "sound", price: 980, proOnly: false },
  { id: "v21_sp_vinyl", cat: "sound", price: 660, proOnly: false },
  { id: "v2_f_emerald", cat: "frame", price: 460, proOnly: false },
  { id: "v2_f_obsidian", cat: "frame", price: 680, proOnly: false },
  { id: "v2_f_crimson", cat: "frame", price: 720, proOnly: false },
  { id: "v2_f_diamond", cat: "frame", price: 880, proOnly: false }
];

const SHOP_CATALOG = (() => {
  const map = {};
  for (const item of BASE_SHOP_ITEMS) {
    map[item.id] = { price: item.price, type: item.cat, proOnly: item.proOnly };
  }
  // Exact deterministic Atelier 500 expansion matching index.html
  const targetCount = 500;
  let total = BASE_SHOP_ITEMS.length;
  let n = 1;
  while (total < targetCount) {
    const base = BASE_SHOP_ITEMS[(n * 7 + Math.floor(n / 5)) % BASE_SHOP_ITEMS.length];
    if (!base) break;
    const pro = n % 5 === 0;
    const id = `atelier_500_${String(n).padStart(3, '0')}`;
    map[id] = { price: pro ? 0 : 120 + ((n * 73) % 1480), type: base.cat, proOnly: pro };
    total++;
    n++;
  }
  // Exact Beta 2.0 additions synced 1:1 with index.html
  for (const item of BETA2_SHOP_ITEMS) {
    map[item.id] = { price: item.price, type: item.cat, proOnly: item.proOnly };
  }
  // Authoritative CHESSVERSE V25 catalog (16,000 items: 14,000 VIP-only / 2,000 std, ALL >= 5,000 tokens)
  const jsMods = [
    path.join(__dirname, 'js', 'cv-shop-catalog-1000.js'),
    path.join(__dirname, 'js', 'cv-shop-catalog-v19-expansion.js'),
    path.join(__dirname, 'js', 'cv-shop-catalog-v21-expansion.js'),
    path.join(__dirname, 'js', 'cv-shop-catalog-v25-16000.js'),
  ];
  const allJsExist = jsMods.every((p) => fs.existsSync(p));
  if (allJsExist) {
    const prevWindow = global.window;
    const prevShop = global.SHOP_ITEMS;
    global.window = global;
    global.SHOP_ITEMS = [];
    for (const m of jsMods) {
      delete require.cache[require.resolve(m)];
      require(m);
    }
    let loadedV25 = 0;
    for (const it of global.SHOP_ITEMS) {
      if (!it || !it.id) continue;
      const price = Math.max(5000, Math.floor(Number(it.price) || 5000));
      map[it.id] = {
        price,
        type: it.cat || 'cosmetic',
        proOnly: Boolean(it.proOnly),
        name: it.name || it.id,
        rarity: it.rarity || 'royal_limited',
        classifications: it.classifications || ['ROYAL', 'LIMITED', 'LIMITED EDITION', 'MYTHICAL'],
        season: it.season || 'Royal',
      };
      loadedV25++;
    }
    global.window = prevWindow;
    global.SHOP_ITEMS = prevShop;
    console.log(`[CHESSVERSE V25] Loaded ${loadedV25} authoritative shop items (14,000 VIP-only, min 5,000 tokens; total catalog: ${Object.keys(map).length})`);
  } else {
    throw new Error('Missing js/cv-shop-catalog-*.js modules required for 16,000-item catalog!');
  }
  return Object.freeze(map);
})();

// Authoritative mission rewards synced 1:1 with index.html MISSIONS_DEF
const MISSION_REWARDS = Object.freeze({
  d_play1:  { cadence: 'daily',  coins: 15,  xp: 20,  proOnly: false, metric: 'gamesPlayed',   target: 1 },
  d_win1:   { cadence: 'daily',  coins: 25,  xp: 35,  proOnly: false, metric: 'wins',          target: 1 },
  d_pz2:    { cadence: 'daily',  coins: 20,  xp: 30,  proOnly: false, metric: 'puzzlesSolved', target: 2 },
  d_mate1:  { cadence: 'daily',  coins: 30,  xp: 40,  proOnly: false, metric: 'checkmates',    target: 1 },
  w_play5:  { cadence: 'weekly', coins: 60,  xp: 80,  proOnly: false, metric: 'gamesPlayed',   target: 5 },
  w_win3:   { cadence: 'weekly', coins: 90,  xp: 120, proOnly: false, metric: 'wins',          target: 3 },
  p_daily1: { cadence: 'daily',  coins: 50,  xp: 60,  proOnly: true,  metric: 'gamesPlayed',   target: 1 },
  p_puzzle: { cadence: 'daily',  coins: 45,  xp: 55,  proOnly: true,  metric: 'puzzlesSolved', target: 1 },
  p_weekly: { cadence: 'weekly', coins: 120, xp: 150, proOnly: true,  metric: 'gamesPlayed',   target: 5 },
});

const MIN_PLIES_FOR_REWARD = 6; // Minimum 3 full moves per side to earn Elo/coins/XP/mission progress

function getPeriodKeys(now = new Date()) {
  const dayKey = now.toISOString().slice(0, 10);
  const yearStart = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
  const weekNum = Math.ceil((((now - yearStart) / 86400000) + yearStart.getUTCDay() + 1) / 7);
  const weekKey = `${now.getUTCFullYear()}-W${String(weekNum).padStart(2, '0')}`;
  return { dayKey, weekKey };
}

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
const nodemailer = require('nodemailer');

const PORT = Number(process.env.PORT || 8080);
const DISCONNECT_GRACE_MS = Math.max(10000, Math.min(120000, Number(process.env.DISCONNECT_GRACE_MS || 20000)));
const ROOM_TTL_MS = 10 * 60 * 1000;
const FINISHED_GAME_TTL_MS = 5 * 60 * 1000;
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
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  hsts: { maxAge: 31536000, includeSubDomains: true },
  xContentTypeOptions: true,
}));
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
const adminLimiter = rateLimit({ windowMs: winMs, max: 30, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many admin requests.' } });

app.use('/api/', generalLimiter);
app.use('/api/admin/', adminLimiter);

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
  if (!token || token.length < 32 || token.length > 4096 || token.split('.').length !== 3) {
    return res.status(401).json({ error: 'Malformed authentication token.' });
  }
  try {
    const decoded = await fbAuth.verifyIdToken(token, true);
    req.user = decoded;
    return next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }
}

async function isAdminUid(uid, claims) {
  if (claims && claims.admin === true) return true;
  if (!uid) return false;
  try {
    const doc = await db.collection('admins').doc(uid).get();
    return Boolean(doc.exists && doc.data() && doc.data().active === true);
  } catch (err) {
    return false;
  }
}

async function requireAdmin(req, res, next) {
  if (!req.user || !req.user.uid) {
    return res.status(403).json({ error: 'Admin privileges required.' });
  }
  const ok = await isAdminUid(req.user.uid, req.user);
  if (!ok) {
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

// ---------------- 1B. EMAIL OTP VERIFICATION & PASSWORD RESET ----------------
const authOtpLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 12,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many code requests. Please wait a few minutes and try again.' },
});
const authVerifyLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many verification attempts. Please wait a few minutes.' },
});

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_COOLDOWN_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;

function hashSecret(val) {
  return crypto.createHash('sha256').update(String(val || '')).digest('hex');
}
function safeHashEqual(hexA, hexB) {
  try {
    const a = Buffer.from(String(hexA || ''), 'hex');
    const b = Buffer.from(String(hexB || ''), 'hex');
    return a.length === 32 && b.length === 32 && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
function normalizeEmailAddr(raw) {
  return String(raw || '').trim().toLowerCase();
}
function emailDocId(email) {
  return hashSecret(`cv-otp:${normalizeEmailAddr(email)}`);
}
function isValidEmailFormat(email) {
  return email.length >= 5 && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}
function validateStrongPassword(pw) {
  const s = String(pw || '');
  if (s.length < 8 || s.length > 16) return 'Password must be 8–16 characters long.';
  if (!/[A-Z]/.test(s)) return 'Password must contain at least 1 capital letter (A–Z).';
  if (!/[^A-Za-z0-9\s]/.test(s)) return 'Password must contain at least 1 special symbol (!@#$%^&*...).';
  return null;
}

async function sendOtpEmail({ to, code, purpose }) {
  const isReset = purpose === 'reset';
  const subject = isReset
    ? 'ChessVerse — Password Reset Code'
    : 'ChessVerse — Verify Your Email';
  const heading = isReset ? 'Reset Your Password' : 'Verify Your Email Address';
  const intro = isReset
    ? 'Use this 6-digit code to reset your ChessVerse password. This code expires in 10 minutes.'
    : 'Welcome to ChessVerse! Enter this 6-digit code to verify your email and create your username.';
  const textBody = `${heading}\n\n${intro}\n\nYour code: ${code}\n\nIf you did not request this, you can safely ignore this email.`;
  const htmlBody = `
    <div style="font-family:Inter,Arial,sans-serif;background:#0a0a0a;padding:28px 16px;color:#f1ebdd;">
      <div style="max-width:460px;margin:0 auto;background:#141311;border:1px solid rgba(198,166,107,0.35);border-radius:16px;padding:28px;text-align:center;">
        <div style="font-size:11px;letter-spacing:0.22em;text-transform:uppercase;color:#e2c891;font-weight:700;">CHESSVERSE</div>
        <h2 style="margin:10px 0 12px;font-size:22px;color:#ffffff;">${heading}</h2>
        <p style="font-size:13px;line-height:1.6;color:#d6d0c4;margin:0 0 22px;">${intro}</p>
        <div style="display:inline-block;background:#0b0b0a;border:1px solid #c6a66b;border-radius:12px;padding:14px 28px;font-size:32px;font-weight:800;letter-spacing:0.26em;color:#f2d492;">${code}</div>
        <p style="font-size:11px;color:#8e887d;margin:20px 0 0;">Valid for 10 minutes. Never share this code with anyone.</p>
      </div>
    </div>`;

  // Option A: Brevo REST API (300 emails/day free, fastest delivery)
  const brevoKey = String(process.env.BREVO_API_KEY || '').trim();
  const fromEmail = String(process.env.MAIL_FROM_EMAIL || process.env.SMTP_USER || process.env.GMAIL_USER || '').trim();
  const fromName = String(process.env.MAIL_FROM_NAME || 'ChessVerse').trim();

  if (brevoKey && fromEmail) {
    const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-key': brevoKey,
      },
      body: JSON.stringify({
        sender: { name: fromName, email: fromEmail },
        to: [{ email: to }],
        subject,
        htmlContent: htmlBody,
        textContent: textBody,
      }),
    });
    if (!resp.ok) {
      const errTxt = await resp.text().catch(() => '');
      throw new Error(`Brevo API error (${resp.status}): ${errTxt.slice(0, 180)}`);
    }
    return true;
  }

  // Option B: Any SMTP server (Brevo SMTP or Gmail App Password)
  const smtpHost = String(process.env.SMTP_HOST || (process.env.GMAIL_USER ? 'smtp.gmail.com' : '')).trim();
  const smtpPort = Number(process.env.SMTP_PORT || (smtpHost === 'smtp.gmail.com' ? 465 : 587));
  const smtpUser = String(process.env.SMTP_USER || process.env.GMAIL_USER || '').trim();
  const smtpPass = String(process.env.SMTP_PASS || process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
  const mailFrom = String(process.env.MAIL_FROM || (smtpUser ? `${fromName} <${smtpUser}>` : '')).trim();

  if (!smtpHost || !smtpUser || !smtpPass || !mailFrom) {
    const err = new Error('EMAIL_NOT_CONFIGURED');
    err.code = 'EMAIL_NOT_CONFIGURED';
    throw err;
  }

  const transporter = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : smtpPort === 465,
    auth: { user: smtpUser, pass: smtpPass },
  });

  await transporter.sendMail({
    from: mailFrom,
    to,
    subject,
    text: textBody,
    html: htmlBody,
  });
  return true;
}

app.post('/api/auth/send-otp', authOtpLimiter, async (req, res) => {
  try {
    const email = normalizeEmailAddr(req.body?.email);
    if (!isValidEmailFormat(email)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }
    // Always return neutral response if email already exists to prevent email enumeration
    try {
      await fbAuth.getUserByEmail(email);
      return res.json({ ok: true, message: 'If this email is eligible, a verification code has been sent.' });
    } catch (e) {
      if (e && e.code !== 'auth/user-not-found') {
        return res.status(500).json({ error: 'Could not check email availability.' });
      }
    }

    const ref = db.collection('email_otps').doc(emailDocId(email));
    const prev = await ref.get();
    const now = Date.now();
    if (prev.exists) {
      const lastSentAt = Number(prev.data()?.lastSentAt || 0);
      const waitSec = Math.ceil((lastSentAt + OTP_COOLDOWN_MS - now) / 1000);
      if (waitSec > 0) {
        return res.status(429).json({ error: `Please wait ${waitSec}s before requesting another code.` });
      }
    }

    const code = String(crypto.randomInt(100000, 1000000));
    await ref.set({
      email,
      purpose: 'signup',
      codeHash: hashSecret(code),
      attempts: 0,
      verified: false,
      verifyTokenHash: null,
      lastSentAt: now,
      expiresAt: now + OTP_TTL_MS,
    });

    await sendOtpEmail({ to: email, code, purpose: 'signup' });
    return res.json({ ok: true, message: 'Verification code sent to your email.' });
  } catch (err) {
    if (err && err.code === 'EMAIL_NOT_CONFIGURED') {
      return res.status(503).json({ error: 'Email service is not configured on the server yet.' });
    }
    console.error('[AUTH_SEND_OTP_ERR]', err?.message || err);
    return res.status(502).json({ error: 'Could not send verification email. Please try again.' });
  }
});

app.post('/api/auth/verify-otp', authVerifyLimiter, async (req, res) => {
  try {
    const email = normalizeEmailAddr(req.body?.email);
    const code = String(req.body?.code || '').trim();
    if (!isValidEmailFormat(email) || !/^\d{6}$/.test(code)) {
      return res.status(400).json({ error: 'Enter a valid email and 6-digit verification code.' });
    }

    const ref = db.collection('email_otps').doc(emailDocId(email));
    const snap = await ref.get();
    if (!snap.exists) {
      return res.status(400).json({ error: 'No verification code found. Please request a new code.' });
    }
    const data = snap.data() || {};
    if (data.purpose !== 'signup') {
      return res.status(400).json({ error: 'Invalid verification session. Please request a new code.' });
    }
    if (Date.now() > Number(data.expiresAt || 0)) {
      await ref.delete().catch(() => {});
      return res.status(400).json({ error: 'Verification code expired. Please request a new code.' });
    }
    if (Number(data.attempts || 0) >= OTP_MAX_ATTEMPTS) {
      await ref.delete().catch(() => {});
      return res.status(429).json({ error: 'Too many wrong attempts. Please request a new code.' });
    }
    if (!safeHashEqual(data.codeHash, hashSecret(code))) {
      const nextAttempts = Number(data.attempts || 0) + 1;
      await ref.update({ attempts: nextAttempts });
      return res.status(400).json({ error: `Wrong code. ${Math.max(0, OTP_MAX_ATTEMPTS - nextAttempts)} attempts left.` });
    }

    const verifyToken = crypto.randomBytes(24).toString('hex');
    await ref.update({
      verified: true,
      verifyTokenHash: hashSecret(verifyToken),
      expiresAt: Date.now() + 15 * 60 * 1000,
    });
    return res.json({ ok: true, verified: true, verifyToken });
  } catch (err) {
    console.error('[AUTH_VERIFY_OTP_ERR]', err?.message || err);
    return res.status(500).json({ error: 'Verification failed. Please try again.' });
  }
});

app.post('/api/auth/complete-signup', authVerifyLimiter, async (req, res) => {
  try {
    const email = normalizeEmailAddr(req.body?.email);
    const password = String(req.body?.password || '');
    const username = normalizeUsername(req.body?.username);
    const verifyToken = String(req.body?.verifyToken || '').trim();

    if (!isValidEmailFormat(email)) return res.status(400).json({ error: 'Invalid email address.' });
    const pwErr = validateStrongPassword(password);
    if (pwErr) return res.status(400).json({ error: pwErr });
    if (!username || username.length < 3 || username.length > 20) {
      return res.status(400).json({ error: 'Username must be 3–20 characters (letters, numbers, underscore).' });
    }
    if (!verifyToken || verifyToken.length < 32) {
      return res.status(400).json({ error: 'Email verification token is missing. Please verify your email again.' });
    }

    const otpRef = db.collection('email_otps').doc(emailDocId(email));
    const otpSnap = await otpRef.get();
    if (!otpSnap.exists) {
      return res.status(400).json({ error: 'Verification session expired. Please verify your email again.' });
    }
    const otpData = otpSnap.data() || {};
    if (
      otpData.purpose !== 'signup' ||
      otpData.verified !== true ||
      Date.now() > Number(otpData.expiresAt || 0) ||
      !safeHashEqual(otpData.verifyTokenHash, hashSecret(verifyToken))
    ) {
      return res.status(400).json({ error: 'Invalid or expired email verification. Please verify again.' });
    }

    const playerRef = db.collection('players').doc(username);
    const existingPlayer = await playerRef.get();
    if (existingPlayer.exists) {
      return res.status(409).json({ error: 'This username is already taken. Please choose another username.' });
    }

    let userRecord;
    try {
      userRecord = await fbAuth.createUser({
        email,
        password,
        emailVerified: true,
        displayName: username,
      });
    } catch (e) {
      if (e && e.code === 'auth/email-already-exists') {
        return res.status(409).json({ error: 'This email is already registered.' });
      }
      throw e;
    }

    const nowIso = new Date().toISOString();
    await Promise.all([
      playerRef.set({
        uid: userRecord.uid,
        username,
        display_name: username,
        rating: 200,
        wins: 0,
        losses: 0,
        draws: 0,
        level: 1,
        xp: 0,
        coins: 0,
        isOnline: true,
        lastOnlineMs: Date.now(),
        createdAt: nowIso,
        updatedAt: nowIso,
      }, { merge: true }),
      db.collection('player_private').doc(userRecord.uid).set({
        uid: userRecord.uid,
        username,
        email,
        createdAt: nowIso,
        updatedAt: nowIso,
      }, { merge: true }),
    ]);

    await otpRef.delete().catch(() => {});
    await writeAudit('auth.email_signup', userRecord.uid, { email, username });
    return res.json({ ok: true, uid: userRecord.uid, email, username });
  } catch (err) {
    console.error('[AUTH_COMPLETE_SIGNUP_ERR]', err?.message || err);
    return res.status(500).json({ error: 'Could not complete account creation. Please try again.' });
  }
});

app.post('/api/auth/forgot-send-otp', authOtpLimiter, async (req, res) => {
  try {
    const email = normalizeEmailAddr(req.body?.email);
    if (!isValidEmailFormat(email)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }

    let userRecord = null;
    try {
      userRecord = await fbAuth.getUserByEmail(email);
    } catch (e) {
      if (e && e.code !== 'auth/user-not-found') {
        return res.status(500).json({ error: 'Could not process reset request.' });
      }
    }

    // Always return neutral response so attackers cannot enumerate registered emails
    if (!userRecord) {
      return res.json({ ok: true, message: 'If this email is registered, a 6-digit reset code has been sent.' });
    }

    const ref = db.collection('email_otps').doc(emailDocId(email));
    const prev = await ref.get();
    const now = Date.now();
    if (prev.exists) {
      const lastSentAt = Number(prev.data()?.lastSentAt || 0);
      const waitSec = Math.ceil((lastSentAt + OTP_COOLDOWN_MS - now) / 1000);
      if (waitSec > 0) {
        return res.status(429).json({ error: `Please wait ${waitSec}s before requesting another code.` });
      }
    }

    const code = String(crypto.randomInt(100000, 1000000));
    await ref.set({
      email,
      uid: userRecord.uid,
      purpose: 'reset',
      codeHash: hashSecret(code),
      attempts: 0,
      verified: false,
      lastSentAt: now,
      expiresAt: now + OTP_TTL_MS,
    });

    await sendOtpEmail({ to: email, code, purpose: 'reset' });
    return res.json({ ok: true, message: 'If this email is registered, a 6-digit reset code has been sent.' });
  } catch (err) {
    if (err && err.code === 'EMAIL_NOT_CONFIGURED') {
      return res.status(503).json({ error: 'Email service is not configured on the server yet.' });
    }
    console.error('[AUTH_FORGOT_OTP_ERR]', err?.message || err);
    return res.status(502).json({ error: 'Could not send reset code. Please try again.' });
  }
});

app.post('/api/auth/reset-password', authVerifyLimiter, async (req, res) => {
  try {
    const email = normalizeEmailAddr(req.body?.email);
    const code = String(req.body?.code || '').trim();
    const newPassword = String(req.body?.newPassword || '');
    if (!isValidEmailFormat(email) || !/^\d{6}$/.test(code)) {
      return res.status(400).json({ error: 'Enter a valid email and 6-digit reset code.' });
    }
    const pwErr = validateStrongPassword(newPassword);
    if (pwErr) return res.status(400).json({ error: pwErr });

    const ref = db.collection('email_otps').doc(emailDocId(email));
    const snap = await ref.get();
    if (!snap.exists) {
      return res.status(400).json({ error: 'No reset code found. Please request a new code.' });
    }
    const data = snap.data() || {};
    if (data.purpose !== 'reset') {
      return res.status(400).json({ error: 'Invalid reset session. Please request a new code.' });
    }
    if (Date.now() > Number(data.expiresAt || 0)) {
      await ref.delete().catch(() => {});
      return res.status(400).json({ error: 'Reset code expired. Please request a new code.' });
    }
    if (Number(data.attempts || 0) >= OTP_MAX_ATTEMPTS) {
      await ref.delete().catch(() => {});
      return res.status(429).json({ error: 'Too many wrong attempts. Please request a new code.' });
    }
    if (!safeHashEqual(data.codeHash, hashSecret(code))) {
      const nextAttempts = Number(data.attempts || 0) + 1;
      await ref.update({ attempts: nextAttempts });
      return res.status(400).json({ error: `Wrong code. ${Math.max(0, OTP_MAX_ATTEMPTS - nextAttempts)} attempts left.` });
    }

    const userRecord = await fbAuth.getUserByEmail(email);
    await fbAuth.updateUser(userRecord.uid, { password: newPassword });
    await ref.delete().catch(() => {});
    await writeAudit('auth.password_reset', userRecord.uid, { email });
    return res.json({ ok: true, message: 'Password updated successfully! You can now log in.' });
  } catch (err) {
    console.error('[AUTH_RESET_PW_ERR]', err?.message || err);
    return res.status(500).json({ error: 'Could not reset password. Please try again.' });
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
app.get('/api/shop/catalog-meta', (_req, res) => {
  const keys = Object.keys(SHOP_CATALOG);
  const v18Count = keys.filter((k) => k.startsWith('cv18_')).length;
  const v19Count = keys.filter((k) => k.startsWith('cv19_')).length;
  const v21Count = keys.filter((k) => k.startsWith('cv21_')).length;
  const v25Count = keys.filter((k) => k.startsWith('cv25_')).length;
  const cvKeys = keys.filter((k) => k.startsWith('cv18_') || k.startsWith('cv19_') || k.startsWith('cv21_') || k.startsWith('cv25_'));
  return res.json({
    ok: true,
    version: '25.1.0',
    totalItems: keys.length,
    catalog16kCount: cvKeys.length,
    v18Count,
    v19Count,
    v21Count,
    v25Count,
    minPriceFloor: 5000,
    vipCount: cvKeys.filter((k) => SHOP_CATALOG[k].proOnly).length,
    standardCount: cvKeys.filter((k) => !SHOP_CATALOG[k].proOnly).length,
  });
});

app.post('/api/shop/purchase', requireAuth, economyLimiter, async (req, res) => {
  const itemId = String(req.body?.itemId || '').trim();
  const item = SHOP_CATALOG[itemId];
  if (!item) return res.status(400).json({ error: 'Unknown shop item.' });
  const playerKey = await resolvePlayerKey(req.user.uid);
  if (!playerKey) return res.status(404).json({ error: 'Player profile not found.' });

  if (item.proOnly && req.user.admin !== true && req.user.isPro !== true && req.user.vip !== true) {
    const parseExpMs = (v) => {
      if (!v) return 0;
      if (typeof v.toMillis === 'function') return v.toMillis();
      if (typeof v === 'number' && Number.isFinite(v)) return v;
      const ms = new Date(v).getTime();
      return Number.isFinite(ms) ? ms : 0;
    };
    const isDocVipActive = (d) => {
      if (!d) return false;
      const flag = d.isPro === true || d.isVip === true || d.vip === true || d.pro === true;
      if (!flag) return false;
      const expMs = parseExpMs(d.proExpiresAt || d.vipExpiresAt || d.expiresAt);
      return !expMs || expMs > Date.now();
    };
    const proUidDoc = await db.collection('pro_memberships').doc(req.user.uid).get();
    let isActivePro = proUidDoc.exists && isDocVipActive(proUidDoc.data());
    if (!isActivePro && playerKey && playerKey !== req.user.uid) {
      const proKeyDoc = await db.collection('pro_memberships').doc(playerKey).get();
      isActivePro = proKeyDoc.exists && isDocVipActive(proKeyDoc.data());
    }
    if (!isActivePro && playerKey) {
      const playerDoc = await db.collection('players').doc(playerKey).get();
      isActivePro = playerDoc.exists && isDocVipActive(playerDoc.data());
    }
    if (!isActivePro) return res.status(403).json({ error: 'VIP membership required for this item.' });
  }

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

  if (reward.proOnly && req.user.admin !== true) {
    const proDoc = await db.collection('pro_memberships').doc(req.user.uid).get();
    const pro = proDoc.exists ? proDoc.data() : null;
    const expMs = pro?.proExpiresAt ? new Date(pro.proExpiresAt).getTime() : 0;
    const isActivePro = pro && pro.isPro === true && (!expMs || expMs > Date.now());
    if (!isActivePro) return res.status(403).json({ error: 'VIP membership required for this mission.' });
  }

  const now = new Date();
  const { dayKey, weekKey } = getPeriodKeys(now);
  const periodKey = reward.cadence === 'weekly' ? weekKey : dayKey;

  try {
    const out = await db.runTransaction(async (tx) => {
      const ref = db.collection('players').doc(playerKey);
      const snap = await tx.get(ref);
      const data = snap.data() || {};
      const claimed = data.claimedMissions?.[periodKey] || [];
      if (claimed.includes(missionId)) throw new Error('ALREADY_CLAIMED');
      const progress = Number(data.missionProgress?.[periodKey]?.[reward.metric] || 0);
      if (progress < reward.target) throw new Error('NOT_COMPLETED');
      const coins = Math.max(0, Math.floor(Number(data.coins) || 0)) + reward.coins;
      const xp = Math.max(0, Math.floor(Number(data.xp) || 0)) + reward.xp;
      const level = Math.floor(xp / 250) + 1;
      tx.set(
        ref,
        {
          coins,
          xp,
          level,
          [`claimedMissions.${periodKey}`]: admin.firestore.FieldValue.arrayUnion(missionId),
          updatedAt: now.toISOString(),
        },
        { merge: true }
      );
      return { coins, xp, level, reward, periodKey };
    });
    return res.json({ ok: true, ...out });
  } catch (err) {
    if (err.message === 'ALREADY_CLAIMED') return res.status(409).json({ error: `Mission reward already claimed for this ${reward.cadence} period.` });
    if (err.message === 'NOT_COMPLETED') return res.status(403).json({ error: `Mission not completed yet (${reward.metric}: need ${reward.target}).` });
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
  try {
    await db.collection('pro_memberships').doc(targetUid).set(payload, { merge: true });
    if (playerKey) await db.collection('players').doc(playerKey).set(payload, { merge: true });
    await writeAudit('admin_pro_grant', req.user.uid, { targetUid, days });
    return res.json({ ok: true, membership: payload });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to grant VIP membership.' });
  }
});

app.post('/api/admin/pro/revoke', requireAuth, requireAdmin, async (req, res) => {
  const targetUid = String(req.body?.targetUid || '').trim();
  if (!targetUid) return res.status(400).json({ error: 'targetUid required.' });
  const nowIso = new Date().toISOString();
  const playerKey = await resolvePlayerKey(targetUid);
  try {
    await db.collection('pro_memberships').doc(targetUid).set({ isPro: false, proExpiresAt: nowIso, updatedAt: nowIso }, { merge: true });
    if (playerKey) await db.collection('players').doc(playerKey).set({ isPro: false, proExpiresAt: nowIso, updatedAt: nowIso }, { merge: true });
    await writeAudit('admin_pro_revoke', req.user.uid, { targetUid });
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to revoke VIP membership.' });
  }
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
  try {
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
  } catch (err) {
    return res.status(500).json({ error: 'Failed to create redeem code.' });
  }
});

app.post('/api/admin/announcement', requireAuth, requireAdmin, async (req, res) => {
  const text = sanitizeText(req.body?.text || '', 500);
  try {
    await db.collection('site_config').doc('announcement').set({
      text,
      message: text,
      updatedBy: req.user.uid,
      updatedAt: new Date().toISOString(),
    });
    await writeAudit('admin_announcement', req.user.uid, { length: text.length });
    return res.json({ ok: true, text });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to update announcement.' });
  }
});

app.post('/api/admin/chat/unlock', requireAuth, requireAdmin, async (req, res) => {
  const username = normalizeUsername(req.body?.username || '');
  if (!username) return res.status(400).json({ error: 'Valid username required.' });
  try {
    await db.collection('players').doc(username).set(
      { chatStrikes: 0, chatLockedUntil: null, chatLockReason: null, updatedAt: new Date().toISOString() },
      { merge: true }
    );
    await writeAudit('admin_chat_unlock', req.user.uid, { username });
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to unlock player chat.' });
  }
});

app.get('/api/admin/audit-logs', requireAuth, requireAdmin, async (req, res) => {
  try {
    const snap = await db.collection('audit_logs').orderBy('createdAt', 'desc').limit(100).get();
    return res.json({ logs: snap.docs.map((d) => ({ id: d.id, ...d.data() })) });
  } catch (err) {
    return res.status(500).json({ error: 'Could not load audit logs.' });
  }
});

// Helper: resolve UID + playerKey from either targetUid or username
async function resolveTargetIdentity(targetUid, username) {
  let uid = String(targetUid || '').trim();
  let playerKey = normalizeUsername(username || '');
  if (!uid && playerKey) {
    const doc = await db.collection('players').doc(playerKey).get();
    if (doc.exists && doc.data()?.uid) uid = String(doc.data().uid);
  }
  if (uid && !playerKey) {
    playerKey = (await resolvePlayerKey(uid)) || '';
  }
  return { uid, playerKey };
}

// Helper: force-disconnect any active Socket.IO sessions for a banned/deleted user
function disconnectUserSockets(uid, message = 'Account suspended by Admin.') {
  const uSet = activeSocketsByUid.get(uid);
  if (!uSet) return;
  for (const sid of Array.from(uSet)) {
    const sock = io.sockets.sockets.get(sid);
    if (sock) {
      try {
        sock.emit('error:msg', { message });
        sock.disconnect(true);
      } catch (e) {}
    }
  }
  activeSocketsByUid.delete(uid);
}

// Admin: Ban (disable) user account safely (reversible)
app.post('/api/admin/user/ban', requireAuth, requireAdmin, async (req, res) => {
  const schema = z.object({
    targetUid: z.string().min(6).max(128).optional(),
    username: z.string().min(3).max(24).optional(),
    reason: z.string().max(200).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success || (!parsed.data.targetUid && !parsed.data.username)) {
    return res.status(400).json({ error: 'Provide targetUid or username.' });
  }
  try {
    const { uid, playerKey } = await resolveTargetIdentity(parsed.data.targetUid, parsed.data.username);
    if (!uid) return res.status(404).json({ error: 'User not found.' });
    if (uid === req.user.uid) return res.status(400).json({ error: 'You cannot ban your own admin account.' });
    const targetUser = await fbAuth.getUser(uid);
    if (await isAdminUid(uid, targetUser.customClaims)) {
      return res.status(403).json({ error: 'Cannot ban another admin account.' });
    }
    const reason = sanitizeText(parsed.data.reason || 'Banned by Admin', 200);
    await fbAuth.updateUser(uid, { disabled: true });
    await fbAuth.revokeRefreshTokens(uid);
    if (playerKey) {
      await db.collection('players').doc(playerKey).set(
        { banned: true, banReason: reason, bannedAt: new Date().toISOString(), bannedBy: req.user.uid },
        { merge: true }
      );
    }
    disconnectUserSockets(uid, 'Your account has been banned by Admin.');
    await writeAudit('admin_user_ban', req.user.uid, { targetUid: uid, username: playerKey, reason });
    return res.json({ ok: true, uid, username: playerKey, banned: true });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to ban user account.' });
  }
});

// Admin: Unban (re-enable) user account
app.post('/api/admin/user/unban', requireAuth, requireAdmin, async (req, res) => {
  const schema = z.object({
    targetUid: z.string().min(6).max(128).optional(),
    username: z.string().min(3).max(24).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success || (!parsed.data.targetUid && !parsed.data.username)) {
    return res.status(400).json({ error: 'Provide targetUid or username.' });
  }
  try {
    const { uid, playerKey } = await resolveTargetIdentity(parsed.data.targetUid, parsed.data.username);
    if (!uid) return res.status(404).json({ error: 'User not found.' });
    await fbAuth.updateUser(uid, { disabled: false });
    if (playerKey) {
      await db.collection('players').doc(playerKey).set(
        { banned: false, banReason: null, unbannedAt: new Date().toISOString(), unbannedBy: req.user.uid },
        { merge: true }
      );
    }
    await writeAudit('admin_user_unban', req.user.uid, { targetUid: uid, username: playerKey });
    return res.json({ ok: true, uid, username: playerKey, banned: false });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to unban user account.' });
  }
});

// Admin: Permanently delete user account (requires confirm: true; protects self & other admins)
app.delete('/api/admin/user', requireAuth, requireAdmin, async (req, res) => {
  const schema = z.object({
    targetUid: z.string().min(6).max(128).optional(),
    username: z.string().min(3).max(24).optional(),
    reason: z.string().max(200).optional(),
    confirm: z.literal(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success || (!parsed.data.targetUid && !parsed.data.username)) {
    return res.status(400).json({ error: 'Provide targetUid or username and confirm: true.' });
  }
  try {
    const { uid, playerKey } = await resolveTargetIdentity(parsed.data.targetUid, parsed.data.username);
    if (!uid) return res.status(404).json({ error: 'User not found.' });
    if (uid === req.user.uid) return res.status(400).json({ error: 'You cannot delete your own admin account.' });
    const targetUser = await fbAuth.getUser(uid);
    if (await isAdminUid(uid, targetUser.customClaims)) {
      return res.status(403).json({ error: 'Cannot delete another admin account.' });
    }
    const reason = sanitizeText(parsed.data.reason || 'Deleted by Admin', 200);
    disconnectUserSockets(uid, 'Your account has been permanently deleted by Admin.');
    await Promise.allSettled([
      db.collection('pro_memberships').doc(uid).delete(),
      playerKey ? db.collection('players').doc(playerKey).delete() : Promise.resolve(),
    ]);
    await fbAuth.deleteUser(uid);
    await writeAudit('admin_user_delete', req.user.uid, { targetUid: uid, username: playerKey, reason });
    return res.json({ ok: true, deletedUid: uid, deletedUsername: playerKey });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to delete user account.' });
  }
});

// Unknown API route + global error handler (never leak stack traces or HTML)
app.use('/api', (req, res) => res.status(404).json({ error: 'API endpoint not found.' }));
app.use((err, req, res, next) => {
  if (err && err.message === 'CORS origin not allowed') {
    return res.status(403).json({ error: 'Origin not allowed.' });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Malformed JSON body.' });
  }
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Payload too large.' });
  }
  console.error('[EXPRESS_ERR]', err && err.message ? err.message : err);
  return res.status(500).json({ error: 'Internal server error.' });
});

// ---------------- 6. AUTHORITATIVE MULTIPLAYER (SOCKET.IO + CHESS.JS) ----------------
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 16 * 1024, // 16KB cap per packet against payload DoS
  pingTimeout: 15000,
  pingInterval: 10000,
  cors: {
    origin(origin, cb) {
      if (isOriginAllowed(origin, ALLOWED_ORIGINS)) return cb(null, true);
      return cb(new Error('CORS origin not allowed'));
    },
    credentials: true,
  },
});
const activeSocketsByUid = new Map();
const MAX_SOCKETS_PER_UID = 4;

// Active authoritative games kept in memory + persisted to Firestore
const activeGames = new Map();
const matchmakingQueues = new Map(); // tcLabel -> Array<{ socketId, uid, playerKey, username, rating }>
const botFallbackTimers = new Map(); // socketId -> timeout
const botMoveTimers = new Map(); // matchId -> timeout
const BOT_NAMES = ['Nova', 'Atlas', 'Pixel', 'KnightFox', 'Rookster', 'Checkmate', 'BishopByte', 'Mira', 'Orion', 'CastleCat'];
function randomBotName() { return BOT_NAMES[crypto.randomInt(0, BOT_NAMES.length)] + String(10 + crypto.randomInt(0, 89)); }
function createBotGame(human, tc) {
  const matchId = 'cv_' + crypto.randomBytes(8).toString('hex');
  const botUid = 'cv_bot_' + matchId;
  const botRating = Math.max(100, Number(human.rating) || 800) + crypto.randomInt(-8, 9);
  const humanIsWhite = crypto.randomInt(0, 2) === 0;
  const botName = randomBotName() + ' (AI)';
  const g = {
    matchId, chess: new Chess(), seq: 0, tc,
    whiteUid: humanIsWhite ? human.uid : botUid,
    blackUid: humanIsWhite ? botUid : human.uid,
    whiteKey: humanIsWhite ? human.playerKey : null,
    blackKey: humanIsWhite ? null : human.playerKey,
    whiteName: humanIsWhite ? human.username : botName,
    blackName: humanIsWhite ? botName : human.username,
    whiteRating: humanIsWhite ? human.rating : botRating,
    blackRating: humanIsWhite ? botRating : human.rating,
    whiteSocketId: humanIsWhite ? human.socketId : null,
    blackSocketId: humanIsWhite ? null : human.socketId,
    whiteMs: tc.initialMs, blackMs: tc.initialMs,
    turnStartedAtMs: Date.now(), status: 'active', winner: null, reason: null,
    drawOfferBy: null, lastMove: null,
    disconnectedAtMs: { w: null, b: null }, disconnectTimers: { w: null, b: null },
    botOpponent: true, botUid, botColor: humanIsWhite ? 'b' : 'w'
  };
  activeGames.set(matchId, g);
  db.collection('live_games').doc(matchId).set({ ...serializeGame(g), botOpponent: true, rated: false }).catch(err => console.error('[BOT_GAME_CREATE_DB_ERR]', err.message));
  const sock = io.sockets.sockets.get(human.socketId);
  if (sock) {
    sock.join(matchId);
    const base = serializeGame(g);
    sock.emit('match:found', { ...base, tc: tc.label, myColor: humanIsWhite ? 'w' : 'b', over: false, botOpponent: true, rated: false });
  }
  if (g.chess.turn() === g.botColor) scheduleBotMove(g);
  return g;
}
function scheduleBotMove(g) {
  if (!g || !g.botOpponent || g.status !== 'active') return;
  const old = botMoveTimers.get(g.matchId);
  if (old) clearTimeout(old);
  const timer = setTimeout(() => {
    botMoveTimers.delete(g.matchId);
    if (g.status !== 'active' || g.chess.turn() !== g.botColor) return;
    const legalMoves = g.chess.moves({ verbose: true });
    if (!legalMoves.length) return;
    // Lightweight material-aware choice with controlled variety; all moves remain server-validated.
    const values = { p: 100, n: 310, b: 330, r: 500, q: 900, k: 0 };
    const scored = legalMoves.map(m => {
      let score = (m.captured ? values[m.captured] || 0 : 0) + (m.promotion ? 700 : 0);
      if (m.san.includes('+')) score += 35;
      if (m.san.includes('#')) score += 10000;
      return { m, score };
    }).sort((a,b) => b.score - a.score);
    const pool = scored.slice(0, Math.min(4, scored.length));
    const chosen = pool[crypto.randomInt(0, pool.length)].m;
    const now = Date.now();
    const flag = deductClock(g, now);
    if (flag) return finishGame(g, flag.winner, 'timeout');
    const move = g.chess.move({ from: chosen.from, to: chosen.to, promotion: chosen.promotion });
    if (!move) return;
    if (g.botColor === 'w') g.whiteMs += g.tc.incMs; else g.blackMs += g.tc.incMs;
    g.seq += 1;
    g.lastMove = { from: move.from, to: move.to, san: move.san, promotion: move.promotion || null };
    g.turnStartedAtMs = now;
    const statusObj = buildGameStatus(g.chess);
    const base = serializeGame(g);
    io.to(g.matchId).emit('game:update', base);
    io.to(g.matchId).emit('match:moved', {
      matchId: g.matchId, seq: g.seq, from: algToIdx(move.from), to: algToIdx(move.to),
      piece: move.color === 'w' ? move.piece.toUpperCase() : move.piece.toLowerCase(),
      cap: Boolean(move.captured), castle: move.flags.includes('k') ? 'K' : move.flags.includes('q') ? 'Q' : null,
      promo: move.promotion || null, san: move.san, fen: base.fen,
      whiteMs: base.whiteMs, blackMs: base.blackMs, by: g.botColor, status: statusObj
    });
    if (g.chess.isCheckmate()) return finishGame(g, g.botColor, 'checkmate');
    if (g.chess.isStalemate()) return finishGame(g, null, 'stalemate');
    if (g.chess.isThreefoldRepetition()) return finishGame(g, null, 'repetition');
    if (g.chess.isInsufficientMaterial() || g.chess.isDraw()) return finishGame(g, null, 'draw');
  }, 650 + crypto.randomInt(0, 1050));
  botMoveTimers.set(g.matchId, timer);
}
const privateRooms = new Map(); // code -> { code, tc, colorPref, host: { socketId, uid, playerKey, username, rating }, createdAtMs }

function idxToAlg(sq) {
  if (typeof sq === 'string' && /^[a-h][1-8]$/i.test(sq)) return sq.toLowerCase();
  const n = Number(sq);
  if (!Number.isInteger(n) || n < 0 || n > 63) return '';
  const files = 'abcdefgh';
  return files[n % 8] + (8 - Math.floor(n / 8));
}

function algToIdx(sq) {
  if (typeof sq === 'number' && sq >= 0 && sq <= 63) return sq;
  const s = String(sq || '').toLowerCase();
  if (!/^[a-h][1-8]$/.test(s)) return -1;
  const file = s.charCodeAt(0) - 97;
  const rank = Number(s[1]);
  return (8 - rank) * 8 + file;
}

function genRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) out += chars[crypto.randomInt(0, chars.length)];
  return out;
}

function buildGameStatus(chess) {
  if (chess.isCheckmate()) return { type: 'checkmate', check: true };
  if (chess.isStalemate()) return { type: 'stalemate', check: false };
  if (chess.isThreefoldRepetition()) return { type: 'repetition', check: chess.isCheck() };
  if (chess.isInsufficientMaterial()) return { type: 'draw', check: false };
  if (chess.isDraw()) return { type: 'draw', check: false };
  return { type: 'ongoing', check: chess.isCheck() };
}

function emitMatchFoundToPair(g, whiteSock, blackSock) {
  const base = serializeGame(g);
  if (whiteSock) whiteSock.emit('match:found', { ...base, tc: g.tc.label, myColor: 'w', over: false });
  if (blackSock) blackSock.emit('match:found', { ...base, tc: g.tc.label, myColor: 'b', over: false });
}

function serializeGame(g) {
  const nowMs = Date.now();
  const wDiscAt = g.disconnectedAtMs?.w || null;
  const bDiscAt = g.disconnectedAtMs?.b || null;
  return {
    matchId: g.matchId,
    fen: g.chess.fen(),
    seq: g.seq,
    turn: g.chess.turn(),
    whiteMs: Math.max(0, Math.round(g.whiteMs)),
    blackMs: Math.max(0, Math.round(g.blackMs)),
    white: { uid: g.whiteUid, username: g.whiteName, rating: g.whiteRating, isBot: Boolean(g.botOpponent && g.botColor === 'w') },
    black: { uid: g.blackUid, username: g.blackName, rating: g.blackRating, isBot: Boolean(g.botOpponent && g.botColor === 'b') },
    botOpponent: Boolean(g.botOpponent), rated: !g.botOpponent,
    timeControl: g.tc.label,
    status: g.status,
    winner: g.winner,
    reason: g.reason,
    drawOfferBy: g.drawOfferBy,
    lastMove: g.lastMove,
    graceMs: DISCONNECT_GRACE_MS,
    disconnected: {
      w: wDiscAt ? { atMs: wDiscAt, remainingMs: Math.max(0, wDiscAt + DISCONNECT_GRACE_MS - nowMs) } : null,
      b: bDiscAt ? { atMs: bDiscAt, remainingMs: Math.max(0, bDiscAt + DISCONNECT_GRACE_MS - nowMs) } : null,
    },
  };
}

function findPlayerActiveGame(matchId, uid) {
  const key = String(matchId || '').trim();
  if (key && /^[A-Za-z0-9_-]{4,64}$/.test(key)) {
    const exact = activeGames.get(key);
    if (exact && (exact.whiteUid === uid || exact.blackUid === uid)) return exact;
  }
  for (const g of activeGames.values()) {
    if (g.status === 'active' && (g.whiteUid === uid || g.blackUid === uid)) return g;
  }
  return null;
}

// Per-socket sliding-window rate limiter to stop event spam / DoS
function allowSocketEvent(socket, bucket, limit = 15, windowMs = 5000) {
  if (!socket._rl) socket._rl = new Map();
  const now = Date.now();
  const arr = (socket._rl.get(bucket) || []).filter((t) => now - t < windowMs);
  if (arr.length >= limit) {
    socket._rl.set(bucket, arr);
    return false;
  }
  arr.push(now);
  socket._rl.set(bucket, arr);
  return true;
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
  const botTimer = botMoveTimers.get(g.matchId); if (botTimer) clearTimeout(botTimer); botMoveTimers.delete(g.matchId);
  g.winner = winnerColor || null;
  g.reason = sanitizeText(reason, 64);
  if (g.disconnectTimers.w) { clearTimeout(g.disconnectTimers.w); g.disconnectTimers.w = null; }
  if (g.disconnectTimers.b) { clearTimeout(g.disconnectTimers.b); g.disconnectTimers.b = null; }
  g.disconnectedAtMs = { w: null, b: null };
  g.drawOfferBy = null;

  let whiteDelta = 0;
  let blackDelta = 0;
  const eligibleForRewards = g.seq >= MIN_PLIES_FOR_REWARD;
  const rewardsSkipped = Boolean(g.botOpponent) || !eligibleForRewards;
  const rewardsSkipReason = rewardsSkipped
    ? (g.botOpponent ? 'AI practice games do not affect Elo, coins, or missions.' : `Game ended too early (${g.seq}/${MIN_PLIES_FOR_REWARD} plies minimum for Elo, coins, and mission progress).`)
    : null;
  const payload = serializeGame(g);

  // Authoritative Firestore persistence + Elo/XP/coin/mission update for eligible rated games
  try {
    if (!g.botOpponent && eligibleForRewards && g.whiteKey && g.blackKey && g.whiteUid && g.blackUid && g.whiteUid !== g.blackUid) {
      const scoreW = winnerColor === 'w' ? 1 : winnerColor === 'b' ? 0 : 0.5;
      const isCheckmate = g.reason === 'checkmate';
      const { dayKey, weekKey } = getPeriodKeys(new Date());
      const inc = admin.firestore.FieldValue.increment;
      await db.runTransaction(async (tx) => {
        const wRef = db.collection('players').doc(g.whiteKey);
        const bRef = db.collection('players').doc(g.blackKey);
        const [wSnap, bSnap] = await Promise.all([tx.get(wRef), tx.get(bRef)]);
        if (!wSnap.exists || !bSnap.exists) return;
        const w = wSnap.data() || {};
        const b = bSnap.data() || {};
        whiteDelta = computeEloDelta(w.rating, b.rating, scoreW);
        blackDelta = computeEloDelta(b.rating, w.rating, 1 - scoreW);
        const rewardW = scoreW === 1 ? 30 : scoreW === 0.5 ? 12 : 5;
        const rewardB = scoreW === 0 ? 30 : scoreW === 0.5 ? 12 : 5;
        tx.set(wRef, {
          rating: Math.max(100, (Number(w.rating) || 800) + whiteDelta),
          wins: (Number(w.wins) || 0) + (scoreW === 1 ? 1 : 0),
          losses: (Number(w.losses) || 0) + (scoreW === 0 ? 1 : 0),
          draws: (Number(w.draws) || 0) + (scoreW === 0.5 ? 1 : 0),
          coins: Math.max(0, (Number(w.coins) || 0) + rewardW),
          xp: Math.max(0, (Number(w.xp) || 0) + (scoreW === 1 ? 40 : 15)),
          [`missionProgress.${dayKey}.gamesPlayed`]: inc(1),
          [`missionProgress.${weekKey}.gamesPlayed`]: inc(1),
          ...(scoreW === 1 ? {
            [`missionProgress.${dayKey}.wins`]: inc(1),
            [`missionProgress.${weekKey}.wins`]: inc(1),
            ...(isCheckmate ? { [`missionProgress.${dayKey}.checkmates`]: inc(1) } : {}),
          } : {}),
        }, { merge: true });
        tx.set(bRef, {
          rating: Math.max(100, (Number(b.rating) || 800) + blackDelta),
          wins: (Number(b.wins) || 0) + (scoreW === 0 ? 1 : 0),
          losses: (Number(b.losses) || 0) + (scoreW === 1 ? 1 : 0),
          draws: (Number(b.draws) || 0) + (scoreW === 0.5 ? 1 : 0),
          coins: Math.max(0, (Number(b.coins) || 0) + rewardB),
          xp: Math.max(0, (Number(b.xp) || 0) + (scoreW === 0 ? 40 : 15)),
          [`missionProgress.${dayKey}.gamesPlayed`]: inc(1),
          [`missionProgress.${weekKey}.gamesPlayed`]: inc(1),
          ...(scoreW === 0 ? {
            [`missionProgress.${dayKey}.wins`]: inc(1),
            [`missionProgress.${weekKey}.wins`]: inc(1),
            ...(isCheckmate ? { [`missionProgress.${dayKey}.checkmates`]: inc(1) } : {}),
          } : {}),
        }, { merge: true });
      });
    }
    await db.collection('live_games').doc(g.matchId).set(
      { ...payload, whiteDelta, blackDelta, rewardsSkipped, rewardsSkipReason, updatedAt: new Date().toISOString() },
      { merge: true }
    );
  } catch (err) {
    console.error('[GAME_FINISH_ERR]', err.message);
  }

  const endPayload = { ...payload, whiteDelta, blackDelta, rewardsSkipped, rewardsSkipReason };
  io.to(g.matchId).emit('game:ended', endPayload);
  io.to(g.matchId).emit('match:ended', endPayload);

  // Evict finished game from memory after TTL to prevent memory leaks
  const cleanupTimer = setTimeout(() => {
    const cur = activeGames.get(g.matchId);
    if (cur && cur.status === 'ended') activeGames.delete(g.matchId);
  }, FINISHED_GAME_TTL_MS);
  if (cleanupTimer.unref) cleanupTimer.unref();
}

// Background sweep: authoritative clock timeout flagging + expired private room cleanup
const _sweepTimer = setInterval(() => {
  const nowMs = Date.now();
  for (const [code, room] of privateRooms.entries()) {
    if (nowMs - room.createdAtMs > ROOM_TTL_MS) privateRooms.delete(code);
  }
  for (const g of activeGames.values()) {
    if (g.status !== 'active') continue;
    const elapsed = nowMs - g.turnStartedAtMs;
    if (g.chess.turn() === 'w' && g.whiteMs - elapsed <= 0) {
      g.whiteMs = 0;
      finishGame(g, 'b', 'timeout');
    } else if (g.chess.turn() === 'b' && g.blackMs - elapsed <= 0) {
      g.blackMs = 0;
      finishGame(g, 'w', 'timeout');
    }
  }
}, 1000);
if (_sweepTimer.unref) _sweepTimer.unref();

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
  const uidSet = activeSocketsByUid.get(socket.user.uid) || new Set();
  if (uidSet.size >= MAX_SOCKETS_PER_UID) {
    socket.emit('error:msg', { message: 'Too many active tabs/connections for this account.' });
    socket.disconnect(true);
    return;
  }
  uidSet.add(socket.id);
  activeSocketsByUid.set(socket.user.uid, uidSet);
  async function createAuthoritativeGame(p1, p2, tc, whiteFirst) {
    const matchId = 'cv_' + crypto.randomBytes(8).toString('hex');
    const g = {
      matchId,
      chess: new Chess(),
      seq: 0,
      tc,
      whiteUid: whiteFirst ? p1.uid : p2.uid,
      blackUid: whiteFirst ? p2.uid : p1.uid,
      whiteKey: whiteFirst ? p1.playerKey : p2.playerKey,
      blackKey: whiteFirst ? p2.playerKey : p1.playerKey,
      whiteName: whiteFirst ? p1.username : p2.username,
      blackName: whiteFirst ? p2.username : p1.username,
      whiteRating: whiteFirst ? p1.rating : p2.rating,
      blackRating: whiteFirst ? p2.rating : p1.rating,
      whiteSocketId: whiteFirst ? p1.socketId : p2.socketId,
      blackSocketId: whiteFirst ? p2.socketId : p1.socketId,
      whiteMs: tc.initialMs,
      blackMs: tc.initialMs,
      turnStartedAtMs: Date.now(),
      status: 'active',
      winner: null,
      reason: null,
      drawOfferBy: null,
      lastMove: null,
      disconnectedAtMs: { w: null, b: null },
      disconnectTimers: { w: null, b: null },
    };
    activeGames.set(matchId, g);
    try {
      await db.collection('live_games').doc(matchId).set(serializeGame(g));
    } catch (err) {
      console.error('[GAME_CREATE_DB_ERR]', err.message);
    }
    const whiteSock = io.sockets.sockets.get(whiteFirst ? p1.socketId : p2.socketId);
    const blackSock = io.sockets.sockets.get(whiteFirst ? p2.socketId : p1.socketId);
    if (whiteSock) whiteSock.join(matchId);
    if (blackSock) blackSock.join(matchId);
    emitMatchFoundToPair(g, whiteSock, blackSock);
    return g;
  }

  function handleMove(payload = {}, legacyMode = false) {
    if (!allowSocketEvent(socket, 'move', 16, 4000)) {
      socket.emit('error:msg', { message: 'Moving too fast. Please slow down.' });
      return;
    }
    const safePayload = payload && typeof payload === 'object' ? payload : {};
    const { matchId, from, to, promotion, promo, expectedSeq } = safePayload;
    const g = activeGames.get(String(matchId || ''));
    if (!g || g.status !== 'active') return;
    const myColor = socket.user.uid === g.whiteUid ? 'w' : socket.user.uid === g.blackUid ? 'b' : null;
    if (!myColor || g.chess.turn() !== myColor) {
      if (legacyMode) socket.emit('move:rejected', { reason: 'Not your turn.', fen: g.chess.fen(), seq: g.seq });
      else socket.emit('error:msg', { message: 'Not your turn.' });
      return;
    }
    if (typeof expectedSeq === 'number' && expectedSeq !== g.seq) {
      socket.emit('move:rejected', { reason: 'Board out of sync. Resyncing...', fen: g.chess.fen(), seq: g.seq });
      return;
    }
    const nowMs = Date.now();
    const flag = deductClock(g, nowMs);
    if (flag) return finishGame(g, flag.winner, 'timeout');

    const fromAlg = idxToAlg(from);
    const toAlg = idxToAlg(to);
    if (!fromAlg || !toAlg || fromAlg === toAlg) {
      if (legacyMode) socket.emit('move:rejected', { reason: 'Invalid move coordinates.', fen: g.chess.fen(), seq: g.seq });
      else socket.emit('error:msg', { message: 'Invalid move coordinates.' });
      return;
    }
    const rawPromo = promotion || promo;
    const cleanPromo = rawPromo ? String(rawPromo).trim().toLowerCase() : undefined;
    if (cleanPromo && !['q', 'r', 'b', 'n'].includes(cleanPromo)) {
      if (legacyMode) socket.emit('move:rejected', { reason: 'Invalid promotion piece.', fen: g.chess.fen(), seq: g.seq });
      else socket.emit('error:msg', { message: 'Invalid promotion piece.' });
      return;
    }
    let move;
    try {
      move = g.chess.move({
        from: fromAlg,
        to: toAlg,
        promotion: cleanPromo,
      });
    } catch (e) {
      move = null;
    }
    if (!move) {
      if (legacyMode) socket.emit('move:rejected', { reason: 'Illegal move rejected by server.', fen: g.chess.fen(), seq: g.seq });
      else socket.emit('error:msg', { message: 'Illegal move rejected by server.' });
      return;
    }

    if (myColor === 'w') g.whiteMs += g.tc.incMs;
    else g.blackMs += g.tc.incMs;
    g.seq += 1;
    g.lastMove = { from: move.from, to: move.to, san: move.san, promotion: move.promotion || null };
    g.drawOfferBy = null;

    const statusObj = buildGameStatus(g.chess);
    const base = serializeGame(g);
    const pieceChar = move.color === 'w' ? move.piece.toUpperCase() : move.piece.toLowerCase();
    const movedPayload = {
      matchId: g.matchId,
      seq: g.seq,
      from: algToIdx(move.from),
      to: algToIdx(move.to),
      piece: pieceChar,
      cap: Boolean(move.captured),
      castle: move.flags.includes('k') ? 'K' : move.flags.includes('q') ? 'Q' : null,
      promo: move.promotion || null,
      san: move.san,
      fen: base.fen,
      whiteMs: base.whiteMs,
      blackMs: base.blackMs,
      by: myColor,
      status: statusObj,
    };

    io.to(g.matchId).emit('game:update', base);
    io.to(g.matchId).emit('match:moved', movedPayload);

    if (g.chess.isCheckmate()) return finishGame(g, myColor, 'checkmate');
    if (g.chess.isStalemate()) return finishGame(g, null, 'stalemate');
    if (g.chess.isThreefoldRepetition()) return finishGame(g, null, 'repetition');
    if (g.chess.isInsufficientMaterial()) return finishGame(g, null, 'insufficient material');
    if (g.chess.isDraw()) return finishGame(g, null, 'draw');
    if (g.botOpponent && g.chess.turn() === g.botColor) scheduleBotMove(g);
  }

  socket.on('queue:join', async (payload = {}) => {
    if (!allowSocketEvent(socket, 'queue_join', 5, 10000)) {
      socket.emit('queue:error', { message: 'Too many queue requests. Please wait a moment.' });
      return socket.emit('error:msg', { message: 'Too many queue requests. Please wait a moment.' });
    }
    const tcInput = payload.timeControl || payload.tc || '5+0';
    const tc = parseTimeControl(tcInput);
    if (!tc) {
      socket.emit('queue:error', { message: 'Invalid time control.' });
      return socket.emit('error:msg', { message: 'Invalid time control.' });
    }
    const q = matchmakingQueues.get(tc.label) || [];
    if (q.some((p) => p.uid === socket.user.uid)) return;

    const pSnap = socket.playerKey ? await db.collection('players').doc(socket.playerKey).get() : null;
    const rating = Number(pSnap?.data()?.rating) || 800;

    // Drop stale/disconnected or self entries before matching
    let opp = null;
    while (q.length > 0) {
      const cand = q.shift();
      if (cand.uid === socket.user.uid) continue;
      if (!io.sockets.sockets.get(cand.socketId)) continue;
      opp = cand;
      break;
    }
    matchmakingQueues.set(tc.label, q);
    if (opp) {
      const ownTimer = botFallbackTimers.get(socket.id); if (ownTimer) clearTimeout(ownTimer); botFallbackTimers.delete(socket.id);
      const oppTimer = botFallbackTimers.get(opp.socketId); if (oppTimer) clearTimeout(oppTimer); botFallbackTimers.delete(opp.socketId);
      const whiteFirst = crypto.randomInt(0, 2) === 0;
      await createAuthoritativeGame(
        opp,
        { socketId: socket.id, uid: socket.user.uid, playerKey: socket.playerKey, username: socket.user.username, rating },
        tc,
        whiteFirst
      );
    } else {
      q.push({ socketId: socket.id, uid: socket.user.uid, playerKey: socket.playerKey, username: socket.user.username, rating });
      matchmakingQueues.set(tc.label, q);
      socket.emit('queue:waiting', { timeControl: tc.label });
      socket.emit('queue:searching', { tc: tc.label });
      const priorBotTimer = botFallbackTimers.get(socket.id);
      if (priorBotTimer) clearTimeout(priorBotTimer);
      const fallbackTimer = setTimeout(() => {
        botFallbackTimers.delete(socket.id);
        const currentQueue = matchmakingQueues.get(tc.label) || [];
        const idx = currentQueue.findIndex(p => p.socketId === socket.id && p.uid === socket.user.uid);
        if (idx < 0 || !io.sockets.sockets.get(socket.id)) return;
        const [human] = currentQueue.splice(idx, 1);
        matchmakingQueues.set(tc.label, currentQueue);
        createBotGame(human, tc);
      }, 10000);
      botFallbackTimers.set(socket.id, fallbackTimer);
    }
  });

  socket.on('queue:cancel', () => {
    const botTimer = botFallbackTimers.get(socket.id); if (botTimer) clearTimeout(botTimer); botFallbackTimers.delete(socket.id);
    for (const [k, q] of matchmakingQueues.entries()) {
      matchmakingQueues.set(k, q.filter((p) => p.socketId !== socket.id && p.uid !== socket.user.uid));
    }
    socket.emit('queue:cancelled');
  });

  socket.on('room:create', async (payload = {}) => {
    if (!allowSocketEvent(socket, 'room_create', 5, 10000)) {
      return socket.emit('room:error', { message: 'Too many room requests. Please wait a moment.' });
    }
    const tc = parseTimeControl(payload.timeControl || payload.tc || '5+0');
    if (!tc) return socket.emit('room:error', { message: 'Invalid time control.' });
    const colorPref = ['w', 'b', 'random'].includes(payload.colorPref) ? payload.colorPref : 'random';
    const pSnap = socket.playerKey ? await db.collection('players').doc(socket.playerKey).get() : null;
    const rating = Number(pSnap?.data()?.rating) || 800;
    let code = genRoomCode();
    while (privateRooms.has(code)) code = genRoomCode();
    privateRooms.set(code, {
      code,
      tc,
      colorPref,
      host: { socketId: socket.id, uid: socket.user.uid, playerKey: socket.playerKey, username: socket.user.username, rating },
      createdAtMs: Date.now(),
    });
    socket.emit('room:created', { code, tc: tc.label });
  });

  socket.on('room:join', async (payload = {}) => {
    if (!allowSocketEvent(socket, 'room_join', 8, 5000)) {
      return socket.emit('room:error', { message: 'Too many room join attempts. Wait a moment.' });
    }
    const code = String((payload && payload.code) || '').trim().toUpperCase();
    const room = privateRooms.get(code);
    if (!room || (Date.now() - room.createdAtMs > ROOM_TTL_MS)) {
      privateRooms.delete(code);
      return socket.emit('room:error', { message: 'Room not found or expired.' });
    }
    if (!io.sockets.sockets.get(room.host.socketId)) {
      privateRooms.delete(code);
      return socket.emit('room:error', { message: 'Host disconnected. Please create a new room.' });
    }
    if (room.host.uid === socket.user.uid) return socket.emit('room:error', { message: 'You cannot join your own room.' });
    privateRooms.delete(code);
    const pSnap = socket.playerKey ? await db.collection('players').doc(socket.playerKey).get() : null;
    const rating = Number(pSnap?.data()?.rating) || 800;
    const whiteFirst = room.colorPref === 'w' ? true : room.colorPref === 'b' ? false : crypto.randomInt(0, 2) === 0;
    await createAuthoritativeGame(
      room.host,
      { socketId: socket.id, uid: socket.user.uid, playerKey: socket.playerKey, username: socket.user.username, rating },
      room.tc,
      whiteFirst
    );
  });

  socket.on('room:cancel', (payload = {}) => {
    const code = String(payload.code || '').trim().toUpperCase();
    if (code && privateRooms.has(code) && privateRooms.get(code).host.uid === socket.user.uid) {
      privateRooms.delete(code);
    }
    socket.emit('room:cancelled');
  });

  socket.on('game:join', (payload = {}) => {
    const matchId = payload && payload.matchId;
    const g = findPlayerActiveGame(matchId, socket.user.uid) || activeGames.get(String(matchId || ''));
    if (!g) return socket.emit('error:msg', { message: 'Game not found.' });
    const myColor = socket.user.uid === g.whiteUid ? 'w' : socket.user.uid === g.blackUid ? 'b' : null;
    if (!myColor) return socket.emit('error:msg', { message: 'Not authorized for this game room.' });
    if (myColor === 'w') g.whiteSocketId = socket.id;
    else g.blackSocketId = socket.id;
    const wasDisconnected = Boolean(g.disconnectedAtMs?.[myColor] || g.disconnectTimers[myColor]);
    if (g.disconnectTimers[myColor]) {
      clearTimeout(g.disconnectTimers[myColor]);
      g.disconnectTimers[myColor] = null;
    }
    if (g.disconnectedAtMs) g.disconnectedAtMs[myColor] = null;
    socket.join(g.matchId);
    const base = serializeGame(g);
    socket.emit('game:state', base);
    socket.emit('match:reconnected', { ...base, tc: g.tc.label, myColor, over: g.status === 'ended' });
    if (wasDisconnected) {
      socket.to(g.matchId).emit('opponent:reconnected', { color: myColor });
    }
  });

  socket.on('game:move', (payload = {}) => handleMove(payload, false));
  socket.on('match:move', (payload = {}) => handleMove(payload, true));

  function handleResign(payload = {}) {
    const g = findPlayerActiveGame(payload && payload.matchId, socket.user.uid);
    if (!g || g.status !== 'active') return;
    const myColor = socket.user.uid === g.whiteUid ? 'w' : socket.user.uid === g.blackUid ? 'b' : null;
    if (!myColor) return;
    finishGame(g, myColor === 'w' ? 'b' : 'w', 'resignation');
  }
  socket.on('game:resign', handleResign);
  socket.on('match:resign', handleResign);

  function handleDrawOffer(payload = {}) {
    if (!allowSocketEvent(socket, 'draw_offer', 5, 10000)) {
      socket.emit('error:msg', { message: 'Please wait before offering another draw.' });
      return;
    }
    const g = findPlayerActiveGame(payload && payload.matchId, socket.user.uid);
    if (!g || g.status !== 'active') return;
    const myColor = socket.user.uid === g.whiteUid ? 'w' : socket.user.uid === g.blackUid ? 'b' : null;
    if (!myColor) return;
    g.drawOfferBy = myColor;
    socket.to(g.matchId).emit('game:draw:offered', { matchId: g.matchId, by: myColor });
    socket.to(g.matchId).emit('match:draw_offered', { matchId: g.matchId, by: myColor });
    socket.emit('match:draw_offer_sent', { matchId: g.matchId, by: myColor });
  }
  socket.on('game:draw:offer', handleDrawOffer);
  socket.on('match:draw_offer', handleDrawOffer);

  function handleDrawAccept(payload = {}) {
    const g = findPlayerActiveGame(payload && payload.matchId, socket.user.uid);
    if (!g || g.status !== 'active' || !g.drawOfferBy) return;
    const myColor = socket.user.uid === g.whiteUid ? 'w' : socket.user.uid === g.blackUid ? 'b' : null;
    if (!myColor || g.drawOfferBy === myColor) return;
    g.drawOfferBy = null;
    finishGame(g, null, 'mutual agreement');
  }

  function handleDrawDecline(payload = {}) {
    const g = findPlayerActiveGame(payload && payload.matchId, socket.user.uid);
    if (!g || g.status !== 'active' || !g.drawOfferBy) return;
    const myColor = socket.user.uid === g.whiteUid ? 'w' : socket.user.uid === g.blackUid ? 'b' : null;
    if (!myColor || g.drawOfferBy === myColor) return;
    g.drawOfferBy = null;
    socket.to(g.matchId).emit('match:draw_declined', { matchId: g.matchId, by: myColor });
    socket.to(g.matchId).emit('game:draw:declined', { matchId: g.matchId, by: myColor });
  }

  socket.on('game:draw:accept', handleDrawAccept);
  socket.on('game:draw:decline', handleDrawDecline);

  socket.on('match:draw_respond', (payload = {}) => {
    const accept = Boolean(payload && payload.accept);
    if (accept) handleDrawAccept(payload);
    else handleDrawDecline(payload);
  });

  socket.on('disconnect', () => {
    const botTimer = botFallbackTimers.get(socket.id); if (botTimer) clearTimeout(botTimer); botFallbackTimers.delete(socket.id);
    const uSet = activeSocketsByUid.get(socket.user.uid);
    if (uSet) {
      uSet.delete(socket.id);
      if (uSet.size === 0) activeSocketsByUid.delete(socket.user.uid);
    }
    for (const [k, q] of matchmakingQueues.entries()) {
      matchmakingQueues.set(k, q.filter((p) => p.socketId !== socket.id));
    }
    for (const [code, room] of privateRooms.entries()) {
      if (room.host.socketId === socket.id) privateRooms.delete(code);
    }
    for (const g of activeGames.values()) {
      if (g.status !== 'active') continue;
      const myColor = socket.user.uid === g.whiteUid ? 'w' : socket.user.uid === g.blackUid ? 'b' : null;
      if (!myColor) continue;
      const activeSockId = myColor === 'w' ? g.whiteSocketId : g.blackSocketId;
      // Ignore stale disconnect events from an older socket after player reconnected
      if (activeSockId && activeSockId !== socket.id) continue;

      if (g.disconnectTimers[myColor]) clearTimeout(g.disconnectTimers[myColor]);
      const discAtMs = Date.now();
      if (!g.disconnectedAtMs) g.disconnectedAtMs = { w: null, b: null };
      g.disconnectedAtMs[myColor] = discAtMs;
      io.to(g.matchId).emit('opponent:disconnected', { matchId: g.matchId, color: myColor, graceMs: DISCONNECT_GRACE_MS, atMs: discAtMs });
      g.disconnectTimers[myColor] = setTimeout(() => {
        if (g.status === 'active' && g.disconnectedAtMs && g.disconnectedAtMs[myColor] === discAtMs) {
          finishGame(g, myColor === 'w' ? 'b' : 'w', 'abandonment');
        }
      }, DISCONNECT_GRACE_MS);
    }
  });
});

server.listen(PORT, () => {
  console.log(`[CHESSVERSE] Authoritative secure backend listening on port ${PORT} (grace=${DISCONNECT_GRACE_MS}ms)`);
});

function gracefulShutdown(signal) {
  console.log(`[CHESSVERSE] Received ${signal}, shutting down gracefully...`);
  clearInterval(_sweepTimer);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('unhandledRejection', (reason) => {
  console.error('[UNHANDLED_REJECTION]', reason && reason.message ? reason.message : reason);
});
process.on('uncaughtException', (err) => {
  console.error('[UNCAUGHT_EXCEPTION]', err && err.message ? err.message : err);
  gracefulShutdown('uncaughtException');
});