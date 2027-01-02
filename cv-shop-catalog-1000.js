/* ============================================================================
 * CHESSVERSE V18 — 1,080 UNIQUE LUXURY COSMETIC CATALOG
 * - Exactly 1,080 genuinely unique items (500 VIP-exclusive, 580 standard)
 * - Exactly 22 shop categories with distinct functional configs
 * - ALL items strictly priced >= 1,100 tokens (including VIP-exclusive items)
 * - VIP unlocks eligibility to purchase VIP items; it does NOT make them free
 * ============================================================================ */
(function (global) {
  'use strict';

  const THEMES = [
    ['Aurelia',       '#f0d79e', '#b48f4f', '#1c1811', 'brushed champagne gold & velvet obsidian', 1.00],
    ['Obsidian',      '#94a3b8', '#334155', '#0b0d12', 'volcanic dark glass & brushed slate',      0.86],
    ['Imperial',      '#fde68a', '#d97706', '#211608', 'royal antique brass & warm ivory',         1.05],
    ['Sapphire',      '#7dd3fc', '#1d4ed8', '#091426', 'deep royal sapphire & arctic silver',      1.18],
    ['Emerald',       '#6ee7b7', '#047857', '#071b14', 'imperial jade silk & antique gold',        1.12],
    ['Crimson',       '#fca5a5', '#b91c1c', '#230b0d', 'blood-ruby lacquer & molten bronze',       0.92],
    ['Amethyst',      '#d8b4fe', '#7e22ce', '#180c26', 'violet crystal & silver filigree',         1.26],
    ['Rose Atelier',  '#fbcfe8', '#be185d', '#240f1a', 'blush pearl & burnished rose-gold',        1.15],
    ['Cyber Neon',    '#22d3ee', '#a855f7', '#0b1021', 'electric cyan & neon magenta edge',        1.38],
    ['Aurora',        '#5eead4', '#38bdf8', '#091a1d', 'northern lights mint & glacial teal',      1.32],
    ['Celestial',     '#e2e8f0', '#6366f1', '#0f1024', 'starlit platinum & cosmic indigo',         1.28],
    ['Magma',         '#fdba74', '#ea580c', '#210f07', 'charred basalt & molten ember gold',       0.78],
    ['Jade Dragon',   '#a7f3d0', '#0f766e', '#0a1917', 'dynasty celadon stone & gilded trim',      1.10],
    ['Carrara',       '#f5f5f4', '#a8a29e', '#1c1917', 'Italian white marble & honed charcoal',    1.02],
    ['Pharaoh',       '#fde047', '#1e40af', '#14172a', 'sunlit lapis lazuli & desert gold',        0.96],
    ['Platinum',      '#f1f5f9', '#64748b', '#14181f', 'mirror-grade titanium & frost chrome',     1.22],
    ['Sakura',        '#fecdd3', '#e11d48', '#221015', 'spring blossom ivory & plum lacquer',      1.20],
    ['Monarch',       '#f5d0fe', '#9333ea', '#190d22', 'sovereign orchid & champagne inlay',       1.30],
    ['Copper',        '#fed7aa', '#b45309', '#1e130c', 'hammered atelier copper & espresso',       0.94],
    ['Nocturne',      '#cbd5e1', '#475569', '#0a0c10', 'midnight graphite & soft moonlight',       0.88],
    ['Ivory Silk',    '#fef9ee', '#a1887f', '#1c1916', 'warm bone ivory & walnut grain',           1.04],
    ['Opal Mist',     '#e0e7ff', '#818cf8', '#111428', 'iridescent opal & indigo shimmer',         1.35],
    ['Amber Vault',   '#fcd34d', '#92400e', '#1d1408', 'honey amber resin & dark oak',             0.90],
    ['Glacier',       '#cffafe', '#0e7490', '#071c24', 'frosted glacial ice & cobalt mist',        1.44],
  ];

  // Exactly 22 shop categories totaling 1,080 items
  const CATEGORY_SPECS = [
    {
      cat: 'pieces', label: 'Chess Piece Skins', count: 80, prefix: 'pc', icon: '♛', compat: ['2d', '3d'],
      nouns: ['Staunton Set', 'Crystal Army', 'Diamond Edition', 'Obsidian Legion', 'Royal Silhouettes', 'Sovereign Set', 'Dynasty Carving', 'Atelier Figures'],
      descFn: (t, n) => `Custom ${n.toLowerCase()} sculpted in ${t[4]} for razor-sharp 2D and 3D gameplay.`,
      refBase: 'pc'
    },
    {
      cat: 'board', label: 'Chess Board Themes', count: 80, prefix: 'bd', icon: '▦', compat: ['2d', '3d'],
      nouns: ['Grand Marble', 'Royal Palace', 'Cosmic Arena', 'Emerald Court', 'Futuristic Grid', 'Venetian Stone', 'Velvet Board', 'Citadel Slate'],
      descFn: (t, n) => `Hand-tuned ${n.toLowerCase()} chessboard featuring ${t[4]} squares and crisp coordinate contrast.`,
      refBase: 'bd'
    },
    {
      cat: 'env3d', label: '3D Chess Environments', count: 50, prefix: 'ev', icon: '🏛', compat: ['3d', '2d'],
      nouns: ['Throne Room', 'Luxury Glass Arena', 'Cosmic Observatory', 'Grandmaster Library', 'Championship Hall', 'Marble Rotunda', 'Skyline Lounge'],
      descFn: (t, n) => `3D arena environment: ${n} lit with ${t[4]} ambiance and balanced reflections.`,
      refBase: 'ev'
    },
    {
      cat: 'anim', label: 'Move Animations', count: 60, prefix: 'mv', icon: '✦', compat: ['2d', '3d'],
      nouns: ['Glide Trail', 'Arc Shimmer', 'Comet Ribbon', 'Lightning Trace', 'Stardust Wake', 'Silk Sweep', 'Prism Path', 'Crown Pulse'],
      descFn: (t, n) => `Custom move trail: ${n.toLowerCase()} infused with ${t[4]}. Zero piece teleportation.`,
      refBase: 'mv'
    },
    {
      cat: 'capture_fx', label: 'Capture Effects', count: 55, prefix: 'cp', icon: '💥', compat: ['2d', '3d'],
      nouns: ['Impact Ring', 'Shatter Burst', 'Eclipse Flash', 'Golden Clash', 'Spark Cascade', 'Shockwave'],
      descFn: (t, n) => `Dynamic capture animation triggering a ${n.toLowerCase()} in ${t[4]}.`,
      refBase: 'cp'
    },
    {
      cat: 'check_fx', label: 'Check Effects', count: 45, prefix: 'ck', icon: '⚡', compat: ['2d', '3d'],
      nouns: ['Royal Alert Ring', 'Crown Pulse', 'Crimson Flash', 'Lightning Halo', 'Warning Ripple', 'Sovereign Ping'],
      descFn: (t, n) => `Distinct check alert effect: ${n.toLowerCase()} pulsing in ${t[4]} around the checked king.`,
      refBase: 'ck'
    },
    {
      cat: 'checkmate_fx', label: 'Checkmate Effects', count: 45, prefix: 'cm', icon: '♚', compat: ['2d', '3d'],
      nouns: ['Checkmate Nova', 'Crown Shatter', 'Final Eclipse', 'Gilded Finale', 'Shockwave Finale', 'Dynasty Seal'],
      descFn: (t, n) => `Dramatic checkmate finale unleashing ${n.toLowerCase()} styled in ${t[4]}.`,
      refBase: 'cm'
    },
    {
      cat: 'victory_fx', label: 'Victory Animations', count: 45, prefix: 'vx', icon: '🏆', compat: ['2d', '3d'],
      nouns: ['Crown Ascent', 'Firework Crest', 'Banner Unfurl', 'Champagne Rain', 'Laurel Glow', 'Triumph Halo'],
      descFn: (t, n) => `Celebratory victory overlay displaying ${n.toLowerCase()} in ${t[4]}.`,
      refBase: 'vx'
    },
    {
      cat: 'defeat_fx', label: 'Defeat Animations', count: 35, prefix: 'df', icon: '♟', compat: ['2d', '3d'],
      nouns: ['Fade Echo', 'Quiet Bow', 'Ash Drift', 'Mist Fall', 'Shatter Veil'],
      descFn: (t, n) => `Graceful defeat transition featuring ${n.toLowerCase()} toned with ${t[4]}.`,
      refBase: 'df'
    },
    {
      cat: 'frame', label: 'Avatar Frames', count: 55, prefix: 'fr', icon: '◉', compat: ['profile'],
      nouns: ['Portrait Ring', 'Crest Border', 'Royal Halo', 'Double Filigree', 'Diamond Rim', 'Sovereign Band'],
      descFn: (t, n) => `Profile avatar frame crafted with a ${n.toLowerCase()} in ${t[4]}.`,
      refBase: 'fr'
    },
    {
      cat: 'avatar', label: 'Profile Avatars', count: 55, prefix: 'av', icon: '👤', compat: ['profile'],
      nouns: ['Grandmaster Crest', 'Knight Emblem', 'Queen Silhouette', 'Rook Citadel', 'Bishop Mitre', 'King Seal'],
      descFn: (t, n) => `Collector profile avatar showcasing ${n.toLowerCase()} rendered in ${t[4]}.`,
      refBase: 'av'
    },
    {
      cat: 'nameplate', label: 'Nameplates', count: 50, prefix: 'np', icon: '▤', compat: ['profile'],
      nouns: ['Ribbon Plate', 'Glass Bar', 'Gilded Banner', 'Carbon Strip', 'Velvet Crest', 'Frost Plaque'],
      descFn: (t, n) => `Lobby and profile nameplate styled as a ${n.toLowerCase()} with ${t[4]}.`,
      refBase: 'np'
    },
    {
      cat: 'badge', label: 'Player Badges', count: 50, prefix: 'bg', icon: '◆', compat: ['profile'],
      nouns: ['Virtuoso Pin', 'Apex Star', 'Strategist Seal', 'Legacy Emblem', 'Tactician Mark', 'Patron Crest'],
      descFn: (t, n) => `Distinct profile badge displaying the ${n.toLowerCase()} finished in ${t[4]}.`,
      refBase: 'bg'
    },
    {
      cat: 'username_fx', label: 'Username Effects', count: 45, prefix: 'un', icon: '✧', compat: ['profile'],
      nouns: ['Liquid Gold Type', 'Aurora Gradient', 'Prism Shimmer', 'Velvet Glow', 'Royal Emboss', 'Starlight Script'],
      descFn: (t, n) => `Animated username text effect: ${n.toLowerCase()} infused with ${t[4]}.`,
      refBase: 'un'
    },
    {
      cat: 'background', label: 'Profile Backgrounds', count: 45, prefix: 'bk', icon: '▧', compat: ['profile'],
      nouns: ['Backdrop Silk', 'Vault Gradient', 'Palace Dusk', 'Atelier Velvet', 'Cosmic Veil', 'Horizon Mist'],
      descFn: (t, n) => `Profile and hall backdrop theme: ${n.toLowerCase()} layered in ${t[4]}.`,
      refBase: 'bk'
    },
    {
      cat: 'board_lighting', label: 'Board Lighting', count: 40, prefix: 'bl', icon: '💡', compat: ['2d', '3d'],
      nouns: ['Rim Spotlight', 'Amber Wash', 'Glacial Halo', 'Museum Lamp', 'Eclipse Vignette', 'Crown Illumination'],
      descFn: (t, n) => `Board lighting preset casting a ${n.toLowerCase()} in ${t[4]} around the active board.`,
      refBase: 'bl'
    },
    {
      cat: 'sound', label: 'Sound Packs', count: 45, prefix: 'sd', icon: '♪', compat: ['audio'],
      nouns: ['Weighted Wood', 'Marble Tap', 'Crystal Chime', 'Studio Felt', 'Concert Hall', 'Brass Click'],
      descFn: (t, n) => `Acoustically tuned sound pack: ${n} with ${t[4]} tonal character.`,
      refBase: 'sd'
    },
    {
      cat: 'cursor_fx', label: 'Chess Cursor Effects', count: 40, prefix: 'cr', icon: '⌖', compat: ['2d', '3d'],
      nouns: ['Spark Pointer', 'Gold Ribbon', 'Comet Ripple', 'Halo Tap', 'Starlight Trail', 'Frost Click'],
      descFn: (t, n) => `Interactive cursor & click effect emitting ${n.toLowerCase()} in ${t[4]}.`,
      refBase: 'cr'
    },
    {
      cat: 'tournament_deco', label: 'Tournament Decorations', count: 40, prefix: 'td', icon: '🎖', compat: ['profile', '2d'],
      nouns: ['Championship Banner', 'Arena Arch', 'Podium Trim', 'Victory Pennant', 'Laurel Border', 'Finalist Seal'],
      descFn: (t, n) => `Tournament room decoration showcasing ${n.toLowerCase()} styled in ${t[4]}.`,
      refBase: 'td'
    },
    {
      cat: 'seasonal', label: 'Seasonal Collectibles', count: 40, prefix: 'sn', icon: '❄', compat: ['2d', 'profile'],
      nouns: ['Winter Gala', 'Spring Sakura', 'Summer Solstice', 'Autumn Amber', 'Midnight New Year'],
      descFn: (t, n) => `Limited seasonal collectible from the ${n} drop in ${t[4]}.`,
      refBase: 'sn'
    },
    {
      cat: 'vip_royal', label: 'VIP Royal Collection', count: 40, prefix: 'vr', icon: '👑', compat: ['2d', '3d', 'profile'],
      nouns: ['Founders Vault', 'Crown Sanctum', 'Grand Sovereign', 'Prestige Atelier', 'Royal Heritage'],
      descFn: (t, n) => `VIP Royal Collection prestige cosmetic from the ${n} series in ${t[4]}.`,
      refBase: 'vr'
    },
    {
      cat: 'special_legendary', label: 'Special Legendary Collection', count: 40, prefix: 'sl', icon: '💎', compat: ['2d', '3d', 'profile'],
      nouns: ['Apex Relic', 'Mythic Heirloom', 'Eternal Crown', 'Astral Artifact', 'Monolith Crest'],
      descFn: (t, n) => `Special Legendary Collection piece featuring ${n.toLowerCase()} crafted in ${t[4]}.`,
      refBase: 'sl'
    },
  ];

  // Strict pricing structure: EVERY rarity >= 1,100 tokens
  const RARITIES = [
    { key: 'common',    priceRange: [1100, 1500],  weight: 22 },
    { key: 'uncommon',  priceRange: [1500, 2200],  weight: 22 },
    { key: 'rare',      priceRange: [2200, 3500],  weight: 20 },
    { key: 'epic',      priceRange: [3500, 5000],  weight: 16 },
    { key: 'legendary', priceRange: [5000, 8000],  weight: 11 },
    { key: 'mythic',    priceRange: [8000, 15000], weight: 5  },
    { key: 'exclusive', priceRange: [15000, 30000], weight: 4 },
  ];

  const RARITY_BY_KEY = {};
  RARITIES.forEach(r => { RARITY_BY_KEY[r.key] = r; });

  function pickRarity(index, cat, isVip) {
    if (cat === 'vip_royal') return (index % 2 === 0) ? 'exclusive' : 'mythic';
    if (cat === 'special_legendary') return (index % 3 === 0) ? 'exclusive' : (index % 2 === 0) ? 'mythic' : 'legendary';
    if (isVip) {
      const r = (index * 37 + 13) % 100;
      if (r < 18) return 'rare';
      if (r < 48) return 'epic';
      if (r < 76) return 'legendary';
      if (r < 92) return 'mythic';
      return 'exclusive';
    }
    const r = (index * 37 + 13) % 96; // exclude 'exclusive' from random standard
    let acc = 0;
    for (let i = 0; i < RARITIES.length - 1; i++) {
      acc += RARITIES[i].weight;
      if (r < acc) return RARITIES[i].key;
    }
    return 'rare';
  }

  function calcPrice(rarity, index) {
    const spec = RARITY_BY_KEY[rarity] || RARITIES[2];
    const [lo, hi] = spec.priceRange;
    const span = Math.max(10, hi - lo);
    const raw = lo + ((index * 197 + 43) % (span + 1));
    const rounded = Math.round(raw / 10) * 10;
    return Math.max(1100, Math.min(hi, Math.max(lo, rounded)));
  }

  function buildConfigForItem(cat, theme, i, rarity) {
    const primary = theme[1];
    const secondary = theme[2];
    const bg = theme[3];
    const pitch = Number((theme[5] * (0.94 + ((i % 7) * 0.025))).toFixed(3));
    const waveforms = ['triangle', 'sine', 'sawtooth', 'square'];
    const wave = waveforms[i % waveforms.length];

    if (cat === 'sound') {
      return {
        wave,
        moveF: Math.round(160 + ((i * 29) % 280)),
        landF: Math.round(110 + ((i * 23) % 210)),
        capF: Math.round(90 + ((i * 19) % 170)),
        checkF: Math.round(520 + ((i * 31) % 360)),
        victoryF: Math.round(440 + ((i * 37) % 220)),
        nFreq: Math.round(750 + ((i * 83) % 1800)),
        pitch,
      };
    }
    if (cat === 'anim' || cat === 'capture_fx' || cat === 'check_fx' || cat === 'checkmate_fx' || cat === 'victory_fx' || cat === 'defeat_fx') {
      return {
        colors: [primary, secondary, '#f5efe2'],
        durationMs: 180 + ((i * 35) % 260),
        particles: 8 + (i % 14),
        ringScale: Number((1.2 + ((i % 6) * 0.12)).toFixed(2)),
        style: ['glow', 'ripple', 'burst', 'ribbon', 'prism', 'eclipse'][i % 6],
        rarity,
      };
    }
    if (cat === 'board_lighting') {
      return {
        glowColor: primary,
        edgeColor: secondary,
        blurPx: 18 + (i % 5) * 6,
        spreadPx: 2 + (i % 4) * 2,
        opacity: Number((0.28 + ((i % 5) * 0.08)).toFixed(2)),
        angleDeg: (i * 23) % 360,
      };
    }
    if (cat === 'cursor_fx') {
      return {
        c1: primary,
        c2: secondary,
        glyphs: [['✦', '◆'], ['✧', '★'], ['✿', '❀'], ['◈', '•'], ['⚡', '✦'], ['❄', '⋆']][i % 6],
        size: 12 + (i % 6) * 2,
        decayMs: 360 + (i % 5) * 60,
      };
    }
    if (cat === 'username_fx') {
      return {
        gradient: `linear-gradient(90deg, ${primary}, #f8fafc, ${secondary}, ${primary})`,
        shadow: `0 0 12px ${primary}66`,
        animated: rarity !== 'common',
      };
    }
    return {
      primary,
      secondary,
      bg,
      accent: theme[1],
      finish: theme[4],
      variantIdx: i + 1,
    };
  }

  function buildCatalog() {
    const out = [];
    const seenIds = new Set();
    const seenNames = new Set();
    const roman = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
    let globalIdx = 1;

    // Step 1: Assign exactly 500 VIP items (all 40 in vip_royal + 460 distributed across the remaining 1,040)
    const vipTargetNonRoyal = 460;
    const totalNonRoyal = 1040;
    const vipFlagsNonRoyal = new Array(totalNonRoyal).fill(false);
    // Deterministic evenly-spaced distribution yielding EXACTLY 460 true flags
    let placed = 0;
    for (let k = 0; k < totalNonRoyal; k++) {
      const expected = Math.floor(((k + 1) * vipTargetNonRoyal) / totalNonRoyal);
      if (expected > placed) {
        vipFlagsNonRoyal[k] = true;
        placed++;
      }
    }

    let nonRoyalCursor = 0;

    for (const spec of CATEGORY_SPECS) {
      for (let i = 0; i < spec.count; i++) {
        const theme = THEMES[(i * 5 + Math.floor(i / spec.nouns.length) * 7 + spec.prefix.charCodeAt(0)) % THEMES.length];
        const noun = spec.nouns[i % spec.nouns.length];
        const tierLabel = roman[Math.floor(i / THEMES.length) % roman.length];
        let name = `${theme[0]} ${noun}`;
        if (seenNames.has(name.toLowerCase())) {
          name = `${theme[0]} ${noun} ${tierLabel}`;
        }
        let suffixNum = i + 1;
        while (seenNames.has(name.toLowerCase())) {
          name = `${theme[0]} ${noun} #${String(suffixNum).padStart(2, '0')}`;
          suffixNum++;
        }
        seenNames.add(name.toLowerCase());

        const isVip = spec.cat === 'vip_royal' ? true : vipFlagsNonRoyal[nonRoyalCursor++];
        const rarity = pickRarity(globalIdx, spec.cat, isVip);
        const price = calcPrice(rarity, globalIdx);
        const id = `cv18_${spec.prefix}_${String(i + 1).padStart(3, '0')}`;
        if (seenIds.has(id)) {
          throw new Error(`Duplicate catalog ID detected: ${id}`);
        }
        seenIds.add(id);

        const ref = `${spec.refBase}_${theme[0].toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${String(i + 1).padStart(3, '0')}`;
        const config = buildConfigForItem(spec.cat, theme, i, rarity);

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
          featured: (globalIdx % 29 === 0) || (spec.cat === 'vip_royal' && i < 6) || (spec.cat === 'special_legendary' && i < 4),
          isNew: globalIdx > 900 || (i % 19 === 0),
          icon: spec.icon,
          season: spec.cat === 'seasonal' ? ['Winter', 'Spring', 'Summer', 'Autumn', 'Gala'][i % 5] : null,
          compat: spec.compat.slice(),
          palette: {
            primary: theme[1],
            secondary: theme[2],
            bg: theme[3],
          },
          config,
          addedAt: `2027-01-${String(1 + (globalIdx % 28)).padStart(2, '0')}`,
          cv18: true,
        });
        globalIdx++;
      }
    }

    return out;
  }

  const GENERATED_1080 = buildCatalog();

  function hexToInt(hex) {
    try {
      return parseInt(String(hex || '#d4b375').replace('#', ''), 16);
    } catch (e) {
      return 0xd4b375;
    }
  }

  function registerThemesIntoGame() {
    const bt = global.BOARD_THEMES;
    const ps = global.PIECE_STYLES;
    const ma = global.MOVE_ANIM_THEMES;
    const ev = global.ENV_3D;
    const sp = global.SOUND_PACKS;
    const np = global.NAMEPLATES;
    const bd = global.BADGES_DEF;
    const fx = global.CLICK_FX_THEMES;

    for (const it of GENERATED_1080) {
      const pal = it.palette || { primary: '#e8cfa0', secondary: '#6e4e34', bg: '#151419' };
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
          colors: cfg.colors || [pal.primary, pal.secondary, '#f5efe2'],
          hex: (cfg.colors || [pal.primary, pal.secondary, '#f5efe2']).map(hexToInt),
          durationMs: cfg.durationMs || 240,
          particles: cfg.particles || 10,
          style: cfg.style || 'glow',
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
          cls: 'cv18-nameplate-dynamic',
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
          glyphs: cfg.glyphs || ['✦', '◆'],
          grad: `radial-gradient(circle at 50% 45%, ${pal.primary}40, ${pal.bg} 74%)`,
          itemId: it.id,
        };
      }
    }
  }

  function mergeIntoShopItems() {
    if (!Array.isArray(global.SHOP_ITEMS)) {
      global.SHOP_ITEMS = GENERATED_1080.slice();
      return;
    }
    // Preserve custom user-added admin items (if any) outside legacy filler/duplicates
    const customItems = global.SHOP_ITEMS.filter(it =>
      it && it.customAdmin === true && !String(it.id || '').startsWith('atelier_500_')
    );
    // Replace global SHOP_ITEMS in place so all references stay intact
    global.SHOP_ITEMS.length = 0;
    for (const it of GENERATED_1080) {
      global.SHOP_ITEMS.push(it);
    }
    for (const ci of customItems) {
      if (!GENERATED_1080.some(x => x.id === ci.id)) {
        global.SHOP_ITEMS.push(ci);
      }
    }
  }

  global.CV_SHOP_CATEGORIES = CATEGORY_SPECS.map(s => ({
    cat: s.cat,
    label: s.label,
    icon: s.icon,
    count: s.count,
    compat: s.compat.slice(),
  }));
  global.CV_RARITY_PRICING = RARITIES.map(r => ({ key: r.key, min: r.priceRange[0], max: r.priceRange[1] }));
  global.CV_CATALOG_1080 = GENERATED_1080;
  global.cvRegisterShopThemes = registerThemesIntoGame;
  global.cvMergeShopCatalog = mergeIntoShopItems;

  registerThemesIntoGame();
  mergeIntoShopItems();

  // CommonJS export for automated Node.js testing and backend catalog loading
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      catalog: GENERATED_1080,
      categories: global.CV_SHOP_CATEGORIES,
      rarities: global.CV_RARITY_PRICING,
    };
  }
})(typeof window !== 'undefined' ? window : globalThis);
