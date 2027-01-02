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
  // Authoritative CHESSVERSE V18 + V19 expansion catalog (2,080 items, ALL >= 1,100 tokens)
  const catalogPath = path.join(__dirname, 'data', 'shop-catalog.json');
  if (fs.existsSync(catalogPath)) {
    const raw = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    const items = Array.isArray(raw) ? raw : (raw.items || []);
    let loadedV18V19 = 0;
    for (const it of items) {
      if (!it || !it.id) continue;
      const price = Math.floor(Number(it.price));
      if (!Number.isFinite(price) || price < 1100) continue;
      map[it.id] = {
        price,
        type: it.cat || 'cosmetic',
        proOnly: Boolean(it.proOnly),
        name: it.name || it.id,
        rarity: it.rarity || 'common',
      };
      loadedV18V19++;
    }
    console.log(`[CHESSVERSE V19] Loaded ${loadedV18V19} authoritative V18/V19 shop items (total catalog: ${Object.keys(map).length})`);
  } else {
    // Embedded standalone fallback so V18/V19 items ALWAYS work even if data/shop-catalog.json is omitted
    const EMBEDDED_V18_V19 = {"cv18_pc_001":[2440,0,"pieces","rare"],"cv18_pc_002":[5440,0,"pieces","legendary"],"cv18_pc_003":[4130,1,"pieces","epic"],"cv18_pc_004":[4330,0,"pieces","epic"],"cv18_pc_005":[16030,1,"pieces","exclusive"],"cv18_pc_006":[2020,0,"pieces","uncommon"],"cv18_pc_007":[6420,1,"pieces","legendary"],"cv18_pc_008":[1120,0,"pieces","common"],"cv18_pc_009":[2720,0,"pieces","rare"],"cv18_pc_010":[10010,1,"pieces","mythic"],"cv18_pc_011":[1610,0,"pieces","uncommon"],"cv18_pc_012":[7410,1,"pieces","legendary"],"cv18_pc_013":[1300,0,"pieces","common"],"cv18_pc_014":[4800,1,"pieces","epic"],"cv18_pc_015":[8000,0,"pieces","legendary"],"cv18_pc_016":[2790,1,"pieces","rare"],"cv18_pc_017":[3890,0,"pieces","epic"],"cv18_pc_018":[1480,0,"pieces","common"],"cv18_pc_019":[3380,1,"pieces","rare"],"cv18_pc_020":[5980,0,"pieces","legendary"],"cv18_pc_021":[12180,1,"pieces","mythic"],"cv18_pc_022":[2670,0,"pieces","rare"],"cv18_pc_023":[6570,1,"pieces","legendary"],"cv18_pc_024":[2070,0,"pieces","uncommon"],"cv18_pc_025":[3970,1,"pieces","epic"],"cv18_pc_026":[1450,0,"pieces","common"],"cv18_pc_027":[2360,0,"pieces","rare"],"cv18_pc_028":[7560,1,"pieces","legendary"],"cv18_pc_029":[1650,0,"pieces","uncommon"],"cv18_pc_030":[4950,1,"pieces","epic"],"cv18_pc_031":[1240,0,"pieces","common"],"cv18_pc_032":[21350,1,"pieces","exclusive"],"cv18_pc_033":[5540,0,"pieces","legendary"],"cv18_pc_034":[5740,1,"pieces","legendary"],"cv18_pc_035":[2630,0,"pieces","rare"],"cv18_pc_036":[1420,0,"pieces","common"],"cv18_pc_037":[8330,1,"pieces","mythic"],"cv18_pc_038":[3520,0,"pieces","epic"],"cv18_pc_039":[6720,1,"pieces","legendary"],"cv18_pc_040":[2320,0,"pieces","rare"],"cv18_pc_041":[4120,1,"pieces","epic"],"cv18_pc_042":[2110,0,"pieces","uncommon"],"cv18_pc_043":[2910,1,"pieces","rare"],"cv18_pc_044":[1390,0,"pieces","common"],"cv18_pc_045":[3300,0,"pieces","rare"],"cv18_pc_046":[3500,1,"pieces","rare"],"cv18_pc_047":[1690,0,"pieces","uncommon"],"cv18_pc_048":[10500,1,"pieces","mythic"],"cv18_pc_049":[1170,0,"pieces","common"],"cv18_pc_050":[5890,1,"pieces","legendary"],"cv18_pc_051":[4580,0,"pieces","epic"],"cv18_pc_052":[4780,1,"pieces","epic"],"cv18_pc_053":[2280,0,"pieces","rare"],"cv18_pc_054":[11680,0,"pieces","mythic"],"cv18_pc_055":[6880,1,"pieces","legendary"],"cv18_pc_056":[4070,0,"pieces","epic"],"cv18_pc_057":[4270,1,"pieces","epic"],"cv18_pc_058":[3260,0,"pieces","rare"],"cv18_pc_059":[26670,1,"pieces","exclusive"],"cv18_pc_060":[2150,0,"pieces","uncommon"],"cv18_pc_061":[2550,0,"pieces","rare"],"cv18_pc_062":[2750,1,"pieces","rare"],"cv18_pc_063":[2040,0,"pieces","uncommon"],"cv18_pc_064":[13650,1,"pieces","mythic"],"cv18_pc_065":[1120,0,"pieces","common"],"cv18_pc_066":[6040,1,"pieces","legendary"],"cv18_pc_067":[14240,0,"pieces","mythic"],"cv18_pc_068":[4930,1,"pieces","epic"],"cv18_pc_069":[3630,0,"pieces","epic"],"cv18_pc_070":[1300,0,"pieces","common"],"cv18_pc_071":[4020,1,"pieces","epic"],"cv18_pc_072":[7220,0,"pieces","legendary"],"cv18_pc_073":[2310,1,"pieces","rare"],"cv18_pc_074":[2510,0,"pieces","rare"],"cv18_pc_075":[8820,1,"pieces","mythic"],"cv18_pc_076":[1790,0,"pieces","uncommon"],"cv18_pc_077":[5210,1,"pieces","legendary"],"cv18_pc_078":[1270,0,"pieces","common"],"cv18_pc_079":[3500,0,"pieces","rare"],"cv18_pc_080":[5800,1,"pieces","legendary"],"cv18_bd_001":[2080,0,"board","uncommon"],"cv18_bd_002":[4690,1,"board","epic"],"cv18_bd_003":[1450,0,"board","common"],"cv18_bd_004":[3580,1,"board","epic"],"cv18_bd_005":[6780,0,"board","legendary"],"cv18_bd_006":[16980,1,"board","exclusive"],"cv18_bd_007":[4170,0,"board","epic"],"cv18_bd_008":[1240,0,"board","common"],"cv18_bd_009":[2860,1,"board","rare"],"cv18_bd_010":[4760,0,"board","epic"],"cv18_bd_011":[11970,1,"board","mythic"],"cv18_bd_012":[3450,0,"board","rare"],"cv18_bd_013":[5360,1,"board","legendary"],"cv18_bd_014":[1840,0,"board","uncommon"],"cv18_bd_015":[4250,1,"board","epic"],"cv18_bd_016":[1210,0,"board","common"],"cv18_bd_017":[3140,0,"board","rare"],"cv18_bd_018":[4840,1,"board","epic"],"cv18_bd_019":[2120,0,"board","uncommon"],"cv18_bd_020":[2430,1,"board","rare"],"cv18_bd_021":[1390,0,"board","common"],"cv18_bd_022":[14140,1,"board","mythic"],"cv18_bd_023":[7330,0,"board","legendary"],"cv18_bd_024":[7530,1,"board","legendary"],"cv18_bd_025":[3410,0,"board","rare"],"cv18_bd_026":[14920,0,"board","mythic"],"cv18_bd_027":[5120,1,"board","legendary"],"cv18_bd_028":[3810,0,"board","epic"],"cv18_bd_029":[4000,1,"board","epic"],"cv18_bd_030":[3100,0,"board","rare"],"cv18_bd_031":[4400,1,"board","epic"],"cv18_bd_032":[1880,0,"board","uncommon"],"cv18_bd_033":[4790,0,"board","epic"],"cv18_bd_034":[4990,1,"board","epic"],"cv18_bd_035":[2780,0,"board","rare"],"cv18_bd_036":[2980,1,"board","rare"],"cv18_bd_037":[2160,0,"board","uncommon"],"cv18_bd_038":[10290,1,"board","mythic"],"cv18_bd_039":[1330,0,"board","common"],"cv18_bd_040":[7680,1,"board","legendary"],"cv18_bd_041":[4870,0,"board","epic"],"cv18_bd_042":[1120,0,"board","common"],"cv18_bd_043":[5270,1,"board","legendary"],"cv18_bd_044":[5460,0,"board","legendary"],"cv18_bd_045":[4150,1,"board","epic"],"cv18_bd_046":[4350,0,"board","epic"],"cv18_bd_047":[2540,1,"board","rare"],"cv18_bd_048":[2740,0,"board","rare"],"cv18_bd_049":[12450,1,"board","mythic"],"cv18_bd_050":[1920,0,"board","uncommon"],"cv18_bd_051":[3330,0,"board","rare"],"cv18_bd_052":[26050,1,"board","exclusive"],"cv18_bd_053":[1810,0,"board","uncommon"],"cv18_bd_054":[7430,1,"board","legendary"],"cv18_bd_055":[1270,0,"board","common"],"cv18_bd_056":[4820,1,"board","epic"],"cv18_bd_057":[5020,0,"board","legendary"],"cv18_bd_058":[3710,1,"board","epic"],"cv18_bd_059":[3910,0,"board","epic"],"cv18_bd_060":[1460,0,"board","common"],"cv18_bd_061":[4300,1,"board","epic"],"cv18_bd_062":[6010,0,"board","legendary"],"cv18_bd_063":[3090,1,"board","rare"],"cv18_bd_064":[3290,0,"board","rare"],"cv18_bd_065":[8600,1,"board","mythic"],"cv18_bd_066":[1560,0,"board","uncommon"],"cv18_bd_067":[6990,1,"board","legendary"],"cv18_bd_068":[1430,0,"board","common"],"cv18_bd_069":[2970,0,"board","rare"],"cv18_bd_070":[7580,1,"board","legendary"],"cv18_bd_071":[1850,0,"board","uncommon"],"cv18_bd_072":[4970,1,"board","epic"],"cv18_bd_073":[1210,0,"board","common"],"cv18_bd_074":[2660,1,"board","rare"],"cv18_bd_075":[5570,0,"board","legendary"],"cv18_bd_076":[10770,1,"board","mythic"],"cv18_bd_077":[3250,0,"board","rare"],"cv18_bd_078":[1390,0,"board","common"],"cv18_bd_079":[16360,1,"board","exclusive"],"cv18_bd_080":[3540,0,"board","epic"],"cv18_ev_001":[6750,1,"env3d","legendary"],"cv18_ev_002":[2930,0,"env3d","rare"],"cv18_ev_003":[4130,1,"env3d","epic"],"cv18_ev_004":[1610,0,"env3d","uncommon"],"cv18_ev_005":[4530,0,"env3d","epic"],"cv18_ev_006":[7740,1,"env3d","legendary"],"cv18_ev_007":[2620,0,"env3d","rare"],"cv18_ev_008":[3620,1,"env3d","epic"],"cv18_ev_009":[1890,0,"env3d","uncommon"],"cv18_ev_010":[3210,1,"env3d","rare"],"cv18_ev_011":[1150,0,"env3d","common"],"cv18_ev_012":[13920,1,"env3d","mythic"],"cv18_ev_013":[4600,0,"env3d","epic"],"cv18_ev_014":[1340,0,"env3d","common"],"cv18_ev_015":[14510,1,"env3d","mythic"],"cv18_ev_016":[14710,0,"env3d","mythic"],"cv18_ev_017":[6900,1,"env3d","legendary"],"cv18_ev_018":[4090,0,"env3d","epic"],"cv18_ev_019":[4280,1,"env3d","epic"],"cv18_ev_020":[2580,0,"env3d","rare"],"cv18_ev_021":[2770,1,"env3d","rare"],"cv18_ev_022":[1650,0,"env3d","uncommon"],"cv18_ev_023":[3570,0,"env3d","epic"],"cv18_ev_024":[3770,1,"env3d","epic"],"cv18_ev_025":[1540,0,"env3d","uncommon"],"cv18_ev_026":[21680,1,"env3d","exclusive"],"cv18_ev_027":[1490,0,"env3d","common"],"cv18_ev_028":[6070,1,"env3d","legendary"],"cv18_ev_029":[10270,0,"env3d","mythic"],"cv18_ev_030":[4950,1,"env3d","epic"],"cv18_ev_031":[3650,0,"env3d","epic"],"cv18_ev_032":[1270,0,"env3d","common"],"cv18_ev_033":[7050,1,"env3d","legendary"],"cv18_ev_034":[7250,0,"env3d","legendary"],"cv18_ev_035":[4430,1,"env3d","epic"],"cv18_ev_036":[4630,0,"env3d","epic"],"cv18_ev_037":[3320,1,"env3d","rare"],"cv18_ev_038":[1990,0,"env3d","uncommon"],"cv18_ev_039":[12240,1,"env3d","mythic"],"cv18_ev_040":[1250,0,"env3d","common"],"cv18_ev_041":[2810,0,"env3d","rare"],"cv18_ev_042":[12830,1,"env3d","mythic"],"cv18_ev_043":[1580,0,"env3d","uncommon"],"cv18_ev_044":[6220,1,"env3d","legendary"],"cv18_ev_045":[1430,0,"env3d","common"],"cv18_ev_046":[3600,1,"env3d","epic"],"cv18_ev_047":[6810,0,"env3d","legendary"],"cv18_ev_048":[2890,1,"env3d","rare"],"cv18_ev_049":[4190,0,"env3d","epic"],"cv18_ev_050":[1210,0,"env3d","common"],"cv18_mv_001":[4580,1,"anim","epic"],"cv18_mv_002":[7790,0,"anim","legendary"],"cv18_mv_003":[27000,1,"anim","exclusive"],"cv18_mv_004":[2770,0,"anim","rare"],"cv18_mv_005":[5380,1,"anim","legendary"],"cv18_mv_006":[2040,0,"anim","uncommon"],"cv18_mv_007":[4260,0,"anim","epic"],"cv18_mv_008":[8980,1,"anim","mythic"],"cv18_mv_009":[2450,0,"anim","rare"],"cv18_mv_010":[6370,1,"anim","legendary"],"cv18_mv_011":[1620,0,"anim","uncommon"],"cv18_mv_012":[3750,1,"anim","epic"],"cv18_mv_013":[1370,0,"anim","common"],"cv18_mv_014":[3440,1,"anim","rare"],"cv18_mv_015":[7350,0,"anim","legendary"],"cv18_mv_016":[1900,0,"anim","uncommon"],"cv18_mv_017":[2730,1,"anim","rare"],"cv18_mv_018":[1150,0,"anim","common"],"cv18_mv_019":[11150,1,"anim","mythic"],"cv18_mv_020":[3820,0,"anim","epic"],"cv18_mv_021":[5540,1,"anim","legendary"],"cv18_mv_022":[2410,0,"anim","rare"],"cv18_mv_023":[4410,1,"anim","epic"],"cv18_mv_024":[2080,0,"anim","uncommon"],"cv18_mv_025":[4810,0,"anim","epic"],"cv18_mv_026":[3500,1,"anim","epic"],"cv18_mv_027":[3400,0,"anim","rare"],"cv18_mv_028":[3900,1,"anim","epic"],"cv18_mv_029":[1660,0,"anim","uncommon"],"cv18_mv_030":[17320,1,"anim","exclusive"],"cv18_mv_031":[1300,0,"anim","common"],"cv18_mv_032":[7700,1,"anim","legendary"],"cv18_mv_033":[4880,0,"anim","epic"],"cv18_mv_034":[1490,0,"anim","common"],"cv18_mv_035":[14300,1,"anim","mythic"],"cv18_mv_036":[14500,0,"anim","mythic"],"cv18_mv_037":[5690,1,"anim","legendary"],"cv18_mv_038":[4370,0,"anim","epic"],"cv18_mv_039":[4560,1,"anim","epic"],"cv18_mv_040":[3360,0,"anim","rare"],"cv18_mv_041":[2250,1,"anim","rare"],"cv18_mv_042":[2120,0,"anim","uncommon"],"cv18_mv_043":[2650,0,"anim","rare"],"cv18_mv_044":[2840,1,"anim","rare"],"cv18_mv_045":[2010,0,"anim","uncommon"],"cv18_mv_046":[9470,1,"anim","mythic"],"cv18_mv_047":[1250,0,"anim","common"],"cv18_mv_048":[7850,1,"anim","legendary"],"cv18_mv_049":[10060,0,"anim","mythic"],"cv18_mv_050":[3730,1,"anim","epic"],"cv18_mv_051":[3930,0,"anim","epic"],"cv18_mv_052":[1430,0,"anim","common"],"cv18_mv_053":[4320,1,"anim","epic"],"cv18_mv_054":[6030,0,"anim","legendary"],"cv18_mv_055":[4710,1,"anim","epic"],"cv18_mv_056":[2610,0,"anim","rare"],"cv18_mv_057":[22640,1,"anim","exclusive"],"cv18_mv_058":[1760,0,"anim","uncommon"],"cv18_mv_059":[4000,0,"anim","epic"],"cv18_mv_060":[3390,1,"anim","rare"],"cv18_cp_001":[2290,0,"capture_fx","rare"],"cv18_cp_002":[12620,1,"capture_fx","mythic"],"cv18_cp_003":[2050,0,"capture_fx","uncommon"],"cv18_cp_004":[5000,1,"capture_fx","legendary"],"cv18_cp_005":[1180,0,"capture_fx","common"],"cv18_cp_006":[3880,1,"capture_fx","epic"],"cv18_cp_007":[5590,0,"capture_fx","legendary"],"cv18_cp_008":[1630,0,"capture_fx","uncommon"],"cv18_cp_009":[4470,1,"capture_fx","epic"],"cv18_cp_010":[1370,0,"capture_fx","common"],"cv18_cp_011":[2960,1,"capture_fx","rare"],"cv18_cp_012":[3560,0,"capture_fx","epic"],"cv18_cp_013":[14790,1,"capture_fx","mythic"],"cv18_cp_014":[2250,0,"capture_fx","rare"],"cv18_cp_015":[7170,1,"capture_fx","legendary"],"cv18_cp_016":[1810,0,"capture_fx","uncommon"],"cv18_cp_017":[4550,0,"capture_fx","epic"],"cv18_cp_018":[7760,1,"capture_fx","legendary"],"cv18_cp_019":[3230,0,"capture_fx","rare"],"cv18_cp_020":[3640,1,"capture_fx","epic"],"cv18_cp_021":[2090,0,"capture_fx","uncommon"],"cv18_cp_022":[2520,1,"capture_fx","rare"],"cv18_cp_023":[1120,0,"capture_fx","common"],"cv18_cp_024":[9950,1,"capture_fx","mythic"],"cv18_cp_025":[6140,0,"capture_fx","legendary"],"cv18_cp_026":[1310,0,"capture_fx","common"],"cv18_cp_027":[2210,1,"capture_fx","rare"],"cv18_cp_028":[10740,0,"capture_fx","mythic"],"cv18_cp_029":[10940,1,"capture_fx","mythic"],"cv18_cp_030":[4100,0,"capture_fx","epic"],"cv18_cp_031":[7320,1,"capture_fx","legendary"],"cv18_cp_032":[3190,0,"capture_fx","rare"],"cv18_cp_033":[4700,1,"capture_fx","epic"],"cv18_cp_034":[1850,0,"capture_fx","uncommon"],"cv18_cp_035":[3590,0,"capture_fx","epic"],"cv18_cp_036":[3790,1,"capture_fx","epic"],"cv18_cp_037":[2880,0,"capture_fx","rare"],"cv18_cp_038":[3070,1,"capture_fx","rare"],"cv18_cp_039":[2130,0,"capture_fx","uncommon"],"cv18_cp_040":[13110,1,"capture_fx","mythic"],"cv18_cp_041":[1460,0,"capture_fx","common"],"cv18_cp_042":[6490,1,"capture_fx","legendary"],"cv18_cp_043":[3660,0,"capture_fx","epic"],"cv18_cp_044":[1250,0,"capture_fx","common"],"cv18_cp_045":[7080,1,"capture_fx","legendary"],"cv18_cp_046":[7280,0,"capture_fx","legendary"],"cv18_cp_047":[4450,1,"capture_fx","epic"],"cv18_cp_048":[4650,0,"capture_fx","epic"],"cv18_cp_049":[2640,1,"capture_fx","rare"],"cv18_cp_050":[2840,0,"capture_fx","rare"],"cv18_cp_051":[5260,0,"capture_fx","legendary"],"cv18_cp_052":[3940,1,"capture_fx","epic"],"cv18_cp_053":[3430,0,"capture_fx","rare"],"cv18_cp_054":[2320,1,"capture_fx","rare"],"cv18_cp_055":[1780,0,"capture_fx","uncommon"],"cv18_ck_001":[6240,1,"check_fx","legendary"],"cv18_ck_002":[1400,0,"check_fx","common"],"cv18_ck_003":[6640,1,"check_fx","legendary"],"cv18_ck_004":[6840,0,"check_fx","legendary"],"cv18_ck_005":[2060,0,"check_fx","uncommon"],"cv18_ck_006":[7230,1,"check_fx","legendary"],"cv18_ck_007":[1180,0,"check_fx","common"],"cv18_ck_008":[4600,1,"check_fx","epic"],"cv18_ck_009":[7820,0,"check_fx","legendary"],"cv18_ck_010":[3190,1,"check_fx","rare"],"cv18_ck_011":[3390,0,"check_fx","rare"],"cv18_ck_012":[11420,1,"check_fx","mythic"],"cv18_ck_013":[1530,0,"check_fx","uncommon"],"cv18_ck_014":[4280,0,"check_fx","epic"],"cv18_ck_015":[22020,1,"check_fx","exclusive"],"cv18_ck_016":[3070,0,"check_fx","rare"],"cv18_ck_017":[6400,1,"check_fx","legendary"],"cv18_ck_018":[1820,0,"check_fx","uncommon"],"cv18_ck_019":[3770,1,"check_fx","epic"],"cv18_ck_020":[1340,0,"check_fx","common"],"cv18_ck_021":[2750,1,"check_fx","rare"],"cv18_ck_022":[7380,0,"check_fx","legendary"],"cv18_ck_023":[2100,0,"check_fx","uncommon"],"cv18_ck_024":[4750,1,"check_fx","epic"],"cv18_ck_025":[1120,0,"check_fx","common"],"cv18_ck_026":[2440,1,"check_fx","rare"],"cv18_ck_027":[3840,0,"check_fx","epic"],"cv18_ck_028":[5560,1,"check_fx","legendary"],"cv18_ck_029":[3030,0,"check_fx","rare"],"cv18_ck_030":[5960,1,"check_fx","legendary"],"cv18_ck_031":[1580,0,"check_fx","uncommon"],"cv18_ck_032":[4830,0,"check_fx","epic"],"cv18_ck_033":[6550,1,"check_fx","legendary"],"cv18_ck_034":[2710,0,"check_fx","rare"],"cv18_ck_035":[3920,1,"check_fx","epic"],"cv18_ck_036":[1860,0,"check_fx","uncommon"],"cv18_ck_037":[3300,1,"check_fx","rare"],"cv18_ck_038":[1280,0,"check_fx","common"],"cv18_ck_039":[9740,1,"check_fx","mythic"],"cv18_ck_040":[4900,0,"check_fx","epic"],"cv18_ck_041":[1470,0,"check_fx","common"],"cv18_ck_042":[27340,1,"check_fx","exclusive"],"cv18_ck_043":[10530,0,"check_fx","mythic"],"cv18_ck_044":[5710,1,"check_fx","legendary"],"cv18_ck_045":[4390,0,"check_fx","epic"],"cv18_cm_001":[4580,1,"checkmate_fx","epic"],"cv18_cm_002":[2670,0,"checkmate_fx","rare"],"cv18_cm_003":[6500,0,"checkmate_fx","legendary"],"cv18_cm_004":[6700,1,"checkmate_fx","legendary"],"cv18_cm_005":[3870,0,"checkmate_fx","epic"],"cv18_cm_006":[4070,1,"checkmate_fx","epic"],"cv18_cm_007":[1510,0,"checkmate_fx","uncommon"],"cv18_cm_008":[29510,1,"checkmate_fx","exclusive"],"cv18_cm_009":[1220,0,"checkmate_fx","common"],"cv18_cm_010":[7880,1,"checkmate_fx","legendary"],"cv18_cm_011":[13090,0,"checkmate_fx","mythic"],"cv18_cm_012":[1790,0,"checkmate_fx","uncommon"],"cv18_cm_013":[13480,1,"checkmate_fx","mythic"],"cv18_cm_014":[1400,0,"checkmate_fx","common"],"cv18_cm_015":[5860,1,"checkmate_fx","legendary"],"cv18_cm_016":[6060,0,"checkmate_fx","legendary"],"cv18_cm_017":[4730,1,"checkmate_fx","epic"],"cv18_cm_018":[4930,0,"checkmate_fx","epic"],"cv18_cm_019":[3420,1,"checkmate_fx","rare"],"cv18_cm_020":[1960,0,"checkmate_fx","uncommon"],"cv18_cm_021":[7050,0,"checkmate_fx","legendary"],"cv18_cm_022":[2710,1,"checkmate_fx","rare"],"cv18_cm_023":[2910,0,"checkmate_fx","rare"],"cv18_cm_024":[8650,1,"checkmate_fx","mythic"],"cv18_cm_025":[1550,0,"checkmate_fx","uncommon"],"cv18_cm_026":[5030,1,"checkmate_fx","legendary"],"cv18_cm_027":[1160,0,"checkmate_fx","common"],"cv18_cm_028":[3900,1,"checkmate_fx","epic"],"cv18_cm_029":[5620,0,"checkmate_fx","legendary"],"cv18_cm_030":[1830,0,"checkmate_fx","uncommon"],"cv18_cm_031":[6010,1,"checkmate_fx","legendary"],"cv18_cm_032":[1340,0,"checkmate_fx","common"],"cv18_cm_033":[4880,1,"checkmate_fx","epic"],"cv18_cm_034":[6610,0,"checkmate_fx","legendary"],"cv18_cm_035":[19820,1,"checkmate_fx","exclusive"],"cv18_cm_036":[2860,0,"checkmate_fx","rare"],"cv18_cm_037":[7200,1,"checkmate_fx","legendary"],"cv18_cm_038":[2010,0,"checkmate_fx","uncommon"],"cv18_cm_039":[4560,0,"checkmate_fx","epic"],"cv18_cm_040":[11800,1,"checkmate_fx","mythic"],"cv18_cm_041":[2550,0,"checkmate_fx","rare"],"cv18_cm_042":[5180,1,"checkmate_fx","legendary"],"cv18_cm_043":[1590,0,"checkmate_fx","uncommon"],"cv18_cm_044":[4050,1,"checkmate_fx","epic"],"cv18_cm_045":[1500,0,"checkmate_fx","common"],"cv18_vx_001":[2230,1,"victory_fx","rare"],"cv18_vx_002":[6170,0,"victory_fx","legendary"],"cv18_vx_003":[1870,0,"victory_fx","uncommon"],"cv18_vx_004":[2820,1,"victory_fx","rare"],"cv18_vx_005":[1280,0,"victory_fx","common"],"cv18_vx_006":[13970,1,"victory_fx","mythic"],"cv18_vx_007":[4120,0,"victory_fx","epic"],"cv18_vx_008":[7350,1,"victory_fx","legendary"],"cv18_vx_009":[2510,0,"victory_fx","rare"],"cv18_vx_010":[7740,0,"victory_fx","legendary"],"cv18_vx_011":[7940,1,"victory_fx","legendary"],"cv18_vx_012":[3610,0,"victory_fx","epic"],"cv18_vx_013":[5330,1,"victory_fx","legendary"],"cv18_vx_014":[3490,0,"victory_fx","rare"],"cv18_vx_015":[4200,1,"victory_fx","epic"],"cv18_vx_016":[1630,0,"victory_fx","uncommon"],"cv18_vx_017":[25140,1,"victory_fx","exclusive"],"cv18_vx_018":[1430,0,"victory_fx","common"],"cv18_vx_019":[1520,0,"victory_fx","uncommon"],"cv18_vx_020":[3370,1,"victory_fx","rare"],"cv18_vx_021":[1220,0,"victory_fx","common"],"cv18_vx_022":[10120,1,"victory_fx","mythic"],"cv18_vx_023":[10320,0,"victory_fx","mythic"],"cv18_vx_024":[7500,1,"victory_fx","legendary"],"cv18_vx_025":[4670,0,"victory_fx","epic"],"cv18_vx_026":[4860,1,"victory_fx","epic"],"cv18_vx_027":[3450,0,"victory_fx","rare"],"cv18_vx_028":[5290,0,"victory_fx","legendary"],"cv18_vx_029":[3950,1,"victory_fx","epic"],"cv18_vx_030":[2740,0,"victory_fx","rare"],"cv18_vx_031":[2940,1,"victory_fx","rare"],"cv18_vx_032":[1980,0,"victory_fx","uncommon"],"cv18_vx_033":[12290,1,"victory_fx","mythic"],"cv18_vx_034":[1380,0,"victory_fx","common"],"cv18_vx_035":[6660,1,"victory_fx","legendary"],"cv18_vx_036":[12880,0,"victory_fx","mythic"],"cv18_vx_037":[1560,0,"victory_fx","uncommon"],"cv18_vx_038":[7260,1,"victory_fx","legendary"],"cv18_vx_039":[1160,0,"victory_fx","common"],"cv18_vx_040":[7650,1,"victory_fx","legendary"],"cv18_vx_041":[7850,0,"victory_fx","legendary"],"cv18_vx_042":[3510,1,"victory_fx","epic"],"cv18_vx_043":[2700,0,"victory_fx","rare"],"cv18_vx_044":[15460,1,"victory_fx","exclusive"],"cv18_vx_045":[1730,0,"victory_fx","uncommon"],"cv18_df_001":[4300,0,"defeat_fx","epic"],"cv18_df_002":[3490,1,"defeat_fx","rare"],"cv18_df_003":[2380,0,"defeat_fx","rare"],"cv18_df_004":[8440,1,"defeat_fx","mythic"],"cv18_df_005":[2020,0,"defeat_fx","uncommon"],"cv18_df_006":[6820,1,"defeat_fx","legendary"],"cv18_df_007":[1310,0,"defeat_fx","common"],"cv18_df_008":[4180,1,"defeat_fx","epic"],"cv18_df_009":[7410,0,"defeat_fx","legendary"],"cv18_df_010":[1600,0,"defeat_fx","uncommon"],"cv18_df_011":[4770,1,"defeat_fx","epic"],"cv18_df_012":[1500,0,"defeat_fx","common"],"cv18_df_013":[3050,1,"defeat_fx","rare"],"cv18_df_014":[3860,0,"defeat_fx","epic"],"cv18_df_015":[10610,1,"defeat_fx","mythic"],"cv18_df_016":[2340,0,"defeat_fx","rare"],"cv18_df_017":[11000,0,"defeat_fx","mythic"],"cv18_df_018":[19200,1,"defeat_fx","exclusive"],"cv18_df_019":[4840,0,"defeat_fx","epic"],"cv18_df_020":[6570,1,"defeat_fx","legendary"],"cv18_df_021":[3330,0,"defeat_fx","rare"],"cv18_df_022":[3930,1,"defeat_fx","epic"],"cv18_df_023":[2060,0,"defeat_fx","uncommon"],"cv18_df_024":[4330,1,"defeat_fx","epic"],"cv18_df_025":[1250,0,"defeat_fx","common"],"cv18_df_026":[1950,0,"defeat_fx","uncommon"],"cv18_df_027":[4920,1,"defeat_fx","epic"],"cv18_df_028":[1440,0,"defeat_fx","common"],"cv18_df_029":[2300,1,"defeat_fx","rare"],"cv18_df_030":[13560,0,"defeat_fx","mythic"],"cv18_df_031":[13760,1,"defeat_fx","mythic"],"cv18_df_032":[4400,0,"defeat_fx","epic"],"cv18_df_033":[6130,1,"defeat_fx","legendary"],"cv18_df_034":[3290,0,"defeat_fx","rare"],"cv18_df_035":[6530,0,"defeat_fx","legendary"],"cv18_fr_001":[6720,1,"frame","legendary"],"cv18_fr_002":[3890,0,"frame","epic"],"cv18_fr_003":[4080,1,"frame","epic"],"cv18_fr_004":[2970,0,"frame","rare"],"cv18_fr_005":[3170,1,"frame","rare"],"cv18_fr_006":[2100,0,"frame","uncommon"],"cv18_fr_007":[8920,1,"frame","mythic"],"cv18_fr_008":[1190,0,"frame","common"],"cv18_fr_009":[1990,0,"frame","uncommon"],"cv18_fr_010":[24520,1,"frame","exclusive"],"cv18_fr_011":[1380,0,"frame","common"],"cv18_fr_012":[5890,1,"frame","legendary"],"cv18_fr_013":[6090,0,"frame","legendary"],"cv18_fr_014":[4750,1,"frame","epic"],"cv18_fr_015":[4950,0,"frame","epic"],"cv18_fr_016":[3640,1,"frame","epic"],"cv18_fr_017":[2930,0,"frame","rare"],"cv18_fr_018":[7070,0,"frame","legendary"],"cv18_fr_019":[4230,1,"frame","epic"],"cv18_fr_020":[2220,0,"frame","rare"],"cv18_fr_021":[2420,1,"frame","rare"],"cv18_fr_022":[1750,0,"frame","uncommon"],"cv18_fr_023":[12080,1,"frame","mythic"],"cv18_fr_024":[1130,0,"frame","common"],"cv18_fr_025":[5450,1,"frame","legendary"],"cv18_fr_026":[5650,0,"frame","legendary"],"cv18_fr_027":[2030,0,"frame","uncommon"],"cv18_fr_028":[6040,1,"frame","legendary"],"cv18_fr_029":[1310,0,"frame","common"],"cv18_fr_030":[4900,1,"frame","epic"],"cv18_fr_031":[6630,0,"frame","legendary"],"cv18_fr_032":[3280,1,"frame","rare"],"cv18_fr_033":[3480,0,"frame","rare"],"cv18_fr_034":[1500,0,"frame","common"],"cv18_fr_035":[4380,1,"frame","epic"],"cv18_fr_036":[4580,0,"frame","epic"],"cv18_fr_037":[29840,1,"frame","exclusive"],"cv18_fr_038":[3160,0,"frame","rare"],"cv18_fr_039":[5210,1,"frame","legendary"],"cv18_fr_040":[1790,0,"frame","uncommon"],"cv18_fr_041":[4070,1,"frame","epic"],"cv18_fr_042":[1470,0,"frame","common"],"cv18_fr_043":[2850,0,"frame","rare"],"cv18_fr_044":[6190,1,"frame","legendary"],"cv18_fr_045":[2070,0,"frame","uncommon"],"cv18_fr_046":[3550,1,"frame","epic"],"cv18_fr_047":[1250,0,"frame","common"],"cv18_fr_048":[2530,1,"frame","rare"],"cv18_fr_049":[4140,0,"frame","epic"],"cv18_fr_050":[10390,1,"frame","mythic"],"cv18_fr_051":[3120,0,"frame","rare"],"cv18_fr_052":[10790,0,"frame","mythic"],"cv18_fr_053":[10980,1,"frame","mythic"],"cv18_fr_054":[3620,0,"frame","epic"],"cv18_fr_055":[5360,1,"frame","legendary"],"cv18_av_001":[2810,0,"avatar","rare"],"cv18_av_002":[4220,1,"avatar","epic"],"cv18_av_003":[1830,0,"avatar","uncommon"],"cv18_av_004":[3400,1,"avatar","rare"],"cv18_av_005":[1410,0,"avatar","common"],"cv18_av_006":[1720,0,"avatar","uncommon"],"cv18_av_007":[3700,1,"avatar","epic"],"cv18_av_008":[1200,0,"avatar","common"],"cv18_av_009":[20160,1,"avatar","exclusive"],"cv18_av_010":[13350,0,"avatar","mythic"],"cv18_av_011":[7520,1,"avatar","legendary"],"cv18_av_012":[4680,0,"avatar","epic"],"cv18_av_013":[4880,1,"avatar","epic"],"cv18_av_014":[2770,0,"avatar","rare"],"cv18_av_015":[5310,0,"avatar","legendary"],"cv18_av_016":[5510,1,"avatar","legendary"],"cv18_av_017":[4170,0,"avatar","epic"],"cv18_av_018":[4370,1,"avatar","epic"],"cv18_av_019":[2180,0,"avatar","uncommon"],"cv18_av_020":[2650,1,"avatar","rare"],"cv18_av_021":[1350,0,"avatar","common"],"cv18_av_022":[8710,1,"avatar","mythic"],"cv18_av_023":[8910,0,"avatar","mythic"],"cv18_av_024":[1760,0,"avatar","uncommon"],"cv18_av_025":[9300,1,"avatar","mythic"],"cv18_av_026":[1130,0,"avatar","common"],"cv18_av_027":[7680,1,"avatar","legendary"],"cv18_av_028":[7870,0,"avatar","legendary"],"cv18_av_029":[3530,1,"avatar","epic"],"cv18_av_030":[3730,0,"avatar","epic"],"cv18_av_031":[1320,0,"avatar","common"],"cv18_av_032":[4120,1,"avatar","epic"],"cv18_av_033":[5860,0,"avatar","legendary"],"cv18_av_034":[4520,1,"avatar","epic"],"cv18_av_035":[3000,0,"avatar","rare"],"cv18_av_036":[25480,1,"avatar","exclusive"],"cv18_av_037":[1520,0,"avatar","uncommon"],"cv18_av_038":[6840,1,"avatar","legendary"],"cv18_av_039":[1290,0,"avatar","common"],"cv18_av_040":[2680,0,"avatar","rare"],"cv18_av_041":[12450,1,"avatar","mythic"],"cv18_av_042":[1800,0,"avatar","uncommon"],"cv18_av_043":[7830,1,"avatar","legendary"],"cv18_av_044":[1470,0,"avatar","common"],"cv18_av_045":[3680,1,"avatar","epic"],"cv18_av_046":[5420,0,"avatar","legendary"],"cv18_av_047":[2760,1,"avatar","rare"],"cv18_av_048":[2960,0,"avatar","rare"],"cv18_av_049":[1250,0,"avatar","common"],"cv18_av_050":[3350,1,"avatar","rare"],"cv18_av_051":[4860,0,"avatar","epic"],"cv18_av_052":[14620,1,"avatar","mythic"],"cv18_av_053":[2640,0,"avatar","rare"],"cv18_av_054":[6990,1,"avatar","legendary"],"cv18_av_055":[1560,0,"avatar","uncommon"],"cv18_np_001":[4350,1,"nameplate","epic"],"cv18_np_002":[1220,0,"nameplate","common"],"cv18_np_003":[2330,0,"nameplate","rare"],"cv18_np_004":[4940,1,"nameplate","epic"],"cv18_np_005":[1840,0,"nameplate","uncommon"],"cv18_np_006":[3830,1,"nameplate","epic"],"cv18_np_007":[1410,0,"nameplate","common"],"cv18_np_008":[15800,1,"nameplate","exclusive"],"cv18_np_009":[4420,0,"nameplate","epic"],"cv18_np_010":[6160,1,"nameplate","legendary"],"cv18_np_011":[2600,0,"nameplate","rare"],"cv18_np_012":[6550,0,"nameplate","legendary"],"cv18_np_013":[10770,1,"nameplate","mythic"],"cv18_np_014":[3910,0,"nameplate","epic"],"cv18_np_015":[7140,1,"nameplate","legendary"],"cv18_np_016":[2290,0,"nameplate","rare"],"cv18_np_017":[4500,1,"nameplate","epic"],"cv18_np_018":[1600,0,"nameplate","uncommon"],"cv18_np_019":[2880,1,"nameplate","rare"],"cv18_np_020":[1160,0,"nameplate","common"],"cv18_np_021":[2190,0,"nameplate","uncommon"],"cv18_np_022":[3470,1,"nameplate","rare"],"cv18_np_023":[1350,0,"nameplate","common"],"cv18_np_024":[12940,1,"nameplate","mythic"],"cv18_np_025":[13140,0,"nameplate","mythic"],"cv18_np_026":[6310,1,"nameplate","legendary"],"cv18_np_027":[4970,0,"nameplate","epic"],"cv18_np_028":[1130,0,"nameplate","common"],"cv18_np_029":[6900,1,"nameplate","legendary"],"cv18_np_030":[7100,0,"nameplate","legendary"],"cv18_np_031":[4250,1,"nameplate","epic"],"cv18_np_032":[2840,0,"nameplate","rare"],"cv18_np_033":[4650,1,"nameplate","epic"],"cv18_np_034":[1950,0,"nameplate","uncommon"],"cv18_np_035":[21120,1,"nameplate","exclusive"],"cv18_np_036":[1110,0,"nameplate","common"],"cv18_np_037":[2520,0,"nameplate","rare"],"cv18_np_038":[2720,1,"nameplate","rare"],"cv18_np_039":[1530,0,"nameplate","uncommon"],"cv18_np_040":[9090,1,"nameplate","mythic"],"cv18_np_041":[1290,0,"nameplate","common"],"cv18_np_042":[6460,1,"nameplate","legendary"],"cv18_np_043":[6660,0,"nameplate","legendary"],"cv18_np_044":[3810,1,"nameplate","epic"],"cv18_np_045":[2800,0,"nameplate","rare"],"cv18_np_046":[1470,0,"nameplate","common"],"cv18_np_047":[4400,1,"nameplate","epic"],"cv18_np_048":[4600,0,"nameplate","epic"],"cv18_np_049":[2280,1,"nameplate","rare"],"cv18_np_050":[2480,0,"nameplate","rare"],"cv18_bg_001":[11260,1,"badge","mythic"],"cv18_bg_002":[1990,0,"badge","uncommon"],"cv18_bg_003":[5630,1,"badge","legendary"],"cv18_bg_004":[1440,0,"badge","common"],"cv18_bg_005":[3460,0,"badge","rare"],"cv18_bg_006":[6220,1,"badge","legendary"],"cv18_bg_007":[1570,0,"badge","uncommon"],"cv18_bg_008":[3570,1,"badge","epic"],"cv18_bg_009":[1230,0,"badge","common"],"cv18_bg_010":[3960,1,"badge","epic"],"cv18_bg_011":[4160,0,"badge","epic"],"cv18_bg_012":[26430,1,"badge","exclusive"],"cv18_bg_013":[2440,0,"badge","rare"],"cv18_bg_014":[13820,0,"badge","mythic"],"cv18_bg_015":[2830,1,"badge","rare"],"cv18_bg_016":[3640,0,"badge","epic"],"cv18_bg_017":[14410,1,"badge","mythic"],"cv18_bg_018":[3420,0,"badge","rare"],"cv18_bg_019":[5780,1,"badge","legendary"],"cv18_bg_020":[2030,0,"badge","uncommon"],"cv18_bg_021":[4630,1,"badge","epic"],"cv18_bg_022":[1380,0,"badge","common"],"cv18_bg_023":[1920,0,"badge","uncommon"],"cv18_bg_024":[3720,1,"badge","epic"],"cv18_bg_025":[1170,0,"badge","common"],"cv18_bg_026":[2400,1,"badge","rare"],"cv18_bg_027":[9380,0,"badge","mythic"],"cv18_bg_028":[9580,1,"badge","mythic"],"cv18_bg_029":[4700,0,"badge","epic"],"cv18_bg_030":[1350,0,"badge","common"],"cv18_bg_031":[15180,1,"badge","exclusive"],"cv18_bg_032":[5340,0,"badge","legendary"],"cv18_bg_033":[5530,1,"badge","legendary"],"cv18_bg_034":[4190,0,"badge","epic"],"cv18_bg_035":[4380,1,"badge","epic"],"cv18_bg_036":[3070,0,"badge","rare"],"cv18_bg_037":[3260,1,"badge","rare"],"cv18_bg_038":[2070,0,"badge","uncommon"],"cv18_bg_039":[2360,0,"badge","rare"],"cv18_bg_040":[3870,1,"badge","epic"],"cv18_bg_041":[1960,0,"badge","uncommon"],"cv18_bg_042":[2950,1,"badge","rare"],"cv18_bg_043":[1110,0,"badge","common"],"cv18_bg_044":[12730,1,"badge","mythic"],"cv18_bg_045":[7900,0,"badge","legendary"],"cv18_bg_046":[5090,1,"badge","legendary"],"cv18_bg_047":[3750,0,"badge","epic"],"cv18_bg_048":[1290,0,"badge","common"],"cv18_bg_049":[5690,1,"badge","legendary"],"cv18_bg_050":[5880,0,"badge","legendary"],"cv18_un_001":[4530,1,"username_fx","epic"],"cv18_un_002":[2320,0,"username_fx","rare"],"cv18_un_003":[2510,1,"username_fx","rare"],"cv18_un_004":[1720,0,"username_fx","uncommon"],"cv18_un_005":[14890,1,"username_fx","mythic"],"cv18_un_006":[1260,0,"username_fx","common"],"cv18_un_007":[3300,0,"username_fx","rare"],"cv18_un_008":[20500,1,"username_fx","exclusive"],"cv18_un_009":[2000,0,"username_fx","uncommon"],"cv18_un_010":[7850,1,"username_fx","legendary"],"cv18_un_011":[1440,0,"username_fx","common"],"cv18_un_012":[3700,1,"username_fx","epic"],"cv18_un_013":[5440,0,"username_fx","legendary"],"cv18_un_014":[3380,1,"username_fx","rare"],"cv18_un_015":[2270,0,"username_fx","rare"],"cv18_un_016":[1230,0,"username_fx","common"],"cv18_un_017":[4680,1,"username_fx","epic"],"cv18_un_018":[4880,0,"username_fx","epic"],"cv18_un_019":[3060,1,"username_fx","rare"],"cv18_un_020":[3260,0,"username_fx","rare"],"cv18_un_021":[7020,1,"username_fx","legendary"],"cv18_un_022":[1760,0,"username_fx","uncommon"],"cv18_un_023":[7410,1,"username_fx","legendary"],"cv18_un_024":[1200,0,"username_fx","common"],"cv18_un_025":[2940,0,"username_fx","rare"],"cv18_un_026":[5000,1,"username_fx","legendary"],"cv18_un_027":[2040,0,"username_fx","uncommon"],"cv18_un_028":[3850,1,"username_fx","epic"],"cv18_un_029":[1380,0,"username_fx","common"],"cv18_un_030":[2630,1,"username_fx","rare"],"cv18_un_031":[4440,0,"username_fx","epic"],"cv18_un_032":[1170,0,"username_fx","common"],"cv18_un_033":[4830,1,"username_fx","epic"],"cv18_un_034":[13610,0,"username_fx","mythic"],"cv18_un_035":[25810,1,"username_fx","exclusive"],"cv18_un_036":[3920,0,"username_fx","epic"],"cv18_un_037":[7170,1,"username_fx","legendary"],"cv18_un_038":[2900,0,"username_fx","rare"],"cv18_un_039":[4510,1,"username_fx","epic"],"cv18_un_040":[1800,0,"username_fx","uncommon"],"cv18_un_041":[3490,0,"username_fx","rare"],"cv18_un_042":[5150,1,"username_fx","legendary"],"cv18_un_043":[1690,0,"username_fx","uncommon"],"cv18_un_044":[4000,1,"username_fx","epic"],"cv18_un_045":[1330,0,"username_fx","common"],"cv18_bk_001":[3180,1,"background","rare"],"cv18_bk_002":[9170,0,"background","mythic"],"cv18_bk_003":[6340,1,"background","legendary"],"cv18_bk_004":[4980,0,"background","epic"],"cv18_bk_005":[1110,0,"background","common"],"cv18_bk_006":[9950,1,"background","mythic"],"cv18_bk_007":[7120,0,"background","legendary"],"cv18_bk_008":[7320,1,"background","legendary"],"cv18_bk_009":[4470,0,"background","epic"],"cv18_bk_010":[4660,1,"background","epic"],"cv18_bk_011":[2150,0,"background","uncommon"],"cv18_bk_012":[2740,1,"background","rare"],"cv18_bk_013":[1480,0,"background","common"],"cv18_bk_014":[3140,0,"background","rare"],"cv18_bk_015":[4150,1,"background","epic"],"cv18_bk_016":[1730,0,"background","uncommon"],"cv18_bk_017":[16130,1,"background","exclusive"],"cv18_bk_018":[1260,0,"background","common"],"cv18_bk_019":[6490,1,"background","legendary"],"cv18_bk_020":[6680,0,"background","legendary"],"cv18_bk_021":[3830,1,"background","epic"],"cv18_bk_022":[4030,0,"background","epic"],"cv18_bk_023":[1450,0,"background","common"],"cv18_bk_024":[7470,1,"background","legendary"],"cv18_bk_025":[7670,0,"background","legendary"],"cv18_bk_026":[4810,1,"background","epic"],"cv18_bk_027":[3100,0,"background","rare"],"cv18_bk_028":[18300,1,"background","exclusive"],"cv18_bk_029":[2190,0,"background","uncommon"],"cv18_bk_030":[5650,1,"background","legendary"],"cv18_bk_031":[1420,0,"background","common"],"cv18_bk_032":[2780,0,"background","rare"],"cv18_bk_033":[8270,1,"background","mythic"],"cv18_bk_034":[1770,0,"background","uncommon"],"cv18_bk_035":[6640,1,"background","legendary"],"cv18_bk_036":[1200,0,"background","common"],"cv18_bk_037":[3980,1,"background","epic"],"cv18_bk_038":[7230,0,"background","legendary"],"cv18_bk_039":[2060,0,"background","uncommon"],"cv18_bk_040":[4570,1,"background","epic"],"cv18_bk_041":[1380,0,"background","common"],"cv18_bk_042":[3450,1,"background","rare"],"cv18_bk_043":[3660,0,"background","epic"],"cv18_bk_044":[10440,1,"background","mythic"],"cv18_bk_045":[2740,0,"background","rare"],"cv18_bl_001":[5800,1,"board_lighting","legendary"],"cv18_bl_002":[1530,0,"board_lighting","uncommon"],"cv18_bl_003":[4650,0,"board_lighting","epic"],"cv18_bl_004":[11420,1,"board_lighting","mythic"],"cv18_bl_005":[2420,0,"board_lighting","rare"],"cv18_bl_006":[6790,1,"board_lighting","legendary"],"cv18_bl_007":[1810,0,"board_lighting","uncommon"],"cv18_bl_008":[4130,1,"board_lighting","epic"],"cv18_bl_009":[1140,0,"board_lighting","common"],"cv18_bl_010":[23620,1,"board_lighting","exclusive"],"cv18_bl_011":[4720,0,"board_lighting","epic"],"cv18_bl_012":[1330,0,"board_lighting","common"],"cv18_bl_013":[2700,1,"board_lighting","rare"],"cv18_bl_014":[5360,0,"board_lighting","legendary"],"cv18_bl_015":[13590,1,"board_lighting","mythic"],"cv18_bl_016":[4200,0,"board_lighting","epic"],"cv18_bl_017":[5950,1,"board_lighting","legendary"],"cv18_bl_018":[2380,0,"board_lighting","rare"],"cv18_bl_019":[4800,1,"board_lighting","epic"],"cv18_bl_020":[1570,0,"board_lighting","uncommon"],"cv18_bl_021":[2970,0,"board_lighting","rare"],"cv18_bl_022":[3890,1,"board_lighting","epic"],"cv18_bl_023":[2160,0,"board_lighting","uncommon"],"cv18_bl_024":[2260,1,"board_lighting","rare"],"cv18_bl_025":[1480,0,"board_lighting","common"],"cv18_bl_026":[8760,1,"board_lighting","mythic"],"cv18_bl_027":[8950,0,"board_lighting","mythic"],"cv18_bl_028":[5120,1,"board_lighting","legendary"],"cv18_bl_029":[3760,0,"board_lighting","epic"],"cv18_bl_030":[1260,0,"board_lighting","common"],"cv18_bl_031":[5710,1,"board_lighting","legendary"],"cv18_bl_032":[5910,0,"board_lighting","legendary"],"cv18_bl_033":[6110,1,"board_lighting","legendary"],"cv18_bl_034":[2930,0,"board_lighting","rare"],"cv18_bl_035":[4950,1,"board_lighting","epic"],"cv18_bl_036":[1920,0,"board_lighting","uncommon"],"cv18_bl_037":[28940,1,"board_lighting","exclusive"],"cv18_bl_038":[1240,0,"board_lighting","common"],"cv18_bl_039":[2620,0,"board_lighting","rare"],"cv18_bl_040":[2810,1,"board_lighting","rare"],"cv18_sd_001":[1500,0,"sound","uncommon"],"cv18_sd_002":[11910,1,"sound","mythic"],"cv18_sd_003":[1420,0,"sound","common"],"cv18_sd_004":[5270,1,"sound","legendary"],"cv18_sd_005":[5470,0,"sound","legendary"],"cv18_sd_006":[1780,0,"sound","uncommon"],"cv18_sd_007":[5860,1,"sound","legendary"],"cv18_sd_008":[1200,0,"sound","common"],"cv18_sd_009":[4700,1,"sound","epic"],"cv18_sd_010":[4900,0,"sound","epic"],"cv18_sd_011":[2380,1,"sound","rare"],"cv18_sd_012":[2570,0,"sound","rare"],"cv18_sd_013":[14080,1,"sound","mythic"],"cv18_sd_014":[1960,0,"sound","uncommon"],"cv18_sd_015":[4380,0,"sound","epic"],"cv18_sd_016":[3360,1,"sound","rare"],"cv18_sd_017":[2260,0,"sound","rare"],"cv18_sd_018":[5030,1,"sound","legendary"],"cv18_sd_019":[1540,0,"sound","uncommon"],"cv18_sd_020":[5420,1,"sound","legendary"],"cv18_sd_021":[1360,0,"sound","common"],"cv18_sd_022":[4260,1,"sound","epic"],"cv18_sd_023":[4460,0,"sound","epic"],"cv18_sd_024":[1140,0,"sound","common"],"cv18_sd_025":[4850,1,"sound","epic"],"cv18_sd_026":[9640,0,"sound","mythic"],"cv18_sd_027":[2930,1,"sound","rare"],"cv18_sd_028":[3940,0,"sound","epic"],"cv18_sd_029":[10230,1,"sound","mythic"],"cv18_sd_030":[2220,0,"sound","rare"],"cv18_sd_031":[7590,1,"sound","legendary"],"cv18_sd_032":[2000,0,"sound","uncommon"],"cv18_sd_033":[4930,0,"sound","epic"],"cv18_sd_034":[5180,1,"sound","legendary"],"cv18_sd_035":[1890,0,"sound","uncommon"],"cv18_sd_036":[4020,1,"sound","epic"],"cv18_sd_037":[1300,0,"sound","common"],"cv18_sd_038":[2490,1,"sound","rare"],"cv18_sd_039":[12200,0,"sound","mythic"],"cv18_sd_040":[12390,1,"sound","mythic"],"cv18_sd_041":[3500,0,"sound","epic"],"cv18_sd_042":[1480,0,"sound","common"],"cv18_sd_043":[23000,1,"sound","exclusive"],"cv18_sd_044":[7150,0,"sound","legendary"],"cv18_sd_045":[7350,1,"sound","legendary"],"cv18_cr_001":[4490,0,"cursor_fx","epic"],"cv18_cr_002":[4680,1,"cursor_fx","epic"],"cv18_cr_003":[3160,0,"cursor_fx","rare"],"cv18_cr_004":[3580,1,"cursor_fx","epic"],"cv18_cr_005":[2040,0,"cursor_fx","uncommon"],"cv18_cr_006":[2450,0,"cursor_fx","rare"],"cv18_cr_007":[4170,1,"cursor_fx","epic"],"cv18_cr_008":[1930,0,"cursor_fx","uncommon"],"cv18_cr_009":[3040,1,"cursor_fx","rare"],"cv18_cr_010":[1240,0,"cursor_fx","common"],"cv18_cr_011":[8550,1,"cursor_fx","mythic"],"cv18_cr_012":[6710,0,"cursor_fx","legendary"],"cv18_cr_013":[1510,0,"cursor_fx","uncommon"],"cv18_cr_014":[9140,1,"cursor_fx","mythic"],"cv18_cr_015":[1420,0,"cursor_fx","common"],"cv18_cr_016":[7500,1,"cursor_fx","legendary"],"cv18_cr_017":[7690,0,"cursor_fx","legendary"],"cv18_cr_018":[4830,1,"cursor_fx","epic"],"cv18_cr_019":[2410,0,"cursor_fx","rare"],"cv18_cr_020":[2610,1,"cursor_fx","rare"],"cv18_cr_021":[1690,0,"cursor_fx","uncommon"],"cv18_cr_022":[4120,0,"cursor_fx","epic"],"cv18_cr_023":[4320,1,"cursor_fx","epic"],"cv18_cr_024":[3400,0,"cursor_fx","rare"],"cv18_cr_025":[28320,1,"cursor_fx","exclusive"],"cv18_cr_026":[1970,0,"cursor_fx","uncommon"],"cv18_cr_027":[6660,1,"cursor_fx","legendary"],"cv18_cr_028":[1170,0,"cursor_fx","common"],"cv18_cr_029":[4000,1,"cursor_fx","epic"],"cv18_cr_030":[7250,0,"cursor_fx","legendary"],"cv18_cr_031":[1550,0,"cursor_fx","uncommon"],"cv18_cr_032":[7650,1,"cursor_fx","legendary"],"cv18_cr_033":[1360,0,"cursor_fx","common"],"cv18_cr_034":[4980,1,"cursor_fx","epic"],"cv18_cr_035":[3680,0,"cursor_fx","epic"],"cv18_cr_036":[3160,1,"cursor_fx","rare"],"cv18_cr_037":[3350,0,"cursor_fx","rare"],"cv18_cr_038":[13860,1,"cursor_fx","mythic"],"cv18_cr_039":[1730,0,"cursor_fx","uncommon"],"cv18_cr_040":[4660,0,"cursor_fx","epic"],"cv18_td_001":[14460,1,"tournament_deco","mythic"],"cv18_td_002":[3040,0,"tournament_deco","rare"],"cv18_td_003":[6810,1,"tournament_deco","legendary"],"cv18_td_004":[2010,0,"tournament_deco","uncommon"],"cv18_td_005":[4150,1,"tournament_deco","epic"],"cv18_td_006":[1110,0,"tournament_deco","common"],"cv18_td_007":[2720,1,"tournament_deco","rare"],"cv18_td_008":[4740,0,"tournament_deco","epic"],"cv18_td_009":[1300,0,"tournament_deco","common"],"cv18_td_010":[3630,1,"tournament_deco","epic"],"cv18_td_011":[9420,0,"tournament_deco","mythic"],"cv18_td_012":[18640,1,"tournament_deco","exclusive"],"cv18_td_013":[4220,0,"tournament_deco","epic"],"cv18_td_014":[5980,1,"tournament_deco","legendary"],"cv18_td_015":[3000,0,"tournament_deco","rare"],"cv18_td_016":[4810,1,"tournament_deco","epic"],"cv18_td_017":[1770,0,"tournament_deco","uncommon"],"cv18_td_018":[2290,0,"tournament_deco","rare"],"cv18_td_019":[6970,1,"tournament_deco","legendary"],"cv18_td_020":[1660,0,"tournament_deco","uncommon"],"cv18_td_021":[4300,1,"tournament_deco","epic"],"cv18_td_022":[1460,0,"tournament_deco","common"],"cv18_td_023":[3270,1,"tournament_deco","rare"],"cv18_td_024":[11990,0,"tournament_deco","mythic"],"cv18_td_025":[1940,0,"tournament_deco","uncommon"],"cv18_td_026":[2560,1,"tournament_deco","rare"],"cv18_td_027":[1240,0,"tournament_deco","common"],"cv18_td_028":[12770,1,"tournament_deco","mythic"],"cv18_td_029":[5930,0,"tournament_deco","legendary"],"cv18_td_030":[6130,1,"tournament_deco","legendary"],"cv18_td_031":[4770,0,"tournament_deco","epic"],"cv18_td_032":[4960,1,"tournament_deco","epic"],"cv18_td_033":[2120,0,"tournament_deco","uncommon"],"cv18_td_034":[3860,0,"tournament_deco","epic"],"cv18_td_035":[7120,1,"tournament_deco","legendary"],"cv18_td_036":[3230,0,"tournament_deco","rare"],"cv18_td_037":[4450,1,"tournament_deco","epic"],"cv18_td_038":[1700,0,"tournament_deco","uncommon"],"cv18_td_039":[23950,1,"tournament_deco","exclusive"],"cv18_td_040":[1390,0,"tournament_deco","common"],"cv18_sn_001":[5300,1,"seasonal","legendary"],"cv18_sn_002":[5490,0,"seasonal","legendary"],"cv18_sn_003":[1980,0,"seasonal","uncommon"],"cv18_sn_004":[8920,1,"seasonal","mythic"],"cv18_sn_005":[1170,0,"seasonal","common"],"cv18_sn_006":[6280,1,"seasonal","legendary"],"cv18_sn_007":[6480,0,"seasonal","legendary"],"cv18_sn_008":[3610,1,"seasonal","epic"],"cv18_sn_009":[3190,0,"seasonal","rare"],"cv18_sn_010":[3390,1,"seasonal","rare"],"cv18_sn_011":[2160,0,"seasonal","uncommon"],"cv18_sn_012":[4400,0,"seasonal","epic"],"cv18_sn_013":[2680,1,"seasonal","rare"],"cv18_sn_014":[2870,0,"seasonal","rare"],"cv18_sn_015":[11090,1,"seasonal","mythic"],"cv18_sn_016":[1740,0,"seasonal","uncommon"],"cv18_sn_017":[5450,1,"seasonal","legendary"],"cv18_sn_018":[1330,0,"seasonal","common"],"cv18_sn_019":[4280,1,"seasonal","epic"],"cv18_sn_020":[6040,0,"seasonal","legendary"],"cv18_sn_021":[2030,0,"seasonal","uncommon"],"cv18_sn_022":[4870,1,"seasonal","epic"],"cv18_sn_023":[1110,0,"seasonal","common"],"cv18_sn_024":[3760,1,"seasonal","epic"],"cv18_sn_025":[3960,0,"seasonal","epic"],"cv18_sn_026":[29270,1,"seasonal","exclusive"],"cv18_sn_027":[2830,0,"seasonal","rare"],"cv18_sn_028":[7620,1,"seasonal","legendary"],"cv18_sn_029":[2200,0,"seasonal","uncommon"],"cv18_sn_030":[4940,0,"seasonal","epic"],"cv18_sn_031":[14240,1,"seasonal","mythic"],"cv18_sn_032":[2520,0,"seasonal","rare"],"cv18_sn_033":[5600,1,"seasonal","legendary"],"cv18_sn_034":[1780,0,"seasonal","uncommon"],"cv18_sn_035":[4430,1,"seasonal","epic"],"cv18_sn_036":[1270,0,"seasonal","common"],"cv18_sn_037":[1670,0,"seasonal","uncommon"],"cv18_sn_038":[3520,1,"seasonal","epic"],"cv18_sn_039":[1460,0,"seasonal","common"],"cv18_sn_040":[2790,1,"seasonal","rare"],"cv18_vr_001":[9210,1,"vip_royal","mythic"],"cv18_vr_002":[17420,1,"vip_royal","exclusive"],"cv18_vr_003":[9610,1,"vip_royal","mythic"],"cv18_vr_004":[17820,1,"vip_royal","exclusive"],"cv18_vr_005":[10000,1,"vip_royal","mythic"],"cv18_vr_006":[18210,1,"vip_royal","exclusive"],"cv18_vr_007":[10390,1,"vip_royal","mythic"],"cv18_vr_008":[18610,1,"vip_royal","exclusive"],"cv18_vr_009":[10790,1,"vip_royal","mythic"],"cv18_vr_010":[19000,1,"vip_royal","exclusive"],"cv18_vr_011":[11180,1,"vip_royal","mythic"],"cv18_vr_012":[19390,1,"vip_royal","exclusive"],"cv18_vr_013":[11580,1,"vip_royal","mythic"],"cv18_vr_014":[19790,1,"vip_royal","exclusive"],"cv18_vr_015":[11970,1,"vip_royal","mythic"],"cv18_vr_016":[20180,1,"vip_royal","exclusive"],"cv18_vr_017":[12360,1,"vip_royal","mythic"],"cv18_vr_018":[20580,1,"vip_royal","exclusive"],"cv18_vr_019":[12760,1,"vip_royal","mythic"],"cv18_vr_020":[20970,1,"vip_royal","exclusive"],"cv18_vr_021":[13150,1,"vip_royal","mythic"],"cv18_vr_022":[21360,1,"vip_royal","exclusive"],"cv18_vr_023":[13550,1,"vip_royal","mythic"],"cv18_vr_024":[21760,1,"vip_royal","exclusive"],"cv18_vr_025":[13940,1,"vip_royal","mythic"],"cv18_vr_026":[22150,1,"vip_royal","exclusive"],"cv18_vr_027":[14330,1,"vip_royal","mythic"],"cv18_vr_028":[22550,1,"vip_royal","exclusive"],"cv18_vr_029":[14730,1,"vip_royal","mythic"],"cv18_vr_030":[22940,1,"vip_royal","exclusive"],"cv18_vr_031":[8120,1,"vip_royal","mythic"],"cv18_vr_032":[23330,1,"vip_royal","exclusive"],"cv18_vr_033":[8520,1,"vip_royal","mythic"],"cv18_vr_034":[23730,1,"vip_royal","exclusive"],"cv18_vr_035":[8910,1,"vip_royal","mythic"],"cv18_vr_036":[24120,1,"vip_royal","exclusive"],"cv18_vr_037":[9300,1,"vip_royal","mythic"],"cv18_vr_038":[24520,1,"vip_royal","exclusive"],"cv18_vr_039":[9700,1,"vip_royal","mythic"],"cv18_vr_040":[24910,1,"vip_royal","exclusive"],"cv18_sl_001":[25110,0,"special_legendary","exclusive"],"cv18_sl_002":[10290,1,"special_legendary","mythic"],"cv18_sl_003":[6450,0,"special_legendary","legendary"],"cv18_sl_004":[25700,1,"special_legendary","exclusive"],"cv18_sl_005":[6840,0,"special_legendary","legendary"],"cv18_sl_006":[11080,0,"special_legendary","mythic"],"cv18_sl_007":[26290,1,"special_legendary","exclusive"],"cv18_sl_008":[11470,0,"special_legendary","mythic"],"cv18_sl_009":[7630,1,"special_legendary","legendary"],"cv18_sl_010":[26880,0,"special_legendary","exclusive"],"cv18_sl_011":[5020,1,"special_legendary","legendary"],"cv18_sl_012":[12260,0,"special_legendary","mythic"],"cv18_sl_013":[27470,1,"special_legendary","exclusive"],"cv18_sl_014":[12650,0,"special_legendary","mythic"],"cv18_sl_015":[5810,0,"special_legendary","legendary"],"cv18_sl_016":[28060,1,"special_legendary","exclusive"],"cv18_sl_017":[6200,0,"special_legendary","legendary"],"cv18_sl_018":[13440,1,"special_legendary","mythic"],"cv18_sl_019":[28650,0,"special_legendary","exclusive"],"cv18_sl_020":[13830,1,"special_legendary","mythic"],"cv18_sl_021":[6990,0,"special_legendary","legendary"],"cv18_sl_022":[29240,1,"special_legendary","exclusive"],"cv18_sl_023":[7390,0,"special_legendary","legendary"],"cv18_sl_024":[14620,0,"special_legendary","mythic"],"cv18_sl_025":[29840,1,"special_legendary","exclusive"],"cv18_sl_026":[8020,0,"special_legendary","mythic"],"cv18_sl_027":[5170,1,"special_legendary","legendary"],"cv18_sl_028":[15430,0,"special_legendary","exclusive"],"cv18_sl_029":[5570,1,"special_legendary","legendary"],"cv18_sl_030":[8800,0,"special_legendary","mythic"],"cv18_sl_031":[16020,1,"special_legendary","exclusive"],"cv18_sl_032":[9200,0,"special_legendary","mythic"],"cv18_sl_033":[6350,0,"special_legendary","legendary"],"cv18_sl_034":[16610,1,"special_legendary","exclusive"],"cv18_sl_035":[6750,0,"special_legendary","legendary"],"cv18_sl_036":[9990,1,"special_legendary","mythic"],"cv18_sl_037":[17200,0,"special_legendary","exclusive"],"cv18_sl_038":[10380,1,"special_legendary","mythic"],"cv18_sl_039":[7540,0,"special_legendary","legendary"],"cv18_sl_040":[17790,1,"special_legendary","exclusive"],"cv19_pc_001":[2800,0,"pieces","rare"],"cv19_pc_002":[4530,0,"pieces","epic"],"cv19_pc_003":[6770,1,"pieces","legendary"],"cv19_pc_004":[3500,0,"pieces","rare"],"cv19_pc_005":[5230,1,"pieces","epic"],"cv19_pc_006":[1360,0,"pieces","common"],"cv19_pc_007":[2700,1,"pieces","rare"],"cv19_pc_008":[7930,0,"pieces","legendary"],"cv19_pc_009":[20160,1,"pieces","exclusive"],"cv19_pc_010":[3400,0,"pieces","rare"],"cv19_pc_011":[12630,1,"pieces","mythic"],"cv19_pc_012":[2360,0,"pieces","uncommon"],"cv19_pc_013":[9100,1,"pieces","legendary"],"cv19_pc_014":[9330,0,"pieces","legendary"],"cv19_pc_015":[5560,1,"pieces","epic"],"cv19_pc_016":[3290,0,"pieces","rare"],"cv19_pc_017":[4030,1,"pieces","epic"],"cv19_pc_018":[1760,0,"pieces","uncommon"],"cv19_pc_019":[34490,1,"pieces","royal_limited"],"cv19_pc_020":[1420,0,"pieces","common"],"cv19_pc_021":[14960,1,"pieces","mythic"],"cv19_pc_022":[5190,0,"pieces","epic"],"cv19_pc_023":[1310,0,"pieces","common"],"cv19_pc_024":[3660,1,"pieces","rare"],"cv19_pc_025":[5890,0,"pieces","epic"],"cv19_pc_026":[24130,1,"pieces","exclusive"],"cv19_pc_027":[1850,0,"pieces","uncommon"],"cv19_pc_028":[16590,1,"pieces","mythic"],"cv19_pc_029":[1110,0,"pieces","common"],"cv19_pc_030":[9060,1,"pieces","legendary"],"cv19_pc_031":[5290,0,"pieces","epic"],"cv19_pc_032":[5520,1,"pieces","epic"],"cv19_pc_033":[2750,0,"pieces","rare"],"cv19_pc_034":[2980,1,"pieces","rare"],"cv19_pc_035":[1300,0,"pieces","common"],"cv19_pc_036":[38460,1,"pieces","royal_limited"],"cv19_pc_037":[6690,0,"pieces","legendary"],"cv19_pc_038":[10920,1,"pieces","mythic"],"cv19_pc_039":[2650,0,"pieces","rare"],"cv19_pc_040":[7390,1,"pieces","legendary"],"cv19_pc_041":[2110,0,"pieces","uncommon"],"cv19_pc_042":[7850,1,"pieces","legendary"],"cv19_pc_043":[8080,0,"pieces","legendary"],"cv19_pc_044":[1810,0,"pieces","uncommon"],"cv19_pc_045":[12550,1,"pieces","mythic"],"cv19_pc_046":[12780,0,"pieces","mythic"],"cv19_pc_047":[9020,1,"pieces","legendary"],"cv19_pc_048":[3240,0,"pieces","rare"],"cv19_pc_049":[5480,1,"pieces","epic"],"cv19_pc_050":[2210,0,"pieces","uncommon"],"cv19_pc_051":[3940,1,"pieces","rare"],"cv19_pc_052":[1250,0,"pieces","common"],"cv19_pc_053":[18420,1,"pieces","exclusive"],"cv19_pc_054":[4640,0,"pieces","epic"],"cv19_pc_055":[14880,1,"pieces","mythic"],"cv19_pc_056":[1600,0,"pieces","uncommon"],"cv19_pc_057":[7350,1,"pieces","legendary"],"cv19_pc_058":[1450,0,"pieces","common"],"cv19_pc_059":[7810,1,"pieces","legendary"],"cv19_pc_060":[4040,0,"pieces","epic"],"cv19_pc_061":[4270,1,"pieces","epic"],"cv19_pc_062":[3500,0,"pieces","rare"],"cv19_pc_063":[3740,1,"pieces","rare"],"cv19_pc_064":[1240,0,"pieces","common"],"cv19_pc_065":[2700,0,"pieces","rare"],"cv19_pc_066":[5440,1,"pieces","epic"],"cv19_pc_067":[1140,0,"pieces","common"],"cv19_pc_068":[3400,1,"pieces","rare"],"cv19_pc_069":[6140,0,"pieces","legendary"],"cv19_pc_070":[22380,1,"pieces","exclusive"],"cv19_pc_071":[2600,0,"pieces","rare"],"cv19_pc_072":[10840,1,"pieces","mythic"],"cv19_pc_073":[1560,0,"pieces","uncommon"],"cv19_pc_074":[7310,1,"pieces","legendary"],"cv19_pc_075":[11540,0,"pieces","mythic"],"cv19_pc_076":[5770,1,"pieces","epic"],"cv19_pc_077":[4000,0,"pieces","rare"],"cv19_pc_078":[4230,1,"pieces","epic"],"cv19_pc_079":[1960,0,"pieces","uncommon"],"cv19_pc_080":[30710,1,"pieces","royal_limited"],"cv19_bd_001":[1190,0,"board","common"],"cv19_bd_002":[13170,1,"board","mythic"],"cv19_bd_003":[5400,0,"board","epic"],"cv19_bd_004":[13640,1,"board","mythic"],"cv19_bd_005":[2350,0,"board","uncommon"],"cv19_bd_006":[4100,0,"board","epic"],"cv19_bd_007":[26340,1,"board","exclusive"],"cv19_bd_008":[2050,0,"board","uncommon"],"cv19_bd_009":[14800,1,"board","mythic"],"cv19_bd_010":[1290,0,"board","common"],"cv19_bd_011":[7270,1,"board","legendary"],"cv19_bd_012":[5490,0,"board","epic"],"cv19_bd_013":[5730,1,"board","epic"],"cv19_bd_014":[3460,0,"board","rare"],"cv19_bd_015":[4190,1,"board","epic"],"cv19_bd_016":[1480,0,"board","common"],"cv19_bd_017":[34670,1,"board","royal_limited"],"cv19_bd_018":[8900,0,"board","legendary"],"cv19_bd_019":[17130,1,"board","mythic"],"cv19_bd_020":[3350,0,"board","rare"],"cv19_bd_021":[9600,1,"board","legendary"],"cv19_bd_022":[2310,0,"board","uncommon"],"cv19_bd_023":[6060,1,"board","legendary"],"cv19_bd_024":[6290,0,"board","legendary"],"cv19_bd_025":[4520,1,"board","epic"],"cv19_bd_026":[3250,0,"board","rare"],"cv19_bd_027":[11000,0,"board","mythic"],"cv19_bd_028":[7230,1,"board","legendary"],"cv19_bd_029":[5450,0,"board","epic"],"cv19_bd_030":[5690,1,"board","epic"],"cv19_bd_031":[2410,0,"board","uncommon"],"cv19_bd_032":[3150,1,"board","rare"],"cv19_bd_033":[1430,0,"board","common"],"cv19_bd_034":[20630,1,"board","exclusive"],"cv19_bd_035":[4850,0,"board","epic"],"cv19_bd_036":[13090,1,"board","mythic"],"cv19_bd_037":[1800,0,"board","uncommon"],"cv19_bd_038":[9560,1,"board","legendary"],"cv19_bd_039":[1230,0,"board","common"],"cv19_bd_040":[6020,1,"board","legendary"],"cv19_bd_041":[4250,0,"board","epic"],"cv19_bd_042":[4480,1,"board","epic"],"cv19_bd_043":[2710,0,"board","rare"],"cv19_bd_044":[2940,1,"board","rare"],"cv19_bd_045":[1420,0,"board","common"],"cv19_bd_046":[23420,1,"board","exclusive"],"cv19_bd_047":[7650,0,"board","legendary"],"cv19_bd_048":[1320,0,"board","common"],"cv19_bd_049":[2600,1,"board","rare"],"cv19_bd_050":[8350,0,"board","legendary"],"cv19_bd_051":[24590,1,"board","exclusive"],"cv19_bd_052":[3300,0,"board","rare"],"cv19_bd_053":[17050,1,"board","mythic"],"cv19_bd_054":[1760,0,"board","uncommon"],"cv19_bd_055":[9520,1,"board","legendary"],"cv19_bd_056":[17750,0,"board","mythic"],"cv19_bd_057":[9980,1,"board","legendary"],"cv19_bd_058":[3200,0,"board","rare"],"cv19_bd_059":[4440,1,"board","epic"],"cv19_bd_060":[2160,0,"board","uncommon"],"cv19_bd_061":[44920,1,"board","royal_limited"],"cv19_bd_062":[1370,0,"board","common"],"cv19_bd_063":[27380,1,"board","exclusive"],"cv19_bd_064":[5600,0,"board","epic"],"cv19_bd_065":[11850,1,"board","mythic"],"cv19_bd_066":[1550,0,"board","uncommon"],"cv19_bd_067":[8310,1,"board","legendary"],"cv19_bd_068":[1170,0,"board","common"],"cv19_bd_069":[2760,0,"board","rare"],"cv19_bd_070":[13010,1,"board","mythic"],"cv19_bd_071":[1460,0,"board","common"],"cv19_bd_072":[9480,1,"board","legendary"],"cv19_bd_073":[5700,0,"board","epic"],"cv19_bd_074":[5930,1,"board","epic"],"cv19_bd_075":[2660,0,"board","rare"],"cv19_bd_076":[4400,1,"board","epic"],"cv19_bd_077":[1260,0,"board","common"],"cv19_bd_078":[30880,1,"board","royal_limited"],"cv19_bd_079":[7110,0,"board","legendary"],"cv19_bd_080":[15340,1,"board","mythic"],"cv19_ev_001":[2560,0,"env3d","rare"],"cv19_ev_002":[7800,1,"env3d","legendary"],"cv19_ev_003":[1510,0,"env3d","uncommon"],"cv19_ev_004":[8270,1,"env3d","legendary"],"cv19_ev_005":[16510,0,"env3d","mythic"],"cv19_ev_006":[4730,1,"env3d","epic"],"cv19_ev_007":[3950,0,"env3d","rare"],"cv19_ev_008":[2690,1,"env3d","rare"],"cv19_ev_009":[1910,0,"env3d","uncommon"],"cv19_ev_010":[5660,0,"env3d","epic"],"cv19_ev_011":[5890,1,"env3d","epic"],"cv19_ev_012":[1600,0,"env3d","uncommon"],"cv19_ev_013":[3850,1,"env3d","rare"],"cv19_ev_014":[1210,0,"env3d","common"],"cv19_ev_015":[22840,1,"env3d","exclusive"],"cv19_ev_016":[5060,0,"env3d","epic"],"cv19_ev_017":[11300,1,"env3d","mythic"],"cv19_ev_018":[2000,0,"env3d","uncommon"],"cv19_ev_019":[7760,1,"env3d","legendary"],"cv19_ev_020":[1400,0,"env3d","common"],"cv19_ev_021":[8230,1,"env3d","legendary"],"cv19_ev_022":[4450,0,"env3d","epic"],"cv19_ev_023":[4690,1,"env3d","epic"],"cv19_ev_024":[3410,0,"env3d","rare"],"cv19_ev_025":[3640,1,"env3d","rare"],"cv19_ev_026":[1200,0,"env3d","common"],"cv19_ev_027":[25640,1,"env3d","exclusive"],"cv19_ev_028":[9860,0,"env3d","legendary"],"cv19_ev_029":[14100,1,"env3d","mythic"],"cv19_ev_030":[3310,0,"env3d","rare"],"cv19_ev_031":[6560,1,"env3d","legendary"],"cv19_ev_032":[2260,0,"env3d","uncommon"],"cv19_ev_033":[2510,0,"env3d","rare"],"cv19_ev_034":[15260,1,"env3d","mythic"],"cv19_ev_035":[1960,0,"env3d","uncommon"],"cv19_ev_036":[7720,1,"env3d","legendary"],"cv19_ev_037":[15960,0,"env3d","mythic"],"cv19_ev_038":[8190,1,"env3d","legendary"],"cv19_ev_039":[4410,0,"env3d","epic"],"cv19_ev_040":[4640,1,"env3d","epic"],"cv19_ev_041":[2350,0,"env3d","uncommon"],"cv19_ev_042":[41130,1,"env3d","royal_limited"],"cv19_ev_043":[1150,0,"env3d","common"],"cv19_ev_044":[29600,1,"env3d","exclusive"],"cv19_ev_045":[5810,0,"env3d","epic"],"cv19_ev_046":[10060,1,"env3d","mythic"],"cv19_ev_047":[1750,0,"env3d","uncommon"],"cv19_ev_048":[6520,1,"env3d","legendary"],"cv19_ev_049":[1340,0,"env3d","common"],"cv19_ev_050":[4970,1,"env3d","epic"],"cv19_mv_001":[5210,0,"anim","epic"],"cv19_mv_002":[3930,1,"anim","rare"],"cv19_mv_003":[2660,0,"anim","rare"],"cv19_mv_004":[5910,0,"anim","epic"],"cv19_mv_005":[4140,1,"anim","epic"],"cv19_mv_006":[3360,0,"anim","rare"],"cv19_mv_007":[4600,1,"anim","epic"],"cv19_mv_008":[1440,0,"anim","common"],"cv19_mv_009":[45090,1,"anim","royal_limited"],"cv19_mv_010":[9320,0,"anim","legendary"],"cv19_mv_011":[13550,1,"anim","mythic"],"cv19_mv_012":[3260,0,"anim","rare"],"cv19_mv_013":[14020,1,"anim","mythic"],"cv19_mv_014":[1710,0,"anim","uncommon"],"cv19_mv_015":[6480,1,"anim","legendary"],"cv19_mv_016":[14720,0,"anim","mythic"],"cv19_mv_017":[4930,1,"anim","epic"],"cv19_mv_018":[3160,0,"anim","rare"],"cv19_mv_019":[3390,1,"anim","rare"],"cv19_mv_020":[2100,0,"anim","uncommon"],"cv19_mv_021":[23890,1,"anim","exclusive"],"cv19_mv_022":[1490,0,"anim","common"],"cv19_mv_023":[16350,1,"anim","mythic"],"cv19_mv_024":[4560,0,"anim","epic"],"cv19_mv_025":[1390,0,"anim","common"],"cv19_mv_026":[31050,1,"anim","royal_limited"],"cv19_mv_027":[5260,0,"anim","epic"],"cv19_mv_028":[17520,1,"anim","mythic"],"cv19_mv_029":[2720,0,"anim","rare"],"cv19_mv_030":[9970,1,"anim","legendary"],"cv19_mv_031":[1180,0,"anim","common"],"cv19_mv_032":[6440,1,"anim","legendary"],"cv19_mv_033":[4660,0,"anim","epic"],"cv19_mv_034":[4890,1,"anim","epic"],"cv19_mv_035":[2610,0,"anim","rare"],"cv19_mv_036":[2850,1,"anim","rare"],"cv19_mv_037":[1380,0,"anim","common"],"cv19_mv_038":[27850,1,"anim","exclusive"],"cv19_mv_039":[8070,0,"anim","legendary"],"cv19_mv_040":[12310,1,"anim","mythic"],"cv19_mv_041":[2510,0,"anim","rare"],"cv19_mv_042":[8770,1,"anim","legendary"],"cv19_mv_043":[2460,0,"anim","uncommon"],"cv19_mv_044":[5220,1,"anim","epic"],"cv19_mv_045":[13480,0,"anim","mythic"],"cv19_mv_046":[2160,0,"anim","uncommon"],"cv19_mv_047":[9930,1,"anim","legendary"],"cv19_mv_048":[14170,0,"anim","mythic"],"cv19_mv_049":[6400,1,"anim","legendary"],"cv19_mv_050":[4620,0,"anim","epic"],"cv19_mv_051":[4850,1,"anim","epic"],"cv19_mv_052":[1550,0,"anim","uncommon"],"cv19_mv_053":[3810,1,"anim","rare"],"cv19_mv_054":[1330,0,"anim","common"],"cv19_mv_055":[19810,1,"anim","exclusive"],"cv19_cp_001":[4010,0,"capture_fx","epic"],"cv19_cp_002":[16270,1,"capture_fx","mythic"],"cv19_cp_003":[1950,0,"capture_fx","uncommon"],"cv19_cp_004":[8730,1,"capture_fx","legendary"],"cv19_cp_005":[1120,0,"capture_fx","common"],"cv19_cp_006":[5180,1,"capture_fx","epic"],"cv19_cp_007":[5410,0,"capture_fx","epic"],"cv19_cp_008":[3130,1,"capture_fx","rare"],"cv19_cp_009":[3370,0,"capture_fx","rare"],"cv19_cp_010":[22140,1,"capture_fx","exclusive"],"cv19_cp_011":[1320,0,"capture_fx","common"],"cv19_cp_012":[2570,0,"capture_fx","rare"],"cv19_cp_013":[4810,1,"capture_fx","epic"],"cv19_cp_014":[1510,0,"capture_fx","uncommon"],"cv19_cp_015":[41300,1,"capture_fx","royal_limited"],"cv19_cp_016":[7520,0,"capture_fx","legendary"],"cv19_cp_017":[11770,1,"capture_fx","mythic"],"cv19_cp_018":[3960,0,"capture_fx","rare"],"cv19_cp_019":[12230,1,"capture_fx","mythic"],"cv19_cp_020":[1910,0,"capture_fx","uncommon"],"cv19_cp_021":[8690,1,"capture_fx","legendary"],"cv19_cp_022":[12930,0,"capture_fx","mythic"],"cv19_cp_023":[5140,1,"capture_fx","epic"],"cv19_cp_024":[5370,0,"capture_fx","epic"],"cv19_cp_025":[2590,1,"capture_fx","rare"],"cv19_cp_026":[2300,0,"capture_fx","uncommon"],"cv19_cp_027":[26100,1,"capture_fx","exclusive"],"cv19_cp_028":[1270,0,"capture_fx","common"],"cv19_cp_029":[14560,1,"capture_fx","mythic"],"cv19_cp_030":[4770,0,"capture_fx","epic"],"cv19_cp_031":[7020,1,"capture_fx","legendary"],"cv19_cp_032":[1700,0,"capture_fx","uncommon"],"cv19_cp_033":[5470,0,"capture_fx","epic"],"cv19_cp_034":[15730,1,"capture_fx","mythic"],"cv19_cp_035":[3420,0,"capture_fx","rare"],"cv19_cp_036":[8180,1,"capture_fx","legendary"],"cv19_cp_037":[1360,0,"capture_fx","common"],"cv19_cp_038":[8650,1,"capture_fx","legendary"],"cv19_cp_039":[4860,0,"capture_fx","epic"],"cv19_cp_040":[5100,1,"capture_fx","epic"],"cv19_cp_041":[3320,0,"capture_fx","rare"],"cv19_cp_042":[3550,1,"capture_fx","rare"],"cv19_cp_043":[1150,0,"capture_fx","common"],"cv19_cp_044":[18060,1,"capture_fx","exclusive"],"cv19_cp_045":[6280,0,"capture_fx","legendary"],"cv19_cp_046":[10520,1,"capture_fx","mythic"],"cv19_cp_047":[3220,0,"capture_fx","rare"],"cv19_cp_048":[6980,1,"capture_fx","legendary"],"cv19_cp_049":[1660,0,"capture_fx","uncommon"],"cv19_cp_050":[5430,1,"capture_fx","epic"],"cv19_ck_001":[11690,0,"check_fx","mythic"],"cv19_ck_002":[5890,1,"check_fx","epic"],"cv19_ck_003":[3110,0,"check_fx","rare"],"cv19_ck_004":[1310,0,"check_fx","common"],"cv19_ck_005":[8610,1,"check_fx","legendary"],"cv19_ck_006":[4820,0,"check_fx","epic"],"cv19_ck_007":[5060,1,"check_fx","epic"],"cv19_ck_008":[1750,0,"check_fx","uncommon"],"cv19_ck_009":[3010,1,"check_fx","rare"],"cv19_ck_010":[1100,0,"check_fx","common"],"cv19_ck_011":[22020,1,"check_fx","exclusive"],"cv19_ck_012":[4220,0,"check_fx","epic"],"cv19_ck_013":[14480,1,"check_fx","mythic"],"cv19_ck_014":[2670,0,"check_fx","rare"],"cv19_ck_015":[6940,1,"check_fx","legendary"],"cv19_ck_016":[1300,0,"check_fx","common"],"cv19_ck_017":[5390,1,"check_fx","epic"],"cv19_ck_018":[5620,0,"check_fx","epic"],"cv19_ck_019":[3840,1,"check_fx","rare"],"cv19_ck_020":[2570,0,"check_fx","rare"],"cv19_ck_021":[36350,1,"check_fx","royal_limited"],"cv19_ck_022":[1490,0,"check_fx","common"],"cv19_ck_023":[16810,1,"check_fx","mythic"],"cv19_ck_024":[9040,0,"check_fx","legendary"],"cv19_ck_025":[1710,0,"check_fx","uncommon"],"cv19_ck_026":[37520,1,"check_fx","royal_limited"],"cv19_ck_027":[9730,0,"check_fx","legendary"],"cv19_ck_028":[25980,1,"check_fx","exclusive"],"cv19_ck_029":[3170,0,"check_fx","rare"],"cv19_ck_030":[10440,1,"check_fx","mythic"],"cv19_ck_031":[2110,0,"check_fx","uncommon"],"cv19_ck_032":[6900,1,"check_fx","legendary"],"cv19_ck_033":[11140,0,"check_fx","mythic"],"cv19_ck_034":[5340,1,"check_fx","epic"],"cv19_ck_035":[5580,0,"check_fx","epic"],"cv19_ck_036":[3300,1,"check_fx","rare"],"cv19_ck_037":[1500,0,"check_fx","uncommon"],"cv19_ck_038":[28310,1,"check_fx","exclusive"],"cv19_ck_039":[1440,0,"check_fx","common"],"cv19_ck_040":[12770,1,"check_fx","mythic"],"cv19_cm_001":[4970,0,"checkmate_fx","epic"],"cv19_cm_002":[9230,1,"checkmate_fx","legendary"],"cv19_cm_003":[1900,0,"checkmate_fx","uncommon"],"cv19_cm_004":[9690,1,"checkmate_fx","legendary"],"cv19_cm_005":[1240,0,"checkmate_fx","common"],"cv19_cm_006":[2620,0,"checkmate_fx","rare"],"cv19_cm_007":[6390,1,"checkmate_fx","legendary"],"cv19_cm_008":[1140,0,"checkmate_fx","common"],"cv19_cm_009":[6860,1,"checkmate_fx","legendary"],"cv19_cm_010":[7090,0,"checkmate_fx","legendary"],"cv19_cm_011":[5300,1,"checkmate_fx","epic"],"cv19_cm_012":[2520,0,"checkmate_fx","rare"],"cv19_cm_013":[2750,1,"checkmate_fx","rare"],"cv19_cm_014":[2460,0,"checkmate_fx","uncommon"],"cv19_cm_015":[20270,1,"checkmate_fx","exclusive"],"cv19_cm_016":[8490,0,"checkmate_fx","legendary"],"cv19_cm_017":[16730,1,"checkmate_fx","mythic"],"cv19_cm_018":[3920,0,"checkmate_fx","rare"],"cv19_cm_019":[9190,1,"checkmate_fx","legendary"],"cv19_cm_020":[1860,0,"checkmate_fx","uncommon"],"cv19_cm_021":[5630,1,"checkmate_fx","epic"],"cv19_cm_022":[17900,0,"checkmate_fx","mythic"],"cv19_cm_023":[4100,1,"checkmate_fx","epic"],"cv19_cm_024":[4330,0,"checkmate_fx","epic"],"cv19_cm_025":[46600,1,"checkmate_fx","royal_limited"],"cv19_cm_026":[2250,0,"checkmate_fx","uncommon"],"cv19_cm_027":[11060,1,"checkmate_fx","mythic"],"cv19_cm_028":[1380,0,"checkmate_fx","common"],"cv19_cm_029":[1950,0,"checkmate_fx","uncommon"],"cv19_cm_030":[3710,1,"checkmate_fx","rare"],"cv19_cm_031":[1280,0,"checkmate_fx","common"],"cv19_cm_032":[24230,1,"checkmate_fx","exclusive"],"cv19_cm_033":[4430,0,"checkmate_fx","epic"],"cv19_cm_034":[12690,1,"checkmate_fx","mythic"],"cv19_cm_035":[3380,0,"checkmate_fx","rare"],"cv19_cm_036":[9150,1,"checkmate_fx","legendary"],"cv19_cm_037":[1480,0,"checkmate_fx","common"],"cv19_cm_038":[5590,1,"checkmate_fx","epic"],"cv19_cm_039":[5820,0,"checkmate_fx","epic"],"cv19_cm_040":[4060,1,"checkmate_fx","epic"],"cv19_vx_001":[3270,0,"victory_fx","rare"],"cv19_vx_002":[32560,1,"victory_fx","royal_limited"],"cv19_vx_003":[1270,0,"victory_fx","common"],"cv19_vx_004":[15020,1,"victory_fx","mythic"],"cv19_vx_005":[7240,0,"victory_fx","legendary"],"cv19_vx_006":[7480,1,"victory_fx","legendary"],"cv19_vx_007":[3170,0,"victory_fx","rare"],"cv19_vx_008":[7940,1,"victory_fx","legendary"],"cv19_vx_009":[1610,0,"victory_fx","uncommon"],"cv19_vx_010":[3870,0,"victory_fx","rare"],"cv19_vx_011":[16650,1,"victory_fx","mythic"],"cv19_vx_012":[2300,0,"victory_fx","uncommon"],"cv19_vx_013":[9110,1,"victory_fx","legendary"],"cv19_vx_014":[1430,0,"victory_fx","common"],"cv19_vx_015":[5550,1,"victory_fx","epic"],"cv19_vx_016":[5780,0,"victory_fx","epic"],"cv19_vx_017":[4000,1,"victory_fx","rare"],"cv19_vx_018":[1700,0,"victory_fx","uncommon"],"cv19_vx_019":[18520,1,"victory_fx","exclusive"],"cv19_vx_020":[1220,0,"victory_fx","common"],"cv19_vx_021":[10980,1,"victory_fx","mythic"],"cv19_vx_022":[5180,0,"victory_fx","epic"],"cv19_vx_023":[7440,1,"victory_fx","legendary"],"cv19_vx_024":[2630,0,"victory_fx","rare"],"cv19_vx_025":[7900,1,"victory_fx","legendary"],"cv19_vx_026":[1420,0,"victory_fx","common"],"cv19_vx_027":[4340,1,"victory_fx","epic"],"cv19_vx_028":[4580,0,"victory_fx","epic"],"cv19_vx_029":[3790,1,"victory_fx","rare"],"cv19_vx_030":[2530,0,"victory_fx","rare"],"cv19_vx_031":[9300,0,"victory_fx","legendary"],"cv19_vx_032":[5510,1,"victory_fx","epic"],"cv19_vx_033":[3230,0,"victory_fx","rare"],"cv19_vx_034":[3460,1,"victory_fx","rare"],"cv19_vx_035":[1660,0,"victory_fx","uncommon"],"cv19_vx_036":[22480,1,"victory_fx","exclusive"],"cv19_vx_037":[6700,0,"victory_fx","legendary"],"cv19_vx_038":[14940,1,"victory_fx","mythic"],"cv19_vx_039":[3120,0,"victory_fx","rare"],"cv19_vx_040":[7400,1,"victory_fx","legendary"],"cv19_df_001":[2050,0,"defeat_fx","uncommon"],"cv19_df_002":[7860,1,"defeat_fx","legendary"],"cv19_df_003":[16110,0,"defeat_fx","mythic"],"cv19_df_004":[4300,1,"defeat_fx","epic"],"cv19_df_005":[4540,0,"defeat_fx","epic"],"cv19_df_006":[42820,1,"defeat_fx","royal_limited"],"cv19_df_007":[2450,0,"defeat_fx","uncommon"],"cv19_df_008":[25280,1,"defeat_fx","exclusive"],"cv19_df_009":[1160,0,"defeat_fx","common"],"cv19_df_010":[17740,1,"defeat_fx","mythic"],"cv19_df_011":[5930,0,"defeat_fx","epic"],"cv19_df_012":[1460,0,"defeat_fx","common"],"cv19_df_013":[26440,1,"defeat_fx","exclusive"],"cv19_df_014":[4630,0,"defeat_fx","epic"],"cv19_df_015":[10900,1,"defeat_fx","mythic"],"cv19_df_016":[2580,0,"defeat_fx","rare"],"cv19_df_017":[7360,1,"defeat_fx","legendary"],"cv19_df_018":[1250,0,"defeat_fx","common"],"cv19_df_019":[5800,1,"defeat_fx","epic"],"cv19_df_020":[8060,0,"defeat_fx","legendary"],"cv19_df_021":[4260,1,"defeat_fx","epic"],"cv19_df_022":[3980,0,"defeat_fx","rare"],"cv19_df_023":[46780,1,"defeat_fx","royal_limited"],"cv19_df_024":[2410,0,"defeat_fx","uncommon"],"cv19_df_025":[13230,1,"defeat_fx","mythic"],"cv19_df_026":[9450,0,"defeat_fx","legendary"],"cv19_df_027":[9690,1,"defeat_fx","legendary"],"cv19_df_028":[3880,0,"defeat_fx","rare"],"cv19_df_029":[6150,1,"defeat_fx","legendary"],"cv19_df_030":[1800,0,"defeat_fx","uncommon"],"cv19_fr_001":[4590,1,"frame","epic"],"cv19_fr_002":[14870,0,"frame","mythic"],"cv19_fr_003":[1500,0,"frame","uncommon"],"cv19_fr_004":[7320,1,"frame","legendary"],"cv19_fr_005":[1200,0,"frame","common"],"cv19_fr_006":[5760,1,"frame","epic"],"cv19_fr_007":[5990,0,"frame","epic"],"cv19_fr_008":[3200,1,"frame","rare"],"cv19_fr_009":[1900,0,"frame","uncommon"],"cv19_fr_010":[20730,1,"frame","exclusive"],"cv19_fr_011":[1400,0,"frame","common"],"cv19_fr_012":[17200,1,"frame","mythic"],"cv19_fr_013":[5390,0,"frame","epic"],"cv19_fr_014":[9650,1,"frame","legendary"],"cv19_fr_015":[3330,0,"frame","rare"],"cv19_fr_016":[6110,1,"frame","legendary"],"cv19_fr_017":[1190,0,"frame","common"],"cv19_fr_018":[4550,1,"frame","epic"],"cv19_fr_019":[4780,0,"frame","epic"],"cv19_fr_020":[3000,1,"frame","rare"],"cv19_fr_021":[3230,0,"frame","rare"],"cv19_fr_022":[23530,1,"frame","exclusive"],"cv19_fr_023":[1390,0,"frame","common"],"cv19_fr_024":[3930,0,"frame","rare"],"cv19_fr_025":[2660,1,"frame","rare"],"cv19_fr_026":[1860,0,"frame","uncommon"],"cv19_fr_027":[24690,1,"frame","exclusive"],"cv19_fr_028":[8910,0,"frame","legendary"],"cv19_fr_029":[13160,1,"frame","mythic"],"cv19_fr_030":[3830,0,"frame","rare"],"cv19_fr_031":[9610,1,"frame","legendary"],"cv19_fr_032":[2250,0,"frame","uncommon"],"cv19_fr_033":[6070,1,"frame","legendary"],"cv19_fr_034":[1140,0,"frame","common"],"cv19_fr_035":[4510,1,"frame","epic"],"cv19_fr_036":[4740,0,"frame","epic"],"cv19_fr_037":[39030,1,"frame","royal_limited"],"cv19_fr_038":[1650,0,"frame","uncommon"],"cv19_fr_039":[27490,1,"frame","exclusive"],"cv19_fr_040":[1340,0,"frame","common"],"cv19_fr_041":[15950,1,"frame","mythic"],"cv19_fr_042":[4140,0,"frame","epic"],"cv19_fr_043":[8400,1,"frame","legendary"],"cv19_fr_044":[2590,0,"frame","rare"],"cv19_fr_045":[4840,0,"frame","epic"],"cv19_fr_046":[17120,1,"frame","mythic"],"cv19_fr_047":[3280,0,"frame","rare"],"cv19_fr_048":[9570,1,"frame","legendary"],"cv19_fr_049":[1430,0,"frame","common"],"cv19_fr_050":[4000,1,"frame","epic"],"cv19_av_001":[6270,0,"avatar","legendary"],"cv19_av_002":[4470,1,"avatar","epic"],"cv19_av_003":[3180,0,"avatar","rare"],"cv19_av_004":[42990,1,"avatar","royal_limited"],"cv19_av_005":[1610,0,"avatar","uncommon"],"cv19_av_006":[11450,1,"avatar","mythic"],"cv19_av_007":[7660,0,"avatar","legendary"],"cv19_av_008":[11910,1,"avatar","mythic"],"cv19_av_009":[3080,0,"avatar","rare"],"cv19_av_010":[8360,1,"avatar","legendary"],"cv19_av_011":[2000,0,"avatar","uncommon"],"cv19_av_012":[4800,1,"avatar","epic"],"cv19_av_013":[13080,0,"avatar","mythic"],"cv19_av_014":[2740,1,"avatar","rare"],"cv19_av_015":[5500,0,"avatar","epic"],"cv19_av_016":[1380,0,"avatar","common"],"cv19_av_017":[5960,1,"avatar","epic"],"cv19_av_018":[4190,0,"avatar","epic"],"cv19_av_019":[3910,1,"avatar","rare"],"cv19_av_020":[2100,0,"avatar","uncommon"],"cv19_av_021":[46950,1,"avatar","royal_limited"],"cv19_av_022":[1180,0,"avatar","common"],"cv19_av_023":[15410,1,"avatar","mythic"],"cv19_av_024":[5590,0,"avatar","epic"],"cv19_av_025":[7860,1,"avatar","legendary"],"cv19_av_026":[2540,0,"avatar","rare"],"cv19_av_027":[8320,1,"avatar","legendary"],"cv19_av_028":[1370,0,"avatar","common"],"cv19_av_029":[4760,1,"avatar","epic"],"cv19_av_030":[9020,0,"avatar","legendary"],"cv19_av_031":[3700,1,"avatar","rare"],"cv19_av_032":[3930,0,"avatar","rare"],"cv19_av_033":[25740,1,"avatar","exclusive"],"cv19_av_034":[2360,0,"avatar","uncommon"],"cv19_av_035":[10200,1,"avatar","mythic"],"cv19_av_036":[6420,0,"avatar","legendary"],"cv19_av_037":[2060,0,"avatar","uncommon"],"cv19_av_038":[26910,1,"avatar","exclusive"],"cv19_av_039":[7120,0,"avatar","legendary"],"cv19_av_040":[11370,1,"avatar","mythic"],"cv19_av_041":[3030,0,"avatar","rare"],"cv19_av_042":[7820,1,"avatar","legendary"],"cv19_av_043":[2450,0,"avatar","uncommon"],"cv19_av_044":[8280,1,"avatar","legendary"],"cv19_av_045":[1320,0,"avatar","common"],"cv19_av_046":[4720,1,"avatar","epic"],"cv19_av_047":[4950,0,"avatar","epic"],"cv19_av_048":[3160,1,"avatar","rare"],"cv19_av_049":[1850,0,"avatar","uncommon"],"cv19_av_050":[29700,1,"avatar","exclusive"],"cv19_np_001":[1120,0,"nameplate","common"],"cv19_np_002":[14160,1,"nameplate","mythic"],"cv19_np_003":[4350,0,"nameplate","epic"],"cv19_np_004":[6610,1,"nameplate","legendary"],"cv19_np_005":[3290,0,"nameplate","rare"],"cv19_np_006":[5040,1,"nameplate","epic"],"cv19_np_007":[1310,0,"nameplate","common"],"cv19_np_008":[3990,1,"nameplate","rare"],"cv19_np_009":[5740,0,"nameplate","epic"],"cv19_np_010":[1210,0,"nameplate","common"],"cv19_np_011":[4210,1,"nameplate","epic"],"cv19_np_012":[8480,0,"nameplate","legendary"],"cv19_np_013":[4670,1,"nameplate","epic"],"cv19_np_014":[3890,0,"nameplate","rare"],"cv19_np_015":[39200,1,"nameplate","royal_limited"],"cv19_np_016":[1810,0,"nameplate","uncommon"],"cv19_np_017":[17660,1,"nameplate","mythic"],"cv19_np_018":[9870,0,"nameplate","legendary"],"cv19_np_019":[10120,1,"nameplate","mythic"],"cv19_np_020":[3780,0,"nameplate","rare"],"cv19_np_021":[6570,1,"nameplate","legendary"],"cv19_np_022":[2200,0,"nameplate","uncommon"],"cv19_np_023":[5000,1,"nameplate","epic"],"cv19_np_024":[1260,0,"nameplate","common"],"cv19_np_025":[3450,1,"nameplate","rare"],"cv19_np_026":[5700,0,"nameplate","epic"],"cv19_np_027":[23990,1,"nameplate","exclusive"],"cv19_np_028":[1600,0,"nameplate","uncommon"],"cv19_np_029":[12450,1,"nameplate","mythic"],"cv19_np_030":[1460,0,"nameplate","common"],"cv19_np_031":[2300,0,"nameplate","uncommon"],"cv19_np_032":[43160,1,"nameplate","royal_limited"],"cv19_np_033":[1350,0,"nameplate","common"],"cv19_np_034":[13620,1,"nameplate","mythic"],"cv19_np_035":[5800,0,"nameplate","epic"],"cv19_np_036":[6070,1,"nameplate","legendary"],"cv19_np_037":[3240,0,"nameplate","rare"],"cv19_np_038":[6530,1,"nameplate","legendary"],"cv19_np_039":[1150,0,"nameplate","common"],"cv19_np_040":[4960,1,"nameplate","epic"],"cv19_np_041":[7230,0,"nameplate","legendary"],"cv19_np_042":[2900,1,"nameplate","rare"],"cv19_np_043":[3140,0,"nameplate","rare"],"cv19_np_044":[27950,1,"nameplate","exclusive"],"cv19_np_045":[1560,0,"nameplate","uncommon"],"cv19_bg_001":[16410,1,"badge","mythic"],"cv19_bg_002":[8630,0,"badge","legendary"],"cv19_bg_003":[8860,1,"badge","legendary"],"cv19_bg_004":[3030,0,"badge","rare"],"cv19_bg_005":[5290,1,"badge","epic"],"cv19_bg_006":[1950,0,"badge","uncommon"],"cv19_bg_007":[3730,0,"badge","rare"],"cv19_bg_008":[6030,1,"badge","legendary"],"cv19_bg_009":[1650,0,"badge","uncommon"],"cv19_bg_010":[6490,1,"badge","legendary"],"cv19_bg_011":[1500,0,"badge","common"],"cv19_bg_012":[4920,1,"badge","epic"],"cv19_bg_013":[5150,0,"badge","epic"],"cv19_bg_014":[3860,1,"badge","rare"],"cv19_bg_015":[2050,0,"badge","uncommon"],"cv19_bg_016":[19910,1,"badge","exclusive"],"cv19_bg_017":[1290,0,"badge","common"],"cv19_bg_018":[12370,1,"badge","mythic"],"cv19_bg_019":[4550,0,"badge","epic"],"cv19_bg_020":[8820,1,"badge","legendary"],"cv19_bg_021":[3990,0,"badge","rare"],"cv19_bg_022":[5250,1,"badge","epic"],"cv19_bg_023":[1490,0,"badge","common"],"cv19_bg_024":[3190,1,"badge","rare"],"cv19_bg_025":[9990,0,"badge","legendary"],"cv19_bg_026":[34250,1,"badge","royal_limited"],"cv19_bg_027":[3890,0,"badge","rare"],"cv19_bg_028":[6680,0,"badge","legendary"],"cv19_bg_029":[4880,1,"badge","epic"],"cv19_bg_030":[3090,0,"badge","rare"],"cv19_bg_031":[35410,1,"badge","royal_limited"],"cv19_bg_032":[2000,0,"badge","uncommon"],"cv19_bg_033":[23870,1,"badge","exclusive"],"cv19_bg_034":[8080,0,"badge","legendary"],"cv19_bg_035":[16330,1,"badge","mythic"],"cv19_bg_036":[2990,0,"badge","rare"],"cv19_bg_037":[8780,1,"badge","legendary"],"cv19_bg_038":[2400,0,"badge","uncommon"],"cv19_bg_039":[5210,1,"badge","epic"],"cv19_bg_040":[1440,0,"badge","common"],"cv19_bg_041":[2650,1,"badge","rare"],"cv19_bg_042":[5910,0,"badge","epic"],"cv19_bg_043":[26200,1,"badge","exclusive"],"cv19_bg_044":[1800,0,"badge","uncommon"],"cv19_bg_045":[10660,1,"badge","mythic"],"cv19_un_001":[1230,0,"username_fx","common"],"cv19_un_002":[7110,1,"username_fx","legendary"],"cv19_un_003":[5310,0,"username_fx","epic"],"cv19_un_004":[1130,0,"username_fx","common"],"cv19_un_005":[11830,1,"username_fx","mythic"],"cv19_un_006":[4000,0,"username_fx","epic"],"cv19_un_007":[8280,1,"username_fx","legendary"],"cv19_un_008":[3940,0,"username_fx","rare"],"cv19_un_009":[8740,1,"username_fx","legendary"],"cv19_un_010":[1330,0,"username_fx","common"],"cv19_un_011":[5170,1,"username_fx","epic"],"cv19_un_012":[9440,0,"username_fx","legendary"],"cv19_un_013":[3610,1,"username_fx","rare"],"cv19_un_014":[3840,0,"username_fx","rare"],"cv19_un_015":[18160,1,"username_fx","exclusive"],"cv19_un_016":[1750,0,"username_fx","uncommon"],"cv19_un_017":[14620,1,"username_fx","mythic"],"cv19_un_018":[6840,0,"username_fx","legendary"],"cv19_un_019":[7070,1,"username_fx","legendary"],"cv19_un_020":[3740,0,"username_fx","rare"],"cv19_un_021":[5500,1,"username_fx","epic"],"cv19_un_022":[2150,0,"username_fx","uncommon"],"cv19_un_023":[5960,1,"username_fx","epic"],"cv19_un_024":[1380,0,"username_fx","common"],"cv19_un_025":[1850,0,"username_fx","uncommon"],"cv19_un_026":[8700,1,"username_fx","legendary"],"cv19_un_027":[1280,0,"username_fx","common"],"cv19_un_028":[5130,1,"username_fx","epic"],"cv19_un_029":[5360,0,"username_fx","epic"],"cv19_un_030":[3070,1,"username_fx","rare"],"cv19_un_031":[2250,0,"username_fx","uncommon"],"cv19_un_032":[22130,1,"username_fx","exclusive"],"cv19_un_033":[1470,0,"username_fx","common"],"cv19_un_034":[10580,1,"username_fx","mythic"],"cv19_un_035":[4760,0,"username_fx","epic"],"cv19_un_036":[7030,1,"username_fx","legendary"],"cv19_un_037":[3200,0,"username_fx","rare"],"cv19_un_038":[5460,1,"username_fx","epic"],"cv19_un_039":[1270,0,"username_fx","common"],"cv19_un_040":[5920,1,"username_fx","epic"],"cv19_bk_001":[8200,0,"background","legendary"],"cv19_bk_002":[30460,1,"background","royal_limited"],"cv19_bk_003":[3090,0,"background","rare"],"cv19_bk_004":[12910,1,"background","mythic"],"cv19_bk_005":[1500,0,"background","uncommon"],"cv19_bk_006":[3790,0,"background","rare"],"cv19_bk_007":[31620,1,"background","royal_limited"],"cv19_bk_008":[2200,0,"background","uncommon"],"cv19_bk_009":[26090,1,"background","exclusive"],"cv19_bk_010":[14310,0,"background","mythic"],"cv19_bk_011":[14550,1,"background","mythic"],"cv19_bk_012":[3690,0,"background","rare"],"cv19_bk_013":[6990,1,"background","legendary"],"cv19_bk_014":[1600,0,"background","uncommon"],"cv19_bk_015":[5420,1,"background","epic"],"cv19_bk_016":[1220,0,"background","common"],"cv19_bk_017":[3350,1,"background","rare"],"cv19_bk_018":[4110,0,"background","epic"],"cv19_bk_019":[28420,1,"background","exclusive"],"cv19_bk_020":[2000,0,"background","uncommon"],"cv19_bk_021":[16880,1,"background","mythic"],"cv19_bk_022":[1410,0,"background","common"],"cv19_bk_023":[9320,1,"background","legendary"],"cv19_bk_024":[5510,0,"background","epic"],"cv19_bk_025":[9790,1,"background","legendary"],"cv19_bk_026":[3950,0,"background","rare"],"cv19_bk_027":[4210,0,"background","epic"],"cv19_bk_028":[10510,1,"background","mythic"],"cv19_bk_029":[3150,0,"background","rare"],"cv19_bk_030":[6950,1,"background","legendary"],"cv19_bk_031":[1100,0,"background","common"],"cv19_bk_032":[5370,1,"background","epic"],"cv19_bk_033":[7650,0,"background","legendary"],"cv19_bk_034":[2810,1,"background","rare"],"cv19_bk_035":[3040,0,"background","rare"],"cv19_bk_036":[20380,1,"background","exclusive"],"cv19_bk_037":[1950,0,"background","uncommon"],"cv19_bk_038":[12840,1,"background","mythic"],"cv19_bk_039":[9050,0,"background","legendary"],"cv19_bk_040":[9280,1,"background","legendary"],"cv19_bl_001":[2940,0,"board_lighting","rare"],"cv19_bl_002":[9750,1,"board_lighting","legendary"],"cv19_bl_003":[2350,0,"board_lighting","uncommon"],"cv19_bl_004":[4170,1,"board_lighting","epic"],"cv19_bl_005":[1160,0,"board_lighting","common"],"cv19_bl_006":[40710,1,"board_lighting","royal_limited"],"cv19_bl_007":[4870,0,"board_lighting","epic"],"cv19_bl_008":[1460,0,"board_lighting","common"],"cv19_bl_009":[5330,1,"board_lighting","epic"],"cv19_bl_010":[5570,0,"board_lighting","epic"],"cv19_bl_011":[3770,1,"board_lighting","rare"],"cv19_bl_012":[2450,0,"board_lighting","uncommon"],"cv19_bl_013":[24340,1,"board_lighting","exclusive"],"cv19_bl_014":[1250,0,"board_lighting","common"],"cv19_bl_015":[16800,1,"board_lighting","mythic"],"cv19_bl_016":[4960,0,"board_lighting","epic"],"cv19_bl_017":[9240,1,"board_lighting","legendary"],"cv19_bl_018":[3900,0,"board_lighting","rare"],"cv19_bl_019":[5660,1,"board_lighting","epic"],"cv19_bl_020":[1440,0,"board_lighting","common"],"cv19_bl_021":[4130,1,"board_lighting","epic"],"cv19_bl_022":[6400,0,"board_lighting","legendary"],"cv19_bl_023":[44670,1,"board_lighting","royal_limited"],"cv19_bl_024":[3800,0,"board_lighting","rare"],"cv19_bl_025":[11130,1,"board_lighting","mythic"],"cv19_bl_026":[1700,0,"board_lighting","uncommon"],"cv19_bl_027":[7570,1,"board_lighting","legendary"],"cv19_bl_028":[7800,0,"board_lighting","legendary"],"cv19_bl_029":[8040,1,"board_lighting","legendary"],"cv19_bl_030":[3690,0,"board_lighting","rare"],"cv19_bl_031":[12520,0,"board_lighting","mythic"],"cv19_bl_032":[12760,1,"board_lighting","mythic"],"cv19_bl_033":[2890,0,"board_lighting","rare"],"cv19_bl_034":[9200,1,"board_lighting","legendary"],"cv19_bl_035":[1800,0,"board_lighting","uncommon"],"cv19_sd_001":[5620,1,"sound","epic"],"cv19_sd_002":[1400,0,"sound","common"],"cv19_sd_003":[2560,1,"sound","rare"],"cv19_sd_004":[4320,0,"sound","epic"],"cv19_sd_005":[18630,1,"sound","exclusive"],"cv19_sd_006":[2200,0,"sound","uncommon"],"cv19_sd_007":[15090,1,"sound","mythic"],"cv19_sd_008":[1190,0,"sound","common"],"cv19_sd_009":[7530,1,"sound","legendary"],"cv19_sd_010":[5720,0,"sound","epic"],"cv19_sd_011":[8000,1,"sound","legendary"],"cv19_sd_012":[3150,0,"sound","rare"],"cv19_sd_013":[4420,1,"sound","epic"],"cv19_sd_014":[1380,0,"sound","common"],"cv19_sd_015":[3850,1,"sound","rare"],"cv19_sd_016":[9160,0,"sound","legendary"],"cv19_sd_017":[1280,0,"sound","common"],"cv19_sd_018":[5580,1,"sound","epic"],"cv19_sd_019":[9860,0,"sound","legendary"],"cv19_sd_020":[3520,1,"sound","rare"],"cv19_sd_021":[3750,0,"sound","rare"],"cv19_sd_022":[22590,1,"sound","exclusive"],"cv19_sd_023":[2150,0,"sound","uncommon"],"cv19_sd_024":[11050,1,"sound","mythic"],"cv19_sd_025":[11280,0,"sound","mythic"],"cv19_sd_026":[7490,1,"sound","legendary"],"cv19_sd_027":[3650,0,"sound","rare"],"cv19_sd_028":[7960,1,"sound","legendary"],"cv19_sd_029":[1550,0,"sound","uncommon"],"cv19_sd_030":[4370,1,"sound","epic"],"cv19_sd_031":[1340,0,"sound","common"],"cv19_sd_032":[36920,1,"sound","royal_limited"],"cv19_sd_033":[5070,0,"sound","epic"],"cv19_sd_034":[25380,1,"sound","exclusive"],"cv19_sd_035":[1950,0,"sound","uncommon"],"cv19_sd_036":[13840,1,"sound","mythic"],"cv19_sd_037":[1130,0,"sound","common"],"cv19_sd_038":[1640,0,"sound","uncommon"],"cv19_sd_039":[26550,1,"sound","exclusive"],"cv19_sd_040":[1430,0,"sound","common"],"cv19_cr_001":[15010,1,"cursor_fx","mythic"],"cv19_cr_002":[5170,0,"cursor_fx","epic"],"cv19_cr_003":[7450,1,"cursor_fx","legendary"],"cv19_cr_004":[3100,0,"cursor_fx","rare"],"cv19_cr_005":[5870,1,"cursor_fx","epic"],"cv19_cr_006":[1220,0,"cursor_fx","common"],"cv19_cr_007":[4330,1,"cursor_fx","epic"],"cv19_cr_008":[8610,0,"cursor_fx","legendary"],"cv19_cr_009":[40880,1,"cursor_fx","royal_limited"],"cv19_cr_010":[3000,0,"cursor_fx","rare"],"cv19_cr_011":[17340,1,"cursor_fx","mythic"],"cv19_cr_012":[1900,0,"cursor_fx","uncommon"],"cv19_cr_013":[17800,1,"cursor_fx","mythic"],"cv19_cr_014":[6010,0,"cursor_fx","legendary"],"cv19_cr_015":[6240,1,"cursor_fx","legendary"],"cv19_cr_016":[2900,0,"cursor_fx","rare"],"cv19_cr_017":[4660,1,"cursor_fx","epic"],"cv19_cr_018":[2300,0,"cursor_fx","uncommon"],"cv19_cr_019":[5130,0,"cursor_fx","epic"],"cv19_cr_020":[7410,1,"cursor_fx","legendary"],"cv19_cr_021":[2000,0,"cursor_fx","uncommon"],"cv19_cr_022":[5830,1,"cursor_fx","epic"],"cv19_cr_023":[1170,0,"cursor_fx","common"],"cv19_cr_024":[3260,1,"cursor_fx","rare"],"cv19_cr_025":[4530,0,"cursor_fx","epic"],"cv19_cr_026":[44850,1,"cursor_fx","royal_limited"],"cv19_cr_027":[2390,0,"cursor_fx","uncommon"],"cv19_cr_028":[13300,1,"cursor_fx","mythic"],"cv19_cr_029":[1370,0,"cursor_fx","common"],"cv19_cr_030":[9740,1,"cursor_fx","legendary"],"cv19_cr_031":[5920,0,"cursor_fx","epic"],"cv19_cr_032":[6200,1,"cursor_fx","legendary"],"cv19_cr_033":[3860,0,"cursor_fx","rare"],"cv19_cr_034":[4620,1,"cursor_fx","epic"],"cv19_cr_035":[1160,0,"cursor_fx","common"],"cv19_td_001":[3050,1,"tournament_deco","rare"],"cv19_td_002":[7370,0,"tournament_deco","legendary"],"cv19_td_003":[23640,1,"tournament_deco","exclusive"],"cv19_td_004":[3750,0,"tournament_deco","rare"],"cv19_td_005":[8070,0,"tournament_deco","legendary"],"cv19_td_006":[2720,1,"tournament_deco","rare"],"cv19_td_007":[2950,0,"tournament_deco","rare"],"cv19_td_008":[24800,1,"tournament_deco","exclusive"],"cv19_td_009":[2350,0,"tournament_deco","uncommon"],"cv19_td_010":[17260,1,"tournament_deco","mythic"],"cv19_td_011":[17490,0,"tournament_deco","mythic"],"cv19_td_012":[9700,1,"tournament_deco","legendary"],"cv19_td_013":[2850,0,"tournament_deco","rare"],"cv19_td_014":[6160,1,"tournament_deco","legendary"],"cv19_td_015":[1750,0,"tournament_deco","uncommon"],"cv19_td_016":[4580,1,"tournament_deco","epic"],"cv19_td_017":[1110,0,"tournament_deco","common"],"cv19_td_018":[2510,1,"tournament_deco","rare"],"cv19_td_019":[5280,0,"tournament_deco","epic"],"cv19_td_020":[27600,1,"tournament_deco","exclusive"],"cv19_td_021":[2140,0,"tournament_deco","uncommon"],"cv19_td_022":[12050,1,"tournament_deco","mythic"],"cv19_td_023":[1310,0,"tournament_deco","common"],"cv19_td_024":[8490,1,"tournament_deco","legendary"],"cv19_td_025":[4680,0,"tournament_deco","epic"],"cv19_td_026":[1200,0,"tournament_deco","common"],"cv19_td_027":[13220,1,"tournament_deco","mythic"],"cv19_td_028":[5380,0,"tournament_deco","epic"],"cv19_td_029":[9660,1,"tournament_deco","legendary"],"cv19_td_030":[3810,0,"tournament_deco","rare"],"cv19_td_031":[4070,1,"tournament_deco","epic"],"cv19_td_032":[1400,0,"tournament_deco","common"],"cv19_td_033":[4540,1,"tournament_deco","epic"],"cv19_td_034":[6820,0,"tournament_deco","legendary"],"cv19_td_035":[37100,1,"tournament_deco","royal_limited"],"cv19_sn_001":[3700,0,"seasonal","rare"],"cv19_sn_002":[15550,1,"seasonal","mythic"],"cv19_sn_003":[2100,0,"seasonal","uncommon"],"cv19_sn_004":[16010,1,"seasonal","mythic"],"cv19_sn_005":[16250,0,"seasonal","mythic"],"cv19_sn_006":[8450,1,"seasonal","legendary"],"cv19_sn_007":[3600,0,"seasonal","rare"],"cv19_sn_008":[4870,1,"seasonal","epic"],"cv19_sn_009":[2500,0,"seasonal","uncommon"],"cv19_sn_010":[2800,1,"seasonal","rare"],"cv19_sn_011":[1450,0,"seasonal","common"],"cv19_sn_012":[2200,0,"seasonal","uncommon"],"cv19_sn_013":[4030,1,"seasonal","epic"],"cv19_sn_014":[1350,0,"seasonal","common"],"cv19_sn_015":[4500,1,"seasonal","epic"],"cv19_sn_016":[4730,0,"seasonal","epic"],"cv19_sn_017":[41060,1,"seasonal","royal_limited"],"cv19_sn_018":[1590,0,"seasonal","uncommon"],"cv19_sn_019":[11510,1,"seasonal","mythic"],"cv19_sn_020":[1140,0,"seasonal","common"],"cv19_sn_021":[7950,1,"seasonal","legendary"],"cv19_sn_022":[4130,0,"seasonal","epic"],"cv19_sn_023":[8410,1,"seasonal","legendary"],"cv19_sn_024":[3060,0,"seasonal","rare"],"cv19_sn_025":[4830,1,"seasonal","epic"],"cv19_sn_026":[1340,0,"seasonal","common"],"cv19_sn_027":[3760,1,"seasonal","rare"],"cv19_sn_028":[9580,0,"seasonal","legendary"],"cv19_sn_029":[25850,1,"seasonal","exclusive"],"cv19_sn_030":[2960,0,"seasonal","rare"],"cv19_sn_031":[14300,1,"seasonal","mythic"],"cv19_sn_032":[1850,0,"seasonal","uncommon"],"cv19_sn_033":[3660,0,"seasonal","rare"],"cv19_sn_034":[27010,1,"seasonal","exclusive"],"cv19_sn_035":[1550,0,"seasonal","uncommon"],"cv19_vr_001":[27480,1,"vip_royal","exclusive"],"cv19_vr_002":[15700,1,"vip_royal","mythic"],"cv19_vr_003":[45950,1,"vip_royal","royal_limited"],"cv19_vr_004":[16170,1,"vip_royal","mythic"],"cv19_vr_005":[28410,1,"vip_royal","exclusive"],"cv19_vr_006":[46650,1,"vip_royal","royal_limited"],"cv19_vr_007":[28880,1,"vip_royal","exclusive"],"cv19_vr_008":[17100,1,"vip_royal","mythic"],"cv19_vr_009":[47350,1,"vip_royal","royal_limited"],"cv19_vr_010":[17570,1,"vip_royal","mythic"],"cv19_vr_011":[29810,1,"vip_royal","exclusive"],"cv19_vr_012":[30050,1,"vip_royal","royal_limited"],"cv19_vr_013":[18270,1,"vip_royal","exclusive"],"cv19_vr_014":[10500,1,"vip_royal","mythic"],"cv19_vr_015":[30750,1,"vip_royal","royal_limited"],"cv19_vr_016":[10960,1,"vip_royal","mythic"],"cv19_vr_017":[19210,1,"vip_royal","exclusive"],"cv19_vr_018":[31440,1,"vip_royal","royal_limited"],"cv19_vr_019":[19670,1,"vip_royal","exclusive"],"cv19_vr_020":[11900,1,"vip_royal","mythic"],"cv19_vr_021":[32140,1,"vip_royal","royal_limited"],"cv19_vr_022":[12360,1,"vip_royal","mythic"],"cv19_vr_023":[20600,1,"vip_royal","exclusive"],"cv19_vr_024":[32840,1,"vip_royal","royal_limited"],"cv19_vr_025":[21070,1,"vip_royal","exclusive"],"cv19_vr_026":[13290,1,"vip_royal","mythic"],"cv19_vr_027":[33540,1,"vip_royal","royal_limited"],"cv19_vr_028":[13760,1,"vip_royal","mythic"],"cv19_vr_029":[22000,1,"vip_royal","exclusive"],"cv19_vr_030":[34240,1,"vip_royal","royal_limited"],"cv19_vr_031":[22470,1,"vip_royal","exclusive"],"cv19_vr_032":[14690,1,"vip_royal","mythic"],"cv19_vr_033":[34940,1,"vip_royal","royal_limited"],"cv19_vr_034":[15160,1,"vip_royal","mythic"],"cv19_vr_035":[23400,1,"vip_royal","exclusive"],"cv19_vr_036":[35640,1,"vip_royal","royal_limited"],"cv19_vr_037":[23870,1,"vip_royal","exclusive"],"cv19_vr_038":[16090,1,"vip_royal","mythic"],"cv19_vr_039":[36340,1,"vip_royal","royal_limited"],"cv19_vr_040":[16560,1,"vip_royal","mythic"],"cv19_vr_041":[24800,1,"vip_royal","exclusive"],"cv19_vr_042":[37040,1,"vip_royal","royal_limited"],"cv19_vr_043":[25260,1,"vip_royal","exclusive"],"cv19_vr_044":[17490,1,"vip_royal","mythic"],"cv19_vr_045":[37740,1,"vip_royal","royal_limited"],"cv19_sl_001":[17950,1,"special_legendary","mythic"],"cv19_sl_002":[26200,0,"special_legendary","exclusive"],"cv19_sl_003":[10420,1,"special_legendary","mythic"],"cv19_sl_004":[38670,0,"special_legendary","royal_limited"],"cv19_sl_005":[10880,1,"special_legendary","mythic"],"cv19_sl_006":[27130,0,"special_legendary","exclusive"],"cv19_sl_007":[11350,1,"special_legendary","mythic"],"cv19_sl_008":[39600,0,"special_legendary","royal_limited"],"cv19_sl_009":[11820,1,"special_legendary","mythic"],"cv19_sl_010":[28060,0,"special_legendary","exclusive"],"cv19_sl_011":[12280,1,"special_legendary","mythic"],"cv19_sl_012":[40530,0,"special_legendary","royal_limited"],"cv19_sl_013":[12750,1,"special_legendary","mythic"],"cv19_sl_014":[28990,0,"special_legendary","exclusive"],"cv19_sl_015":[13210,1,"special_legendary","mythic"],"cv19_sl_016":[41460,0,"special_legendary","royal_limited"],"cv19_sl_017":[13680,1,"special_legendary","mythic"],"cv19_sl_018":[29920,0,"special_legendary","exclusive"],"cv19_sl_019":[14150,0,"special_legendary","mythic"],"cv19_sl_020":[42400,1,"special_legendary","royal_limited"],"cv19_sl_021":[14610,0,"special_legendary","mythic"],"cv19_sl_022":[18850,1,"special_legendary","exclusive"],"cv19_sl_023":[15080,0,"special_legendary","mythic"],"cv19_sl_024":[43330,1,"special_legendary","royal_limited"],"cv19_sl_025":[15540,0,"special_legendary","mythic"],"cv19_sl_026":[19790,1,"special_legendary","exclusive"],"cv19_sl_027":[16010,0,"special_legendary","mythic"],"cv19_sl_028":[44260,1,"special_legendary","royal_limited"],"cv19_sl_029":[16480,0,"special_legendary","mythic"],"cv19_sl_030":[20720,1,"special_legendary","exclusive"],"cv19_sl_031":[16940,0,"special_legendary","mythic"],"cv19_sl_032":[45190,1,"special_legendary","royal_limited"],"cv19_sl_033":[17410,0,"special_legendary","mythic"],"cv19_sl_034":[21650,1,"special_legendary","exclusive"],"cv19_sl_035":[17870,0,"special_legendary","mythic"],"cv19_sl_036":[46120,1,"special_legendary","royal_limited"],"cv19_sl_037":[10340,0,"special_legendary","mythic"],"cv19_sl_038":[22580,1,"special_legendary","exclusive"],"cv19_sl_039":[10810,0,"special_legendary","mythic"],"cv19_sl_040":[47060,1,"special_legendary","royal_limited"]};
    let embeddedCount = 0;
    for (const [id, tuple] of Object.entries(EMBEDDED_V18_V19)) {
      const price = Math.floor(Number(tuple[0]));
      if (!Number.isFinite(price) || price < 1100) continue;
      map[id] = {
        price,
        type: tuple[2] || 'cosmetic',
        proOnly: tuple[1] === 1,
        rarity: tuple[3] || 'common',
      };
      embeddedCount++;
    }
    console.log(`[CHESSVERSE V19] Loaded ${embeddedCount} embedded authoritative V18/V19 shop items (total catalog: ${Object.keys(map).length})`);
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
  return res.json({
    ok: true,
    version: '19.0.0',
    totalItems: keys.length,
    v18Count,
    v19Count,
    vipCount: keys.filter((k) => (k.startsWith('cv18_') || k.startsWith('cv19_')) && SHOP_CATALOG[k].proOnly).length,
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