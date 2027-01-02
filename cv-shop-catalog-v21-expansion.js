/* ============================================================================
 * CHESSVERSE V21 — 2,000-ITEM PREMIUM EXPANSION CATALOG
 * - Strictly ADDITIVE: Preserves ALL 1,080 V18 items (cv18_*) & ALL 1,000 V19 items (cv19_*)
 * - Adds EXACTLY 2,000 brand-new unique functional items (cv21_*):
 *     • 1,000 additional standard items (proOnly: false)
 *     • 1,000 additional VIP-exclusive items (proOnly: true)
 * - Combined total: 4,080 items (2,000 VIP-exclusive / 2,080 standard)
 * - Strict pricing across 8 rarities (ALL items >= 1,100 tokens)
 * - Rich artwork metadata (material, pattern, lighting, finish, seed, depthLayers, studioBg)
 * - Full functional integration with existing 2D/3D/Audio/Profile/FX registries
 * ============================================================================ */
(function (global) {
  'use strict';

  // 32 brand-new V21 luxury themes distinct from V18 & V19
  const V21_THEMES = [
    ['Aether Titanium',    '#e0e7ff', '#6366f1', '#070916', 'aerospace aether titanium & indigo prism',       1.04],
    ['Imperial Alabaster', '#faf5eb', '#b08d57', '#1a1510', 'carved Carrara alabaster & gilded bronze',       1.06],
    ['Emerald Sovereign',  '#6ee7b7', '#047857', '#041410', 'cut Muzo emerald & satin champagne gold',        1.14],
    ['Nocturne Rose',      '#fecdd3', '#9f1239', '#19060d', 'nocturne rose gold & smoked ruby glass',         1.08],
    ['Astral Quartz',      '#bae6fd', '#0284c7', '#061221', 'faceted astral quartz & frosted silver',         1.18],
    ['Damascus Obsidian',  '#d6d3d1', '#44403c', '#0a0908', 'folded Damascus obsidian & brushed pewter',      1.02],
    ['Saffron Dynasty',    '#fde68a', '#b45309', '#1c1004', 'dynasty saffron enamel & hammered 24K gold',     1.10],
    ['Amethyst Vault',     '#e9d5ff', '#7e22ce', '#12061e', 'royal Siberian amethyst & dark rhodium',         1.20],
    ['Glacier Chrome',     '#f0f9ff', '#38bdf8', '#07141f', 'mirror glacier chrome & arctic sapphire rim',    1.16],
    ['Vermeil Relic',      '#fed7aa', '#9a3412', '#1a0c06', 'museum vermeil gilt & aged mahogany',            0.96],
    ['Jade Dynasty',       '#86efac', '#15803d', '#06170c', 'translucent imperial jade & antiqued brass',     1.12],
    ['Copper Horizon',     '#fdba74', '#c2410c', '#1a0b05', 'burnished copper alloy & ember patina',          1.05],
    ['Opaline Mist',       '#f5f3ff', '#8b5cf6', '#100c1e', 'iridescent Ethiopian opal & pearl nickel',       1.26],
    ['Slate Monarch',      '#cbd5e1', '#475569', '#0b0f16', 'honed Welsh slate & beveled platinum inlay',     0.98],
    ['Crimson Baroque',    '#fca5a5', '#991b1b', '#1b0505', 'baroque crimson velvet & ornate gilt edge',      1.09],
    ['Cerulean Prism',     '#7dd3fc', '#0369a1', '#05121d', 'cerulean crystal prism & mirror titanium',       1.22],
    ['Champagne Quartz',   '#fef3c7', '#a16207', '#191306', 'vintage champagne quartz & rose bronze',         1.07],
    ['Tanzanite Luxe',     '#c7d2fe', '#4338ca', '#090b22', 'trichroic tanzanite & white gold filigree',      1.28],
    ['Obsidian Ember',     '#fde047', '#dc2626', '#180704', 'volcanic obsidian glass & molten gold vein',     1.15],
    ['Ivory Florentine',   '#fffbeb', '#d97706', '#1d160a', 'Florentine ivory lacquer & scrolled brass',      1.01],
    ['Peacock Malachite',  '#5eead4', '#0f766e', '#041414', 'banded peacock malachite & electrum trim',       1.19],
    ['Graphite Pulse',     '#e2e8f0', '#0ea5e9', '#090d14', 'machined carbon graphite & electric cyan',       1.17],
    ['Rubellite Crown',    '#f9a8d4', '#be185d', '#1c0612', 'vivid rubellite tourmaline & satin gold',        1.24],
    ['Solar Amber',        '#fef08a', '#ea580c', '#1e0e04', 'baltic solar amber & blackened bronze',          1.11],
    ['Platinum Aurora',    '#f1f5f9', '#6366f1', '#0b0e1b', 'brushed platinum & aurora borealis sheen',       1.25],
    ['Mahogany Sovereign', '#f5d0a9', '#7c2d12', '#170904', 'hand-rubbed mahogany & imperial brass',          0.94],
    ['Heliodor Star',      '#fef9c3', '#ca8a04', '#181404', 'golden heliodor beryl & champagne chrome',       1.21],
    ['Cobalt Cathedral',   '#93c5fd', '#1e40af', '#050e21', 'stained cobalt glass & Gothic silverwork',       1.13],
    ['Tourmaline Dusk',    '#a7f3d0', '#be123c', '#120b12', 'watermelon tourmaline & antique rose gold',      1.23],
    ['Basalt Citadel',     '#d1d5db', '#374151', '#0b0d10', 'carved columnar basalt & brushed gunmetal',      0.99],
    ['Celestial Pearl',    '#fdf4ff', '#c026d3', '#150819', 'Tahitian pearl luster & violet stardust',        1.27],
    ['Sovereign Goldleaf', '#fef08a', '#854d0e', '#140f04', '24K museum goldleaf & matte obsidian core',      1.30],
  ];

  const V21_COLLECTIONS = [
    'Celestial Atelier',
    'Sovereign Armory',
    'Renaissance Vault',
    'Cyber Obsidian',
    'Mythic Flora',
    'Grandmaster Heritage',
    'Prism Horizon',
    'Royal Limited V21',
  ];

  const V21_PATTERNS = [
    'imperial-filigree', 'crystal-facet', 'damascus-wave', 'celestial-astrolabe',
    'parquet-chevron', 'marble-vein-hd', 'carbon-matrix', 'baroque-scroll',
    'radial-sunburst', 'aurora-ribbon', 'hex-lattice', 'velvet-vignette',
  ];

  const V21_MATERIALS = [
    'Carrara Alabaster', 'Volcanic Obsidian', 'Brushed 24K Goldleaf', 'Cut Muzo Emerald',
    'Aerospace Titanium', 'Siberian Amethyst', 'Folded Damascus Steel', 'Tahitian Pearl',
    'Baltic Solar Amber', 'Banded Malachite', 'Mirror Glacier Chrome', 'Florentine Lacquer',
  ];

  const V21_LIGHTINGS = [
    'Gallery Keylight', 'Museum Pedestal Spot', 'Warm Rim Halo', 'Prismatic Edge Flare',
    'Cinematic Chiaroscuro', 'Imperial Backlight', 'Aurora Horizon Glow', 'Studio Softbox',
  ];

  // Exactly 2,000 new items across all 22 categories
  const V21_CATEGORY_SPECS = [
    {
      cat: 'pieces', label: 'Chess Piece Skins', count: 160, prefix: 'pc', icon: '♛', compat: ['2d', '3d'],
      nouns: ['Aether Staunton', 'Imperial Phalanx', 'Baroque Crownset', 'Atelier Sculpt', 'Cathedral Guard', 'Obsidian Dynasty', 'Sovereign Legion', 'Prism Vanguard', 'Gilded Regency', 'Mythic Court'],
      descFn: (t, n) => `V21 precision-sculpted ${n.toLowerCase()} finished in ${t[4]} with deep rim highlights for crisp 2D and 3D play.`,
      refBase: 'pc21',
    },
    {
      cat: 'board', label: 'Chess Board Themes', count: 160, prefix: 'bd', icon: '▦', compat: ['2d', '3d'],
      nouns: ['Grand Atelier Slab', 'Imperial Parquet', 'Vaulted Checker', 'Sanctum Inlay', 'Gallery Court', 'Palace Marble', 'Citadel Board', 'Zenith Plinth', 'Regency Table', 'Monolith Grid'],
      descFn: (t, n) => `V21 luxury ${n.toLowerCase()} crafted from ${t[4]} featuring bevelled borders, crisp algebraic markings, and soft reflections.`,
      refBase: 'bd21',
    },
    {
      cat: 'env3d', label: '3D Chess Environments', count: 100, prefix: 'ev', icon: '🏛', compat: ['3d', '2d'],
      nouns: ['Orbital Rotunda', 'Marble Conservatory', 'Skyline Atelier', 'Vaulted Cathedral', 'Starlight Observatory', 'Obsidian Pavilion', 'Sovereign Terrace', 'Gilded Auditorium'],
      descFn: (t, n) => `V21 architectural arena: ${n} dressed in ${t[4]} lighting with layered depth cues and atmospheric perspective.`,
      refBase: 'ev21',
    },
    {
      cat: 'anim', label: 'Move Animations', count: 110, prefix: 'mv', icon: '✦', compat: ['2d', '3d'],
      nouns: ['Aether Trail', 'Comet Ribbon', 'Sovereign Glide', 'Prism Arc', 'Gilded Slipstream', 'Aurora Wake', 'Chrono Echo', 'Starfall Trace', 'Pulse Sweep'],
      descFn: (t, n) => `V21 fluid move animation presenting ${n.toLowerCase()} shaded in ${t[4]}. Continuous easing with zero piece teleportation.`,
      refBase: 'mv21',
    },
    {
      cat: 'capture_fx', label: 'Capture Effects', count: 100, prefix: 'cp', icon: '💥', compat: ['2d', '3d'],
      nouns: ['Diamond Shatter', 'Solar Shockwave', 'Prism Implosion', 'Ember Fracture', 'Royal Burst', 'Aether Rupture', 'Vortex Ring', 'Gilded Impact'],
      descFn: (t, n) => `V21 high-craft capture burst firing a ${n.toLowerCase()} laced with ${t[4]} geometric shards.`,
      refBase: 'cp21',
    },
    {
      cat: 'check_fx', label: 'Check Effects', count: 80, prefix: 'ck', icon: '⚡', compat: ['2d', '3d'],
      nouns: ['Imperial Warning', 'Corona Pulse', 'Aether Alarm', 'Gilded Beacon', 'Arc Perimeter', 'Prism Alert'],
      descFn: (t, n) => `V21 dramatic check indicator illuminating a ${n.toLowerCase()} in ${t[4]} around the threatened king.`,
      refBase: 'ck21',
    },
    {
      cat: 'checkmate_fx', label: 'Checkmate Effects', count: 80, prefix: 'cm', icon: '♚', compat: ['2d', '3d'],
      nouns: ['Sovereign Finale', 'Supernova Crown', 'Fallen Monolith', 'Imperial Eclipse', 'Starlight Seal', 'Grand Verdict'],
      descFn: (t, n) => `V21 signature checkmate showcase unleashing a ${n.toLowerCase()} bathed in ${t[4]}.`,
      refBase: 'cm21',
    },
    {
      cat: 'victory_fx', label: 'Victory Animations', count: 80, prefix: 'vx', icon: '🏆', compat: ['2d', '3d'],
      nouns: ['Ascendant Crest', 'Royal Jubilee', 'Aurora Salute', 'Golden Triumph', 'Diamond Gala', 'Imperial Encore'],
      descFn: (t, n) => `V21 victory celebration unveiling ${n.toLowerCase()} finished with ${t[4]} luminescence.`,
      refBase: 'vx21',
    },
    {
      cat: 'defeat_fx', label: 'Defeat Animations', count: 60, prefix: 'df', icon: '♟', compat: ['2d', '3d'],
      nouns: ['Silver Bow', 'Quiet Twilight', 'Ash Drift', 'Sovereign Fade', 'Mist Veil'],
      descFn: (t, n) => `V21 dignified defeat sequence evoking ${n.toLowerCase()} accented in ${t[4]}.`,
      refBase: 'df21',
    },
    {
      cat: 'frame', label: 'Avatar Frames', count: 100, prefix: 'fr', icon: '◈', compat: ['profile', '2d', '3d'],
      nouns: ['Filigree Crest', 'Sovereign Halo', 'Baroque Wreath', 'Prism Bezel', 'Imperial Ring', 'Crown Border', 'Aether Arch'],
      descFn: (t, n) => `V21 ornate avatar frame sculpted as a ${n.toLowerCase()} in ${t[4]} for profile and lobby cards.`,
      refBase: 'fr21',
    },
    {
      cat: 'avatar', label: 'Profile Avatars', count: 100, prefix: 'av', icon: '♛', compat: ['profile'],
      nouns: ['Grandmaster Crest', 'Royal Knight Medallion', 'Sovereign Queen Seal', 'Citadel Rook Emblem', 'Oracle Bishop Sigil', 'Monarch Crown Icon'],
      descFn: (t, n) => `V21 collector profile avatar showcasing a custom ${n.toLowerCase()} wrought in ${t[4]}.`,
      refBase: 'av21',
    },
    {
      cat: 'nameplate', label: 'Nameplates', count: 90, prefix: 'np', icon: '▬', compat: ['profile', '2d', '3d'],
      nouns: ['Engraved Banner', 'Royal Plaque', 'Gilded Ribbon', 'Obsidian Plate', 'Prism Bar', 'Velvet Strip'],
      descFn: (t, n) => `V21 luxury nameplate featuring an ${n.toLowerCase()} coated in ${t[4]} with subtle sheen sweep.`,
      refBase: 'np21',
    },
    {
      cat: 'badge', label: 'Player Badges', count: 90, prefix: 'bg', icon: '◆', compat: ['profile'],
      nouns: ['Sovereign Star', 'Apex Shield', 'Imperial Signet', 'Grand Crest', 'Mythic Laurel', 'Prism Diamond'],
      descFn: (t, n) => `V21 prestige player badge styled as a ${n.toLowerCase()} cut from ${t[4]}.`,
      refBase: 'bg21',
    },
    {
      cat: 'username_fx', label: 'Username Effects', count: 80, prefix: 'un', icon: 'Aa', compat: ['profile'],
      nouns: ['Molten Shimmer', 'Aurora Gradient', 'Diamond Sheen', 'Imperial Glow', 'Prism Foil', 'Velvet Chrome'],
      descFn: (t, n) => `V21 animated display-name treatment applying ${n.toLowerCase()} tuned to ${t[4]}.`,
      refBase: 'un21',
    },
    {
      cat: 'background', label: 'Profile Backgrounds', count: 80, prefix: 'bk', icon: '▤', compat: ['profile', '2d'],
      nouns: ['Gallery Hall', 'Astral Vault', 'Marble Atrium', 'Obsidian Horizon', 'Gilded Sanctum', 'Prism Chamber'],
      descFn: (t, n) => `V21 atmospheric profile backdrop depicting a ${n.toLowerCase()} bathed in ${t[4]}.`,
      refBase: 'bk21',
    },
    {
      cat: 'board_lighting', label: 'Board Lighting', count: 70, prefix: 'bl', icon: '☼', compat: ['2d', '3d'],
      nouns: ['Keylight Rig', 'Museum Spot', 'Warm Halo', 'Chiaroscuro Beam', 'Aurora Rim', 'Imperial Zenith'],
      descFn: (t, n) => `V21 dynamic board lighting preset delivering a ${n.toLowerCase()} colored in ${t[4]}.`,
      refBase: 'bl21',
    },
    {
      cat: 'sound', label: 'Sound Packs', count: 80, prefix: 'sd', icon: '♪', compat: ['2d', '3d', 'audio'],
      nouns: ['Crystal Chime', 'Walnut Atelier', 'Brass Resonance', 'Imperial Gong', 'Silk Acoustic', 'Harmonic Glass'],
      descFn: (t, n) => `V21 synthesized Web Audio pack featuring ${n.toLowerCase()} timbre inspired by ${t[4]}.`,
      refBase: 'sd21',
    },
    {
      cat: 'cursor_fx', label: 'Chess Cursor Effects', count: 70, prefix: 'cr', icon: '✧', compat: ['2d', '3d'],
      nouns: ['Stardust Wake', 'Gilded Spark', 'Prism Trail', 'Aether Pulse', 'Velvet Glow'],
      descFn: (t, n) => `V21 interactive cursor trail emitting a ${n.toLowerCase()} tinted in ${t[4]}.`,
      refBase: 'cr21',
    },
    {
      cat: 'tournament_deco', label: 'Tournament Decorations', count: 70, prefix: 'td', icon: '🏅', compat: ['profile', '2d', '3d'],
      nouns: ['Championship Pedestal', 'Laurel Banner', 'Trophy Arch', 'Grand Seal', 'Imperial Standard'],
      descFn: (t, n) => `V21 tournament showcase ornament featuring a ${n.toLowerCase()} sculpted in ${t[4]}.`,
      refBase: 'td21',
    },
    {
      cat: 'seasonal', label: 'Seasonal Collectibles', count: 70, prefix: 'sn', icon: '❄', compat: ['2d', '3d', 'profile'],
      nouns: ['Solstice Relic', 'Equinox Emblem', 'Aurora Lantern', 'Harvest Crest', 'Bloom Artifact'],
      descFn: (t, n) => `V21 seasonal edition collectible presenting a ${n.toLowerCase()} finished in ${t[4]}.`,
      refBase: 'sn21',
    },
    {
      cat: 'vip_royal', label: 'VIP Royal Collection', count: 90, prefix: 'vr', icon: '👑', compat: ['2d', '3d', 'profile'],
      nouns: ['Monarch Regalia', 'Imperial Scepter', 'Crown Vault Piece', 'Dynasty Signet', 'Royal Diadem', 'Sovereign Reliquary'],
      descFn: (t, n) => `V21 VIP-exclusive ${n.toLowerCase()} crafted in ${t[4]}. Strictly reserved for active VIP members (token purchase required).`,
      refBase: 'vr21',
      forceVip: true,
    },
    {
      cat: 'special_legendary', label: 'Special Legendary Collection', count: 80, prefix: 'sl', icon: '💎', compat: ['2d', '3d', 'profile'],
      nouns: ['Mythic Relic', 'Sovereign Artifact', 'Astral Monolith', 'Imperial Prism', 'Eternal Crown', 'Genesis Crest'],
      descFn: (t, n) => `V21 Special Legendary artifact embodying a ${n.toLowerCase()} forged from ${t[4]}.`,
      refBase: 'sl21',
    },
  ];

  // Rarity tiers — EVERY item >= 1,100 tokens
  const V21_RARITIES = [
    { key: 'common',        weight: 10, priceRange: [1100, 1790] },
    { key: 'uncommon',      weight: 12, priceRange: [1800, 2990] },
    { key: 'rare',          weight: 17, priceRange: [3000, 5490] },
    { key: 'epic',          weight: 20, priceRange: [5500, 9990] },
    { key: 'legendary',     weight: 18, priceRange: [10000, 16990] },
    { key: 'mythic',        weight: 12, priceRange: [17000, 25990] },
    { key: 'exclusive',     weight: 7,  priceRange: [26000, 32990] },
    { key: 'royal_limited', weight: 4,  priceRange: [33000, 58000] },
  ];

  function hash32(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  function pickRarity(idx, spec) {
    if (spec.cat === 'vip_royal') {
      const pool = ['legendary', 'mythic', 'exclusive', 'royal_limited'];
      return pool[idx % pool.length];
    }
    if (spec.cat === 'special_legendary') {
      const pool = ['mythic', 'exclusive', 'royal_limited', 'legendary'];
      return pool[(idx * 3) % pool.length];
    }
    const total = V21_RARITIES.reduce((s, r) => s + r.weight, 0);
    let pick = (idx * 37 + 13) % total;
    for (const r of V21_RARITIES) {
      if (pick < r.weight) return r.key;
      pick -= r.weight;
    }
    return 'rare';
  }

  function computePrice(rarityKey, seed, mult) {
    const r = V21_RARITIES.find(x => x.key === rarityKey) || V21_RARITIES[2];
    const [lo, hi] = r.priceRange;
    const frac = (seed % 1000) / 1000;
    const raw = (lo + (hi - lo) * frac) * (mult || 1);
    const rounded = Math.round(raw / 10) * 10;
    return Math.max(lo, Math.min(hi, Math.max(1100, rounded)));
  }

  function buildV21Catalog() {
    const items = [];
    const usedNames = new Set();
    const vipTarget = 1000;
    let vipCount = 0;

    // Pre-assign all vip_royal items as proOnly = true
    const forcedVipCount = V21_CATEGORY_SPECS.filter(s => s.forceVip).reduce((a, b) => a + b.count, 0);
    const remainingTotal = 2000 - forcedVipCount;
    const remainingVipNeeded = vipTarget - forcedVipCount;

    let nonForcedIdx = 0;
    let globalIdx = 0;

    for (const spec of V21_CATEGORY_SPECS) {
      for (let i = 0; i < spec.count; i++) {
        globalIdx++;
        const seq = String(i + 1).padStart(3, '0');
        const id = `cv21_${spec.prefix}_${seq}`;
        const themeIdx = (i * 5 + globalIdx * 3) % V21_THEMES.length;
        const theme = V21_THEMES[themeIdx];
        const nounIdx = (i + Math.floor(globalIdx / 7)) % spec.nouns.length;
        const noun = spec.nouns[nounIdx];
        const themeSlug = theme[0].toLowerCase().replace(/[^a-z0-9]+/g, '_');
        const ref = `${spec.refBase}_${themeSlug}_${seq}`;

        let name = `${theme[0]} ${noun}`;
        if (usedNames.has(name)) {
          name = `${theme[0]} ${noun} Edition ${seq}`;
        }
        if (usedNames.has(name)) {
          name = `${theme[0]} ${noun} V21-${seq}`;
        }
        usedNames.add(name);

        const seed = hash32(id + '|' + name);
        const rarity = pickRarity(globalIdx + i, spec);
        const price = computePrice(rarity, seed, theme[5]);

        let proOnly = false;
        if (spec.forceVip) {
          proOnly = true;
          vipCount++;
        } else {
          // Exact deterministic distribution to hit EXACTLY 1,000 VIP items
          const prevBucket = Math.floor((nonForcedIdx * remainingVipNeeded) / remainingTotal);
          const nextBucket = Math.floor(((nonForcedIdx + 1) * remainingVipNeeded) / remainingTotal);
          if (nextBucket > prevBucket && vipCount < vipTarget) {
            proOnly = true;
            vipCount++;
          }
          nonForcedIdx++;
        }

        const pattern = V21_PATTERNS[(seed >>> 3) % V21_PATTERNS.length];
        const material = V21_MATERIALS[(seed >>> 7) % V21_MATERIALS.length];
        const lighting = V21_LIGHTINGS[(seed >>> 11) % V21_LIGHTINGS.length];
        const collection = rarity === 'royal_limited'
          ? 'Royal Limited V21'
          : V21_COLLECTIONS[(seed >>> 15) % (V21_COLLECTIONS.length - 1)];

        const pal = {
          primary: theme[1],
          secondary: theme[2],
          bg: theme[3],
        };

        const config = {
          primary: pal.primary,
          secondary: pal.secondary,
          bg: pal.bg,
          accent: pal.primary,
          finish: theme[4],
          variantIdx: 200 + (seed % 800),
          reflectionAngle: (seed % 60) - 30,
          glowStrength: +(0.35 + ((seed % 50) / 100)).toFixed(2),
        };

        if (spec.cat === 'board') {
          config.light = pal.primary;
          config.dark = pal.secondary;
          config.border = pal.bg;
          config.coord = pal.primary;
        } else if (spec.cat === 'pieces') {
          config.whiteFill = pal.primary;
          config.blackFill = pal.secondary;
          config.outline = pal.bg;
          config.specular = '#ffffff';
        } else if (spec.cat === 'sound') {
          const waves = ['sine', 'triangle', 'square', 'sawtooth'];
          config.wave = waves[seed % waves.length];
          config.moveF = 180 + (seed % 260);
          config.landF = 120 + (seed % 180);
          config.capF = 95 + (seed % 140);
          config.checkF = 440 + (seed % 320);
          config.victoryF = 493 + (seed % 360);
          config.nFreq = 900 + (seed % 1800);
          config.pitch = +(0.82 + ((seed % 45) / 100)).toFixed(2);
        } else if (spec.cat === 'cursor_fx') {
          config.c1 = pal.primary;
          config.c2 = pal.secondary;
          config.glyphs = ['◆', '✦', '◇', '✧'];
        } else if (spec.cat === 'anim' || spec.cat === 'capture_fx' || spec.cat === 'check_fx' || spec.cat === 'checkmate_fx' || spec.cat === 'victory_fx' || spec.cat === 'defeat_fx') {
          config.durationMs = 320 + (seed % 380);
          config.particles = 12 + (seed % 28);
          config.easing = (seed % 2 === 0) ? 'cubic-bezier(0.22, 1, 0.36, 1)' : 'cubic-bezier(0.16, 1, 0.3, 1)';
        } else if (spec.cat === 'board_lighting') {
          config.intensity = +(0.6 + ((seed % 55) / 100)).toFixed(2);
          config.angleDeg = (seed % 360);
          config.temperature = 2700 + (seed % 4800);
        }

        items.push({
          id,
          cat: spec.cat,
          catLabel: spec.label,
          ref,
          name,
          desc: spec.descFn(theme, noun),
          rarity,
          price,
          proOnly,
          featured: (rarity === 'royal_limited' || rarity === 'exclusive' || (i % 19 === 0)),
          isNew: true,
          collection,
          edition: 'V21',
          icon: spec.icon,
          season: spec.cat === 'seasonal' ? ['Winter Solstice', 'Spring Equinox', 'Summer Zenith', 'Autumn Harvest'][i % 4] : null,
          compat: spec.compat.slice(),
          palette: pal,
          artwork: {
            pattern,
            material,
            lighting,
            finish: theme[4],
            variant: (seed % 12) + 1,
            seed,
            depthLayers: 4 + (seed % 3),
            reflectionAngle: config.reflectionAngle,
            presentation: 'layered-svg-3d-stage',
          },
          config,
          addedAt: '2027-02-01',
          cv18: false,
          cv19: false,
          cv21: true,
        });
      }
    }

    return items;
  }

  const EXPANSION_2000 = buildV21Catalog();

  function registerV21ThemesIntoGame() {
    const bt = global.BOARD_THEMES;
    const ps = global.PIECE_STYLES;
    const ev = global.ENV_3D;
    const mv = global.MOVE_ANIM_THEMES;
    const sp = global.SOUND_PACKS;
    const np = global.NAMEPLATES;
    const bd = global.BADGES_DEF;
    const fx = global.CLICK_FX_THEMES;

    for (const it of EXPANSION_2000) {
      const pal = it.palette || {};
      const cfg = it.config || {};
      if (it.cat === 'board' && bt && !bt[it.ref]) {
        bt[it.ref] = {
          name: it.name,
          light: cfg.light || pal.primary,
          dark: cfg.dark || pal.secondary,
          border: cfg.border || pal.bg,
          coord: cfg.coord || pal.primary,
          desc: it.desc,
          proOnly: Boolean(it.proOnly),
          itemId: it.id,
          edition: 'V21',
        };
      } else if (it.cat === 'pieces' && ps && !ps[it.ref]) {
        ps[it.ref] = {
          name: it.name,
          w: cfg.whiteFill || pal.primary,
          b: cfg.blackFill || pal.secondary,
          outline: cfg.outline || pal.bg,
          desc: it.desc,
          proOnly: Boolean(it.proOnly),
          itemId: it.id,
          edition: 'V21',
        };
      } else if (it.cat === 'env3d' && ev && !ev[it.ref]) {
        ev[it.ref] = {
          name: it.name,
          bg: pal.bg,
          accent: pal.primary,
          fog: pal.secondary,
          desc: it.desc,
          proOnly: Boolean(it.proOnly),
          itemId: it.id,
          edition: 'V21',
        };
      } else if (it.cat === 'anim' && mv && !mv[it.ref]) {
        mv[it.ref] = {
          name: it.name,
          color: pal.primary,
          secondary: pal.secondary,
          duration: cfg.durationMs || 420,
          desc: it.desc,
          proOnly: Boolean(it.proOnly),
          itemId: it.id,
          edition: 'V21',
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
          edition: 'V21',
        };
      } else if (it.cat === 'nameplate' && np && !np[it.ref]) {
        np[it.ref] = {
          name: it.name,
          cls: 'cv21-nameplate-dynamic',
          palette: pal,
          proOnly: Boolean(it.proOnly),
          itemId: it.id,
          edition: 'V21',
        };
      } else if (it.cat === 'badge' && bd && !bd[it.ref]) {
        bd[it.ref] = {
          name: it.name,
          icon: it.icon || '◆',
          color: pal.primary,
          proOnly: Boolean(it.proOnly),
          itemId: it.id,
          edition: 'V21',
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
          edition: 'V21',
        };
      }
    }
  }

  function mergeV21IntoShopItems() {
    if (!Array.isArray(global.SHOP_ITEMS)) {
      global.SHOP_ITEMS = [];
    }
    const existing = new Set(global.SHOP_ITEMS.map(x => x && x.id).filter(Boolean));
    for (const it of EXPANSION_2000) {
      if (!existing.has(it.id)) {
        global.SHOP_ITEMS.push(it);
        existing.add(it.id);
      }
    }
    global.CV_CATALOG_4080 = global.SHOP_ITEMS;
  }

  // Wrap existing cvRegisterShopThemes so V18 + V19 + V21 all register safely
  const prevRegister = global.cvRegisterShopThemes;
  global.cvRegisterShopThemes = function () {
    if (typeof prevRegister === 'function') prevRegister();
    registerV21ThemesIntoGame();
  };

  // Update category counts cleanly to reflect combined 4,080 catalog
  if (Array.isArray(global.CV_SHOP_CATEGORIES)) {
    const addMap = {};
    for (const s of V21_CATEGORY_SPECS) addMap[s.cat] = s.count;
    global.CV_SHOP_CATEGORIES = global.CV_SHOP_CATEGORIES.map(c => Object.assign({}, c, {
      count: (c.count || 0) + (addMap[c.cat] || 0),
    }));
  }

  global.CV_EXPANSION_V21 = EXPANSION_2000;
  global.CV_COLLECTIONS_V21 = V21_COLLECTIONS;
  global.CV_RARITY_PRICING_V21 = V21_RARITIES.map(r => ({ key: r.key, min: r.priceRange[0], max: r.priceRange[1] }));
  global.cvRegisterV21Themes = registerV21ThemesIntoGame;
  global.cvMergeV21Catalog = mergeV21IntoShopItems;

  mergeV21IntoShopItems();
  registerV21ThemesIntoGame();

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      expansion: EXPANSION_2000,
      collections: V21_COLLECTIONS,
      rarities: global.CV_RARITY_PRICING_V21,
      categories: V21_CATEGORY_SPECS,
    };
  }
})(typeof window !== 'undefined' ? window : globalThis);
