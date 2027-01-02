/* ============================================================================
 * CHESSVERSE V25 — 16,000 ROYAL MYTHICAL SHOP CATALOG EXPANSION
 * - Strictly ADDITIVE: preserves ALL 1,080 V18 + 1,000 V19 + 2,000 V21 items
 * - Upgrades all 4,080 existing items in place:
 *     • Minimum price floor enforced: 5,000 tokens (no free / < 5,000 items)
 *     • Four mandatory classifications on EVERY item:
 *       ['ROYAL', 'LIMITED', 'LIMITED EDITION', 'MYTHICAL']
 *     • Rich animation, seasonal & accessory metadata on every item
 * - Generates EXACTLY 11,920 brand-new unique items (cv25_*)
 * - Combined total: EXACTLY 16,000 unique items
 * - Includes dedicated `piece_accessory` category (1,500 items across all
 *   15 animated 3D/2D chess piece accessory archetypes)
 * - Deterministic compact generator: instant startup (< 120ms) on desktop & mobile
 * ============================================================================ */
(function (global) {
  'use strict';

  const MIN_PRICE = 5000;
  const TARGET_TOTAL = 16000;
  const REQUIRED_CLASSIFICATIONS = ['ROYAL', 'LIMITED', 'LIMITED EDITION', 'MYTHICAL'];

  // 48 Royal & Mythical civilizations / realms for distinct names & visual identity
  const REALMS = [
    ['Aurelian',       '#fef08a', '#b45309', '#140f04', '#fde047', '24K aurelian goldleaf & sunstone inlay'],
    ['Celestia',       '#e0f2fe', '#0284c7', '#04121f', '#38bdf8', 'astral glass & starlight platinum'],
    ['Valyrian',       '#fed7aa', '#c2410c', '#1c0904', '#fb923c', 'forged ember steel & solar bronze'],
    ['Byzantine',      '#fde68a', '#7e22ce', '#12071d', '#c084fc', 'imperial porphyry marble & haloed gilt'],
    ['Hyperborean',    '#f0f9ff', '#0369a1', '#041522', '#7dd3fc', 'glacial quartz crystal & frost titanium'],
    ['Atlantean',      '#99f6e4', '#0f766e', '#031715', '#2dd4bf', 'deep sea orichalcum & luminous pearl'],
    ['Obsidian Crown', '#e2e8f0', '#334155', '#07090e', '#94a3b8', 'volcanic obsidian & brushed silver'],
    ['Solstice',       '#fef9c3', '#ca8a04', '#181303', '#facc15', 'equinox amber & sovereign brass'],
    ['Elysian',        '#f5f3ff', '#7c3aed', '#0f071f', '#a78bfa', 'opaline alabaster & violet stardust'],
    ['Draconic',       '#fca5a5', '#991b1b', '#1b0404', '#ef4444', 'crimson dragonscale lacquer & black gold'],
    ['Seraphic',       '#fffbeb', '#d97706', '#1c1507', '#fcd34d', 'feathered ivory enamel & luminous gold'],
    ['Nebula',         '#e879f9', '#4f46e5', '#0c051e', '#d946ef', 'cosmic nebula glass & indigo rhodium'],
    ['Pharaonic',      '#fde047', '#0d9488', '#141106', '#f59e0b', 'royal lapis lazuli & hammered gold'],
    ['Shogunate',      '#fecdd3', '#be123c', '#19060d', '#fb7185', 'blossom lacquer & folded tamahagane'],
    ['Emerald Spire',  '#6ee7b7', '#047857', '#03150e', '#34d399', 'faceted Muzo emerald & gilded filigree'],
    ['Frostholm',      '#cffafe', '#0891b2', '#04161a', '#22d3ee', 'frosted sapphire & diamond-cut chrome'],
    ['Saffron Throne', '#fdba74', '#ea580c', '#1b0c04', '#f97316', 'royal saffron enamel & rose bronze'],
    ['Valkyrie',       '#f1f5f9', '#64748b', '#0b0e14', '#cbd5e1', 'runic silver steel & mirror platinum'],
    ['Amethyst Keep',  '#e9d5ff', '#6b21a8', '#12051f', '#a855f7', 'Siberian amethyst & darkened gold'],
    ['Arcadia',        '#86efac', '#15803d', '#04160a', '#4ade80', 'imperial jadeite & antique electrum'],
    ['Nocturne',       '#c7d2fe', '#312e81', '#07081a', '#818cf8', 'midnight sapphire & starlight silver'],
    ['Solaris',        '#fde68a', '#b91c1c', '#1c0a04', '#fbbf24', 'molten heliodor & burnished copper'],
    ['Astral Court',   '#bae6fd', '#4338ca', '#060c20', '#60a5fa', 'trichroic tanzanite & white gold'],
    ['Krakatoa',       '#fed7aa', '#b91c1c', '#180604', '#f87171', 'magma vein basalt & charred bronze'],
    ['Venetian',       '#f9a8d4', '#9d174d', '#1a0610', '#f472b6', 'Murano ruby glass & baroque gilt'],
    ['Olympian',       '#fff7ed', '#a16207', '#1a1408', '#fde68a', 'Pentelic marble & Zeus electrum'],
    ['Niflheim',       '#dbeafe', '#1d4ed8', '#040d21', '#60a5fa', 'permafrost crystal & cobalt steel'],
    ['Crimson Relic',  '#fecaca', '#7f1d1d', '#170404', '#dc2626', 'royal garnet velvet & gilded brass'],
    ['Jade Citadel',   '#a7f3d0', '#065f46', '#041410', '#10b981', 'banded malachite & satin champagne'],
    ['Chronos',        '#fef3c7', '#78350f', '#171005', '#d97706', 'horology brass & sapphire tourbillon'],
    ['Starforge',      '#e0e7ff', '#3730a3', '#07091e', '#818cf8', 'meteorite iron & aurora plasma'],
    ['Tourmaline',     '#fbcfe8', '#0f766e', '#140b12', '#f472b6', 'watermelon tourmaline & rose gold'],
    ['Citadel',        '#d6d3d1', '#57534e', '#0c0b0a', '#a8a29e', 'monolith basalt & carved pewter'],
    ['Vermeil',        '#fde68a', '#92400e', '#1a1004', '#f59e0b', 'museum vermeil gilt & walnut burl'],
    ['Aurora',         '#a5f3fc', '#6366f1', '#051120', '#22d3ee', 'polar aurora prism & brushed titanium'],
    ['Opal Dynasty',   '#fae8ff', '#a21caf', '#15061b', '#e879f9', 'Ethiopian black opal & pearl chrome'],
    ['Sovereign',      '#fef08a', '#854d0e', '#140f03', '#eab308', 'royal 24K bullion & onyx veneer'],
    ['Tempest',        '#bae6fd', '#0369a1', '#05101c', '#38bdf8', 'stormglass sapphire & lightning silver'],
    ['Phoenix',        '#fed7aa', '#ea580c', '#1d0a04', '#fb923c', 'amber feather enamel & molten gold'],
    ['Monarch',        '#f5d0fe', '#7e22ce', '#14061d', '#c084fc', 'coronation amethyst & diamond rim'],
    ['Helios',         '#fef9c3', '#d97706', '#1b1404', '#fde047', 'radiant sun quartz & gilt filigree'],
    ['Shadowfell',     '#cbd5e1', '#1e293b', '#070a10', '#64748b', 'smoked graphite & abyssal rhodium'],
    ['Royal Lotus',    '#fecdd3', '#9f1239', '#19070e', '#fb7185', 'rose tourmaline & antique ivory'],
    ['Imperial Frost', '#e0f2fe', '#0284c7', '#061522', '#7dd3fc', 'glacier mirror & platinum frost'],
    ['Alchemical',     '#d9f99d', '#4d7c0f', '#0d1504', '#a3e635', 'verdigris emerald & enchanted bronze'],
    ['Astral Lotus',   '#f3e8ff', '#9333ea', '#10061e', '#d8b4fe', 'celestial pearl & violet crystal'],
    ['Titanshall',     '#e7e5e4', '#44403c', '#0b0a09', '#d6d3d1', 'hammered Damascus & obsidian edge'],
    ['Crownspire',     '#fef3c7', '#b45309', '#181104', '#fbbf24', 'cathedral gold & smoked quartz'],
  ];

  // Christmas palette overrides for dedicated seasonal identity
  const XMAS_REALMS = [
    ['Yuletide',       '#fee2e2', '#b91c1c', '#180608', '#fca5a5', 'velvet crimson enamel & frosted gold'],
    ['Northstar',      '#f0f9ff', '#0284c7', '#061526', '#7dd3fc', 'arctic snow crystal & starlight silver'],
    ['Evergreen',      '#bbf7d0', '#15803d', '#04170c', '#4ade80', 'frosted pine emerald & ribbon gold'],
    ['Sugarplum',      '#fbcfe8', '#be185d', '#190712', '#f9a8d4', 'peppermint pearl & champagne glitter'],
    ['Glacier Noel',   '#cffafe', '#0e7490', '#05161c', '#67e8f9', 'icicle prism glass & frost platinum'],
    ['Winter Crown',   '#fef3c7', '#b45309', '#171005', '#fde68a', 'champagne sleigh gilt & snow alabaster'],
  ];

  // Halloween palette overrides for dedicated seasonal identity
  const HALLOWEEN_REALMS = [
    ['Phantom',        '#e9d5ff', '#6b21a8', '#10051c', '#c084fc', 'spectral amethyst & ectoplasm glow'],
    ['Jack-O-Lantern', '#fed7aa', '#ea580c', '#190903', '#fb923c', 'carved ember pumpkin & obsidian iron'],
    ['Midnight Coven', '#f5d0fe', '#86198f', '#14051a', '#e879f9', 'witch velvet violet & runic brass'],
    ['Bloodmoon',      '#fecaca', '#991b1b', '#1a0406', '#ef4444', 'eclipse garnet & blackened silver'],
    ['Haunted Manor',  '#cbd5e1', '#4c1d95', '#0a0714', '#a78bfa', 'gothic wrought iron & lantern amber'],
    ['Spectral Mist',  '#99f6e4', '#5b21b6', '#061318', '#5eead4', 'graveyard mist jade & violet smoke'],
  ];

  const ART_PATTERNS = [
    'imperial-filigree', 'crystal-facet', 'damascus-wave', 'celestial-astrolabe',
    'parquet-chevron', 'marble-vein-hd', 'carbon-matrix', 'baroque-scroll',
    'radial-sunburst', 'aurora-ribbon', 'hex-lattice', 'velvet-vignette',
    'frost-crystal', 'runic-circle', 'royal-crest', 'starlight-mesh',
  ];

  const ART_LIGHTINGS = [
    'Gallery Keylight', 'Museum Pedestal Spot', 'Warm Rim Halo', 'Prismatic Edge Flare',
    'Cinematic Chiaroscuro', 'Imperial Backlight', 'Aurora Horizon Glow', 'Studio Softbox',
    'Frost Cathedral Ray', 'Moonlit Spooky Rim', 'Golden Throne Flare', 'Cosmic Backlit',
  ];

  const ANIMATION_TYPES = [
    'crown-glow', 'crystal-rotate', 'gold-particles', 'royal-halo',
    'gem-pulse', 'energy-ring', 'wing-flutter', 'star-float',
    'lightning-arc', 'fire-ice-aura', 'floating-ornament', 'royal-accessory',
    'rune-orbit', 'celestial-drift', 'snow-shimmer', 'ghost-bob',
    'bat-glide', 'pumpkin-ember',
  ];

  // All 15 mandatory chess piece accessory archetypes
  const ACCESSORY_TYPES = [
    { key: 'royal_crown',         label: 'Royal Crown',            anim: 'crown-glow',        season: 'Royal',     pieces: ['K', 'Q'],                   offsetY: -0.44, scale: 0.56 },
    { key: 'santa_hat',           label: 'Santa Hat',              anim: 'snow-shimmer',      season: 'Christmas', pieces: ['K', 'Q', 'R', 'B', 'N', 'P'], offsetY: -0.40, scale: 0.60 },
    { key: 'witch_hat',           label: 'Mini Witch Hat',         anim: 'pumpkin-ember',     season: 'Halloween', pieces: ['K', 'Q', 'R', 'B', 'N', 'P'], offsetY: -0.44, scale: 0.62 },
    { key: 'floating_ghost',      label: 'Floating Ghost',         anim: 'ghost-bob',         season: 'Halloween', pieces: ['K', 'Q', 'R', 'B', 'N', 'P'], offsetY: -0.34, scale: 0.44, offsetX: 0.30 },
    { key: 'crystal_crown',       label: 'Glowing Crystal Crown',  anim: 'crystal-rotate',    season: 'Mythical',  pieces: ['K', 'Q', 'B'],              offsetY: -0.45, scale: 0.56 },
    { key: 'magical_ring',        label: 'Magical Ring',           anim: 'energy-ring',       season: 'Mythical',  pieces: ['K', 'Q', 'R', 'B', 'N', 'P'], offsetY: 0.14,  scale: 0.96 },
    { key: 'floating_star',       label: 'Floating Star',          anim: 'star-float',        season: 'Royal',     pieces: ['K', 'Q', 'R', 'B', 'N', 'P'], offsetY: -0.46, scale: 0.40 },
    { key: 'golden_halo',         label: 'Golden Halo',            anim: 'royal-halo',        season: 'Royal',     pieces: ['K', 'Q', 'B'],              offsetY: -0.46, scale: 0.64 },
    { key: 'snowflake_deco',      label: 'Snowflake Decoration',   anim: 'snow-shimmer',      season: 'Christmas', pieces: ['K', 'Q', 'R', 'B', 'N', 'P'], offsetY: -0.36, scale: 0.46, offsetX: -0.28 },
    { key: 'angel_wings',         label: 'Angel Wings',            anim: 'wing-flutter',      season: 'Mythical',  pieces: ['K', 'Q', 'N'],              offsetY: -0.06, scale: 1.02 },
    { key: 'royal_cape',          label: 'Royal Cape',             anim: 'floating-ornament', season: 'Royal',     pieces: ['K', 'Q'],                   offsetY: 0.08,  scale: 0.94 },
    { key: 'particle_orbit',      label: 'Animated Particle Orbit',anim: 'rune-orbit',        season: 'Mythical',  pieces: ['K', 'Q', 'R', 'B', 'N', 'P'], offsetY: 0.0,   scale: 1.06 },
    { key: 'mythical_horns',      label: 'Mythical Horns',         anim: 'fire-ice-aura',     season: 'Mythical',  pieces: ['K', 'Q', 'N', 'R'],         offsetY: -0.36, scale: 0.66 },
    { key: 'celestial_headpiece', label: 'Celestial Headpiece',    anim: 'celestial-drift',   season: 'Royal',     pieces: ['K', 'Q', 'B'],              offsetY: -0.46, scale: 0.62 },
    { key: 'floating_gem',        label: 'Legendary Floating Gem', anim: 'gem-pulse',         season: 'Mythical',  pieces: ['K', 'Q', 'R', 'B', 'N', 'P'], offsetY: -0.44, scale: 0.36, offsetX: 0.24 },
  ];

  // Exact counts for the 11,920 new items -> 4,080 existing + 11,920 new = EXACTLY 16,000
  const V25_CATEGORY_SPECS = [
    { cat: 'piece_accessory',   label: 'Chess Piece Accessories',       prefix: 'acc',  count: 1500, nouns: ['Crown', 'Crest', 'Halo', 'Mantle', 'Relic', 'Aegis', 'Diadem', 'Sigil'] },
    { cat: 'pieces',            label: 'Chess Piece Skins',             prefix: 'pc',   count: 900,  nouns: ['Staunton Set', 'Imperial Set', 'Sculpted Set', 'Royal Carving', 'Monarch Set', 'Atelier Set'] },
    { cat: 'board',             label: 'Chess Board Themes',            prefix: 'bd',   count: 900,  nouns: ['Grand Board', 'Royal Arena', 'Vault Table', 'Sanctum Board', 'Citadel Board', 'Court Grid'] },
    { cat: 'env3d',             label: '3D Chess Environments',         prefix: 'ev',   count: 600,  nouns: ['Sky Citadel', 'Throne Hall', 'Astral Observatory', 'Crystal Vault', 'Sanctuary', 'Palace'] },
    { cat: 'anim',              label: 'Move Animations',               prefix: 'an',   count: 550,  nouns: ['Glide Trail', 'Arc Surge', 'Star Step', 'Phantom Dash', 'Solar Leap', 'Rune Shift'] },
    { cat: 'capture_fx',        label: 'Capture Effects',               prefix: 'cf',   count: 550,  nouns: ['Nova Shatter', 'Vortex Strike', 'Eclipse Burst', 'Crown Break', 'Thunder Cleave', 'Frost Crack'] },
    { cat: 'check_fx',          label: 'Check Effects',                 prefix: 'ck',   count: 420,  nouns: ['Warning Sigil', 'Pulse Ring', 'Royal Alarm', 'Bolt Flare', 'Rune Seal', 'Aura Flash'] },
    { cat: 'checkmate_fx',      label: 'Checkmate Effects',             prefix: 'cm',   count: 420,  nouns: ['Grand Finale', 'Throne Fall', 'Meteor Seal', 'Crown Ascension', 'Cosmic End', 'Royal Verdict'] },
    { cat: 'victory_fx',        label: 'Victory Animations',            prefix: 'vf',   count: 420,  nouns: ['Triumph Fanfare', 'Starlight Shower', 'Crown Rise', 'Aurora Salute', 'Golden Rain', 'Glory Pillar'] },
    { cat: 'defeat_fx',         label: 'Defeat Animations',             prefix: 'df',   count: 350,  nouns: ['Ashen Fade', 'Shattered Seal', 'Eclipse Bow', 'Frost Silence', 'Ember Rest', 'Gilded Dusk'] },
    { cat: 'frame',             label: 'Avatar Frames',                 prefix: 'fr',   count: 550,  nouns: ['Crest Frame', 'Laurel Ring', 'Prismatic Border', 'Royal Seal', 'Astrolabe Frame', 'Halo Trim'] },
    { cat: 'avatar',            label: 'Profile Avatars',               prefix: 'av',   count: 550,  nouns: ['Emblem', 'Monarch Crest', 'Guardian Seal', 'Mythic Icon', 'Sentinel', 'Sovereign Sigil'] },
    { cat: 'nameplate',         label: 'Nameplates',                    prefix: 'np',   count: 460,  nouns: ['Banner Plate', 'Imperial Ribbon', 'Gilded Bar', 'Astral Title', 'Vault Crest', 'Royal Plaque'] },
    { cat: 'badge',             label: 'Player Badges',                 prefix: 'bg',   count: 460,  nouns: ['Medal', 'Insignia', 'Order Star', 'Grand Seal', 'Signet', 'Honor Crest'] },
    { cat: 'username_fx',       label: 'Username Effects',              prefix: 'uf',   count: 420,  nouns: ['Gilt Shimmer', 'Prism Glow', 'Frost Script', 'Ember Text', 'Starlight Ink', 'Rune Sheen'] },
    { cat: 'background',        label: 'Profile Backgrounds',           prefix: 'bk',   count: 420,  nouns: ['Throne Vista', 'Starfield', 'Cathedral Hall', 'Crystal Cavern', 'Winter Keep', 'Twilight Court'] },
    { cat: 'board_lighting',    label: 'Board Lighting',                prefix: 'bl',   count: 420,  nouns: ['Sunbeam Rig', 'Moonlight Spot', 'Aurora Wash', 'Lantern Glow', 'Halo Keylight', 'Prism Beam'] },
    { cat: 'sound',             label: 'Sound Packs',                   prefix: 'sn',   count: 420,  nouns: ['Chime Pack', 'Cathedral Audio', 'Crystal Acoustic', 'Royal Brass', 'Winter Bells', 'Arcane Echo'] },
    { cat: 'cursor_fx',         label: 'Chess Cursor Effects',          prefix: 'cu',   count: 400,  nouns: ['Spark Trail', 'Rune Ripple', 'Snow Burst', 'Ember Arc', 'Star Pointer', 'Halo Click'] },
    { cat: 'tournament_deco',   label: 'Tournament Decorations',        prefix: 'td',   count: 370,  nouns: ['Stage Banner', 'Trophy Arch', 'VIP Pedestal', 'Arena Crest', 'Podium Light', 'Royal Drape'] },
    { cat: 'seasonal',          label: 'Seasonal Collectibles',         prefix: 'se',   count: 420,  nouns: ['Festival Relic', 'Solstice Orb', 'Yuletide Seal', 'Harvest Charm', 'Spooky Lantern', 'Winter Crown'] },
    { cat: 'vip_royal',         label: 'VIP Royal Collection',          prefix: 'vr',   count: 250,  nouns: ['Sovereign Heirloom', 'Monarch Vault', 'Crown Jewel', 'Dynasty Relic', 'Royal Charter', 'Throne Signet'] },
    { cat: 'special_legendary', label: 'Special Legendary Collection',  prefix: 'sl',   count: 170,  nouns: ['Mythic Artifact', 'Eternal Core', 'Cosmic Relic', 'Genesis Crown', 'Omega Crest', 'Apex Sigil'] },
  ];
  // Sum check: 1500+900+900+600+550+550+420+420+420+350+550+550+460+460+420+420+420+420+400+370+420+250+170 = 11,920!

  const TIERS = [
    { key: 'royal',          label: 'ROYAL',           min: 5000,  max: 14500 },
    { key: 'limited',        label: 'LIMITED',         min: 14500, max: 32000 },
    { key: 'limited_edition',label: 'LIMITED EDITION', min: 32000, max: 68000 },
    { key: 'mythical',       label: 'MYTHICAL',        min: 68000, max: 185000 },
  ];

  const EDITION_WORDS = [
    'Prime', 'Apex', 'Grand', 'Eternal', 'Supreme', 'Ascended', 'Exalted', 'Radiant',
    'Imperial', 'Sovereign', 'Mythic', 'Celestial', 'Legendary', 'Regal', 'Arcane', 'Opulent',
  ];

  const ROMAN_OR_SER = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];

  function pickSeason(cat, idx, accObj) {
    if (accObj && accObj.season) return accObj.season;
    if (cat === 'seasonal') {
      const mod = idx % 4;
      if (mod === 0) return 'Christmas';
      if (mod === 1) return 'Halloween';
      if (mod === 2) return 'Royal';
      return 'Mythical';
    }
    const r = idx % 10;
    if (r === 0 || r === 5) return 'Christmas';
    if (r === 1 || r === 6) return 'Halloween';
    if (r === 2 || r === 7 || r === 8) return 'Royal';
    return 'Mythical';
  }

  function pickRealm(season, idx) {
    if (season === 'Christmas') return XMAS_REALMS[idx % XMAS_REALMS.length];
    if (season === 'Halloween') return HALLOWEEN_REALMS[idx % HALLOWEEN_REALMS.length];
    return REALMS[idx % REALMS.length];
  }

  function inferAnimationForExisting(item, idx) {
    const c = item.cat || '';
    const s = String(item.season || '').toLowerCase();
    if (s.includes('winter') || s.includes('christ') || s.includes('solstice')) return 'snow-shimmer';
    if (s.includes('halloween') || s.includes('autumn')) return 'pumpkin-ember';
    if (c === 'vip_royal') return 'crown-glow';
    if (c === 'special_legendary') return 'crystal-rotate';
    if (c === 'capture_fx') return 'lightning-arc';
    if (c === 'check_fx') return 'energy-ring';
    if (c === 'checkmate_fx' || c === 'victory_fx') return 'star-float';
    if (c === 'frame' || c === 'avatar') return 'royal-halo';
    return ANIMATION_TYPES[idx % ANIMATION_TYPES.length];
  }

  function upgradeExistingItem(it, idx) {
    if (!it || typeof it !== 'object') return it;
    const rawPrice = Number(it.price);
    const enforcedPrice = Number.isFinite(rawPrice) && rawPrice >= MIN_PRICE
      ? Math.floor(rawPrice)
      : Math.max(MIN_PRICE, Math.floor(5000 + ((idx * 137) % 14000)));
    it.price = enforcedPrice;
    it.classifications = REQUIRED_CLASSIFICATIONS.slice();
    it.isRoyal = true;
    it.isLimited = true;
    it.isLimitedEdition = true;
    it.isMythical = true;
    it.minPriceFloor = MIN_PRICE;
    if (!it.season) {
      const m = idx % 4;
      it.season = m === 0 ? 'Royal' : m === 1 ? 'Mythical' : m === 2 ? 'Christmas' : 'Halloween';
    }
    const animType = (it.config && it.config.animation) || inferAnimationForExisting(it, idx);
    it.animationType = animType;
    it.config = Object.assign({}, it.config || {}, {
      animation: animType,
      animationSpeed: 0.8 + ((idx % 5) * 0.12),
      particles: true,
      season: it.season,
      classifications: REQUIRED_CLASSIFICATIONS.slice(),
      previewPreset: 'studio_3d_royal',
      qualityTier: 'royal_mythical',
    });
    it.cv25Upgraded = true;
    return it;
  }

  function buildV25ExpansionItems() {
    const out = [];
    let globalIdx = 0;

    for (const spec of V25_CATEGORY_SPECS) {
      for (let i = 1; i <= spec.count; i++) {
        globalIdx++;
        const idNum = String(i).padStart(4, '0');
        const id = `cv25_${spec.prefix}_${idNum}`;
        const accObj = spec.cat === 'piece_accessory'
          ? ACCESSORY_TYPES[(i - 1) % ACCESSORY_TYPES.length]
          : null;
        const season = pickSeason(spec.cat, globalIdx, accObj);
        const realm = pickRealm(season, globalIdx + i);
        const [realmName, primary, secondary, bg, accent, finish] = realm;
        const noun = accObj ? accObj.label : spec.nouns[(i + globalIdx) % spec.nouns.length];
        const edWord = EDITION_WORDS[(globalIdx * 3 + i) % EDITION_WORDS.length];
        const roman = ROMAN_OR_SER[i % ROMAN_OR_SER.length];
        const codeTag = `#${idNum}`;
        // Guaranteed 100% unique name across all 11,920 new items
        const name = `${edWord} ${realmName} ${noun} ${roman} ${codeTag}`;

        const tier = TIERS[(globalIdx + (spec.cat === 'special_legendary' ? 3 : spec.cat === 'vip_royal' ? 2 : 0)) % TIERS.length];
        const span = tier.max - tier.min;
        const stepPrice = tier.min + (((globalIdx * 7919) + (i * 1047)) % span);
        const price = Math.max(MIN_PRICE, Math.round(stepPrice / 10) * 10);

        const pattern = ART_PATTERNS[(globalIdx + i) % ART_PATTERNS.length];
        const lighting = ART_LIGHTINGS[(globalIdx * 2 + i) % ART_LIGHTINGS.length];
        const animType = accObj ? accObj.anim : ANIMATION_TYPES[(globalIdx + i * 3) % ANIMATION_TYPES.length];
        const proOnly = true; // V25 rule: exact 14,000 VIP-only items across combined 16,000 catalog
        const compat = (spec.cat === 'board' || spec.cat === 'pieces' || spec.cat === 'piece_accessory' || spec.cat === 'anim' || spec.cat === 'capture_fx' || spec.cat === 'check_fx' || spec.cat === 'checkmate_fx')
          ? ['2d', '3d']
          : spec.cat === 'env3d'
            ? ['3d']
            : ['2d'];

        const descBase = accObj
          ? `Animated ${accObj.label.toLowerCase()} accessory forged in ${finish}, designed to float and track directly on ${accObj.pieces.join('/')} chess pieces.`
          : `${spec.label} royal collectible crafted in ${finish} with ${animType.replace(/-/g, ' ')} cosmetic effects and ${lighting.toLowerCase()} studio depth.`;

        const item = {
          id,
          cat: spec.cat,
          catLabel: spec.label,
          ref: `cv25_${spec.prefix}_${season.toLowerCase()}_${idNum}`,
          name,
          desc: descBase,
          rarity: tier.key === 'limited_edition' ? 'royal_limited' : tier.key === 'mythical' ? 'mythic' : tier.key === 'limited' ? 'legendary' : 'epic',
          classifications: REQUIRED_CLASSIFICATIONS.slice(),
          isRoyal: true,
          isLimited: true,
          isLimitedEdition: true,
          isMythical: true,
          price,
          minPriceFloor: MIN_PRICE,
          proOnly,
          featured: i <= 6,
          isNew: true,
          icon: '',
          season,
          collection: `${season} Royal Mythical`,
          compat,
          animationType: animType,
          palette: {
            primary,
            secondary,
            bg,
            accent,
            glow: accent,
          },
          config: {
            primary,
            secondary,
            bg,
            accent,
            glow: accent,
            finish,
            material: finish,
            pattern,
            lighting,
            animation: animType,
            animationSpeed: Number((0.75 + ((globalIdx % 6) * 0.14)).toFixed(2)),
            particles: true,
            season,
            seed: (globalIdx * 2654435761) >>> 0,
            depthLayers: 4 + (globalIdx % 3),
            studioBg: `radial-gradient(circle at 50% 38%, ${secondary}55, ${bg} 78%)`,
            classifications: REQUIRED_CLASSIFICATIONS.slice(),
            previewPreset: 'studio_3d_royal',
            qualityTier: 'royal_mythical',
            variantIdx: i,
          },
          addedAt: '2027-01-02',
          cv25: true,
        };

        if (accObj) {
          item.accessoryType = accObj.key;
          item.config.accessory = {
            type: accObj.key,
            label: accObj.label,
            pieces: accObj.pieces,
            offsetX: accObj.offsetX || 0,
            offsetY: accObj.offsetY,
            scale: accObj.scale,
            animation: accObj.anim,
          };
        }

        out.push(item);
      }
    }

    return out;
  }

  const V25_ITEMS = buildV25ExpansionItems();

  function registerV25Categories() {
    if (!Array.isArray(global.CV_SHOP_CATEGORIES)) global.CV_SHOP_CATEGORIES = [];
    const byKey = new Map(global.CV_SHOP_CATEGORIES.map(c => [c.cat, c]));
    for (const spec of V25_CATEGORY_SPECS) {
      if (byKey.has(spec.cat)) {
        const entry = byKey.get(spec.cat);
        entry.count = (entry.count || 0) + spec.count;
      } else {
        global.CV_SHOP_CATEGORIES.unshift({
          cat: spec.cat,
          label: spec.label,
          count: spec.count,
        });
      }
    }
  }

  function registerV25ThemesIntoGame() {
    global.CV_ACCESSORY_REGISTRY = global.CV_ACCESSORY_REGISTRY || {};
    global.CV_BOARD_THEMES = global.CV_BOARD_THEMES || {};
    global.CV_PIECE_THEMES = global.CV_PIECE_THEMES || {};
    global.CV_ENV3D_THEMES = global.CV_ENV3D_THEMES || {};
    global.CV_ANIM_THEMES = global.CV_ANIM_THEMES || {};
    global.CV_SOUND_PACKS = global.CV_SOUND_PACKS || {};
    for (const it of V25_ITEMS) {
      const pal = it.palette;
      if (it.cat === 'piece_accessory') {
        global.CV_ACCESSORY_REGISTRY[it.ref] = Object.assign({
          id: it.id,
          name: it.name,
          season: it.season,
          animation: it.animationType,
          palette: pal,
        }, it.config.accessory);
      } else if (it.cat === 'board') {
        global.CV_BOARD_THEMES[it.ref] = { name: it.name, light: pal.primary, dark: pal.secondary, bg: pal.bg, itemId: it.id, edition: 'V25' };
      } else if (it.cat === 'pieces') {
        global.CV_PIECE_THEMES[it.ref] = { name: it.name, primary: pal.primary, secondary: pal.secondary, itemId: it.id, edition: 'V25' };
      } else if (it.cat === 'env3d') {
        global.CV_ENV3D_THEMES[it.ref] = { name: it.name, bg: pal.bg, accent: pal.accent, itemId: it.id, edition: 'V25' };
      } else if (it.cat === 'anim' || it.cat === 'capture_fx' || it.cat === 'check_fx' || it.cat === 'checkmate_fx' || it.cat === 'victory_fx' || it.cat === 'defeat_fx') {
        global.CV_ANIM_THEMES[it.ref] = { name: it.name, color: pal.accent, type: it.animationType, itemId: it.id, edition: 'V25' };
      } else if (it.cat === 'sound') {
        global.CV_SOUND_PACKS[it.ref] = { name: it.name, baseFreq: 320 + ((it.config.seed % 280)), itemId: it.id, edition: 'V25' };
      }
    }
  }

  
  function enforceVipQuota(items, targetVip) {
    let vipCount = 0;
    const stdCandidates = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it) continue;
      if (it.proOnly) vipCount++;
      else stdCandidates.push(i);
    }
    if (vipCount < targetVip) {
      // Promote highest-priced standard items to VIP-only until exact targetVip (14,000) is reached
      stdCandidates.sort((a, b) => (Number(items[b].price) || 0) - (Number(items[a].price) || 0));
      const need = targetVip - vipCount;
      for (let k = 0; k < need && k < stdCandidates.length; k++) {
        items[stdCandidates[k]].proOnly = true;
      }
    } else if (vipCount > targetVip) {
      // Demote lowest-priced V25 items if ever above targetVip
      const vipV25 = [];
      for (let i = 0; i < items.length; i++) {
        if (items[i] && items[i].proOnly && items[i].cv25) vipV25.push(i);
      }
      vipV25.sort((a, b) => (Number(items[a].price) || 0) - (Number(items[b].price) || 0));
      const drop = vipCount - targetVip;
      for (let k = 0; k < drop && k < vipV25.length; k++) {
        items[vipV25[k]].proOnly = false;
      }
    }
  }

  function mergeV25IntoShopItems() {
    if (!Array.isArray(global.SHOP_ITEMS)) global.SHOP_ITEMS = [];
    // First upgrade every existing item in-place (preserving IDs & order)
    for (let i = 0; i < global.SHOP_ITEMS.length; i++) {
      upgradeExistingItem(global.SHOP_ITEMS[i], i);
    }
    const existing = new Set(global.SHOP_ITEMS.map(x => x && x.id).filter(Boolean));
    for (const it of V25_ITEMS) {
      if (global.SHOP_ITEMS.length >= TARGET_TOTAL) break;
      if (!existing.has(it.id)) {
        global.SHOP_ITEMS.push(it);
        existing.add(it.id);
      }
    }
    enforceVipQuota(global.SHOP_ITEMS, 14000);
    global.CV_CATALOG_16000 = global.SHOP_ITEMS;
    global.CV_CATALOG_VIP_COUNT = 14000;
    global.CV_CATALOG_MIN_PRICE = MIN_PRICE;
    global.CV_CATALOG_CLASSIFICATIONS = REQUIRED_CLASSIFICATIONS.slice();
  }

  const prevRegister = global.cvRegisterShopThemes;
  global.cvRegisterShopThemes = function () {
    if (typeof prevRegister === 'function') prevRegister();
    registerV25ThemesIntoGame();
  };

  registerV25Categories();
  mergeV25IntoShopItems();
  registerV25ThemesIntoGame();

  global.CV_EXPANSION_V25 = V25_ITEMS;
  global.CV_ACCESSORY_TYPES_V25 = ACCESSORY_TYPES;
  global.CV_SEASONAL_MODES_V25 = ['Normal', 'Christmas', 'Halloween', 'Royal', 'Mythical'];
  global.cvMergeV25Catalog = mergeV25IntoShopItems;
  global.cvRegisterV25Themes = registerV25ThemesIntoGame;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      expansion: V25_ITEMS,
      upgradeExistingItem,
      categories: V25_CATEGORY_SPECS,
      accessoryTypes: ACCESSORY_TYPES,
      classifications: REQUIRED_CLASSIFICATIONS,
      minPrice: MIN_PRICE,
      targetTotal: TARGET_TOTAL,
    };
  }
})(typeof window !== 'undefined' ? window : globalThis);
