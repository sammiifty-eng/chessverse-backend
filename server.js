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
  // Supports: (1) js/cv-shop-catalog-*.js, (2) flat root cv-shop-catalog-*.js, (3) built-in self-contained fallback
  const vm = require('vm');
  const modNames = [
    'cv-shop-catalog-1000.js',
    'cv-shop-catalog-v19-expansion.js',
    'cv-shop-catalog-v21-expansion.js',
    'cv-shop-catalog-v25-16000.js',
  ];
  const resolveModPath = (name) => {
    const pJs = path.join(__dirname, 'js', name);
    if (fs.existsSync(pJs)) return pJs;
    const pFlat = path.join(__dirname, name);
    if (fs.existsSync(pFlat)) return pFlat;
    return null;
  };
  const prevWindow = global.window;
  const prevShop = global.SHOP_ITEMS;
  global.window = global;
  global.SHOP_ITEMS = [];
  const EMBEDDED_CATALOG_B64 = {
      'cv-shop-catalog-1000.js': 'LyogPT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PQogKiBDSEVTU1ZFUlNFIFYxOCDigJQgMSwwODAgVU5JUVVFIExVWFVSWSBDT1NNRVRJQyBDQVRBTE9HCiAqIC0gRXhhY3RseSAxLDA4MCBnZW51aW5lbHkgdW5pcXVlIGl0ZW1zICg1MDAgVklQLWV4Y2x1c2l2ZSwgNTgwIHN0YW5kYXJkKQogKiAtIEV4YWN0bHkgMjIgc2hvcCBjYXRlZ29yaWVzIHdpdGggZGlzdGluY3QgZnVuY3Rpb25hbCBjb25maWdzCiAqIC0gQUxMIGl0ZW1zIHN0cmljdGx5IHByaWNlZCA+PSAxLDEwMCB0b2tlbnMgKGluY2x1ZGluZyBWSVAtZXhjbHVzaXZlIGl0ZW1zKQogKiAtIFZJUCB1bmxvY2tzIGVsaWdpYmlsaXR5IHRvIHB1cmNoYXNlIFZJUCBpdGVtczsgaXQgZG9lcyBOT1QgbWFrZSB0aGVtIGZyZWUKICogPT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PSAqLwooZnVuY3Rpb24gKGdsb2JhbCkgewogICd1c2Ugc3RyaWN0JzsKCiAgY29uc3QgVEhFTUVTID0gWwogICAgWydBdXJlbGlhJywgICAgICAgJyNmMGQ3OWUnLCAnI2I0OGY0ZicsICcjMWMxODExJywgJ2JydXNoZWQgY2hhbXBhZ25lIGdvbGQgJiB2ZWx2ZXQgb2JzaWRpYW4nLCAxLjAwXSwKICAgIFsnT2JzaWRpYW4nLCAgICAgICcjOTRhM2I4JywgJyMzMzQxNTUnLCAnIzBiMGQxMicsICd2b2xjYW5pYyBkYXJrIGdsYXNzICYgYnJ1c2hlZCBzbGF0ZScsICAgICAgMC44Nl0sCiAgICBbJ0ltcGVyaWFsJywgICAgICAnI2ZkZTY4YScsICcjZDk3NzA2JywgJyMyMTE2MDgnLCAncm95YWwgYW50aXF1ZSBicmFzcyAmIHdhcm0gaXZvcnknLCAgICAgICAgIDEuMDVdLAogICAgWydTYXBwaGlyZScsICAgICAgJyM3ZGQzZmMnLCAnIzFkNGVkOCcsICcjMDkxNDI2JywgJ2RlZXAgcm95YWwgc2FwcGhpcmUgJiBhcmN0aWMgc2lsdmVyJywgICAgICAxLjE4XSwKICAgIFsnRW1lcmFsZCcsICAgICAgICcjNmVlN2I3JywgJyMwNDc4NTcnLCAnIzA3MWIxNCcsICdpbXBlcmlhbCBqYWRlIHNpbGsgJiBhbnRpcXVlIGdvbGQnLCAgICAgICAgMS4xMl0sCiAgICBbJ0NyaW1zb24nLCAgICAgICAnI2ZjYTVhNScsICcjYjkxYzFjJywgJyMyMzBiMGQnLCAnYmxvb2QtcnVieSBsYWNxdWVyICYgbW9sdGVuIGJyb256ZScsICAgICAgIDAuOTJdLAogICAgWydBbWV0aHlzdCcsICAgICAgJyNkOGI0ZmUnLCAnIzdlMjJjZScsICcjMTgwYzI2JywgJ3Zpb2xldCBjcnlzdGFsICYgc2lsdmVyIGZpbGlncmVlJywgICAgICAgICAxLjI2XSwKICAgIFsnUm9zZSBBdGVsaWVyJywgICcjZmJjZmU4JywgJyNiZTE4NWQnLCAnIzI0MGYxYScsICdibHVzaCBwZWFybCAmIGJ1cm5pc2hlZCByb3NlLWdvbGQnLCAgICAgICAgMS4xNV0sCiAgICBbJ0N5YmVyIE5lb24nLCAgICAnIzIyZDNlZScsICcjYTg1NWY3JywgJyMwYjEwMjEnLCAnZWxlY3RyaWMgY3lhbiAmIG5lb24gbWFnZW50YSBlZGdlJywgICAgICAgIDEuMzhdLAogICAgWydBdXJvcmEnLCAgICAgICAgJyM1ZWVhZDQnLCAnIzM4YmRmOCcsICcjMDkxYTFkJywgJ25vcnRoZXJuIGxpZ2h0cyBtaW50ICYgZ2xhY2lhbCB0ZWFsJywgICAgICAxLjMyXSwKICAgIFsnQ2VsZXN0aWFsJywgICAgICcjZTJlOGYwJywgJyM2MzY2ZjEnLCAnIzBmMTAyNCcsICdzdGFybGl0IHBsYXRpbnVtICYgY29zbWljIGluZGlnbycsICAgICAgICAgMS4yOF0sCiAgICBbJ01hZ21hJywgICAgICAgICAnI2ZkYmE3NCcsICcjZWE1ODBjJywgJyMyMTBmMDcnLCAnY2hhcnJlZCBiYXNhbHQgJiBtb2x0ZW4gZW1iZXIgZ29sZCcsICAgICAgIDAuNzhdLAogICAgWydKYWRlIERyYWdvbicsICAgJyNhN2YzZDAnLCAnIzBmNzY2ZScsICcjMGExOTE3JywgJ2R5bmFzdHkgY2VsYWRvbiBzdG9uZSAmIGdpbGRlZCB0cmltJywgICAgICAxLjEwXSwKICAgIFsnQ2FycmFyYScsICAgICAgICcjZjVmNWY0JywgJyNhOGEyOWUnLCAnIzFjMTkxNycsICdJdGFsaWFuIHdoaXRlIG1hcmJsZSAmIGhvbmVkIGNoYXJjb2FsJywgICAgMS4wMl0sCiAgICBbJ1BoYXJhb2gnLCAgICAgICAnI2ZkZTA0NycsICcjMWU0MGFmJywgJyMxNDE3MmEnLCAnc3VubGl0IGxhcGlzIGxhenVsaSAmIGRlc2VydCBnb2xkJywgICAgICAgIDAuOTZdLAogICAgWydQbGF0aW51bScsICAgICAgJyNmMWY1ZjknLCAnIzY0NzQ4YicsICcjMTQxODFmJywgJ21pcnJvci1ncmFkZSB0aXRhbml1bSAmIGZyb3N0IGNocm9tZScsICAgICAxLjIyXSwKICAgIFsnU2FrdXJhJywgICAgICAgICcjZmVjZGQzJywgJyNlMTFkNDgnLCAnIzIyMTAxNScsICdzcHJpbmcgYmxvc3NvbSBpdm9yeSAmIHBsdW0gbGFjcXVlcicsICAgICAgMS4yMF0sCiAgICBbJ01vbmFyY2gnLCAgICAgICAnI2Y1ZDBmZScsICcjOTMzM2VhJywgJyMxOTBkMjInLCAnc292ZXJlaWduIG9yY2hpZCAmIGNoYW1wYWduZSBpbmxheScsICAgICAgIDEuMzBdLAogICAgWydDb3BwZXInLCAgICAgICAgJyNmZWQ3YWEnLCAnI2I0NTMwOScsICcjMWUxMzBjJywgJ2hhbW1lcmVkIGF0ZWxpZXIgY29wcGVyICYgZXNwcmVzc28nLCAgICAgICAwLjk0XSwKICAgIFsnTm9jdHVybmUnLCAgICAgICcjY2JkNWUxJywgJyM0NzU1NjknLCAnIzBhMGMxMCcsICdtaWRuaWdodCBncmFwaGl0ZSAmIHNvZnQgbW9vbmxpZ2h0JywgICAgICAgMC44OF0sCiAgICBbJ0l2b3J5IFNpbGsnLCAgICAnI2ZlZjllZScsICcjYTE4ODdmJywgJyMxYzE5MTYnLCAnd2FybSBib25lIGl2b3J5ICYgd2FsbnV0IGdyYWluJywgICAgICAgICAgIDEuMDRdLAogICAgWydPcGFsIE1pc3QnLCAgICAgJyNlMGU3ZmYnLCAnIzgxOGNmOCcsICcjMTExNDI4JywgJ2lyaWRlc2NlbnQgb3BhbCAmIGluZGlnbyBzaGltbWVyJywgICAgICAgICAxLjM1XSwKICAgIFsnQW1iZXIgVmF1bHQnLCAgICcjZmNkMzRkJywgJyM5MjQwMGUnLCAnIzFkMTQwOCcsICdob25leSBhbWJlciByZXNpbiAmIGRhcmsgb2FrJywgICAgICAgICAgICAgMC45MF0sCiAgICBbJ0dsYWNpZXInLCAgICAgICAnI2NmZmFmZScsICcjMGU3NDkwJywgJyMwNzFjMjQnLCAnZnJvc3RlZCBnbGFjaWFsIGljZSAmIGNvYmFsdCBtaXN0JywgICAgICAgIDEuNDRdLAogIF07CgogIC8vIEV4YWN0bHkgMjIgc2hvcCBjYXRlZ29yaWVzIHRvdGFsaW5nIDEsMDgwIGl0ZW1zCiAgY29uc3QgQ0FURUdPUllfU1BFQ1MgPSBbCiAgICB7CiAgICAgIGNhdDogJ3BpZWNlcycsIGxhYmVsOiAnQ2hlc3MgUGllY2UgU2tpbnMnLCBjb3VudDogODAsIHByZWZpeDogJ3BjJywgaWNvbjogJ+KZmycsIGNvbXBhdDogWycyZCcsICczZCddLAogICAgICBub3VuczogWydTdGF1bnRvbiBTZXQnLCAnQ3J5c3RhbCBBcm15JywgJ0RpYW1vbmQgRWRpdGlvbicsICdPYnNpZGlhbiBMZWdpb24nLCAnUm95YWwgU2lsaG91ZXR0ZXMnLCAnU292ZXJlaWduIFNldCcsICdEeW5hc3R5IENhcnZpbmcnLCAnQXRlbGllciBGaWd1cmVzJ10sCiAgICAgIGRlc2NGbjogKHQsIG4pID0+IGBDdXN0b20gJHtuLnRvTG93ZXJDYXNlKCl9IHNjdWxwdGVkIGluICR7dFs0XX0gZm9yIHJhem9yLXNoYXJwIDJEIGFuZCAzRCBnYW1lcGxheS5gLAogICAgICByZWZCYXNlOiAncGMnCiAgICB9LAogICAgewogICAgICBjYXQ6ICdib2FyZCcsIGxhYmVsOiAnQ2hlc3MgQm9hcmQgVGhlbWVzJywgY291bnQ6IDgwLCBwcmVmaXg6ICdiZCcsIGljb246ICfilqYnLCBjb21wYXQ6IFsnMmQnLCAnM2QnXSwKICAgICAgbm91bnM6IFsnR3JhbmQgTWFyYmxlJywgJ1JveWFsIFBhbGFjZScsICdDb3NtaWMgQXJlbmEnLCAnRW1lcmFsZCBDb3VydCcsICdGdXR1cmlzdGljIEdyaWQnLCAnVmVuZXRpYW4gU3RvbmUnLCAnVmVsdmV0IEJvYXJkJywgJ0NpdGFkZWwgU2xhdGUnXSwKICAgICAgZGVzY0ZuOiAodCwgbikgPT4gYEhhbmQtdHVuZWQgJHtuLnRvTG93ZXJDYXNlKCl9IGNoZXNzYm9hcmQgZmVhdHVyaW5nICR7dFs0XX0gc3F1YXJlcyBhbmQgY3Jpc3AgY29vcmRpbmF0ZSBjb250cmFzdC5gLAogICAgICByZWZCYXNlOiAnYmQnCiAgICB9LAogICAgewogICAgICBjYXQ6ICdlbnYzZCcsIGxhYmVsOiAnM0QgQ2hlc3MgRW52aXJvbm1lbnRzJywgY291bnQ6IDUwLCBwcmVmaXg6ICdldicsIGljb246ICfwn4+bJywgY29tcGF0OiBbJzNkJywgJzJkJ10sCiAgICAgIG5vdW5zOiBbJ1Rocm9uZSBSb29tJywgJ0x1eHVyeSBHbGFzcyBBcmVuYScsICdDb3NtaWMgT2JzZXJ2YXRvcnknLCAnR3JhbmRtYXN0ZXIgTGlicmFyeScsICdDaGFtcGlvbnNoaXAgSGFsbCcsICdNYXJibGUgUm90dW5kYScsICdTa3lsaW5lIExvdW5nZSddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgM0QgYXJlbmEgZW52aXJvbm1lbnQ6ICR7bn0gbGl0IHdpdGggJHt0WzRdfSBhbWJpYW5jZSBhbmQgYmFsYW5jZWQgcmVmbGVjdGlvbnMuYCwKICAgICAgcmVmQmFzZTogJ2V2JwogICAgfSwKICAgIHsKICAgICAgY2F0OiAnYW5pbScsIGxhYmVsOiAnTW92ZSBBbmltYXRpb25zJywgY291bnQ6IDYwLCBwcmVmaXg6ICdtdicsIGljb246ICfinKYnLCBjb21wYXQ6IFsnMmQnLCAnM2QnXSwKICAgICAgbm91bnM6IFsnR2xpZGUgVHJhaWwnLCAnQXJjIFNoaW1tZXInLCAnQ29tZXQgUmliYm9uJywgJ0xpZ2h0bmluZyBUcmFjZScsICdTdGFyZHVzdCBXYWtlJywgJ1NpbGsgU3dlZXAnLCAnUHJpc20gUGF0aCcsICdDcm93biBQdWxzZSddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgQ3VzdG9tIG1vdmUgdHJhaWw6ICR7bi50b0xvd2VyQ2FzZSgpfSBpbmZ1c2VkIHdpdGggJHt0WzRdfS4gWmVybyBwaWVjZSB0ZWxlcG9ydGF0aW9uLmAsCiAgICAgIHJlZkJhc2U6ICdtdicKICAgIH0sCiAgICB7CiAgICAgIGNhdDogJ2NhcHR1cmVfZngnLCBsYWJlbDogJ0NhcHR1cmUgRWZmZWN0cycsIGNvdW50OiA1NSwgcHJlZml4OiAnY3AnLCBpY29uOiAn8J+SpScsIGNvbXBhdDogWycyZCcsICczZCddLAogICAgICBub3VuczogWydJbXBhY3QgUmluZycsICdTaGF0dGVyIEJ1cnN0JywgJ0VjbGlwc2UgRmxhc2gnLCAnR29sZGVuIENsYXNoJywgJ1NwYXJrIENhc2NhZGUnLCAnU2hvY2t3YXZlJ10sCiAgICAgIGRlc2NGbjogKHQsIG4pID0+IGBEeW5hbWljIGNhcHR1cmUgYW5pbWF0aW9uIHRyaWdnZXJpbmcgYSAke24udG9Mb3dlckNhc2UoKX0gaW4gJHt0WzRdfS5gLAogICAgICByZWZCYXNlOiAnY3AnCiAgICB9LAogICAgewogICAgICBjYXQ6ICdjaGVja19meCcsIGxhYmVsOiAnQ2hlY2sgRWZmZWN0cycsIGNvdW50OiA0NSwgcHJlZml4OiAnY2snLCBpY29uOiAn4pqhJywgY29tcGF0OiBbJzJkJywgJzNkJ10sCiAgICAgIG5vdW5zOiBbJ1JveWFsIEFsZXJ0IFJpbmcnLCAnQ3Jvd24gUHVsc2UnLCAnQ3JpbXNvbiBGbGFzaCcsICdMaWdodG5pbmcgSGFsbycsICdXYXJuaW5nIFJpcHBsZScsICdTb3ZlcmVpZ24gUGluZyddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgRGlzdGluY3QgY2hlY2sgYWxlcnQgZWZmZWN0OiAke24udG9Mb3dlckNhc2UoKX0gcHVsc2luZyBpbiAke3RbNF19IGFyb3VuZCB0aGUgY2hlY2tlZCBraW5nLmAsCiAgICAgIHJlZkJhc2U6ICdjaycKICAgIH0sCiAgICB7CiAgICAgIGNhdDogJ2NoZWNrbWF0ZV9meCcsIGxhYmVsOiAnQ2hlY2ttYXRlIEVmZmVjdHMnLCBjb3VudDogNDUsIHByZWZpeDogJ2NtJywgaWNvbjogJ+KZmicsIGNvbXBhdDogWycyZCcsICczZCddLAogICAgICBub3VuczogWydDaGVja21hdGUgTm92YScsICdDcm93biBTaGF0dGVyJywgJ0ZpbmFsIEVjbGlwc2UnLCAnR2lsZGVkIEZpbmFsZScsICdTaG9ja3dhdmUgRmluYWxlJywgJ0R5bmFzdHkgU2VhbCddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgRHJhbWF0aWMgY2hlY2ttYXRlIGZpbmFsZSB1bmxlYXNoaW5nICR7bi50b0xvd2VyQ2FzZSgpfSBzdHlsZWQgaW4gJHt0WzRdfS5gLAogICAgICByZWZCYXNlOiAnY20nCiAgICB9LAogICAgewogICAgICBjYXQ6ICd2aWN0b3J5X2Z4JywgbGFiZWw6ICdWaWN0b3J5IEFuaW1hdGlvbnMnLCBjb3VudDogNDUsIHByZWZpeDogJ3Z4JywgaWNvbjogJ/Cfj4YnLCBjb21wYXQ6IFsnMmQnLCAnM2QnXSwKICAgICAgbm91bnM6IFsnQ3Jvd24gQXNjZW50JywgJ0ZpcmV3b3JrIENyZXN0JywgJ0Jhbm5lciBVbmZ1cmwnLCAnQ2hhbXBhZ25lIFJhaW4nLCAnTGF1cmVsIEdsb3cnLCAnVHJpdW1waCBIYWxvJ10sCiAgICAgIGRlc2NGbjogKHQsIG4pID0+IGBDZWxlYnJhdG9yeSB2aWN0b3J5IG92ZXJsYXkgZGlzcGxheWluZyAke24udG9Mb3dlckNhc2UoKX0gaW4gJHt0WzRdfS5gLAogICAgICByZWZCYXNlOiAndngnCiAgICB9LAogICAgewogICAgICBjYXQ6ICdkZWZlYXRfZngnLCBsYWJlbDogJ0RlZmVhdCBBbmltYXRpb25zJywgY291bnQ6IDM1LCBwcmVmaXg6ICdkZicsIGljb246ICfimZ8nLCBjb21wYXQ6IFsnMmQnLCAnM2QnXSwKICAgICAgbm91bnM6IFsnRmFkZSBFY2hvJywgJ1F1aWV0IEJvdycsICdBc2ggRHJpZnQnLCAnTWlzdCBGYWxsJywgJ1NoYXR0ZXIgVmVpbCddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgR3JhY2VmdWwgZGVmZWF0IHRyYW5zaXRpb24gZmVhdHVyaW5nICR7bi50b0xvd2VyQ2FzZSgpfSB0b25lZCB3aXRoICR7dFs0XX0uYCwKICAgICAgcmVmQmFzZTogJ2RmJwogICAgfSwKICAgIHsKICAgICAgY2F0OiAnZnJhbWUnLCBsYWJlbDogJ0F2YXRhciBGcmFtZXMnLCBjb3VudDogNTUsIHByZWZpeDogJ2ZyJywgaWNvbjogJ+KXiScsIGNvbXBhdDogWydwcm9maWxlJ10sCiAgICAgIG5vdW5zOiBbJ1BvcnRyYWl0IFJpbmcnLCAnQ3Jlc3QgQm9yZGVyJywgJ1JveWFsIEhhbG8nLCAnRG91YmxlIEZpbGlncmVlJywgJ0RpYW1vbmQgUmltJywgJ1NvdmVyZWlnbiBCYW5kJ10sCiAgICAgIGRlc2NGbjogKHQsIG4pID0+IGBQcm9maWxlIGF2YXRhciBmcmFtZSBjcmFmdGVkIHdpdGggYSAke24udG9Mb3dlckNhc2UoKX0gaW4gJHt0WzRdfS5gLAogICAgICByZWZCYXNlOiAnZnInCiAgICB9LAogICAgewogICAgICBjYXQ6ICdhdmF0YXInLCBsYWJlbDogJ1Byb2ZpbGUgQXZhdGFycycsIGNvdW50OiA1NSwgcHJlZml4OiAnYXYnLCBpY29uOiAn8J+RpCcsIGNvbXBhdDogWydwcm9maWxlJ10sCiAgICAgIG5vdW5zOiBbJ0dyYW5kbWFzdGVyIENyZXN0JywgJ0tuaWdodCBFbWJsZW0nLCAnUXVlZW4gU2lsaG91ZXR0ZScsICdSb29rIENpdGFkZWwnLCAnQmlzaG9wIE1pdHJlJywgJ0tpbmcgU2VhbCddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgQ29sbGVjdG9yIHByb2ZpbGUgYXZhdGFyIHNob3djYXNpbmcgJHtuLnRvTG93ZXJDYXNlKCl9IHJlbmRlcmVkIGluICR7dFs0XX0uYCwKICAgICAgcmVmQmFzZTogJ2F2JwogICAgfSwKICAgIHsKICAgICAgY2F0OiAnbmFtZXBsYXRlJywgbGFiZWw6ICdOYW1lcGxhdGVzJywgY291bnQ6IDUwLCBwcmVmaXg6ICducCcsIGljb246ICfilqQnLCBjb21wYXQ6IFsncHJvZmlsZSddLAogICAgICBub3VuczogWydSaWJib24gUGxhdGUnLCAnR2xhc3MgQmFyJywgJ0dpbGRlZCBCYW5uZXInLCAnQ2FyYm9uIFN0cmlwJywgJ1ZlbHZldCBDcmVzdCcsICdGcm9zdCBQbGFxdWUnXSwKICAgICAgZGVzY0ZuOiAodCwgbikgPT4gYExvYmJ5IGFuZCBwcm9maWxlIG5hbWVwbGF0ZSBzdHlsZWQgYXMgYSAke24udG9Mb3dlckNhc2UoKX0gd2l0aCAke3RbNF19LmAsCiAgICAgIHJlZkJhc2U6ICducCcKICAgIH0sCiAgICB7CiAgICAgIGNhdDogJ2JhZGdlJywgbGFiZWw6ICdQbGF5ZXIgQmFkZ2VzJywgY291bnQ6IDUwLCBwcmVmaXg6ICdiZycsIGljb246ICfil4YnLCBjb21wYXQ6IFsncHJvZmlsZSddLAogICAgICBub3VuczogWydWaXJ0dW9zbyBQaW4nLCAnQXBleCBTdGFyJywgJ1N0cmF0ZWdpc3QgU2VhbCcsICdMZWdhY3kgRW1ibGVtJywgJ1RhY3RpY2lhbiBNYXJrJywgJ1BhdHJvbiBDcmVzdCddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgRGlzdGluY3QgcHJvZmlsZSBiYWRnZSBkaXNwbGF5aW5nIHRoZSAke24udG9Mb3dlckNhc2UoKX0gZmluaXNoZWQgaW4gJHt0WzRdfS5gLAogICAgICByZWZCYXNlOiAnYmcnCiAgICB9LAogICAgewogICAgICBjYXQ6ICd1c2VybmFtZV9meCcsIGxhYmVsOiAnVXNlcm5hbWUgRWZmZWN0cycsIGNvdW50OiA0NSwgcHJlZml4OiAndW4nLCBpY29uOiAn4pynJywgY29tcGF0OiBbJ3Byb2ZpbGUnXSwKICAgICAgbm91bnM6IFsnTGlxdWlkIEdvbGQgVHlwZScsICdBdXJvcmEgR3JhZGllbnQnLCAnUHJpc20gU2hpbW1lcicsICdWZWx2ZXQgR2xvdycsICdSb3lhbCBFbWJvc3MnLCAnU3RhcmxpZ2h0IFNjcmlwdCddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgQW5pbWF0ZWQgdXNlcm5hbWUgdGV4dCBlZmZlY3Q6ICR7bi50b0xvd2VyQ2FzZSgpfSBpbmZ1c2VkIHdpdGggJHt0WzRdfS5gLAogICAgICByZWZCYXNlOiAndW4nCiAgICB9LAogICAgewogICAgICBjYXQ6ICdiYWNrZ3JvdW5kJywgbGFiZWw6ICdQcm9maWxlIEJhY2tncm91bmRzJywgY291bnQ6IDQ1LCBwcmVmaXg6ICdiaycsIGljb246ICfilqcnLCBjb21wYXQ6IFsncHJvZmlsZSddLAogICAgICBub3VuczogWydCYWNrZHJvcCBTaWxrJywgJ1ZhdWx0IEdyYWRpZW50JywgJ1BhbGFjZSBEdXNrJywgJ0F0ZWxpZXIgVmVsdmV0JywgJ0Nvc21pYyBWZWlsJywgJ0hvcml6b24gTWlzdCddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgUHJvZmlsZSBhbmQgaGFsbCBiYWNrZHJvcCB0aGVtZTogJHtuLnRvTG93ZXJDYXNlKCl9IGxheWVyZWQgaW4gJHt0WzRdfS5gLAogICAgICByZWZCYXNlOiAnYmsnCiAgICB9LAogICAgewogICAgICBjYXQ6ICdib2FyZF9saWdodGluZycsIGxhYmVsOiAnQm9hcmQgTGlnaHRpbmcnLCBjb3VudDogNDAsIHByZWZpeDogJ2JsJywgaWNvbjogJ/CfkqEnLCBjb21wYXQ6IFsnMmQnLCAnM2QnXSwKICAgICAgbm91bnM6IFsnUmltIFNwb3RsaWdodCcsICdBbWJlciBXYXNoJywgJ0dsYWNpYWwgSGFsbycsICdNdXNldW0gTGFtcCcsICdFY2xpcHNlIFZpZ25ldHRlJywgJ0Nyb3duIElsbHVtaW5hdGlvbiddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgQm9hcmQgbGlnaHRpbmcgcHJlc2V0IGNhc3RpbmcgYSAke24udG9Mb3dlckNhc2UoKX0gaW4gJHt0WzRdfSBhcm91bmQgdGhlIGFjdGl2ZSBib2FyZC5gLAogICAgICByZWZCYXNlOiAnYmwnCiAgICB9LAogICAgewogICAgICBjYXQ6ICdzb3VuZCcsIGxhYmVsOiAnU291bmQgUGFja3MnLCBjb3VudDogNDUsIHByZWZpeDogJ3NkJywgaWNvbjogJ+KZqicsIGNvbXBhdDogWydhdWRpbyddLAogICAgICBub3VuczogWydXZWlnaHRlZCBXb29kJywgJ01hcmJsZSBUYXAnLCAnQ3J5c3RhbCBDaGltZScsICdTdHVkaW8gRmVsdCcsICdDb25jZXJ0IEhhbGwnLCAnQnJhc3MgQ2xpY2snXSwKICAgICAgZGVzY0ZuOiAodCwgbikgPT4gYEFjb3VzdGljYWxseSB0dW5lZCBzb3VuZCBwYWNrOiAke259IHdpdGggJHt0WzRdfSB0b25hbCBjaGFyYWN0ZXIuYCwKICAgICAgcmVmQmFzZTogJ3NkJwogICAgfSwKICAgIHsKICAgICAgY2F0OiAnY3Vyc29yX2Z4JywgbGFiZWw6ICdDaGVzcyBDdXJzb3IgRWZmZWN0cycsIGNvdW50OiA0MCwgcHJlZml4OiAnY3InLCBpY29uOiAn4oyWJywgY29tcGF0OiBbJzJkJywgJzNkJ10sCiAgICAgIG5vdW5zOiBbJ1NwYXJrIFBvaW50ZXInLCAnR29sZCBSaWJib24nLCAnQ29tZXQgUmlwcGxlJywgJ0hhbG8gVGFwJywgJ1N0YXJsaWdodCBUcmFpbCcsICdGcm9zdCBDbGljayddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgSW50ZXJhY3RpdmUgY3Vyc29yICYgY2xpY2sgZWZmZWN0IGVtaXR0aW5nICR7bi50b0xvd2VyQ2FzZSgpfSBpbiAke3RbNF19LmAsCiAgICAgIHJlZkJhc2U6ICdjcicKICAgIH0sCiAgICB7CiAgICAgIGNhdDogJ3RvdXJuYW1lbnRfZGVjbycsIGxhYmVsOiAnVG91cm5hbWVudCBEZWNvcmF0aW9ucycsIGNvdW50OiA0MCwgcHJlZml4OiAndGQnLCBpY29uOiAn8J+OlicsIGNvbXBhdDogWydwcm9maWxlJywgJzJkJ10sCiAgICAgIG5vdW5zOiBbJ0NoYW1waW9uc2hpcCBCYW5uZXInLCAnQXJlbmEgQXJjaCcsICdQb2RpdW0gVHJpbScsICdWaWN0b3J5IFBlbm5hbnQnLCAnTGF1cmVsIEJvcmRlcicsICdGaW5hbGlzdCBTZWFsJ10sCiAgICAgIGRlc2NGbjogKHQsIG4pID0+IGBUb3VybmFtZW50IHJvb20gZGVjb3JhdGlvbiBzaG93Y2FzaW5nICR7bi50b0xvd2VyQ2FzZSgpfSBzdHlsZWQgaW4gJHt0WzRdfS5gLAogICAgICByZWZCYXNlOiAndGQnCiAgICB9LAogICAgewogICAgICBjYXQ6ICdzZWFzb25hbCcsIGxhYmVsOiAnU2Vhc29uYWwgQ29sbGVjdGlibGVzJywgY291bnQ6IDQwLCBwcmVmaXg6ICdzbicsIGljb246ICfinYQnLCBjb21wYXQ6IFsnMmQnLCAncHJvZmlsZSddLAogICAgICBub3VuczogWydXaW50ZXIgR2FsYScsICdTcHJpbmcgU2FrdXJhJywgJ1N1bW1lciBTb2xzdGljZScsICdBdXR1bW4gQW1iZXInLCAnTWlkbmlnaHQgTmV3IFllYXInXSwKICAgICAgZGVzY0ZuOiAodCwgbikgPT4gYExpbWl0ZWQgc2Vhc29uYWwgY29sbGVjdGlibGUgZnJvbSB0aGUgJHtufSBkcm9wIGluICR7dFs0XX0uYCwKICAgICAgcmVmQmFzZTogJ3NuJwogICAgfSwKICAgIHsKICAgICAgY2F0OiAndmlwX3JveWFsJywgbGFiZWw6ICdWSVAgUm95YWwgQ29sbGVjdGlvbicsIGNvdW50OiA0MCwgcHJlZml4OiAndnInLCBpY29uOiAn8J+RkScsIGNvbXBhdDogWycyZCcsICczZCcsICdwcm9maWxlJ10sCiAgICAgIG5vdW5zOiBbJ0ZvdW5kZXJzIFZhdWx0JywgJ0Nyb3duIFNhbmN0dW0nLCAnR3JhbmQgU292ZXJlaWduJywgJ1ByZXN0aWdlIEF0ZWxpZXInLCAnUm95YWwgSGVyaXRhZ2UnXSwKICAgICAgZGVzY0ZuOiAodCwgbikgPT4gYFZJUCBSb3lhbCBDb2xsZWN0aW9uIHByZXN0aWdlIGNvc21ldGljIGZyb20gdGhlICR7bn0gc2VyaWVzIGluICR7dFs0XX0uYCwKICAgICAgcmVmQmFzZTogJ3ZyJwogICAgfSwKICAgIHsKICAgICAgY2F0OiAnc3BlY2lhbF9sZWdlbmRhcnknLCBsYWJlbDogJ1NwZWNpYWwgTGVnZW5kYXJ5IENvbGxlY3Rpb24nLCBjb3VudDogNDAsIHByZWZpeDogJ3NsJywgaWNvbjogJ/Cfko4nLCBjb21wYXQ6IFsnMmQnLCAnM2QnLCAncHJvZmlsZSddLAogICAgICBub3VuczogWydBcGV4IFJlbGljJywgJ015dGhpYyBIZWlybG9vbScsICdFdGVybmFsIENyb3duJywgJ0FzdHJhbCBBcnRpZmFjdCcsICdNb25vbGl0aCBDcmVzdCddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgU3BlY2lhbCBMZWdlbmRhcnkgQ29sbGVjdGlvbiBwaWVjZSBmZWF0dXJpbmcgJHtuLnRvTG93ZXJDYXNlKCl9IGNyYWZ0ZWQgaW4gJHt0WzRdfS5gLAogICAgICByZWZCYXNlOiAnc2wnCiAgICB9LAogIF07CgogIC8vIFN0cmljdCBwcmljaW5nIHN0cnVjdHVyZTogRVZFUlkgcmFyaXR5ID49IDEsMTAwIHRva2VucwogIGNvbnN0IFJBUklUSUVTID0gWwogICAgeyBrZXk6ICdjb21tb24nLCAgICBwcmljZVJhbmdlOiBbMTEwMCwgMTUwMF0sICB3ZWlnaHQ6IDIyIH0sCiAgICB7IGtleTogJ3VuY29tbW9uJywgIHByaWNlUmFuZ2U6IFsxNTAwLCAyMjAwXSwgIHdlaWdodDogMjIgfSwKICAgIHsga2V5OiAncmFyZScsICAgICAgcHJpY2VSYW5nZTogWzIyMDAsIDM1MDBdLCAgd2VpZ2h0OiAyMCB9LAogICAgeyBrZXk6ICdlcGljJywgICAgICBwcmljZVJhbmdlOiBbMzUwMCwgNTAwMF0sICB3ZWlnaHQ6IDE2IH0sCiAgICB7IGtleTogJ2xlZ2VuZGFyeScsIHByaWNlUmFuZ2U6IFs1MDAwLCA4MDAwXSwgIHdlaWdodDogMTEgfSwKICAgIHsga2V5OiAnbXl0aGljJywgICAgcHJpY2VSYW5nZTogWzgwMDAsIDE1MDAwXSwgd2VpZ2h0OiA1ICB9LAogICAgeyBrZXk6ICdleGNsdXNpdmUnLCBwcmljZVJhbmdlOiBbMTUwMDAsIDMwMDAwXSwgd2VpZ2h0OiA0IH0sCiAgXTsKCiAgY29uc3QgUkFSSVRZX0JZX0tFWSA9IHt9OwogIFJBUklUSUVTLmZvckVhY2gociA9PiB7IFJBUklUWV9CWV9LRVlbci5rZXldID0gcjsgfSk7CgogIGZ1bmN0aW9uIHBpY2tSYXJpdHkoaW5kZXgsIGNhdCwgaXNWaXApIHsKICAgIGlmIChjYXQgPT09ICd2aXBfcm95YWwnKSByZXR1cm4gKGluZGV4ICUgMiA9PT0gMCkgPyAnZXhjbHVzaXZlJyA6ICdteXRoaWMnOwogICAgaWYgKGNhdCA9PT0gJ3NwZWNpYWxfbGVnZW5kYXJ5JykgcmV0dXJuIChpbmRleCAlIDMgPT09IDApID8gJ2V4Y2x1c2l2ZScgOiAoaW5kZXggJSAyID09PSAwKSA/ICdteXRoaWMnIDogJ2xlZ2VuZGFyeSc7CiAgICBpZiAoaXNWaXApIHsKICAgICAgY29uc3QgciA9IChpbmRleCAqIDM3ICsgMTMpICUgMTAwOwogICAgICBpZiAociA8IDE4KSByZXR1cm4gJ3JhcmUnOwogICAgICBpZiAociA8IDQ4KSByZXR1cm4gJ2VwaWMnOwogICAgICBpZiAociA8IDc2KSByZXR1cm4gJ2xlZ2VuZGFyeSc7CiAgICAgIGlmIChyIDwgOTIpIHJldHVybiAnbXl0aGljJzsKICAgICAgcmV0dXJuICdleGNsdXNpdmUnOwogICAgfQogICAgY29uc3QgciA9IChpbmRleCAqIDM3ICsgMTMpICUgOTY7IC8vIGV4Y2x1ZGUgJ2V4Y2x1c2l2ZScgZnJvbSByYW5kb20gc3RhbmRhcmQKICAgIGxldCBhY2MgPSAwOwogICAgZm9yIChsZXQgaSA9IDA7IGkgPCBSQVJJVElFUy5sZW5ndGggLSAxOyBpKyspIHsKICAgICAgYWNjICs9IFJBUklUSUVTW2ldLndlaWdodDsKICAgICAgaWYgKHIgPCBhY2MpIHJldHVybiBSQVJJVElFU1tpXS5rZXk7CiAgICB9CiAgICByZXR1cm4gJ3JhcmUnOwogIH0KCiAgZnVuY3Rpb24gY2FsY1ByaWNlKHJhcml0eSwgaW5kZXgpIHsKICAgIGNvbnN0IHNwZWMgPSBSQVJJVFlfQllfS0VZW3Jhcml0eV0gfHwgUkFSSVRJRVNbMl07CiAgICBjb25zdCBbbG8sIGhpXSA9IHNwZWMucHJpY2VSYW5nZTsKICAgIGNvbnN0IHNwYW4gPSBNYXRoLm1heCgxMCwgaGkgLSBsbyk7CiAgICBjb25zdCByYXcgPSBsbyArICgoaW5kZXggKiAxOTcgKyA0MykgJSAoc3BhbiArIDEpKTsKICAgIGNvbnN0IHJvdW5kZWQgPSBNYXRoLnJvdW5kKHJhdyAvIDEwKSAqIDEwOwogICAgcmV0dXJuIE1hdGgubWF4KDExMDAsIE1hdGgubWluKGhpLCBNYXRoLm1heChsbywgcm91bmRlZCkpKTsKICB9CgogIGZ1bmN0aW9uIGJ1aWxkQ29uZmlnRm9ySXRlbShjYXQsIHRoZW1lLCBpLCByYXJpdHkpIHsKICAgIGNvbnN0IHByaW1hcnkgPSB0aGVtZVsxXTsKICAgIGNvbnN0IHNlY29uZGFyeSA9IHRoZW1lWzJdOwogICAgY29uc3QgYmcgPSB0aGVtZVszXTsKICAgIGNvbnN0IHBpdGNoID0gTnVtYmVyKCh0aGVtZVs1XSAqICgwLjk0ICsgKChpICUgNykgKiAwLjAyNSkpKS50b0ZpeGVkKDMpKTsKICAgIGNvbnN0IHdhdmVmb3JtcyA9IFsndHJpYW5nbGUnLCAnc2luZScsICdzYXd0b290aCcsICdzcXVhcmUnXTsKICAgIGNvbnN0IHdhdmUgPSB3YXZlZm9ybXNbaSAlIHdhdmVmb3Jtcy5sZW5ndGhdOwoKICAgIGlmIChjYXQgPT09ICdzb3VuZCcpIHsKICAgICAgcmV0dXJuIHsKICAgICAgICB3YXZlLAogICAgICAgIG1vdmVGOiBNYXRoLnJvdW5kKDE2MCArICgoaSAqIDI5KSAlIDI4MCkpLAogICAgICAgIGxhbmRGOiBNYXRoLnJvdW5kKDExMCArICgoaSAqIDIzKSAlIDIxMCkpLAogICAgICAgIGNhcEY6IE1hdGgucm91bmQoOTAgKyAoKGkgKiAxOSkgJSAxNzApKSwKICAgICAgICBjaGVja0Y6IE1hdGgucm91bmQoNTIwICsgKChpICogMzEpICUgMzYwKSksCiAgICAgICAgdmljdG9yeUY6IE1hdGgucm91bmQoNDQwICsgKChpICogMzcpICUgMjIwKSksCiAgICAgICAgbkZyZXE6IE1hdGgucm91bmQoNzUwICsgKChpICogODMpICUgMTgwMCkpLAogICAgICAgIHBpdGNoLAogICAgICB9OwogICAgfQogICAgaWYgKGNhdCA9PT0gJ2FuaW0nIHx8IGNhdCA9PT0gJ2NhcHR1cmVfZngnIHx8IGNhdCA9PT0gJ2NoZWNrX2Z4JyB8fCBjYXQgPT09ICdjaGVja21hdGVfZngnIHx8IGNhdCA9PT0gJ3ZpY3RvcnlfZngnIHx8IGNhdCA9PT0gJ2RlZmVhdF9meCcpIHsKICAgICAgcmV0dXJuIHsKICAgICAgICBjb2xvcnM6IFtwcmltYXJ5LCBzZWNvbmRhcnksICcjZjVlZmUyJ10sCiAgICAgICAgZHVyYXRpb25NczogMTgwICsgKChpICogMzUpICUgMjYwKSwKICAgICAgICBwYXJ0aWNsZXM6IDggKyAoaSAlIDE0KSwKICAgICAgICByaW5nU2NhbGU6IE51bWJlcigoMS4yICsgKChpICUgNikgKiAwLjEyKSkudG9GaXhlZCgyKSksCiAgICAgICAgc3R5bGU6IFsnZ2xvdycsICdyaXBwbGUnLCAnYnVyc3QnLCAncmliYm9uJywgJ3ByaXNtJywgJ2VjbGlwc2UnXVtpICUgNl0sCiAgICAgICAgcmFyaXR5LAogICAgICB9OwogICAgfQogICAgaWYgKGNhdCA9PT0gJ2JvYXJkX2xpZ2h0aW5nJykgewogICAgICByZXR1cm4gewogICAgICAgIGdsb3dDb2xvcjogcHJpbWFyeSwKICAgICAgICBlZGdlQ29sb3I6IHNlY29uZGFyeSwKICAgICAgICBibHVyUHg6IDE4ICsgKGkgJSA1KSAqIDYsCiAgICAgICAgc3ByZWFkUHg6IDIgKyAoaSAlIDQpICogMiwKICAgICAgICBvcGFjaXR5OiBOdW1iZXIoKDAuMjggKyAoKGkgJSA1KSAqIDAuMDgpKS50b0ZpeGVkKDIpKSwKICAgICAgICBhbmdsZURlZzogKGkgKiAyMykgJSAzNjAsCiAgICAgIH07CiAgICB9CiAgICBpZiAoY2F0ID09PSAnY3Vyc29yX2Z4JykgewogICAgICByZXR1cm4gewogICAgICAgIGMxOiBwcmltYXJ5LAogICAgICAgIGMyOiBzZWNvbmRhcnksCiAgICAgICAgZ2x5cGhzOiBbWyfinKYnLCAn4peGJ10sIFsn4pynJywgJ+KYhSddLCBbJ+KcvycsICfinYAnXSwgWyfil4gnLCAn4oCiJ10sIFsn4pqhJywgJ+KcpiddLCBbJ+KdhCcsICfii4YnXV1baSAlIDZdLAogICAgICAgIHNpemU6IDEyICsgKGkgJSA2KSAqIDIsCiAgICAgICAgZGVjYXlNczogMzYwICsgKGkgJSA1KSAqIDYwLAogICAgICB9OwogICAgfQogICAgaWYgKGNhdCA9PT0gJ3VzZXJuYW1lX2Z4JykgewogICAgICByZXR1cm4gewogICAgICAgIGdyYWRpZW50OiBgbGluZWFyLWdyYWRpZW50KDkwZGVnLCAke3ByaW1hcnl9LCAjZjhmYWZjLCAke3NlY29uZGFyeX0sICR7cHJpbWFyeX0pYCwKICAgICAgICBzaGFkb3c6IGAwIDAgMTJweCAke3ByaW1hcnl9NjZgLAogICAgICAgIGFuaW1hdGVkOiByYXJpdHkgIT09ICdjb21tb24nLAogICAgICB9OwogICAgfQogICAgcmV0dXJuIHsKICAgICAgcHJpbWFyeSwKICAgICAgc2Vjb25kYXJ5LAogICAgICBiZywKICAgICAgYWNjZW50OiB0aGVtZVsxXSwKICAgICAgZmluaXNoOiB0aGVtZVs0XSwKICAgICAgdmFyaWFudElkeDogaSArIDEsCiAgICB9OwogIH0KCiAgZnVuY3Rpb24gYnVpbGRDYXRhbG9nKCkgewogICAgY29uc3Qgb3V0ID0gW107CiAgICBjb25zdCBzZWVuSWRzID0gbmV3IFNldCgpOwogICAgY29uc3Qgc2Vlbk5hbWVzID0gbmV3IFNldCgpOwogICAgY29uc3Qgcm9tYW4gPSBbJ0knLCAnSUknLCAnSUlJJywgJ0lWJywgJ1YnLCAnVkknLCAnVklJJywgJ1ZJSUknLCAnSVgnLCAnWCcsICdYSScsICdYSUknXTsKICAgIGxldCBnbG9iYWxJZHggPSAxOwoKICAgIC8vIFN0ZXAgMTogQXNzaWduIGV4YWN0bHkgNTAwIFZJUCBpdGVtcyAoYWxsIDQwIGluIHZpcF9yb3lhbCArIDQ2MCBkaXN0cmlidXRlZCBhY3Jvc3MgdGhlIHJlbWFpbmluZyAxLDA0MCkKICAgIGNvbnN0IHZpcFRhcmdldE5vblJveWFsID0gNDYwOwogICAgY29uc3QgdG90YWxOb25Sb3lhbCA9IDEwNDA7CiAgICBjb25zdCB2aXBGbGFnc05vblJveWFsID0gbmV3IEFycmF5KHRvdGFsTm9uUm95YWwpLmZpbGwoZmFsc2UpOwogICAgLy8gRGV0ZXJtaW5pc3RpYyBldmVubHktc3BhY2VkIGRpc3RyaWJ1dGlvbiB5aWVsZGluZyBFWEFDVExZIDQ2MCB0cnVlIGZsYWdzCiAgICBsZXQgcGxhY2VkID0gMDsKICAgIGZvciAobGV0IGsgPSAwOyBrIDwgdG90YWxOb25Sb3lhbDsgaysrKSB7CiAgICAgIGNvbnN0IGV4cGVjdGVkID0gTWF0aC5mbG9vcigoKGsgKyAxKSAqIHZpcFRhcmdldE5vblJveWFsKSAvIHRvdGFsTm9uUm95YWwpOwogICAgICBpZiAoZXhwZWN0ZWQgPiBwbGFjZWQpIHsKICAgICAgICB2aXBGbGFnc05vblJveWFsW2tdID0gdHJ1ZTsKICAgICAgICBwbGFjZWQrKzsKICAgICAgfQogICAgfQoKICAgIGxldCBub25Sb3lhbEN1cnNvciA9IDA7CgogICAgZm9yIChjb25zdCBzcGVjIG9mIENBVEVHT1JZX1NQRUNTKSB7CiAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgc3BlYy5jb3VudDsgaSsrKSB7CiAgICAgICAgY29uc3QgdGhlbWUgPSBUSEVNRVNbKGkgKiA1ICsgTWF0aC5mbG9vcihpIC8gc3BlYy5ub3Vucy5sZW5ndGgpICogNyArIHNwZWMucHJlZml4LmNoYXJDb2RlQXQoMCkpICUgVEhFTUVTLmxlbmd0aF07CiAgICAgICAgY29uc3Qgbm91biA9IHNwZWMubm91bnNbaSAlIHNwZWMubm91bnMubGVuZ3RoXTsKICAgICAgICBjb25zdCB0aWVyTGFiZWwgPSByb21hbltNYXRoLmZsb29yKGkgLyBUSEVNRVMubGVuZ3RoKSAlIHJvbWFuLmxlbmd0aF07CiAgICAgICAgbGV0IG5hbWUgPSBgJHt0aGVtZVswXX0gJHtub3VufWA7CiAgICAgICAgaWYgKHNlZW5OYW1lcy5oYXMobmFtZS50b0xvd2VyQ2FzZSgpKSkgewogICAgICAgICAgbmFtZSA9IGAke3RoZW1lWzBdfSAke25vdW59ICR7dGllckxhYmVsfWA7CiAgICAgICAgfQogICAgICAgIGxldCBzdWZmaXhOdW0gPSBpICsgMTsKICAgICAgICB3aGlsZSAoc2Vlbk5hbWVzLmhhcyhuYW1lLnRvTG93ZXJDYXNlKCkpKSB7CiAgICAgICAgICBuYW1lID0gYCR7dGhlbWVbMF19ICR7bm91bn0gIyR7U3RyaW5nKHN1ZmZpeE51bSkucGFkU3RhcnQoMiwgJzAnKX1gOwogICAgICAgICAgc3VmZml4TnVtKys7CiAgICAgICAgfQogICAgICAgIHNlZW5OYW1lcy5hZGQobmFtZS50b0xvd2VyQ2FzZSgpKTsKCiAgICAgICAgY29uc3QgaXNWaXAgPSBzcGVjLmNhdCA9PT0gJ3ZpcF9yb3lhbCcgPyB0cnVlIDogdmlwRmxhZ3NOb25Sb3lhbFtub25Sb3lhbEN1cnNvcisrXTsKICAgICAgICBjb25zdCByYXJpdHkgPSBwaWNrUmFyaXR5KGdsb2JhbElkeCwgc3BlYy5jYXQsIGlzVmlwKTsKICAgICAgICBjb25zdCBwcmljZSA9IGNhbGNQcmljZShyYXJpdHksIGdsb2JhbElkeCk7CiAgICAgICAgY29uc3QgaWQgPSBgY3YxOF8ke3NwZWMucHJlZml4fV8ke1N0cmluZyhpICsgMSkucGFkU3RhcnQoMywgJzAnKX1gOwogICAgICAgIGlmIChzZWVuSWRzLmhhcyhpZCkpIHsKICAgICAgICAgIHRocm93IG5ldyBFcnJvcihgRHVwbGljYXRlIGNhdGFsb2cgSUQgZGV0ZWN0ZWQ6ICR7aWR9YCk7CiAgICAgICAgfQogICAgICAgIHNlZW5JZHMuYWRkKGlkKTsKCiAgICAgICAgY29uc3QgcmVmID0gYCR7c3BlYy5yZWZCYXNlfV8ke3RoZW1lWzBdLnRvTG93ZXJDYXNlKCkucmVwbGFjZSgvW15hLXowLTldKy9nLCAnXycpfV8ke1N0cmluZyhpICsgMSkucGFkU3RhcnQoMywgJzAnKX1gOwogICAgICAgIGNvbnN0IGNvbmZpZyA9IGJ1aWxkQ29uZmlnRm9ySXRlbShzcGVjLmNhdCwgdGhlbWUsIGksIHJhcml0eSk7CgogICAgICAgIG91dC5wdXNoKHsKICAgICAgICAgIGlkLAogICAgICAgICAgY2F0OiBzcGVjLmNhdCwKICAgICAgICAgIGNhdExhYmVsOiBzcGVjLmxhYmVsLAogICAgICAgICAgcmVmLAogICAgICAgICAgbmFtZSwKICAgICAgICAgIGRlc2M6IHNwZWMuZGVzY0ZuKHRoZW1lLCBub3VuKSwKICAgICAgICAgIHJhcml0eSwKICAgICAgICAgIHByaWNlLAogICAgICAgICAgcHJvT25seTogaXNWaXAsCiAgICAgICAgICBmZWF0dXJlZDogKGdsb2JhbElkeCAlIDI5ID09PSAwKSB8fCAoc3BlYy5jYXQgPT09ICd2aXBfcm95YWwnICYmIGkgPCA2KSB8fCAoc3BlYy5jYXQgPT09ICdzcGVjaWFsX2xlZ2VuZGFyeScgJiYgaSA8IDQpLAogICAgICAgICAgaXNOZXc6IGdsb2JhbElkeCA+IDkwMCB8fCAoaSAlIDE5ID09PSAwKSwKICAgICAgICAgIGljb246IHNwZWMuaWNvbiwKICAgICAgICAgIHNlYXNvbjogc3BlYy5jYXQgPT09ICdzZWFzb25hbCcgPyBbJ1dpbnRlcicsICdTcHJpbmcnLCAnU3VtbWVyJywgJ0F1dHVtbicsICdHYWxhJ11baSAlIDVdIDogbnVsbCwKICAgICAgICAgIGNvbXBhdDogc3BlYy5jb21wYXQuc2xpY2UoKSwKICAgICAgICAgIHBhbGV0dGU6IHsKICAgICAgICAgICAgcHJpbWFyeTogdGhlbWVbMV0sCiAgICAgICAgICAgIHNlY29uZGFyeTogdGhlbWVbMl0sCiAgICAgICAgICAgIGJnOiB0aGVtZVszXSwKICAgICAgICAgIH0sCiAgICAgICAgICBjb25maWcsCiAgICAgICAgICBhZGRlZEF0OiBgMjAyNy0wMS0ke1N0cmluZygxICsgKGdsb2JhbElkeCAlIDI4KSkucGFkU3RhcnQoMiwgJzAnKX1gLAogICAgICAgICAgY3YxODogdHJ1ZSwKICAgICAgICB9KTsKICAgICAgICBnbG9iYWxJZHgrKzsKICAgICAgfQogICAgfQoKICAgIHJldHVybiBvdXQ7CiAgfQoKICBjb25zdCBHRU5FUkFURURfMTA4MCA9IGJ1aWxkQ2F0YWxvZygpOwoKICBmdW5jdGlvbiBoZXhUb0ludChoZXgpIHsKICAgIHRyeSB7CiAgICAgIHJldHVybiBwYXJzZUludChTdHJpbmcoaGV4IHx8ICcjZDRiMzc1JykucmVwbGFjZSgnIycsICcnKSwgMTYpOwogICAgfSBjYXRjaCAoZSkgewogICAgICByZXR1cm4gMHhkNGIzNzU7CiAgICB9CiAgfQoKICBmdW5jdGlvbiByZWdpc3RlclRoZW1lc0ludG9HYW1lKCkgewogICAgY29uc3QgYnQgPSBnbG9iYWwuQk9BUkRfVEhFTUVTOwogICAgY29uc3QgcHMgPSBnbG9iYWwuUElFQ0VfU1RZTEVTOwogICAgY29uc3QgbWEgPSBnbG9iYWwuTU9WRV9BTklNX1RIRU1FUzsKICAgIGNvbnN0IGV2ID0gZ2xvYmFsLkVOVl8zRDsKICAgIGNvbnN0IHNwID0gZ2xvYmFsLlNPVU5EX1BBQ0tTOwogICAgY29uc3QgbnAgPSBnbG9iYWwuTkFNRVBMQVRFUzsKICAgIGNvbnN0IGJkID0gZ2xvYmFsLkJBREdFU19ERUY7CiAgICBjb25zdCBmeCA9IGdsb2JhbC5DTElDS19GWF9USEVNRVM7CgogICAgZm9yIChjb25zdCBpdCBvZiBHRU5FUkFURURfMTA4MCkgewogICAgICBjb25zdCBwYWwgPSBpdC5wYWxldHRlIHx8IHsgcHJpbWFyeTogJyNlOGNmYTAnLCBzZWNvbmRhcnk6ICcjNmU0ZTM0JywgYmc6ICcjMTUxNDE5JyB9OwogICAgICBjb25zdCBjZmcgPSBpdC5jb25maWcgfHwge307CiAgICAgIGlmIChpdC5jYXQgPT09ICdib2FyZCcgJiYgYnQgJiYgIWJ0W2l0LnJlZl0pIHsKICAgICAgICBidFtpdC5yZWZdID0gewogICAgICAgICAgbmFtZTogaXQubmFtZSwKICAgICAgICAgIGxpZ2h0OiBwYWwucHJpbWFyeSwKICAgICAgICAgIGRhcms6IHBhbC5zZWNvbmRhcnksCiAgICAgICAgICBsaWdodDNkOiBoZXhUb0ludChwYWwucHJpbWFyeSksCiAgICAgICAgICBkYXJrM2Q6IGhleFRvSW50KHBhbC5zZWNvbmRhcnkpLAogICAgICAgICAgcHJvT25seTogQm9vbGVhbihpdC5wcm9Pbmx5KSwKICAgICAgICAgIGl0ZW1JZDogaXQuaWQsCiAgICAgICAgfTsKICAgICAgfSBlbHNlIGlmIChpdC5jYXQgPT09ICdwaWVjZXMnICYmIHBzICYmICFwc1tpdC5yZWZdKSB7CiAgICAgICAgcHNbaXQucmVmXSA9IHsKICAgICAgICAgIG5hbWU6IGl0Lm5hbWUsCiAgICAgICAgICB3RmlsbDogcGFsLnByaW1hcnksCiAgICAgICAgICB3U3Ryb2tlOiBwYWwuYmcsCiAgICAgICAgICBiRmlsbDogcGFsLmJnLAogICAgICAgICAgYlN0cm9rZTogcGFsLnByaW1hcnksCiAgICAgICAgICBwcm9Pbmx5OiBCb29sZWFuKGl0LnByb09ubHkpLAogICAgICAgICAgaXRlbUlkOiBpdC5pZCwKICAgICAgICB9OwogICAgICB9IGVsc2UgaWYgKChpdC5jYXQgPT09ICdhbmltJyB8fCBpdC5jYXQgPT09ICdjYXB0dXJlX2Z4JyB8fCBpdC5jYXQgPT09ICdjaGVja19meCcgfHwgaXQuY2F0ID09PSAnY2hlY2ttYXRlX2Z4JyB8fCBpdC5jYXQgPT09ICd2aWN0b3J5X2Z4JyB8fCBpdC5jYXQgPT09ICdkZWZlYXRfZngnKSAmJiBtYSAmJiAhbWFbaXQucmVmXSkgewogICAgICAgIG1hW2l0LnJlZl0gPSB7CiAgICAgICAgICBuYW1lOiBpdC5uYW1lLAogICAgICAgICAgcHJvT25seTogQm9vbGVhbihpdC5wcm9Pbmx5KSwKICAgICAgICAgIGNvbG9yczogY2ZnLmNvbG9ycyB8fCBbcGFsLnByaW1hcnksIHBhbC5zZWNvbmRhcnksICcjZjVlZmUyJ10sCiAgICAgICAgICBoZXg6IChjZmcuY29sb3JzIHx8IFtwYWwucHJpbWFyeSwgcGFsLnNlY29uZGFyeSwgJyNmNWVmZTInXSkubWFwKGhleFRvSW50KSwKICAgICAgICAgIGR1cmF0aW9uTXM6IGNmZy5kdXJhdGlvbk1zIHx8IDI0MCwKICAgICAgICAgIHBhcnRpY2xlczogY2ZnLnBhcnRpY2xlcyB8fCAxMCwKICAgICAgICAgIHN0eWxlOiBjZmcuc3R5bGUgfHwgJ2dsb3cnLAogICAgICAgICAgc3VidGl0bGU6IGl0LmRlc2MsCiAgICAgICAgICBpdGVtSWQ6IGl0LmlkLAogICAgICAgIH07CiAgICAgIH0gZWxzZSBpZiAoaXQuY2F0ID09PSAnZW52M2QnICYmIGV2ICYmICFldltpdC5yZWZdKSB7CiAgICAgICAgZXZbaXQucmVmXSA9IHsKICAgICAgICAgIG5hbWU6IGl0Lm5hbWUsCiAgICAgICAgICBkZXNjOiBpdC5kZXNjLAogICAgICAgICAgcHJvT25seTogQm9vbGVhbihpdC5wcm9Pbmx5KSwKICAgICAgICAgIGdyYWQ6IGBsaW5lYXItZ3JhZGllbnQoMTM1ZGVnLCAke3BhbC5zZWNvbmRhcnl9NTUgMCUsICR7cGFsLmJnfSA2MiUsICR7cGFsLnByaW1hcnl9MzMgMTAwJSlgLAogICAgICAgICAgYW1iaWVudDogaGV4VG9JbnQocGFsLnByaW1hcnkpLAogICAgICAgICAgaXRlbUlkOiBpdC5pZCwKICAgICAgICB9OwogICAgICB9IGVsc2UgaWYgKGl0LmNhdCA9PT0gJ3NvdW5kJyAmJiBzcCAmJiAhc3BbaXQucmVmXSkgewogICAgICAgIHNwW2l0LnJlZl0gPSB7CiAgICAgICAgICBuYW1lOiBpdC5uYW1lLAogICAgICAgICAgd2F2ZTogY2ZnLndhdmUgfHwgJ3RyaWFuZ2xlJywKICAgICAgICAgIG1vdmVGOiBjZmcubW92ZUYgfHwgMjIwLAogICAgICAgICAgbGFuZEY6IGNmZy5sYW5kRiB8fCAxNjAsCiAgICAgICAgICBjYXBGOiBjZmcuY2FwRiB8fCAxMzAsCiAgICAgICAgICBjaGVja0Y6IGNmZy5jaGVja0YgfHwgNTg3LAogICAgICAgICAgdmljdG9yeUY6IGNmZy52aWN0b3J5RiB8fCA1MjMsCiAgICAgICAgICBuRnJlcTogY2ZnLm5GcmVxIHx8IDEyMDAsCiAgICAgICAgICBwaXRjaDogY2ZnLnBpdGNoIHx8IDEuMCwKICAgICAgICAgIGRlc2M6IGl0LmRlc2MsCiAgICAgICAgICBwcm9Pbmx5OiBCb29sZWFuKGl0LnByb09ubHkpLAogICAgICAgICAgaXRlbUlkOiBpdC5pZCwKICAgICAgICB9OwogICAgICB9IGVsc2UgaWYgKGl0LmNhdCA9PT0gJ25hbWVwbGF0ZScgJiYgbnAgJiYgIW5wW2l0LnJlZl0pIHsKICAgICAgICBucFtpdC5yZWZdID0gewogICAgICAgICAgbmFtZTogaXQubmFtZSwKICAgICAgICAgIGNsczogJ2N2MTgtbmFtZXBsYXRlLWR5bmFtaWMnLAogICAgICAgICAgcGFsZXR0ZTogcGFsLAogICAgICAgICAgcHJvT25seTogQm9vbGVhbihpdC5wcm9Pbmx5KSwKICAgICAgICAgIGl0ZW1JZDogaXQuaWQsCiAgICAgICAgfTsKICAgICAgfSBlbHNlIGlmIChpdC5jYXQgPT09ICdiYWRnZScgJiYgYmQgJiYgIWJkW2l0LnJlZl0pIHsKICAgICAgICBiZFtpdC5yZWZdID0gewogICAgICAgICAgbmFtZTogaXQubmFtZSwKICAgICAgICAgIGljb246IGl0Lmljb24gfHwgJ+KXhicsCiAgICAgICAgICBjb2xvcjogcGFsLnByaW1hcnksCiAgICAgICAgICBwcm9Pbmx5OiBCb29sZWFuKGl0LnByb09ubHkpLAogICAgICAgICAgaXRlbUlkOiBpdC5pZCwKICAgICAgICB9OwogICAgICB9IGVsc2UgaWYgKGl0LmNhdCA9PT0gJ2N1cnNvcl9meCcgJiYgZnggJiYgIWZ4W2l0LnJlZl0pIHsKICAgICAgICBmeFtpdC5yZWZdID0gewogICAgICAgICAgbmFtZTogaXQubmFtZSwKICAgICAgICAgIHByb09ubHk6IEJvb2xlYW4oaXQucHJvT25seSksCiAgICAgICAgICBjMTogY2ZnLmMxIHx8IHBhbC5wcmltYXJ5LAogICAgICAgICAgYzI6IGNmZy5jMiB8fCBwYWwuc2Vjb25kYXJ5LAogICAgICAgICAgZ2x5cGhzOiBjZmcuZ2x5cGhzIHx8IFsn4pymJywgJ+KXhiddLAogICAgICAgICAgZ3JhZDogYHJhZGlhbC1ncmFkaWVudChjaXJjbGUgYXQgNTAlIDQ1JSwgJHtwYWwucHJpbWFyeX00MCwgJHtwYWwuYmd9IDc0JSlgLAogICAgICAgICAgaXRlbUlkOiBpdC5pZCwKICAgICAgICB9OwogICAgICB9CiAgICB9CiAgfQoKICBmdW5jdGlvbiBtZXJnZUludG9TaG9wSXRlbXMoKSB7CiAgICBpZiAoIUFycmF5LmlzQXJyYXkoZ2xvYmFsLlNIT1BfSVRFTVMpKSB7CiAgICAgIGdsb2JhbC5TSE9QX0lURU1TID0gR0VORVJBVEVEXzEwODAuc2xpY2UoKTsKICAgICAgcmV0dXJuOwogICAgfQogICAgLy8gUHJlc2VydmUgY3VzdG9tIHVzZXItYWRkZWQgYWRtaW4gaXRlbXMgKGlmIGFueSkgb3V0c2lkZSBsZWdhY3kgZmlsbGVyL2R1cGxpY2F0ZXMKICAgIGNvbnN0IGN1c3RvbUl0ZW1zID0gZ2xvYmFsLlNIT1BfSVRFTVMuZmlsdGVyKGl0ID0+CiAgICAgIGl0ICYmIGl0LmN1c3RvbUFkbWluID09PSB0cnVlICYmICFTdHJpbmcoaXQuaWQgfHwgJycpLnN0YXJ0c1dpdGgoJ2F0ZWxpZXJfNTAwXycpCiAgICApOwogICAgLy8gUmVwbGFjZSBnbG9iYWwgU0hPUF9JVEVNUyBpbiBwbGFjZSBzbyBhbGwgcmVmZXJlbmNlcyBzdGF5IGludGFjdAogICAgZ2xvYmFsLlNIT1BfSVRFTVMubGVuZ3RoID0gMDsKICAgIGZvciAoY29uc3QgaXQgb2YgR0VORVJBVEVEXzEwODApIHsKICAgICAgZ2xvYmFsLlNIT1BfSVRFTVMucHVzaChpdCk7CiAgICB9CiAgICBmb3IgKGNvbnN0IGNpIG9mIGN1c3RvbUl0ZW1zKSB7CiAgICAgIGlmICghR0VORVJBVEVEXzEwODAuc29tZSh4ID0+IHguaWQgPT09IGNpLmlkKSkgewogICAgICAgIGdsb2JhbC5TSE9QX0lURU1TLnB1c2goY2kpOwogICAgICB9CiAgICB9CiAgfQoKICBnbG9iYWwuQ1ZfU0hPUF9DQVRFR09SSUVTID0gQ0FURUdPUllfU1BFQ1MubWFwKHMgPT4gKHsKICAgIGNhdDogcy5jYXQsCiAgICBsYWJlbDogcy5sYWJlbCwKICAgIGljb246IHMuaWNvbiwKICAgIGNvdW50OiBzLmNvdW50LAogICAgY29tcGF0OiBzLmNvbXBhdC5zbGljZSgpLAogIH0pKTsKICBnbG9iYWwuQ1ZfUkFSSVRZX1BSSUNJTkcgPSBSQVJJVElFUy5tYXAociA9PiAoeyBrZXk6IHIua2V5LCBtaW46IHIucHJpY2VSYW5nZVswXSwgbWF4OiByLnByaWNlUmFuZ2VbMV0gfSkpOwogIGdsb2JhbC5DVl9DQVRBTE9HXzEwODAgPSBHRU5FUkFURURfMTA4MDsKICBnbG9iYWwuY3ZSZWdpc3RlclNob3BUaGVtZXMgPSByZWdpc3RlclRoZW1lc0ludG9HYW1lOwogIGdsb2JhbC5jdk1lcmdlU2hvcENhdGFsb2cgPSBtZXJnZUludG9TaG9wSXRlbXM7CgogIHJlZ2lzdGVyVGhlbWVzSW50b0dhbWUoKTsKICBtZXJnZUludG9TaG9wSXRlbXMoKTsKCiAgLy8gQ29tbW9uSlMgZXhwb3J0IGZvciBhdXRvbWF0ZWQgTm9kZS5qcyB0ZXN0aW5nIGFuZCBiYWNrZW5kIGNhdGFsb2cgbG9hZGluZwogIGlmICh0eXBlb2YgbW9kdWxlICE9PSAndW5kZWZpbmVkJyAmJiBtb2R1bGUuZXhwb3J0cykgewogICAgbW9kdWxlLmV4cG9ydHMgPSB7CiAgICAgIGNhdGFsb2c6IEdFTkVSQVRFRF8xMDgwLAogICAgICBjYXRlZ29yaWVzOiBnbG9iYWwuQ1ZfU0hPUF9DQVRFR09SSUVTLAogICAgICByYXJpdGllczogZ2xvYmFsLkNWX1JBUklUWV9QUklDSU5HLAogICAgfTsKICB9Cn0pKHR5cGVvZiB3aW5kb3cgIT09ICd1bmRlZmluZWQnID8gd2luZG93IDogZ2xvYmFsVGhpcyk7Cg==',
      'cv-shop-catalog-v19-expansion.js': 'LyogPT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PQogKiBDSEVTU1ZFUlNFIFYxOSDigJQgMSwwMDAtSVRFTSBMVVhVUlkgRVhQQU5TSU9OIENBVEFMT0cKICogLSBQcmVzZXJ2ZXMgQUxMIDEsMDgwIGV4aXN0aW5nIFYxOCBpdGVtcyBpbnRhY3QgKGN2MThfKikKICogLSBBZGRzIEVYQUNUTFkgMSwwMDAgYnJhbmQtbmV3IHVuaXF1ZSBpdGVtcyAoY3YxOV8qKToKICogICAgIOKAoiA1MDAgYWRkaXRpb25hbCBzdGFuZGFyZCBpdGVtcyAocHJvT25seTogZmFsc2UpCiAqICAgICDigKIgNTAwIGFkZGl0aW9uYWwgVklQLWV4Y2x1c2l2ZSBpdGVtcyAocHJvT25seTogdHJ1ZSkKICogLSBDb21iaW5lZCB0b3RhbDogMiwwODAgaXRlbXMgKDEsMDAwIFZJUC1leGNsdXNpdmUgLyAxLDA4MCBzdGFuZGFyZCkKICogLSBTdHJpY3QgcHJpY2luZyBhY3Jvc3MgOCByYXJpdGllcyAoQUxMIGl0ZW1zID49IDEsMTAwIHRva2VucykKICogLSBJbmNsdWRlcyBSb3lhbCBMaW1pdGVkIHRpZXIgKDMwLDAwMCsgdG9rZW5zKQogKiAtIFJpY2ggYXJ0d29yayBtZXRhZGF0YSAobWF0ZXJpYWwsIHBhdHRlcm4sIGxpZ2h0aW5nLCBmaW5pc2gsIHZhcmlhbnQpCiAqID09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0gKi8KKGZ1bmN0aW9uIChnbG9iYWwpIHsKICAndXNlIHN0cmljdCc7CgogIC8vIDI0IGJyYW5kLW5ldyBWMTkgbHV4dXJ5IHRoZW1lcyBkaXN0aW5jdCBmcm9tIFYxOAogIGNvbnN0IFYxOV9USEVNRVMgPSBbCiAgICBbJ0JsYWNrIERpYW1vbmQnLCAgICcjZTJlOGYwJywgJyMzMzQxNTUnLCAnIzA2MDcwYScsICdjdXQgYmxhY2sgZGlhbW9uZCAmIGJydXNoZWQgcGxhdGludW0nLCAgICAxLjA0XSwKICAgIFsnU292ZXJlaWduIFBlYXJsJywgJyNmZmY3ZWQnLCAnI2Q0YTM3MycsICcjMWQxNjEyJywgJ2x1c3Ryb3VzIFNvdXRoIFNlYSBwZWFybCAmIHdhcm0gZ29sZCcsICAgIDEuMDhdLAogICAgWydPbnl4IEltcGVyaWFsJywgICAnI2Y1ZDA4YScsICcjN2M1YzI2JywgJyMwYzBhMDgnLCAnY2FydmVkIGJsYWNrIG9ueXggJiBpbXBlcmlhbCBnb2xkIGxlYWYnLCAgMC45Nl0sCiAgICBbJ1NvbGFyaXMgR29sZCcsICAgICcjZmVmMDhhJywgJyNjYThhMDQnLCAnIzFmMTYwNicsICdidXJuaXNoZWQgc29sYXIgZ29sZCAmIGFtYmVyIGdsYXNzJywgICAgICAxLjE0XSwKICAgIFsnTmVidWxhIFZvaWQnLCAgICAgJyNjMDg0ZmMnLCAnIzRmNDZlNScsICcjMDkwNzE3JywgJ2RlZXAgbmVidWxhIGluZGlnbyAmIHZpb2xldCBzdGFyZHVzdCcsICAgIDEuMjhdLAogICAgWydUaXRhbml1bSBQdWxzZScsICAnI2NiZDVlMScsICcjMGVhNWU5JywgJyMwYTExMTknLCAnYWVyb3NwYWNlIHRpdGFuaXVtICYgZWxlY3RyaWMgYmx1ZSByaW0nLCAgMS4xOF0sCiAgICBbJ0JvcmRlYXV4IFZlbHZldCcsICcjZmRhNGFmJywgJyM4ODEzMzcnLCAnIzFkMDgwZicsICdib3JkZWF1eCB2ZWx2ZXQgJiBhZ2VkIGNoYW1wYWduZSB0cmltJywgICAwLjkyXSwKICAgIFsnVG91cm1hbGluZScsICAgICAgJyM1ZWVhZDQnLCAnI2JlMTIzYycsICcjMGIxNzE4JywgJ2JpLWNvbG9yIHRvdXJtYWxpbmUgJiByb3NlIGJyYXNzJywgICAgICAgIDEuMjRdLAogICAgWydNYWxhY2hpdGUnLCAgICAgICAnIzRhZGU4MCcsICcjMTY2NTM0JywgJyMwNjE4MGQnLCAnYmFuZGVkIGdyZWVuIG1hbGFjaGl0ZSAmIHNhdGluIGdvbGQnLCAgICAgMS4xMF0sCiAgICBbJ0Jpc2NheSBCbHVlJywgICAgICcjOTNjNWZkJywgJyMxZTNhOGEnLCAnIzA3MTEyNCcsICdhYnlzc2FsIGJpc2NheSBibHVlICYgc2lsdmVyZWQgbmlja2VsJywgICAxLjIwXSwKICAgIFsnQ2hhbXBhZ25lIE5vaXInLCAgJyNmM2UxYjgnLCAnIzhmNzI0MCcsICcjMGUwZDBiJywgJ3ZpbnRhZ2UgY2hhbXBhZ25lIHNpbGsgJiBtYXR0ZSBub2lyJywgICAgIDEuMDJdLAogICAgWydNb29uc3RvbmUnLCAgICAgICAnI2UwZjJmZScsICcjNjQ3NDhiJywgJyMwZjE2MjAnLCAnYWR1bGFyZXNjZW50IG1vb25zdG9uZSAmIGZyb3N0ZWQgY2hyb21lJywgMS4zMl0sCiAgICBbJ0Jsb29kIEdhcm5ldCcsICAgICcjZmNhNWE1JywgJyM3ZjFkMWQnLCAnIzFjMDYwNicsICdjYWJvY2hvbiBnYXJuZXQgJiBkYXJrZW5lZCBicm9uemUnLCAgICAgICAwLjkwXSwKICAgIFsnQ29iYWx0IEZvcmdlZCcsICAgJyM2MGE1ZmEnLCAnIzFkNGVkOCcsICcjMDcwZjIxJywgJ2ZvcmdlZCBjb2JhbHQgYWxsb3kgJiBpY2Ugd2hpdGUgZWRnZScsICAgIDEuMTZdLAogICAgWydTdW5zdG9uZScsICAgICAgICAnI2ZlZDdhYScsICcjYzI0MTBjJywgJyMxZTBlMDYnLCAnYXZlbnR1cmVzY2VudCBzdW5zdG9uZSAmIGJ1cm5pc2hlZCBnb2xkJywgMS4wNl0sCiAgICBbJ01vcmdhbml0ZScsICAgICAgICcjZmJjZmU4JywgJyM5ZDE3NGQnLCAnIzFmMGQxNicsICdyb3NlIG1vcmdhbml0ZSAmIGNoYW1wYWduZSBmaWxpZ3JlZScsICAgICAxLjIyXSwKICAgIFsnQnJvbnplIFJlbGljJywgICAgJyNmNmMyOGInLCAnIzkyNDAwZScsICcjMWExMTA5JywgJ211c2V1bSBwYXRpbmF0ZWQgYnJvbnplICYgaXZvcnkgaW5sYXknLCAgIDAuODhdLAogICAgWydTaWx2ZXJlZCBEdXNrJywgICAnI2U1ZTdlYicsICcjNmI3MjgwJywgJyMxMDEyMTYnLCAnaGFuZC1oYW1tZXJlZCBzaWx2ZXIgJiB0d2lsaWdodCBzbGF0ZScsICAgMS4xMl0sCiAgICBbJ0xhcGlzIFJveWFsJywgICAgICcjN2RkM2ZjJywgJyMxZTQwYWYnLCAnIzA5MTMyYicsICdmbGVja2VkIGxhcGlzIGxhenVsaSAmIHNvdmVyZWlnbiBnb2xkJywgICAxLjAwXSwKICAgIFsnUGVyaWRvdCBMdXhlJywgICAgJyNiZWYyNjQnLCAnIzNmNjIxMicsICcjMTAxODA2JywgJ3ZpdmlkIHBlcmlkb3QgY3J5c3RhbCAmIG9saXZlIGJyYXNzJywgICAgIDEuMjZdLAogICAgWydDaW5uYWJhcicsICAgICAgICAnI2ZkYmE3NCcsICcjOTkxYjFiJywgJyMxZTA5MDgnLCAnY2FydmVkIGNpbm5hYmFyIGxhY3F1ZXIgJiBhbnRpcXVlIGdpbHQnLCAgMC45NF0sCiAgICBbJ0luZGlnbyBaZW5pdGgnLCAgICcjYTViNGZjJywgJyMzNzMwYTMnLCAnIzBiMGQyNCcsICd6ZW5pdGggaW5kaWdvIGdsYXNzICYgc3RhcmxpdCBzaWx2ZXInLCAgICAxLjMwXSwKICAgIFsnUGVhcmwgTWlyYWdlJywgICAgJyNmOGZhZmMnLCAnIzk0YTNiOCcsICcjMTUxOTIxJywgJ29wYWxlc2NlbnQgcGVhcmwgJiBtaXJyb3Igc3RlZWwnLCAgICAgICAgIDEuMzZdLAogICAgWydPYnNpZGlhbiBGbGFtZScsICAnI2ZiYmYyNCcsICcjYjkxYzFjJywgJyMxMjA4MDYnLCAndm9sY2FuaWMgb2JzaWRpYW4gJiBlbWJlciBnb2xkIHZlaW4nLCAgICAgMC44NF0sCiAgXTsKCiAgY29uc3QgUEFUVEVSTlMgPSBbJ21hcmJsZS12ZWluJywgJ29ic2lkaWFuLWZhY2V0JywgJ2dvbGQtZmlsaWdyZWUnLCAnY3J5c3RhbC1wcmlzbScsICdjYXJib24td2VhdmUnLCAnY2VsZXN0aWFsLWdyaWQnLCAnZGFtYXNjdXMnLCAndmVsdmV0LWhhbG8nXTsKICBjb25zdCBNQVRFUklBTFMgPSBbJ0l0YWxpYW4gTWFyYmxlJywgJ1ZvbGNhbmljIE9ic2lkaWFuJywgJ0JydXNoZWQgMjRLIEdvbGQnLCAnQ3V0IENyeXN0YWwnLCAnRm9yZ2VkIENhcmJvbicsICdTdGFybGlnaHQgR2xhc3MnLCAnU2F0aW4gUGxhdGludW0nLCAnTGFjcXVlciAmIEJyYXNzJ107CiAgY29uc3QgTElHSFRJTkdTID0gWydXYXJtIEtleSBSaW0nLCAnQW1iaWVudCBIYWxvJywgJ011c2V1bSBTcG90bGlnaHQnLCAnUHJpc21hdGljIEVkZ2UnLCAnRWNsaXBzZSBWaWduZXR0ZScsICdJbXBlcmlhbCBHbG93J107CgogIC8vIEV4YWN0bHkgMSwwMDAgbmV3IGl0ZW1zIGFjcm9zcyBhbGwgMjIgZXhpc3RpbmcgY2F0ZWdvcmllcwogIGNvbnN0IFYxOV9DQVRFR09SWV9TUEVDUyA9IFsKICAgIHsKICAgICAgY2F0OiAncGllY2VzJywgbGFiZWw6ICdDaGVzcyBQaWVjZSBTa2lucycsIGNvdW50OiA4MCwgcHJlZml4OiAncGMnLCBpY29uOiAn4pmbJywgY29tcGF0OiBbJzJkJywgJzNkJ10sCiAgICAgIG5vdW5zOiBbJ01vbmFyY2ggU2N1bHB0JywgJ0ltcGVyaWFsIEd1YXJkJywgJ0NhdGhlZHJhbCBFZGl0aW9uJywgJ1JlbGlxdWFyeSBTZXQnLCAnVmFuZ3VhcmQgQXJteScsICdDcm93bmxpbmUgU2VyaWVzJywgJ0FydGlzYW4gU3RhdW50b24nLCAnU292ZXJlaWduIExlZ2lvbiddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjE5IHNjdWxwdGVkICR7bi50b0xvd2VyQ2FzZSgpfSBmb3JnZWQgaW4gJHt0WzRdfSwgZW5naW5lZXJlZCB3aXRoIGNyaXNwIHNpbGhvdWV0dGVzIGZvciAyRCBhbmQgM0QgYm9hcmRzLmAsCiAgICAgIHJlZkJhc2U6ICdwYzE5JwogICAgfSwKICAgIHsKICAgICAgY2F0OiAnYm9hcmQnLCBsYWJlbDogJ0NoZXNzIEJvYXJkIFRoZW1lcycsIGNvdW50OiA4MCwgcHJlZml4OiAnYmQnLCBpY29uOiAn4pamJywgY29tcGF0OiBbJzJkJywgJzNkJ10sCiAgICAgIG5vdW5zOiBbJ1BhbGFjZSBDaGVja2VyJywgJ0F0ZWxpZXIgU2xhYicsICdWYXVsdCBQYXJxdWV0JywgJ1NhbmN0dW0gR3JpZCcsICdDaXRhZGVsIEJvYXJkJywgJ0dyYW5kIEdhbGxlcnknLCAnUm95YWwgSW5sYXknLCAnWmVuaXRoIENvdXJ0J10sCiAgICAgIGRlc2NGbjogKHQsIG4pID0+IGBWMTkgbHV4dXJ5ICR7bi50b0xvd2VyQ2FzZSgpfSBjaGVzc2JvYXJkIGNyYWZ0ZWQgZnJvbSAke3RbNF19IHdpdGggY2hhbWZlcmVkIGJvcmRlciBsaWdodGluZyBhbmQgc2hhcnAgY29vcmRpbmF0ZXMuYCwKICAgICAgcmVmQmFzZTogJ2JkMTknCiAgICB9LAogICAgewogICAgICBjYXQ6ICdlbnYzZCcsIGxhYmVsOiAnM0QgQ2hlc3MgRW52aXJvbm1lbnRzJywgY291bnQ6IDUwLCBwcmVmaXg6ICdldicsIGljb246ICfwn4+bJywgY29tcGF0OiBbJzNkJywgJzJkJ10sCiAgICAgIG5vdW5zOiBbJ1NvdmVyZWlnbiBSb3R1bmRhJywgJ1NreWxpbmUgUGVudGhvdXNlJywgJ0dsYXNzIENvbnNlcnZhdG9yeScsICdPYnNpZGlhbiBBdHJpdW0nLCAnQXN0cmFsIFNhbmN0dWFyeScsICdJbXBlcmlhbCBDb2xvbm5hZGUnLCAnVmVsdmV0IFNhbG9uJ10sCiAgICAgIGRlc2NGbjogKHQsIG4pID0+IGBWMTkgM0QgYXJlbmE6ICR7bn0gZHJlc3NlZCBpbiAke3RbNF19IGxpZ2h0aW5nIHdpdGggbGF5ZXJlZCBhcmNoaXRlY3R1cmFsIGRlcHRoIGFuZCBhdG1vc3BoZXJpYyBwZXJzcGVjdGl2ZS5gLAogICAgICByZWZCYXNlOiAnZXYxOScKICAgIH0sCiAgICB7CiAgICAgIGNhdDogJ2FuaW0nLCBsYWJlbDogJ01vdmUgQW5pbWF0aW9ucycsIGNvdW50OiA1NSwgcHJlZml4OiAnbXYnLCBpY29uOiAn4pymJywgY29tcGF0OiBbJzJkJywgJzNkJ10sCiAgICAgIG5vdW5zOiBbJ1NvdmVyZWlnbiBXYWtlJywgJ1F1YW50dW0gUmliYm9uJywgJ0dpbGRlZCBBcmMnLCAnRWNsaXBzZSBUcmFpbCcsICdTdGFyZmFsbCBHbGlkZScsICdBdXJvcmEgU3RyZWFrJywgJ1ZvcnRleCBUcmFjZScsICdDcmVzdCBTd2VlcCddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjE5IGN1c3RvbSBtb3ZlIHRyYWplY3RvcnkgZmVhdHVyaW5nICR7bi50b0xvd2VyQ2FzZSgpfSB0aW50ZWQgaW4gJHt0WzRdfS4gWmVybyBwaWVjZSB0ZWxlcG9ydGF0aW9uLmAsCiAgICAgIHJlZkJhc2U6ICdtdjE5JwogICAgfSwKICAgIHsKICAgICAgY2F0OiAnY2FwdHVyZV9meCcsIGxhYmVsOiAnQ2FwdHVyZSBFZmZlY3RzJywgY291bnQ6IDUwLCBwcmVmaXg6ICdjcCcsIGljb246ICfwn5KlJywgY29tcGF0OiBbJzJkJywgJzNkJ10sCiAgICAgIG5vdW5zOiBbJ0NyeXN0YWwgU2hhdHRlcicsICdTb2xhciBOb3ZhJywgJ0VtYmVyIEJ1cnN0JywgJ1ByaXNtIEZyYWN0dXJlJywgJ1JveWFsIEltcGFjdCcsICdWb3J0ZXggQ29sbGFwc2UnXSwKICAgICAgZGVzY0ZuOiAodCwgbikgPT4gYFYxOSBkeW5hbWljIGNhcHR1cmUgYnVyc3QgdHJpZ2dlcmluZyBhICR7bi50b0xvd2VyQ2FzZSgpfSBsYXllcmVkIHdpdGggJHt0WzRdfSBwYXJ0aWNsZXMuYCwKICAgICAgcmVmQmFzZTogJ2NwMTknCiAgICB9LAogICAgewogICAgICBjYXQ6ICdjaGVja19meCcsIGxhYmVsOiAnQ2hlY2sgRWZmZWN0cycsIGNvdW50OiA0MCwgcHJlZml4OiAnY2snLCBpY29uOiAn4pqhJywgY29tcGF0OiBbJzJkJywgJzNkJ10sCiAgICAgIG5vdW5zOiBbJ1NvdmVyZWlnbiBXYXJuaW5nJywgJ1ByaXNtIFB1bHNlJywgJ0Nvcm9uYSBGbGFzaCcsICdHaWxkZWQgQWxhcm0nLCAnQXJjIFNob2NrJ10sCiAgICAgIGRlc2NGbjogKHQsIG4pID0+IGBWMTkgY2hlY2sgaW5kaWNhdG9yIHJhZGlhdGluZyBhICR7bi50b0xvd2VyQ2FzZSgpfSBpbiAke3RbNF19IGFyb3VuZCB0aGUga2luZyB1bmRlciBhdHRhY2suYCwKICAgICAgcmVmQmFzZTogJ2NrMTknCiAgICB9LAogICAgewogICAgICBjYXQ6ICdjaGVja21hdGVfZngnLCBsYWJlbDogJ0NoZWNrbWF0ZSBFZmZlY3RzJywgY291bnQ6IDQwLCBwcmVmaXg6ICdjbScsIGljb246ICfimZonLCBjb21wYXQ6IFsnMmQnLCAnM2QnXSwKICAgICAgbm91bnM6IFsnSW1wZXJpYWwgRmluYWxlJywgJ1N1cGVybm92YSBTZWFsJywgJ0ZhbGxlbiBDcm93bicsICdEaWFtb25kIEJ1cnN0JywgJ01vbmFyY2ggRWNsaXBzZSddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjE5IHNpZ25hdHVyZSBjaGVja21hdGUgY2VsZWJyYXRpb24gdW5sZWFzaGluZyBhICR7bi50b0xvd2VyQ2FzZSgpfSByZW5kZXJlZCBpbiAke3RbNF19LmAsCiAgICAgIHJlZkJhc2U6ICdjbTE5JwogICAgfSwKICAgIHsKICAgICAgY2F0OiAndmljdG9yeV9meCcsIGxhYmVsOiAnVmljdG9yeSBBbmltYXRpb25zJywgY291bnQ6IDQwLCBwcmVmaXg6ICd2eCcsIGljb246ICfwn4+GJywgY29tcGF0OiBbJzJkJywgJzNkJ10sCiAgICAgIG5vdW5zOiBbJ1NvdmVyZWlnbiBBc2NlbnQnLCAnR29sZGVuIEp1YmlsZWUnLCAnU3RhcmxpZ2h0IFNhbHV0ZScsICdJbXBlcmlhbCBDcmVzdCcsICdHYWxhIEZpcmV3b3JrcyddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjE5IHZpY3Rvcnkgc2hvd2Nhc2UgZGlzcGxheWluZyAke24udG9Mb3dlckNhc2UoKX0gaWxsdW1pbmF0ZWQgd2l0aCAke3RbNF19LmAsCiAgICAgIHJlZkJhc2U6ICd2eDE5JwogICAgfSwKICAgIHsKICAgICAgY2F0OiAnZGVmZWF0X2Z4JywgbGFiZWw6ICdEZWZlYXQgQW5pbWF0aW9ucycsIGNvdW50OiAzMCwgcHJlZml4OiAnZGYnLCBpY29uOiAn4pmfJywgY29tcGF0OiBbJzJkJywgJzNkJ10sCiAgICAgIG5vdW5zOiBbJ1ZlbHZldCBSZXRyZWF0JywgJ0R1c2sgRW1iZXInLCAnR2xhc3MgRmFkZScsICdRdWlldCBDcm93bicsICdTaWx2ZXIgTWlzdCddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjE5IGRpZ25pZmllZCBkZWZlYXQgZWZmZWN0IHByZXNlbnRpbmcgJHtuLnRvTG93ZXJDYXNlKCl9IHN0eWxlZCB3aXRoICR7dFs0XX0uYCwKICAgICAgcmVmQmFzZTogJ2RmMTknCiAgICB9LAogICAgewogICAgICBjYXQ6ICdmcmFtZScsIGxhYmVsOiAnQXZhdGFyIEZyYW1lcycsIGNvdW50OiA1MCwgcHJlZml4OiAnZnInLCBpY29uOiAn4peJJywgY29tcGF0OiBbJ3Byb2ZpbGUnXSwKICAgICAgbm91bnM6IFsnQ3Jvd24gV3JlYXRoJywgJ09jdGFnb24gRmlsaWdyZWUnLCAnRGlhbW9uZCBIYWxvJywgJ0xhdXJlbCBSaW5nJywgJ1NvdmVyZWlnbiBCZXplbCcsICdEb3VibGUgQ3Jlc3QnXSwKICAgICAgZGVzY0ZuOiAodCwgbikgPT4gYFYxOSBwcm9maWxlIGF2YXRhciBmcmFtZSBzY3VscHRlZCB3aXRoIGEgJHtuLnRvTG93ZXJDYXNlKCl9IGluICR7dFs0XX0uYCwKICAgICAgcmVmQmFzZTogJ2ZyMTknCiAgICB9LAogICAgewogICAgICBjYXQ6ICdhdmF0YXInLCBsYWJlbDogJ1Byb2ZpbGUgQXZhdGFycycsIGNvdW50OiA1MCwgcHJlZml4OiAnYXYnLCBpY29uOiAn8J+RpCcsIGNvbXBhdDogWydwcm9maWxlJ10sCiAgICAgIG5vdW5zOiBbJ0ltcGVyaWFsIEtuaWdodCcsICdSb3lhbCBTb3ZlcmVpZ24nLCAnQ2VsZXN0aWFsIFF1ZWVuJywgJ0NpdGFkZWwgUm9vaycsICdPcmFjbGUgQmlzaG9wJywgJ0dyYW5kbWFzdGVyIFNlYWwnXSwKICAgICAgZGVzY0ZuOiAodCwgbikgPT4gYFYxOSBjb2xsZWN0b3IgYXZhdGFyIGRpc3BsYXlpbmcgJHtuLnRvTG93ZXJDYXNlKCl9IGZyYW1lZCBpbiAke3RbNF19LmAsCiAgICAgIHJlZkJhc2U6ICdhdjE5JwogICAgfSwKICAgIHsKICAgICAgY2F0OiAnbmFtZXBsYXRlJywgbGFiZWw6ICdOYW1lcGxhdGVzJywgY291bnQ6IDQ1LCBwcmVmaXg6ICducCcsIGljb246ICfilqQnLCBjb21wYXQ6IFsncHJvZmlsZSddLAogICAgICBub3VuczogWydDaGFtcGFnbmUgQmFyJywgJ09ic2lkaWFuIFBsYXF1ZScsICdSb3lhbCBSaWJib24nLCAnUHJpc20gU3RyaXAnLCAnTW9uYXJjaCBCYW5uZXInXSwKICAgICAgZGVzY0ZuOiAodCwgbikgPT4gYFYxOSBsb2JieSBuYW1lcGxhdGUgY3JhZnRlZCBhcyBhICR7bi50b0xvd2VyQ2FzZSgpfSBhY2NlbnRlZCB3aXRoICR7dFs0XX0uYCwKICAgICAgcmVmQmFzZTogJ25wMTknCiAgICB9LAogICAgewogICAgICBjYXQ6ICdiYWRnZScsIGxhYmVsOiAnUGxheWVyIEJhZGdlcycsIGNvdW50OiA0NSwgcHJlZml4OiAnYmcnLCBpY29uOiAn4peGJywgY29tcGF0OiBbJ3Byb2ZpbGUnXSwKICAgICAgbm91bnM6IFsnR3JhbmRtYXN0ZXIgU3RhcicsICdDcm93biBNZWRhbGxpb24nLCAnQXRlbGllciBQaW4nLCAnU2VudGluZWwgU2VhbCcsICdEeW5hc3R5IEVtYmxlbSddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjE5IHByZXN0aWdlIGJhZGdlIGZlYXR1cmluZyB0aGUgJHtuLnRvTG93ZXJDYXNlKCl9IHdyb3VnaHQgaW4gJHt0WzRdfS5gLAogICAgICByZWZCYXNlOiAnYmcxOScKICAgIH0sCiAgICB7CiAgICAgIGNhdDogJ3VzZXJuYW1lX2Z4JywgbGFiZWw6ICdVc2VybmFtZSBFZmZlY3RzJywgY291bnQ6IDQwLCBwcmVmaXg6ICd1bicsIGljb246ICfinKcnLCBjb21wYXQ6IFsncHJvZmlsZSddLAogICAgICBub3VuczogWydNb2x0ZW4gRm9pbCcsICdEaWFtb25kIFNoZWVuJywgJ1N0ZWxsYXIgRHJpZnQnLCAnVmVsdmV0IFB1bHNlJywgJ1JveWFsIENocm9tZSddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjE5IGFuaW1hdGVkIHVzZXJuYW1lIHN0eWxpbmcgZGVsaXZlcmluZyAke24udG9Mb3dlckNhc2UoKX0gaW4gJHt0WzRdfS5gLAogICAgICByZWZCYXNlOiAndW4xOScKICAgIH0sCiAgICB7CiAgICAgIGNhdDogJ2JhY2tncm91bmQnLCBsYWJlbDogJ1Byb2ZpbGUgQmFja2dyb3VuZHMnLCBjb3VudDogNDAsIHByZWZpeDogJ2JrJywgaWNvbjogJ+KWpycsIGNvbXBhdDogWydwcm9maWxlJ10sCiAgICAgIG5vdW5zOiBbJ0F0cml1bSBEdXNrJywgJ1ZhdWx0IEhvcml6b24nLCAnVmVsdmV0IE1pcmFnZScsICdHaWxkZWQgVmVpbCcsICdDb3NtaWMgU2lsayddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjE5IHByb2ZpbGUgYmFja2Ryb3AgcHJlc2VudGluZyAke24udG9Mb3dlckNhc2UoKX0gdGludGVkIGluICR7dFs0XX0uYCwKICAgICAgcmVmQmFzZTogJ2JrMTknCiAgICB9LAogICAgewogICAgICBjYXQ6ICdib2FyZF9saWdodGluZycsIGxhYmVsOiAnQm9hcmQgTGlnaHRpbmcnLCBjb3VudDogMzUsIHByZWZpeDogJ2JsJywgaWNvbjogJ/CfkqEnLCBjb21wYXQ6IFsnMmQnLCAnM2QnXSwKICAgICAgbm91bnM6IFsnQ2F0aGVkcmFsIEJlYW0nLCAnSGFsbyBSaW0nLCAnR2FsYSBTcG90bGlnaHQnLCAnUHJpc20gQXVyYScsICdOb2lyIFZpZ25ldHRlJ10sCiAgICAgIGRlc2NGbjogKHQsIG4pID0+IGBWMTkgYm9hcmQgbGlnaHRpbmcgcmlnIGNhc3RpbmcgYSAke24udG9Mb3dlckNhc2UoKX0gaW4gJHt0WzRdfS5gLAogICAgICByZWZCYXNlOiAnYmwxOScKICAgIH0sCiAgICB7CiAgICAgIGNhdDogJ3NvdW5kJywgbGFiZWw6ICdTb3VuZCBQYWNrcycsIGNvdW50OiA0MCwgcHJlZml4OiAnc2QnLCBpY29uOiAn4pmqJywgY29tcGF0OiBbJ2F1ZGlvJ10sCiAgICAgIG5vdW5zOiBbJ0F0ZWxpZXIgRWJvbnknLCAnQ3J5c3RhbCBCZWxsJywgJ1ZhdWx0IEJyYXNzJywgJ1N0dWRpbyBWZWx2ZXQnLCAnR3JhbmQgQWNvdXN0aWMnXSwKICAgICAgZGVzY0ZuOiAodCwgbikgPT4gYFYxOSBwcmVjaXNpb24tdHVuZWQgc291bmQgcGFjazogJHtufSB3aXRoICR7dFs0XX0gYWNvdXN0aWMgcmVzb25hbmNlLmAsCiAgICAgIHJlZkJhc2U6ICdzZDE5JwogICAgfSwKICAgIHsKICAgICAgY2F0OiAnY3Vyc29yX2Z4JywgbGFiZWw6ICdDaGVzcyBDdXJzb3IgRWZmZWN0cycsIGNvdW50OiAzNSwgcHJlZml4OiAnY3InLCBpY29uOiAn4oyWJywgY29tcGF0OiBbJzJkJywgJzNkJ10sCiAgICAgIG5vdW5zOiBbJ1JveWFsIEZsYXJlJywgJ0RpYW1vbmQgVGFwJywgJ0dvbGQgUmlwcGxlJywgJ0NvbWV0IENsaWNrJywgJ1ByaXNtIFRyYWNlJ10sCiAgICAgIGRlc2NGbjogKHQsIG4pID0+IGBWMTkgY3Vyc29yIGZlZWRiYWNrIGVtaXR0aW5nICR7bi50b0xvd2VyQ2FzZSgpfSBpbiAke3RbNF19LmAsCiAgICAgIHJlZkJhc2U6ICdjcjE5JwogICAgfSwKICAgIHsKICAgICAgY2F0OiAndG91cm5hbWVudF9kZWNvJywgbGFiZWw6ICdUb3VybmFtZW50IERlY29yYXRpb25zJywgY291bnQ6IDM1LCBwcmVmaXg6ICd0ZCcsIGljb246ICfwn46WJywgY29tcGF0OiBbJ3Byb2ZpbGUnLCAnMmQnXSwKICAgICAgbm91bnM6IFsnR3JhbmQgU3RhbmRhcmQnLCAnUm95YWwgUGVubmFudCcsICdDaGFtcGlvbnNoaXAgQ3Jlc3QnLCAnUG9kaXVtIEFyY2gnLCAnRmluYWxpc3QgV3JlYXRoJ10sCiAgICAgIGRlc2NGbjogKHQsIG4pID0+IGBWMTkgdG91cm5hbWVudCBoYWxsIG9ybmFtZW50IHNob3djYXNpbmcgJHtuLnRvTG93ZXJDYXNlKCl9IGluICR7dFs0XX0uYCwKICAgICAgcmVmQmFzZTogJ3RkMTknCiAgICB9LAogICAgewogICAgICBjYXQ6ICdzZWFzb25hbCcsIGxhYmVsOiAnU2Vhc29uYWwgQ29sbGVjdGlibGVzJywgY291bnQ6IDM1LCBwcmVmaXg6ICdzbicsIGljb246ICfinYQnLCBjb21wYXQ6IFsnMmQnLCAncHJvZmlsZSddLAogICAgICBub3VuczogWydTb2xzdGljZSBWYXVsdCcsICdFcXVpbm94IEdhbGEnLCAnTWlkbmlnaHQgRnJvc3QnLCAnR29sZGVuIEhhcnZlc3QnLCAnU3ByaW5nIEJsb29tJ10sCiAgICAgIGRlc2NGbjogKHQsIG4pID0+IGBWMTkgbGltaXRlZCBzZWFzb25hbCByZWxlYXNlIGZyb20gdGhlICR7bn0gc2VyaWVzIGNyYWZ0ZWQgaW4gJHt0WzRdfS5gLAogICAgICByZWZCYXNlOiAnc24xOScKICAgIH0sCiAgICB7CiAgICAgIGNhdDogJ3ZpcF9yb3lhbCcsIGxhYmVsOiAnVklQIFJveWFsIENvbGxlY3Rpb24nLCBjb3VudDogNDUsIHByZWZpeDogJ3ZyJywgaWNvbjogJ/CfkZEnLCBjb21wYXQ6IFsnMmQnLCAnM2QnLCAncHJvZmlsZSddLAogICAgICBub3VuczogWydJbXBlcmlhbCBWYXVsdCcsICdTb3ZlcmVpZ24gU2FuY3R1bScsICdHcmFuZCBDcm93bicsICdSb3lhbCBFZGl0aW9uJywgJ0xlZ2FjeSBUcmVhc3VyeSddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjE5IFZJUCBSb3lhbCBDb2xsZWN0aW9uIGhlaXJsb29tIGZyb20gdGhlICR7bn0gZHJvcCBpbiAke3RbNF19LmAsCiAgICAgIHJlZkJhc2U6ICd2cjE5JwogICAgfSwKICAgIHsKICAgICAgY2F0OiAnc3BlY2lhbF9sZWdlbmRhcnknLCBsYWJlbDogJ1NwZWNpYWwgTGVnZW5kYXJ5IENvbGxlY3Rpb24nLCBjb3VudDogNDAsIHByZWZpeDogJ3NsJywgaWNvbjogJ/Cfko4nLCBjb21wYXQ6IFsnMmQnLCAnM2QnLCAncHJvZmlsZSddLAogICAgICBub3VuczogWydDZWxlc3RpYWwgUmVsaWMnLCAnTXl0aGljIFNpZ25ldCcsICdFdGVybmFsIFByaXNtJywgJ0FwZXggQ3Jvd24nLCAnU292ZXJlaWduIEFydGlmYWN0J10sCiAgICAgIGRlc2NGbjogKHQsIG4pID0+IGBWMTkgU3BlY2lhbCBMZWdlbmRhcnkgYXJ0aWZhY3Qgc2hvd2Nhc2luZyAke24udG9Mb3dlckNhc2UoKX0gd3JvdWdodCBpbiAke3RbNF19LmAsCiAgICAgIHJlZkJhc2U6ICdzbDE5JwogICAgfSwKICBdOwoKICAvLyBFeGFjdCBWMTkgOC10aWVyIHJhcml0eSBwcmljaW5nIChtaW5pbXVtIDEsMTAwIHRva2VuczsgaW5jbHVkZXMgUm95YWwgTGltaXRlZCAzMCwwMDArKQogIGNvbnN0IFYxOV9SQVJJVElFUyA9IFsKICAgIHsga2V5OiAnY29tbW9uJywgICAgICAgIHByaWNlUmFuZ2U6IFsxMTAwLCAxNTAwXSwgIHdlaWdodDogMTggfSwKICAgIHsga2V5OiAndW5jb21tb24nLCAgICAgIHByaWNlUmFuZ2U6IFsxNTAwLCAyNTAwXSwgIHdlaWdodDogMTggfSwKICAgIHsga2V5OiAncmFyZScsICAgICAgICAgIHByaWNlUmFuZ2U6IFsyNTAwLCA0MDAwXSwgIHdlaWdodDogMTggfSwKICAgIHsga2V5OiAnZXBpYycsICAgICAgICAgIHByaWNlUmFuZ2U6IFs0MDAwLCA2MDAwXSwgIHdlaWdodDogMTUgfSwKICAgIHsga2V5OiAnbGVnZW5kYXJ5JywgICAgIHByaWNlUmFuZ2U6IFs2MDAwLCAxMDAwMF0sIHdlaWdodDogMTIgfSwKICAgIHsga2V5OiAnbXl0aGljJywgICAgICAgIHByaWNlUmFuZ2U6IFsxMDAwMCwgMTgwMDBdLCB3ZWlnaHQ6IDggfSwKICAgIHsga2V5OiAnZXhjbHVzaXZlJywgICAgIHByaWNlUmFuZ2U6IFsxODAwMCwgMzAwMDBdLCB3ZWlnaHQ6IDYgfSwKICAgIHsga2V5OiAncm95YWxfbGltaXRlZCcsIHByaWNlUmFuZ2U6IFszMDAwMCwgNDgwMDBdLCB3ZWlnaHQ6IDUgfSwKICBdOwogIGNvbnN0IFYxOV9SQVJJVFlfTUFQID0ge307CiAgVjE5X1JBUklUSUVTLmZvckVhY2gociA9PiB7IFYxOV9SQVJJVFlfTUFQW3Iua2V5XSA9IHI7IH0pOwoKICBmdW5jdGlvbiBwaWNrUmFyaXR5VjE5KGluZGV4LCBjYXQsIGlzVmlwKSB7CiAgICBpZiAoY2F0ID09PSAndmlwX3JveWFsJykgewogICAgICByZXR1cm4gKGluZGV4ICUgMyA9PT0gMCkgPyAncm95YWxfbGltaXRlZCcgOiAoaW5kZXggJSAyID09PSAwKSA/ICdleGNsdXNpdmUnIDogJ215dGhpYyc7CiAgICB9CiAgICBpZiAoY2F0ID09PSAnc3BlY2lhbF9sZWdlbmRhcnknKSB7CiAgICAgIHJldHVybiAoaW5kZXggJSA0ID09PSAwKSA/ICdyb3lhbF9saW1pdGVkJyA6IChpbmRleCAlIDIgPT09IDApID8gJ2V4Y2x1c2l2ZScgOiAnbXl0aGljJzsKICAgIH0KICAgIGNvbnN0IHIgPSAoaW5kZXggKiA0MSArIDE3KSAlIDEwMDsKICAgIGlmIChpc1ZpcCkgewogICAgICBpZiAociA8IDEyKSByZXR1cm4gJ3JhcmUnOwogICAgICBpZiAociA8IDM0KSByZXR1cm4gJ2VwaWMnOwogICAgICBpZiAociA8IDYwKSByZXR1cm4gJ2xlZ2VuZGFyeSc7CiAgICAgIGlmIChyIDwgODApIHJldHVybiAnbXl0aGljJzsKICAgICAgaWYgKHIgPCA5MykgcmV0dXJuICdleGNsdXNpdmUnOwogICAgICByZXR1cm4gJ3JveWFsX2xpbWl0ZWQnOwogICAgfQogICAgLy8gU3RhbmRhcmQgcG9vbCBleGNsdWRlcyByb3lhbF9saW1pdGVkICYga2VlcHMgZXhjbHVzaXZlIHJhcmUKICAgIGNvbnN0IHJzID0gKGluZGV4ICogMzEgKyAxMSkgJSA5MDsKICAgIGlmIChycyA8IDIwKSByZXR1cm4gJ2NvbW1vbic7CiAgICBpZiAocnMgPCA0MCkgcmV0dXJuICd1bmNvbW1vbic7CiAgICBpZiAocnMgPCA2MCkgcmV0dXJuICdyYXJlJzsKICAgIGlmIChycyA8IDc2KSByZXR1cm4gJ2VwaWMnOwogICAgaWYgKHJzIDwgODYpIHJldHVybiAnbGVnZW5kYXJ5JzsKICAgIHJldHVybiAnbXl0aGljJzsKICB9CgogIGZ1bmN0aW9uIGNhbGNQcmljZVYxOShyYXJpdHksIGluZGV4KSB7CiAgICBjb25zdCBzcGVjID0gVjE5X1JBUklUWV9NQVBbcmFyaXR5XSB8fCBWMTlfUkFSSVRJRVNbMl07CiAgICBjb25zdCBbbG8sIGhpXSA9IHNwZWMucHJpY2VSYW5nZTsKICAgIGNvbnN0IHNwYW4gPSBNYXRoLm1heCgxMCwgaGkgLSBsbyk7CiAgICBjb25zdCByYXcgPSBsbyArICgoaW5kZXggKiAyMzMgKyA2NykgJSAoc3BhbiArIDEpKTsKICAgIGNvbnN0IHJvdW5kZWQgPSBNYXRoLnJvdW5kKHJhdyAvIDEwKSAqIDEwOwogICAgcmV0dXJuIE1hdGgubWF4KDExMDAsIE1hdGgubWluKGhpLCBNYXRoLm1heChsbywgcm91bmRlZCkpKTsKICB9CgogIGZ1bmN0aW9uIGJ1aWxkQ29uZmlnVjE5KGNhdCwgdGhlbWUsIGksIHJhcml0eSkgewogICAgY29uc3QgcHJpbWFyeSA9IHRoZW1lWzFdOwogICAgY29uc3Qgc2Vjb25kYXJ5ID0gdGhlbWVbMl07CiAgICBjb25zdCBiZyA9IHRoZW1lWzNdOwogICAgY29uc3QgcGl0Y2ggPSBOdW1iZXIoKHRoZW1lWzVdICogKDAuOTMgKyAoKGkgJSA3KSAqIDAuMDI1KSkpLnRvRml4ZWQoMykpOwogICAgY29uc3Qgd2F2ZWZvcm1zID0gWydzaW5lJywgJ3RyaWFuZ2xlJywgJ3Nhd3Rvb3RoJywgJ3NxdWFyZSddOwogICAgY29uc3Qgd2F2ZSA9IHdhdmVmb3Jtc1tpICUgd2F2ZWZvcm1zLmxlbmd0aF07CgogICAgaWYgKGNhdCA9PT0gJ3NvdW5kJykgewogICAgICByZXR1cm4gewogICAgICAgIHdhdmUsCiAgICAgICAgbW92ZUY6IE1hdGgucm91bmQoMTcwICsgKChpICogMzEpICUgMjkwKSksCiAgICAgICAgbGFuZEY6IE1hdGgucm91bmQoMTE1ICsgKChpICogMjMpICUgMjEwKSksCiAgICAgICAgY2FwRjogTWF0aC5yb3VuZCg5MiArICgoaSAqIDE5KSAlIDE3NSkpLAogICAgICAgIGNoZWNrRjogTWF0aC5yb3VuZCg1NDAgKyAoKGkgKiAzNykgJSAzODApKSwKICAgICAgICB2aWN0b3J5RjogTWF0aC5yb3VuZCg0NTUgKyAoKGkgKiA0MSkgJSAyNDApKSwKICAgICAgICBuRnJlcTogTWF0aC5yb3VuZCg4MDAgKyAoKGkgKiA4OSkgJSAxOTAwKSksCiAgICAgICAgcGl0Y2gsCiAgICAgIH07CiAgICB9CiAgICBpZiAoY2F0ID09PSAnYW5pbScgfHwgY2F0ID09PSAnY2FwdHVyZV9meCcgfHwgY2F0ID09PSAnY2hlY2tfZngnIHx8IGNhdCA9PT0gJ2NoZWNrbWF0ZV9meCcgfHwgY2F0ID09PSAndmljdG9yeV9meCcgfHwgY2F0ID09PSAnZGVmZWF0X2Z4JykgewogICAgICByZXR1cm4gewogICAgICAgIGNvbG9yczogW3ByaW1hcnksIHNlY29uZGFyeSwgJyNmZmY4ZTcnXSwKICAgICAgICBkdXJhdGlvbk1zOiAxOTAgKyAoKGkgKiAzNykgJSAyNzApLAogICAgICAgIHBhcnRpY2xlczogMTAgKyAoaSAlIDE2KSwKICAgICAgICByaW5nU2NhbGU6IE51bWJlcigoMS4yNSArICgoaSAlIDYpICogMC4xNCkpLnRvRml4ZWQoMikpLAogICAgICAgIHN0eWxlOiBbJ3ByaXNtJywgJ2VjbGlwc2UnLCAncmliYm9uJywgJ2J1cnN0JywgJ3JpcHBsZScsICdnbG93J11baSAlIDZdLAogICAgICAgIHJhcml0eSwKICAgICAgfTsKICAgIH0KICAgIGlmIChjYXQgPT09ICdib2FyZF9saWdodGluZycpIHsKICAgICAgcmV0dXJuIHsKICAgICAgICBnbG93Q29sb3I6IHByaW1hcnksCiAgICAgICAgZWRnZUNvbG9yOiBzZWNvbmRhcnksCiAgICAgICAgYmx1clB4OiAyMCArIChpICUgNSkgKiA2LAogICAgICAgIHNwcmVhZFB4OiAyICsgKGkgJSA0KSAqIDIsCiAgICAgICAgb3BhY2l0eTogTnVtYmVyKCgwLjMwICsgKChpICUgNSkgKiAwLjA4KSkudG9GaXhlZCgyKSksCiAgICAgICAgYW5nbGVEZWc6IChpICogMjkpICUgMzYwLAogICAgICB9OwogICAgfQogICAgaWYgKGNhdCA9PT0gJ2N1cnNvcl9meCcpIHsKICAgICAgcmV0dXJuIHsKICAgICAgICBjMTogcHJpbWFyeSwKICAgICAgICBjMjogc2Vjb25kYXJ5LAogICAgICAgIGdseXBoczogW1sn4peGJywgJ+KcpiddLCBbJ+KYhScsICfinKcnXSwgWyfil4gnLCAn4oCiJ10sIFsn4p2WJywgJ+KcpiddLCBbJ+KLhicsICfil4YnXSwgWyfinKcnLCAn4peIJ11dW2kgJSA2XSwKICAgICAgICBzaXplOiAxMiArIChpICUgNikgKiAyLAogICAgICAgIGRlY2F5TXM6IDM2MCArIChpICUgNSkgKiA2MCwKICAgICAgfTsKICAgIH0KICAgIGlmIChjYXQgPT09ICd1c2VybmFtZV9meCcpIHsKICAgICAgcmV0dXJuIHsKICAgICAgICBncmFkaWVudDogYGxpbmVhci1ncmFkaWVudCg5MGRlZywgJHtwcmltYXJ5fSwgI2ZmZjhlNywgJHtzZWNvbmRhcnl9LCAke3ByaW1hcnl9KWAsCiAgICAgICAgc2hhZG93OiBgMCAwIDE0cHggJHtwcmltYXJ5fTcwYCwKICAgICAgICBhbmltYXRlZDogcmFyaXR5ICE9PSAnY29tbW9uJywKICAgICAgfTsKICAgIH0KICAgIHJldHVybiB7CiAgICAgIHByaW1hcnksCiAgICAgIHNlY29uZGFyeSwKICAgICAgYmcsCiAgICAgIGFjY2VudDogdGhlbWVbMV0sCiAgICAgIGZpbmlzaDogdGhlbWVbNF0sCiAgICAgIHZhcmlhbnRJZHg6IGkgKyAxMDEsCiAgICB9OwogIH0KCiAgZnVuY3Rpb24gYnVpbGRWMTlFeHBhbnNpb24oKSB7CiAgICBjb25zdCBvdXQgPSBbXTsKICAgIGNvbnN0IGV4aXN0aW5nSWRzID0gbmV3IFNldCgpOwogICAgY29uc3QgZXhpc3RpbmdOYW1lcyA9IG5ldyBTZXQoKTsKCiAgICAvLyBTZWVkIHdpdGggZXhpc3RpbmcgVjE4IGl0ZW1zIHRvIGd1YXJhbnRlZSAwIGNvbGxpc2lvbnMgZ2xvYmFsbHkKICAgIGNvbnN0IGJhc2UgPSBBcnJheS5pc0FycmF5KGdsb2JhbC5DVl9DQVRBTE9HXzEwODApID8gZ2xvYmFsLkNWX0NBVEFMT0dfMTA4MCA6IFtdOwogICAgZm9yIChjb25zdCBpdCBvZiBiYXNlKSB7CiAgICAgIGlmIChpdCAmJiBpdC5pZCkgZXhpc3RpbmdJZHMuYWRkKGl0LmlkKTsKICAgICAgaWYgKGl0ICYmIGl0Lm5hbWUpIGV4aXN0aW5nTmFtZXMuYWRkKFN0cmluZyhpdC5uYW1lKS50b0xvd2VyQ2FzZSgpKTsKICAgIH0KCiAgICBjb25zdCB0b3RhbEV4cGVjdGVkID0gVjE5X0NBVEVHT1JZX1NQRUNTLnJlZHVjZSgoYWNjLCBzKSA9PiBhY2MgKyBzLmNvdW50LCAwKTsKICAgIGlmICh0b3RhbEV4cGVjdGVkICE9PSAxMDAwKSB7CiAgICAgIHRocm93IG5ldyBFcnJvcihgVjE5IGV4cGFuc2lvbiBleHBlY3RlZCAxMDAwIGl0ZW1zLCBnb3QgJHt0b3RhbEV4cGVjdGVkfWApOwogICAgfQoKICAgIC8vIEFzc2lnbiBFWEFDVExZIDUwMCBWSVAtZXhjbHVzaXZlIGZsYWdzOiBhbGwgNDUgaW4gdmlwX3JveWFsICsgNDU1IGV2ZW5seSBzcGFjZWQgYWNyb3NzIHJlbWFpbmluZyA5NTUKICAgIGNvbnN0IHZpcFRhcmdldE5vblJveWFsID0gNDU1OwogICAgY29uc3QgdG90YWxOb25Sb3lhbCA9IHRvdGFsRXhwZWN0ZWQgLSA0NTsKICAgIGNvbnN0IHZpcEZsYWdzID0gbmV3IEFycmF5KHRvdGFsTm9uUm95YWwpLmZpbGwoZmFsc2UpOwogICAgbGV0IHBsYWNlZCA9IDA7CiAgICBmb3IgKGxldCBrID0gMDsgayA8IHRvdGFsTm9uUm95YWw7IGsrKykgewogICAgICBjb25zdCBleHAgPSBNYXRoLmZsb29yKCgoayArIDEpICogdmlwVGFyZ2V0Tm9uUm95YWwpIC8gdG90YWxOb25Sb3lhbCk7CiAgICAgIGlmIChleHAgPiBwbGFjZWQpIHsKICAgICAgICB2aXBGbGFnc1trXSA9IHRydWU7CiAgICAgICAgcGxhY2VkKys7CiAgICAgIH0KICAgIH0KICAgIGxldCBub25Sb3lhbEN1cnNvciA9IDA7CiAgICBsZXQgZ2xvYmFsSWR4ID0gMTsKICAgIGNvbnN0IHJvbWFuID0gWydJJywgJ0lJJywgJ0lJSScsICdJVicsICdWJywgJ1ZJJywgJ1ZJSScsICdWSUlJJywgJ0lYJywgJ1gnLCAnWEknLCAnWElJJywgJ1hJSUknLCAnWElWJywgJ1hWJ107CgogICAgZm9yIChjb25zdCBzcGVjIG9mIFYxOV9DQVRFR09SWV9TUEVDUykgewogICAgICBmb3IgKGxldCBpID0gMDsgaSA8IHNwZWMuY291bnQ7IGkrKykgewogICAgICAgIGNvbnN0IHRoZW1lID0gVjE5X1RIRU1FU1soaSAqIDcgKyBNYXRoLmZsb29yKGkgLyBzcGVjLm5vdW5zLmxlbmd0aCkgKiA1ICsgc3BlYy5wcmVmaXguY2hhckNvZGVBdCgxKSkgJSBWMTlfVEhFTUVTLmxlbmd0aF07CiAgICAgICAgY29uc3Qgbm91biA9IHNwZWMubm91bnNbaSAlIHNwZWMubm91bnMubGVuZ3RoXTsKICAgICAgICBjb25zdCB0aWVyTGFiZWwgPSByb21hbltNYXRoLmZsb29yKGkgLyBWMTlfVEhFTUVTLmxlbmd0aCkgJSByb21hbi5sZW5ndGhdOwogICAgICAgIGxldCBuYW1lID0gYCR7dGhlbWVbMF19ICR7bm91bn1gOwogICAgICAgIGlmIChleGlzdGluZ05hbWVzLmhhcyhuYW1lLnRvTG93ZXJDYXNlKCkpKSB7CiAgICAgICAgICBuYW1lID0gYCR7dGhlbWVbMF19ICR7bm91bn0gJHt0aWVyTGFiZWx9YDsKICAgICAgICB9CiAgICAgICAgbGV0IHN1ZmZpeCA9IDI7CiAgICAgICAgd2hpbGUgKGV4aXN0aW5nTmFtZXMuaGFzKG5hbWUudG9Mb3dlckNhc2UoKSkpIHsKICAgICAgICAgIG5hbWUgPSBgJHt0aGVtZVswXX0gJHtub3VufSBWMTktJHtTdHJpbmcoc3VmZml4KS5wYWRTdGFydCgyLCAnMCcpfWA7CiAgICAgICAgICBzdWZmaXgrKzsKICAgICAgICB9CiAgICAgICAgZXhpc3RpbmdOYW1lcy5hZGQobmFtZS50b0xvd2VyQ2FzZSgpKTsKCiAgICAgICAgY29uc3QgaXNWaXAgPSBzcGVjLmNhdCA9PT0gJ3ZpcF9yb3lhbCcgPyB0cnVlIDogdmlwRmxhZ3Nbbm9uUm95YWxDdXJzb3IrK107CiAgICAgICAgY29uc3QgcmFyaXR5ID0gcGlja1Jhcml0eVYxOShnbG9iYWxJZHgsIHNwZWMuY2F0LCBpc1ZpcCk7CiAgICAgICAgY29uc3QgcHJpY2UgPSBjYWxjUHJpY2VWMTkocmFyaXR5LCBnbG9iYWxJZHgpOwogICAgICAgIGNvbnN0IGlkID0gYGN2MTlfJHtzcGVjLnByZWZpeH1fJHtTdHJpbmcoaSArIDEpLnBhZFN0YXJ0KDMsICcwJyl9YDsKICAgICAgICBpZiAoZXhpc3RpbmdJZHMuaGFzKGlkKSkgewogICAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBEdXBsaWNhdGUgVjE5IElEOiAke2lkfWApOwogICAgICAgIH0KICAgICAgICBleGlzdGluZ0lkcy5hZGQoaWQpOwoKICAgICAgICBjb25zdCByZWYgPSBgJHtzcGVjLnJlZkJhc2V9XyR7dGhlbWVbMF0udG9Mb3dlckNhc2UoKS5yZXBsYWNlKC9bXmEtejAtOV0rL2csICdfJyl9XyR7U3RyaW5nKGkgKyAxKS5wYWRTdGFydCgzLCAnMCcpfWA7CiAgICAgICAgY29uc3QgY29uZmlnID0gYnVpbGRDb25maWdWMTkoc3BlYy5jYXQsIHRoZW1lLCBpLCByYXJpdHkpOwogICAgICAgIGNvbnN0IHBhdHRlcm4gPSBQQVRURVJOU1soaSArIGdsb2JhbElkeCkgJSBQQVRURVJOUy5sZW5ndGhdOwogICAgICAgIGNvbnN0IG1hdGVyaWFsID0gTUFURVJJQUxTWyhpICogMyArIHNwZWMucHJlZml4LmNoYXJDb2RlQXQoMCkpICUgTUFURVJJQUxTLmxlbmd0aF07CiAgICAgICAgY29uc3QgbGlnaHRpbmcgPSBMSUdIVElOR1NbKGkgKiAyICsgc3BlYy5wcmVmaXguY2hhckNvZGVBdCgxKSkgJSBMSUdIVElOR1MubGVuZ3RoXTsKCiAgICAgICAgbGV0IGNvbGxlY3Rpb24gPSAnTmV3IEFycml2YWxzJzsKICAgICAgICBpZiAocmFyaXR5ID09PSAncm95YWxfbGltaXRlZCcpIGNvbGxlY3Rpb24gPSAnUm95YWwgTGltaXRlZCc7CiAgICAgICAgZWxzZSBpZiAoc3BlYy5jYXQgPT09ICd2aXBfcm95YWwnIHx8IGlzVmlwKSBjb2xsZWN0aW9uID0gJ1ZJUCBFeGNsdXNpdmUnOwogICAgICAgIGVsc2UgaWYgKHJhcml0eSA9PT0gJ215dGhpYycpIGNvbGxlY3Rpb24gPSAnTXl0aGljJzsKICAgICAgICBlbHNlIGlmIChyYXJpdHkgPT09ICdsZWdlbmRhcnknIHx8IHJhcml0eSA9PT0gJ2V4Y2x1c2l2ZScpIGNvbGxlY3Rpb24gPSAnTGVnZW5kYXJ5JzsKCiAgICAgICAgb3V0LnB1c2goewogICAgICAgICAgaWQsCiAgICAgICAgICBjYXQ6IHNwZWMuY2F0LAogICAgICAgICAgY2F0TGFiZWw6IHNwZWMubGFiZWwsCiAgICAgICAgICByZWYsCiAgICAgICAgICBuYW1lLAogICAgICAgICAgZGVzYzogc3BlYy5kZXNjRm4odGhlbWUsIG5vdW4pLAogICAgICAgICAgcmFyaXR5LAogICAgICAgICAgcHJpY2UsCiAgICAgICAgICBwcm9Pbmx5OiBpc1ZpcCwKICAgICAgICAgIGZlYXR1cmVkOiAocmFyaXR5ID09PSAncm95YWxfbGltaXRlZCcpIHx8IChnbG9iYWxJZHggJSAyMyA9PT0gMCkgfHwgKHNwZWMuY2F0ID09PSAndmlwX3JveWFsJyAmJiBpIDwgOCksCiAgICAgICAgICBpc05ldzogdHJ1ZSwKICAgICAgICAgIGNvbGxlY3Rpb24sCiAgICAgICAgICBlZGl0aW9uOiAnVjE5JywKICAgICAgICAgIGljb246IHNwZWMuaWNvbiwKICAgICAgICAgIHNlYXNvbjogc3BlYy5jYXQgPT09ICdzZWFzb25hbCcgPyBbJ1NvbHN0aWNlJywgJ0VxdWlub3gnLCAnV2ludGVyJywgJ0F1dHVtbicsICdTcHJpbmcnXVtpICUgNV0gOiBudWxsLAogICAgICAgICAgY29tcGF0OiBzcGVjLmNvbXBhdC5zbGljZSgpLAogICAgICAgICAgcGFsZXR0ZTogewogICAgICAgICAgICBwcmltYXJ5OiB0aGVtZVsxXSwKICAgICAgICAgICAgc2Vjb25kYXJ5OiB0aGVtZVsyXSwKICAgICAgICAgICAgYmc6IHRoZW1lWzNdLAogICAgICAgICAgfSwKICAgICAgICAgIGFydHdvcms6IHsKICAgICAgICAgICAgcGF0dGVybiwKICAgICAgICAgICAgbWF0ZXJpYWwsCiAgICAgICAgICAgIGxpZ2h0aW5nLAogICAgICAgICAgICBmaW5pc2g6IHRoZW1lWzRdLAogICAgICAgICAgICB2YXJpYW50OiAoaSAlIDYpICsgMSwKICAgICAgICAgIH0sCiAgICAgICAgICBjb25maWcsCiAgICAgICAgICBhZGRlZEF0OiBgMjAyNy0wMS0ke1N0cmluZygxICsgKGdsb2JhbElkeCAlIDI4KSkucGFkU3RhcnQoMiwgJzAnKX1gLAogICAgICAgICAgY3YxODogZmFsc2UsCiAgICAgICAgICBjdjE5OiB0cnVlLAogICAgICAgIH0pOwogICAgICAgIGdsb2JhbElkeCsrOwogICAgICB9CiAgICB9CiAgICByZXR1cm4gb3V0OwogIH0KCiAgY29uc3QgRVhQQU5TSU9OXzEwMDAgPSBidWlsZFYxOUV4cGFuc2lvbigpOwoKICBmdW5jdGlvbiBoZXhUb0ludChoZXgpIHsKICAgIHRyeSB7CiAgICAgIHJldHVybiBwYXJzZUludChTdHJpbmcoaGV4IHx8ICcjZDRiMzc1JykucmVwbGFjZSgnIycsICcnKSwgMTYpOwogICAgfSBjYXRjaCAoZSkgewogICAgICByZXR1cm4gMHhkNGIzNzU7CiAgICB9CiAgfQoKICBmdW5jdGlvbiByZWdpc3RlclYxOVRoZW1lc0ludG9HYW1lKCkgewogICAgY29uc3QgYnQgPSBnbG9iYWwuQk9BUkRfVEhFTUVTOwogICAgY29uc3QgcHMgPSBnbG9iYWwuUElFQ0VfU1RZTEVTOwogICAgY29uc3QgbWEgPSBnbG9iYWwuTU9WRV9BTklNX1RIRU1FUzsKICAgIGNvbnN0IGV2ID0gZ2xvYmFsLkVOVl8zRDsKICAgIGNvbnN0IHNwID0gZ2xvYmFsLlNPVU5EX1BBQ0tTOwogICAgY29uc3QgbnAgPSBnbG9iYWwuTkFNRVBMQVRFUzsKICAgIGNvbnN0IGJkID0gZ2xvYmFsLkJBREdFU19ERUY7CiAgICBjb25zdCBmeCA9IGdsb2JhbC5DTElDS19GWF9USEVNRVM7CgogICAgZm9yIChjb25zdCBpdCBvZiBFWFBBTlNJT05fMTAwMCkgewogICAgICBjb25zdCBwYWwgPSBpdC5wYWxldHRlIHx8IHsgcHJpbWFyeTogJyNmMGQ3OWUnLCBzZWNvbmRhcnk6ICcjYjQ4ZjRmJywgYmc6ICcjMTUxNDE5JyB9OwogICAgICBjb25zdCBjZmcgPSBpdC5jb25maWcgfHwge307CiAgICAgIGlmIChpdC5jYXQgPT09ICdib2FyZCcgJiYgYnQgJiYgIWJ0W2l0LnJlZl0pIHsKICAgICAgICBidFtpdC5yZWZdID0gewogICAgICAgICAgbmFtZTogaXQubmFtZSwKICAgICAgICAgIGxpZ2h0OiBwYWwucHJpbWFyeSwKICAgICAgICAgIGRhcms6IHBhbC5zZWNvbmRhcnksCiAgICAgICAgICBsaWdodDNkOiBoZXhUb0ludChwYWwucHJpbWFyeSksCiAgICAgICAgICBkYXJrM2Q6IGhleFRvSW50KHBhbC5zZWNvbmRhcnkpLAogICAgICAgICAgcHJvT25seTogQm9vbGVhbihpdC5wcm9Pbmx5KSwKICAgICAgICAgIGl0ZW1JZDogaXQuaWQsCiAgICAgICAgfTsKICAgICAgfSBlbHNlIGlmIChpdC5jYXQgPT09ICdwaWVjZXMnICYmIHBzICYmICFwc1tpdC5yZWZdKSB7CiAgICAgICAgcHNbaXQucmVmXSA9IHsKICAgICAgICAgIG5hbWU6IGl0Lm5hbWUsCiAgICAgICAgICB3RmlsbDogcGFsLnByaW1hcnksCiAgICAgICAgICB3U3Ryb2tlOiBwYWwuYmcsCiAgICAgICAgICBiRmlsbDogcGFsLmJnLAogICAgICAgICAgYlN0cm9rZTogcGFsLnByaW1hcnksCiAgICAgICAgICBwcm9Pbmx5OiBCb29sZWFuKGl0LnByb09ubHkpLAogICAgICAgICAgaXRlbUlkOiBpdC5pZCwKICAgICAgICB9OwogICAgICB9IGVsc2UgaWYgKChpdC5jYXQgPT09ICdhbmltJyB8fCBpdC5jYXQgPT09ICdjYXB0dXJlX2Z4JyB8fCBpdC5jYXQgPT09ICdjaGVja19meCcgfHwgaXQuY2F0ID09PSAnY2hlY2ttYXRlX2Z4JyB8fCBpdC5jYXQgPT09ICd2aWN0b3J5X2Z4JyB8fCBpdC5jYXQgPT09ICdkZWZlYXRfZngnKSAmJiBtYSAmJiAhbWFbaXQucmVmXSkgewogICAgICAgIG1hW2l0LnJlZl0gPSB7CiAgICAgICAgICBuYW1lOiBpdC5uYW1lLAogICAgICAgICAgcHJvT25seTogQm9vbGVhbihpdC5wcm9Pbmx5KSwKICAgICAgICAgIGNvbG9yczogY2ZnLmNvbG9ycyB8fCBbcGFsLnByaW1hcnksIHBhbC5zZWNvbmRhcnksICcjZmZmOGU3J10sCiAgICAgICAgICBoZXg6IChjZmcuY29sb3JzIHx8IFtwYWwucHJpbWFyeSwgcGFsLnNlY29uZGFyeSwgJyNmZmY4ZTcnXSkubWFwKGhleFRvSW50KSwKICAgICAgICAgIGR1cmF0aW9uTXM6IGNmZy5kdXJhdGlvbk1zIHx8IDI0MCwKICAgICAgICAgIHBhcnRpY2xlczogY2ZnLnBhcnRpY2xlcyB8fCAxMiwKICAgICAgICAgIHN0eWxlOiBjZmcuc3R5bGUgfHwgJ3ByaXNtJywKICAgICAgICAgIHN1YnRpdGxlOiBpdC5kZXNjLAogICAgICAgICAgaXRlbUlkOiBpdC5pZCwKICAgICAgICB9OwogICAgICB9IGVsc2UgaWYgKGl0LmNhdCA9PT0gJ2VudjNkJyAmJiBldiAmJiAhZXZbaXQucmVmXSkgewogICAgICAgIGV2W2l0LnJlZl0gPSB7CiAgICAgICAgICBuYW1lOiBpdC5uYW1lLAogICAgICAgICAgZGVzYzogaXQuZGVzYywKICAgICAgICAgIHByb09ubHk6IEJvb2xlYW4oaXQucHJvT25seSksCiAgICAgICAgICBncmFkOiBgbGluZWFyLWdyYWRpZW50KDEzNWRlZywgJHtwYWwuc2Vjb25kYXJ5fTU1IDAlLCAke3BhbC5iZ30gNjIlLCAke3BhbC5wcmltYXJ5fTMzIDEwMCUpYCwKICAgICAgICAgIGFtYmllbnQ6IGhleFRvSW50KHBhbC5wcmltYXJ5KSwKICAgICAgICAgIGl0ZW1JZDogaXQuaWQsCiAgICAgICAgfTsKICAgICAgfSBlbHNlIGlmIChpdC5jYXQgPT09ICdzb3VuZCcgJiYgc3AgJiYgIXNwW2l0LnJlZl0pIHsKICAgICAgICBzcFtpdC5yZWZdID0gewogICAgICAgICAgbmFtZTogaXQubmFtZSwKICAgICAgICAgIHdhdmU6IGNmZy53YXZlIHx8ICd0cmlhbmdsZScsCiAgICAgICAgICBtb3ZlRjogY2ZnLm1vdmVGIHx8IDIyMCwKICAgICAgICAgIGxhbmRGOiBjZmcubGFuZEYgfHwgMTYwLAogICAgICAgICAgY2FwRjogY2ZnLmNhcEYgfHwgMTMwLAogICAgICAgICAgY2hlY2tGOiBjZmcuY2hlY2tGIHx8IDU4NywKICAgICAgICAgIHZpY3RvcnlGOiBjZmcudmljdG9yeUYgfHwgNTIzLAogICAgICAgICAgbkZyZXE6IGNmZy5uRnJlcSB8fCAxMjAwLAogICAgICAgICAgcGl0Y2g6IGNmZy5waXRjaCB8fCAxLjAsCiAgICAgICAgICBkZXNjOiBpdC5kZXNjLAogICAgICAgICAgcHJvT25seTogQm9vbGVhbihpdC5wcm9Pbmx5KSwKICAgICAgICAgIGl0ZW1JZDogaXQuaWQsCiAgICAgICAgfTsKICAgICAgfSBlbHNlIGlmIChpdC5jYXQgPT09ICduYW1lcGxhdGUnICYmIG5wICYmICFucFtpdC5yZWZdKSB7CiAgICAgICAgbnBbaXQucmVmXSA9IHsKICAgICAgICAgIG5hbWU6IGl0Lm5hbWUsCiAgICAgICAgICBjbHM6ICdjdjE5LW5hbWVwbGF0ZS1keW5hbWljJywKICAgICAgICAgIHBhbGV0dGU6IHBhbCwKICAgICAgICAgIHByb09ubHk6IEJvb2xlYW4oaXQucHJvT25seSksCiAgICAgICAgICBpdGVtSWQ6IGl0LmlkLAogICAgICAgIH07CiAgICAgIH0gZWxzZSBpZiAoaXQuY2F0ID09PSAnYmFkZ2UnICYmIGJkICYmICFiZFtpdC5yZWZdKSB7CiAgICAgICAgYmRbaXQucmVmXSA9IHsKICAgICAgICAgIG5hbWU6IGl0Lm5hbWUsCiAgICAgICAgICBpY29uOiBpdC5pY29uIHx8ICfil4YnLAogICAgICAgICAgY29sb3I6IHBhbC5wcmltYXJ5LAogICAgICAgICAgcHJvT25seTogQm9vbGVhbihpdC5wcm9Pbmx5KSwKICAgICAgICAgIGl0ZW1JZDogaXQuaWQsCiAgICAgICAgfTsKICAgICAgfSBlbHNlIGlmIChpdC5jYXQgPT09ICdjdXJzb3JfZngnICYmIGZ4ICYmICFmeFtpdC5yZWZdKSB7CiAgICAgICAgZnhbaXQucmVmXSA9IHsKICAgICAgICAgIG5hbWU6IGl0Lm5hbWUsCiAgICAgICAgICBwcm9Pbmx5OiBCb29sZWFuKGl0LnByb09ubHkpLAogICAgICAgICAgYzE6IGNmZy5jMSB8fCBwYWwucHJpbWFyeSwKICAgICAgICAgIGMyOiBjZmcuYzIgfHwgcGFsLnNlY29uZGFyeSwKICAgICAgICAgIGdseXBoczogY2ZnLmdseXBocyB8fCBbJ+KXhicsICfinKYnXSwKICAgICAgICAgIGdyYWQ6IGByYWRpYWwtZ3JhZGllbnQoY2lyY2xlIGF0IDUwJSA0NSUsICR7cGFsLnByaW1hcnl9NDQsICR7cGFsLmJnfSA3NCUpYCwKICAgICAgICAgIGl0ZW1JZDogaXQuaWQsCiAgICAgICAgfTsKICAgICAgfQogICAgfQogIH0KCiAgZnVuY3Rpb24gbWVyZ2VWMTlJbnRvU2hvcEl0ZW1zKCkgewogICAgaWYgKCFBcnJheS5pc0FycmF5KGdsb2JhbC5TSE9QX0lURU1TKSkgewogICAgICBnbG9iYWwuU0hPUF9JVEVNUyA9IFtdOwogICAgfQogICAgY29uc3QgZXhpc3RpbmcgPSBuZXcgU2V0KGdsb2JhbC5TSE9QX0lURU1TLm1hcCh4ID0+IHggJiYgeC5pZCkuZmlsdGVyKEJvb2xlYW4pKTsKICAgIGZvciAoY29uc3QgaXQgb2YgRVhQQU5TSU9OXzEwMDApIHsKICAgICAgaWYgKCFleGlzdGluZy5oYXMoaXQuaWQpKSB7CiAgICAgICAgZ2xvYmFsLlNIT1BfSVRFTVMucHVzaChpdCk7CiAgICAgICAgZXhpc3RpbmcuYWRkKGl0LmlkKTsKICAgICAgfQogICAgfQogICAgZ2xvYmFsLkNWX0NBVEFMT0dfMjA4MCA9IGdsb2JhbC5TSE9QX0lURU1TOwogIH0KCiAgLy8gV3JhcCBleGlzdGluZyBjdlJlZ2lzdGVyU2hvcFRoZW1lcyBzbyBjYWxscyB0byBpdCBhbHNvIHJlZ2lzdGVyIFYxOSB0aGVtZXMKICBjb25zdCBwcmV2UmVnaXN0ZXIgPSBnbG9iYWwuY3ZSZWdpc3RlclNob3BUaGVtZXM7CiAgZ2xvYmFsLmN2UmVnaXN0ZXJTaG9wVGhlbWVzID0gZnVuY3Rpb24gKCkgewogICAgaWYgKHR5cGVvZiBwcmV2UmVnaXN0ZXIgPT09ICdmdW5jdGlvbicpIHByZXZSZWdpc3RlcigpOwogICAgcmVnaXN0ZXJWMTlUaGVtZXNJbnRvR2FtZSgpOwogIH07CgogIC8vIFVwZGF0ZSBjYXRlZ29yeSBjb3VudHMgdG8gcmVmbGVjdCBjb21iaW5lZCAyLDA4MCBjYXRhbG9nCiAgaWYgKEFycmF5LmlzQXJyYXkoZ2xvYmFsLkNWX1NIT1BfQ0FURUdPUklFUykpIHsKICAgIGNvbnN0IGFkZE1hcCA9IHt9OwogICAgZm9yIChjb25zdCBzIG9mIFYxOV9DQVRFR09SWV9TUEVDUykgYWRkTWFwW3MuY2F0XSA9IHMuY291bnQ7CiAgICBnbG9iYWwuQ1ZfU0hPUF9DQVRFR09SSUVTID0gZ2xvYmFsLkNWX1NIT1BfQ0FURUdPUklFUy5tYXAoYyA9PiBPYmplY3QuYXNzaWduKHt9LCBjLCB7CiAgICAgIGNvdW50OiAoYy5jb3VudCB8fCAwKSArIChhZGRNYXBbYy5jYXRdIHx8IDApLAogICAgfSkpOwogIH0KCiAgZ2xvYmFsLkNWX0VYUEFOU0lPTl9WMTkgPSBFWFBBTlNJT05fMTAwMDsKICBnbG9iYWwuQ1ZfUkFSSVRZX1BSSUNJTkdfVjE5ID0gVjE5X1JBUklUSUVTLm1hcChyID0+ICh7IGtleTogci5rZXksIG1pbjogci5wcmljZVJhbmdlWzBdLCBtYXg6IHIucHJpY2VSYW5nZVsxXSB9KSk7CiAgZ2xvYmFsLmN2UmVnaXN0ZXJWMTlUaGVtZXMgPSByZWdpc3RlclYxOVRoZW1lc0ludG9HYW1lOwogIGdsb2JhbC5jdk1lcmdlVjE5Q2F0YWxvZyA9IG1lcmdlVjE5SW50b1Nob3BJdGVtczsKCiAgbWVyZ2VWMTlJbnRvU2hvcEl0ZW1zKCk7CiAgcmVnaXN0ZXJWMTlUaGVtZXNJbnRvR2FtZSgpOwoKICBpZiAodHlwZW9mIG1vZHVsZSAhPT0gJ3VuZGVmaW5lZCcgJiYgbW9kdWxlLmV4cG9ydHMpIHsKICAgIG1vZHVsZS5leHBvcnRzID0gewogICAgICBleHBhbnNpb246IEVYUEFOU0lPTl8xMDAwLAogICAgICByYXJpdGllczogZ2xvYmFsLkNWX1JBUklUWV9QUklDSU5HX1YxOSwKICAgICAgY2F0ZWdvcmllczogVjE5X0NBVEVHT1JZX1NQRUNTLAogICAgfTsKICB9Cn0pKHR5cGVvZiB3aW5kb3cgIT09ICd1bmRlZmluZWQnID8gd2luZG93IDogZ2xvYmFsVGhpcyk7Cg==',
      'cv-shop-catalog-v21-expansion.js': 'LyogPT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PQogKiBDSEVTU1ZFUlNFIFYyMSDigJQgMiwwMDAtSVRFTSBQUkVNSVVNIEVYUEFOU0lPTiBDQVRBTE9HCiAqIC0gU3RyaWN0bHkgQURESVRJVkU6IFByZXNlcnZlcyBBTEwgMSwwODAgVjE4IGl0ZW1zIChjdjE4XyopICYgQUxMIDEsMDAwIFYxOSBpdGVtcyAoY3YxOV8qKQogKiAtIEFkZHMgRVhBQ1RMWSAyLDAwMCBicmFuZC1uZXcgdW5pcXVlIGZ1bmN0aW9uYWwgaXRlbXMgKGN2MjFfKik6CiAqICAgICDigKIgMSwwMDAgYWRkaXRpb25hbCBzdGFuZGFyZCBpdGVtcyAocHJvT25seTogZmFsc2UpCiAqICAgICDigKIgMSwwMDAgYWRkaXRpb25hbCBWSVAtZXhjbHVzaXZlIGl0ZW1zIChwcm9Pbmx5OiB0cnVlKQogKiAtIENvbWJpbmVkIHRvdGFsOiA0LDA4MCBpdGVtcyAoMiwwMDAgVklQLWV4Y2x1c2l2ZSAvIDIsMDgwIHN0YW5kYXJkKQogKiAtIFN0cmljdCBwcmljaW5nIGFjcm9zcyA4IHJhcml0aWVzIChBTEwgaXRlbXMgPj0gMSwxMDAgdG9rZW5zKQogKiAtIFJpY2ggYXJ0d29yayBtZXRhZGF0YSAobWF0ZXJpYWwsIHBhdHRlcm4sIGxpZ2h0aW5nLCBmaW5pc2gsIHNlZWQsIGRlcHRoTGF5ZXJzLCBzdHVkaW9CZykKICogLSBGdWxsIGZ1bmN0aW9uYWwgaW50ZWdyYXRpb24gd2l0aCBleGlzdGluZyAyRC8zRC9BdWRpby9Qcm9maWxlL0ZYIHJlZ2lzdHJpZXMKICogPT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PSAqLwooZnVuY3Rpb24gKGdsb2JhbCkgewogICd1c2Ugc3RyaWN0JzsKCiAgLy8gMzIgYnJhbmQtbmV3IFYyMSBsdXh1cnkgdGhlbWVzIGRpc3RpbmN0IGZyb20gVjE4ICYgVjE5CiAgY29uc3QgVjIxX1RIRU1FUyA9IFsKICAgIFsnQWV0aGVyIFRpdGFuaXVtJywgICAgJyNlMGU3ZmYnLCAnIzYzNjZmMScsICcjMDcwOTE2JywgJ2Flcm9zcGFjZSBhZXRoZXIgdGl0YW5pdW0gJiBpbmRpZ28gcHJpc20nLCAgICAgICAxLjA0XSwKICAgIFsnSW1wZXJpYWwgQWxhYmFzdGVyJywgJyNmYWY1ZWInLCAnI2IwOGQ1NycsICcjMWExNTEwJywgJ2NhcnZlZCBDYXJyYXJhIGFsYWJhc3RlciAmIGdpbGRlZCBicm9uemUnLCAgICAgICAxLjA2XSwKICAgIFsnRW1lcmFsZCBTb3ZlcmVpZ24nLCAgJyM2ZWU3YjcnLCAnIzA0Nzg1NycsICcjMDQxNDEwJywgJ2N1dCBNdXpvIGVtZXJhbGQgJiBzYXRpbiBjaGFtcGFnbmUgZ29sZCcsICAgICAgICAxLjE0XSwKICAgIFsnTm9jdHVybmUgUm9zZScsICAgICAgJyNmZWNkZDMnLCAnIzlmMTIzOScsICcjMTkwNjBkJywgJ25vY3R1cm5lIHJvc2UgZ29sZCAmIHNtb2tlZCBydWJ5IGdsYXNzJywgICAgICAgICAxLjA4XSwKICAgIFsnQXN0cmFsIFF1YXJ0eicsICAgICAgJyNiYWU2ZmQnLCAnIzAyODRjNycsICcjMDYxMjIxJywgJ2ZhY2V0ZWQgYXN0cmFsIHF1YXJ0eiAmIGZyb3N0ZWQgc2lsdmVyJywgICAgICAgICAxLjE4XSwKICAgIFsnRGFtYXNjdXMgT2JzaWRpYW4nLCAgJyNkNmQzZDEnLCAnIzQ0NDAzYycsICcjMGEwOTA4JywgJ2ZvbGRlZCBEYW1hc2N1cyBvYnNpZGlhbiAmIGJydXNoZWQgcGV3dGVyJywgICAgICAxLjAyXSwKICAgIFsnU2FmZnJvbiBEeW5hc3R5JywgICAgJyNmZGU2OGEnLCAnI2I0NTMwOScsICcjMWMxMDA0JywgJ2R5bmFzdHkgc2FmZnJvbiBlbmFtZWwgJiBoYW1tZXJlZCAyNEsgZ29sZCcsICAgICAxLjEwXSwKICAgIFsnQW1ldGh5c3QgVmF1bHQnLCAgICAgJyNlOWQ1ZmYnLCAnIzdlMjJjZScsICcjMTIwNjFlJywgJ3JveWFsIFNpYmVyaWFuIGFtZXRoeXN0ICYgZGFyayByaG9kaXVtJywgICAgICAgICAxLjIwXSwKICAgIFsnR2xhY2llciBDaHJvbWUnLCAgICAgJyNmMGY5ZmYnLCAnIzM4YmRmOCcsICcjMDcxNDFmJywgJ21pcnJvciBnbGFjaWVyIGNocm9tZSAmIGFyY3RpYyBzYXBwaGlyZSByaW0nLCAgICAxLjE2XSwKICAgIFsnVmVybWVpbCBSZWxpYycsICAgICAgJyNmZWQ3YWEnLCAnIzlhMzQxMicsICcjMWEwYzA2JywgJ211c2V1bSB2ZXJtZWlsIGdpbHQgJiBhZ2VkIG1haG9nYW55JywgICAgICAgICAgICAwLjk2XSwKICAgIFsnSmFkZSBEeW5hc3R5JywgICAgICAgJyM4NmVmYWMnLCAnIzE1ODAzZCcsICcjMDYxNzBjJywgJ3RyYW5zbHVjZW50IGltcGVyaWFsIGphZGUgJiBhbnRpcXVlZCBicmFzcycsICAgICAxLjEyXSwKICAgIFsnQ29wcGVyIEhvcml6b24nLCAgICAgJyNmZGJhNzQnLCAnI2MyNDEwYycsICcjMWEwYjA1JywgJ2J1cm5pc2hlZCBjb3BwZXIgYWxsb3kgJiBlbWJlciBwYXRpbmEnLCAgICAgICAgICAxLjA1XSwKICAgIFsnT3BhbGluZSBNaXN0JywgICAgICAgJyNmNWYzZmYnLCAnIzhiNWNmNicsICcjMTAwYzFlJywgJ2lyaWRlc2NlbnQgRXRoaW9waWFuIG9wYWwgJiBwZWFybCBuaWNrZWwnLCAgICAgICAxLjI2XSwKICAgIFsnU2xhdGUgTW9uYXJjaCcsICAgICAgJyNjYmQ1ZTEnLCAnIzQ3NTU2OScsICcjMGIwZjE2JywgJ2hvbmVkIFdlbHNoIHNsYXRlICYgYmV2ZWxlZCBwbGF0aW51bSBpbmxheScsICAgICAwLjk4XSwKICAgIFsnQ3JpbXNvbiBCYXJvcXVlJywgICAgJyNmY2E1YTUnLCAnIzk5MWIxYicsICcjMWIwNTA1JywgJ2Jhcm9xdWUgY3JpbXNvbiB2ZWx2ZXQgJiBvcm5hdGUgZ2lsdCBlZGdlJywgICAgICAxLjA5XSwKICAgIFsnQ2VydWxlYW4gUHJpc20nLCAgICAgJyM3ZGQzZmMnLCAnIzAzNjlhMScsICcjMDUxMjFkJywgJ2NlcnVsZWFuIGNyeXN0YWwgcHJpc20gJiBtaXJyb3IgdGl0YW5pdW0nLCAgICAgICAxLjIyXSwKICAgIFsnQ2hhbXBhZ25lIFF1YXJ0eicsICAgJyNmZWYzYzcnLCAnI2ExNjIwNycsICcjMTkxMzA2JywgJ3ZpbnRhZ2UgY2hhbXBhZ25lIHF1YXJ0eiAmIHJvc2UgYnJvbnplJywgICAgICAgICAxLjA3XSwKICAgIFsnVGFuemFuaXRlIEx1eGUnLCAgICAgJyNjN2QyZmUnLCAnIzQzMzhjYScsICcjMDkwYjIyJywgJ3RyaWNocm9pYyB0YW56YW5pdGUgJiB3aGl0ZSBnb2xkIGZpbGlncmVlJywgICAgICAxLjI4XSwKICAgIFsnT2JzaWRpYW4gRW1iZXInLCAgICAgJyNmZGUwNDcnLCAnI2RjMjYyNicsICcjMTgwNzA0JywgJ3ZvbGNhbmljIG9ic2lkaWFuIGdsYXNzICYgbW9sdGVuIGdvbGQgdmVpbicsICAgICAxLjE1XSwKICAgIFsnSXZvcnkgRmxvcmVudGluZScsICAgJyNmZmZiZWInLCAnI2Q5NzcwNicsICcjMWQxNjBhJywgJ0Zsb3JlbnRpbmUgaXZvcnkgbGFjcXVlciAmIHNjcm9sbGVkIGJyYXNzJywgICAgICAxLjAxXSwKICAgIFsnUGVhY29jayBNYWxhY2hpdGUnLCAgJyM1ZWVhZDQnLCAnIzBmNzY2ZScsICcjMDQxNDE0JywgJ2JhbmRlZCBwZWFjb2NrIG1hbGFjaGl0ZSAmIGVsZWN0cnVtIHRyaW0nLCAgICAgICAxLjE5XSwKICAgIFsnR3JhcGhpdGUgUHVsc2UnLCAgICAgJyNlMmU4ZjAnLCAnIzBlYTVlOScsICcjMDkwZDE0JywgJ21hY2hpbmVkIGNhcmJvbiBncmFwaGl0ZSAmIGVsZWN0cmljIGN5YW4nLCAgICAgICAxLjE3XSwKICAgIFsnUnViZWxsaXRlIENyb3duJywgICAgJyNmOWE4ZDQnLCAnI2JlMTg1ZCcsICcjMWMwNjEyJywgJ3ZpdmlkIHJ1YmVsbGl0ZSB0b3VybWFsaW5lICYgc2F0aW4gZ29sZCcsICAgICAgICAxLjI0XSwKICAgIFsnU29sYXIgQW1iZXInLCAgICAgICAgJyNmZWYwOGEnLCAnI2VhNTgwYycsICcjMWUwZTA0JywgJ2JhbHRpYyBzb2xhciBhbWJlciAmIGJsYWNrZW5lZCBicm9uemUnLCAgICAgICAgICAxLjExXSwKICAgIFsnUGxhdGludW0gQXVyb3JhJywgICAgJyNmMWY1ZjknLCAnIzYzNjZmMScsICcjMGIwZTFiJywgJ2JydXNoZWQgcGxhdGludW0gJiBhdXJvcmEgYm9yZWFsaXMgc2hlZW4nLCAgICAgICAxLjI1XSwKICAgIFsnTWFob2dhbnkgU292ZXJlaWduJywgJyNmNWQwYTknLCAnIzdjMmQxMicsICcjMTcwOTA0JywgJ2hhbmQtcnViYmVkIG1haG9nYW55ICYgaW1wZXJpYWwgYnJhc3MnLCAgICAgICAgICAwLjk0XSwKICAgIFsnSGVsaW9kb3IgU3RhcicsICAgICAgJyNmZWY5YzMnLCAnI2NhOGEwNCcsICcjMTgxNDA0JywgJ2dvbGRlbiBoZWxpb2RvciBiZXJ5bCAmIGNoYW1wYWduZSBjaHJvbWUnLCAgICAgICAxLjIxXSwKICAgIFsnQ29iYWx0IENhdGhlZHJhbCcsICAgJyM5M2M1ZmQnLCAnIzFlNDBhZicsICcjMDUwZTIxJywgJ3N0YWluZWQgY29iYWx0IGdsYXNzICYgR290aGljIHNpbHZlcndvcmsnLCAgICAgICAxLjEzXSwKICAgIFsnVG91cm1hbGluZSBEdXNrJywgICAgJyNhN2YzZDAnLCAnI2JlMTIzYycsICcjMTIwYjEyJywgJ3dhdGVybWVsb24gdG91cm1hbGluZSAmIGFudGlxdWUgcm9zZSBnb2xkJywgICAgICAxLjIzXSwKICAgIFsnQmFzYWx0IENpdGFkZWwnLCAgICAgJyNkMWQ1ZGInLCAnIzM3NDE1MScsICcjMGIwZDEwJywgJ2NhcnZlZCBjb2x1bW5hciBiYXNhbHQgJiBicnVzaGVkIGd1bm1ldGFsJywgICAgICAwLjk5XSwKICAgIFsnQ2VsZXN0aWFsIFBlYXJsJywgICAgJyNmZGY0ZmYnLCAnI2MwMjZkMycsICcjMTUwODE5JywgJ1RhaGl0aWFuIHBlYXJsIGx1c3RlciAmIHZpb2xldCBzdGFyZHVzdCcsICAgICAgICAxLjI3XSwKICAgIFsnU292ZXJlaWduIEdvbGRsZWFmJywgJyNmZWYwOGEnLCAnIzg1NGQwZScsICcjMTQwZjA0JywgJzI0SyBtdXNldW0gZ29sZGxlYWYgJiBtYXR0ZSBvYnNpZGlhbiBjb3JlJywgICAgICAxLjMwXSwKICBdOwoKICBjb25zdCBWMjFfQ09MTEVDVElPTlMgPSBbCiAgICAnQ2VsZXN0aWFsIEF0ZWxpZXInLAogICAgJ1NvdmVyZWlnbiBBcm1vcnknLAogICAgJ1JlbmFpc3NhbmNlIFZhdWx0JywKICAgICdDeWJlciBPYnNpZGlhbicsCiAgICAnTXl0aGljIEZsb3JhJywKICAgICdHcmFuZG1hc3RlciBIZXJpdGFnZScsCiAgICAnUHJpc20gSG9yaXpvbicsCiAgICAnUm95YWwgTGltaXRlZCBWMjEnLAogIF07CgogIGNvbnN0IFYyMV9QQVRURVJOUyA9IFsKICAgICdpbXBlcmlhbC1maWxpZ3JlZScsICdjcnlzdGFsLWZhY2V0JywgJ2RhbWFzY3VzLXdhdmUnLCAnY2VsZXN0aWFsLWFzdHJvbGFiZScsCiAgICAncGFycXVldC1jaGV2cm9uJywgJ21hcmJsZS12ZWluLWhkJywgJ2NhcmJvbi1tYXRyaXgnLCAnYmFyb3F1ZS1zY3JvbGwnLAogICAgJ3JhZGlhbC1zdW5idXJzdCcsICdhdXJvcmEtcmliYm9uJywgJ2hleC1sYXR0aWNlJywgJ3ZlbHZldC12aWduZXR0ZScsCiAgXTsKCiAgY29uc3QgVjIxX01BVEVSSUFMUyA9IFsKICAgICdDYXJyYXJhIEFsYWJhc3RlcicsICdWb2xjYW5pYyBPYnNpZGlhbicsICdCcnVzaGVkIDI0SyBHb2xkbGVhZicsICdDdXQgTXV6byBFbWVyYWxkJywKICAgICdBZXJvc3BhY2UgVGl0YW5pdW0nLCAnU2liZXJpYW4gQW1ldGh5c3QnLCAnRm9sZGVkIERhbWFzY3VzIFN0ZWVsJywgJ1RhaGl0aWFuIFBlYXJsJywKICAgICdCYWx0aWMgU29sYXIgQW1iZXInLCAnQmFuZGVkIE1hbGFjaGl0ZScsICdNaXJyb3IgR2xhY2llciBDaHJvbWUnLCAnRmxvcmVudGluZSBMYWNxdWVyJywKICBdOwoKICBjb25zdCBWMjFfTElHSFRJTkdTID0gWwogICAgJ0dhbGxlcnkgS2V5bGlnaHQnLCAnTXVzZXVtIFBlZGVzdGFsIFNwb3QnLCAnV2FybSBSaW0gSGFsbycsICdQcmlzbWF0aWMgRWRnZSBGbGFyZScsCiAgICAnQ2luZW1hdGljIENoaWFyb3NjdXJvJywgJ0ltcGVyaWFsIEJhY2tsaWdodCcsICdBdXJvcmEgSG9yaXpvbiBHbG93JywgJ1N0dWRpbyBTb2Z0Ym94JywKICBdOwoKICAvLyBFeGFjdGx5IDIsMDAwIG5ldyBpdGVtcyBhY3Jvc3MgYWxsIDIyIGNhdGVnb3JpZXMKICBjb25zdCBWMjFfQ0FURUdPUllfU1BFQ1MgPSBbCiAgICB7CiAgICAgIGNhdDogJ3BpZWNlcycsIGxhYmVsOiAnQ2hlc3MgUGllY2UgU2tpbnMnLCBjb3VudDogMTYwLCBwcmVmaXg6ICdwYycsIGljb246ICfimZsnLCBjb21wYXQ6IFsnMmQnLCAnM2QnXSwKICAgICAgbm91bnM6IFsnQWV0aGVyIFN0YXVudG9uJywgJ0ltcGVyaWFsIFBoYWxhbngnLCAnQmFyb3F1ZSBDcm93bnNldCcsICdBdGVsaWVyIFNjdWxwdCcsICdDYXRoZWRyYWwgR3VhcmQnLCAnT2JzaWRpYW4gRHluYXN0eScsICdTb3ZlcmVpZ24gTGVnaW9uJywgJ1ByaXNtIFZhbmd1YXJkJywgJ0dpbGRlZCBSZWdlbmN5JywgJ015dGhpYyBDb3VydCddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjIxIHByZWNpc2lvbi1zY3VscHRlZCAke24udG9Mb3dlckNhc2UoKX0gZmluaXNoZWQgaW4gJHt0WzRdfSB3aXRoIGRlZXAgcmltIGhpZ2hsaWdodHMgZm9yIGNyaXNwIDJEIGFuZCAzRCBwbGF5LmAsCiAgICAgIHJlZkJhc2U6ICdwYzIxJywKICAgIH0sCiAgICB7CiAgICAgIGNhdDogJ2JvYXJkJywgbGFiZWw6ICdDaGVzcyBCb2FyZCBUaGVtZXMnLCBjb3VudDogMTYwLCBwcmVmaXg6ICdiZCcsIGljb246ICfilqYnLCBjb21wYXQ6IFsnMmQnLCAnM2QnXSwKICAgICAgbm91bnM6IFsnR3JhbmQgQXRlbGllciBTbGFiJywgJ0ltcGVyaWFsIFBhcnF1ZXQnLCAnVmF1bHRlZCBDaGVja2VyJywgJ1NhbmN0dW0gSW5sYXknLCAnR2FsbGVyeSBDb3VydCcsICdQYWxhY2UgTWFyYmxlJywgJ0NpdGFkZWwgQm9hcmQnLCAnWmVuaXRoIFBsaW50aCcsICdSZWdlbmN5IFRhYmxlJywgJ01vbm9saXRoIEdyaWQnXSwKICAgICAgZGVzY0ZuOiAodCwgbikgPT4gYFYyMSBsdXh1cnkgJHtuLnRvTG93ZXJDYXNlKCl9IGNyYWZ0ZWQgZnJvbSAke3RbNF19IGZlYXR1cmluZyBiZXZlbGxlZCBib3JkZXJzLCBjcmlzcCBhbGdlYnJhaWMgbWFya2luZ3MsIGFuZCBzb2Z0IHJlZmxlY3Rpb25zLmAsCiAgICAgIHJlZkJhc2U6ICdiZDIxJywKICAgIH0sCiAgICB7CiAgICAgIGNhdDogJ2VudjNkJywgbGFiZWw6ICczRCBDaGVzcyBFbnZpcm9ubWVudHMnLCBjb3VudDogMTAwLCBwcmVmaXg6ICdldicsIGljb246ICfwn4+bJywgY29tcGF0OiBbJzNkJywgJzJkJ10sCiAgICAgIG5vdW5zOiBbJ09yYml0YWwgUm90dW5kYScsICdNYXJibGUgQ29uc2VydmF0b3J5JywgJ1NreWxpbmUgQXRlbGllcicsICdWYXVsdGVkIENhdGhlZHJhbCcsICdTdGFybGlnaHQgT2JzZXJ2YXRvcnknLCAnT2JzaWRpYW4gUGF2aWxpb24nLCAnU292ZXJlaWduIFRlcnJhY2UnLCAnR2lsZGVkIEF1ZGl0b3JpdW0nXSwKICAgICAgZGVzY0ZuOiAodCwgbikgPT4gYFYyMSBhcmNoaXRlY3R1cmFsIGFyZW5hOiAke259IGRyZXNzZWQgaW4gJHt0WzRdfSBsaWdodGluZyB3aXRoIGxheWVyZWQgZGVwdGggY3VlcyBhbmQgYXRtb3NwaGVyaWMgcGVyc3BlY3RpdmUuYCwKICAgICAgcmVmQmFzZTogJ2V2MjEnLAogICAgfSwKICAgIHsKICAgICAgY2F0OiAnYW5pbScsIGxhYmVsOiAnTW92ZSBBbmltYXRpb25zJywgY291bnQ6IDExMCwgcHJlZml4OiAnbXYnLCBpY29uOiAn4pymJywgY29tcGF0OiBbJzJkJywgJzNkJ10sCiAgICAgIG5vdW5zOiBbJ0FldGhlciBUcmFpbCcsICdDb21ldCBSaWJib24nLCAnU292ZXJlaWduIEdsaWRlJywgJ1ByaXNtIEFyYycsICdHaWxkZWQgU2xpcHN0cmVhbScsICdBdXJvcmEgV2FrZScsICdDaHJvbm8gRWNobycsICdTdGFyZmFsbCBUcmFjZScsICdQdWxzZSBTd2VlcCddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjIxIGZsdWlkIG1vdmUgYW5pbWF0aW9uIHByZXNlbnRpbmcgJHtuLnRvTG93ZXJDYXNlKCl9IHNoYWRlZCBpbiAke3RbNF19LiBDb250aW51b3VzIGVhc2luZyB3aXRoIHplcm8gcGllY2UgdGVsZXBvcnRhdGlvbi5gLAogICAgICByZWZCYXNlOiAnbXYyMScsCiAgICB9LAogICAgewogICAgICBjYXQ6ICdjYXB0dXJlX2Z4JywgbGFiZWw6ICdDYXB0dXJlIEVmZmVjdHMnLCBjb3VudDogMTAwLCBwcmVmaXg6ICdjcCcsIGljb246ICfwn5KlJywgY29tcGF0OiBbJzJkJywgJzNkJ10sCiAgICAgIG5vdW5zOiBbJ0RpYW1vbmQgU2hhdHRlcicsICdTb2xhciBTaG9ja3dhdmUnLCAnUHJpc20gSW1wbG9zaW9uJywgJ0VtYmVyIEZyYWN0dXJlJywgJ1JveWFsIEJ1cnN0JywgJ0FldGhlciBSdXB0dXJlJywgJ1ZvcnRleCBSaW5nJywgJ0dpbGRlZCBJbXBhY3QnXSwKICAgICAgZGVzY0ZuOiAodCwgbikgPT4gYFYyMSBoaWdoLWNyYWZ0IGNhcHR1cmUgYnVyc3QgZmlyaW5nIGEgJHtuLnRvTG93ZXJDYXNlKCl9IGxhY2VkIHdpdGggJHt0WzRdfSBnZW9tZXRyaWMgc2hhcmRzLmAsCiAgICAgIHJlZkJhc2U6ICdjcDIxJywKICAgIH0sCiAgICB7CiAgICAgIGNhdDogJ2NoZWNrX2Z4JywgbGFiZWw6ICdDaGVjayBFZmZlY3RzJywgY291bnQ6IDgwLCBwcmVmaXg6ICdjaycsIGljb246ICfimqEnLCBjb21wYXQ6IFsnMmQnLCAnM2QnXSwKICAgICAgbm91bnM6IFsnSW1wZXJpYWwgV2FybmluZycsICdDb3JvbmEgUHVsc2UnLCAnQWV0aGVyIEFsYXJtJywgJ0dpbGRlZCBCZWFjb24nLCAnQXJjIFBlcmltZXRlcicsICdQcmlzbSBBbGVydCddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjIxIGRyYW1hdGljIGNoZWNrIGluZGljYXRvciBpbGx1bWluYXRpbmcgYSAke24udG9Mb3dlckNhc2UoKX0gaW4gJHt0WzRdfSBhcm91bmQgdGhlIHRocmVhdGVuZWQga2luZy5gLAogICAgICByZWZCYXNlOiAnY2syMScsCiAgICB9LAogICAgewogICAgICBjYXQ6ICdjaGVja21hdGVfZngnLCBsYWJlbDogJ0NoZWNrbWF0ZSBFZmZlY3RzJywgY291bnQ6IDgwLCBwcmVmaXg6ICdjbScsIGljb246ICfimZonLCBjb21wYXQ6IFsnMmQnLCAnM2QnXSwKICAgICAgbm91bnM6IFsnU292ZXJlaWduIEZpbmFsZScsICdTdXBlcm5vdmEgQ3Jvd24nLCAnRmFsbGVuIE1vbm9saXRoJywgJ0ltcGVyaWFsIEVjbGlwc2UnLCAnU3RhcmxpZ2h0IFNlYWwnLCAnR3JhbmQgVmVyZGljdCddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjIxIHNpZ25hdHVyZSBjaGVja21hdGUgc2hvd2Nhc2UgdW5sZWFzaGluZyBhICR7bi50b0xvd2VyQ2FzZSgpfSBiYXRoZWQgaW4gJHt0WzRdfS5gLAogICAgICByZWZCYXNlOiAnY20yMScsCiAgICB9LAogICAgewogICAgICBjYXQ6ICd2aWN0b3J5X2Z4JywgbGFiZWw6ICdWaWN0b3J5IEFuaW1hdGlvbnMnLCBjb3VudDogODAsIHByZWZpeDogJ3Z4JywgaWNvbjogJ/Cfj4YnLCBjb21wYXQ6IFsnMmQnLCAnM2QnXSwKICAgICAgbm91bnM6IFsnQXNjZW5kYW50IENyZXN0JywgJ1JveWFsIEp1YmlsZWUnLCAnQXVyb3JhIFNhbHV0ZScsICdHb2xkZW4gVHJpdW1waCcsICdEaWFtb25kIEdhbGEnLCAnSW1wZXJpYWwgRW5jb3JlJ10sCiAgICAgIGRlc2NGbjogKHQsIG4pID0+IGBWMjEgdmljdG9yeSBjZWxlYnJhdGlvbiB1bnZlaWxpbmcgJHtuLnRvTG93ZXJDYXNlKCl9IGZpbmlzaGVkIHdpdGggJHt0WzRdfSBsdW1pbmVzY2VuY2UuYCwKICAgICAgcmVmQmFzZTogJ3Z4MjEnLAogICAgfSwKICAgIHsKICAgICAgY2F0OiAnZGVmZWF0X2Z4JywgbGFiZWw6ICdEZWZlYXQgQW5pbWF0aW9ucycsIGNvdW50OiA2MCwgcHJlZml4OiAnZGYnLCBpY29uOiAn4pmfJywgY29tcGF0OiBbJzJkJywgJzNkJ10sCiAgICAgIG5vdW5zOiBbJ1NpbHZlciBCb3cnLCAnUXVpZXQgVHdpbGlnaHQnLCAnQXNoIERyaWZ0JywgJ1NvdmVyZWlnbiBGYWRlJywgJ01pc3QgVmVpbCddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjIxIGRpZ25pZmllZCBkZWZlYXQgc2VxdWVuY2UgZXZva2luZyAke24udG9Mb3dlckNhc2UoKX0gYWNjZW50ZWQgaW4gJHt0WzRdfS5gLAogICAgICByZWZCYXNlOiAnZGYyMScsCiAgICB9LAogICAgewogICAgICBjYXQ6ICdmcmFtZScsIGxhYmVsOiAnQXZhdGFyIEZyYW1lcycsIGNvdW50OiAxMDAsIHByZWZpeDogJ2ZyJywgaWNvbjogJ+KXiCcsIGNvbXBhdDogWydwcm9maWxlJywgJzJkJywgJzNkJ10sCiAgICAgIG5vdW5zOiBbJ0ZpbGlncmVlIENyZXN0JywgJ1NvdmVyZWlnbiBIYWxvJywgJ0Jhcm9xdWUgV3JlYXRoJywgJ1ByaXNtIEJlemVsJywgJ0ltcGVyaWFsIFJpbmcnLCAnQ3Jvd24gQm9yZGVyJywgJ0FldGhlciBBcmNoJ10sCiAgICAgIGRlc2NGbjogKHQsIG4pID0+IGBWMjEgb3JuYXRlIGF2YXRhciBmcmFtZSBzY3VscHRlZCBhcyBhICR7bi50b0xvd2VyQ2FzZSgpfSBpbiAke3RbNF19IGZvciBwcm9maWxlIGFuZCBsb2JieSBjYXJkcy5gLAogICAgICByZWZCYXNlOiAnZnIyMScsCiAgICB9LAogICAgewogICAgICBjYXQ6ICdhdmF0YXInLCBsYWJlbDogJ1Byb2ZpbGUgQXZhdGFycycsIGNvdW50OiAxMDAsIHByZWZpeDogJ2F2JywgaWNvbjogJ+KZmycsIGNvbXBhdDogWydwcm9maWxlJ10sCiAgICAgIG5vdW5zOiBbJ0dyYW5kbWFzdGVyIENyZXN0JywgJ1JveWFsIEtuaWdodCBNZWRhbGxpb24nLCAnU292ZXJlaWduIFF1ZWVuIFNlYWwnLCAnQ2l0YWRlbCBSb29rIEVtYmxlbScsICdPcmFjbGUgQmlzaG9wIFNpZ2lsJywgJ01vbmFyY2ggQ3Jvd24gSWNvbiddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjIxIGNvbGxlY3RvciBwcm9maWxlIGF2YXRhciBzaG93Y2FzaW5nIGEgY3VzdG9tICR7bi50b0xvd2VyQ2FzZSgpfSB3cm91Z2h0IGluICR7dFs0XX0uYCwKICAgICAgcmVmQmFzZTogJ2F2MjEnLAogICAgfSwKICAgIHsKICAgICAgY2F0OiAnbmFtZXBsYXRlJywgbGFiZWw6ICdOYW1lcGxhdGVzJywgY291bnQ6IDkwLCBwcmVmaXg6ICducCcsIGljb246ICfilqwnLCBjb21wYXQ6IFsncHJvZmlsZScsICcyZCcsICczZCddLAogICAgICBub3VuczogWydFbmdyYXZlZCBCYW5uZXInLCAnUm95YWwgUGxhcXVlJywgJ0dpbGRlZCBSaWJib24nLCAnT2JzaWRpYW4gUGxhdGUnLCAnUHJpc20gQmFyJywgJ1ZlbHZldCBTdHJpcCddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjIxIGx1eHVyeSBuYW1lcGxhdGUgZmVhdHVyaW5nIGFuICR7bi50b0xvd2VyQ2FzZSgpfSBjb2F0ZWQgaW4gJHt0WzRdfSB3aXRoIHN1YnRsZSBzaGVlbiBzd2VlcC5gLAogICAgICByZWZCYXNlOiAnbnAyMScsCiAgICB9LAogICAgewogICAgICBjYXQ6ICdiYWRnZScsIGxhYmVsOiAnUGxheWVyIEJhZGdlcycsIGNvdW50OiA5MCwgcHJlZml4OiAnYmcnLCBpY29uOiAn4peGJywgY29tcGF0OiBbJ3Byb2ZpbGUnXSwKICAgICAgbm91bnM6IFsnU292ZXJlaWduIFN0YXInLCAnQXBleCBTaGllbGQnLCAnSW1wZXJpYWwgU2lnbmV0JywgJ0dyYW5kIENyZXN0JywgJ015dGhpYyBMYXVyZWwnLCAnUHJpc20gRGlhbW9uZCddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjIxIHByZXN0aWdlIHBsYXllciBiYWRnZSBzdHlsZWQgYXMgYSAke24udG9Mb3dlckNhc2UoKX0gY3V0IGZyb20gJHt0WzRdfS5gLAogICAgICByZWZCYXNlOiAnYmcyMScsCiAgICB9LAogICAgewogICAgICBjYXQ6ICd1c2VybmFtZV9meCcsIGxhYmVsOiAnVXNlcm5hbWUgRWZmZWN0cycsIGNvdW50OiA4MCwgcHJlZml4OiAndW4nLCBpY29uOiAnQWEnLCBjb21wYXQ6IFsncHJvZmlsZSddLAogICAgICBub3VuczogWydNb2x0ZW4gU2hpbW1lcicsICdBdXJvcmEgR3JhZGllbnQnLCAnRGlhbW9uZCBTaGVlbicsICdJbXBlcmlhbCBHbG93JywgJ1ByaXNtIEZvaWwnLCAnVmVsdmV0IENocm9tZSddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjIxIGFuaW1hdGVkIGRpc3BsYXktbmFtZSB0cmVhdG1lbnQgYXBwbHlpbmcgJHtuLnRvTG93ZXJDYXNlKCl9IHR1bmVkIHRvICR7dFs0XX0uYCwKICAgICAgcmVmQmFzZTogJ3VuMjEnLAogICAgfSwKICAgIHsKICAgICAgY2F0OiAnYmFja2dyb3VuZCcsIGxhYmVsOiAnUHJvZmlsZSBCYWNrZ3JvdW5kcycsIGNvdW50OiA4MCwgcHJlZml4OiAnYmsnLCBpY29uOiAn4pakJywgY29tcGF0OiBbJ3Byb2ZpbGUnLCAnMmQnXSwKICAgICAgbm91bnM6IFsnR2FsbGVyeSBIYWxsJywgJ0FzdHJhbCBWYXVsdCcsICdNYXJibGUgQXRyaXVtJywgJ09ic2lkaWFuIEhvcml6b24nLCAnR2lsZGVkIFNhbmN0dW0nLCAnUHJpc20gQ2hhbWJlciddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjIxIGF0bW9zcGhlcmljIHByb2ZpbGUgYmFja2Ryb3AgZGVwaWN0aW5nIGEgJHtuLnRvTG93ZXJDYXNlKCl9IGJhdGhlZCBpbiAke3RbNF19LmAsCiAgICAgIHJlZkJhc2U6ICdiazIxJywKICAgIH0sCiAgICB7CiAgICAgIGNhdDogJ2JvYXJkX2xpZ2h0aW5nJywgbGFiZWw6ICdCb2FyZCBMaWdodGluZycsIGNvdW50OiA3MCwgcHJlZml4OiAnYmwnLCBpY29uOiAn4pi8JywgY29tcGF0OiBbJzJkJywgJzNkJ10sCiAgICAgIG5vdW5zOiBbJ0tleWxpZ2h0IFJpZycsICdNdXNldW0gU3BvdCcsICdXYXJtIEhhbG8nLCAnQ2hpYXJvc2N1cm8gQmVhbScsICdBdXJvcmEgUmltJywgJ0ltcGVyaWFsIFplbml0aCddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjIxIGR5bmFtaWMgYm9hcmQgbGlnaHRpbmcgcHJlc2V0IGRlbGl2ZXJpbmcgYSAke24udG9Mb3dlckNhc2UoKX0gY29sb3JlZCBpbiAke3RbNF19LmAsCiAgICAgIHJlZkJhc2U6ICdibDIxJywKICAgIH0sCiAgICB7CiAgICAgIGNhdDogJ3NvdW5kJywgbGFiZWw6ICdTb3VuZCBQYWNrcycsIGNvdW50OiA4MCwgcHJlZml4OiAnc2QnLCBpY29uOiAn4pmqJywgY29tcGF0OiBbJzJkJywgJzNkJywgJ2F1ZGlvJ10sCiAgICAgIG5vdW5zOiBbJ0NyeXN0YWwgQ2hpbWUnLCAnV2FsbnV0IEF0ZWxpZXInLCAnQnJhc3MgUmVzb25hbmNlJywgJ0ltcGVyaWFsIEdvbmcnLCAnU2lsayBBY291c3RpYycsICdIYXJtb25pYyBHbGFzcyddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjIxIHN5bnRoZXNpemVkIFdlYiBBdWRpbyBwYWNrIGZlYXR1cmluZyAke24udG9Mb3dlckNhc2UoKX0gdGltYnJlIGluc3BpcmVkIGJ5ICR7dFs0XX0uYCwKICAgICAgcmVmQmFzZTogJ3NkMjEnLAogICAgfSwKICAgIHsKICAgICAgY2F0OiAnY3Vyc29yX2Z4JywgbGFiZWw6ICdDaGVzcyBDdXJzb3IgRWZmZWN0cycsIGNvdW50OiA3MCwgcHJlZml4OiAnY3InLCBpY29uOiAn4pynJywgY29tcGF0OiBbJzJkJywgJzNkJ10sCiAgICAgIG5vdW5zOiBbJ1N0YXJkdXN0IFdha2UnLCAnR2lsZGVkIFNwYXJrJywgJ1ByaXNtIFRyYWlsJywgJ0FldGhlciBQdWxzZScsICdWZWx2ZXQgR2xvdyddLAogICAgICBkZXNjRm46ICh0LCBuKSA9PiBgVjIxIGludGVyYWN0aXZlIGN1cnNvciB0cmFpbCBlbWl0dGluZyBhICR7bi50b0xvd2VyQ2FzZSgpfSB0aW50ZWQgaW4gJHt0WzRdfS5gLAogICAgICByZWZCYXNlOiAnY3IyMScsCiAgICB9LAogICAgewogICAgICBjYXQ6ICd0b3VybmFtZW50X2RlY28nLCBsYWJlbDogJ1RvdXJuYW1lbnQgRGVjb3JhdGlvbnMnLCBjb3VudDogNzAsIHByZWZpeDogJ3RkJywgaWNvbjogJ/Cfj4UnLCBjb21wYXQ6IFsncHJvZmlsZScsICcyZCcsICczZCddLAogICAgICBub3VuczogWydDaGFtcGlvbnNoaXAgUGVkZXN0YWwnLCAnTGF1cmVsIEJhbm5lcicsICdUcm9waHkgQXJjaCcsICdHcmFuZCBTZWFsJywgJ0ltcGVyaWFsIFN0YW5kYXJkJ10sCiAgICAgIGRlc2NGbjogKHQsIG4pID0+IGBWMjEgdG91cm5hbWVudCBzaG93Y2FzZSBvcm5hbWVudCBmZWF0dXJpbmcgYSAke24udG9Mb3dlckNhc2UoKX0gc2N1bHB0ZWQgaW4gJHt0WzRdfS5gLAogICAgICByZWZCYXNlOiAndGQyMScsCiAgICB9LAogICAgewogICAgICBjYXQ6ICdzZWFzb25hbCcsIGxhYmVsOiAnU2Vhc29uYWwgQ29sbGVjdGlibGVzJywgY291bnQ6IDcwLCBwcmVmaXg6ICdzbicsIGljb246ICfinYQnLCBjb21wYXQ6IFsnMmQnLCAnM2QnLCAncHJvZmlsZSddLAogICAgICBub3VuczogWydTb2xzdGljZSBSZWxpYycsICdFcXVpbm94IEVtYmxlbScsICdBdXJvcmEgTGFudGVybicsICdIYXJ2ZXN0IENyZXN0JywgJ0Jsb29tIEFydGlmYWN0J10sCiAgICAgIGRlc2NGbjogKHQsIG4pID0+IGBWMjEgc2Vhc29uYWwgZWRpdGlvbiBjb2xsZWN0aWJsZSBwcmVzZW50aW5nIGEgJHtuLnRvTG93ZXJDYXNlKCl9IGZpbmlzaGVkIGluICR7dFs0XX0uYCwKICAgICAgcmVmQmFzZTogJ3NuMjEnLAogICAgfSwKICAgIHsKICAgICAgY2F0OiAndmlwX3JveWFsJywgbGFiZWw6ICdWSVAgUm95YWwgQ29sbGVjdGlvbicsIGNvdW50OiA5MCwgcHJlZml4OiAndnInLCBpY29uOiAn8J+RkScsIGNvbXBhdDogWycyZCcsICczZCcsICdwcm9maWxlJ10sCiAgICAgIG5vdW5zOiBbJ01vbmFyY2ggUmVnYWxpYScsICdJbXBlcmlhbCBTY2VwdGVyJywgJ0Nyb3duIFZhdWx0IFBpZWNlJywgJ0R5bmFzdHkgU2lnbmV0JywgJ1JveWFsIERpYWRlbScsICdTb3ZlcmVpZ24gUmVsaXF1YXJ5J10sCiAgICAgIGRlc2NGbjogKHQsIG4pID0+IGBWMjEgVklQLWV4Y2x1c2l2ZSAke24udG9Mb3dlckNhc2UoKX0gY3JhZnRlZCBpbiAke3RbNF19LiBTdHJpY3RseSByZXNlcnZlZCBmb3IgYWN0aXZlIFZJUCBtZW1iZXJzICh0b2tlbiBwdXJjaGFzZSByZXF1aXJlZCkuYCwKICAgICAgcmVmQmFzZTogJ3ZyMjEnLAogICAgICBmb3JjZVZpcDogdHJ1ZSwKICAgIH0sCiAgICB7CiAgICAgIGNhdDogJ3NwZWNpYWxfbGVnZW5kYXJ5JywgbGFiZWw6ICdTcGVjaWFsIExlZ2VuZGFyeSBDb2xsZWN0aW9uJywgY291bnQ6IDgwLCBwcmVmaXg6ICdzbCcsIGljb246ICfwn5KOJywgY29tcGF0OiBbJzJkJywgJzNkJywgJ3Byb2ZpbGUnXSwKICAgICAgbm91bnM6IFsnTXl0aGljIFJlbGljJywgJ1NvdmVyZWlnbiBBcnRpZmFjdCcsICdBc3RyYWwgTW9ub2xpdGgnLCAnSW1wZXJpYWwgUHJpc20nLCAnRXRlcm5hbCBDcm93bicsICdHZW5lc2lzIENyZXN0J10sCiAgICAgIGRlc2NGbjogKHQsIG4pID0+IGBWMjEgU3BlY2lhbCBMZWdlbmRhcnkgYXJ0aWZhY3QgZW1ib2R5aW5nIGEgJHtuLnRvTG93ZXJDYXNlKCl9IGZvcmdlZCBmcm9tICR7dFs0XX0uYCwKICAgICAgcmVmQmFzZTogJ3NsMjEnLAogICAgfSwKICBdOwoKICAvLyBSYXJpdHkgdGllcnMg4oCUIEVWRVJZIGl0ZW0gPj0gMSwxMDAgdG9rZW5zCiAgY29uc3QgVjIxX1JBUklUSUVTID0gWwogICAgeyBrZXk6ICdjb21tb24nLCAgICAgICAgd2VpZ2h0OiAxMCwgcHJpY2VSYW5nZTogWzExMDAsIDE3OTBdIH0sCiAgICB7IGtleTogJ3VuY29tbW9uJywgICAgICB3ZWlnaHQ6IDEyLCBwcmljZVJhbmdlOiBbMTgwMCwgMjk5MF0gfSwKICAgIHsga2V5OiAncmFyZScsICAgICAgICAgIHdlaWdodDogMTcsIHByaWNlUmFuZ2U6IFszMDAwLCA1NDkwXSB9LAogICAgeyBrZXk6ICdlcGljJywgICAgICAgICAgd2VpZ2h0OiAyMCwgcHJpY2VSYW5nZTogWzU1MDAsIDk5OTBdIH0sCiAgICB7IGtleTogJ2xlZ2VuZGFyeScsICAgICB3ZWlnaHQ6IDE4LCBwcmljZVJhbmdlOiBbMTAwMDAsIDE2OTkwXSB9LAogICAgeyBrZXk6ICdteXRoaWMnLCAgICAgICAgd2VpZ2h0OiAxMiwgcHJpY2VSYW5nZTogWzE3MDAwLCAyNTk5MF0gfSwKICAgIHsga2V5OiAnZXhjbHVzaXZlJywgICAgIHdlaWdodDogNywgIHByaWNlUmFuZ2U6IFsyNjAwMCwgMzI5OTBdIH0sCiAgICB7IGtleTogJ3JveWFsX2xpbWl0ZWQnLCB3ZWlnaHQ6IDQsICBwcmljZVJhbmdlOiBbMzMwMDAsIDU4MDAwXSB9LAogIF07CgogIGZ1bmN0aW9uIGhhc2gzMihzdHIpIHsKICAgIGxldCBoID0gMjE2NjEzNjI2MSA+Pj4gMDsKICAgIGZvciAobGV0IGkgPSAwOyBpIDwgc3RyLmxlbmd0aDsgaSsrKSB7CiAgICAgIGggXj0gc3RyLmNoYXJDb2RlQXQoaSk7CiAgICAgIGggPSBNYXRoLmltdWwoaCwgMTY3Nzc2MTkpID4+PiAwOwogICAgfQogICAgcmV0dXJuIGggPj4+IDA7CiAgfQoKICBmdW5jdGlvbiBwaWNrUmFyaXR5KGlkeCwgc3BlYykgewogICAgaWYgKHNwZWMuY2F0ID09PSAndmlwX3JveWFsJykgewogICAgICBjb25zdCBwb29sID0gWydsZWdlbmRhcnknLCAnbXl0aGljJywgJ2V4Y2x1c2l2ZScsICdyb3lhbF9saW1pdGVkJ107CiAgICAgIHJldHVybiBwb29sW2lkeCAlIHBvb2wubGVuZ3RoXTsKICAgIH0KICAgIGlmIChzcGVjLmNhdCA9PT0gJ3NwZWNpYWxfbGVnZW5kYXJ5JykgewogICAgICBjb25zdCBwb29sID0gWydteXRoaWMnLCAnZXhjbHVzaXZlJywgJ3JveWFsX2xpbWl0ZWQnLCAnbGVnZW5kYXJ5J107CiAgICAgIHJldHVybiBwb29sWyhpZHggKiAzKSAlIHBvb2wubGVuZ3RoXTsKICAgIH0KICAgIGNvbnN0IHRvdGFsID0gVjIxX1JBUklUSUVTLnJlZHVjZSgocywgcikgPT4gcyArIHIud2VpZ2h0LCAwKTsKICAgIGxldCBwaWNrID0gKGlkeCAqIDM3ICsgMTMpICUgdG90YWw7CiAgICBmb3IgKGNvbnN0IHIgb2YgVjIxX1JBUklUSUVTKSB7CiAgICAgIGlmIChwaWNrIDwgci53ZWlnaHQpIHJldHVybiByLmtleTsKICAgICAgcGljayAtPSByLndlaWdodDsKICAgIH0KICAgIHJldHVybiAncmFyZSc7CiAgfQoKICBmdW5jdGlvbiBjb21wdXRlUHJpY2UocmFyaXR5S2V5LCBzZWVkLCBtdWx0KSB7CiAgICBjb25zdCByID0gVjIxX1JBUklUSUVTLmZpbmQoeCA9PiB4LmtleSA9PT0gcmFyaXR5S2V5KSB8fCBWMjFfUkFSSVRJRVNbMl07CiAgICBjb25zdCBbbG8sIGhpXSA9IHIucHJpY2VSYW5nZTsKICAgIGNvbnN0IGZyYWMgPSAoc2VlZCAlIDEwMDApIC8gMTAwMDsKICAgIGNvbnN0IHJhdyA9IChsbyArIChoaSAtIGxvKSAqIGZyYWMpICogKG11bHQgfHwgMSk7CiAgICBjb25zdCByb3VuZGVkID0gTWF0aC5yb3VuZChyYXcgLyAxMCkgKiAxMDsKICAgIHJldHVybiBNYXRoLm1heChsbywgTWF0aC5taW4oaGksIE1hdGgubWF4KDExMDAsIHJvdW5kZWQpKSk7CiAgfQoKICBmdW5jdGlvbiBidWlsZFYyMUNhdGFsb2coKSB7CiAgICBjb25zdCBpdGVtcyA9IFtdOwogICAgY29uc3QgdXNlZE5hbWVzID0gbmV3IFNldCgpOwogICAgY29uc3QgdmlwVGFyZ2V0ID0gMTAwMDsKICAgIGxldCB2aXBDb3VudCA9IDA7CgogICAgLy8gUHJlLWFzc2lnbiBhbGwgdmlwX3JveWFsIGl0ZW1zIGFzIHByb09ubHkgPSB0cnVlCiAgICBjb25zdCBmb3JjZWRWaXBDb3VudCA9IFYyMV9DQVRFR09SWV9TUEVDUy5maWx0ZXIocyA9PiBzLmZvcmNlVmlwKS5yZWR1Y2UoKGEsIGIpID0+IGEgKyBiLmNvdW50LCAwKTsKICAgIGNvbnN0IHJlbWFpbmluZ1RvdGFsID0gMjAwMCAtIGZvcmNlZFZpcENvdW50OwogICAgY29uc3QgcmVtYWluaW5nVmlwTmVlZGVkID0gdmlwVGFyZ2V0IC0gZm9yY2VkVmlwQ291bnQ7CgogICAgbGV0IG5vbkZvcmNlZElkeCA9IDA7CiAgICBsZXQgZ2xvYmFsSWR4ID0gMDsKCiAgICBmb3IgKGNvbnN0IHNwZWMgb2YgVjIxX0NBVEVHT1JZX1NQRUNTKSB7CiAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgc3BlYy5jb3VudDsgaSsrKSB7CiAgICAgICAgZ2xvYmFsSWR4Kys7CiAgICAgICAgY29uc3Qgc2VxID0gU3RyaW5nKGkgKyAxKS5wYWRTdGFydCgzLCAnMCcpOwogICAgICAgIGNvbnN0IGlkID0gYGN2MjFfJHtzcGVjLnByZWZpeH1fJHtzZXF9YDsKICAgICAgICBjb25zdCB0aGVtZUlkeCA9IChpICogNSArIGdsb2JhbElkeCAqIDMpICUgVjIxX1RIRU1FUy5sZW5ndGg7CiAgICAgICAgY29uc3QgdGhlbWUgPSBWMjFfVEhFTUVTW3RoZW1lSWR4XTsKICAgICAgICBjb25zdCBub3VuSWR4ID0gKGkgKyBNYXRoLmZsb29yKGdsb2JhbElkeCAvIDcpKSAlIHNwZWMubm91bnMubGVuZ3RoOwogICAgICAgIGNvbnN0IG5vdW4gPSBzcGVjLm5vdW5zW25vdW5JZHhdOwogICAgICAgIGNvbnN0IHRoZW1lU2x1ZyA9IHRoZW1lWzBdLnRvTG93ZXJDYXNlKCkucmVwbGFjZSgvW15hLXowLTldKy9nLCAnXycpOwogICAgICAgIGNvbnN0IHJlZiA9IGAke3NwZWMucmVmQmFzZX1fJHt0aGVtZVNsdWd9XyR7c2VxfWA7CgogICAgICAgIGxldCBuYW1lID0gYCR7dGhlbWVbMF19ICR7bm91bn1gOwogICAgICAgIGlmICh1c2VkTmFtZXMuaGFzKG5hbWUpKSB7CiAgICAgICAgICBuYW1lID0gYCR7dGhlbWVbMF19ICR7bm91bn0gRWRpdGlvbiAke3NlcX1gOwogICAgICAgIH0KICAgICAgICBpZiAodXNlZE5hbWVzLmhhcyhuYW1lKSkgewogICAgICAgICAgbmFtZSA9IGAke3RoZW1lWzBdfSAke25vdW59IFYyMS0ke3NlcX1gOwogICAgICAgIH0KICAgICAgICB1c2VkTmFtZXMuYWRkKG5hbWUpOwoKICAgICAgICBjb25zdCBzZWVkID0gaGFzaDMyKGlkICsgJ3wnICsgbmFtZSk7CiAgICAgICAgY29uc3QgcmFyaXR5ID0gcGlja1Jhcml0eShnbG9iYWxJZHggKyBpLCBzcGVjKTsKICAgICAgICBjb25zdCBwcmljZSA9IGNvbXB1dGVQcmljZShyYXJpdHksIHNlZWQsIHRoZW1lWzVdKTsKCiAgICAgICAgbGV0IHByb09ubHkgPSBmYWxzZTsKICAgICAgICBpZiAoc3BlYy5mb3JjZVZpcCkgewogICAgICAgICAgcHJvT25seSA9IHRydWU7CiAgICAgICAgICB2aXBDb3VudCsrOwogICAgICAgIH0gZWxzZSB7CiAgICAgICAgICAvLyBFeGFjdCBkZXRlcm1pbmlzdGljIGRpc3RyaWJ1dGlvbiB0byBoaXQgRVhBQ1RMWSAxLDAwMCBWSVAgaXRlbXMKICAgICAgICAgIGNvbnN0IHByZXZCdWNrZXQgPSBNYXRoLmZsb29yKChub25Gb3JjZWRJZHggKiByZW1haW5pbmdWaXBOZWVkZWQpIC8gcmVtYWluaW5nVG90YWwpOwogICAgICAgICAgY29uc3QgbmV4dEJ1Y2tldCA9IE1hdGguZmxvb3IoKChub25Gb3JjZWRJZHggKyAxKSAqIHJlbWFpbmluZ1ZpcE5lZWRlZCkgLyByZW1haW5pbmdUb3RhbCk7CiAgICAgICAgICBpZiAobmV4dEJ1Y2tldCA+IHByZXZCdWNrZXQgJiYgdmlwQ291bnQgPCB2aXBUYXJnZXQpIHsKICAgICAgICAgICAgcHJvT25seSA9IHRydWU7CiAgICAgICAgICAgIHZpcENvdW50Kys7CiAgICAgICAgICB9CiAgICAgICAgICBub25Gb3JjZWRJZHgrKzsKICAgICAgICB9CgogICAgICAgIGNvbnN0IHBhdHRlcm4gPSBWMjFfUEFUVEVSTlNbKHNlZWQgPj4+IDMpICUgVjIxX1BBVFRFUk5TLmxlbmd0aF07CiAgICAgICAgY29uc3QgbWF0ZXJpYWwgPSBWMjFfTUFURVJJQUxTWyhzZWVkID4+PiA3KSAlIFYyMV9NQVRFUklBTFMubGVuZ3RoXTsKICAgICAgICBjb25zdCBsaWdodGluZyA9IFYyMV9MSUdIVElOR1NbKHNlZWQgPj4+IDExKSAlIFYyMV9MSUdIVElOR1MubGVuZ3RoXTsKICAgICAgICBjb25zdCBjb2xsZWN0aW9uID0gcmFyaXR5ID09PSAncm95YWxfbGltaXRlZCcKICAgICAgICAgID8gJ1JveWFsIExpbWl0ZWQgVjIxJwogICAgICAgICAgOiBWMjFfQ09MTEVDVElPTlNbKHNlZWQgPj4+IDE1KSAlIChWMjFfQ09MTEVDVElPTlMubGVuZ3RoIC0gMSldOwoKICAgICAgICBjb25zdCBwYWwgPSB7CiAgICAgICAgICBwcmltYXJ5OiB0aGVtZVsxXSwKICAgICAgICAgIHNlY29uZGFyeTogdGhlbWVbMl0sCiAgICAgICAgICBiZzogdGhlbWVbM10sCiAgICAgICAgfTsKCiAgICAgICAgY29uc3QgY29uZmlnID0gewogICAgICAgICAgcHJpbWFyeTogcGFsLnByaW1hcnksCiAgICAgICAgICBzZWNvbmRhcnk6IHBhbC5zZWNvbmRhcnksCiAgICAgICAgICBiZzogcGFsLmJnLAogICAgICAgICAgYWNjZW50OiBwYWwucHJpbWFyeSwKICAgICAgICAgIGZpbmlzaDogdGhlbWVbNF0sCiAgICAgICAgICB2YXJpYW50SWR4OiAyMDAgKyAoc2VlZCAlIDgwMCksCiAgICAgICAgICByZWZsZWN0aW9uQW5nbGU6IChzZWVkICUgNjApIC0gMzAsCiAgICAgICAgICBnbG93U3RyZW5ndGg6ICsoMC4zNSArICgoc2VlZCAlIDUwKSAvIDEwMCkpLnRvRml4ZWQoMiksCiAgICAgICAgfTsKCiAgICAgICAgaWYgKHNwZWMuY2F0ID09PSAnYm9hcmQnKSB7CiAgICAgICAgICBjb25maWcubGlnaHQgPSBwYWwucHJpbWFyeTsKICAgICAgICAgIGNvbmZpZy5kYXJrID0gcGFsLnNlY29uZGFyeTsKICAgICAgICAgIGNvbmZpZy5ib3JkZXIgPSBwYWwuYmc7CiAgICAgICAgICBjb25maWcuY29vcmQgPSBwYWwucHJpbWFyeTsKICAgICAgICB9IGVsc2UgaWYgKHNwZWMuY2F0ID09PSAncGllY2VzJykgewogICAgICAgICAgY29uZmlnLndoaXRlRmlsbCA9IHBhbC5wcmltYXJ5OwogICAgICAgICAgY29uZmlnLmJsYWNrRmlsbCA9IHBhbC5zZWNvbmRhcnk7CiAgICAgICAgICBjb25maWcub3V0bGluZSA9IHBhbC5iZzsKICAgICAgICAgIGNvbmZpZy5zcGVjdWxhciA9ICcjZmZmZmZmJzsKICAgICAgICB9IGVsc2UgaWYgKHNwZWMuY2F0ID09PSAnc291bmQnKSB7CiAgICAgICAgICBjb25zdCB3YXZlcyA9IFsnc2luZScsICd0cmlhbmdsZScsICdzcXVhcmUnLCAnc2F3dG9vdGgnXTsKICAgICAgICAgIGNvbmZpZy53YXZlID0gd2F2ZXNbc2VlZCAlIHdhdmVzLmxlbmd0aF07CiAgICAgICAgICBjb25maWcubW92ZUYgPSAxODAgKyAoc2VlZCAlIDI2MCk7CiAgICAgICAgICBjb25maWcubGFuZEYgPSAxMjAgKyAoc2VlZCAlIDE4MCk7CiAgICAgICAgICBjb25maWcuY2FwRiA9IDk1ICsgKHNlZWQgJSAxNDApOwogICAgICAgICAgY29uZmlnLmNoZWNrRiA9IDQ0MCArIChzZWVkICUgMzIwKTsKICAgICAgICAgIGNvbmZpZy52aWN0b3J5RiA9IDQ5MyArIChzZWVkICUgMzYwKTsKICAgICAgICAgIGNvbmZpZy5uRnJlcSA9IDkwMCArIChzZWVkICUgMTgwMCk7CiAgICAgICAgICBjb25maWcucGl0Y2ggPSArKDAuODIgKyAoKHNlZWQgJSA0NSkgLyAxMDApKS50b0ZpeGVkKDIpOwogICAgICAgIH0gZWxzZSBpZiAoc3BlYy5jYXQgPT09ICdjdXJzb3JfZngnKSB7CiAgICAgICAgICBjb25maWcuYzEgPSBwYWwucHJpbWFyeTsKICAgICAgICAgIGNvbmZpZy5jMiA9IHBhbC5zZWNvbmRhcnk7CiAgICAgICAgICBjb25maWcuZ2x5cGhzID0gWyfil4YnLCAn4pymJywgJ+KXhycsICfinKcnXTsKICAgICAgICB9IGVsc2UgaWYgKHNwZWMuY2F0ID09PSAnYW5pbScgfHwgc3BlYy5jYXQgPT09ICdjYXB0dXJlX2Z4JyB8fCBzcGVjLmNhdCA9PT0gJ2NoZWNrX2Z4JyB8fCBzcGVjLmNhdCA9PT0gJ2NoZWNrbWF0ZV9meCcgfHwgc3BlYy5jYXQgPT09ICd2aWN0b3J5X2Z4JyB8fCBzcGVjLmNhdCA9PT0gJ2RlZmVhdF9meCcpIHsKICAgICAgICAgIGNvbmZpZy5kdXJhdGlvbk1zID0gMzIwICsgKHNlZWQgJSAzODApOwogICAgICAgICAgY29uZmlnLnBhcnRpY2xlcyA9IDEyICsgKHNlZWQgJSAyOCk7CiAgICAgICAgICBjb25maWcuZWFzaW5nID0gKHNlZWQgJSAyID09PSAwKSA/ICdjdWJpYy1iZXppZXIoMC4yMiwgMSwgMC4zNiwgMSknIDogJ2N1YmljLWJlemllcigwLjE2LCAxLCAwLjMsIDEpJzsKICAgICAgICB9IGVsc2UgaWYgKHNwZWMuY2F0ID09PSAnYm9hcmRfbGlnaHRpbmcnKSB7CiAgICAgICAgICBjb25maWcuaW50ZW5zaXR5ID0gKygwLjYgKyAoKHNlZWQgJSA1NSkgLyAxMDApKS50b0ZpeGVkKDIpOwogICAgICAgICAgY29uZmlnLmFuZ2xlRGVnID0gKHNlZWQgJSAzNjApOwogICAgICAgICAgY29uZmlnLnRlbXBlcmF0dXJlID0gMjcwMCArIChzZWVkICUgNDgwMCk7CiAgICAgICAgfQoKICAgICAgICBpdGVtcy5wdXNoKHsKICAgICAgICAgIGlkLAogICAgICAgICAgY2F0OiBzcGVjLmNhdCwKICAgICAgICAgIGNhdExhYmVsOiBzcGVjLmxhYmVsLAogICAgICAgICAgcmVmLAogICAgICAgICAgbmFtZSwKICAgICAgICAgIGRlc2M6IHNwZWMuZGVzY0ZuKHRoZW1lLCBub3VuKSwKICAgICAgICAgIHJhcml0eSwKICAgICAgICAgIHByaWNlLAogICAgICAgICAgcHJvT25seSwKICAgICAgICAgIGZlYXR1cmVkOiAocmFyaXR5ID09PSAncm95YWxfbGltaXRlZCcgfHwgcmFyaXR5ID09PSAnZXhjbHVzaXZlJyB8fCAoaSAlIDE5ID09PSAwKSksCiAgICAgICAgICBpc05ldzogdHJ1ZSwKICAgICAgICAgIGNvbGxlY3Rpb24sCiAgICAgICAgICBlZGl0aW9uOiAnVjIxJywKICAgICAgICAgIGljb246IHNwZWMuaWNvbiwKICAgICAgICAgIHNlYXNvbjogc3BlYy5jYXQgPT09ICdzZWFzb25hbCcgPyBbJ1dpbnRlciBTb2xzdGljZScsICdTcHJpbmcgRXF1aW5veCcsICdTdW1tZXIgWmVuaXRoJywgJ0F1dHVtbiBIYXJ2ZXN0J11baSAlIDRdIDogbnVsbCwKICAgICAgICAgIGNvbXBhdDogc3BlYy5jb21wYXQuc2xpY2UoKSwKICAgICAgICAgIHBhbGV0dGU6IHBhbCwKICAgICAgICAgIGFydHdvcms6IHsKICAgICAgICAgICAgcGF0dGVybiwKICAgICAgICAgICAgbWF0ZXJpYWwsCiAgICAgICAgICAgIGxpZ2h0aW5nLAogICAgICAgICAgICBmaW5pc2g6IHRoZW1lWzRdLAogICAgICAgICAgICB2YXJpYW50OiAoc2VlZCAlIDEyKSArIDEsCiAgICAgICAgICAgIHNlZWQsCiAgICAgICAgICAgIGRlcHRoTGF5ZXJzOiA0ICsgKHNlZWQgJSAzKSwKICAgICAgICAgICAgcmVmbGVjdGlvbkFuZ2xlOiBjb25maWcucmVmbGVjdGlvbkFuZ2xlLAogICAgICAgICAgICBwcmVzZW50YXRpb246ICdsYXllcmVkLXN2Zy0zZC1zdGFnZScsCiAgICAgICAgICB9LAogICAgICAgICAgY29uZmlnLAogICAgICAgICAgYWRkZWRBdDogJzIwMjctMDItMDEnLAogICAgICAgICAgY3YxODogZmFsc2UsCiAgICAgICAgICBjdjE5OiBmYWxzZSwKICAgICAgICAgIGN2MjE6IHRydWUsCiAgICAgICAgfSk7CiAgICAgIH0KICAgIH0KCiAgICByZXR1cm4gaXRlbXM7CiAgfQoKICBjb25zdCBFWFBBTlNJT05fMjAwMCA9IGJ1aWxkVjIxQ2F0YWxvZygpOwoKICBmdW5jdGlvbiByZWdpc3RlclYyMVRoZW1lc0ludG9HYW1lKCkgewogICAgY29uc3QgYnQgPSBnbG9iYWwuQk9BUkRfVEhFTUVTOwogICAgY29uc3QgcHMgPSBnbG9iYWwuUElFQ0VfU1RZTEVTOwogICAgY29uc3QgZXYgPSBnbG9iYWwuRU5WXzNEOwogICAgY29uc3QgbXYgPSBnbG9iYWwuTU9WRV9BTklNX1RIRU1FUzsKICAgIGNvbnN0IHNwID0gZ2xvYmFsLlNPVU5EX1BBQ0tTOwogICAgY29uc3QgbnAgPSBnbG9iYWwuTkFNRVBMQVRFUzsKICAgIGNvbnN0IGJkID0gZ2xvYmFsLkJBREdFU19ERUY7CiAgICBjb25zdCBmeCA9IGdsb2JhbC5DTElDS19GWF9USEVNRVM7CgogICAgZm9yIChjb25zdCBpdCBvZiBFWFBBTlNJT05fMjAwMCkgewogICAgICBjb25zdCBwYWwgPSBpdC5wYWxldHRlIHx8IHt9OwogICAgICBjb25zdCBjZmcgPSBpdC5jb25maWcgfHwge307CiAgICAgIGlmIChpdC5jYXQgPT09ICdib2FyZCcgJiYgYnQgJiYgIWJ0W2l0LnJlZl0pIHsKICAgICAgICBidFtpdC5yZWZdID0gewogICAgICAgICAgbmFtZTogaXQubmFtZSwKICAgICAgICAgIGxpZ2h0OiBjZmcubGlnaHQgfHwgcGFsLnByaW1hcnksCiAgICAgICAgICBkYXJrOiBjZmcuZGFyayB8fCBwYWwuc2Vjb25kYXJ5LAogICAgICAgICAgYm9yZGVyOiBjZmcuYm9yZGVyIHx8IHBhbC5iZywKICAgICAgICAgIGNvb3JkOiBjZmcuY29vcmQgfHwgcGFsLnByaW1hcnksCiAgICAgICAgICBkZXNjOiBpdC5kZXNjLAogICAgICAgICAgcHJvT25seTogQm9vbGVhbihpdC5wcm9Pbmx5KSwKICAgICAgICAgIGl0ZW1JZDogaXQuaWQsCiAgICAgICAgICBlZGl0aW9uOiAnVjIxJywKICAgICAgICB9OwogICAgICB9IGVsc2UgaWYgKGl0LmNhdCA9PT0gJ3BpZWNlcycgJiYgcHMgJiYgIXBzW2l0LnJlZl0pIHsKICAgICAgICBwc1tpdC5yZWZdID0gewogICAgICAgICAgbmFtZTogaXQubmFtZSwKICAgICAgICAgIHc6IGNmZy53aGl0ZUZpbGwgfHwgcGFsLnByaW1hcnksCiAgICAgICAgICBiOiBjZmcuYmxhY2tGaWxsIHx8IHBhbC5zZWNvbmRhcnksCiAgICAgICAgICBvdXRsaW5lOiBjZmcub3V0bGluZSB8fCBwYWwuYmcsCiAgICAgICAgICBkZXNjOiBpdC5kZXNjLAogICAgICAgICAgcHJvT25seTogQm9vbGVhbihpdC5wcm9Pbmx5KSwKICAgICAgICAgIGl0ZW1JZDogaXQuaWQsCiAgICAgICAgICBlZGl0aW9uOiAnVjIxJywKICAgICAgICB9OwogICAgICB9IGVsc2UgaWYgKGl0LmNhdCA9PT0gJ2VudjNkJyAmJiBldiAmJiAhZXZbaXQucmVmXSkgewogICAgICAgIGV2W2l0LnJlZl0gPSB7CiAgICAgICAgICBuYW1lOiBpdC5uYW1lLAogICAgICAgICAgYmc6IHBhbC5iZywKICAgICAgICAgIGFjY2VudDogcGFsLnByaW1hcnksCiAgICAgICAgICBmb2c6IHBhbC5zZWNvbmRhcnksCiAgICAgICAgICBkZXNjOiBpdC5kZXNjLAogICAgICAgICAgcHJvT25seTogQm9vbGVhbihpdC5wcm9Pbmx5KSwKICAgICAgICAgIGl0ZW1JZDogaXQuaWQsCiAgICAgICAgICBlZGl0aW9uOiAnVjIxJywKICAgICAgICB9OwogICAgICB9IGVsc2UgaWYgKGl0LmNhdCA9PT0gJ2FuaW0nICYmIG12ICYmICFtdltpdC5yZWZdKSB7CiAgICAgICAgbXZbaXQucmVmXSA9IHsKICAgICAgICAgIG5hbWU6IGl0Lm5hbWUsCiAgICAgICAgICBjb2xvcjogcGFsLnByaW1hcnksCiAgICAgICAgICBzZWNvbmRhcnk6IHBhbC5zZWNvbmRhcnksCiAgICAgICAgICBkdXJhdGlvbjogY2ZnLmR1cmF0aW9uTXMgfHwgNDIwLAogICAgICAgICAgZGVzYzogaXQuZGVzYywKICAgICAgICAgIHByb09ubHk6IEJvb2xlYW4oaXQucHJvT25seSksCiAgICAgICAgICBpdGVtSWQ6IGl0LmlkLAogICAgICAgICAgZWRpdGlvbjogJ1YyMScsCiAgICAgICAgfTsKICAgICAgfSBlbHNlIGlmIChpdC5jYXQgPT09ICdzb3VuZCcgJiYgc3AgJiYgIXNwW2l0LnJlZl0pIHsKICAgICAgICBzcFtpdC5yZWZdID0gewogICAgICAgICAgbmFtZTogaXQubmFtZSwKICAgICAgICAgIHdhdmU6IGNmZy53YXZlIHx8ICd0cmlhbmdsZScsCiAgICAgICAgICBtb3ZlRjogY2ZnLm1vdmVGIHx8IDIyMCwKICAgICAgICAgIGxhbmRGOiBjZmcubGFuZEYgfHwgMTYwLAogICAgICAgICAgY2FwRjogY2ZnLmNhcEYgfHwgMTMwLAogICAgICAgICAgY2hlY2tGOiBjZmcuY2hlY2tGIHx8IDU4NywKICAgICAgICAgIHZpY3RvcnlGOiBjZmcudmljdG9yeUYgfHwgNTIzLAogICAgICAgICAgbkZyZXE6IGNmZy5uRnJlcSB8fCAxMjAwLAogICAgICAgICAgcGl0Y2g6IGNmZy5waXRjaCB8fCAxLjAsCiAgICAgICAgICBkZXNjOiBpdC5kZXNjLAogICAgICAgICAgcHJvT25seTogQm9vbGVhbihpdC5wcm9Pbmx5KSwKICAgICAgICAgIGl0ZW1JZDogaXQuaWQsCiAgICAgICAgICBlZGl0aW9uOiAnVjIxJywKICAgICAgICB9OwogICAgICB9IGVsc2UgaWYgKGl0LmNhdCA9PT0gJ25hbWVwbGF0ZScgJiYgbnAgJiYgIW5wW2l0LnJlZl0pIHsKICAgICAgICBucFtpdC5yZWZdID0gewogICAgICAgICAgbmFtZTogaXQubmFtZSwKICAgICAgICAgIGNsczogJ2N2MjEtbmFtZXBsYXRlLWR5bmFtaWMnLAogICAgICAgICAgcGFsZXR0ZTogcGFsLAogICAgICAgICAgcHJvT25seTogQm9vbGVhbihpdC5wcm9Pbmx5KSwKICAgICAgICAgIGl0ZW1JZDogaXQuaWQsCiAgICAgICAgICBlZGl0aW9uOiAnVjIxJywKICAgICAgICB9OwogICAgICB9IGVsc2UgaWYgKGl0LmNhdCA9PT0gJ2JhZGdlJyAmJiBiZCAmJiAhYmRbaXQucmVmXSkgewogICAgICAgIGJkW2l0LnJlZl0gPSB7CiAgICAgICAgICBuYW1lOiBpdC5uYW1lLAogICAgICAgICAgaWNvbjogaXQuaWNvbiB8fCAn4peGJywKICAgICAgICAgIGNvbG9yOiBwYWwucHJpbWFyeSwKICAgICAgICAgIHByb09ubHk6IEJvb2xlYW4oaXQucHJvT25seSksCiAgICAgICAgICBpdGVtSWQ6IGl0LmlkLAogICAgICAgICAgZWRpdGlvbjogJ1YyMScsCiAgICAgICAgfTsKICAgICAgfSBlbHNlIGlmIChpdC5jYXQgPT09ICdjdXJzb3JfZngnICYmIGZ4ICYmICFmeFtpdC5yZWZdKSB7CiAgICAgICAgZnhbaXQucmVmXSA9IHsKICAgICAgICAgIG5hbWU6IGl0Lm5hbWUsCiAgICAgICAgICBwcm9Pbmx5OiBCb29sZWFuKGl0LnByb09ubHkpLAogICAgICAgICAgYzE6IGNmZy5jMSB8fCBwYWwucHJpbWFyeSwKICAgICAgICAgIGMyOiBjZmcuYzIgfHwgcGFsLnNlY29uZGFyeSwKICAgICAgICAgIGdseXBoczogY2ZnLmdseXBocyB8fCBbJ+KXhicsICfinKYnXSwKICAgICAgICAgIGdyYWQ6IGByYWRpYWwtZ3JhZGllbnQoY2lyY2xlIGF0IDUwJSA0NSUsICR7cGFsLnByaW1hcnl9NDQsICR7cGFsLmJnfSA3NCUpYCwKICAgICAgICAgIGl0ZW1JZDogaXQuaWQsCiAgICAgICAgICBlZGl0aW9uOiAnVjIxJywKICAgICAgICB9OwogICAgICB9CiAgICB9CiAgfQoKICBmdW5jdGlvbiBtZXJnZVYyMUludG9TaG9wSXRlbXMoKSB7CiAgICBpZiAoIUFycmF5LmlzQXJyYXkoZ2xvYmFsLlNIT1BfSVRFTVMpKSB7CiAgICAgIGdsb2JhbC5TSE9QX0lURU1TID0gW107CiAgICB9CiAgICBjb25zdCBleGlzdGluZyA9IG5ldyBTZXQoZ2xvYmFsLlNIT1BfSVRFTVMubWFwKHggPT4geCAmJiB4LmlkKS5maWx0ZXIoQm9vbGVhbikpOwogICAgZm9yIChjb25zdCBpdCBvZiBFWFBBTlNJT05fMjAwMCkgewogICAgICBpZiAoIWV4aXN0aW5nLmhhcyhpdC5pZCkpIHsKICAgICAgICBnbG9iYWwuU0hPUF9JVEVNUy5wdXNoKGl0KTsKICAgICAgICBleGlzdGluZy5hZGQoaXQuaWQpOwogICAgICB9CiAgICB9CiAgICBnbG9iYWwuQ1ZfQ0FUQUxPR180MDgwID0gZ2xvYmFsLlNIT1BfSVRFTVM7CiAgfQoKICAvLyBXcmFwIGV4aXN0aW5nIGN2UmVnaXN0ZXJTaG9wVGhlbWVzIHNvIFYxOCArIFYxOSArIFYyMSBhbGwgcmVnaXN0ZXIgc2FmZWx5CiAgY29uc3QgcHJldlJlZ2lzdGVyID0gZ2xvYmFsLmN2UmVnaXN0ZXJTaG9wVGhlbWVzOwogIGdsb2JhbC5jdlJlZ2lzdGVyU2hvcFRoZW1lcyA9IGZ1bmN0aW9uICgpIHsKICAgIGlmICh0eXBlb2YgcHJldlJlZ2lzdGVyID09PSAnZnVuY3Rpb24nKSBwcmV2UmVnaXN0ZXIoKTsKICAgIHJlZ2lzdGVyVjIxVGhlbWVzSW50b0dhbWUoKTsKICB9OwoKICAvLyBVcGRhdGUgY2F0ZWdvcnkgY291bnRzIGNsZWFubHkgdG8gcmVmbGVjdCBjb21iaW5lZCA0LDA4MCBjYXRhbG9nCiAgaWYgKEFycmF5LmlzQXJyYXkoZ2xvYmFsLkNWX1NIT1BfQ0FURUdPUklFUykpIHsKICAgIGNvbnN0IGFkZE1hcCA9IHt9OwogICAgZm9yIChjb25zdCBzIG9mIFYyMV9DQVRFR09SWV9TUEVDUykgYWRkTWFwW3MuY2F0XSA9IHMuY291bnQ7CiAgICBnbG9iYWwuQ1ZfU0hPUF9DQVRFR09SSUVTID0gZ2xvYmFsLkNWX1NIT1BfQ0FURUdPUklFUy5tYXAoYyA9PiBPYmplY3QuYXNzaWduKHt9LCBjLCB7CiAgICAgIGNvdW50OiAoYy5jb3VudCB8fCAwKSArIChhZGRNYXBbYy5jYXRdIHx8IDApLAogICAgfSkpOwogIH0KCiAgZ2xvYmFsLkNWX0VYUEFOU0lPTl9WMjEgPSBFWFBBTlNJT05fMjAwMDsKICBnbG9iYWwuQ1ZfQ09MTEVDVElPTlNfVjIxID0gVjIxX0NPTExFQ1RJT05TOwogIGdsb2JhbC5DVl9SQVJJVFlfUFJJQ0lOR19WMjEgPSBWMjFfUkFSSVRJRVMubWFwKHIgPT4gKHsga2V5OiByLmtleSwgbWluOiByLnByaWNlUmFuZ2VbMF0sIG1heDogci5wcmljZVJhbmdlWzFdIH0pKTsKICBnbG9iYWwuY3ZSZWdpc3RlclYyMVRoZW1lcyA9IHJlZ2lzdGVyVjIxVGhlbWVzSW50b0dhbWU7CiAgZ2xvYmFsLmN2TWVyZ2VWMjFDYXRhbG9nID0gbWVyZ2VWMjFJbnRvU2hvcEl0ZW1zOwoKICBtZXJnZVYyMUludG9TaG9wSXRlbXMoKTsKICByZWdpc3RlclYyMVRoZW1lc0ludG9HYW1lKCk7CgogIGlmICh0eXBlb2YgbW9kdWxlICE9PSAndW5kZWZpbmVkJyAmJiBtb2R1bGUuZXhwb3J0cykgewogICAgbW9kdWxlLmV4cG9ydHMgPSB7CiAgICAgIGV4cGFuc2lvbjogRVhQQU5TSU9OXzIwMDAsCiAgICAgIGNvbGxlY3Rpb25zOiBWMjFfQ09MTEVDVElPTlMsCiAgICAgIHJhcml0aWVzOiBnbG9iYWwuQ1ZfUkFSSVRZX1BSSUNJTkdfVjIxLAogICAgICBjYXRlZ29yaWVzOiBWMjFfQ0FURUdPUllfU1BFQ1MsCiAgICB9OwogIH0KfSkodHlwZW9mIHdpbmRvdyAhPT0gJ3VuZGVmaW5lZCcgPyB3aW5kb3cgOiBnbG9iYWxUaGlzKTsK',
      'cv-shop-catalog-v25-16000.js': 'LyogPT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PQogKiBDSEVTU1ZFUlNFIFYyNSDigJQgMTYsMDAwIFJPWUFMIE1ZVEhJQ0FMIFNIT1AgQ0FUQUxPRyBFWFBBTlNJT04KICogLSBTdHJpY3RseSBBRERJVElWRTogcHJlc2VydmVzIEFMTCAxLDA4MCBWMTggKyAxLDAwMCBWMTkgKyAyLDAwMCBWMjEgaXRlbXMKICogLSBVcGdyYWRlcyBhbGwgNCwwODAgZXhpc3RpbmcgaXRlbXMgaW4gcGxhY2U6CiAqICAgICDigKIgTWluaW11bSBwcmljZSBmbG9vciBlbmZvcmNlZDogNSwwMDAgdG9rZW5zIChubyBmcmVlIC8gPCA1LDAwMCBpdGVtcykKICogICAgIOKAoiBGb3VyIG1hbmRhdG9yeSBjbGFzc2lmaWNhdGlvbnMgb24gRVZFUlkgaXRlbToKICogICAgICAgWydST1lBTCcsICdMSU1JVEVEJywgJ0xJTUlURUQgRURJVElPTicsICdNWVRISUNBTCddCiAqICAgICDigKIgUmljaCBhbmltYXRpb24sIHNlYXNvbmFsICYgYWNjZXNzb3J5IG1ldGFkYXRhIG9uIGV2ZXJ5IGl0ZW0KICogLSBHZW5lcmF0ZXMgRVhBQ1RMWSAxMSw5MjAgYnJhbmQtbmV3IHVuaXF1ZSBpdGVtcyAoY3YyNV8qKQogKiAtIENvbWJpbmVkIHRvdGFsOiBFWEFDVExZIDE2LDAwMCB1bmlxdWUgaXRlbXMKICogLSBJbmNsdWRlcyBkZWRpY2F0ZWQgYHBpZWNlX2FjY2Vzc29yeWAgY2F0ZWdvcnkgKDEsNTAwIGl0ZW1zIGFjcm9zcyBhbGwKICogICAxNSBhbmltYXRlZCAzRC8yRCBjaGVzcyBwaWVjZSBhY2Nlc3NvcnkgYXJjaGV0eXBlcykKICogLSBEZXRlcm1pbmlzdGljIGNvbXBhY3QgZ2VuZXJhdG9yOiBpbnN0YW50IHN0YXJ0dXAgKDwgMTIwbXMpIG9uIGRlc2t0b3AgJiBtb2JpbGUKICogPT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PSAqLwooZnVuY3Rpb24gKGdsb2JhbCkgewogICd1c2Ugc3RyaWN0JzsKCiAgY29uc3QgTUlOX1BSSUNFID0gNTAwMDsKICBjb25zdCBUQVJHRVRfVE9UQUwgPSAxNjAwMDsKICBjb25zdCBSRVFVSVJFRF9DTEFTU0lGSUNBVElPTlMgPSBbJ1JPWUFMJywgJ0xJTUlURUQnLCAnTElNSVRFRCBFRElUSU9OJywgJ01ZVEhJQ0FMJ107CgogIC8vIDQ4IFJveWFsICYgTXl0aGljYWwgY2l2aWxpemF0aW9ucyAvIHJlYWxtcyBmb3IgZGlzdGluY3QgbmFtZXMgJiB2aXN1YWwgaWRlbnRpdHkKICBjb25zdCBSRUFMTVMgPSBbCiAgICBbJ0F1cmVsaWFuJywgICAgICAgJyNmZWYwOGEnLCAnI2I0NTMwOScsICcjMTQwZjA0JywgJyNmZGUwNDcnLCAnMjRLIGF1cmVsaWFuIGdvbGRsZWFmICYgc3Vuc3RvbmUgaW5sYXknXSwKICAgIFsnQ2VsZXN0aWEnLCAgICAgICAnI2UwZjJmZScsICcjMDI4NGM3JywgJyMwNDEyMWYnLCAnIzM4YmRmOCcsICdhc3RyYWwgZ2xhc3MgJiBzdGFybGlnaHQgcGxhdGludW0nXSwKICAgIFsnVmFseXJpYW4nLCAgICAgICAnI2ZlZDdhYScsICcjYzI0MTBjJywgJyMxYzA5MDQnLCAnI2ZiOTIzYycsICdmb3JnZWQgZW1iZXIgc3RlZWwgJiBzb2xhciBicm9uemUnXSwKICAgIFsnQnl6YW50aW5lJywgICAgICAnI2ZkZTY4YScsICcjN2UyMmNlJywgJyMxMjA3MWQnLCAnI2MwODRmYycsICdpbXBlcmlhbCBwb3JwaHlyeSBtYXJibGUgJiBoYWxvZWQgZ2lsdCddLAogICAgWydIeXBlcmJvcmVhbicsICAgICcjZjBmOWZmJywgJyMwMzY5YTEnLCAnIzA0MTUyMicsICcjN2RkM2ZjJywgJ2dsYWNpYWwgcXVhcnR6IGNyeXN0YWwgJiBmcm9zdCB0aXRhbml1bSddLAogICAgWydBdGxhbnRlYW4nLCAgICAgICcjOTlmNmU0JywgJyMwZjc2NmUnLCAnIzAzMTcxNScsICcjMmRkNGJmJywgJ2RlZXAgc2VhIG9yaWNoYWxjdW0gJiBsdW1pbm91cyBwZWFybCddLAogICAgWydPYnNpZGlhbiBDcm93bicsICcjZTJlOGYwJywgJyMzMzQxNTUnLCAnIzA3MDkwZScsICcjOTRhM2I4JywgJ3ZvbGNhbmljIG9ic2lkaWFuICYgYnJ1c2hlZCBzaWx2ZXInXSwKICAgIFsnU29sc3RpY2UnLCAgICAgICAnI2ZlZjljMycsICcjY2E4YTA0JywgJyMxODEzMDMnLCAnI2ZhY2MxNScsICdlcXVpbm94IGFtYmVyICYgc292ZXJlaWduIGJyYXNzJ10sCiAgICBbJ0VseXNpYW4nLCAgICAgICAgJyNmNWYzZmYnLCAnIzdjM2FlZCcsICcjMGYwNzFmJywgJyNhNzhiZmEnLCAnb3BhbGluZSBhbGFiYXN0ZXIgJiB2aW9sZXQgc3RhcmR1c3QnXSwKICAgIFsnRHJhY29uaWMnLCAgICAgICAnI2ZjYTVhNScsICcjOTkxYjFiJywgJyMxYjA0MDQnLCAnI2VmNDQ0NCcsICdjcmltc29uIGRyYWdvbnNjYWxlIGxhY3F1ZXIgJiBibGFjayBnb2xkJ10sCiAgICBbJ1NlcmFwaGljJywgICAgICAgJyNmZmZiZWInLCAnI2Q5NzcwNicsICcjMWMxNTA3JywgJyNmY2QzNGQnLCAnZmVhdGhlcmVkIGl2b3J5IGVuYW1lbCAmIGx1bWlub3VzIGdvbGQnXSwKICAgIFsnTmVidWxhJywgICAgICAgICAnI2U4NzlmOScsICcjNGY0NmU1JywgJyMwYzA1MWUnLCAnI2Q5NDZlZicsICdjb3NtaWMgbmVidWxhIGdsYXNzICYgaW5kaWdvIHJob2RpdW0nXSwKICAgIFsnUGhhcmFvbmljJywgICAgICAnI2ZkZTA0NycsICcjMGQ5NDg4JywgJyMxNDExMDYnLCAnI2Y1OWUwYicsICdyb3lhbCBsYXBpcyBsYXp1bGkgJiBoYW1tZXJlZCBnb2xkJ10sCiAgICBbJ1Nob2d1bmF0ZScsICAgICAgJyNmZWNkZDMnLCAnI2JlMTIzYycsICcjMTkwNjBkJywgJyNmYjcxODUnLCAnYmxvc3NvbSBsYWNxdWVyICYgZm9sZGVkIHRhbWFoYWdhbmUnXSwKICAgIFsnRW1lcmFsZCBTcGlyZScsICAnIzZlZTdiNycsICcjMDQ3ODU3JywgJyMwMzE1MGUnLCAnIzM0ZDM5OScsICdmYWNldGVkIE11em8gZW1lcmFsZCAmIGdpbGRlZCBmaWxpZ3JlZSddLAogICAgWydGcm9zdGhvbG0nLCAgICAgICcjY2ZmYWZlJywgJyMwODkxYjInLCAnIzA0MTYxYScsICcjMjJkM2VlJywgJ2Zyb3N0ZWQgc2FwcGhpcmUgJiBkaWFtb25kLWN1dCBjaHJvbWUnXSwKICAgIFsnU2FmZnJvbiBUaHJvbmUnLCAnI2ZkYmE3NCcsICcjZWE1ODBjJywgJyMxYjBjMDQnLCAnI2Y5NzMxNicsICdyb3lhbCBzYWZmcm9uIGVuYW1lbCAmIHJvc2UgYnJvbnplJ10sCiAgICBbJ1ZhbGt5cmllJywgICAgICAgJyNmMWY1ZjknLCAnIzY0NzQ4YicsICcjMGIwZTE0JywgJyNjYmQ1ZTEnLCAncnVuaWMgc2lsdmVyIHN0ZWVsICYgbWlycm9yIHBsYXRpbnVtJ10sCiAgICBbJ0FtZXRoeXN0IEtlZXAnLCAgJyNlOWQ1ZmYnLCAnIzZiMjFhOCcsICcjMTIwNTFmJywgJyNhODU1ZjcnLCAnU2liZXJpYW4gYW1ldGh5c3QgJiBkYXJrZW5lZCBnb2xkJ10sCiAgICBbJ0FyY2FkaWEnLCAgICAgICAgJyM4NmVmYWMnLCAnIzE1ODAzZCcsICcjMDQxNjBhJywgJyM0YWRlODAnLCAnaW1wZXJpYWwgamFkZWl0ZSAmIGFudGlxdWUgZWxlY3RydW0nXSwKICAgIFsnTm9jdHVybmUnLCAgICAgICAnI2M3ZDJmZScsICcjMzEyZTgxJywgJyMwNzA4MWEnLCAnIzgxOGNmOCcsICdtaWRuaWdodCBzYXBwaGlyZSAmIHN0YXJsaWdodCBzaWx2ZXInXSwKICAgIFsnU29sYXJpcycsICAgICAgICAnI2ZkZTY4YScsICcjYjkxYzFjJywgJyMxYzBhMDQnLCAnI2ZiYmYyNCcsICdtb2x0ZW4gaGVsaW9kb3IgJiBidXJuaXNoZWQgY29wcGVyJ10sCiAgICBbJ0FzdHJhbCBDb3VydCcsICAgJyNiYWU2ZmQnLCAnIzQzMzhjYScsICcjMDYwYzIwJywgJyM2MGE1ZmEnLCAndHJpY2hyb2ljIHRhbnphbml0ZSAmIHdoaXRlIGdvbGQnXSwKICAgIFsnS3Jha2F0b2EnLCAgICAgICAnI2ZlZDdhYScsICcjYjkxYzFjJywgJyMxODA2MDQnLCAnI2Y4NzE3MScsICdtYWdtYSB2ZWluIGJhc2FsdCAmIGNoYXJyZWQgYnJvbnplJ10sCiAgICBbJ1ZlbmV0aWFuJywgICAgICAgJyNmOWE4ZDQnLCAnIzlkMTc0ZCcsICcjMWEwNjEwJywgJyNmNDcyYjYnLCAnTXVyYW5vIHJ1YnkgZ2xhc3MgJiBiYXJvcXVlIGdpbHQnXSwKICAgIFsnT2x5bXBpYW4nLCAgICAgICAnI2ZmZjdlZCcsICcjYTE2MjA3JywgJyMxYTE0MDgnLCAnI2ZkZTY4YScsICdQZW50ZWxpYyBtYXJibGUgJiBaZXVzIGVsZWN0cnVtJ10sCiAgICBbJ05pZmxoZWltJywgICAgICAgJyNkYmVhZmUnLCAnIzFkNGVkOCcsICcjMDQwZDIxJywgJyM2MGE1ZmEnLCAncGVybWFmcm9zdCBjcnlzdGFsICYgY29iYWx0IHN0ZWVsJ10sCiAgICBbJ0NyaW1zb24gUmVsaWMnLCAgJyNmZWNhY2EnLCAnIzdmMWQxZCcsICcjMTcwNDA0JywgJyNkYzI2MjYnLCAncm95YWwgZ2FybmV0IHZlbHZldCAmIGdpbGRlZCBicmFzcyddLAogICAgWydKYWRlIENpdGFkZWwnLCAgICcjYTdmM2QwJywgJyMwNjVmNDYnLCAnIzA0MTQxMCcsICcjMTBiOTgxJywgJ2JhbmRlZCBtYWxhY2hpdGUgJiBzYXRpbiBjaGFtcGFnbmUnXSwKICAgIFsnQ2hyb25vcycsICAgICAgICAnI2ZlZjNjNycsICcjNzgzNTBmJywgJyMxNzEwMDUnLCAnI2Q5NzcwNicsICdob3JvbG9neSBicmFzcyAmIHNhcHBoaXJlIHRvdXJiaWxsb24nXSwKICAgIFsnU3RhcmZvcmdlJywgICAgICAnI2UwZTdmZicsICcjMzczMGEzJywgJyMwNzA5MWUnLCAnIzgxOGNmOCcsICdtZXRlb3JpdGUgaXJvbiAmIGF1cm9yYSBwbGFzbWEnXSwKICAgIFsnVG91cm1hbGluZScsICAgICAnI2ZiY2ZlOCcsICcjMGY3NjZlJywgJyMxNDBiMTInLCAnI2Y0NzJiNicsICd3YXRlcm1lbG9uIHRvdXJtYWxpbmUgJiByb3NlIGdvbGQnXSwKICAgIFsnQ2l0YWRlbCcsICAgICAgICAnI2Q2ZDNkMScsICcjNTc1MzRlJywgJyMwYzBiMGEnLCAnI2E4YTI5ZScsICdtb25vbGl0aCBiYXNhbHQgJiBjYXJ2ZWQgcGV3dGVyJ10sCiAgICBbJ1Zlcm1laWwnLCAgICAgICAgJyNmZGU2OGEnLCAnIzkyNDAwZScsICcjMWExMDA0JywgJyNmNTllMGInLCAnbXVzZXVtIHZlcm1laWwgZ2lsdCAmIHdhbG51dCBidXJsJ10sCiAgICBbJ0F1cm9yYScsICAgICAgICAgJyNhNWYzZmMnLCAnIzYzNjZmMScsICcjMDUxMTIwJywgJyMyMmQzZWUnLCAncG9sYXIgYXVyb3JhIHByaXNtICYgYnJ1c2hlZCB0aXRhbml1bSddLAogICAgWydPcGFsIER5bmFzdHknLCAgICcjZmFlOGZmJywgJyNhMjFjYWYnLCAnIzE1MDYxYicsICcjZTg3OWY5JywgJ0V0aGlvcGlhbiBibGFjayBvcGFsICYgcGVhcmwgY2hyb21lJ10sCiAgICBbJ1NvdmVyZWlnbicsICAgICAgJyNmZWYwOGEnLCAnIzg1NGQwZScsICcjMTQwZjAzJywgJyNlYWIzMDgnLCAncm95YWwgMjRLIGJ1bGxpb24gJiBvbnl4IHZlbmVlciddLAogICAgWydUZW1wZXN0JywgICAgICAgICcjYmFlNmZkJywgJyMwMzY5YTEnLCAnIzA1MTAxYycsICcjMzhiZGY4JywgJ3N0b3JtZ2xhc3Mgc2FwcGhpcmUgJiBsaWdodG5pbmcgc2lsdmVyJ10sCiAgICBbJ1Bob2VuaXgnLCAgICAgICAgJyNmZWQ3YWEnLCAnI2VhNTgwYycsICcjMWQwYTA0JywgJyNmYjkyM2MnLCAnYW1iZXIgZmVhdGhlciBlbmFtZWwgJiBtb2x0ZW4gZ29sZCddLAogICAgWydNb25hcmNoJywgICAgICAgICcjZjVkMGZlJywgJyM3ZTIyY2UnLCAnIzE0MDYxZCcsICcjYzA4NGZjJywgJ2Nvcm9uYXRpb24gYW1ldGh5c3QgJiBkaWFtb25kIHJpbSddLAogICAgWydIZWxpb3MnLCAgICAgICAgICcjZmVmOWMzJywgJyNkOTc3MDYnLCAnIzFiMTQwNCcsICcjZmRlMDQ3JywgJ3JhZGlhbnQgc3VuIHF1YXJ0eiAmIGdpbHQgZmlsaWdyZWUnXSwKICAgIFsnU2hhZG93ZmVsbCcsICAgICAnI2NiZDVlMScsICcjMWUyOTNiJywgJyMwNzBhMTAnLCAnIzY0NzQ4YicsICdzbW9rZWQgZ3JhcGhpdGUgJiBhYnlzc2FsIHJob2RpdW0nXSwKICAgIFsnUm95YWwgTG90dXMnLCAgICAnI2ZlY2RkMycsICcjOWYxMjM5JywgJyMxOTA3MGUnLCAnI2ZiNzE4NScsICdyb3NlIHRvdXJtYWxpbmUgJiBhbnRpcXVlIGl2b3J5J10sCiAgICBbJ0ltcGVyaWFsIEZyb3N0JywgJyNlMGYyZmUnLCAnIzAyODRjNycsICcjMDYxNTIyJywgJyM3ZGQzZmMnLCAnZ2xhY2llciBtaXJyb3IgJiBwbGF0aW51bSBmcm9zdCddLAogICAgWydBbGNoZW1pY2FsJywgICAgICcjZDlmOTlkJywgJyM0ZDdjMGYnLCAnIzBkMTUwNCcsICcjYTNlNjM1JywgJ3ZlcmRpZ3JpcyBlbWVyYWxkICYgZW5jaGFudGVkIGJyb256ZSddLAogICAgWydBc3RyYWwgTG90dXMnLCAgICcjZjNlOGZmJywgJyM5MzMzZWEnLCAnIzEwMDYxZScsICcjZDhiNGZlJywgJ2NlbGVzdGlhbCBwZWFybCAmIHZpb2xldCBjcnlzdGFsJ10sCiAgICBbJ1RpdGFuc2hhbGwnLCAgICAgJyNlN2U1ZTQnLCAnIzQ0NDAzYycsICcjMGIwYTA5JywgJyNkNmQzZDEnLCAnaGFtbWVyZWQgRGFtYXNjdXMgJiBvYnNpZGlhbiBlZGdlJ10sCiAgICBbJ0Nyb3duc3BpcmUnLCAgICAgJyNmZWYzYzcnLCAnI2I0NTMwOScsICcjMTgxMTA0JywgJyNmYmJmMjQnLCAnY2F0aGVkcmFsIGdvbGQgJiBzbW9rZWQgcXVhcnR6J10sCiAgXTsKCiAgLy8gQ2hyaXN0bWFzIHBhbGV0dGUgb3ZlcnJpZGVzIGZvciBkZWRpY2F0ZWQgc2Vhc29uYWwgaWRlbnRpdHkKICBjb25zdCBYTUFTX1JFQUxNUyA9IFsKICAgIFsnWXVsZXRpZGUnLCAgICAgICAnI2ZlZTJlMicsICcjYjkxYzFjJywgJyMxODA2MDgnLCAnI2ZjYTVhNScsICd2ZWx2ZXQgY3JpbXNvbiBlbmFtZWwgJiBmcm9zdGVkIGdvbGQnXSwKICAgIFsnTm9ydGhzdGFyJywgICAgICAnI2YwZjlmZicsICcjMDI4NGM3JywgJyMwNjE1MjYnLCAnIzdkZDNmYycsICdhcmN0aWMgc25vdyBjcnlzdGFsICYgc3RhcmxpZ2h0IHNpbHZlciddLAogICAgWydFdmVyZ3JlZW4nLCAgICAgICcjYmJmN2QwJywgJyMxNTgwM2QnLCAnIzA0MTcwYycsICcjNGFkZTgwJywgJ2Zyb3N0ZWQgcGluZSBlbWVyYWxkICYgcmliYm9uIGdvbGQnXSwKICAgIFsnU3VnYXJwbHVtJywgICAgICAnI2ZiY2ZlOCcsICcjYmUxODVkJywgJyMxOTA3MTInLCAnI2Y5YThkNCcsICdwZXBwZXJtaW50IHBlYXJsICYgY2hhbXBhZ25lIGdsaXR0ZXInXSwKICAgIFsnR2xhY2llciBOb2VsJywgICAnI2NmZmFmZScsICcjMGU3NDkwJywgJyMwNTE2MWMnLCAnIzY3ZThmOScsICdpY2ljbGUgcHJpc20gZ2xhc3MgJiBmcm9zdCBwbGF0aW51bSddLAogICAgWydXaW50ZXIgQ3Jvd24nLCAgICcjZmVmM2M3JywgJyNiNDUzMDknLCAnIzE3MTAwNScsICcjZmRlNjhhJywgJ2NoYW1wYWduZSBzbGVpZ2ggZ2lsdCAmIHNub3cgYWxhYmFzdGVyJ10sCiAgXTsKCiAgLy8gSGFsbG93ZWVuIHBhbGV0dGUgb3ZlcnJpZGVzIGZvciBkZWRpY2F0ZWQgc2Vhc29uYWwgaWRlbnRpdHkKICBjb25zdCBIQUxMT1dFRU5fUkVBTE1TID0gWwogICAgWydQaGFudG9tJywgICAgICAgICcjZTlkNWZmJywgJyM2YjIxYTgnLCAnIzEwMDUxYycsICcjYzA4NGZjJywgJ3NwZWN0cmFsIGFtZXRoeXN0ICYgZWN0b3BsYXNtIGdsb3cnXSwKICAgIFsnSmFjay1PLUxhbnRlcm4nLCAnI2ZlZDdhYScsICcjZWE1ODBjJywgJyMxOTA5MDMnLCAnI2ZiOTIzYycsICdjYXJ2ZWQgZW1iZXIgcHVtcGtpbiAmIG9ic2lkaWFuIGlyb24nXSwKICAgIFsnTWlkbmlnaHQgQ292ZW4nLCAnI2Y1ZDBmZScsICcjODYxOThmJywgJyMxNDA1MWEnLCAnI2U4NzlmOScsICd3aXRjaCB2ZWx2ZXQgdmlvbGV0ICYgcnVuaWMgYnJhc3MnXSwKICAgIFsnQmxvb2Rtb29uJywgICAgICAnI2ZlY2FjYScsICcjOTkxYjFiJywgJyMxYTA0MDYnLCAnI2VmNDQ0NCcsICdlY2xpcHNlIGdhcm5ldCAmIGJsYWNrZW5lZCBzaWx2ZXInXSwKICAgIFsnSGF1bnRlZCBNYW5vcicsICAnI2NiZDVlMScsICcjNGMxZDk1JywgJyMwYTA3MTQnLCAnI2E3OGJmYScsICdnb3RoaWMgd3JvdWdodCBpcm9uICYgbGFudGVybiBhbWJlciddLAogICAgWydTcGVjdHJhbCBNaXN0JywgICcjOTlmNmU0JywgJyM1YjIxYjYnLCAnIzA2MTMxOCcsICcjNWVlYWQ0JywgJ2dyYXZleWFyZCBtaXN0IGphZGUgJiB2aW9sZXQgc21va2UnXSwKICBdOwoKICBjb25zdCBBUlRfUEFUVEVSTlMgPSBbCiAgICAnaW1wZXJpYWwtZmlsaWdyZWUnLCAnY3J5c3RhbC1mYWNldCcsICdkYW1hc2N1cy13YXZlJywgJ2NlbGVzdGlhbC1hc3Ryb2xhYmUnLAogICAgJ3BhcnF1ZXQtY2hldnJvbicsICdtYXJibGUtdmVpbi1oZCcsICdjYXJib24tbWF0cml4JywgJ2Jhcm9xdWUtc2Nyb2xsJywKICAgICdyYWRpYWwtc3VuYnVyc3QnLCAnYXVyb3JhLXJpYmJvbicsICdoZXgtbGF0dGljZScsICd2ZWx2ZXQtdmlnbmV0dGUnLAogICAgJ2Zyb3N0LWNyeXN0YWwnLCAncnVuaWMtY2lyY2xlJywgJ3JveWFsLWNyZXN0JywgJ3N0YXJsaWdodC1tZXNoJywKICBdOwoKICBjb25zdCBBUlRfTElHSFRJTkdTID0gWwogICAgJ0dhbGxlcnkgS2V5bGlnaHQnLCAnTXVzZXVtIFBlZGVzdGFsIFNwb3QnLCAnV2FybSBSaW0gSGFsbycsICdQcmlzbWF0aWMgRWRnZSBGbGFyZScsCiAgICAnQ2luZW1hdGljIENoaWFyb3NjdXJvJywgJ0ltcGVyaWFsIEJhY2tsaWdodCcsICdBdXJvcmEgSG9yaXpvbiBHbG93JywgJ1N0dWRpbyBTb2Z0Ym94JywKICAgICdGcm9zdCBDYXRoZWRyYWwgUmF5JywgJ01vb25saXQgU3Bvb2t5IFJpbScsICdHb2xkZW4gVGhyb25lIEZsYXJlJywgJ0Nvc21pYyBCYWNrbGl0JywKICBdOwoKICBjb25zdCBBTklNQVRJT05fVFlQRVMgPSBbCiAgICAnY3Jvd24tZ2xvdycsICdjcnlzdGFsLXJvdGF0ZScsICdnb2xkLXBhcnRpY2xlcycsICdyb3lhbC1oYWxvJywKICAgICdnZW0tcHVsc2UnLCAnZW5lcmd5LXJpbmcnLCAnd2luZy1mbHV0dGVyJywgJ3N0YXItZmxvYXQnLAogICAgJ2xpZ2h0bmluZy1hcmMnLCAnZmlyZS1pY2UtYXVyYScsICdmbG9hdGluZy1vcm5hbWVudCcsICdyb3lhbC1hY2Nlc3NvcnknLAogICAgJ3J1bmUtb3JiaXQnLCAnY2VsZXN0aWFsLWRyaWZ0JywgJ3Nub3ctc2hpbW1lcicsICdnaG9zdC1ib2InLAogICAgJ2JhdC1nbGlkZScsICdwdW1wa2luLWVtYmVyJywKICBdOwoKICAvLyBBbGwgMTUgbWFuZGF0b3J5IGNoZXNzIHBpZWNlIGFjY2Vzc29yeSBhcmNoZXR5cGVzCiAgY29uc3QgQUNDRVNTT1JZX1RZUEVTID0gWwogICAgeyBrZXk6ICdyb3lhbF9jcm93bicsICAgICAgICAgbGFiZWw6ICdSb3lhbCBDcm93bicsICAgICAgICAgICAgYW5pbTogJ2Nyb3duLWdsb3cnLCAgICAgICAgc2Vhc29uOiAnUm95YWwnLCAgICAgcGllY2VzOiBbJ0snLCAnUSddLCAgICAgICAgICAgICAgICAgICBvZmZzZXRZOiAtMC40NCwgc2NhbGU6IDAuNTYgfSwKICAgIHsga2V5OiAnc2FudGFfaGF0JywgICAgICAgICAgIGxhYmVsOiAnU2FudGEgSGF0JywgICAgICAgICAgICAgIGFuaW06ICdzbm93LXNoaW1tZXInLCAgICAgIHNlYXNvbjogJ0NocmlzdG1hcycsIHBpZWNlczogWydLJywgJ1EnLCAnUicsICdCJywgJ04nLCAnUCddLCBvZmZzZXRZOiAtMC40MCwgc2NhbGU6IDAuNjAgfSwKICAgIHsga2V5OiAnd2l0Y2hfaGF0JywgICAgICAgICAgIGxhYmVsOiAnTWluaSBXaXRjaCBIYXQnLCAgICAgICAgIGFuaW06ICdwdW1wa2luLWVtYmVyJywgICAgIHNlYXNvbjogJ0hhbGxvd2VlbicsIHBpZWNlczogWydLJywgJ1EnLCAnUicsICdCJywgJ04nLCAnUCddLCBvZmZzZXRZOiAtMC40NCwgc2NhbGU6IDAuNjIgfSwKICAgIHsga2V5OiAnZmxvYXRpbmdfZ2hvc3QnLCAgICAgIGxhYmVsOiAnRmxvYXRpbmcgR2hvc3QnLCAgICAgICAgIGFuaW06ICdnaG9zdC1ib2InLCAgICAgICAgIHNlYXNvbjogJ0hhbGxvd2VlbicsIHBpZWNlczogWydLJywgJ1EnLCAnUicsICdCJywgJ04nLCAnUCddLCBvZmZzZXRZOiAtMC4zNCwgc2NhbGU6IDAuNDQsIG9mZnNldFg6IDAuMzAgfSwKICAgIHsga2V5OiAnY3J5c3RhbF9jcm93bicsICAgICAgIGxhYmVsOiAnR2xvd2luZyBDcnlzdGFsIENyb3duJywgIGFuaW06ICdjcnlzdGFsLXJvdGF0ZScsICAgIHNlYXNvbjogJ015dGhpY2FsJywgIHBpZWNlczogWydLJywgJ1EnLCAnQiddLCAgICAgICAgICAgICAgb2Zmc2V0WTogLTAuNDUsIHNjYWxlOiAwLjU2IH0sCiAgICB7IGtleTogJ21hZ2ljYWxfcmluZycsICAgICAgICBsYWJlbDogJ01hZ2ljYWwgUmluZycsICAgICAgICAgICBhbmltOiAnZW5lcmd5LXJpbmcnLCAgICAgICBzZWFzb246ICdNeXRoaWNhbCcsICBwaWVjZXM6IFsnSycsICdRJywgJ1InLCAnQicsICdOJywgJ1AnXSwgb2Zmc2V0WTogMC4xNCwgIHNjYWxlOiAwLjk2IH0sCiAgICB7IGtleTogJ2Zsb2F0aW5nX3N0YXInLCAgICAgICBsYWJlbDogJ0Zsb2F0aW5nIFN0YXInLCAgICAgICAgICBhbmltOiAnc3Rhci1mbG9hdCcsICAgICAgICBzZWFzb246ICdSb3lhbCcsICAgICBwaWVjZXM6IFsnSycsICdRJywgJ1InLCAnQicsICdOJywgJ1AnXSwgb2Zmc2V0WTogLTAuNDYsIHNjYWxlOiAwLjQwIH0sCiAgICB7IGtleTogJ2dvbGRlbl9oYWxvJywgICAgICAgICBsYWJlbDogJ0dvbGRlbiBIYWxvJywgICAgICAgICAgICBhbmltOiAncm95YWwtaGFsbycsICAgICAgICBzZWFzb246ICdSb3lhbCcsICAgICBwaWVjZXM6IFsnSycsICdRJywgJ0InXSwgICAgICAgICAgICAgIG9mZnNldFk6IC0wLjQ2LCBzY2FsZTogMC42NCB9LAogICAgeyBrZXk6ICdzbm93Zmxha2VfZGVjbycsICAgICAgbGFiZWw6ICdTbm93Zmxha2UgRGVjb3JhdGlvbicsICAgYW5pbTogJ3Nub3ctc2hpbW1lcicsICAgICAgc2Vhc29uOiAnQ2hyaXN0bWFzJywgcGllY2VzOiBbJ0snLCAnUScsICdSJywgJ0InLCAnTicsICdQJ10sIG9mZnNldFk6IC0wLjM2LCBzY2FsZTogMC40Niwgb2Zmc2V0WDogLTAuMjggfSwKICAgIHsga2V5OiAnYW5nZWxfd2luZ3MnLCAgICAgICAgIGxhYmVsOiAnQW5nZWwgV2luZ3MnLCAgICAgICAgICAgIGFuaW06ICd3aW5nLWZsdXR0ZXInLCAgICAgIHNlYXNvbjogJ015dGhpY2FsJywgIHBpZWNlczogWydLJywgJ1EnLCAnTiddLCAgICAgICAgICAgICAgb2Zmc2V0WTogLTAuMDYsIHNjYWxlOiAxLjAyIH0sCiAgICB7IGtleTogJ3JveWFsX2NhcGUnLCAgICAgICAgICBsYWJlbDogJ1JveWFsIENhcGUnLCAgICAgICAgICAgICBhbmltOiAnZmxvYXRpbmctb3JuYW1lbnQnLCBzZWFzb246ICdSb3lhbCcsICAgICBwaWVjZXM6IFsnSycsICdRJ10sICAgICAgICAgICAgICAgICAgIG9mZnNldFk6IDAuMDgsICBzY2FsZTogMC45NCB9LAogICAgeyBrZXk6ICdwYXJ0aWNsZV9vcmJpdCcsICAgICAgbGFiZWw6ICdBbmltYXRlZCBQYXJ0aWNsZSBPcmJpdCcsYW5pbTogJ3J1bmUtb3JiaXQnLCAgICAgICAgc2Vhc29uOiAnTXl0aGljYWwnLCAgcGllY2VzOiBbJ0snLCAnUScsICdSJywgJ0InLCAnTicsICdQJ10sIG9mZnNldFk6IDAuMCwgICBzY2FsZTogMS4wNiB9LAogICAgeyBrZXk6ICdteXRoaWNhbF9ob3JucycsICAgICAgbGFiZWw6ICdNeXRoaWNhbCBIb3JucycsICAgICAgICAgYW5pbTogJ2ZpcmUtaWNlLWF1cmEnLCAgICAgc2Vhc29uOiAnTXl0aGljYWwnLCAgcGllY2VzOiBbJ0snLCAnUScsICdOJywgJ1InXSwgICAgICAgICBvZmZzZXRZOiAtMC4zNiwgc2NhbGU6IDAuNjYgfSwKICAgIHsga2V5OiAnY2VsZXN0aWFsX2hlYWRwaWVjZScsIGxhYmVsOiAnQ2VsZXN0aWFsIEhlYWRwaWVjZScsICAgIGFuaW06ICdjZWxlc3RpYWwtZHJpZnQnLCAgIHNlYXNvbjogJ1JveWFsJywgICAgIHBpZWNlczogWydLJywgJ1EnLCAnQiddLCAgICAgICAgICAgICAgb2Zmc2V0WTogLTAuNDYsIHNjYWxlOiAwLjYyIH0sCiAgICB7IGtleTogJ2Zsb2F0aW5nX2dlbScsICAgICAgICBsYWJlbDogJ0xlZ2VuZGFyeSBGbG9hdGluZyBHZW0nLCBhbmltOiAnZ2VtLXB1bHNlJywgICAgICAgICBzZWFzb246ICdNeXRoaWNhbCcsICBwaWVjZXM6IFsnSycsICdRJywgJ1InLCAnQicsICdOJywgJ1AnXSwgb2Zmc2V0WTogLTAuNDQsIHNjYWxlOiAwLjM2LCBvZmZzZXRYOiAwLjI0IH0sCiAgXTsKCiAgLy8gRXhhY3QgY291bnRzIGZvciB0aGUgMTEsOTIwIG5ldyBpdGVtcyAtPiA0LDA4MCBleGlzdGluZyArIDExLDkyMCBuZXcgPSBFWEFDVExZIDE2LDAwMAogIGNvbnN0IFYyNV9DQVRFR09SWV9TUEVDUyA9IFsKICAgIHsgY2F0OiAncGllY2VfYWNjZXNzb3J5JywgICBsYWJlbDogJ0NoZXNzIFBpZWNlIEFjY2Vzc29yaWVzJywgICAgICAgcHJlZml4OiAnYWNjJywgIGNvdW50OiAxNTAwLCBub3VuczogWydDcm93bicsICdDcmVzdCcsICdIYWxvJywgJ01hbnRsZScsICdSZWxpYycsICdBZWdpcycsICdEaWFkZW0nLCAnU2lnaWwnXSB9LAogICAgeyBjYXQ6ICdwaWVjZXMnLCAgICAgICAgICAgIGxhYmVsOiAnQ2hlc3MgUGllY2UgU2tpbnMnLCAgICAgICAgICAgICBwcmVmaXg6ICdwYycsICAgY291bnQ6IDkwMCwgIG5vdW5zOiBbJ1N0YXVudG9uIFNldCcsICdJbXBlcmlhbCBTZXQnLCAnU2N1bHB0ZWQgU2V0JywgJ1JveWFsIENhcnZpbmcnLCAnTW9uYXJjaCBTZXQnLCAnQXRlbGllciBTZXQnXSB9LAogICAgeyBjYXQ6ICdib2FyZCcsICAgICAgICAgICAgIGxhYmVsOiAnQ2hlc3MgQm9hcmQgVGhlbWVzJywgICAgICAgICAgICBwcmVmaXg6ICdiZCcsICAgY291bnQ6IDkwMCwgIG5vdW5zOiBbJ0dyYW5kIEJvYXJkJywgJ1JveWFsIEFyZW5hJywgJ1ZhdWx0IFRhYmxlJywgJ1NhbmN0dW0gQm9hcmQnLCAnQ2l0YWRlbCBCb2FyZCcsICdDb3VydCBHcmlkJ10gfSwKICAgIHsgY2F0OiAnZW52M2QnLCAgICAgICAgICAgICBsYWJlbDogJzNEIENoZXNzIEVudmlyb25tZW50cycsICAgICAgICAgcHJlZml4OiAnZXYnLCAgIGNvdW50OiA2MDAsICBub3VuczogWydTa3kgQ2l0YWRlbCcsICdUaHJvbmUgSGFsbCcsICdBc3RyYWwgT2JzZXJ2YXRvcnknLCAnQ3J5c3RhbCBWYXVsdCcsICdTYW5jdHVhcnknLCAnUGFsYWNlJ10gfSwKICAgIHsgY2F0OiAnYW5pbScsICAgICAgICAgICAgICBsYWJlbDogJ01vdmUgQW5pbWF0aW9ucycsICAgICAgICAgICAgICAgcHJlZml4OiAnYW4nLCAgIGNvdW50OiA1NTAsICBub3VuczogWydHbGlkZSBUcmFpbCcsICdBcmMgU3VyZ2UnLCAnU3RhciBTdGVwJywgJ1BoYW50b20gRGFzaCcsICdTb2xhciBMZWFwJywgJ1J1bmUgU2hpZnQnXSB9LAogICAgeyBjYXQ6ICdjYXB0dXJlX2Z4JywgICAgICAgIGxhYmVsOiAnQ2FwdHVyZSBFZmZlY3RzJywgICAgICAgICAgICAgICBwcmVmaXg6ICdjZicsICAgY291bnQ6IDU1MCwgIG5vdW5zOiBbJ05vdmEgU2hhdHRlcicsICdWb3J0ZXggU3RyaWtlJywgJ0VjbGlwc2UgQnVyc3QnLCAnQ3Jvd24gQnJlYWsnLCAnVGh1bmRlciBDbGVhdmUnLCAnRnJvc3QgQ3JhY2snXSB9LAogICAgeyBjYXQ6ICdjaGVja19meCcsICAgICAgICAgIGxhYmVsOiAnQ2hlY2sgRWZmZWN0cycsICAgICAgICAgICAgICAgICBwcmVmaXg6ICdjaycsICAgY291bnQ6IDQyMCwgIG5vdW5zOiBbJ1dhcm5pbmcgU2lnaWwnLCAnUHVsc2UgUmluZycsICdSb3lhbCBBbGFybScsICdCb2x0IEZsYXJlJywgJ1J1bmUgU2VhbCcsICdBdXJhIEZsYXNoJ10gfSwKICAgIHsgY2F0OiAnY2hlY2ttYXRlX2Z4JywgICAgICBsYWJlbDogJ0NoZWNrbWF0ZSBFZmZlY3RzJywgICAgICAgICAgICAgcHJlZml4OiAnY20nLCAgIGNvdW50OiA0MjAsICBub3VuczogWydHcmFuZCBGaW5hbGUnLCAnVGhyb25lIEZhbGwnLCAnTWV0ZW9yIFNlYWwnLCAnQ3Jvd24gQXNjZW5zaW9uJywgJ0Nvc21pYyBFbmQnLCAnUm95YWwgVmVyZGljdCddIH0sCiAgICB7IGNhdDogJ3ZpY3RvcnlfZngnLCAgICAgICAgbGFiZWw6ICdWaWN0b3J5IEFuaW1hdGlvbnMnLCAgICAgICAgICAgIHByZWZpeDogJ3ZmJywgICBjb3VudDogNDIwLCAgbm91bnM6IFsnVHJpdW1waCBGYW5mYXJlJywgJ1N0YXJsaWdodCBTaG93ZXInLCAnQ3Jvd24gUmlzZScsICdBdXJvcmEgU2FsdXRlJywgJ0dvbGRlbiBSYWluJywgJ0dsb3J5IFBpbGxhciddIH0sCiAgICB7IGNhdDogJ2RlZmVhdF9meCcsICAgICAgICAgbGFiZWw6ICdEZWZlYXQgQW5pbWF0aW9ucycsICAgICAgICAgICAgIHByZWZpeDogJ2RmJywgICBjb3VudDogMzUwLCAgbm91bnM6IFsnQXNoZW4gRmFkZScsICdTaGF0dGVyZWQgU2VhbCcsICdFY2xpcHNlIEJvdycsICdGcm9zdCBTaWxlbmNlJywgJ0VtYmVyIFJlc3QnLCAnR2lsZGVkIER1c2snXSB9LAogICAgeyBjYXQ6ICdmcmFtZScsICAgICAgICAgICAgIGxhYmVsOiAnQXZhdGFyIEZyYW1lcycsICAgICAgICAgICAgICAgICBwcmVmaXg6ICdmcicsICAgY291bnQ6IDU1MCwgIG5vdW5zOiBbJ0NyZXN0IEZyYW1lJywgJ0xhdXJlbCBSaW5nJywgJ1ByaXNtYXRpYyBCb3JkZXInLCAnUm95YWwgU2VhbCcsICdBc3Ryb2xhYmUgRnJhbWUnLCAnSGFsbyBUcmltJ10gfSwKICAgIHsgY2F0OiAnYXZhdGFyJywgICAgICAgICAgICBsYWJlbDogJ1Byb2ZpbGUgQXZhdGFycycsICAgICAgICAgICAgICAgcHJlZml4OiAnYXYnLCAgIGNvdW50OiA1NTAsICBub3VuczogWydFbWJsZW0nLCAnTW9uYXJjaCBDcmVzdCcsICdHdWFyZGlhbiBTZWFsJywgJ015dGhpYyBJY29uJywgJ1NlbnRpbmVsJywgJ1NvdmVyZWlnbiBTaWdpbCddIH0sCiAgICB7IGNhdDogJ25hbWVwbGF0ZScsICAgICAgICAgbGFiZWw6ICdOYW1lcGxhdGVzJywgICAgICAgICAgICAgICAgICAgIHByZWZpeDogJ25wJywgICBjb3VudDogNDYwLCAgbm91bnM6IFsnQmFubmVyIFBsYXRlJywgJ0ltcGVyaWFsIFJpYmJvbicsICdHaWxkZWQgQmFyJywgJ0FzdHJhbCBUaXRsZScsICdWYXVsdCBDcmVzdCcsICdSb3lhbCBQbGFxdWUnXSB9LAogICAgeyBjYXQ6ICdiYWRnZScsICAgICAgICAgICAgIGxhYmVsOiAnUGxheWVyIEJhZGdlcycsICAgICAgICAgICAgICAgICBwcmVmaXg6ICdiZycsICAgY291bnQ6IDQ2MCwgIG5vdW5zOiBbJ01lZGFsJywgJ0luc2lnbmlhJywgJ09yZGVyIFN0YXInLCAnR3JhbmQgU2VhbCcsICdTaWduZXQnLCAnSG9ub3IgQ3Jlc3QnXSB9LAogICAgeyBjYXQ6ICd1c2VybmFtZV9meCcsICAgICAgIGxhYmVsOiAnVXNlcm5hbWUgRWZmZWN0cycsICAgICAgICAgICAgICBwcmVmaXg6ICd1ZicsICAgY291bnQ6IDQyMCwgIG5vdW5zOiBbJ0dpbHQgU2hpbW1lcicsICdQcmlzbSBHbG93JywgJ0Zyb3N0IFNjcmlwdCcsICdFbWJlciBUZXh0JywgJ1N0YXJsaWdodCBJbmsnLCAnUnVuZSBTaGVlbiddIH0sCiAgICB7IGNhdDogJ2JhY2tncm91bmQnLCAgICAgICAgbGFiZWw6ICdQcm9maWxlIEJhY2tncm91bmRzJywgICAgICAgICAgIHByZWZpeDogJ2JrJywgICBjb3VudDogNDIwLCAgbm91bnM6IFsnVGhyb25lIFZpc3RhJywgJ1N0YXJmaWVsZCcsICdDYXRoZWRyYWwgSGFsbCcsICdDcnlzdGFsIENhdmVybicsICdXaW50ZXIgS2VlcCcsICdUd2lsaWdodCBDb3VydCddIH0sCiAgICB7IGNhdDogJ2JvYXJkX2xpZ2h0aW5nJywgICAgbGFiZWw6ICdCb2FyZCBMaWdodGluZycsICAgICAgICAgICAgICAgIHByZWZpeDogJ2JsJywgICBjb3VudDogNDIwLCAgbm91bnM6IFsnU3VuYmVhbSBSaWcnLCAnTW9vbmxpZ2h0IFNwb3QnLCAnQXVyb3JhIFdhc2gnLCAnTGFudGVybiBHbG93JywgJ0hhbG8gS2V5bGlnaHQnLCAnUHJpc20gQmVhbSddIH0sCiAgICB7IGNhdDogJ3NvdW5kJywgICAgICAgICAgICAgbGFiZWw6ICdTb3VuZCBQYWNrcycsICAgICAgICAgICAgICAgICAgIHByZWZpeDogJ3NuJywgICBjb3VudDogNDIwLCAgbm91bnM6IFsnQ2hpbWUgUGFjaycsICdDYXRoZWRyYWwgQXVkaW8nLCAnQ3J5c3RhbCBBY291c3RpYycsICdSb3lhbCBCcmFzcycsICdXaW50ZXIgQmVsbHMnLCAnQXJjYW5lIEVjaG8nXSB9LAogICAgeyBjYXQ6ICdjdXJzb3JfZngnLCAgICAgICAgIGxhYmVsOiAnQ2hlc3MgQ3Vyc29yIEVmZmVjdHMnLCAgICAgICAgICBwcmVmaXg6ICdjdScsICAgY291bnQ6IDQwMCwgIG5vdW5zOiBbJ1NwYXJrIFRyYWlsJywgJ1J1bmUgUmlwcGxlJywgJ1Nub3cgQnVyc3QnLCAnRW1iZXIgQXJjJywgJ1N0YXIgUG9pbnRlcicsICdIYWxvIENsaWNrJ10gfSwKICAgIHsgY2F0OiAndG91cm5hbWVudF9kZWNvJywgICBsYWJlbDogJ1RvdXJuYW1lbnQgRGVjb3JhdGlvbnMnLCAgICAgICAgcHJlZml4OiAndGQnLCAgIGNvdW50OiAzNzAsICBub3VuczogWydTdGFnZSBCYW5uZXInLCAnVHJvcGh5IEFyY2gnLCAnVklQIFBlZGVzdGFsJywgJ0FyZW5hIENyZXN0JywgJ1BvZGl1bSBMaWdodCcsICdSb3lhbCBEcmFwZSddIH0sCiAgICB7IGNhdDogJ3NlYXNvbmFsJywgICAgICAgICAgbGFiZWw6ICdTZWFzb25hbCBDb2xsZWN0aWJsZXMnLCAgICAgICAgIHByZWZpeDogJ3NlJywgICBjb3VudDogNDIwLCAgbm91bnM6IFsnRmVzdGl2YWwgUmVsaWMnLCAnU29sc3RpY2UgT3JiJywgJ1l1bGV0aWRlIFNlYWwnLCAnSGFydmVzdCBDaGFybScsICdTcG9va3kgTGFudGVybicsICdXaW50ZXIgQ3Jvd24nXSB9LAogICAgeyBjYXQ6ICd2aXBfcm95YWwnLCAgICAgICAgIGxhYmVsOiAnVklQIFJveWFsIENvbGxlY3Rpb24nLCAgICAgICAgICBwcmVmaXg6ICd2cicsICAgY291bnQ6IDI1MCwgIG5vdW5zOiBbJ1NvdmVyZWlnbiBIZWlybG9vbScsICdNb25hcmNoIFZhdWx0JywgJ0Nyb3duIEpld2VsJywgJ0R5bmFzdHkgUmVsaWMnLCAnUm95YWwgQ2hhcnRlcicsICdUaHJvbmUgU2lnbmV0J10gfSwKICAgIHsgY2F0OiAnc3BlY2lhbF9sZWdlbmRhcnknLCBsYWJlbDogJ1NwZWNpYWwgTGVnZW5kYXJ5IENvbGxlY3Rpb24nLCAgcHJlZml4OiAnc2wnLCAgIGNvdW50OiAxNzAsICBub3VuczogWydNeXRoaWMgQXJ0aWZhY3QnLCAnRXRlcm5hbCBDb3JlJywgJ0Nvc21pYyBSZWxpYycsICdHZW5lc2lzIENyb3duJywgJ09tZWdhIENyZXN0JywgJ0FwZXggU2lnaWwnXSB9LAogIF07CiAgLy8gU3VtIGNoZWNrOiAxNTAwKzkwMCs5MDArNjAwKzU1MCs1NTArNDIwKzQyMCs0MjArMzUwKzU1MCs1NTArNDYwKzQ2MCs0MjArNDIwKzQyMCs0MjArNDAwKzM3MCs0MjArMjUwKzE3MCA9IDExLDkyMCEKCiAgY29uc3QgVElFUlMgPSBbCiAgICB7IGtleTogJ3JveWFsJywgICAgICAgICAgbGFiZWw6ICdST1lBTCcsICAgICAgICAgICBtaW46IDUwMDAsICBtYXg6IDE0NTAwIH0sCiAgICB7IGtleTogJ2xpbWl0ZWQnLCAgICAgICAgbGFiZWw6ICdMSU1JVEVEJywgICAgICAgICBtaW46IDE0NTAwLCBtYXg6IDMyMDAwIH0sCiAgICB7IGtleTogJ2xpbWl0ZWRfZWRpdGlvbicsbGFiZWw6ICdMSU1JVEVEIEVESVRJT04nLCBtaW46IDMyMDAwLCBtYXg6IDY4MDAwIH0sCiAgICB7IGtleTogJ215dGhpY2FsJywgICAgICAgbGFiZWw6ICdNWVRISUNBTCcsICAgICAgICBtaW46IDY4MDAwLCBtYXg6IDE4NTAwMCB9LAogIF07CgogIGNvbnN0IEVESVRJT05fV09SRFMgPSBbCiAgICAnUHJpbWUnLCAnQXBleCcsICdHcmFuZCcsICdFdGVybmFsJywgJ1N1cHJlbWUnLCAnQXNjZW5kZWQnLCAnRXhhbHRlZCcsICdSYWRpYW50JywKICAgICdJbXBlcmlhbCcsICdTb3ZlcmVpZ24nLCAnTXl0aGljJywgJ0NlbGVzdGlhbCcsICdMZWdlbmRhcnknLCAnUmVnYWwnLCAnQXJjYW5lJywgJ09wdWxlbnQnLAogIF07CgogIGNvbnN0IFJPTUFOX09SX1NFUiA9IFsnSScsICdJSScsICdJSUknLCAnSVYnLCAnVicsICdWSScsICdWSUknLCAnVklJSScsICdJWCcsICdYJywgJ1hJJywgJ1hJSSddOwoKICBmdW5jdGlvbiBwaWNrU2Vhc29uKGNhdCwgaWR4LCBhY2NPYmopIHsKICAgIGlmIChhY2NPYmogJiYgYWNjT2JqLnNlYXNvbikgcmV0dXJuIGFjY09iai5zZWFzb247CiAgICBpZiAoY2F0ID09PSAnc2Vhc29uYWwnKSB7CiAgICAgIGNvbnN0IG1vZCA9IGlkeCAlIDQ7CiAgICAgIGlmIChtb2QgPT09IDApIHJldHVybiAnQ2hyaXN0bWFzJzsKICAgICAgaWYgKG1vZCA9PT0gMSkgcmV0dXJuICdIYWxsb3dlZW4nOwogICAgICBpZiAobW9kID09PSAyKSByZXR1cm4gJ1JveWFsJzsKICAgICAgcmV0dXJuICdNeXRoaWNhbCc7CiAgICB9CiAgICBjb25zdCByID0gaWR4ICUgMTA7CiAgICBpZiAociA9PT0gMCB8fCByID09PSA1KSByZXR1cm4gJ0NocmlzdG1hcyc7CiAgICBpZiAociA9PT0gMSB8fCByID09PSA2KSByZXR1cm4gJ0hhbGxvd2Vlbic7CiAgICBpZiAociA9PT0gMiB8fCByID09PSA3IHx8IHIgPT09IDgpIHJldHVybiAnUm95YWwnOwogICAgcmV0dXJuICdNeXRoaWNhbCc7CiAgfQoKICBmdW5jdGlvbiBwaWNrUmVhbG0oc2Vhc29uLCBpZHgpIHsKICAgIGlmIChzZWFzb24gPT09ICdDaHJpc3RtYXMnKSByZXR1cm4gWE1BU19SRUFMTVNbaWR4ICUgWE1BU19SRUFMTVMubGVuZ3RoXTsKICAgIGlmIChzZWFzb24gPT09ICdIYWxsb3dlZW4nKSByZXR1cm4gSEFMTE9XRUVOX1JFQUxNU1tpZHggJSBIQUxMT1dFRU5fUkVBTE1TLmxlbmd0aF07CiAgICByZXR1cm4gUkVBTE1TW2lkeCAlIFJFQUxNUy5sZW5ndGhdOwogIH0KCiAgZnVuY3Rpb24gaW5mZXJBbmltYXRpb25Gb3JFeGlzdGluZyhpdGVtLCBpZHgpIHsKICAgIGNvbnN0IGMgPSBpdGVtLmNhdCB8fCAnJzsKICAgIGNvbnN0IHMgPSBTdHJpbmcoaXRlbS5zZWFzb24gfHwgJycpLnRvTG93ZXJDYXNlKCk7CiAgICBpZiAocy5pbmNsdWRlcygnd2ludGVyJykgfHwgcy5pbmNsdWRlcygnY2hyaXN0JykgfHwgcy5pbmNsdWRlcygnc29sc3RpY2UnKSkgcmV0dXJuICdzbm93LXNoaW1tZXInOwogICAgaWYgKHMuaW5jbHVkZXMoJ2hhbGxvd2VlbicpIHx8IHMuaW5jbHVkZXMoJ2F1dHVtbicpKSByZXR1cm4gJ3B1bXBraW4tZW1iZXInOwogICAgaWYgKGMgPT09ICd2aXBfcm95YWwnKSByZXR1cm4gJ2Nyb3duLWdsb3cnOwogICAgaWYgKGMgPT09ICdzcGVjaWFsX2xlZ2VuZGFyeScpIHJldHVybiAnY3J5c3RhbC1yb3RhdGUnOwogICAgaWYgKGMgPT09ICdjYXB0dXJlX2Z4JykgcmV0dXJuICdsaWdodG5pbmctYXJjJzsKICAgIGlmIChjID09PSAnY2hlY2tfZngnKSByZXR1cm4gJ2VuZXJneS1yaW5nJzsKICAgIGlmIChjID09PSAnY2hlY2ttYXRlX2Z4JyB8fCBjID09PSAndmljdG9yeV9meCcpIHJldHVybiAnc3Rhci1mbG9hdCc7CiAgICBpZiAoYyA9PT0gJ2ZyYW1lJyB8fCBjID09PSAnYXZhdGFyJykgcmV0dXJuICdyb3lhbC1oYWxvJzsKICAgIHJldHVybiBBTklNQVRJT05fVFlQRVNbaWR4ICUgQU5JTUFUSU9OX1RZUEVTLmxlbmd0aF07CiAgfQoKICBmdW5jdGlvbiB1cGdyYWRlRXhpc3RpbmdJdGVtKGl0LCBpZHgpIHsKICAgIGlmICghaXQgfHwgdHlwZW9mIGl0ICE9PSAnb2JqZWN0JykgcmV0dXJuIGl0OwogICAgY29uc3QgcmF3UHJpY2UgPSBOdW1iZXIoaXQucHJpY2UpOwogICAgY29uc3QgZW5mb3JjZWRQcmljZSA9IE51bWJlci5pc0Zpbml0ZShyYXdQcmljZSkgJiYgcmF3UHJpY2UgPj0gTUlOX1BSSUNFCiAgICAgID8gTWF0aC5mbG9vcihyYXdQcmljZSkKICAgICAgOiBNYXRoLm1heChNSU5fUFJJQ0UsIE1hdGguZmxvb3IoNTAwMCArICgoaWR4ICogMTM3KSAlIDE0MDAwKSkpOwogICAgaXQucHJpY2UgPSBlbmZvcmNlZFByaWNlOwogICAgaXQuY2xhc3NpZmljYXRpb25zID0gUkVRVUlSRURfQ0xBU1NJRklDQVRJT05TLnNsaWNlKCk7CiAgICBpdC5pc1JveWFsID0gdHJ1ZTsKICAgIGl0LmlzTGltaXRlZCA9IHRydWU7CiAgICBpdC5pc0xpbWl0ZWRFZGl0aW9uID0gdHJ1ZTsKICAgIGl0LmlzTXl0aGljYWwgPSB0cnVlOwogICAgaXQubWluUHJpY2VGbG9vciA9IE1JTl9QUklDRTsKICAgIGlmICghaXQuc2Vhc29uKSB7CiAgICAgIGNvbnN0IG0gPSBpZHggJSA0OwogICAgICBpdC5zZWFzb24gPSBtID09PSAwID8gJ1JveWFsJyA6IG0gPT09IDEgPyAnTXl0aGljYWwnIDogbSA9PT0gMiA/ICdDaHJpc3RtYXMnIDogJ0hhbGxvd2Vlbic7CiAgICB9CiAgICBjb25zdCBhbmltVHlwZSA9IChpdC5jb25maWcgJiYgaXQuY29uZmlnLmFuaW1hdGlvbikgfHwgaW5mZXJBbmltYXRpb25Gb3JFeGlzdGluZyhpdCwgaWR4KTsKICAgIGl0LmFuaW1hdGlvblR5cGUgPSBhbmltVHlwZTsKICAgIGl0LmNvbmZpZyA9IE9iamVjdC5hc3NpZ24oe30sIGl0LmNvbmZpZyB8fCB7fSwgewogICAgICBhbmltYXRpb246IGFuaW1UeXBlLAogICAgICBhbmltYXRpb25TcGVlZDogMC44ICsgKChpZHggJSA1KSAqIDAuMTIpLAogICAgICBwYXJ0aWNsZXM6IHRydWUsCiAgICAgIHNlYXNvbjogaXQuc2Vhc29uLAogICAgICBjbGFzc2lmaWNhdGlvbnM6IFJFUVVJUkVEX0NMQVNTSUZJQ0FUSU9OUy5zbGljZSgpLAogICAgICBwcmV2aWV3UHJlc2V0OiAnc3R1ZGlvXzNkX3JveWFsJywKICAgICAgcXVhbGl0eVRpZXI6ICdyb3lhbF9teXRoaWNhbCcsCiAgICB9KTsKICAgIGl0LmN2MjVVcGdyYWRlZCA9IHRydWU7CiAgICByZXR1cm4gaXQ7CiAgfQoKICBmdW5jdGlvbiBidWlsZFYyNUV4cGFuc2lvbkl0ZW1zKCkgewogICAgY29uc3Qgb3V0ID0gW107CiAgICBsZXQgZ2xvYmFsSWR4ID0gMDsKCiAgICBmb3IgKGNvbnN0IHNwZWMgb2YgVjI1X0NBVEVHT1JZX1NQRUNTKSB7CiAgICAgIGZvciAobGV0IGkgPSAxOyBpIDw9IHNwZWMuY291bnQ7IGkrKykgewogICAgICAgIGdsb2JhbElkeCsrOwogICAgICAgIGNvbnN0IGlkTnVtID0gU3RyaW5nKGkpLnBhZFN0YXJ0KDQsICcwJyk7CiAgICAgICAgY29uc3QgaWQgPSBgY3YyNV8ke3NwZWMucHJlZml4fV8ke2lkTnVtfWA7CiAgICAgICAgY29uc3QgYWNjT2JqID0gc3BlYy5jYXQgPT09ICdwaWVjZV9hY2Nlc3NvcnknCiAgICAgICAgICA/IEFDQ0VTU09SWV9UWVBFU1soaSAtIDEpICUgQUNDRVNTT1JZX1RZUEVTLmxlbmd0aF0KICAgICAgICAgIDogbnVsbDsKICAgICAgICBjb25zdCBzZWFzb24gPSBwaWNrU2Vhc29uKHNwZWMuY2F0LCBnbG9iYWxJZHgsIGFjY09iaik7CiAgICAgICAgY29uc3QgcmVhbG0gPSBwaWNrUmVhbG0oc2Vhc29uLCBnbG9iYWxJZHggKyBpKTsKICAgICAgICBjb25zdCBbcmVhbG1OYW1lLCBwcmltYXJ5LCBzZWNvbmRhcnksIGJnLCBhY2NlbnQsIGZpbmlzaF0gPSByZWFsbTsKICAgICAgICBjb25zdCBub3VuID0gYWNjT2JqID8gYWNjT2JqLmxhYmVsIDogc3BlYy5ub3Vuc1soaSArIGdsb2JhbElkeCkgJSBzcGVjLm5vdW5zLmxlbmd0aF07CiAgICAgICAgY29uc3QgZWRXb3JkID0gRURJVElPTl9XT1JEU1soZ2xvYmFsSWR4ICogMyArIGkpICUgRURJVElPTl9XT1JEUy5sZW5ndGhdOwogICAgICAgIGNvbnN0IHJvbWFuID0gUk9NQU5fT1JfU0VSW2kgJSBST01BTl9PUl9TRVIubGVuZ3RoXTsKICAgICAgICBjb25zdCBjb2RlVGFnID0gYCMke2lkTnVtfWA7CiAgICAgICAgLy8gR3VhcmFudGVlZCAxMDAlIHVuaXF1ZSBuYW1lIGFjcm9zcyBhbGwgMTEsOTIwIG5ldyBpdGVtcwogICAgICAgIGNvbnN0IG5hbWUgPSBgJHtlZFdvcmR9ICR7cmVhbG1OYW1lfSAke25vdW59ICR7cm9tYW59ICR7Y29kZVRhZ31gOwoKICAgICAgICBjb25zdCB0aWVyID0gVElFUlNbKGdsb2JhbElkeCArIChzcGVjLmNhdCA9PT0gJ3NwZWNpYWxfbGVnZW5kYXJ5JyA/IDMgOiBzcGVjLmNhdCA9PT0gJ3ZpcF9yb3lhbCcgPyAyIDogMCkpICUgVElFUlMubGVuZ3RoXTsKICAgICAgICBjb25zdCBzcGFuID0gdGllci5tYXggLSB0aWVyLm1pbjsKICAgICAgICBjb25zdCBzdGVwUHJpY2UgPSB0aWVyLm1pbiArICgoKGdsb2JhbElkeCAqIDc5MTkpICsgKGkgKiAxMDQ3KSkgJSBzcGFuKTsKICAgICAgICBjb25zdCBwcmljZSA9IE1hdGgubWF4KE1JTl9QUklDRSwgTWF0aC5yb3VuZChzdGVwUHJpY2UgLyAxMCkgKiAxMCk7CgogICAgICAgIGNvbnN0IHBhdHRlcm4gPSBBUlRfUEFUVEVSTlNbKGdsb2JhbElkeCArIGkpICUgQVJUX1BBVFRFUk5TLmxlbmd0aF07CiAgICAgICAgY29uc3QgbGlnaHRpbmcgPSBBUlRfTElHSFRJTkdTWyhnbG9iYWxJZHggKiAyICsgaSkgJSBBUlRfTElHSFRJTkdTLmxlbmd0aF07CiAgICAgICAgY29uc3QgYW5pbVR5cGUgPSBhY2NPYmogPyBhY2NPYmouYW5pbSA6IEFOSU1BVElPTl9UWVBFU1soZ2xvYmFsSWR4ICsgaSAqIDMpICUgQU5JTUFUSU9OX1RZUEVTLmxlbmd0aF07CiAgICAgICAgY29uc3QgcHJvT25seSA9IHRydWU7IC8vIFYyNSBydWxlOiBleGFjdCAxNCwwMDAgVklQLW9ubHkgaXRlbXMgYWNyb3NzIGNvbWJpbmVkIDE2LDAwMCBjYXRhbG9nCiAgICAgICAgY29uc3QgY29tcGF0ID0gKHNwZWMuY2F0ID09PSAnYm9hcmQnIHx8IHNwZWMuY2F0ID09PSAncGllY2VzJyB8fCBzcGVjLmNhdCA9PT0gJ3BpZWNlX2FjY2Vzc29yeScgfHwgc3BlYy5jYXQgPT09ICdhbmltJyB8fCBzcGVjLmNhdCA9PT0gJ2NhcHR1cmVfZngnIHx8IHNwZWMuY2F0ID09PSAnY2hlY2tfZngnIHx8IHNwZWMuY2F0ID09PSAnY2hlY2ttYXRlX2Z4JykKICAgICAgICAgID8gWycyZCcsICczZCddCiAgICAgICAgICA6IHNwZWMuY2F0ID09PSAnZW52M2QnCiAgICAgICAgICAgID8gWyczZCddCiAgICAgICAgICAgIDogWycyZCddOwoKICAgICAgICBjb25zdCBkZXNjQmFzZSA9IGFjY09iagogICAgICAgICAgPyBgQW5pbWF0ZWQgJHthY2NPYmoubGFiZWwudG9Mb3dlckNhc2UoKX0gYWNjZXNzb3J5IGZvcmdlZCBpbiAke2ZpbmlzaH0sIGRlc2lnbmVkIHRvIGZsb2F0IGFuZCB0cmFjayBkaXJlY3RseSBvbiAke2FjY09iai5waWVjZXMuam9pbignLycpfSBjaGVzcyBwaWVjZXMuYAogICAgICAgICAgOiBgJHtzcGVjLmxhYmVsfSByb3lhbCBjb2xsZWN0aWJsZSBjcmFmdGVkIGluICR7ZmluaXNofSB3aXRoICR7YW5pbVR5cGUucmVwbGFjZSgvLS9nLCAnICcpfSBjb3NtZXRpYyBlZmZlY3RzIGFuZCAke2xpZ2h0aW5nLnRvTG93ZXJDYXNlKCl9IHN0dWRpbyBkZXB0aC5gOwoKICAgICAgICBjb25zdCBpdGVtID0gewogICAgICAgICAgaWQsCiAgICAgICAgICBjYXQ6IHNwZWMuY2F0LAogICAgICAgICAgY2F0TGFiZWw6IHNwZWMubGFiZWwsCiAgICAgICAgICByZWY6IGBjdjI1XyR7c3BlYy5wcmVmaXh9XyR7c2Vhc29uLnRvTG93ZXJDYXNlKCl9XyR7aWROdW19YCwKICAgICAgICAgIG5hbWUsCiAgICAgICAgICBkZXNjOiBkZXNjQmFzZSwKICAgICAgICAgIHJhcml0eTogdGllci5rZXkgPT09ICdsaW1pdGVkX2VkaXRpb24nID8gJ3JveWFsX2xpbWl0ZWQnIDogdGllci5rZXkgPT09ICdteXRoaWNhbCcgPyAnbXl0aGljJyA6IHRpZXIua2V5ID09PSAnbGltaXRlZCcgPyAnbGVnZW5kYXJ5JyA6ICdlcGljJywKICAgICAgICAgIGNsYXNzaWZpY2F0aW9uczogUkVRVUlSRURfQ0xBU1NJRklDQVRJT05TLnNsaWNlKCksCiAgICAgICAgICBpc1JveWFsOiB0cnVlLAogICAgICAgICAgaXNMaW1pdGVkOiB0cnVlLAogICAgICAgICAgaXNMaW1pdGVkRWRpdGlvbjogdHJ1ZSwKICAgICAgICAgIGlzTXl0aGljYWw6IHRydWUsCiAgICAgICAgICBwcmljZSwKICAgICAgICAgIG1pblByaWNlRmxvb3I6IE1JTl9QUklDRSwKICAgICAgICAgIHByb09ubHksCiAgICAgICAgICBmZWF0dXJlZDogaSA8PSA2LAogICAgICAgICAgaXNOZXc6IHRydWUsCiAgICAgICAgICBpY29uOiAnJywKICAgICAgICAgIHNlYXNvbiwKICAgICAgICAgIGNvbGxlY3Rpb246IGAke3NlYXNvbn0gUm95YWwgTXl0aGljYWxgLAogICAgICAgICAgY29tcGF0LAogICAgICAgICAgYW5pbWF0aW9uVHlwZTogYW5pbVR5cGUsCiAgICAgICAgICBwYWxldHRlOiB7CiAgICAgICAgICAgIHByaW1hcnksCiAgICAgICAgICAgIHNlY29uZGFyeSwKICAgICAgICAgICAgYmcsCiAgICAgICAgICAgIGFjY2VudCwKICAgICAgICAgICAgZ2xvdzogYWNjZW50LAogICAgICAgICAgfSwKICAgICAgICAgIGNvbmZpZzogewogICAgICAgICAgICBwcmltYXJ5LAogICAgICAgICAgICBzZWNvbmRhcnksCiAgICAgICAgICAgIGJnLAogICAgICAgICAgICBhY2NlbnQsCiAgICAgICAgICAgIGdsb3c6IGFjY2VudCwKICAgICAgICAgICAgZmluaXNoLAogICAgICAgICAgICBtYXRlcmlhbDogZmluaXNoLAogICAgICAgICAgICBwYXR0ZXJuLAogICAgICAgICAgICBsaWdodGluZywKICAgICAgICAgICAgYW5pbWF0aW9uOiBhbmltVHlwZSwKICAgICAgICAgICAgYW5pbWF0aW9uU3BlZWQ6IE51bWJlcigoMC43NSArICgoZ2xvYmFsSWR4ICUgNikgKiAwLjE0KSkudG9GaXhlZCgyKSksCiAgICAgICAgICAgIHBhcnRpY2xlczogdHJ1ZSwKICAgICAgICAgICAgc2Vhc29uLAogICAgICAgICAgICBzZWVkOiAoZ2xvYmFsSWR4ICogMjY1NDQzNTc2MSkgPj4+IDAsCiAgICAgICAgICAgIGRlcHRoTGF5ZXJzOiA0ICsgKGdsb2JhbElkeCAlIDMpLAogICAgICAgICAgICBzdHVkaW9CZzogYHJhZGlhbC1ncmFkaWVudChjaXJjbGUgYXQgNTAlIDM4JSwgJHtzZWNvbmRhcnl9NTUsICR7Ymd9IDc4JSlgLAogICAgICAgICAgICBjbGFzc2lmaWNhdGlvbnM6IFJFUVVJUkVEX0NMQVNTSUZJQ0FUSU9OUy5zbGljZSgpLAogICAgICAgICAgICBwcmV2aWV3UHJlc2V0OiAnc3R1ZGlvXzNkX3JveWFsJywKICAgICAgICAgICAgcXVhbGl0eVRpZXI6ICdyb3lhbF9teXRoaWNhbCcsCiAgICAgICAgICAgIHZhcmlhbnRJZHg6IGksCiAgICAgICAgICB9LAogICAgICAgICAgYWRkZWRBdDogJzIwMjctMDEtMDInLAogICAgICAgICAgY3YyNTogdHJ1ZSwKICAgICAgICB9OwoKICAgICAgICBpZiAoYWNjT2JqKSB7CiAgICAgICAgICBpdGVtLmFjY2Vzc29yeVR5cGUgPSBhY2NPYmoua2V5OwogICAgICAgICAgaXRlbS5jb25maWcuYWNjZXNzb3J5ID0gewogICAgICAgICAgICB0eXBlOiBhY2NPYmoua2V5LAogICAgICAgICAgICBsYWJlbDogYWNjT2JqLmxhYmVsLAogICAgICAgICAgICBwaWVjZXM6IGFjY09iai5waWVjZXMsCiAgICAgICAgICAgIG9mZnNldFg6IGFjY09iai5vZmZzZXRYIHx8IDAsCiAgICAgICAgICAgIG9mZnNldFk6IGFjY09iai5vZmZzZXRZLAogICAgICAgICAgICBzY2FsZTogYWNjT2JqLnNjYWxlLAogICAgICAgICAgICBhbmltYXRpb246IGFjY09iai5hbmltLAogICAgICAgICAgfTsKICAgICAgICB9CgogICAgICAgIG91dC5wdXNoKGl0ZW0pOwogICAgICB9CiAgICB9CgogICAgcmV0dXJuIG91dDsKICB9CgogIGNvbnN0IFYyNV9JVEVNUyA9IGJ1aWxkVjI1RXhwYW5zaW9uSXRlbXMoKTsKCiAgZnVuY3Rpb24gcmVnaXN0ZXJWMjVDYXRlZ29yaWVzKCkgewogICAgaWYgKCFBcnJheS5pc0FycmF5KGdsb2JhbC5DVl9TSE9QX0NBVEVHT1JJRVMpKSBnbG9iYWwuQ1ZfU0hPUF9DQVRFR09SSUVTID0gW107CiAgICBjb25zdCBieUtleSA9IG5ldyBNYXAoZ2xvYmFsLkNWX1NIT1BfQ0FURUdPUklFUy5tYXAoYyA9PiBbYy5jYXQsIGNdKSk7CiAgICBmb3IgKGNvbnN0IHNwZWMgb2YgVjI1X0NBVEVHT1JZX1NQRUNTKSB7CiAgICAgIGlmIChieUtleS5oYXMoc3BlYy5jYXQpKSB7CiAgICAgICAgY29uc3QgZW50cnkgPSBieUtleS5nZXQoc3BlYy5jYXQpOwogICAgICAgIGVudHJ5LmNvdW50ID0gKGVudHJ5LmNvdW50IHx8IDApICsgc3BlYy5jb3VudDsKICAgICAgfSBlbHNlIHsKICAgICAgICBnbG9iYWwuQ1ZfU0hPUF9DQVRFR09SSUVTLnVuc2hpZnQoewogICAgICAgICAgY2F0OiBzcGVjLmNhdCwKICAgICAgICAgIGxhYmVsOiBzcGVjLmxhYmVsLAogICAgICAgICAgY291bnQ6IHNwZWMuY291bnQsCiAgICAgICAgfSk7CiAgICAgIH0KICAgIH0KICB9CgogIGZ1bmN0aW9uIHJlZ2lzdGVyVjI1VGhlbWVzSW50b0dhbWUoKSB7CiAgICBnbG9iYWwuQ1ZfQUNDRVNTT1JZX1JFR0lTVFJZID0gZ2xvYmFsLkNWX0FDQ0VTU09SWV9SRUdJU1RSWSB8fCB7fTsKICAgIGdsb2JhbC5DVl9CT0FSRF9USEVNRVMgPSBnbG9iYWwuQ1ZfQk9BUkRfVEhFTUVTIHx8IHt9OwogICAgZ2xvYmFsLkNWX1BJRUNFX1RIRU1FUyA9IGdsb2JhbC5DVl9QSUVDRV9USEVNRVMgfHwge307CiAgICBnbG9iYWwuQ1ZfRU5WM0RfVEhFTUVTID0gZ2xvYmFsLkNWX0VOVjNEX1RIRU1FUyB8fCB7fTsKICAgIGdsb2JhbC5DVl9BTklNX1RIRU1FUyA9IGdsb2JhbC5DVl9BTklNX1RIRU1FUyB8fCB7fTsKICAgIGdsb2JhbC5DVl9TT1VORF9QQUNLUyA9IGdsb2JhbC5DVl9TT1VORF9QQUNLUyB8fCB7fTsKICAgIGZvciAoY29uc3QgaXQgb2YgVjI1X0lURU1TKSB7CiAgICAgIGNvbnN0IHBhbCA9IGl0LnBhbGV0dGU7CiAgICAgIGlmIChpdC5jYXQgPT09ICdwaWVjZV9hY2Nlc3NvcnknKSB7CiAgICAgICAgZ2xvYmFsLkNWX0FDQ0VTU09SWV9SRUdJU1RSWVtpdC5yZWZdID0gT2JqZWN0LmFzc2lnbih7CiAgICAgICAgICBpZDogaXQuaWQsCiAgICAgICAgICBuYW1lOiBpdC5uYW1lLAogICAgICAgICAgc2Vhc29uOiBpdC5zZWFzb24sCiAgICAgICAgICBhbmltYXRpb246IGl0LmFuaW1hdGlvblR5cGUsCiAgICAgICAgICBwYWxldHRlOiBwYWwsCiAgICAgICAgfSwgaXQuY29uZmlnLmFjY2Vzc29yeSk7CiAgICAgIH0gZWxzZSBpZiAoaXQuY2F0ID09PSAnYm9hcmQnKSB7CiAgICAgICAgZ2xvYmFsLkNWX0JPQVJEX1RIRU1FU1tpdC5yZWZdID0geyBuYW1lOiBpdC5uYW1lLCBsaWdodDogcGFsLnByaW1hcnksIGRhcms6IHBhbC5zZWNvbmRhcnksIGJnOiBwYWwuYmcsIGl0ZW1JZDogaXQuaWQsIGVkaXRpb246ICdWMjUnIH07CiAgICAgIH0gZWxzZSBpZiAoaXQuY2F0ID09PSAncGllY2VzJykgewogICAgICAgIGdsb2JhbC5DVl9QSUVDRV9USEVNRVNbaXQucmVmXSA9IHsgbmFtZTogaXQubmFtZSwgcHJpbWFyeTogcGFsLnByaW1hcnksIHNlY29uZGFyeTogcGFsLnNlY29uZGFyeSwgaXRlbUlkOiBpdC5pZCwgZWRpdGlvbjogJ1YyNScgfTsKICAgICAgfSBlbHNlIGlmIChpdC5jYXQgPT09ICdlbnYzZCcpIHsKICAgICAgICBnbG9iYWwuQ1ZfRU5WM0RfVEhFTUVTW2l0LnJlZl0gPSB7IG5hbWU6IGl0Lm5hbWUsIGJnOiBwYWwuYmcsIGFjY2VudDogcGFsLmFjY2VudCwgaXRlbUlkOiBpdC5pZCwgZWRpdGlvbjogJ1YyNScgfTsKICAgICAgfSBlbHNlIGlmIChpdC5jYXQgPT09ICdhbmltJyB8fCBpdC5jYXQgPT09ICdjYXB0dXJlX2Z4JyB8fCBpdC5jYXQgPT09ICdjaGVja19meCcgfHwgaXQuY2F0ID09PSAnY2hlY2ttYXRlX2Z4JyB8fCBpdC5jYXQgPT09ICd2aWN0b3J5X2Z4JyB8fCBpdC5jYXQgPT09ICdkZWZlYXRfZngnKSB7CiAgICAgICAgZ2xvYmFsLkNWX0FOSU1fVEhFTUVTW2l0LnJlZl0gPSB7IG5hbWU6IGl0Lm5hbWUsIGNvbG9yOiBwYWwuYWNjZW50LCB0eXBlOiBpdC5hbmltYXRpb25UeXBlLCBpdGVtSWQ6IGl0LmlkLCBlZGl0aW9uOiAnVjI1JyB9OwogICAgICB9IGVsc2UgaWYgKGl0LmNhdCA9PT0gJ3NvdW5kJykgewogICAgICAgIGdsb2JhbC5DVl9TT1VORF9QQUNLU1tpdC5yZWZdID0geyBuYW1lOiBpdC5uYW1lLCBiYXNlRnJlcTogMzIwICsgKChpdC5jb25maWcuc2VlZCAlIDI4MCkpLCBpdGVtSWQ6IGl0LmlkLCBlZGl0aW9uOiAnVjI1JyB9OwogICAgICB9CiAgICB9CiAgfQoKICAKICBmdW5jdGlvbiBlbmZvcmNlVmlwUXVvdGEoaXRlbXMsIHRhcmdldFZpcCkgewogICAgbGV0IHZpcENvdW50ID0gMDsKICAgIGNvbnN0IHN0ZENhbmRpZGF0ZXMgPSBbXTsKICAgIGZvciAobGV0IGkgPSAwOyBpIDwgaXRlbXMubGVuZ3RoOyBpKyspIHsKICAgICAgY29uc3QgaXQgPSBpdGVtc1tpXTsKICAgICAgaWYgKCFpdCkgY29udGludWU7CiAgICAgIGlmIChpdC5wcm9Pbmx5KSB2aXBDb3VudCsrOwogICAgICBlbHNlIHN0ZENhbmRpZGF0ZXMucHVzaChpKTsKICAgIH0KICAgIGlmICh2aXBDb3VudCA8IHRhcmdldFZpcCkgewogICAgICAvLyBQcm9tb3RlIGhpZ2hlc3QtcHJpY2VkIHN0YW5kYXJkIGl0ZW1zIHRvIFZJUC1vbmx5IHVudGlsIGV4YWN0IHRhcmdldFZpcCAoMTQsMDAwKSBpcyByZWFjaGVkCiAgICAgIHN0ZENhbmRpZGF0ZXMuc29ydCgoYSwgYikgPT4gKE51bWJlcihpdGVtc1tiXS5wcmljZSkgfHwgMCkgLSAoTnVtYmVyKGl0ZW1zW2FdLnByaWNlKSB8fCAwKSk7CiAgICAgIGNvbnN0IG5lZWQgPSB0YXJnZXRWaXAgLSB2aXBDb3VudDsKICAgICAgZm9yIChsZXQgayA9IDA7IGsgPCBuZWVkICYmIGsgPCBzdGRDYW5kaWRhdGVzLmxlbmd0aDsgaysrKSB7CiAgICAgICAgaXRlbXNbc3RkQ2FuZGlkYXRlc1trXV0ucHJvT25seSA9IHRydWU7CiAgICAgIH0KICAgIH0gZWxzZSBpZiAodmlwQ291bnQgPiB0YXJnZXRWaXApIHsKICAgICAgLy8gRGVtb3RlIGxvd2VzdC1wcmljZWQgVjI1IGl0ZW1zIGlmIGV2ZXIgYWJvdmUgdGFyZ2V0VmlwCiAgICAgIGNvbnN0IHZpcFYyNSA9IFtdOwogICAgICBmb3IgKGxldCBpID0gMDsgaSA8IGl0ZW1zLmxlbmd0aDsgaSsrKSB7CiAgICAgICAgaWYgKGl0ZW1zW2ldICYmIGl0ZW1zW2ldLnByb09ubHkgJiYgaXRlbXNbaV0uY3YyNSkgdmlwVjI1LnB1c2goaSk7CiAgICAgIH0KICAgICAgdmlwVjI1LnNvcnQoKGEsIGIpID0+IChOdW1iZXIoaXRlbXNbYV0ucHJpY2UpIHx8IDApIC0gKE51bWJlcihpdGVtc1tiXS5wcmljZSkgfHwgMCkpOwogICAgICBjb25zdCBkcm9wID0gdmlwQ291bnQgLSB0YXJnZXRWaXA7CiAgICAgIGZvciAobGV0IGsgPSAwOyBrIDwgZHJvcCAmJiBrIDwgdmlwVjI1Lmxlbmd0aDsgaysrKSB7CiAgICAgICAgaXRlbXNbdmlwVjI1W2tdXS5wcm9Pbmx5ID0gZmFsc2U7CiAgICAgIH0KICAgIH0KICB9CgogIGZ1bmN0aW9uIG1lcmdlVjI1SW50b1Nob3BJdGVtcygpIHsKICAgIGlmICghQXJyYXkuaXNBcnJheShnbG9iYWwuU0hPUF9JVEVNUykpIGdsb2JhbC5TSE9QX0lURU1TID0gW107CiAgICAvLyBGaXJzdCB1cGdyYWRlIGV2ZXJ5IGV4aXN0aW5nIGl0ZW0gaW4tcGxhY2UgKHByZXNlcnZpbmcgSURzICYgb3JkZXIpCiAgICBmb3IgKGxldCBpID0gMDsgaSA8IGdsb2JhbC5TSE9QX0lURU1TLmxlbmd0aDsgaSsrKSB7CiAgICAgIHVwZ3JhZGVFeGlzdGluZ0l0ZW0oZ2xvYmFsLlNIT1BfSVRFTVNbaV0sIGkpOwogICAgfQogICAgY29uc3QgZXhpc3RpbmcgPSBuZXcgU2V0KGdsb2JhbC5TSE9QX0lURU1TLm1hcCh4ID0+IHggJiYgeC5pZCkuZmlsdGVyKEJvb2xlYW4pKTsKICAgIGZvciAoY29uc3QgaXQgb2YgVjI1X0lURU1TKSB7CiAgICAgIGlmIChnbG9iYWwuU0hPUF9JVEVNUy5sZW5ndGggPj0gVEFSR0VUX1RPVEFMKSBicmVhazsKICAgICAgaWYgKCFleGlzdGluZy5oYXMoaXQuaWQpKSB7CiAgICAgICAgZ2xvYmFsLlNIT1BfSVRFTVMucHVzaChpdCk7CiAgICAgICAgZXhpc3RpbmcuYWRkKGl0LmlkKTsKICAgICAgfQogICAgfQogICAgZW5mb3JjZVZpcFF1b3RhKGdsb2JhbC5TSE9QX0lURU1TLCAxNDAwMCk7CiAgICBnbG9iYWwuQ1ZfQ0FUQUxPR18xNjAwMCA9IGdsb2JhbC5TSE9QX0lURU1TOwogICAgZ2xvYmFsLkNWX0NBVEFMT0dfVklQX0NPVU5UID0gMTQwMDA7CiAgICBnbG9iYWwuQ1ZfQ0FUQUxPR19NSU5fUFJJQ0UgPSBNSU5fUFJJQ0U7CiAgICBnbG9iYWwuQ1ZfQ0FUQUxPR19DTEFTU0lGSUNBVElPTlMgPSBSRVFVSVJFRF9DTEFTU0lGSUNBVElPTlMuc2xpY2UoKTsKICB9CgogIGNvbnN0IHByZXZSZWdpc3RlciA9IGdsb2JhbC5jdlJlZ2lzdGVyU2hvcFRoZW1lczsKICBnbG9iYWwuY3ZSZWdpc3RlclNob3BUaGVtZXMgPSBmdW5jdGlvbiAoKSB7CiAgICBpZiAodHlwZW9mIHByZXZSZWdpc3RlciA9PT0gJ2Z1bmN0aW9uJykgcHJldlJlZ2lzdGVyKCk7CiAgICByZWdpc3RlclYyNVRoZW1lc0ludG9HYW1lKCk7CiAgfTsKCiAgcmVnaXN0ZXJWMjVDYXRlZ29yaWVzKCk7CiAgbWVyZ2VWMjVJbnRvU2hvcEl0ZW1zKCk7CiAgcmVnaXN0ZXJWMjVUaGVtZXNJbnRvR2FtZSgpOwoKICBnbG9iYWwuQ1ZfRVhQQU5TSU9OX1YyNSA9IFYyNV9JVEVNUzsKICBnbG9iYWwuQ1ZfQUNDRVNTT1JZX1RZUEVTX1YyNSA9IEFDQ0VTU09SWV9UWVBFUzsKICBnbG9iYWwuQ1ZfU0VBU09OQUxfTU9ERVNfVjI1ID0gWydOb3JtYWwnLCAnQ2hyaXN0bWFzJywgJ0hhbGxvd2VlbicsICdSb3lhbCcsICdNeXRoaWNhbCddOwogIGdsb2JhbC5jdk1lcmdlVjI1Q2F0YWxvZyA9IG1lcmdlVjI1SW50b1Nob3BJdGVtczsKICBnbG9iYWwuY3ZSZWdpc3RlclYyNVRoZW1lcyA9IHJlZ2lzdGVyVjI1VGhlbWVzSW50b0dhbWU7CgogIGlmICh0eXBlb2YgbW9kdWxlICE9PSAndW5kZWZpbmVkJyAmJiBtb2R1bGUuZXhwb3J0cykgewogICAgbW9kdWxlLmV4cG9ydHMgPSB7CiAgICAgIGV4cGFuc2lvbjogVjI1X0lURU1TLAogICAgICB1cGdyYWRlRXhpc3RpbmdJdGVtLAogICAgICBjYXRlZ29yaWVzOiBWMjVfQ0FURUdPUllfU1BFQ1MsCiAgICAgIGFjY2Vzc29yeVR5cGVzOiBBQ0NFU1NPUllfVFlQRVMsCiAgICAgIGNsYXNzaWZpY2F0aW9uczogUkVRVUlSRURfQ0xBU1NJRklDQVRJT05TLAogICAgICBtaW5QcmljZTogTUlOX1BSSUNFLAogICAgICB0YXJnZXRUb3RhbDogVEFSR0VUX1RPVEFMLAogICAgfTsKICB9Cn0pKHR5cGVvZiB3aW5kb3cgIT09ICd1bmRlZmluZWQnID8gd2luZG93IDogZ2xvYmFsVGhpcyk7Cg=='
  };
  let loadedSource = 'disk';
  for (const name of modNames) {
    const diskPath = resolveModPath(name);
    if (diskPath) {
      delete require.cache[require.resolve(diskPath)];
      require(diskPath);
    } else {
      loadedSource = 'embedded';
      const code = Buffer.from(EMBEDDED_CATALOG_B64[name], 'base64').toString('utf8');
      vm.runInThisContext(code, { filename: name });
    }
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
  console.log(`[CHESSVERSE V25] Loaded ${loadedV25} authoritative shop items via ${loadedSource} (14,000 VIP-only, min 5,000 tokens; total catalog: ${Object.keys(map).length})`);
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