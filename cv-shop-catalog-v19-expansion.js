/* ============================================================================
 * CHESSVERSE V19 — 1,000-ITEM LUXURY EXPANSION CATALOG
 * - Preserves ALL 1,080 existing V18 items intact (cv18_*)
 * - Adds EXACTLY 1,000 brand-new unique items (cv19_*):
 *     • 500 additional standard items (proOnly: false)
 *     • 500 additional VIP-exclusive items (proOnly: true)
 * - Combined total: 2,080 items (1,000 VIP-exclusive / 1,080 standard)
 * - Strict pricing across 8 rarities (ALL items >= 1,100 tokens)
 * - Includes Royal Limited tier (30,000+ tokens)
 * - Rich artwork metadata (material, pattern, lighting, finish, variant)
 * ============================================================================ */
(function (global) {
  'use strict';

  // 24 brand-new V19 luxury themes distinct from V18
  const V19_THEMES = [
    ['Black Diamond',   '#e2e8f0', '#334155', '#06070a', 'cut black diamond & brushed platinum',    1.04],
    ['Sovereign Pearl', '#fff7ed', '#d4a373', '#1d1612', 'lustrous South Sea pearl & warm gold',    1.08],
    ['Onyx Imperial',   '#f5d08a', '#7c5c26', '#0c0a08', 'carved black onyx & imperial gold leaf',  0.96],
    ['Solaris Gold',    '#fef08a', '#ca8a04', '#1f1606', 'burnished solar gold & amber glass',      1.14],
    ['Nebula Void',     '#c084fc', '#4f46e5', '#090717', 'deep nebula indigo & violet stardust',    1.28],
    ['Titanium Pulse',  '#cbd5e1', '#0ea5e9', '#0a1119', 'aerospace titanium & electric blue rim',  1.18],
    ['Bordeaux Velvet', '#fda4af', '#881337', '#1d080f', 'bordeaux velvet & aged champagne trim',   0.92],
    ['Tourmaline',      '#5eead4', '#be123c', '#0b1718', 'bi-color tourmaline & rose brass',        1.24],
    ['Malachite',       '#4ade80', '#166534', '#06180d', 'banded green malachite & satin gold',     1.10],
    ['Biscay Blue',     '#93c5fd', '#1e3a8a', '#071124', 'abyssal biscay blue & silvered nickel',   1.20],
    ['Champagne Noir',  '#f3e1b8', '#8f7240', '#0e0d0b', 'vintage champagne silk & matte noir',     1.02],
    ['Moonstone',       '#e0f2fe', '#64748b', '#0f1620', 'adularescent moonstone & frosted chrome', 1.32],
    ['Blood Garnet',    '#fca5a5', '#7f1d1d', '#1c0606', 'cabochon garnet & darkened bronze',       0.90],
    ['Cobalt Forged',   '#60a5fa', '#1d4ed8', '#070f21', 'forged cobalt alloy & ice white edge',    1.16],
    ['Sunstone',        '#fed7aa', '#c2410c', '#1e0e06', 'aventurescent sunstone & burnished gold', 1.06],
    ['Morganite',       '#fbcfe8', '#9d174d', '#1f0d16', 'rose morganite & champagne filigree',     1.22],
    ['Bronze Relic',    '#f6c28b', '#92400e', '#1a1109', 'museum patinated bronze & ivory inlay',   0.88],
    ['Silvered Dusk',   '#e5e7eb', '#6b7280', '#101216', 'hand-hammered silver & twilight slate',   1.12],
    ['Lapis Royal',     '#7dd3fc', '#1e40af', '#09132b', 'flecked lapis lazuli & sovereign gold',   1.00],
    ['Peridot Luxe',    '#bef264', '#3f6212', '#101806', 'vivid peridot crystal & olive brass',     1.26],
    ['Cinnabar',        '#fdba74', '#991b1b', '#1e0908', 'carved cinnabar lacquer & antique gilt',  0.94],
    ['Indigo Zenith',   '#a5b4fc', '#3730a3', '#0b0d24', 'zenith indigo glass & starlit silver',    1.30],
    ['Pearl Mirage',    '#f8fafc', '#94a3b8', '#151921', 'opalescent pearl & mirror steel',         1.36],
    ['Obsidian Flame',  '#fbbf24', '#b91c1c', '#120806', 'volcanic obsidian & ember gold vein',     0.84],
  ];

  const PATTERNS = ['marble-vein', 'obsidian-facet', 'gold-filigree', 'crystal-prism', 'carbon-weave', 'celestial-grid', 'damascus', 'velvet-halo'];
  const MATERIALS = ['Italian Marble', 'Volcanic Obsidian', 'Brushed 24K Gold', 'Cut Crystal', 'Forged Carbon', 'Starlight Glass', 'Satin Platinum', 'Lacquer & Brass'];
  const LIGHTINGS = ['Warm Key Rim', 'Ambient Halo', 'Museum Spotlight', 'Prismatic Edge', 'Eclipse Vignette', 'Imperial Glow'];

  // Exactly 1,000 new items across all 22 existing categories
  const V19_CATEGORY_SPECS = [
    {
      cat: 'pieces', label: 'Chess Piece Skins', count: 80, prefix: 'pc', icon: '♛', compat: ['2d', '3d'],
      nouns: ['Monarch Sculpt', 'Imperial Guard', 'Cathedral Edition', 'Reliquary Set', 'Vanguard Army', 'Crownline Series', 'Artisan Staunton', 'Sovereign Legion'],
      descFn: (t, n) => `V19 sculpted ${n.toLowerCase()} forged in ${t[4]}, engineered with crisp silhouettes for 2D and 3D boards.`,
      refBase: 'pc19'
    },
    {
      cat: 'board', label: 'Chess Board Themes', count: 80, prefix: 'bd', icon: '▦', compat: ['2d', '3d'],
      nouns: ['Palace Checker', 'Atelier Slab', 'Vault Parquet', 'Sanctum Grid', 'Citadel Board', 'Grand Gallery', 'Royal Inlay', 'Zenith Court'],
      descFn: (t, n) => `V19 luxury ${n.toLowerCase()} chessboard crafted from ${t[4]} with chamfered border lighting and sharp coordinates.`,
      refBase: 'bd19'
    },
    {
      cat: 'env3d', label: '3D Chess Environments', count: 50, prefix: 'ev', icon: '🏛', compat: ['3d', '2d'],
      nouns: ['Sovereign Rotunda', 'Skyline Penthouse', 'Glass Conservatory', 'Obsidian Atrium', 'Astral Sanctuary', 'Imperial Colonnade', 'Velvet Salon'],
      descFn: (t, n) => `V19 3D arena: ${n} dressed in ${t[4]} lighting with layered architectural depth and atmospheric perspective.`,
      refBase: 'ev19'
    },
    {
      cat: 'anim', label: 'Move Animations', count: 55, prefix: 'mv', icon: '✦', compat: ['2d', '3d'],
      nouns: ['Sovereign Wake', 'Quantum Ribbon', 'Gilded Arc', 'Eclipse Trail', 'Starfall Glide', 'Aurora Streak', 'Vortex Trace', 'Crest Sweep'],
      descFn: (t, n) => `V19 custom move trajectory featuring ${n.toLowerCase()} tinted in ${t[4]}. Zero piece teleportation.`,
      refBase: 'mv19'
    },
    {
      cat: 'capture_fx', label: 'Capture Effects', count: 50, prefix: 'cp', icon: '💥', compat: ['2d', '3d'],
      nouns: ['Crystal Shatter', 'Solar Nova', 'Ember Burst', 'Prism Fracture', 'Royal Impact', 'Vortex Collapse'],
      descFn: (t, n) => `V19 dynamic capture burst triggering a ${n.toLowerCase()} layered with ${t[4]} particles.`,
      refBase: 'cp19'
    },
    {
      cat: 'check_fx', label: 'Check Effects', count: 40, prefix: 'ck', icon: '⚡', compat: ['2d', '3d'],
      nouns: ['Sovereign Warning', 'Prism Pulse', 'Corona Flash', 'Gilded Alarm', 'Arc Shock'],
      descFn: (t, n) => `V19 check indicator radiating a ${n.toLowerCase()} in ${t[4]} around the king under attack.`,
      refBase: 'ck19'
    },
    {
      cat: 'checkmate_fx', label: 'Checkmate Effects', count: 40, prefix: 'cm', icon: '♚', compat: ['2d', '3d'],
      nouns: ['Imperial Finale', 'Supernova Seal', 'Fallen Crown', 'Diamond Burst', 'Monarch Eclipse'],
      descFn: (t, n) => `V19 signature checkmate celebration unleashing a ${n.toLowerCase()} rendered in ${t[4]}.`,
      refBase: 'cm19'
    },
    {
      cat: 'victory_fx', label: 'Victory Animations', count: 40, prefix: 'vx', icon: '🏆', compat: ['2d', '3d'],
      nouns: ['Sovereign Ascent', 'Golden Jubilee', 'Starlight Salute', 'Imperial Crest', 'Gala Fireworks'],
      descFn: (t, n) => `V19 victory showcase displaying ${n.toLowerCase()} illuminated with ${t[4]}.`,
      refBase: 'vx19'
    },
    {
      cat: 'defeat_fx', label: 'Defeat Animations', count: 30, prefix: 'df', icon: '♟', compat: ['2d', '3d'],
      nouns: ['Velvet Retreat', 'Dusk Ember', 'Glass Fade', 'Quiet Crown', 'Silver Mist'],
      descFn: (t, n) => `V19 dignified defeat effect presenting ${n.toLowerCase()} styled with ${t[4]}.`,
      refBase: 'df19'
    },
    {
      cat: 'frame', label: 'Avatar Frames', count: 50, prefix: 'fr', icon: '◉', compat: ['profile'],
      nouns: ['Crown Wreath', 'Octagon Filigree', 'Diamond Halo', 'Laurel Ring', 'Sovereign Bezel', 'Double Crest'],
      descFn: (t, n) => `V19 profile avatar frame sculpted with a ${n.toLowerCase()} in ${t[4]}.`,
      refBase: 'fr19'
    },
    {
      cat: 'avatar', label: 'Profile Avatars', count: 50, prefix: 'av', icon: '👤', compat: ['profile'],
      nouns: ['Imperial Knight', 'Royal Sovereign', 'Celestial Queen', 'Citadel Rook', 'Oracle Bishop', 'Grandmaster Seal'],
      descFn: (t, n) => `V19 collector avatar displaying ${n.toLowerCase()} framed in ${t[4]}.`,
      refBase: 'av19'
    },
    {
      cat: 'nameplate', label: 'Nameplates', count: 45, prefix: 'np', icon: '▤', compat: ['profile'],
      nouns: ['Champagne Bar', 'Obsidian Plaque', 'Royal Ribbon', 'Prism Strip', 'Monarch Banner'],
      descFn: (t, n) => `V19 lobby nameplate crafted as a ${n.toLowerCase()} accented with ${t[4]}.`,
      refBase: 'np19'
    },
    {
      cat: 'badge', label: 'Player Badges', count: 45, prefix: 'bg', icon: '◆', compat: ['profile'],
      nouns: ['Grandmaster Star', 'Crown Medallion', 'Atelier Pin', 'Sentinel Seal', 'Dynasty Emblem'],
      descFn: (t, n) => `V19 prestige badge featuring the ${n.toLowerCase()} wrought in ${t[4]}.`,
      refBase: 'bg19'
    },
    {
      cat: 'username_fx', label: 'Username Effects', count: 40, prefix: 'un', icon: '✧', compat: ['profile'],
      nouns: ['Molten Foil', 'Diamond Sheen', 'Stellar Drift', 'Velvet Pulse', 'Royal Chrome'],
      descFn: (t, n) => `V19 animated username styling delivering ${n.toLowerCase()} in ${t[4]}.`,
      refBase: 'un19'
    },
    {
      cat: 'background', label: 'Profile Backgrounds', count: 40, prefix: 'bk', icon: '▧', compat: ['profile'],
      nouns: ['Atrium Dusk', 'Vault Horizon', 'Velvet Mirage', 'Gilded Veil', 'Cosmic Silk'],
      descFn: (t, n) => `V19 profile backdrop presenting ${n.toLowerCase()} tinted in ${t[4]}.`,
      refBase: 'bk19'
    },
    {
      cat: 'board_lighting', label: 'Board Lighting', count: 35, prefix: 'bl', icon: '💡', compat: ['2d', '3d'],
      nouns: ['Cathedral Beam', 'Halo Rim', 'Gala Spotlight', 'Prism Aura', 'Noir Vignette'],
      descFn: (t, n) => `V19 board lighting rig casting a ${n.toLowerCase()} in ${t[4]}.`,
      refBase: 'bl19'
    },
    {
      cat: 'sound', label: 'Sound Packs', count: 40, prefix: 'sd', icon: '♪', compat: ['audio'],
      nouns: ['Atelier Ebony', 'Crystal Bell', 'Vault Brass', 'Studio Velvet', 'Grand Acoustic'],
      descFn: (t, n) => `V19 precision-tuned sound pack: ${n} with ${t[4]} acoustic resonance.`,
      refBase: 'sd19'
    },
    {
      cat: 'cursor_fx', label: 'Chess Cursor Effects', count: 35, prefix: 'cr', icon: '⌖', compat: ['2d', '3d'],
      nouns: ['Royal Flare', 'Diamond Tap', 'Gold Ripple', 'Comet Click', 'Prism Trace'],
      descFn: (t, n) => `V19 cursor feedback emitting ${n.toLowerCase()} in ${t[4]}.`,
      refBase: 'cr19'
    },
    {
      cat: 'tournament_deco', label: 'Tournament Decorations', count: 35, prefix: 'td', icon: '🎖', compat: ['profile', '2d'],
      nouns: ['Grand Standard', 'Royal Pennant', 'Championship Crest', 'Podium Arch', 'Finalist Wreath'],
      descFn: (t, n) => `V19 tournament hall ornament showcasing ${n.toLowerCase()} in ${t[4]}.`,
      refBase: 'td19'
    },
    {
      cat: 'seasonal', label: 'Seasonal Collectibles', count: 35, prefix: 'sn', icon: '❄', compat: ['2d', 'profile'],
      nouns: ['Solstice Vault', 'Equinox Gala', 'Midnight Frost', 'Golden Harvest', 'Spring Bloom'],
      descFn: (t, n) => `V19 limited seasonal release from the ${n} series crafted in ${t[4]}.`,
      refBase: 'sn19'
    },
    {
      cat: 'vip_royal', label: 'VIP Royal Collection', count: 45, prefix: 'vr', icon: '👑', compat: ['2d', '3d', 'profile'],
      nouns: ['Imperial Vault', 'Sovereign Sanctum', 'Grand Crown', 'Royal Edition', 'Legacy Treasury'],
      descFn: (t, n) => `V19 VIP Royal Collection heirloom from the ${n} drop in ${t[4]}.`,
      refBase: 'vr19'
    },
    {
      cat: 'special_legendary', label: 'Special Legendary Collection', count: 40, prefix: 'sl', icon: '💎', compat: ['2d', '3d', 'profile'],
      nouns: ['Celestial Relic', 'Mythic Signet', 'Eternal Prism', 'Apex Crown', 'Sovereign Artifact'],
      descFn: (t, n) => `V19 Special Legendary artifact showcasing ${n.toLowerCase()} wrought in ${t[4]}.`,
      refBase: 'sl19'
    },
  ];

  // Exact V19 8-tier rarity pricing (minimum 1,100 tokens; includes Royal Limited 30,000+)
  const V19_RARITIES = [
    { key: 'common',        priceRange: [1100, 1500],  weight: 18 },
    { key: 'uncommon',      priceRange: [1500, 2500],  weight: 18 },
    { key: 'rare',          priceRange: [2500, 4000],  weight: 18 },
    { key: 'epic',          priceRange: [4000, 6000],  weight: 15 },
    { key: 'legendary',     priceRange: [6000, 10000], weight: 12 },
    { key: 'mythic',        priceRange: [10000, 18000], weight: 8 },
    { key: 'exclusive',     priceRange: [18000, 30000], weight: 6 },
    { key: 'royal_limited', priceRange: [30000, 48000], weight: 5 },
  ];
  const V19_RARITY_MAP = {};
  V19_RARITIES.forEach(r => { V19_RARITY_MAP[r.key] = r; });

  function pickRarityV19(index, cat, isVip) {
    if (cat === 'vip_royal') {
      return (index % 3 === 0) ? 'royal_limited' : (index % 2 === 0) ? 'exclusive' : 'mythic';
    }
    if (cat === 'special_legendary') {
      return (index % 4 === 0) ? 'royal_limited' : (index % 2 === 0) ? 'exclusive' : 'mythic';
    }
    const r = (index * 41 + 17) % 100;
    if (isVip) {
      if (r < 12) return 'rare';
      if (r < 34) return 'epic';
      if (r < 60) return 'legendary';
      if (r < 80) return 'mythic';
      if (r < 93) return 'exclusive';
      return 'royal_limited';
    }
    // Standard pool excludes royal_limited & keeps exclusive rare
    const rs = (index * 31 + 11) % 90;
    if (rs < 20) return 'common';
    if (rs < 40) return 'uncommon';
    if (rs < 60) return 'rare';
    if (rs < 76) return 'epic';
    if (rs < 86) return 'legendary';
    return 'mythic';
  }

  function calcPriceV19(rarity, index) {
    const spec = V19_RARITY_MAP[rarity] || V19_RARITIES[2];
    const [lo, hi] = spec.priceRange;
    const span = Math.max(10, hi - lo);
    const raw = lo + ((index * 233 + 67) % (span + 1));
    const rounded = Math.round(raw / 10) * 10;
    return Math.max(1100, Math.min(hi, Math.max(lo, rounded)));
  }

  function buildConfigV19(cat, theme, i, rarity) {
    const primary = theme[1];
    const secondary = theme[2];
    const bg = theme[3];
    const pitch = Number((theme[5] * (0.93 + ((i % 7) * 0.025))).toFixed(3));
    const waveforms = ['sine', 'triangle', 'sawtooth', 'square'];
    const wave = waveforms[i % waveforms.length];

    if (cat === 'sound') {
      return {
        wave,
        moveF: Math.round(170 + ((i * 31) % 290)),
        landF: Math.round(115 + ((i * 23) % 210)),
        capF: Math.round(92 + ((i * 19) % 175)),
        checkF: Math.round(540 + ((i * 37) % 380)),
        victoryF: Math.round(455 + ((i * 41) % 240)),
        nFreq: Math.round(800 + ((i * 89) % 1900)),
        pitch,
      };
    }
    if (cat === 'anim' || cat === 'capture_fx' || cat === 'check_fx' || cat === 'checkmate_fx' || cat === 'victory_fx' || cat === 'defeat_fx') {
      return {
        colors: [primary, secondary, '#fff8e7'],
        durationMs: 190 + ((i * 37) % 270),
        particles: 10 + (i % 16),
        ringScale: Number((1.25 + ((i % 6) * 0.14)).toFixed(2)),
        style: ['prism', 'eclipse', 'ribbon', 'burst', 'ripple', 'glow'][i % 6],
        rarity,
      };
    }
    if (cat === 'board_lighting') {
      return {
        glowColor: primary,
        edgeColor: secondary,
        blurPx: 20 + (i % 5) * 6,
        spreadPx: 2 + (i % 4) * 2,
        opacity: Number((0.30 + ((i % 5) * 0.08)).toFixed(2)),
        angleDeg: (i * 29) % 360,
      };
    }
    if (cat === 'cursor_fx') {
      return {
        c1: primary,
        c2: secondary,
        glyphs: [['◆', '✦'], ['★', '✧'], ['◈', '•'], ['❖', '✦'], ['⋆', '◆'], ['✧', '◈']][i % 6],
        size: 12 + (i % 6) * 2,
        decayMs: 360 + (i % 5) * 60,
      };
    }
    if (cat === 'username_fx') {
      return {
        gradient: `linear-gradient(90deg, ${primary}, #fff8e7, ${secondary}, ${primary})`,
        shadow: `0 0 14px ${primary}70`,
        animated: rarity !== 'common',
      };
    }
    return {
      primary,
      secondary,
      bg,
      accent: theme[1],
      finish: theme[4],
      variantIdx: i + 101,
    };
  }

  function buildV19Expansion() {
    const out = [];
    const existingIds = new Set();
    const existingNames = new Set();

    // Seed with existing V18 items to guarantee 0 collisions globally
    const base = Array.isArray(global.CV_CATALOG_1080) ? global.CV_CATALOG_1080 : [];
    for (const it of base) {
      if (it && it.id) existingIds.add(it.id);
      if (it && it.name) existingNames.add(String(it.name).toLowerCase());
    }

    const totalExpected = V19_CATEGORY_SPECS.reduce((acc, s) => acc + s.count, 0);
    if (totalExpected !== 1000) {
      throw new Error(`V19 expansion expected 1000 items, got ${totalExpected}`);
    }

    // Assign EXACTLY 500 VIP-exclusive flags: all 45 in vip_royal + 455 evenly spaced across remaining 955
    const vipTargetNonRoyal = 455;
    const totalNonRoyal = totalExpected - 45;
    const vipFlags = new Array(totalNonRoyal).fill(false);
    let placed = 0;
    for (let k = 0; k < totalNonRoyal; k++) {
      const exp = Math.floor(((k + 1) * vipTargetNonRoyal) / totalNonRoyal);
      if (exp > placed) {
        vipFlags[k] = true;
        placed++;
      }
    }
    let nonRoyalCursor = 0;
    let globalIdx = 1;
    const roman = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV'];

    for (const spec of V19_CATEGORY_SPECS) {
      for (let i = 0; i < spec.count; i++) {
        const theme = V19_THEMES[(i * 7 + Math.floor(i / spec.nouns.length) * 5 + spec.prefix.charCodeAt(1)) % V19_THEMES.length];
        const noun = spec.nouns[i % spec.nouns.length];
        const tierLabel = roman[Math.floor(i / V19_THEMES.length) % roman.length];
        let name = `${theme[0]} ${noun}`;
        if (existingNames.has(name.toLowerCase())) {
          name = `${theme[0]} ${noun} ${tierLabel}`;
        }
        let suffix = 2;
        while (existingNames.has(name.toLowerCase())) {
          name = `${theme[0]} ${noun} V19-${String(suffix).padStart(2, '0')}`;
          suffix++;
        }
        existingNames.add(name.toLowerCase());

        const isVip = spec.cat === 'vip_royal' ? true : vipFlags[nonRoyalCursor++];
        const rarity = pickRarityV19(globalIdx, spec.cat, isVip);
        const price = calcPriceV19(rarity, globalIdx);
        const id = `cv19_${spec.prefix}_${String(i + 1).padStart(3, '0')}`;
        if (existingIds.has(id)) {
          throw new Error(`Duplicate V19 ID: ${id}`);
        }
        existingIds.add(id);

        const ref = `${spec.refBase}_${theme[0].toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${String(i + 1).padStart(3, '0')}`;
        const config = buildConfigV19(spec.cat, theme, i, rarity);
        const pattern = PATTERNS[(i + globalIdx) % PATTERNS.length];
        const material = MATERIALS[(i * 3 + spec.prefix.charCodeAt(0)) % MATERIALS.length];
        const lighting = LIGHTINGS[(i * 2 + spec.prefix.charCodeAt(1)) % LIGHTINGS.length];

        let collection = 'New Arrivals';
        if (rarity === 'royal_limited') collection = 'Royal Limited';
        else if (spec.cat === 'vip_royal' || isVip) collection = 'VIP Exclusive';
        else if (rarity === 'mythic') collection = 'Mythic';
        else if (rarity === 'legendary' || rarity === 'exclusive') collection = 'Legendary';

        out.push({
          id,
          cat: spec.cat,
          catLabel: spec.label,
          ref,
          name,
          desc: spec.descFn(theme, noun),
          rarity,
          price,
          proOnly: isVip,
          featured: (rarity === 'royal_limited') || (globalIdx % 23 === 0) || (spec.cat === 'vip_royal' && i < 8),
          isNew: true,
          collection,
          edition: 'V19',
          icon: spec.icon,
          season: spec.cat === 'seasonal' ? ['Solstice', 'Equinox', 'Winter', 'Autumn', 'Spring'][i % 5] : null,
          compat: spec.compat.slice(),
          palette: {
            primary: theme[1],
            secondary: theme[2],
            bg: theme[3],
          },
          artwork: {
            pattern,
            material,
            lighting,
            finish: theme[4],
            variant: (i % 6) + 1,
          },
          config,
          addedAt: `2027-01-${String(1 + (globalIdx % 28)).padStart(2, '0')}`,
          cv18: false,
          cv19: true,
        });
        globalIdx++;
      }
    }
    return out;
  }

  const EXPANSION_1000 = buildV19Expansion();

  function hexToInt(hex) {
    try {
      return parseInt(String(hex || '#d4b375').replace('#', ''), 16);
    } catch (e) {
      return 0xd4b375;
    }
  }

  function registerV19ThemesIntoGame() {
    const bt = global.BOARD_THEMES;
    const ps = global.PIECE_STYLES;
    const ma = global.MOVE_ANIM_THEMES;
    const ev = global.ENV_3D;
    const sp = global.SOUND_PACKS;
    const np = global.NAMEPLATES;
    const bd = global.BADGES_DEF;
    const fx = global.CLICK_FX_THEMES;

    for (const it of EXPANSION_1000) {
      const pal = it.palette || { primary: '#f0d79e', secondary: '#b48f4f', bg: '#151419' };
      const cfg = it.config || {};
      if (it.cat === 'board' && bt && !bt[it.ref]) {
        bt[it.ref] = {
          name: it.name,
          light: pal.primary,
          dark: pal.secondary,
          light3d: hexToInt(pal.primary),
          dark3d: hexToInt(pal.secondary),
          proOnly: Boolean(it.proOnly),
          itemId: it.id,
        };
      } else if (it.cat === 'pieces' && ps && !ps[it.ref]) {
        ps[it.ref] = {
          name: it.name,
          wFill: pal.primary,
          wStroke: pal.bg,
          bFill: pal.bg,
          bStroke: pal.primary,
          proOnly: Boolean(it.proOnly),
          itemId: it.id,
        };
      } else if ((it.cat === 'anim' || it.cat === 'capture_fx' || it.cat === 'check_fx' || it.cat === 'checkmate_fx' || it.cat === 'victory_fx' || it.cat === 'defeat_fx') && ma && !ma[it.ref]) {
        ma[it.ref] = {
          name: it.name,
          proOnly: Boolean(it.proOnly),
          colors: cfg.colors || [pal.primary, pal.secondary, '#fff8e7'],
          hex: (cfg.colors || [pal.primary, pal.secondary, '#fff8e7']).map(hexToInt),
          durationMs: cfg.durationMs || 240,
          particles: cfg.particles || 12,
          style: cfg.style || 'prism',
          subtitle: it.desc,
          itemId: it.id,
        };
      } else if (it.cat === 'env3d' && ev && !ev[it.ref]) {
        ev[it.ref] = {
          name: it.name,
          desc: it.desc,
          proOnly: Boolean(it.proOnly),
          grad: `linear-gradient(135deg, ${pal.secondary}55 0%, ${pal.bg} 62%, ${pal.primary}33 100%)`,
          ambient: hexToInt(pal.primary),
          itemId: it.id,
        };
      } else if (it.cat === 'sound' && sp && !sp[it.ref]) {
        sp[it.ref] = {
          name: it.name,
          wave: cfg.wave || 'triangle',
          moveF: cfg.moveF || 220,
          landF: cfg.landF || 160,
          capF: cfg.capF || 130,
          checkF: cfg.checkF || 587,
          victoryF: cfg.victoryF || 523,
          nFreq: cfg.nFreq || 1200,
          pitch: cfg.pitch || 1.0,
          desc: it.desc,
          proOnly: Boolean(it.proOnly),
          itemId: it.id,
        };
      } else if (it.cat === 'nameplate' && np && !np[it.ref]) {
        np[it.ref] = {
          name: it.name,
          cls: 'cv19-nameplate-dynamic',
          palette: pal,
          proOnly: Boolean(it.proOnly),
          itemId: it.id,
        };
      } else if (it.cat === 'badge' && bd && !bd[it.ref]) {
        bd[it.ref] = {
          name: it.name,
          icon: it.icon || '◆',
          color: pal.primary,
          proOnly: Boolean(it.proOnly),
          itemId: it.id,
        };
      } else if (it.cat === 'cursor_fx' && fx && !fx[it.ref]) {
        fx[it.ref] = {
          name: it.name,
          proOnly: Boolean(it.proOnly),
          c1: cfg.c1 || pal.primary,
          c2: cfg.c2 || pal.secondary,
          glyphs: cfg.glyphs || ['◆', '✦'],
          grad: `radial-gradient(circle at 50% 45%, ${pal.primary}44, ${pal.bg} 74%)`,
          itemId: it.id,
        };
      }
    }
  }

  function mergeV19IntoShopItems() {
    if (!Array.isArray(global.SHOP_ITEMS)) {
      global.SHOP_ITEMS = [];
    }
    const existing = new Set(global.SHOP_ITEMS.map(x => x && x.id).filter(Boolean));
    for (const it of EXPANSION_1000) {
      if (!existing.has(it.id)) {
        global.SHOP_ITEMS.push(it);
        existing.add(it.id);
      }
    }
    global.CV_CATALOG_2080 = global.SHOP_ITEMS;
  }

  // Wrap existing cvRegisterShopThemes so calls to it also register V19 themes
  const prevRegister = global.cvRegisterShopThemes;
  global.cvRegisterShopThemes = function () {
    if (typeof prevRegister === 'function') prevRegister();
    registerV19ThemesIntoGame();
  };

  // Update category counts to reflect combined 2,080 catalog
  if (Array.isArray(global.CV_SHOP_CATEGORIES)) {
    const addMap = {};
    for (const s of V19_CATEGORY_SPECS) addMap[s.cat] = s.count;
    global.CV_SHOP_CATEGORIES = global.CV_SHOP_CATEGORIES.map(c => Object.assign({}, c, {
      count: (c.count || 0) + (addMap[c.cat] || 0),
    }));
  }

  global.CV_EXPANSION_V19 = EXPANSION_1000;
  global.CV_RARITY_PRICING_V19 = V19_RARITIES.map(r => ({ key: r.key, min: r.priceRange[0], max: r.priceRange[1] }));
  global.cvRegisterV19Themes = registerV19ThemesIntoGame;
  global.cvMergeV19Catalog = mergeV19IntoShopItems;

  mergeV19IntoShopItems();
  registerV19ThemesIntoGame();

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      expansion: EXPANSION_1000,
      rarities: global.CV_RARITY_PRICING_V19,
      categories: V19_CATEGORY_SPECS,
    };
  }
})(typeof window !== 'undefined' ? window : globalThis);
