/*
 * 场景：异星裂谷背景、前哨基地、主界面画面。
 * 岩石、菌塔这类大块面都走 mass()：先画剪影，再按左上光源自动算体积、边缘光和纹理。
 * 所有重活在 build / 首次 drawTitle 时完成，逐帧只贴图。
 */
var Scene = (() => {
  'use strict';

  const TAU = Math.PI * 2;
  const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
  const mix = (a, b, k) => a + (b - a) * k;
  const smooth = (v) => { v = clamp(v); return v * v * (3 - 2 * v); };
  const frac = (v) => v - Math.floor(v);
  const hash = (n) => frac(Math.sin(n * 127.1 + 11.7) * 43758.5453);

  const CYAN = '90,220,240';
  const EMBER = '255,84,48';
  const AMBER = '255,176,92';
  const SPORE = '96,232,186';
  const ORANGE = '255,150,54';

  // ---------- 每关的样子 ----------

  /** 换色：hue 是青绿岩石（185°）该变成的色相，原来颜色之间的差别留三成；turn 是整体转几度。s、l 是饱和度和明度的倍率 */
  function shade(color, m) {
    if (!m) return color;
    const hex = color[0] === '#';
    let [r, g, b, a] = hex ? [1, 3, 5].map((i) => parseInt(color.substr(color.length === 4 ? (i + 1) / 2 : i, color.length === 4 ? 1 : 2), 16) * (color.length === 4 ? 17 : 1)) : color.match(/[\d.]+/g).map(Number);
    const hi = Math.max(r, g, b) / 255;
    const lo = Math.min(r, g, b) / 255;
    const d = hi - lo;
    [r, g, b] = [r / 255, g / 255, b / 255];
    let h = !d ? 0 : hi === r ? ((g - b) / d + 6) % 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
    let l = (hi + lo) / 2;
    const s = clamp((d ? d / (1 - Math.abs(2 * l - 1)) : 0) * (m.s || 1));
    l = clamp(l * (m.l || 1));
    h = m.hue === undefined ? h + (m.turn || 0) : m.hue + (h - 185) * 0.3;
    const f = (n) => {
      const q = (n + (((h % 360) + 360) % 360) / 30) % 12;
      return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(q - 3, 9 - q, 1))));
    };
    return `rgba(${f(0)},${f(8)},${f(4)},${a === undefined ? 1 : a})`;
  }
  /** 把材质参数里的颜色都换掉 */
  const dye = (v, m) => {
    if (typeof v === 'string') return /^(#|rgb)/.test(v) ? shade(v, m) : v;
    if (Array.isArray(v)) return v.map((x) => dye(x, m));
    return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, dye(x, m)])) : v;
  };

  /*
   * 键是 config.js 里关卡的 id。
   * cool 岩石和植物的颜色，hot 巢穴的颜色，ember amber 巢里的光；sky 天空从上到下，nebula 两层星云，haze 地平线的霾
   * body 天体；far near 是远景和中景的部件（见 PARTS），横坐标按 14 列写，高度是天空高度的几成；floats 悬在空中的气囊
   * fog 三层雾的颜色（远处、巢口、贴地），murk 雾多浓；motes 飘着的小东西；dust 前景的尘
   * pulse 发光部分按心跳起伏；dim 场地压多暗；gape 巢口多高；soil 地面纹理；pools 地上的水洼
   */
  const PLAIN = {
    cool: null, hot: null, ember: EMBER, amber: AMBER, spore: SPORE, dust: '190,230,225', stars: 1, murk: 1,
    skin: ['#2a1410', '#0d0605', 'rgba(224,122,84,.6)'], nest: {},
    sky: ['#02060a', '#04111a', '#0a2730', '#1c4a4c'], nebula: ['#2c8f92', '#8a4a36'], haze: ['40,110,108', '44,112,108', '90,150,132'],
    fog: ['#5aa39d', '#a8543c', '#a9c9c4'], motes: { n: 26, rgb: SPORE, vx: -0.006, vy: -0.004 }, floats: [],
    body: { x: 8.4, y: 0.36, r: 0.34, a: 0.8 },
    far: [['ridge', 0.74, 0.2, 4, 90], ['arch', 3, 0.72, 0.6, 3], ['hive', 10.6, 0.42, 0.58, 8]],
    near: [['fungus', 0.9, 0.62, 2], ['fungus', 5.6, 0.42, 5, 3], ['fungus', 7, 0.56, 9], ['fungus', 11.8, 0.46, 13, 3], ['ridge', 0.93, 0.12, 9, 60]],
  };
  // 巢穴的搭配：fangs 骨刺、eggs 卵囊、webs 黏膜各多少，holes 岩壁上的蛀孔 [离场地右缘几格, 高几格, 半径]
  const NEST = { seed: 1, fangs: 0, eggs: 5, webs: 4, holes: [[0.62, 4.1, 0.3], [1.3, 4.9, 0.4], [0.86, 5.9, 0.28], [1.9, 5.8, 0.34], [2.2, 4.3, 0.26]] };
  const theme = (o) => {
    const t = { ...PLAIN, ...o, nest: { ...NEST, ...o.nest } };
    if (o.hot) t.skin = PLAIN.skin.map((c) => shade(c, o.hot));
    return t;
  };
  const THEMES = {
    anchor: theme({}),

    // 碎岩坡：一整面往下滑的碎石坡，尘土横着吹
    scree: theme({
      nest: { seed: 2, eggs: 2, webs: 2, fangs: 3, holes: [[0.7, 4.3, 0.36], [1.7, 5.3, 0.44], [0.95, 6.1, 0.26]] },
      cool: { hue: 31, s: 1.1, l: 1.22 }, sky: ['#070608', '#17110f', '#3a281d', '#7a5638'], nebula: ['#7a5a3c', '#8a4a36'], haze: ['120,82,52', '140,98,62', '186,142,96'],
      fog: ['#b08a60', '#a8543c', '#cbb08a'], murk: 1.5, dust: '240,214,170', stars: 0.4,
      motes: { n: 46, rgb: '226,186,130', vx: -0.028, vy: 0.008, size: 0.8 },
      body: { kind: 'sun', x: 4.6, y: 0.4, r: 0.13, a: 1, rgb: '255,206,130' },
      far: [['ridge', 0.52, 0.2, 7, 130, { slope: 0.42 }], ['ridge', 0.72, 0.13, 3, 70, { slope: 0.3, near: 1 }]],
      near: [['rocks', 7.2, 0.8, 0.13, 3], ['ridge', 0.84, 0.1, 12, 50, { slope: 0.22 }], ['rocks', 2.2, 0.95, 0.09, 5], ['rocks', 5.3, 0.93, 0.12, 8], ['rocks', 9.4, 0.84, 0.17, 2], ['rocks', 11.6, 0.8, 0.11, 6], ['ridge', 0.95, 0.07, 9, 40, { slope: 0.08 }]],
    }),

    // 黏沼：矮胖的菌、垂藤、冒泡的水洼
    mire: theme({
      nest: { seed: 3, eggs: 9, webs: 6 },
      cool: { hue: 128, s: 0.95, l: 0.95 }, hot: { turn: 52, s: 0.85, l: 0.95 }, ember: '176,206,44', amber: '232,255,140', spore: '150,255,96',
      sky: ['#030704', '#081309', '#17301a', '#3a5e2c'], nebula: ['#4e8a3c', '#2c6a4a'], haze: ['70,120,50', '84,136,56', '140,170,80'],
      fog: ['#7fae5c', '#7a9a30', '#b7d58c'], murk: 2, stars: 0.15, dust: '200,240,170',
      motes: { n: 34, rgb: '170,255,120', vx: -0.003, vy: -0.03, ring: true }, pools: { rgb: '140,240,70', water: ['#5c8a2a', '#1c3412'], n: 6 },
      body: { kind: 'moon', x: 6.6, y: 0.24, r: 0.13, a: 0.85, rgb: '196,220,150' },
      far: [['ridge', 0.8, 0.12, 5, 140], ['fungus', 2.6, 0.5, 21, 2, { far: 1 }], ['fungus', 9.8, 0.58, 33, 2, { far: 1 }], ['fungus', 5.9, 0.38, 27, 2, { far: 1 }]],
      near: [['vines', 0.4, 7], ['reeds', 1.4, 0.3, 4], ['fungus', 3.9, 0.3, 17, 1], ['reeds', 6.4, 0.24, 9], ['fungus', 8.2, 0.36, 41, 2], ['reeds', 10.6, 0.34, 6], ['ridge', 0.97, 0.05, 9, 90]],
    }),

    // 裂石场：赤色岩层被一级级挖下去
    quarry: theme({
      nest: { seed: 4, eggs: 0, webs: 1, fangs: 7, holes: [[0.8, 4.6, 0.42], [1.9, 5.5, 0.36], [2.1, 4.1, 0.24]] },
      cool: { hue: 10, s: 1.25, l: 0.98 }, hot: { turn: -6, s: 1.05 }, ember: '255,66,40',
      sky: ['#080304', '#1a0a0a', '#431a14', '#8a3a22'], nebula: ['#a04428', '#7a2a3a'], haze: ['130,50,34', '150,62,40', '206,110,64'],
      fog: ['#b0604a', '#b04a34', '#d09a80'], murk: 0.9, dust: '255,200,170', stars: 0.6,
      motes: { n: 26, rgb: '255,150,96', vx: -0.012, vy: -0.006, size: 0.8 },
      body: { kind: 'sun', x: 8.2, y: 0.42, r: 0.27, a: 0.8, rgb: '255,112,66', dull: true },
      far: [['ridge', 0.56, 0.24, 6, 260, { steps: 3, rim: '#d5f0e2', rimA: 0.5 }], ['ridge', 0.74, 0.16, 14, 200, { steps: 3, near: 1, rimA: 0.6 }]],
      near: [['blocks', 1.2, 0.98, 0.17, 3], ['ridge', 0.88, 0.17, 22, 170, { steps: 3, rimA: 0.6 }], ['blocks', 5.6, 1, 0.13, 6], ['blocks', 10.2, 1, 0.2, 9]],
    }),

    // 酸雾林：密不透风的高菌塔，雾是酸黄的
    spire: theme({
      nest: { seed: 5, eggs: 7, webs: 3, holes: [[0.6, 4, 0.24], [1.2, 4.6, 0.3], [0.8, 5.3, 0.22], [1.5, 5.8, 0.28], [0.95, 6.5, 0.2], [2.1, 4.9, 0.32], [2.2, 6.3, 0.22]] },
      cool: { hue: 74, s: 0.9, l: 0.98 }, hot: { turn: 26, s: 1.05 }, ember: '236,176,30', amber: '255,236,130', spore: '222,255,70',
      sky: ['#060703', '#131606', '#34380f', '#78782a'], nebula: ['#8a8a2c', '#5c7a2c'], haze: ['130,130,44', '150,146,50', '200,190,86'],
      fog: ['#c2c050', '#b08a2c', '#dcdc90'], murk: 2.3, stars: 0.1, dust: '244,240,160',
      motes: { n: 40, rgb: '226,255,90', vx: -0.008, vy: 0.014 },
      body: { kind: 'sun', x: 9, y: 0.26, r: 0.08, a: 0.6, rgb: '255,250,190' },
      far: [['ridge', 0.82, 0.1, 5, 120], ...[[1.2, 0.72, 23], [3.4, 0.86, 31], [5.2, 0.66, 44], [7.7, 0.9, 52], [9.9, 0.74, 61]].map(([x, H, seed]) => ['fungus', x, H, seed, 3, { far: 1 }])],
      near: [['fungus', 0.6, 0.8, 2], ['fungus', 4.4, 0.52, 5, 3], ['fungus', 6.4, 0.74, 9], ['fungus', 8.9, 0.44, 16, 3], ['fungus', 11.6, 0.66, 13], ['ridge', 0.95, 0.09, 9, 60]],
    }),

    // 结膜回廊：钻进活物里面了，一道道肉拱，膜上全是血管
    gallery: theme({
      nest: { seed: 6, eggs: 3, webs: 10 },
      cool: { hue: 338, s: 1, l: 0.84 }, hot: { turn: -36, s: 0.95 }, ember: '255,64,120', amber: '255,176,200', spore: '255,130,180',
      sky: ['#0a0308', '#1a0812', '#3c1428', '#74304a'], nebula: ['#a03a5c', '#7a2a5a'], haze: ['120,44,78', '140,54,88', '200,110,130'],
      fog: ['#b85c7c', '#b04a6c', '#e0a8b8'], murk: 1.1, stars: 0, dust: '255,200,220', soil: 'flesh', pulse: 1.6, dim: 0.72,
      motes: { n: 20, rgb: '255,170,200', vx: -0.004, vy: 0.008 }, body: null,
      far: [['hall', 7.6, 0.5, 0.4, 4, { near: 0 }], ['hall', 7.3, 0.86, 0.62, 5], ['hall', 6.9, 1.36, 0.86, 8]],
      near: [['hall', 6.4, 2.08, 1.18, 3], ['strands', 6], ['ridge', 0.96, 0.05, 9, 110, { tex: 'flesh' }]],
    }),

    // 噬光穹顶：头顶也是岩石，暗得只剩一群群会飞的光
    roost: theme({
      nest: { seed: 7, eggs: 4, webs: 3, fangs: 2, holes: [[0.6, 3.7, 0.3], [1.25, 4.3, 0.38], [0.72, 5, 0.34], [1.75, 5.2, 0.4], [1.05, 6, 0.32], [2.2, 4.1, 0.3], [1.9, 6.4, 0.3], [0.8, 6.8, 0.2]] },
      cool: { hue: 262, s: 0.9, l: 1.05 }, hot: { turn: -108, s: 0.8, l: 0.95 }, ember: '160,84,255', amber: '222,186,255', spore: '190,130,255',
      sky: ['#030206', '#07050f', '#120d26', '#2a2150'], nebula: ['#3c2c7a', '#5a2c6a'], haze: ['52,40,104', '60,48,120', '104,84,170'],
      fog: ['#6a58b0', '#7a48b0', '#a89ad8'], murk: 0.9, stars: 0, dust: '206,190,255', dim: 0.5,
      motes: { n: 84, rgb: '214,190,255', vx: 0, vy: 0, swarm: true, size: 1.3 },
      body: { kind: 'shaft', x: 5.2, y: 0.02, r: 0.2, a: 0.8, rgb: '176,164,255' },
      far: [['ridge', 0.76, 0.18, 8, 110], ['arch', 9.6, 0.6, 0.62, 7], ['ceiling', 0.24, 0.3, 5]],
      near: [['ceiling', 0.08, 0.26, 11], ['nests', 5], ['rocks', 1.6, 0.98, 0.1, 5], ['rocks', 8.8, 1, 0.13, 8], ['ridge', 0.95, 0.1, 9, 60]],
    }),

    // 浮囊海：气囊悬在深青的雾海上
    drift: theme({
      nest: { seed: 8, eggs: 6, webs: 5 },
      cool: { hue: 204, s: 1.15, l: 0.92 }, hot: { turn: -128, s: 0.85, l: 0.95 }, ember: '104,104,255', amber: '186,200,255', spore: '110,220,255',
      sky: ['#02040a', '#041024', '#08304e', '#1a6078'], nebula: ['#2470a0', '#3a4a9a'], haze: ['30,96,130', '40,112,146', '96,170,190'],
      fog: ['#58a8c8', '#5a60c0', '#a8d8e8'], murk: 2.2, dust: '190,230,250',
      motes: { n: 30, rgb: '140,226,255', vx: -0.004, vy: -0.01 },
      body: { kind: 'moon', x: 9.4, y: 0.36, r: 0.33, a: 0.9, rgb: '150,204,224' },
      floats: [[2.2, 0.3, 0.13, 3], [4.6, 0.52, 0.085, 7], [6.7, 0.22, 0.17, 5], [9.2, 0.56, 0.1, 11], [11.3, 0.27, 0.14, 13], [8, 0.42, 0.055, 17], [3.5, 0.17, 0.06, 19]],
      far: [['ridge', 0.88, 0.1, 5, 160], ['ridge', 0.95, 0.07, 12, 90, { near: 1 }]],
      near: [['reeds', 1.6, 0.3, 4], ['reeds', 7.6, 0.22, 9], ['reeds', 11, 0.28, 6], ['ridge', 0.99, 0.05, 9, 120]],
    }),

    // 三瞳柱林：一片巨石柱，每根都睁着三只眼；日食
    pillars: theme({
      nest: { seed: 9, eggs: 2, webs: 2, fangs: 9 },
      cool: { hue: 216, s: 0.5, l: 0.95 }, hot: { turn: -14, s: 1 }, ember: '255,52,76', amber: '255,150,150', spore: '255,70,92',
      sky: ['#040406', '#0c0c14', '#24222e', '#5c4c54'], nebula: ['#5a5470', '#7a3a48'], haze: ['80,70,84', '96,82,94', '160,130,130'],
      fog: ['#8c8a9c', '#a84a54', '#bcb8c4'], murk: 1.3, dust: '224,216,224', pulse: 0.8,
      motes: { n: 18, rgb: '230,210,220', vx: -0.01, vy: 0.004, size: 0.8 },
      body: { kind: 'eclipse', x: 6.6, y: 0.32, r: 0.17, a: 1, rgb: '255,206,190' },
      far: [['ridge', 0.84, 0.1, 4, 130], ...[[0.8, 0.13, 0.6, 3], [3.1, 0.11, 0.72, 5], [5, 0.09, 0.5, 9], [8.3, 0.11, 0.56, 6], [10.2, 0.13, 0.8, 4]].map(([x, W, H, seed]) => ['pillar', x, W, H, seed, { far: 1 }])],
      near: [['pillar', 2, 0.19, 0.84, 12], ['pillar', 7.4, 0.15, 0.6, 15], ['pillar', 11.5, 0.2, 0.92, 18], ['rocks', 4.6, 0.99, 0.09, 5], ['rocks', 9.4, 1, 0.1, 8], ['ridge', 0.97, 0.06, 9, 80]],
    }),

    // 巢心：整个空间都是巢，中间挂着一颗在跳的核心
    heart: theme({
      nest: { seed: 10, eggs: 9, webs: 6, fangs: 11 },
      cool: { hue: 4, s: 1, l: 0.72 }, hot: { turn: -8, s: 1.2, l: 1.04 }, ember: '255,58,34', amber: '255,170,90', spore: '255,96,52',
      sky: ['#060202', '#140504', '#360c08', '#6e1c0e'], nebula: ['#9a2c18', '#7a1c30'], haze: ['110,24,14', '130,32,18', '190,70,34'],
      fog: ['#a84430', '#c04a24', '#c88a70'], murk: 1.2, stars: 0, dust: '255,180,140', soil: 'flesh', pulse: 2.6, gape: 1.22, dim: 0.62,
      motes: { n: 40, rgb: '255,120,60', vx: -0.01, vy: -0.026, size: 0.9 }, body: null,
      far: [['hall', 6.8, 1.5, 0.95, 5, { near: 0 }], ['ceiling', 0.05, 0.16, 5, { tex: 'flesh' }], ['core', 7, 0.42, 0.25, 3]],
      near: [['hall', 6.4, 2.2, 1.2, 3], ['hive', 1.3, 0.24, 0.42, 4], ['hive', 10.9, 0.3, 0.5, 8], ['ridge', 0.95, 0.08, 9, 70, { tex: 'flesh' }]],
    }),
  };

  function seeded(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(w));
    c.height = Math.max(1, Math.ceil(h));
    return c;
  }

  // ---------- 噪声与纹理 ----------

  const PERM = (() => {
    const r = seeded(7);
    const p = new Float32Array(65536);
    for (let i = 0; i < p.length; i++) p[i] = r();
    return p;
  })();

  /** 可平铺的值噪声，周期 per 格 */
  function noise(x, y, per, seed) {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    let fx = x - xi;
    let fy = y - yi;
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    const x0 = ((xi % per) + per) % per;
    const y0 = ((yi % per) + per) % per;
    const x1 = (x0 + 1) % per;
    const y1 = (y0 + 1) % per;
    const at = (a, b) => PERM[(a * 311 + b * 1733 + seed * 7919) & 65535];
    const a = at(x0, y0);
    const b = at(x1, y0);
    const c = at(x0, y1);
    const d = at(x1, y1);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  }

  function fbm(x, y, per, oct, seed, ridged) {
    let sum = 0;
    let amp = 0.5;
    let norm = 0;
    for (let i = 0; i < oct; i++) {
      let n = noise(x, y, per, seed + i);
      if (ridged) n = 1 - Math.abs(n * 2 - 1);
      sum += n * amp;
      norm += amp;
      amp *= 0.5;
      x *= 2; y *= 2; per *= 2;
    }
    return sum / norm;
  }

  const wobble = (d, seed) => (noise(d, seed * 3.7, 4096, 5) - 0.5) * 2;

  let TEX = null;
  function textures() {
    if (TEX) return TEX;
    const N = 256;
    const paint = (fn) => {
      const c = makeCanvas(N, N);
      const g = c.getContext('2d');
      const img = g.createImageData(N, N);
      for (let y = 0, i = 0; y < N; y++) for (let x = 0; x < N; x++, i += 4) fn(x, y, img.data, i);
      g.putImageData(img, 0, 0);
      return c;
    };
    /** 把高度场打上左上来的光，得到以 128 为中灰的纹理 */
    const relief = (height, gain, cavity) => {
      const H = new Float32Array(N * N);
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) H[y * N + x] = height(x / N, y / N);
      const at = (x, y) => H[((y + N) % N) * N + ((x + N) % N)];
      return paint((x, y, d, i) => {
        const slope = at(x + 1, y + 1) - at(x - 1, y - 1);
        const v = clamp(128 + slope * gain + (at(x, y) - 0.55) * cavity, 0, 255);
        d[i] = d[i + 1] = d[i + 2] = v;
        d[i + 3] = 255;
      });
    };
    TEX = {
      rock: relief((u, v) => {
        const wx = fbm(u * 4, v * 4, 4, 3, 20) * 1.2;
        return fbm(u * 5 + wx, v * 5 + wx, 5, 5, 3, true);
      }, 900, 190),
      flesh: relief((u, v) => {
        const wx = fbm(u * 3, v * 3, 3, 2, 40) * 1.6;
        const n = fbm(u * 6 + wx, v * 6 - wx, 6, 2, 9, true);
        return n * n;
      }, 1100, 120),
      metal: paint((x, y, d, i) => {
        const streak = fbm((x / N) * 40, (y / N) * 3, 40, 1, 60);
        const blot = fbm((x / N) * 6, (y / N) * 6, 6, 4, 70);
        const v = 128 + (blot - 0.5) * 150 + (streak - 0.5) * 34 + (PERM[(y * N + x) & 65535] - 0.5) * 22;
        d[i] = d[i + 1] = d[i + 2] = clamp(v, 0, 255);
        d[i + 3] = 255;
      }),
      cloud: paint((x, y, d, i) => {
        const w = fbm((x / N) * 3, (y / N) * 3, 3, 3, 80);
        const n = fbm((x / N) * 3 + w, (y / N) * 4 + w, 12, 5, 90);
        // 上下收边，方便横向滚动时没有硬边
        const edge = Math.sin((y / N) * Math.PI);
        d[i] = d[i + 1] = d[i + 2] = 255;
        d[i + 3] = 255 * smooth((noise((x / N) * 3, (y / N) * 3, 3, 82) * 0.5 + n * 0.6 - 0.36) * 1.9) * edge * edge;
      }),
    };
    return TEX;
  }

  const strips = new Map();
  /** 横向能无缝滚动的有色雾带：把云图左右交叉淡化 */
  function fogStrip(color) {
    if (strips.has(color)) return strips.get(color);
    const src = textures().cloud;
    const N = src.width;
    const c = makeCanvas(N * 2, N);
    const g = c.getContext('2d');
    const half = makeCanvas(N, N);
    const q = half.getContext('2d');
    const ramp = q.createLinearGradient(0, 0, N, 0);
    ramp.addColorStop(0, 'rgba(0,0,0,0)'); ramp.addColorStop(0.5, '#000'); ramp.addColorStop(1, 'rgba(0,0,0,0)');
    q.drawImage(src, 0, 0);
    q.globalCompositeOperation = 'destination-in';
    q.fillStyle = ramp;
    q.fillRect(0, 0, N, N);
    g.globalCompositeOperation = 'lighter';
    for (let i = -1; i < 5; i++) g.drawImage(half, i * N * 0.5, 0);
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = color;
    g.fillRect(0, 0, N * 2, N);
    strips.set(color, c);
    return c;
  }

  function drawFog(ctx, strip, x0, x1, y, h, tile, shift, alpha) {
    ctx.globalAlpha = alpha;
    const first = x0 - ((((shift % tile) + tile) % tile));
    for (let x = first; x < x1; x += tile) ctx.drawImage(strip, x, y, tile + 0.5, h);
    ctx.globalAlpha = 1;
  }

  // ---------- 发光贴图 ----------

  const glows = new Map();
  function glowSprite(rgb) {
    let c = glows.get(rgb);
    if (!c) {
      c = makeCanvas(96, 96);
      const g = c.getContext('2d');
      const r = g.createRadialGradient(48, 48, 0, 48, 48, 48);
      for (let i = 0; i <= 10; i++) {
        const k = i / 10;
        r.addColorStop(k, `rgba(${rgb},${Math.pow(1 - k, 2.4).toFixed(3)})`);
      }
      g.fillStyle = r;
      g.fillRect(0, 0, 96, 96);
      glows.set(rgb, c);
    }
    return c;
  }

  function glow(ctx, rgb, x, y, r, a, ry) {
    if (a <= 0.004 || r <= 0) return;
    ctx.globalAlpha = Math.min(1, a);
    ctx.drawImage(glowSprite(rgb), x - r, y - (ry || r), r * 2, (ry || r) * 2);
  }

  let RING = null;
  function ringSprite() {
    if (RING) return RING;
    RING = makeCanvas(384, 384);
    const g = RING.getContext('2d');
    const r = g.createRadialGradient(192, 192, 90, 192, 192, 192);
    r.addColorStop(0, `rgba(${CYAN},0)`); r.addColorStop(0.62, `rgba(${CYAN},.16)`); r.addColorStop(0.86, `rgba(${CYAN},.55)`);
    r.addColorStop(0.92, 'rgba(235,255,255,1)'); r.addColorStop(0.95, `rgba(${CYAN},.5)`); r.addColorStop(1, `rgba(${CYAN},0)`);
    g.fillStyle = r;
    g.fillRect(0, 0, 384, 384);
    return RING;
  }

  // ---------- 体积块面 ----------

  /** 缩小再逐级放大得到的模糊；不用 filter，因为 Safari 不支持 */
  function blurred(src, radius) {
    let cur = src;
    const sizes = [];
    for (let r = radius; r >= 1.5; r /= 2) {
      sizes.push([cur.width, cur.height]);
      const c = makeCanvas(cur.width / 2, cur.height / 2);
      c.getContext('2d').drawImage(cur, 0, 0, c.width, c.height);
      cur = c;
    }
    sizes.pop(); // 停在半分辨率，贴的时候再放大
    while (sizes.length) {
      const [w, h] = sizes.pop();
      const c = makeCanvas(w, h);
      c.getContext('2d').drawImage(cur, 0, 0, w, h);
      cur = c;
    }
    return cur;
  }

  const rgradient = (g, spec) => {
    const [x0, y0, x1, y1, stops] = spec;
    const grad = g.createLinearGradient(x0, y0, x1, y1);
    stops.forEach((c, i) => grad.addColorStop(Array.isArray(c) ? c[0] : i / (stops.length - 1), Array.isArray(c) ? c[1] : c));
    return grad;
  };

  /**
   * layer = { c, g, k, pad }，k 为像素/CSS 比。path(g) 用 CSS 坐标描路径。
   * o: fill 渐变、tex/texA/texScale 纹理、vol 体积厚度、light/lightA、dark/darkA、rim/rimA/rimW
   */
  function mass(layer, path, o) {
    const { c, k, pad } = layer;
    if (layer.dye) o = dye(o, layer.dye);
    // 只处理包围盒，省内存也省时间
    const [bx0, by0, bx1, by1] = o.box || [-pad, -pad, c.width / k - pad, c.height / k - pad];
    const m = Math.min(pad, 24);
    const ox = Math.max(-pad, bx0 - m);
    const oy = Math.max(-pad, by0 - m);
    const W = Math.min(c.width / k - pad, bx1 + m) - ox;
    const H = Math.min(c.height / k - pad, by1 + m) - oy;
    if (W <= 0 || H <= 0) return;
    const setup = () => {
      const q = makeCanvas(W * k, H * k);
      const g = q.getContext('2d');
      g.setTransform(k, 0, 0, k, -ox * k, -oy * k);
      return g;
    };
    const mask = setup();
    mask.fillStyle = mask.strokeStyle = '#fff';
    mask.lineCap = mask.lineJoin = 'round';
    mask.beginPath();
    path(mask);
    if (o.stroke) { mask.lineWidth = o.stroke; mask.stroke(); } else mask.fill(o.rule || 'nonzero');

    const L = setup();
    L.fillStyle = rgradient(L, o.fill);
    L.fillRect(ox, oy, W, H);
    if (o.texA) {
      const pat = L.createPattern(textures()[o.tex || 'rock'], 'repeat');
      L.save();
      L.globalCompositeOperation = 'overlay';
      L.globalAlpha = o.texA;
      const [sx, sy] = o.texScale || [1, 1];
      L.scale(sx, sy);
      L.fillStyle = pat;
      L.fillRect(ox / sx, oy / sy, W / sx, H / sy);
      if (o.texB) { // 第二层更大的起伏
        L.globalAlpha = o.texB;
        L.scale(3.1, 3.1);
        L.fillRect(ox / sx / 3.1, oy / sy / 3.1, W / sx / 3.1, H / sy / 3.1);
      }
      L.restore();
    }
    const edge = (src, dx, dy, color, a) => {
      const E = setup();
      E.fillStyle = color;
      E.fillRect(ox, oy, W, H);
      E.globalCompositeOperation = 'destination-out';
      E.drawImage(src, ox + dx, oy + dy, W, H);
      L.globalAlpha = a;
      L.drawImage(E.canvas, ox, oy, W, H);
      L.globalAlpha = 1;
    };
    if (o.vol) {
      const B = blurred(mask.canvas, o.vol * k);
      edge(B, -o.vol * 0.7, -o.vol * 0.7, o.dark || '#000', o.darkA === undefined ? 0.8 : o.darkA);
      L.globalCompositeOperation = 'screen';
      edge(B, o.vol * 0.5, o.vol * 0.5, o.light || '#7fa', o.lightA === undefined ? 0.4 : o.lightA);
      L.globalCompositeOperation = 'source-over';
    }
    if (o.rim) {
      const d = o.rimW || 1;
      edge(mask.canvas, d, d, o.rim, o.rimA || 0.5);
    }
    if (o.over) o.over(L);
    L.globalCompositeOperation = 'destination-in';
    L.drawImage(mask.canvas, ox, oy, W, H);
    layer.g.globalAlpha = o.alpha || 1;
    layer.g.drawImage(L.canvas, ox, oy, W, H);
    layer.g.globalAlpha = 1;
  }

  /** 留有 pad 边距的图层，边缘外多画一点供视差和体积计算 */
  function newLayer(w, h, k, pad) {
    const c = makeCanvas((w + pad * 2) * k, (h + pad * 2) * k);
    const g = c.getContext('2d');
    g.setTransform(k, 0, 0, k, pad * k, pad * k);
    return { c, g, k, pad, w, h };
  }
  const blit = (ctx, L, dx = 0, dy = 0) => ctx.drawImage(L.c, dx - L.pad, dy - L.pad, L.c.width / L.k, L.c.height / L.k);

  /** 把折线边缘打碎成岩石轮廓 */
  function rough(g, pts, amp, seed, step = 5, closed = true) {
    let d = seed * 53.3;
    const n = closed ? pts.length : pts.length - 1;
    for (let i = 0; i < n; i++) {
      const [x0, y0] = pts[i];
      const [x1, y1] = pts[(i + 1) % pts.length];
      const len = Math.hypot(x1 - x0, y1 - y0) || 1;
      const nx = (y1 - y0) / len;
      const ny = -(x1 - x0) / len;
      const m = Math.max(1, Math.ceil(len / step));
      for (let j = 0; j < m; j++) {
        const t = j / m;
        const off = (wobble(d / (amp * 5), seed) + wobble(d / (amp * 1.7), seed + 3) * 0.45 + wobble(d / (amp * 0.7), seed + 5) * 0.2) * amp;
        g[i + j ? 'lineTo' : 'moveTo'](x0 + (x1 - x0) * t + nx * off, y0 + (y1 - y0) * t + ny * off);
        d += len / m;
      }
    }
    if (closed) g.closePath();
  }

  /** 光滑闭合曲线（Catmull-Rom） */
  function blob(g, pts, closed = true, joined = false) {
    const n = pts.length;
    const at = (i) => (closed ? pts[(i + n) % n] : pts[clamp(i, 0, n - 1)]);
    g[joined ? 'lineTo' : 'moveTo'](pts[0][0], pts[0][1]);
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
      g.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
    }
    if (closed) g.closePath();
  }

  const boxOf = (pts, m = 10) => {
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    return [Math.min(...xs) - m, Math.min(...ys) - m, Math.max(...xs) + m, Math.max(...ys) + m];
  };

  // ---------- 天空 ----------

  /** 带光环的巨行星，逐像素算光照；返回边长 = 直径 * 2.5 的贴图 */
  function bakePlanet(R) {
    const size = Math.ceil(R * 5);
    const c = makeCanvas(size, size);
    const g = c.getContext('2d');
    const img = g.createImageData(size, size);
    const d = img.data;
    const [lx, ly, lz] = [-0.66, -0.52, 0.54];
    const tilt = -0.34;
    const [ct, st] = [Math.cos(tilt), Math.sin(tilt)];
    const squash = 0.2;
    const mid = size / 2;
    const ring = (rr) => {
      if (rr < 1.34 || rr > 2.32) return 0;
      const n = noise(rr * 26, 3, 4096, 2) * 0.55 + noise(rr * 60, 5, 4096, 3) * 0.45;
      const gap = 0.12 + 0.88 * smooth((Math.abs(rr - 1.86) - 0.015) * 28);
      return smooth((rr - 1.34) * 7) * smooth((2.32 - rr) * 4) * (0.2 + n * 0.8) * gap;
    };
    for (let py = 0, i = 0; py < size; py++) {
      for (let px = 0; px < size; px++, i += 4) {
        const x = (px - mid) / R;
        const y = (py - mid) / R;
        const u = x * ct + y * st;
        const v = -x * st + y * ct;
        const r2 = x * x + y * y;
        let cr = 0; let cg = 0; let cb = 0; let a = 0;
        if (r2 < 1.02) {
          const z = Math.sqrt(Math.max(0, 1 - r2));
          const lon = Math.atan2(u, z + 0.001);
          const warp = fbm(lon * 3 + 9, v * 5 + 9, 64, 3, 30) - 0.5;
          const band = fbm(2.5 + warp * 1.2, v * 7 + warp * 1.1 + 20, 256, 4, 33);
          const swirl = fbm(lon * 6 + 20, v * 22 + warp * 6 + 40, 256, 3, 36);
          const m = clamp((band - 0.28) * 2.1 + (swirl - 0.5) * 0.35);
          const lit = clamp(x * lx + y * ly + z * lz + 0.06);
          const dif = Math.pow(lit, 0.85);
          // 光环投在球面上的影子
          const sh = 1 - 0.55 * smooth(1 - Math.abs(v + 0.16 - u * 0.03) * 9);
          cr = mix(118, 236, m) * dif * sh;
          cg = mix(62, 194, m) * dif * sh;
          cb = mix(48, 150, m) * dif * sh;
          const fres = Math.pow(1 - z, 3);
          cr += fres * dif * 120 + 5; cg += fres * dif * 190 + 13; cb += fres * dif * 190 + 17;
          a = clamp((1 - Math.sqrt(r2)) * R + 0.5);
        }
        if (r2 > 0.9 && r2 < 1.7) { // 大气外晕，只在受光一侧；垫在球缘下面
          const rr = Math.max(1, Math.sqrt(r2));
          const side = clamp((x * lx + y * ly) / rr * 0.8 + 0.35);
          const ha = Math.pow(1 - (rr - 1) / 0.304, 4) * side * 0.42;
          const na = a + ha * (1 - a);
          if (na > 0) {
            cr = (cr * a + 120 * ha * (1 - a)) / na; cg = (cg * a + 200 * ha * (1 - a)) / na; cb = (cb * a + 196 * ha * (1 - a)) / na;
          }
          a = na;
        }
        const rr = Math.hypot(u, v / squash);
        const den = ring(rr);
        if (den > 0 && (v > 0 || r2 > 1)) {
          // 球体挡住阳光的那段环变暗
          const shade = u > 0.2 && v < 0.12 ? 1 - 0.8 * smooth((u - 0.4) * 2.4) * smooth(1.6 - rr * 0.55) : 1;
          const b = (0.55 + 0.35 * clamp(0.5 - u * 0.25)) * shade;
          const ra = den * 0.82;
          const na = ra + a * (1 - ra);
          cr = (222 * b * ra + cr * a * (1 - ra)) / na;
          cg = (202 * b * ra + cg * a * (1 - ra)) / na;
          cb = (172 * b * ra + cb * a * (1 - ra)) / na;
          a = na;
        }
        d[i] = cr; d[i + 1] = cg; d[i + 2] = cb; d[i + 3] = a * 255;
      }
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  /** look 是主题表里的一项；标题画面不传，用默认 */
  function paintSky(L, horizon, planet, look = THEMES.anchor) {
    const { g, w, h, pad } = L;
    const full = [-pad, -pad, w + pad * 2, h + pad * 2];
    g.fillStyle = rgradient(g, [0, 0, 0, horizon, look.sky]);
    g.fillRect(...full);
    // 星云
    const cloud = look.nebula.map(fogStrip);
    g.globalCompositeOperation = 'screen';
    g.save();
    g.translate(w * 0.5, horizon * 0.4);
    g.rotate(-0.38);
    g.globalAlpha = 0.34;
    g.drawImage(cloud[0], -w * 0.8, -horizon * 0.62, w * 1.6, horizon * 0.95);
    g.globalAlpha = 0.24;
    g.drawImage(cloud[1], -w * 0.7, -horizon * 0.3, w * 1.8, horizon * 0.7);
    g.restore();
    const rnd = seeded(31);
    for (let i = 0; i < 260 * look.stars; i++) {
      const x = rnd() * w;
      const y = Math.pow(rnd(), 1.4) * horizon * 0.85;
      const b = Math.pow(rnd(), 3);
      const d = 0.5 + b * 1.1;
      g.globalAlpha = 0.18 + b * 0.75;
      g.fillStyle = rnd() < 0.25 ? '#ffd9b8' : '#cfeeff';
      g.fillRect(x, y, d, d);
      if (b > 0.75) glow(g, '170,225,255', x + d / 2, y + d / 2, 5, 0.4);
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    if (planet) {
      const { x, y, r, a, kind } = planet;
      if (kind) { paintBody(L, planet); } else {
      const art = bakePlanet(Math.min(300, r * L.k));
      g.globalAlpha = a;
      g.drawImage(art, x - r * 2.5, y - r * 2.5, r * 5, r * 5);
      g.globalAlpha = 1;
      const moon = r * 0.085;
      const [mx, my] = [x - r * 1.5, y - r * 0.62];
      const mg = g.createRadialGradient(mx - moon * 0.5, my - moon * 0.5, 0, mx, my, moon);
      mg.addColorStop(0, '#cfdcd4'); mg.addColorStop(0.6, '#5c7a7a'); mg.addColorStop(1, '#0b2027');
      g.fillStyle = mg;
      g.beginPath(); g.arc(mx, my, moon, 0, TAU); g.fill();
      }
    }
    // 地平线上的霾
    g.fillStyle = rgradient(g, [0, horizon * 0.45, 0, horizon, look.haze.map((c, i) => `rgba(${c},${[0, 0.34, 0.42][i]})`)]);
    g.fillRect(-pad, horizon * 0.45, w + pad * 2, h);
  }

  /** 行星以外的天体：太阳、残月、日食、穹顶裂口漏下来的光 */
  function paintBody(L, { kind, x, y, r, a, rgb, dull }) {
    let { g } = L;
    const disc = (color) => { g.fillStyle = color; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); };
    const radial = (cx, cy, r0, r1, stops) => { const q = g.createRadialGradient(cx, cy, r0, cx, cy, r1); stops.forEach(([p, c]) => q.addColorStop(p, c)); return q; };
    g.save();
    g.globalCompositeOperation = 'screen';
    if (kind === 'shaft') {
      glow(g, rgb, x, y, r * 2.4, 0.6 * a, r * 0.9);
      for (const [dx, wide, k] of [[-0.5, 0.5, 0.3], [0.1, 0.8, 0.34], [0.7, 0.35, 0.22]]) {
        g.globalAlpha = a;
        g.fillStyle = rgradient(g, [0, 0, 0, r * 4.6, [`rgba(${rgb},${k})`, `rgba(${rgb},0)`]]);
        const [x0, x1] = [x + dx * r, x + dx * r * 3 - r * 1.2];
        g.beginPath(); g.moveTo(x0, 0); g.lineTo(x0 + wide * r, 0); g.lineTo(x1 + wide * r * 3, r * 4.6); g.lineTo(x1, r * 4.6); g.fill();
      }
      g.restore();
      return;
    }
    glow(g, rgb, x, y, r * (kind === 'moon' ? 1.9 : 4.2), a * (kind === 'eclipse' ? 0.85 : 0.5));
    if (kind === 'eclipse') glow(g, '255,240,230', x, y, r * 1.7, a);
    g.restore();
    // 天体本身先单独画好再整个淡化，不然阴影面压不下去
    const own = newLayer(r * 2 + 4, r * 2 + 4, L.k, 0);
    const back = g;
    g = own.g;
    g.translate(r + 2 - x, r + 2 - y);
    if (kind === 'sun') disc(radial(x, y, 0, r, dull ? [[0, `rgba(${rgb},.95)`], [0.8, `rgba(${rgb},.85)`], [1, `rgba(${rgb},.35)`]] : [[0.7, `rgba(${rgb},1)`], [1, `rgba(${rgb},.5)`]]));
    if (kind === 'eclipse') { disc(radial(x - r * 0.3, y - r * 0.3, 0, r * 1.2, [[0, '#0d0b10'], [1, '#020203']])); g.strokeStyle = 'rgba(255,244,236,.9)'; g.lineWidth = Math.max(1, r * 0.025); g.stroke(); }
    if (kind === 'moon') disc(`rgb(${rgb})`);
    if (kind === 'moon' || dull) { // 表面的斑
      g.save();
      g.beginPath(); g.arc(x, y, r, 0, TAU); g.clip();
      g.globalCompositeOperation = 'overlay';
      g.globalAlpha = 0.8;
      g.drawImage(textures().metal, x - r, y - r, r * 2, r * 2);
      g.restore();
    }
    if (kind === 'moon') disc(radial(x - r * 0.75, y - r * 0.65, r * 0.3, r * 1.95, [[0, 'rgba(2,8,14,0)'], [0.4, 'rgba(2,8,14,.35)'], [0.62, 'rgba(2,8,14,.93)'], [1, 'rgba(2,8,14,.98)']]));
    back.globalAlpha = a;
    back.drawImage(own.c, x - r - 2, y - r - 2, r * 2 + 4, r * 2 + 4);
    back.globalAlpha = 1;
  }

  // ---------- 地貌部件 ----------

  function ridge(L, y, amp, o) {
    const { w, pad, h } = L;
    const pts = [[-pad - 20, h + pad + 20]];
    for (let x = -pad - 20; x <= w + pad + 20; x += 4) {
      const n = fbm(x / o.wave + o.seed * 9.1, o.seed, 4096, o.steps ? 2 : 5, 11, o.sharp);
      let up = (n - 0.45) * amp * 2;
      if (o.steps) up = (Math.round(up / amp * o.steps) / o.steps) * amp + wobble(x / 9, o.seed) * amp * 0.03; // 一层层台阶
      pts.push([x, y - up - (o.slope || 0) * (x / w - 0.5)]);
    }
    pts.push([w + pad + 20, h + pad + 20]);
    mass(L, (g) => { pts.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](p[0], p[1])); g.closePath(); }, { ...o, box: [-pad, y - amp * 1.4 - Math.abs(o.slope || 0) * 0.6, w + pad, h + pad] });
  }

  /** 天然岩拱：两条粗腿托一道横梁 */
  function arch(L, x, base, W, H, seed, o) {
    const outer = [[-0.56, 0.05], [-0.5, -0.32], [-0.52, -0.6], [-0.42, -0.84], [-0.16, -0.97], [0.12, -1], [0.33, -0.86], [0.46, -0.66], [0.43, -0.34], [0.58, 0.05]];
    const inner = [[0.27, 0.06], [0.2, -0.3], [0.21, -0.52], [0.08, -0.7], [-0.1, -0.73], [-0.23, -0.58], [-0.27, -0.34], [-0.22, 0.06]];
    const map = (p) => [x + p[0] * W, base + p[1] * H];
    mass(L, (g) => { rough(g, outer.map(map), H * 0.035, seed); rough(g, inner.map(map), H * 0.025, seed + 2); },
      { ...o, rule: 'evenodd', box: boxOf(outer.map(map), H * 0.08) });
  }

  /** 菌塔：弯曲的菌柄上叠几层伞盖，伞下菌褶发光、垂着丝 */
  function fungus(L, emit, x, base, H, seed, o) {
    const rgb = o.glow || SPORE;
    const rnd = seeded(seed * 101 + 3);
    const lean = (rnd() - 0.5) * H * 0.2;
    const axis = (t) => [x + lean * t * t + Math.sin(t * 5 + seed) * H * 0.018, base - H * t];
    const thick = (t) => H * (0.075 * Math.pow(1 - t, 1.8) + 0.022 + 0.05 * Math.pow(Math.max(0, 1 - t * 7), 2));
    const l = []; const r = [];
    for (let i = 0; i <= 14; i++) {
      const t = i / 14;
      const [ax, ay] = axis(t);
      const th = thick(t) * (1 + Math.sin(t * 24 + seed) * 0.09);
      l.push([ax - th, ay]); r.unshift([ax + th, ay]);
    }
    const stalk = [[l[0][0], base + H * 0.1], ...l, ...r, [r[r.length - 1][0], base + H * 0.1]];
    mass(L, (g) => blob(g, stalk), { ...o, tex: 'flesh', texScale: [0.3, 1.1], box: boxOf(stalk) });
    const caps = [[1, 0.27], [0.74 + rnd() * 0.05, 0.17], [0.52 + rnd() * 0.06, 0.12], [0.33, 0.075]].slice(0, o.caps || 4);
    for (let i = caps.length - 1; i >= 0; i--) {
      const [t, wide] = caps[i];
      const [ax, ay] = axis(t);
      const side = i === 0 ? 0 : (i % 2 ? 0.45 : -0.45);
      const W = H * wide * (0.9 + rnd() * 0.25);
      const cx = ax + side * W;
      const D = W * (i === 0 ? 0.62 : 0.42);
      // 伞下的菌褶：先画，之后被伞盖压住上半
      const g = L.g;
      const under = [[cx - W * 0.93, ay + D * 0.06], [cx - W * 0.5, ay + D * 0.26], [ax, ay + D * 0.52], [cx + W * 0.5, ay + D * 0.26], [cx + W * 0.93, ay + D * 0.06], [cx, ay - D * 0.2]];
      mass(L, (q) => blob(q, under), { fill: [0, ay - D * 0.2, 0, ay + D * 0.5, [o.gill || '#123c3a', '#041013']], box: boxOf(under) });
      if (emit) {
        const q = emit.g;
        q.strokeStyle = `rgba(${rgb},.5)`;
        q.lineWidth = Math.max(0.5, H * 0.003);
        for (let j = -7; j <= 7; j++) {
          const u = j / 7.6;
          q.globalAlpha = 0.85 - Math.abs(u) * 0.5;
          q.beginPath();
          q.moveTo(cx + u * W * 0.9, ay + D * (0.09 + 0.1 * (1 - u * u)));
          q.quadraticCurveTo(cx + u * W * 0.55, ay + D * 0.2, mix(cx, ax, 0.8) + u * W * 0.14, ay + D * 0.4);
          q.stroke();
        }
        glow(q, rgb, cx, ay + D * 0.22, W * 1.0, 0.42, D * 0.55);
        q.globalAlpha = 1;
      }
      g.strokeStyle = o.thread || 'rgba(8,26,30,.8)';
      g.lineWidth = Math.max(0.6, H * 0.0035);
      for (let j = 0; j < 9; j++) {
        const u = (rnd() - 0.5) * 1.75;
        const len = H * (0.04 + rnd() * 0.13);
        const sx = cx + u * W;
        const sy = ay + D * 0.05;
        g.beginPath(); g.moveTo(sx, sy);
        g.quadraticCurveTo(sx + (rnd() - 0.5) * 5, sy + len * 0.6, sx + (rnd() - 0.5) * 7, sy + len);
        g.stroke();
        if (emit && rnd() < 0.5) { emit.g.globalCompositeOperation = 'lighter'; glow(emit.g, rgb, sx + (rnd() - 0.5) * 6, sy + len, H * 0.018, 0.8); emit.g.globalCompositeOperation = 'source-over'; }
      }
      // 伞盖：歪斜、一侧更高，下缘垂成长短不一的肉瓣
      const tip = (rnd() - 0.5) * 0.7;
      const skew = (rnd() - 0.5) * 0.36;
      const cap = [];
      for (let j = 0; j <= 8; j++) {
        const u = -1 + j / 4;
        const bump = Math.pow(1 - Math.pow(Math.abs(u), 2.2), 0.62) * (1 + 0.32 * Math.exp(-Math.pow((u - tip) * 3.4, 2)) - 0.1 * Math.sin(u * 6 + seed));
        cap.push([cx + u * W, ay - D * bump * 0.86 + u * skew * D]);
      }
      const lobes = 5 + Math.floor(rnd() * 3);
      for (let j = lobes * 2; j >= 0; j--) {
        const u = (j / lobes - 1) * 0.98;
        cap.push([cx + u * W, ay + u * skew * D + D * (j % 2 ? 0.22 + rnd() * 0.4 : 0.05) * (1 - u * u * 0.35)]);
      }
      mass(L, (q) => blob(q, cap), { ...o, tex: 'flesh', texScale: [0.55, 0.35], vol: Math.max(3, D * 0.34), box: boxOf(cap) });
      if (emit) {
        emit.g.globalCompositeOperation = 'lighter';
        for (let j = 0; j < 7; j++) {
          const u = (rnd() - 0.5) * 1.5;
          const v = rnd();
          glow(emit.g, rgb, cx + u * W, ay - D * (0.1 + v * 0.7 * (1 - u * u)), H * (0.008 + rnd() * 0.012), 0.5 + rnd() * 0.4);
        }
        emit.g.globalCompositeOperation = 'source-over';
        emit.g.globalAlpha = 1;
      }
    }
  }

  /** 虫巢尖塔：层层隆起的分泌物，布满透光的孔 */
  function hive(L, emit, x, base, W, H, seed, o) {
    const rnd = seeded(seed * 77 + 5);
    const l = []; const r = [];
    const lean = (rnd() - 0.4) * W * 0.5;
    const half = (t) => W * 0.5 * (Math.pow(1 - t, 0.72) * 0.9 + 0.05) * (1 + 0.13 * Math.sin(t * 21 + seed) + 0.1 * Math.sin(t * 9 + seed * 2));
    const mid = (t) => x + lean * t * t + Math.sin(t * 6 + seed) * W * 0.04;
    for (let i = 0; i <= 24; i++) {
      const t = i / 24;
      l.push([mid(t) - half(t), base - H * t]);
      r.unshift([mid(t) + half(t), base - H * t]);
    }
    const pts = [[l[0][0] - W * 0.12, base + H * 0.08], ...l, ...r, [r[r.length - 1][0] + W * 0.12, base + H * 0.08]];
    // 侧枝
    const limbs = [];
    for (let i = 0; i < 5; i++) {
      const t = 0.28 + i * 0.13 + rnd() * 0.05;
      const dir = i % 2 ? 1 : -1;
      const w0 = half(t);
      const limb = [[mid(t) + dir * w0 * 0.4, base - H * (t - 0.04)], [mid(t) + dir * (w0 + W * 0.1), base - H * (t - 0.01)], [mid(t) + dir * (w0 + W * 0.17), base - H * (t + 0.13 + rnd() * 0.08)], [mid(t) + dir * (w0 + W * 0.05), base - H * (t + 0.06)], [mid(t) + dir * w0 * 0.3, base - H * (t + 0.08)]];
      limbs.push(dir > 0 ? limb.reverse() : limb); // 绕向一致，叠在主体上才不会镂空
    }
    mass(L, (g) => { limbs.forEach((p) => blob(g, p)); blob(g, pts); }, { ...o, tex: 'flesh', texScale: [0.9, 0.5], vol: W * 0.14, box: boxOf(pts, W * 0.3) });
    for (let i = 0; i < 17; i++) {
      const t = 0.06 + rnd() * 0.76;
      const u = (rnd() - 0.5) * 1.35;
      const hx = mid(t) + u * half(t);
      const hy = base - H * t;
      const rr = W * (0.02 + rnd() * 0.034) * (1.15 - t * 0.6);
      L.g.fillStyle = emit ? 'rgba(2,5,7,.85)' : 'rgba(4,14,17,.3)';
      L.g.beginPath(); L.g.ellipse(hx, hy, rr * (1 - Math.abs(u) * 0.4), rr * 1.5, u * 0.4, 0, TAU); L.g.fill();
      if (emit) {
        const g = emit.g;
        g.globalCompositeOperation = 'lighter';
        g.globalAlpha = 0.8;
        g.fillStyle = `rgba(${EMBER},.75)`;
        g.beginPath(); g.ellipse(hx + rr * 0.12, hy + rr * 0.3, rr * 0.62 * (1 - Math.abs(u) * 0.4), rr * 0.95, u * 0.4, 0, TAU); g.fill();
        glow(g, AMBER, hx, hy + rr * 0.5, rr * 1.1, 0.8);
        glow(g, EMBER, hx, hy, rr * 4, 0.34);
        g.globalAlpha = 1;
        g.globalCompositeOperation = 'source-over';
      }
    }
  }

  /** 光脉、血管：越走越细的随机折线 */
  function vein(g, rgb, x, y, dir, n, step, width, alpha, rnd) {
    g.lineCap = 'round';
    g.strokeStyle = `rgb(${rgb})`;
    for (let j = 0; j < n; j++) {
      dir += (rnd() - 0.5) * 0.9;
      const [nx, ny] = [x + Math.cos(dir) * step, y + Math.sin(dir) * step];
      const f = 1 - j / n;
      g.globalAlpha = f * alpha;
      g.lineWidth = Math.max(0.5, width * f);
      g.beginPath(); g.moveTo(x, y); g.lineTo(nx, ny); g.stroke();
      [x, y] = [nx, ny];
    }
    g.globalAlpha = 1;
  }

  /** 一块石头；square 是切割出来的方料 */
  function rock(L, x, base, R, seed, o, square) {
    const pts = square
      ? [[-1, 0.2], [-1, -0.9 - hash(seed) * 0.3], [0.9 + hash(seed + 1) * 0.4, -0.9 - hash(seed) * 0.3], [0.9 + hash(seed + 1) * 0.4, 0.2]].map(([a, b]) => [x + a * R, base + b * R])
      : Array.from({ length: 8 }, (_, i) => { const a = (i / 8) * TAU; const q = R * (0.8 + hash(seed + i * 1.7) * 0.45); return [x + Math.cos(a) * q * 1.25, base - R * 0.35 + Math.sin(a) * q * 0.8]; });
    mass(L, (g) => rough(g, pts, R * (square ? 0.03 : 0.07), seed, 4), { ...o, vol: R * 0.22, box: boxOf(pts, R * 0.3) });
  }

  /** 巨石柱：略微上收，断口斜着，正面竖排三只发光的眼 */
  function pillar(L, emit, x, base, W, H, seed, rgb, o) {
    const lean = (hash(seed) - 0.5) * W * 0.5;
    const cut = (hash(seed + 1) - 0.5) * W * 0.7;
    const pts = [[x - W * 0.62, base + 10], [x - W * 0.5, base - H * 0.12], [x - W * 0.42 + lean, base - H + cut], [x - W * 0.05 + lean, base - H - W * 0.12], [x + W * 0.36 + lean, base - H - cut], [x + W * 0.47, base - H * 0.14], [x + W * 0.6, base + 10]];
    mass(L, (g) => rough(g, pts, W * 0.045, seed, 5), { ...o, vol: W * 0.2, texScale: [0.5, 1.5], box: boxOf(pts, W * 0.2) });
    const g = L.g;
    for (let i = 0; i < 4; i++) { // 环柱的刻槽
      const y = base - H * (0.14 + i * 0.07);
      g.fillStyle = 'rgba(0,0,0,.35)';
      g.fillRect(x - W * 0.44, y, W * 0.86, Math.max(1, W * 0.035));
    }
    for (let i = 0; i < 3; i++) {
      const [ex, ey, r] = [x + lean * (0.55 + i * 0.12) - W * 0.03, base - H * (0.56 + i * 0.125), W * (0.17 + i * 0.012)];
      g.fillStyle = 'rgba(0,0,0,.7)';
      g.beginPath(); g.ellipse(ex, ey, r * 1.25, r * 0.8, 0, 0, TAU); g.fill();
      g.fillStyle = `rgba(${rgb},.4)`;
      g.beginPath(); g.ellipse(ex, ey, r * 0.85, r * 0.5, 0, 0, TAU); g.fill();
      if (!emit) continue;
      emit.g.globalCompositeOperation = 'lighter';
      glow(emit.g, rgb, ex, ey, r * 2.6, 0.42);
      glow(emit.g, '255,200,196', ex, ey, r * 0.7, 0.7, r * 0.42);
      emit.g.globalCompositeOperation = 'source-over';
      emit.g.globalAlpha = 1;
    }
  }

  /** 悬空的气囊：上圆下收，带棱，垂着长丝。自己一张贴图，画的时候慢慢浮动 */
  function bakeFloat([cx, cy, size, seed], s, k) {
    const { groundY: H, look: { cool, spore } } = B;
    const R = H * size;
    const L = newLayer(R * 3, R * 5.4, Math.min(k, 1.5), 2);
    L.dye = cool;
    const [x, y] = [R * 1.5, R * 1.3];
    const { g } = L;
    g.strokeStyle = shade('#2a5a60', cool);
    for (let i = 0; i < 9; i++) {
      const u = i / 4 - 1;
      const len = R * (1.3 + hash(seed + i) * 1.8);
      g.globalAlpha = 0.7;
      g.lineWidth = Math.max(0.6, R * 0.03 * (1.4 - Math.abs(u)));
      g.beginPath(); g.moveTo(x + u * R * 0.35, y + R * 0.8);
      g.bezierCurveTo(x + u * R * 0.7, y + R + len * 0.3, x + u * R * 0.2 + (hash(seed + i * 3) - 0.5) * R * 0.6, y + R + len * 0.6, x + u * R * 0.55, y + R * 0.8 + len);
      g.stroke();
    }
    g.globalAlpha = 1;
    const pts = [[0, -1], [0.62, -0.86], [0.98, -0.34], [0.86, 0.3], [0.42, 0.84], [0, 1], [-0.42, 0.84], [-0.86, 0.3], [-0.98, -0.34], [-0.62, -0.86]].map(([a, b], i) => [x + a * R * (1 + (hash(seed + i * 5) - 0.5) * 0.1), y + b * R]);
    mass(L, (q) => blob(q, pts), {
      fill: [0, y - R, 0, y + R, ['#4d8a8c', '#28575c', '#133238']], tex: 'flesh', texScale: [0.4, 0.6], texA: 0.45, vol: R * 0.34, light: '#c8f0e8', lightA: 0.55, darkA: 0.75, rim: '#e0fff4', rimA: 0.6, box: boxOf(pts),
      over: (q) => {
        q.strokeStyle = 'rgba(0,10,20,.35)';
        q.lineWidth = Math.max(0.8, R * 0.035);
        for (const u of [-0.62, -0.24, 0.2, 0.6]) { q.beginPath(); q.moveTo(x + u * R * 0.3, y - R); q.bezierCurveTo(x + u * R * 1.6, y - R * 0.4, x + u * R * 1.3, y + R * 0.4, x + u * R * 0.3, y + R); q.stroke(); }
      },
    });
    g.globalCompositeOperation = 'lighter';
    glow(g, spore, x, y + R * 0.4, R * 1.15, 0.85, R * 0.85);
    glow(g, '230,250,255', x - R * 0.05, y + R * 0.6, R * 0.55, 0.6);
    const px = B.fieldX + (cx * B.cols * s) / 14;
    return { draw: (ctx, t) => blit(ctx, L, px - x + Math.sin(t * 0.11 + seed) * R * 0.35, H * cy - y + Math.sin(t * 0.37 + seed * 2) * R * 0.16) };
  }

  /** 地上的水洼：贴着地面的一条亮边，底下透光 */
  function pools(L, emit, { rgb, water, n }, x0, x1, G, s) {
    const rnd = seeded(61);
    for (let i = 0; i < n; i++) {
      const x = mix(x0, x1, (i + 0.2 + rnd() * 0.5) / n);
      const W = s * (0.35 + rnd() * 0.45);
      const y = G + s * (0.1 + rnd() * 0.22);
      L.g.fillStyle = rgradient(L.g, [0, y - s * 0.08, 0, y + s * 0.08, water]);
      L.g.beginPath(); L.g.ellipse(x, y, W, s * 0.075, 0, 0, TAU); L.g.fill();
      L.g.strokeStyle = `rgba(${rgb},.55)`;
      L.g.lineWidth = 1;
      L.g.beginPath(); L.g.ellipse(x, y, W, s * 0.075, 0, Math.PI, TAU); L.g.stroke();
      glow(emit.g, rgb, x, y, W * 1.3, 0.55, s * 0.24);
    }
    emit.g.globalAlpha = 1;
  }

  /*
   * 主题表里 far、near 用到的部件。参数里的位置和大小：x 是第几列，其余是天空高度的几成。
   * 最后的 o 可以盖掉材质；far 表示放在远景里要淡一些、不发光
   */
  const PARTS = {
    ridge(L, { H, mat, haze }, y, amp, seed, wave, o = {}) {
      const base = mat.gill // 中景的材质才有菌褶
        ? { fill: haze(0.8, '#0b2327', '#08191c'), texA: 0.6, vol: 5, light: '#7fb8ac', lightA: 0.35, darkA: 0.6, rim: '#8cc4b5', rimA: 0.35 }
        : { fill: haze(y - 0.19, '#1b4348', '#3a6c68'), texA: 0.35, vol: 5, light: '#8fc7bd', lightA: 0.3, darkA: 0.25 };
      if (o.near) Object.assign(base, { fill: haze(y - 0.19, '#153439', '#28504e'), rim: '#b0dccb', rimA: 0.25 });
      ridge(L, H * y, H * amp, { ...base, seed, wave, sharp: !o.steps, ...o, slope: (o.slope || 0) * H });
    },
    arch(L, { H, at, mat, haze }, x, W, HH, seed, o) {
      arch(L, at(x), H * 0.96, H * W, H * HH, seed, { ...mat, fill: haze(0.35, '#15353b', '#33605d'), vol: 9, darkA: 0.45, rimA: 0.35, ...o });
    },
    hive(L, { H, at, mat, flora }, x, W, HH, seed, o) {
      hive(L, mat.gill ? flora : null, at(x), H, H * W, H * HH, seed, { ...mat, ...o });
    },
    fungus(L, { H, at, mat, haze, flora, spores }, x, HH, seed, caps, o = {}) {
      const m = o.far ? { ...mat, fill: haze(0.2, '#1a3f44', '#3a6663'), gill: '#1c4a4a', rimA: 0.2 } : mat;
      fungus(L, o.far ? null : caps ? spores : flora, at(x), H * 1.02, H * HH, seed, { ...m, ...o, caps });
    },
    rocks(L, { H, at, mat }, x, y, R, seed, o) {
      for (const [dx, k, i] of [[1.1, 0.55, 1], [-1.2, 0.6, 2], [0, 1, 3], [-0.6, 0.38, 4], [0.7, 0.32, 5]]) rock(L, at(x) + dx * H * R, H * y + (i > 3 ? H * R * 0.22 : 0), H * R * k, seed * 9 + i, { ...mat, ...o });
    },
    blocks(L, { H, at, mat }, x, y, R, seed) {
      const r = H * R * 0.5;
      for (const [dx, up, i] of [[-1.9, 0, 1], [0.35, 0, 2], [-0.7, 1.12, 3]]) rock(L, at(x) + dx * r, H * y - up * r, r, seed * 7 + i, mat, true);
    },
    pillar(L, { H, at, mat, haze, flora, look: { spore } }, x, W, HH, seed, o = {}) {
      pillar(L, o.far ? null : flora, at(x), H * 1.01, H * W, H * HH, seed, spore, o.far ? { ...mat, fill: haze(0.2, '#1b3a40', '#3c6260') } : mat);
    },
    /** 穹顶：从上往下压的岩层，挂着石笋 */
    ceiling(L, { H, mat, haze }, y, amp, seed, o) {
      const { w, pad } = L;
      const pts = [[-pad - 20, -pad - 20]];
      for (let x = -pad - 20; x <= w + pad + 20; x += 4) {
        const tooth = Math.pow(Math.max(0, noise(x / (H * 0.05), seed, 4096, 21) - 0.55) / 0.45, 1.8);
        pts.push([x, H * (y + amp * (fbm(x / (H * 0.5) + seed * 3, seed, 4096, 3, 13) - 0.35 + tooth * 0.55))]);
      }
      pts.push([w + pad + 20, -pad - 20]);
      mass(L, (g) => { pts.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](p[0], p[1])); g.closePath(); }, { ...mat, fill: [0, 0, 0, H * (y + amp), mat.gill ? ['#050f12', '#12282c'] : ['#0b2126', '#25484a']], vol: 9, ...o, box: [-pad, -pad, w + pad, H * (y + amp)] });
    },
    /** 穹顶上的巢孔，一簇簇透光 */
    nests(L, { H, s, at, flora, look: { spore } }, seed) {
      const rnd = seeded(seed * 31);
      const e = flora.g;
      e.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 26; i++) {
        const c = i % 5;
        const [x, y] = [at(1 + c * 2.7) + (rnd() - 0.5) * s * 1.7, H * (0.08 + rnd() * 0.18)];
        const r = s * (0.05 + rnd() * 0.09);
        L.g.fillStyle = 'rgba(0,0,0,.7)';
        L.g.beginPath(); L.g.ellipse(x, y, r, r * 1.4, 0, 0, TAU); L.g.fill();
        glow(e, spore, x, y + r * 0.3, r * 3.4, 0.7);
        glow(e, '255,240,255', x, y + r * 0.4, r * 0.8, 0.9);
      }
      e.globalCompositeOperation = 'source-over';
      e.globalAlpha = 1;
    },
    /** 垂下来的藤 */
    vines(L, { H, at, look }, y, n) {
      const rnd = seeded(77);
      const { g } = L;
      g.strokeStyle = shade('#0d2b2c', look.cool);
      for (let i = 0; i < n * 4; i++) {
        const x = at(-0.5 + rnd() * 15);
        const len = H * y * (0.2 + rnd() * rnd() * 0.8);
        g.lineWidth = 0.7 + rnd() * 1.1;
        g.beginPath(); g.moveTo(x, -20); g.quadraticCurveTo(x + (rnd() - 0.5) * 30, len * 0.5, x + (rnd() - 0.5) * 16, len); g.stroke();
      }
    },
    /** 一丛细长的草，梢头发光 */
    reeds(L, { H, s, at, look, spores }, x, HH, seed) {
      const rnd = seeded(seed * 17);
      const { g } = L;
      const e = spores.g;
      g.lineCap = 'round';
      for (let i = 0; i < 22; i++) {
        const x0 = at(x) + (rnd() - 0.5) * s * 2.4;
        const len = H * HH * (0.4 + rnd() * 0.6);
        const bend = (rnd() - 0.4) * len * 0.5;
        g.strokeStyle = shade(i % 3 ? '#123236' : '#2a5c5a', look.cool);
        g.lineWidth = 1 + rnd() * 2;
        g.beginPath(); g.moveTo(x0, H * 1.02); g.quadraticCurveTo(x0, H - len * 0.7, x0 + bend, H - len); g.stroke();
        if (i % 3) continue;
        e.globalCompositeOperation = 'lighter';
        glow(e, look.spore, x0 + bend, H - len, s * 0.13, 0.9);
        e.globalCompositeOperation = 'source-over';
        e.globalAlpha = 1;
      }
    },
    /** 肉拱：一圈隆起的肉棱，拱上布满血管 */
    hall(L, { H, s, at, mat, haze, flora, look }, x, W, HH, seed, o = {}) {
      const [cx, base] = [at(x), H * 1.02];
      const ring = (k, wob) => Array.from({ length: 19 }, (_, i) => {
        const a = Math.PI + (i / 18) * Math.PI;
        const j = 1 + (hash(i * 2.3 + seed) - 0.5) * wob;
        return [cx + Math.cos(a) * H * W * 0.5 * k * j, base + Math.sign(Math.sin(a)) * Math.pow(Math.abs(Math.sin(a)), 0.6) * H * HH * k * j];
      });
      const [out, inn] = [ring(1.13, 0.05), ring(0.92, 0.09)];
      const tone = mat.gill ? ['#0c2529', '#1c4544'] : o.near === 0 ? ['#2c5a5c', '#4a7c76'] : ['#1a3f44', '#386663'];
      // 拱外面全填实，像在通道里往外看
      mass(L, (g) => { g.rect(-40, -40, L.w + 80, H * 1.1 + 40); blob(g, inn, true); }, { ...mat, fill: haze(0, ...tone), rule: 'evenodd', tex: 'flesh', texScale: [1.1, 0.8], vol: H * 0.045, light: '#a8d8cb', lightA: 0.3, rim: '#d5f0e2', rimA: 0.4, box: [-40, -40, L.w + 40, H * 1.1] });
      mass(L, (g) => { blob(g, out, false); blob(g, [...inn].reverse(), false, true); g.closePath(); }, { ...mat, fill: haze(0, ...tone.map((c) => shade(c, { l: 1.5 }))), tex: 'flesh', texScale: [0.5, 0.5], vol: H * 0.03, light: '#d8f5ea', lightA: 0.4, box: boxOf(out, 12) });
      const rnd = seeded(seed * 13);
      const e = mat.gill ? flora.g : L.g;
      for (let i = 0; i < 16; i++) {
        const [px, py] = out[1 + Math.floor(rnd() * 17)];
        vein(e, look.ember, px, py, Math.atan2(py - base + H * 0.2, px - cx) + (rnd() - 0.5), 8 + Math.floor(rnd() * 8), s * 0.2, s * 0.05, mat.gill ? 0.5 : 0.3, rnd);
      }
    },
    /** 天花板和地面之间拉着的筋 */
    strands(L, { H, at, mat }, n) {
      for (let i = 0; i < n; i++) {
        const [x0, x1] = [at(0.6 + (i / n) * 13.2), at(0.2 + (i / n) * 13.2 + hash(i + 3) * 2)];
        const pts = [[x0, -30], [mix(x0, x1, 0.4) + (hash(i) - 0.5) * 20, H * 0.12], [mix(x0, x1, 0.6), H * (0.2 + hash(i + 8) * 0.14)]];
        mass(L, (g) => blob(g, pts, false), { ...mat, stroke: H * (0.012 + hash(i + 5) * 0.014), tex: 'flesh', vol: 2, box: boxOf(pts, 16) });
      }
    },
    /** 悬在正中的核心：一颗布满血管的肉球，几根粗筋吊着，光跟着心跳起伏 */
    core(L, { H, s, at, mat, flora, look }, x, y, R, seed) {
      const [cx, cy, r] = [at(x), H * y, H * R];
      for (let i = 0; i < 9; i++) {
        const a = -2.95 + (i / 8) * 2.76; // 都往上和两边拉，底下空着
        const end = [cx + Math.cos(a) * r * 3.4, cy + Math.sin(a) * r * 3];
        const bend = [cx + Math.cos(a + 0.16) * r * 1.8, cy + Math.sin(a + 0.16) * r * 1.6];
        const pts = [[cx + Math.cos(a) * r * 0.7, cy + Math.sin(a) * r * 0.7], bend, end];
        mass(L, (g) => blob(g, pts, false), { ...mat, stroke: r * (0.12 + hash(i + seed) * 0.12), tex: 'flesh', vol: r * 0.06, fill: [0, 0, 0, H, ['#2c5a5c', '#234a4a']], box: boxOf(pts, r * 0.3) });
      }
      const pts = Array.from({ length: 14 }, (_, i) => { const a = (i / 14) * TAU; const q = r * (0.93 + hash(i * 1.9 + seed) * 0.16); return [cx + Math.cos(a) * q * 0.94, cy + Math.sin(a) * q * 1.06]; });
      mass(L, (g) => blob(g, pts), { ...mat, tex: 'flesh', texScale: [0.7, 0.7], texA: 0.8, fill: [0, cy - r, 0, cy + r, ['#4d8a86', '#3a6c68', '#1c4042']], vol: r * 0.4, light: '#d8f5ea', lightA: 0.45, darkA: 0.85, rim: '#e8fff4', rimA: 0.5, box: boxOf(pts) });
      const e = flora.g;
      const rnd = seeded(seed * 7);
      e.globalCompositeOperation = 'lighter';
      glow(e, look.ember, cx, cy, r * 2.6, 0.55);
      glow(e, look.ember, cx, cy + r * 0.1, r * 1.05, 0.75);
      glow(e, look.spore, cx + r * 0.05, cy + r * 0.12, r * 0.6, 0.9);
      for (let i = 0; i < 15; i++) {
        const a = rnd() * TAU;
        vein(e, look.ember, cx + Math.cos(a) * r * 0.25, cy + Math.sin(a) * r * 0.25, a, 9, r * 0.085, s * 0.07, 0.7, rnd);
      }
      e.globalCompositeOperation = 'source-over';
    },
  };

  // ---------- 战场 ----------

  let B = null; // 战场的全部预渲染
  let PUFF = null; // 基地冒的烟
  function puff() {
    if (!PUFF) {
      const smoke = makeCanvas(64, 64);
      const g = smoke.getContext('2d');
      for (const [x, y, d] of [[-6, 4, 60], [10, 8, 56], [2, -8, 64], [14, -4, 50], [0, 14, 50], [4, 4, 56]]) g.drawImage(glowSprite('255,255,255'), x, y, d, d);
      g.globalCompositeOperation = 'source-in';
      g.fillStyle = rgradient(g, [0, 0, 64, 64, ['#b4b6ae', '#6f7675', '#2b3335']]);
      g.fillRect(0, 0, 64, 64);
      g.globalCompositeOperation = 'source-atop';
      g.globalAlpha = 0.22;
      g.drawImage(textures().cloud, 60, 60, 120, 120, 0, 0, 64, 64);
      PUFF = smoke;
    }
    return PUFF;
  }

  let look = THEMES.anchor;
  /** 换关时叫一次。背景只在真的换了关时重画；没有自己主题的 id 用默认 */
  function setStage(id) {
    look = THEMES[id] || THEMES.anchor;
    if (B) build(B.opt);
  }

  let FORT = null; // 基地贴图，和关卡无关，换关时不重画
  function build(opt) {
    const key = JSON.stringify(opt);
    if (B && B.key === key && B.look === look) return;
    const { w, h, dpr, s, fieldX, fieldTop, groundY, cols, rows } = opt;
    const k = Math.min(dpr, 2, 2200 / w); // 限制图层像素量，桌面高分屏不至于吃太多内存
    const right = fieldX + cols * s;
    const H = groundY;
    B = { ...opt, opt, look, key, right };
    const at = (c) => fieldX + (c * cols * s) / 14; // 主题表里的横坐标按 14 列写

    // 远层：天空、行星、远山拱
    const far = newLayer(w, h, Math.min(k, 1.5), 24);
    far.dye = look.cool;
    const body = look.body;
    paintSky(far, H, body && { ...body, x: at(body.x), y: H * body.y, r: H * body.r }, look);
    const flora = newLayer(w, h, 1, 0);
    const spores = newLayer(w, h, 1, 0);
    const env = { H, s, at, flora, spores, look };
    const haze = (y0, a, b) => [0, H * y0, 0, H, [a, b]];
    const dim = { texA: 0.5, texB: 0.3, light: '#a8d8cb', lightA: 0.32, darkA: 0.42, rim: '#c5e2d2', rimA: 0.3, fill: haze(0.4, '#163439', '#335a57') };
    for (const [name, ...args] of look.far) PARTS[name](far, { ...env, mat: dim, haze }, ...args);

    // 中近层
    const near = newLayer(w, h, k, 24);
    near.dye = look.cool;
    const mid = { fill: [0, H * 0.2, 0, H, ['#0e2a30', '#0b2328', '#1a403f']], texA: 0.55, light: '#7fb8ac', lightA: 0.4, darkA: 0.7, vol: 6, rim: '#a5d9c9', rimA: 0.45, thread: shade('rgba(14,42,46,.9)', look.cool), gill: '#17514a', glow: look.spore };
    for (const [name, ...args] of look.near) PARTS[name](near, { ...env, mat: mid, haze }, ...args);

    // 左侧裂谷岩壁，只在基地后面露一点
    const wall = [[-60, -40], [fieldX - s * 1.0, -40], [fieldX - s * 1.35, H * 0.14], [fieldX - s * 0.5, H * 0.34], [fieldX - s * 0.75, H * 0.62], [fieldX + s * 0.1, H * 0.86], [fieldX + s * 0.4, H + 20], [-60, H + 20]];
    const rock = { fill: [0, 0, 0, H, ['#061217', '#0c2226', '#0a1a1d']], texA: 0.75, texB: 0.5, texScale: [0.6, 1.2], vol: 14, light: '#5f938c', lightA: 0.3, darkA: 0.85, rim: '#86bdb0', rimA: 0.12 };
    mass(near, (g) => rough(g, wall, s * 0.24, 4), rock);

    near.dye = look.hot;
    bakeMaw(near, right, s, H, w);
    near.dye = look.cool;
    bakeGround(near, opt, right, flora);

    // 场地：压暗、列带、格点
    const g = near.g;
    const dark = makeCanvas(64, 64);
    const q = dark.getContext('2d');
    q.fillStyle = '#000';
    q.fillRect(14, 16, 36, 48);
    const soft = blurred(blurred(dark, 5), 4);
    g.save();
    g.beginPath(); g.rect(-30, -30, w + 60, H + 30); g.clip();
    g.globalAlpha = look.dim || 0.66;
    const [fw, fh] = [cols * s, H - fieldTop];
    g.drawImage(soft, fieldX - fw * 0.36, fieldTop - fh * 0.42, fw * 1.72, fh * 1.9);
    g.globalAlpha = 1;
    for (let c = 0; c < cols; c += 2) {
      g.fillStyle = rgradient(g, [0, fieldTop, 0, H, ['rgba(150,220,225,0)', 'rgba(150,220,225,.035)', 'rgba(150,220,225,.075)']]);
      g.fillRect(fieldX + c * s, fieldTop, s, fh);
    }
    g.fillStyle = rgradient(g, [0, fieldTop, 0, H, ['rgba(150,225,230,.05)', 'rgba(150,225,230,.17)']]);
    for (let c = 0; c <= cols; c++) g.fillRect(Math.round((fieldX + c * s) * k) / k, fieldTop, 1 / k, fh);
    g.fillStyle = 'rgba(150,225,230,.05)';
    for (let r = 0; r < rows; r++) g.fillRect(fieldX, Math.round((fieldTop + r * s) * k) / k, fw, 1 / k);
    g.fillStyle = 'rgba(170,235,240,.3)';
    const arm = Math.max(1.5, s * 0.06);
    for (let c = 0; c <= cols; c++) {
      for (let r = 0; r < rows; r++) {
        const [x, y] = [fieldX + c * s, fieldTop + r * s];
        g.fillRect(x - arm, y - 0.5 / k, arm * 2, 1 / k);
        g.fillRect(x - 0.5 / k, y - arm, 1 / k, arm * 2);
      }
    }
    g.restore();
    // 四周压角
    const vg = g.createLinearGradient(0, 0, 0, H * 0.3);
    vg.addColorStop(0, 'rgba(1,4,7,.6)'); vg.addColorStop(1, 'rgba(1,4,7,0)');
    g.fillStyle = vg;
    g.fillRect(-24, -24, w + 48, H * 0.3 + 24);

    B.far = far; B.near = near; B.flora = flora; B.spores = spores;
    const fort = [s, Math.min(dpr, 2.5), Math.max(4.4, fieldX / s + 0.3), false];
    if (!FORT || FORT.key !== fort.join()) FORT = { key: fort.join(), art: bakeBase(...fort) };
    B.base = FORT.art;
    B.floats = look.floats.map((f) => bakeFloat(f, s, k));
    const rnd = seeded(90);
    B.motes = Array.from({ length: look.motes.n }, () => ({ x: rnd(), y: rnd(), v: 0.4 + rnd(), p: rnd() * TAU, r: 0.6 + rnd() * 1.2, warm: rnd() < 0.3 }));
  }

  /** 右侧巢穴：岩壁塌开一个洞，肉从里面漫出来。洞里越深越黑，怪是从黑处走出来的；岩壁上的蛀孔给飞的用 */
  function bakeMaw(L, right, s, H, w) {
    const { ember, amber, gape = 1, nest } = look;
    const { seed, fangs, eggs, webs, holes } = nest;
    const tall = Math.min(3.2 * gape, (H / s) * 0.52); // 洞多高，单位格
    const P = (x, y) => [right + x * s, H - y * s];
    const RIM = [[-0.42, -0.2], [-0.4, 0.2], [-0.24, 0.46], [-0.16, 0.7], [0.14, 0.93], [0.72, 0.96], [1.34, 1.02], [1.96, 0.86], [2.3, 0.52], [2.46, 0.16], [2.5, -0.2]];
    /** 洞口的轮廓，按 k 往深处缩；wob 是边缘多毛糙 */
    const open = (k, wob = 0.1, n = 0) => RIM.map(([x, y], q) => {
      const j = 1 + (hash(q * 3.7 + seed * 11 + n) - 0.5) * wob * 2;
      return P(1.5 + (x - 1.5) * k * j, 0.5 + (y * tall - 0.5) * k * j);
    });
    const shell = [[w + 60, -40], [right + s * 1.0, -40], [right + s * 0.45, H * 0.1], [right + s * 0.62, H * 0.24], [right + s * 0.05, H * 0.4], [right - s * 0.1, H * 0.62], [right - s * 0.62, H * 0.86], [right - s * 1.5, H + 20], [w + 60, H + 20]];
    L.dye = look.cool; // 岩壁跟着地貌走，肉的颜色才是巢的
    mass(L, (q) => rough(q, shell, s * 0.26, 11 + seed), { fill: [0, 0, 0, H, ['#0a1b1f', '#101f20', '#1a1715']], texA: 0.95, texB: 0.7, texScale: [0.6, 0.9], vol: 13, light: '#6d9a90', lightA: 0.34, darkA: 0.9, rim: '#8fbfb0', rimA: 0.38 });
    L.dye = look.hot;
    const g = L.g;
    const hot = (c) => shade(c, look.hot);
    const E = newLayer(w - (right - s * 2.6) + 4, H + s, 1, 0); // 发光的部分，跟着呼吸明暗
    const gx0 = right - s * 2.6;
    const e = E.g;
    e.translate(-gx0, 0);
    e.globalCompositeOperation = 'lighter';
    const FLESH = { tex: 'flesh', texA: 0.95, texB: 0.6, light: '#c98a72', lightA: 0.24, dark: '#050101', darkA: 0.95, rim: '#d9a48c', rimA: 0.16 };
    const line = (pts, th, o) => mass(L, (q) => { // 两头细中间粗的一条；root 是一头粗，越远越细
      const n = pts.length - 1;
      const side = (d) => pts.map(([x, y], q2) => {
        const [a, b] = [pts[Math.max(0, q2 - 1)], pts[Math.min(n, q2 + 1)]];
        const m = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const half = th * (o.root ? 1.25 - 1.1 * (q2 / n) : 0.12 + 0.88 * Math.sin(Math.PI * Math.min(0.96, 0.14 + (q2 / n) * 0.86))) * d;
        return [x - ((b[1] - a[1]) / m) * half, y + ((b[0] - a[0]) / m) * half];
      });
      blob(q, side(1), false); blob(q, side(-1).reverse(), false, true); q.closePath();
    }, { ...FLESH, texScale: [0.3, 0.3], vol: Math.max(1.5, th * 0.8), box: boxOf(pts, th + 4), ...o });

    // 漫到岩壁上的肉：先一层摊开的，再是一根根绷着的筋
    const curve = (pts) => pts.slice(0, -1).flatMap((b, q) => { // 折线插密，免得边上出直角
      const [a, c, d] = [pts[Math.max(0, q - 1)], pts[q + 1], pts[Math.min(pts.length - 1, q + 2)]];
      return [0, 0.25, 0.5, 0.75].map((u) => [0, 1].map((n) => 0.5 * (2 * b[n] + (c[n] - a[n]) * u + (2 * a[n] - 5 * b[n] + 4 * c[n] - d[n]) * u * u + (3 * b[n] - a[n] - 3 * c[n] + d[n]) * u * u * u)));
    });
    const skirt = curve(open(1.36, 0.16, 3));
    mass(L, (q) => rough(q, skirt, s * 0.12, 5 + seed, 4), { ...FLESH, fill: [right - s, 0, right + s * 1.6, 0, ['#150f0f', '#24130f', '#341a14']], texScale: [0.42, 0.42], vol: s * 0.2, box: boxOf(skirt, s * 0.3) });
    const rim = open(0.98, 0.1);
    g.save();
    g.beginPath(); blob(g, open(1.33, 0.16, 3)); rough(g, shell, s * 0.26, 11 + seed); g.clip();
    for (let i = 0; i < 28; i++) {
      const u = 0.9 + (((i * 5) % 28) / 27) * 8;
      const q = Math.floor(u);
      const f = u - q;
      const [x, y] = [mix(rim[q][0], rim[q + 1][0], f), mix(rim[q][1], rim[q + 1][1], f)];
      const [vx, vy] = P(1.3, 0.5);
      const m = Math.hypot(x - vx, y - vy) || 1;
      let a = Math.atan2(y - vy, x - vx) + (hash(i * 7 + seed) - 0.5) * 0.7;
      const step = s * (0.16 + hash(i * 5 + seed) * 0.22);
      const down = 0.1 + hash(i * 3 + seed) * 0.24; // 坠得多厉害
      const pts = [[x, y]];
      for (let k = 0; k < 6; k++) {
        const [px, py] = pts[k];
        if (py > H - s * 0.02) break;
        a += Math.sin(Math.PI / 2 - a) * down + (hash(i * 11 + k) - 0.5) * 0.35;
        pts.push([px + Math.cos(a) * step, Math.min(H, py + Math.sin(a) * step)]);
      }
      if (pts.length > 2) line(pts, s * (0.03 + hash(i + seed * 3) * 0.055), { root: true, fill: [x, y, ...pts[pts.length - 1], ['#7a4431', '#3d1f17', '#160e0d']] });
    }
    g.restore();

    // 洞：越往里越黑，几圈筋肉只看得见朝外的那一面
    const hollow = (k, n) => { g.beginPath(); blob(g, open(k, 0.09, n)); };
    const [vx, vy] = P(1.55, 0.7);
    const pit = g.createRadialGradient(vx, vy, 0, vx, vy, s * 2.6);
    [[0, '#010000'], [0.42, '#060202'], [0.72, '#160806'], [1, '#2c120c']].forEach(([k, c]) => pit.addColorStop(k, hot(c)));
    g.fillStyle = pit;
    hollow(1, 0); g.fill();
    [[0.9, '#5a2c1f', '#1f0e0a'], [0.7, '#381a12', '#120806'], [0.5, '#1d0d09', '#080303']].forEach(([k, a, b], i) => {
      const [out, inn] = [open(k, 0.12, i + 5), open(k * 0.84, 0.16, i + 9)];
      mass(L, (q) => { blob(q, out); blob(q, inn); }, { ...FLESH, rule: 'evenodd', fill: [right - s * 0.4, 0, right + s * 2, 0, [a, b, '#050202']], texScale: [0.3, 0.3], vol: Math.max(2, s * 0.09 * k), lightA: 0.3 * k, rimA: 0.14 * k, box: boxOf(out) });
      g.fillStyle = `rgba(2,0,0,${0.5 + i * 0.12})`;
      g.beginPath(); blob(g, inn); g.fill();
    });
    const lip = open(1, 0.09);
    for (const [from, to, k, th, n] of [[4.6, 9.4, 1.1, 0.15, 2], [0.2, 3.6, 1.12, 0.2, 7], [2.7, 6.4, 1.1, 0.17, 4], [0, 2.3, 1.02, 0.14, 9], [5.7, 8.3, 1.02, 0.1, 6], [2, 4.9, 1.01, 0.11, 8]]) {
      const path = open(k, 0.13, n);
      const pts = [];
      for (let q = 0; q <= 7; q++) {
        const u = from + ((to - from) * q) / 7;
        const [a, b] = [path[Math.floor(u)], path[Math.min(path.length - 1, Math.floor(u) + 1)]];
        pts.push([mix(a[0], b[0], u % 1) + (hash(q * 3 + n * 7 + seed) - 0.5) * s * 0.1, mix(a[1], b[1], u % 1) + (hash(q * 5 + n * 3 + seed) - 0.5) * s * 0.1]);
      }
      line(pts, s * th * (0.8 + hash(n + seed) * 0.5), { fill: [right - s * 0.6, H - tall * s, right + s * 1.6, H, ['#70402e', '#45241a', '#1d100d']], texScale: [0.24, 0.24], lightA: 0.36 });
    }
    e.save(); e.beginPath(); blob(e, lip); e.clip(); // 深处透出来一点光，压得很低
    glow(e, ember, ...P(1.3, 0.05), s * 1.9, 0.62, s * 0.75);
    glow(e, amber, ...P(1.7, 0), s * 0.8, 0.42, s * 0.3);
    e.restore();
    g.save(); // 湿亮的边：只在朝光的左上
    g.lineCap = 'round';
    for (let i = 1; i < 8; i++) {
      g.strokeStyle = hot(`rgba(255,206,178,${0.16 + hash(i + seed) * 0.26})`);
      g.lineWidth = Math.max(0.6, s * (0.012 + hash(i * 3 + seed) * 0.018));
      const [a, b] = [lip[i], lip[i + 1]];
      const [k0, k1] = [hash(i * 9 + seed) * 0.4, 0.55 + hash(i * 4 + seed) * 0.4];
      g.beginPath(); g.moveTo(mix(a[0], b[0], k0), mix(a[1], b[1], k0)); g.lineTo(mix(a[0], b[0], k1), mix(a[1], b[1], k1)); g.stroke();
    }
    g.restore();

    // 岩壁上的蛀孔：黑的，下沿透一点光
    const burrows = holes.map(([hx, hy, r], i) => {
      const [x, y] = P(hx, Math.min(hy, H / s - 0.5));
      const R = r * s;
      const ring = (k, wob) => Array.from({ length: 11 }, (_, q) => {
        const a = (q / 11) * TAU;
        const d = R * k * (1 + (hash(q + i * 13 + seed) - 0.5) * wob);
        return [x + Math.cos(a) * d * 1.08, y + Math.sin(a) * d * 0.86];
      });
      const outer = ring(1.42, 0.5);
      L.dye = look.cool;
      mass(L, (q) => blob(q, outer), { fill: [0, y - R * 1.3, 0, y + R * 1.3, ['#050c0e', '#0d1a1c', '#24403d']], texA: 0.95, texScale: [0.4, 0.4], vol: Math.max(2, R * 0.3), light: '#6d9a90', lightA: 0.12, darkA: 0.6, box: boxOf(outer) });
      L.dye = look.hot;
      const stain = ring(1.14, 0.4);
      mass(L, (q) => blob(q, stain), { ...FLESH, fill: [0, y - R, 0, y + R, ['#0f0908', '#22130f', '#5a3222']], texScale: [0.26, 0.26], vol: Math.max(1.5, R * 0.12), lightA: 0.12, rimA: 0.05, alpha: 0.85, box: boxOf(stain) });
      const inn = ring(1, 0.34);
      const hg = g.createRadialGradient(x + R * 0.25, y + R * 0.1, 0, x, y, R * 1.15);
      hg.addColorStop(0, '#010000'); hg.addColorStop(0.6, hot('#0a0403')); hg.addColorStop(1, hot('#2c130d'));
      g.fillStyle = hg;
      g.beginPath(); blob(g, inn); g.fill();
      e.save(); e.beginPath(); blob(e, inn); e.clip();
      glow(e, ember, x + R * 0.2, y + R * 0.9, R * 1.05, 0.6, R * 0.6);
      e.restore();
      return { x: hx, y: (H - y) / s };
    });

    // 骨刺：从洞顶倒垂
    for (let i = 0; i < fangs; i++) {
      const u = 3.1 + ((i + 0.5) / fangs) * 4.2;
      const [a, b] = [lip[Math.floor(u)], lip[Math.floor(u) + 1]];
      const [ex, ey] = [mix(a[0], b[0], u % 1), mix(a[1], b[1], u % 1)];
      const len = s * (0.4 + hash(i + seed * 2) * 0.6);
      const th = s * (0.06 + hash(i + 9) * 0.04);
      const tx = ex + (right + s * 1.5 - ex) * 0.16;
      mass(L, (q) => { q.moveTo(ex - th, ey - th * 1.6); q.quadraticCurveTo(ex - th * 0.7, ey + len * 0.6, tx, ey + len); q.quadraticCurveTo(ex + th * 1.1, ey + len * 0.45, ex + th, ey - th * 1.6); q.closePath(); },
        { fill: [0, ey, 0, ey + len, ['#2a1a14', '#7d6450', '#c9b18c']], tex: 'rock', texA: 0.6, texScale: [0.3, 0.3], vol: th * 0.9, light: '#fff0d4', lightA: 0.34, dark: '#120504', darkA: 0.85, box: [ex - th * 3, ey - th * 3, ex + th * 3 + s * 0.2, ey + len + 3] });
    }
    // 卵囊：堆在洞脚和岩壁上，薄膜里蜷着东西
    const sacs = [];
    for (let i = 0; i < eggs; i++) {
      const low = i % 3 !== 2;
      const r = s * (0.15 + hash(i * 3 + seed) * 0.12);
      const [x, y] = low ? P(-0.62 - (i >> 1) * 0.17 + hash(i + seed) * 0.3, 0.1 + hash(i * 7 + seed) * 0.34 - (i >> 1) * 0.03) : P(-0.12 + hash(i * 5 + seed) * 0.5, tall * (0.72 + hash(i * 11 + seed) * 0.34));
      const lean = (hash(i + seed * 5) - 0.5) * 0.7;
      const egg = (k) => (q) => { q.moveTo(x + r * 0.82 * k, y); q.ellipse(x, y, r * 0.82 * k, r * 1.12 * k, lean, 0, TAU); };
      mass(L, egg(1), { ...FLESH, fill: [x - r, y - r, x + r, y + r, ['#a0664c', '#5a2c20', '#210f0c']], texScale: [0.22, 0.22], texA: 0.7, vol: r * 0.5, lightA: 0.42, box: [x - r * 1.3, y - r * 1.4, x + r * 1.3, y + r * 1.4] });
      const q = newLayer(r * 3, r * 3, 1, 0); // 透光，中间留出胚胎的影子
      q.g.beginPath(); q.g.ellipse(r * 1.5, r * 1.5, r * 0.72, r * 1, lean, 0, TAU); q.g.clip();
      glow(q.g, ember, r * 1.6, r * 1.8, r * 1.5, 1);
      glow(q.g, amber, r * 1.6, r * 1.9, r * 0.9, 0.8);
      q.g.globalAlpha = 0.85; q.g.globalCompositeOperation = 'destination-out'; q.g.lineCap = 'round'; q.g.lineWidth = r * 0.36;
      q.g.beginPath(); q.g.arc(r * 1.5, r * 1.62, r * 0.32, 0.6 + i, 4.2 + i); q.g.stroke();
      e.globalAlpha = 1; e.drawImage(q.c, x - r * 1.5, y - r * 1.5, r * 3, r * 3);
      g.fillStyle = 'rgba(255,240,226,.5)'; g.beginPath(); g.ellipse(x - r * 0.3, y - r * 0.55, r * 0.13, r * 0.22, 0.6, 0, TAU); g.fill();
      sacs.push([x, y, r]);
    }
    const rnd = seeded(17 + seed);
    for (let i = 0; i < 9; i++) { // 肉里的脉络
      const [x, y] = lip[1 + Math.floor(rnd() * 6)];
      vein(e, ember, x, y, Math.atan2(y - vy, x - vx) + (rnd() - 0.5) * 0.8, 6 + Math.floor(rnd() * 8), s * 0.12, s * 0.03, 0.26, rnd);
    }
    glow(e, ember, ...P(0, 0), s * 2.2, 0.4, s * 0.45);
    glow(e, ember, ...P(0.4, tall * 0.6), s * 2, 0.16, tall * s * 0.7);
    E.x = gx0;

    // 盖在怪前面的一层：洞口近处的肉埂和横拉的黏膜，怪从它后面出来
    const F = newLayer(w - gx0, H + s, L.k, 0);
    F.g.translate(-gx0, 0);
    F.x = gx0;
    const sill = Array.from({ length: 10 }, (_, i) => P(-0.3 + i * 0.36, 0.06 + Math.sin(Math.min(1, i / 3) * Math.PI / 2) * 0.1 + hash(i + seed * 7) * 0.09));
    const near = newLayer(w, H + s, L.k, 0);
    near.dye = look.hot;
    mass(near, (q) => { blob(q, sill, false); q.lineTo(w + 40, H + s * 0.2); q.lineTo(right - s * 0.5, H + s * 0.2); q.closePath(); }, { ...FLESH, fill: [0, H - s * 0.3, 0, H + s * 0.1, ['#3d2019', '#170c0b']], texScale: [0.34, 0.34], vol: s * 0.07, box: [right - s * 0.5, H - s * 0.4, w, H + s * 0.2] });
    const n = near.g;
    n.lineCap = 'round';
    for (let i = 0; i < webs; i++) { // 横拉在洞口上半截的黏丝，低处留给怪走
      const a = lip[2 + (i % 3)];
      const b = lip[5 + ((i * 2) % 3)];
      const [x0, y0] = [a[0] + s * 0.05, a[1] - hash(i + seed) * s * 0.3];
      const [x1, y1] = [b[0], b[1] + hash(i * 3 + seed) * s * 0.6];
      const sag = s * (0.12 + hash(i * 5 + seed) * 0.34);
      for (const [lw, c] of [[0.034, 'rgba(38,18,14,.85)'], [0.012, 'rgba(255,214,190,.38)']]) {
        n.strokeStyle = hot(c); n.lineWidth = Math.max(0.6, s * lw);
        n.beginPath(); n.moveTo(x0, y0); n.quadraticCurveTo((x0 + x1) / 2, Math.max(y0, y1) + sag, x1, y1); n.stroke();
      }
    }
    F.g.drawImage(near.c, 0, 0, w, H + s);

    const drips = [2.6, 3.3, 4.1, 4.9, 5.6, 6.3].map((u, i) => {
      const [a, b] = [lip[Math.floor(u)], lip[Math.floor(u) + 1]];
      return [mix(a[0], b[0], u % 1), mix(a[1], b[1], u % 1) - s * 0.04, s * (0.35 + hash(i * 3 + seed) * 0.75)];
    });
    const [cx, cy] = P(0.9, 0);
    B.maw = { E, F, cx, cy, rx: s * 1.4, ry: tall * s, drips, sacs, burrows, tall };
  }

  function bakeGround(L, { w, h, s, fieldX, groundY: G }, right, emit) {
    const { g, pad } = L;
    const k = L.k;
    const depth = h - G;
    const top = [[-pad - 10, G]];
    for (let x = -pad; x <= w + pad; x += 5) top.push([x, G + Math.abs(wobble(x / 14, 6)) * s * 0.05]);
    mass(L, (q) => { top.forEach((p, i) => q[i ? 'lineTo' : 'moveTo'](p[0], p[1])); q.lineTo(w + pad + 10, h + pad + 10); q.lineTo(-pad - 10, h + pad + 10); q.closePath(); },
      { fill: [0, G, 0, h + pad, ['#2b4543', '#142628', '#060d10']], tex: look.soil || 'rock', texA: 0.95, texB: 0.55, texScale: [1.3, 0.55], vol: Math.max(4, s * 0.16), light: '#b5dccb', lightA: 0.45, darkA: 0.2, rim: '#d4efdf', rimA: 0.55, rimW: 1.2, box: [-pad, G - 6, w + pad, h + pad] });
    // 岩层里的发光矿脉和裂缝
    const rnd = seeded(55);
    for (let i = 0; i < 26; i++) {
      let x = fieldX + s * 7 + rnd() * (w - fieldX - s * 7);
      let y = G + s * 0.1 + rnd() * depth * 0.7;
      g.strokeStyle = 'rgba(1,5,6,.6)';
      g.lineWidth = s * 0.03;
      g.beginPath(); g.moveTo(x, y);
      for (let j = 0; j < 5; j++) { x += (rnd() - 0.35) * s * 0.5; y += (rnd() - 0.2) * s * 0.16; g.lineTo(x, y); }
      g.stroke();
    }

    if (look.pools) pools(L, emit, look.pools, fieldX + s * 8.6, w, G, s);
    L.dye = null; // 平台是自己造的，不跟着地貌变色

    // 合金平台：从基地伸到场地中段，末端被啃断
    const end = fieldX + s * 8.4;
    const t = Math.min(s * 0.44, depth * 0.62);
    const tail = [[end, G], [end - s * 0.12, G + t * 0.3], [end + s * 0.1, G + t * 0.45], [end - s * 0.3, G + t * 0.7], [end - s * 0.22, G + t]];
    // 平台底下的桁架阴影
    g.fillStyle = rgradient(g, [0, G + t, 0, G + t + s * 0.5, ['rgba(0,3,5,.85)', 'rgba(0,3,5,0)']]);
    g.fillRect(-pad, G + t, end - s * 0.3 + pad, s * 0.5);
    for (let x = fieldX + s * 0.5; x < end - s; x += s * 2) {
      mass(L, (q) => { q.moveTo(x - s * 0.3, G + t * 0.9); q.lineTo(x + s * 0.3, G + t * 0.9); q.lineTo(x + s * 0.16, h + pad); q.lineTo(x - s * 0.16, h + pad); q.closePath(); },
        { fill: [x - s * 0.3, 0, x + s * 0.3, 0, ['#46535a', '#222b30', '#0d1316']], tex: 'metal', texA: 0.6, vol: s * 0.06, light: '#c8dce0', lightA: 0.3, darkA: 0.7, box: [x - s * 0.4, G, x + s * 0.4, h + pad] });
    }
    mass(L, (q) => { q.moveTo(-pad - 10, G); tail.forEach((p) => q.lineTo(p[0], p[1])); q.lineTo(-pad - 10, G + t); q.closePath(); },
      { fill: [0, G, 0, G + t, ['#66757b', '#3d494f', '#1c2428']], tex: 'metal', texA: 0.7, vol: 0, rim: '#dff2f2', rimA: 0.75, rimW: 1.2, box: [-pad, G - 4, end + s, G + t + 4],
        over: (q) => {
          for (let c = -8; c < 9; c++) {
            const x = fieldX + c * s;
            q.fillStyle = 'rgba(2,7,10,.75)';
            q.fillRect(x - 0.6, G, 1.2, t);
            q.fillStyle = 'rgba(220,240,240,.22)';
            q.fillRect(x + 0.6, G, 0.7, t);
            q.fillStyle = 'rgba(4,10,13,.7)'; // 侧面的凹槽
            q.fillRect(x + s * 0.2, G + t * 0.42, s * 0.6, t * 0.3);
            q.fillStyle = `rgba(${CYAN},${c < 0 ? 0.3 : 0.75})`;
            q.fillRect(x + s * 0.36, G + t * 0.52, s * 0.28, Math.max(1, t * 0.09));
            q.fillStyle = 'rgba(225,240,240,.35)';
            q.fillRect(x + s * 0.07, G + t * 0.8, 1.2, 1.2);
            q.fillRect(x + s * 0.9, G + t * 0.8, 1.2, 1.2);
          }
          q.fillStyle = 'rgba(1,5,7,.55)';
          q.fillRect(-pad, G + t * 0.22, end + s, 0.8);
        } });
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (let c = 0; c < 8; c++) glow(g, CYAN, fieldX + (c + 0.5) * s, G + t * 0.56, s * 0.3, 0.28, s * 0.13);
    g.restore();
    g.globalAlpha = 1;
    // 巢穴的根须爬过地面，缠上平台断口；只往下鼓，不挡走道
    L.dye = look.hot;
    for (let i = 0; i < 5; i++) {
      const y0 = G + s * (0.12 + i * 0.13);
      const x1 = end - s * 0.7 + ((i * 2) % 5) * s * 0.95 + rnd() * s * 0.6;
      const th = s * (0.13 - i * 0.014);
      const pts = [[w + pad, y0 + rnd() * s * 0.3]];
      for (let x = w; x > x1; x -= s * 0.6) pts.push([x, y0 + Math.abs(wobble(x / s * 0.8, i + 20)) * s * 0.4]);
      pts.push([x1, y0 + s * 0.05]);
      mass(L, (q) => blob(q, pts, false), { stroke: th, fill: [x1, 0, w, 0, ['#141c1c', '#241a17', '#4a241b']], tex: 'flesh', texA: 0.6, texScale: [0.4, 0.4], vol: Math.max(2, th * 0.5), light: '#ffc9b0', lightA: 0.4, darkA: 0.8, box: [x1 - 6, G, w + pad, h + pad] });
    }
  }

  // 巢穴的情绪。快慢会变的动作都累加相位，不能拿总时间乘速度：速度一变，相位就跳一大截
  const mood = { t: 0, rage: 0, sway: 0, spark: 0 };

  /** 巢穴里会动的：垂下来的黏丝、黑处的眼睛、飘出来的火星。动得快，要每帧画 */
  function drawHive(ctx, t, { danger = 0, wave = 0 }) {
    if (!B) return;
    const dt = clamp(t - mood.t, 0, 0.1);
    mood.t = t;
    mood.rage += (clamp(danger * 0.75 + Math.min(1, wave / 15) * 0.35) - mood.rage) * (1 - Math.exp(-dt * 1.2));
    mood.sway += dt * (1 + mood.rage * 0.6);
    mood.spark += dt * (1 + mood.rage);
    const { s, right, groundY: H } = B;
    const { cx, cy, rx, ry, drips, sacs, tall } = B.maw;
    const { rage } = mood;
    const { ember, amber, skin } = B.look;

    // 眼睛：洞里一对对睁开又合上，越危险睁得越多。各看各的，慢慢挪
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 7; i++) {
      const beat = frac(t * (0.09 + hash(i + 2) * 0.05) + hash(i + 20));
      const lid = smooth(beat / 0.06) * smooth((0.5 + rage * 0.35 - beat) / 0.05) * (frac(beat * 7.3 + hash(i)) < 0.06 ? 0 : 1); // 睁着的时候偶尔眨一下
      if (lid <= 0.02 || i > 2 + rage * 6) continue;
      const x = right + s * (0.55 + hash(i * 5 + 1) * 1.5 + Math.sin(t * 0.23 + i * 2) * 0.06);
      const y = H - s * (0.5 + hash(i * 7 + 3) * (tall * 0.62 - 0.4) + Math.sin(t * 0.31 + i) * 0.04);
      const gap = s * (0.05 + hash(i * 3 + 4) * 0.035);
      const r = s * (0.026 + hash(i + 8) * 0.016);
      for (const d of [-1, 1]) {
        glow(ctx, ember, x + d * gap, y, r * 4.5, 0.42 * lid);
        ctx.globalAlpha = 0.95 * lid;
        ctx.fillStyle = `rgb(${amber})`;
        ctx.beginPath(); ctx.ellipse(x + d * gap, y, r * 1.15, r * 0.8 * lid, d * 0.35, 0, TAU); ctx.fill();
      }
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;

    // 洞顶垂下来的黏丝：上端不动，越往下摆得越开，末端坠着一滴
    ctx.lineCap = 'round';
    drips.forEach(([x, y, len], i) => {
      const a = Math.sin(mood.sway * 0.8 + i * 1.7) * 0.07 + Math.sin(mood.sway * 0.37 + i * 2.9) * 0.06;
      const stretch = len * (1 + 0.06 * Math.sin(t * 0.9 + i * 2.1));
      const [mx, my] = [x + a * stretch * 0.35, y + stretch * 0.55];
      const [ex, ey] = [x + a * stretch * 1.3, y + stretch];
      const string = (lw, color) => { ctx.strokeStyle = color; ctx.lineWidth = lw; ctx.beginPath(); ctx.moveTo(x, y); ctx.quadraticCurveTo(mx, my, ex, ey); ctx.stroke(); };
      string(Math.max(1, s * 0.04), skin[0]);
      string(Math.max(0.5, s * 0.012), skin[2]);
      ctx.fillStyle = skin[0];
      ctx.beginPath(); ctx.ellipse(ex, ey, s * 0.034, s * 0.055, -a, 0, TAU); ctx.fill();
      ctx.fillStyle = skin[2];
      ctx.beginPath(); ctx.arc(ex - s * 0.01, ey - s * 0.012, Math.max(0.6, s * 0.012), 0, TAU); ctx.fill();
    });

    ctx.globalCompositeOperation = 'lighter';
    sacs.forEach(([x, y, r], i) => glow(ctx, ember, x, y, r * 1.5, (0.1 + rage * 0.16) * (0.5 + 0.5 * Math.sin(t * 1.7 + i * 1.3)))); // 卵一胀一胀
    for (let i = 0; i < 12; i++) { // 洞里飘出来的微光，越危险越多
      const k = frac(mood.spark * (0.06 + hash(i) * 0.05) + hash(i + 40));
      const x = cx - rx * 0.3 - k * s * (1.2 + hash(i + 3) * 2.6) + Math.sin(t + i) * s * 0.15;
      const y = cy - ry * hash(i + 7) * 0.7 - k * s * (0.4 + hash(i + 8) * 1.2);
      glow(ctx, i % 3 ? ember : amber, x, y, s * (0.035 + hash(i + 5) * 0.04), Math.sin(k * Math.PI) * 0.6 * clamp(6 + rage * 7 - i));
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  /** 洞口近处的肉埂和黏膜，画在怪的前面 */
  function drawHiveFront(ctx) {
    if (B) blit(ctx, B.maw.F, B.maw.F.x);
  }

  /** 飞行怪从哪个蛀孔钻出来：给高度，返回最近的孔。x 从场地右缘算起，都是格 */
  function burrow(y) {
    if (!B) return null;
    return B.maw.burrows.reduce((a, b) => (Math.abs(b.y - y) < Math.abs(a.y - y) ? b : a));
  }

  function drawBack(ctx, t) {
    if (!B) return;
    const { w, h, s, fieldX, groundY: G, right } = B;
    const { rage } = mood;
    const { fog, ember, motes, pulse } = B.look;
    const [mist, warm] = fog.map(fogStrip);
    ctx.globalAlpha = 1;
    blit(ctx, B.far, Math.sin(t * 0.05) * 6, 0);
    drawFog(ctx, mist, 0, w, G * 0.42, G * 0.62, G * 2.6, t * 5, 0.34 * B.look.murk);
    for (const f of B.floats) f.draw(ctx, t);
    blit(ctx, B.near);

    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = pulse ? 0.34 + 0.4 * Math.pow(0.5 + 0.5 * Math.sin(t * pulse), 2) : 0.42 + 0.2 * Math.sin(t * 0.9);
    ctx.drawImage(B.flora.c, 0, 0, w, h);
    ctx.globalAlpha = 0.42 + 0.2 * Math.sin(t * 0.7 + 2.4);
    ctx.drawImage(B.spores.c, 0, 0, w, h);

    // 巢穴：慢呼吸，越危险越亮。这层一秒只画 20 次，心跳要缓，快了会一格一格地闪
    const { E, cx, cy, rx, ry } = B.maw;
    const calm = 0.5 + 0.5 * Math.sin(t * 1.3);
    const beat = Math.pow(0.5 + 0.5 * Math.sin(t * 3.4), 2);
    const heat = 0.5 + 0.12 * calm + rage * (0.24 + 0.2 * beat);
    ctx.globalAlpha = Math.min(1, heat);
    ctx.drawImage(E.c, E.x, 0, E.w, E.h);
    glow(ctx, ember, cx, cy - ry * 0.35, rx * (2.2 + rage * 1.6), rage * (0.18 + 0.2 * beat), ry * 1.5);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;

    ctx.globalCompositeOperation = 'lighter';
    // 飘在场地上的小东西，压得很淡：孢子、尘、气泡、成群的微光。vx vy 是每秒飘过几成画面
    for (const m of B.motes) {
      let x = frac(m.x + t * motes.vx * m.v) * w;
      let y = frac(m.y + t * motes.vy * m.v) * G + Math.sin(t * 0.6 + m.p) * s * 0.2;
      const a = 0.3 + 0.2 * Math.sin(t * 1.3 + m.p);
      if (motes.swarm) { // 三群，各绕各的
        const i = Math.floor(m.r * 100) % 3;
        const r = s * (0.5 + m.y * 1.5);
        x = fieldX + s * (2.5 + i * 4.2 + Math.sin(t * 0.13 + i * 2) * 1.4) + Math.cos(t * 0.22 * m.v + m.p) * r * 1.5;
        y = G * (0.24 + i * 0.09) + Math.sin(t * 0.27 * m.v + m.p * 2) * r * 0.7;
      }
      if (motes.ring) {
        ctx.globalAlpha = a * 0.75;
        ctx.strokeStyle = `rgb(${motes.rgb})`;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(x, y, s * 0.055 * m.r + 1, 0, TAU); ctx.stroke();
        ctx.beginPath(); ctx.arc(x, y, s * 0.035 * m.r + 0.6, 3.4, 4.6); ctx.stroke();
      } else glow(ctx, motes.rgb, x, y, (s * 0.05 * m.r + 1) * (motes.size || 1), a);
    }
    ctx.globalCompositeOperation = 'source-over';
    drawFog(ctx, warm, right - s * 2, w, G - s * 1.7, s * 2.2, s * 9, -t * 9, 0.16 + rage * 0.2);
    drawFog(ctx, mist, fieldX * 0.2, w, G - s * 1.2, s * 1.7, s * 16, t * 7, 0.12 * B.look.murk);
    ctx.globalAlpha = 1;
  }

  function drawFront(ctx, t) {
    if (!B) return;
    const { w, h, s, groundY: G } = B;
    drawFog(ctx, fogStrip(B.look.fog[2]), 0, w, G - s * 0.45, s * 1.35, s * 14, t * 13, 0.13);
    ctx.globalCompositeOperation = 'lighter';
    for (const m of B.motes.slice(0, 26)) {
      if (m.p > 3.4) continue;
      const x = frac(m.y * 3 - t * 0.016 * m.v) * (w + 20) - 10;
      const y = frac(m.x * 5 + t * 0.005 * m.v) * h;
      glow(ctx, m.warm ? B.look.amber : B.look.dust, x, y, 1.2 + m.r * s * 0.035, 0.2 + 0.1 * Math.sin(t + m.p));
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  // ---------- 前哨基地 ----------
  // 单位是格：x 向右、0 在场地左缘；y 向上为负、0 在地面

  const CORE = { x: -1.12, y: -1.98, r: 0.4 };
  const VITALS_Y = -2.86; // 血条在反应堆正上方，单位是格
  const BREACH = [ // 裂口：位置、大小、出现的血量、火焰强度
    { x: -0.3, y: -1.75, r: 0.27, at: 0.84, fire: 0.5, seed: 1 },
    { x: -1.72, y: -3.02, r: 0.34, at: 0.64, fire: 0.85, seed: 2 },
    { x: -0.62, y: -5.3, r: 0.36, at: 0.46, fire: 1, seed: 3 },
    { x: -1.28, y: -4.05, r: 0.36, at: 0.3, fire: 1.1, seed: 4 },
    { x: -2.7, y: -2.5, r: 0.45, at: 0.38, fire: 1.2, seed: 5 },
  ];

  function bakeBase(s, k, left, whole) {
    const top = 7.5;
    const W = left + 0.35;
    const mk = () => {
      const c = makeCanvas(W * s * k, (top + 0.05) * s * k);
      const g = c.getContext('2d');
      g.setTransform(s * k, 0, 0, s * k, left * s * k, top * s * k);
      g.lineJoin = 'round';
      return g;
    };
    const g = mk();
    const px = 1 / s;
    const windows = [];
    const tone = {
      dark: ['#3a464c', '#1f282d', '#11181c'],
      mid: ['#5a686e', '#333f45', '#1b2328'],
      light: ['#e2e3da', '#a2aaa8', '#535f63'],
      warn: ['#f0913c', '#c0611f', '#5e2c10'],
      deep: ['#1a2328', '#0d1418', '#070b0e'],
    };
    const poly = (q, p) => { q.beginPath(); p.forEach((v, i) => q[i ? 'lineTo' : 'moveTo'](v[0], v[1])); q.closePath(); };
    /** 切角矩形 */
    const cut = (x, y, w, h, c = 0.08) => [[x + c, y], [x + w - c, y], [x + w, y + c], [x + w, y + h - c], [x + w - c, y + h], [x + c, y + h], [x, y + h - c], [x, y + c]];

    /** 一块装甲：渐变 + 左上亮右下暗的双层倒角 + 投影 */
    const plate = (p, t = 'mid', o = {}) => {
      const [x0, y0, x1, y1] = boxOf(p, 0);
      g.save();
      if (!o.flat) { g.shadowColor = 'rgba(0,3,6,.85)'; g.shadowBlur = 0.11 * s * k; g.shadowOffsetX = 0.03 * s * k; g.shadowOffsetY = 0.05 * s * k; }
      poly(g, p);
      g.fillStyle = rgradient(g, o.vertical ? [0, y0, 0, y1, tone[t]] : [x0, y0, x0 + (x1 - x0) * 0.75, y1, tone[t]]);
      g.fill();
      g.restore();
      g.save();
      poly(g, p); g.clip();
      for (const [lw, a, b] of [[0.13, 0.16, 0.42], [2.2 * px, 0.62, 0.72]]) {
        g.strokeStyle = rgradient(g, [x0, y0, x1, y1, [`rgba(235,250,250,${a})`, `rgba(200,225,228,${a * 0.25})`, `rgba(0,4,8,${b})`]]);
        g.lineWidth = lw;
        poly(g, p); g.stroke();
      }
      if (o.in) o.in();
      g.restore();
    };
    const seam = (x0, y0, x1, y1) => {
      g.strokeStyle = 'rgba(1,5,8,.75)'; g.lineWidth = 1.1 * px;
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
      g.strokeStyle = 'rgba(210,235,238,.2)'; g.lineWidth = 0.7 * px;
      g.beginPath(); g.moveTo(x0 + px, y0 + px); g.lineTo(x1 + px, y1 + px); g.stroke();
    };
    const rivets = (x0, y0, x1, y1, n) => {
      for (let i = 0; i < n; i++) {
        const x = mix(x0, x1, n > 1 ? i / (n - 1) : 0);
        const y = mix(y0, y1, n > 1 ? i / (n - 1) : 0);
        g.fillStyle = 'rgba(0,4,7,.7)'; g.fillRect(x - 0.012, y - 0.012, 0.036, 0.036);
        g.fillStyle = 'rgba(225,242,242,.5)'; g.fillRect(x - 0.016, y - 0.016, 0.022, 0.022);
      }
    };
    const vent = (x, y, w, h, n) => {
      plate(cut(x, y, w, h, 0.03), 'deep', { flat: true });
      for (let i = 0; i < n; i++) {
        const yy = y + (h * (i + 0.7)) / (n + 0.6);
        g.fillStyle = 'rgba(150,180,186,.34)'; g.fillRect(x + 0.04, yy, w - 0.08, h * 0.1);
      }
    };
    const hazard = (x, y, w, h) => {
      g.save();
      g.beginPath(); g.rect(x, y, w, h); g.clip();
      g.fillStyle = '#14191b'; g.fillRect(x, y, w, h);
      g.fillStyle = '#d9812f';
      for (let i = x - h; i < x + w + h; i += h * 1.5) { g.beginPath(); g.moveTo(i, y + h); g.lineTo(i + h, y); g.lineTo(i + h * 1.75, y); g.lineTo(i + h * 0.75, y + h); g.fill(); }
      g.restore();
    };
    const pipe = (pts, w, t = ['#8b999d', '#475359', '#151c20']) => {
      const path = () => { g.beginPath(); pts.forEach((p, i) => { if (!i) g.moveTo(...p); else if (i < pts.length - 1) g.arcTo(...p, ...pts[i + 1], w * 1.3); else g.lineTo(...p); }); };
      g.lineCap = 'butt';
      g.save(); g.shadowColor = 'rgba(0,3,6,.9)'; g.shadowBlur = 0.08 * s * k; g.shadowOffsetY = 0.04 * s * k;
      path(); g.strokeStyle = t[2]; g.lineWidth = w; g.stroke(); g.restore();
      g.save(); g.translate(-w * 0.08, -w * 0.08); path(); g.strokeStyle = t[1]; g.lineWidth = w * 0.72; g.stroke(); g.restore();
      g.save(); g.translate(-w * 0.18, -w * 0.18); path(); g.strokeStyle = t[0]; g.lineWidth = w * 0.24; g.stroke(); g.restore();
    };
    const collar = (x, y, w, h) => plate(cut(x - w / 2, y - h / 2, w, h, 0.02), 'mid', {});
    /** 窗：外壳上只烘暗窗，亮的部分逐帧画，便于熄灯 */
    const win = (x, y, w, h, off, warm) => {
      g.fillStyle = '#04090c'; g.fillRect(x - 0.018, y - 0.018, w + 0.036, h + 0.036);
      g.fillStyle = '#122026'; g.fillRect(x, y, w, h);
      g.fillStyle = 'rgba(190,225,230,.14)'; g.fillRect(x, y, w, h * 0.3);
      windows.push({ x, y, w, h, off, warm });
    };

    // 后排：散热塔、机库、居住舱、储罐
    for (const [x, w, y] of [[-3.55, 0.5, -4.55], [-2.98, 0.42, -4.95]]) {
      if (-x - w > left) continue;
      plate([[x, -2.6], [x + w * 0.12, y + 0.5], [x + w * 0.02, y], [x + w * 0.98, y], [x + w * 0.88, y + 0.5], [x + w, -2.6]], 'dark', { in: () => { for (let i = 0; i < 5; i++) seam(x, y + 0.42 + i * 0.36, x + w, y + 0.42 + i * 0.36); } });
      plate(cut(x - 0.03, y - 0.05, w + 0.06, 0.16, 0.03), 'mid', {});
      hazard(x + w * 0.1, y + 0.17, w * 0.8, 0.07);
    }
    if (whole) plate([[-left + 0.05, 0], [-left + 0.35, -2.1], [-left + 0.7, -2.35], [-4.1, -2.35], [-4.1, 0]], 'dark', {});
    const hx = whole ? -4.75 : -Math.max(left, 5) - 0.2;
    plate([[hx, 0], [hx, -2.75], [hx + 0.25, -3.0], [-3.35, -3.0], [-3.1, -2.7], [-3.1, 0]], 'dark', { in: () => {
      for (let y = -2.3; y < -0.4; y += 0.46) seam(hx, y, -3.1, y);
      for (let x = -4.4; x < -3.2; x += 0.62) seam(x, -3, x, 0);
    } });
    vent(-3.95, -2.88, 0.7, 0.24, 3);
    for (let i = 0; i < 5; i++) win(-4.32 + i * 0.24, -2.15, 0.15, 0.1, 0.3 + hash(i) * 0.6, i % 2 === 0);
    plate(cut(-4.15, -1.42, 0.92, 1.1, 0.12), 'mid', { in: () => { for (let y = -1.3; y < -0.3; y += 0.13) seam(-4.15, y, -3.2, y); } });
    hazard(-4.05, -1.5, 0.72, 0.08);

    plate([[-3.2, 0], [-3.2, -3.35], [-3.02, -3.6], [-2.12, -3.6], [-1.9, -3.35], [-1.9, 0]], 'mid', { in: () => { seam(-3.2, -2.86, -1.9, -2.86); seam(-3.2, -2.1, -1.9, -2.1); seam(-3.2, -1.34, -1.9, -1.34); seam(-2.55, -3.6, -2.55, 0); } });
    plate(cut(-3.1, -3.86, 0.62, 0.3, 0.06), 'light', {});
    plate(cut(-3.12, -2.78, 0.5, 0.58, 0.06), 'light', { flat: true });
    for (const r of [0, 1, 3]) for (let i = 0; i < 2; i++) win(-2.44 + i * 0.25, -3.32 + r * 0.76, 0.17, 0.2, 0.18 + hash(r * 3 + i + 5) * 0.7, hash(r + i * 7) < 0.6);
    // 储罐
    plate(cut(-2.92, -1.12, 0.52, 0.86, 0.16), 'light', { in: () => { g.fillStyle = 'rgba(0,4,8,.4)'; g.fillRect(-2.5, -1.2, 0.2, 1); g.fillStyle = '#c0611f'; g.fillRect(-3, -0.9, 0.7, 0.07); seam(-3, -0.55, -2.3, -0.55); } });

    // 主塔
    plate([[-1.62, -3.1], [-1.52, -5.05], [-0.78, -5.05], [-0.66, -3.1]], 'dark', { in: () => { for (let y = -4.75; y < -3.2; y += 0.42) seam(-1.7, y, -0.6, y); } });
    plate([[-1.4, -3.2], [-1.34, -4.9], [-1.02, -4.9], [-1.0, -3.2]], 'light', { in: () => { seam(-1.5, -4.42, -0.9, -4.42); seam(-1.5, -3.8, -0.9, -3.8); g.fillStyle = 'rgba(214,112,38,.95)'; g.fillRect(-1.42, -4.36, 0.44, 0.06); } });
    rivets(-1.32, -4.8, -1.04, -4.8, 3);
    for (let i = 0; i < 4; i++) win(-0.93, -4.78 + i * 0.4, 0.13, 0.2, 0.25 + hash(i + 31) * 0.55, i === 1);
    pipe([[-1.62, -3.0], [-1.66, -4.2], [-1.6, -5.0]], 0.09);
    pipe([[-0.7, -3.1], [-0.72, -4.4], [-0.62, -4.95]], 0.07);

    // 指挥舱：向右挑出的舰桥
    plate([[-1.5, -4.82], [-0.62, -4.82], [-0.3, -5.1], [-1.86, -5.1]], 'deep', {});
    plate([[-1.98, -5.02], [-2.06, -5.36], [-1.86, -5.86], [-1.66, -6.02], [-0.6, -6.02], [-0.32, -5.86], [-0.1, -5.36], [-0.2, -5.02]], 'mid', { in: () => { seam(-2.1, -5.18, 0, -5.18); seam(-1.62, -6.1, -1.62, -5); } });
    plate([[-1.94, -5.74], [-1.86, -5.88], [-1.64, -6.02], [-0.6, -6.02], [-0.34, -5.87], [-0.27, -5.74]], 'light', { flat: true, in: () => { g.fillStyle = '#c96a26'; g.fillRect(-1.5, -6.05, 0.13, 0.4); g.fillRect(-1.3, -6.05, 0.05, 0.4); } });
    for (let i = 0; i < 7; i++) win(-1.56 + i * 0.195, -5.62, 0.165, 0.3, i < 4 ? 0.12 + i * 0.05 : 0.5 + (i - 4) * 0.02, false);
    win(-1.9, -5.5, 0.2, 0.15, 0.4, true);
    rivets(-1.9, -5.1, -0.28, -5.1, 9);
    // 舱顶
    plate(cut(-1.42, -6.24, 0.62, 0.26, 0.06), 'dark', {});
    plate(cut(-0.72, -6.16, 0.3, 0.16, 0.04), 'mid', {});
    vent(-1.32, -6.2, 0.3, 0.16, 2);
    g.lineCap = 'round';
    for (const [x, y0, y1, w] of [[-0.98, -6.2, -7.28, 0.045], [-0.86, -6.2, -6.82, 0.03], [-0.52, -6.1, -6.66, 0.025]]) {
      g.strokeStyle = '#1a2227'; g.lineWidth = w; g.beginPath(); g.moveTo(x, y0); g.lineTo(x, y1); g.stroke();
      g.strokeStyle = 'rgba(190,212,216,.7)'; g.lineWidth = w * 0.3; g.beginPath(); g.moveTo(x - w * 0.25, y0); g.lineTo(x - w * 0.25, y1); g.stroke();
    }
    g.strokeStyle = '#4d5a60'; g.lineWidth = 0.028;
    for (const y of [-6.55, -6.75, -6.95]) { g.beginPath(); g.moveTo(-1.1, y); g.lineTo(-0.86, y); g.stroke(); }
    plate(cut(-1.84, -6.2, 0.2, 0.24, 0.03), 'dark', {}); // 雷达座

    // 反应堆舱
    plate([[-2.04, 0], [-2.04, -2.9], [-1.84, -3.28], [-0.52, -3.28], [-0.3, -2.95], [-0.3, 0]], 'mid', { in: () => { seam(-2.1, -0.78, -0.2, -0.78); seam(-1.75, -3.3, -1.75, 0); } });
    plate([[-1.98, -2.78], [-1.78, -3.2], [-0.56, -3.2], [-0.36, -2.88], [-0.56, -2.78], [-0.76, -3.0], [-1.52, -3.0], [-1.74, -2.78]], 'light', { flat: true });
    plate(cut(-1.98, -1.16, 0.3, 0.9, 0.06), 'light', { flat: true, in: () => { g.fillStyle = '#c96a26'; g.fillRect(-2, -1.0, 0.4, 0.05); } });
    const disc = (r, stops, bevel) => {
      const gr = g.createLinearGradient(CORE.x - r, CORE.y - r, CORE.x + r, CORE.y + r);
      stops.forEach((c, i) => gr.addColorStop(i / (stops.length - 1), c));
      g.save();
      if (bevel) { g.shadowColor = 'rgba(0,3,6,.9)'; g.shadowBlur = 0.12 * s * k; g.shadowOffsetY = 0.04 * s * k; }
      g.fillStyle = gr;
      g.beginPath(); g.arc(CORE.x, CORE.y, r, 0, TAU); g.fill();
      g.restore();
    };
    disc(0.76, ['#8d999c', '#3d494f', '#12191d'], true);
    for (let i = 0; i < 8; i++) { // 外圈装甲齿
      const a = (i / 8) * TAU + 0.39;
      g.save(); g.translate(CORE.x, CORE.y); g.rotate(a);
      g.fillStyle = i % 2 ? '#222c31' : '#39454b'; g.fillRect(0.655, -0.12, 0.14, 0.24);
      g.fillStyle = 'rgba(220,240,240,.3)'; g.fillRect(0.775, -0.12, 0.02, 0.24);
      g.restore();
    }
    disc(0.66, ['#0a1013', '#10191d', '#4b595f']);
    disc(0.62, ['#0b1114', '#0a1013', '#141d21']);
    disc(0.5, ['#7b898d', '#364147', '#0d1317'], true);
    disc(0.44, ['#02080c', '#04121a', '#0a2630']);
    // 管线
    pipe([[-1.9, -0.55], [-1.12, -0.55], [-1.12, -1.2]], 0.13);
    pipe([[-3.05, -1.62], [-2.2, -1.62], [-2.2, -2.2], [-1.82, -2.2]], 0.15, ['#e0a06a', '#9a4f20', '#35190a']);
    pipe([[-3.05, -1.82], [-2.36, -1.82], [-2.36, -2.4], [-1.82, -2.4]], 0.1);
    collar(-2.2, -1.9, 0.22, 0.09); collar(-1.12, -0.86, 0.22, 0.09); collar(-2.75, -1.62, 0.09, 0.24);
    vent(-0.98, -0.66, 0.42, 0.34, 4);

    // 前墙：三层倾斜装甲，正对来敌
    plate([[-0.62, 0], [-0.62, -2.72], [-0.5, -2.86], [-0.12, -2.86], [-0.04, -2.6], [-0.04, 0]], 'deep', {});
    for (const [y, h, i] of [[-2.8, 0.84, 0], [-1.86, 0.84, 1], [-0.92, 0.9, 2]]) {
      const r = -0.07 + i * 0.03;
      plate([[-0.56, y], [r - 0.08, y], [r, y + 0.12], [r, y + h - 0.12], [r - 0.06, y + h], [-0.56, y + h], [-0.64, y + h - 0.1], [-0.64, y + 0.1]], i === 1 ? 'light' : 'mid', { in: () => { seam(-0.4, y, -0.4, y + h); g.fillStyle = 'rgba(0,4,8,.28)'; g.fillRect(-0.2, y, 0.3, h); } });
      rivets(-0.54, y + 0.12, -0.54, y + h - 0.12, 3);
      rivets(-0.14, y + 0.14, -0.14, y + h - 0.14, 3);
    }
    hazard(-0.56, -0.3, 0.52, 0.12);
    plate(cut(-0.6, -3.0, 0.5, 0.2, 0.05), 'dark', {}); // 炮座
    // 地基
    plate([[-left - 0.3, 0], [-left - 0.3, -0.22], [-0.72, -0.22], [-0.6, -0.12], [0.02, -0.12], [0.02, 0]], 'dark', { vertical: true });
    rivets(-left + 0.2, -0.11, -0.8, -0.11, Math.round(left * 4));

    // 整体做旧：金属斑驳、流痕、底部积尘、巢穴方向的红色反光
    const grime = (q) => {
      const pat = q.createPattern(textures().metal, 'repeat');
      const keep = makeCanvas(g.canvas.width, g.canvas.height);
      keep.getContext('2d').drawImage(g.canvas, 0, 0);
      q.save();
      q.globalCompositeOperation = 'overlay';
      q.globalAlpha = 0.55;
      const z = 1 / 70;
      q.scale(z, z);
      q.fillStyle = pat;
      q.fillRect(-left / z, -top / z, W / z, (top + 1) / z);
      q.scale(2.7, 2.7);
      q.globalAlpha = 0.35;
      q.fillRect(-left / z, -top / z, W / z, (top + 1) / z);
      q.restore();
      q.fillStyle = rgradient(q, [0, -top, 0, 0, ['rgba(170,215,220,.05)', 'rgba(2,12,16,.1)', 'rgba(2,9,12,.42)']]);
      q.fillRect(-left, -top, W, top);
      const rnd = seeded(12);
      for (let i = 0; i < 60; i++) {
        const x = -left + rnd() * left;
        const y = -6 + rnd() * 5.5;
        const l = 0.15 + rnd() * 0.5;
        q.fillStyle = rgradient(q, [0, y, 0, y + l, [i % 4 ? 'rgba(3,9,12,.4)' : 'rgba(120,62,30,.34)', 'rgba(3,9,12,0)']]);
        q.fillRect(x, y, 0.02 + rnd() * 0.05, l);
      }
      // 越往左越沉进阴影，让面板下的部分安静
      q.fillStyle = rgradient(q, [-left, 0, -1.6, 0, ['rgba(3,10,14,.62)', 'rgba(3,10,14,.22)', 'rgba(3,10,14,0)']]);
      q.fillRect(-left, -top, W, top);
      q.save();
      q.setTransform(1, 0, 0, 1, 0, 0);
      q.globalCompositeOperation = 'destination-in';
      q.drawImage(keep, 0, 0);
      // 朝向巢穴的右缘染一条暗红
      const E = makeCanvas(keep.width, keep.height);
      const e = E.getContext('2d');
      e.fillStyle = 'rgb(255,104,62)'; e.fillRect(0, 0, E.width, E.height);
      e.globalCompositeOperation = 'destination-out';
      e.drawImage(keep, -Math.max(1, 0.022 * s * k), 0);
      q.globalCompositeOperation = 'source-atop';
      q.globalAlpha = 0.34;
      q.drawImage(E, 0, 0);
      q.restore();
    };
    grime(g);

    // 告急红光：整座基地的剪影
    const alarm = mk();
    alarm.save();
    alarm.setTransform(1, 0, 0, 1, 0, 0);
    alarm.drawImage(g.canvas, 0, 0);
    alarm.globalCompositeOperation = 'source-in';
    alarm.fillStyle = '#ff2a1c';
    alarm.fillRect(0, 0, g.canvas.width, g.canvas.height);
    alarm.restore();
    alarm.globalCompositeOperation = 'destination-in';
    alarm.fillStyle = rgradient(alarm, [0, -7.3, 0, 0, ['rgba(0,0,0,.5)', 'rgba(0,0,0,.2)', 'rgba(0,0,0,.24)']]);
    alarm.fillRect(-left, -top, W, top + 1);

    // 每个裂口单独一张小贴图
    const wounds = whole ? [] : BREACH.map((b) => {
      const R = b.r * 2.6;
      const c = makeCanvas(R * 2 * s * k, R * 2 * s * k);
      const q = c.getContext('2d');
      q.setTransform(s * k, 0, 0, s * k, R * s * k, R * s * k);
      const rnd = seeded(b.seed * 19);
      const ring = (r, j, seed) => Array.from({ length: 25 }, (_, i) => {
        const a = (i / 25) * TAU;
        const rr = r * (0.6 + hash(i * 1.7 + seed) * j + (hash(Math.floor(i / 5) + b.seed) - 0.4) * 0.3);
        return [Math.cos(a) * rr * 0.86, Math.sin(a) * rr * 1.15];
      });
      const soot = q.createRadialGradient(0, 0, b.r * 0.3, 0, -b.r * 0.3, R * 0.95);
      soot.addColorStop(0, 'rgba(4,5,6,.95)'); soot.addColorStop(0.5, 'rgba(6,7,8,.72)'); soot.addColorStop(1, 'rgba(6,7,8,0)');
      q.fillStyle = soot; q.fillRect(-R, -R, R * 2, R * 2);
      for (let i = 0; i < 9; i++) { // 放射状裂纹
        let a = rnd() * TAU; let x = Math.cos(a) * b.r * 0.7; let y = Math.sin(a) * b.r * 0.7;
        q.strokeStyle = 'rgba(0,2,3,.9)'; q.lineWidth = 0.03;
        q.beginPath(); q.moveTo(x, y);
        for (let j = 0; j < 4; j++) { a += (rnd() - 0.5) * 1.3; x += Math.cos(a) * b.r * 0.3; y += Math.sin(a) * b.r * 0.3; q.lineTo(x, y); }
        q.stroke();
      }
      poly(q, ring(b.r * 1.08, 0.66, b.seed + 0.4)); // 翻卷的断口
      q.fillStyle = rgradient(q, [-b.r, -b.r, b.r, b.r, ['#15191b', '#2c3437', '#8b979a']]); q.fill();
      poly(q, ring(b.r, 0.5, b.seed));
      q.fillStyle = '#050608'; q.fill();
      q.save(); q.clip();
      const hot = q.createRadialGradient(0, b.r * 0.55, 0, 0, b.r * 0.3, b.r * 1.15);
      hot.addColorStop(0, 'rgba(255,190,96,.95)'); hot.addColorStop(0.3, 'rgba(236,88,28,.8)'); hot.addColorStop(0.75, 'rgba(96,22,10,.4)'); hot.addColorStop(1, 'rgba(20,6,4,0)');
      q.fillStyle = hot; q.fillRect(-R, -R, R * 2, R * 2);
      q.strokeStyle = '#0a0c0e'; q.lineWidth = 0.045; // 露出的骨架
      for (const [x0, y0, x1, y1] of [[-1, -0.35, 1, -0.15], [-1, 0.4, 1, 0.55], [-0.25, -1.2, -0.1, 1.2], [0.4, -1.2, 0.2, 1.2]]) { q.beginPath(); q.moveTo(x0 * b.r, y0 * b.r); q.lineTo(x1 * b.r, y1 * b.r); q.stroke(); }
      q.restore();
      q.globalCompositeOperation = 'destination-in'; // 焦痕和裂纹不能飘到基地外面
      q.drawImage(g.canvas, -left - b.x, -top - b.y, W, top + 0.05);
      return { ...b, c, R };
    });

    return { c: g.canvas, alarm: alarm.canvas, left, top, W, H: top + 0.05, windows, wounds, s };
  }

  let DISH = null;
  /** 雷达抛物面：正面凹、背面凸，两张贴图横向压扁来转动 */
  function dishes() {
    if (DISH) return DISH;
    DISH = [0, 1].map((back) => {
      const c = makeCanvas(96, 96);
      const g = c.getContext('2d');
      const o = back ? -14 : 14;
      const fill = g.createRadialGradient(48 + o, 48 + o, 4, 48, 48, 47);
      (back ? ['#dfe3dc', '#98a3a3', '#2e3a3f'] : ['#aab4b2', '#69767a', '#222d32']).forEach((v, i) => fill.addColorStop(i / 2, v));
      g.fillStyle = fill;
      g.beginPath(); g.arc(48, 48, 46, 0, TAU); g.fill();
      g.strokeStyle = 'rgba(6,14,18,.5)';
      g.lineWidth = 2;
      for (let i = 0; i < 8; i++) { g.beginPath(); g.moveTo(48, 48); g.lineTo(48 + Math.cos(i * TAU / 8) * 45, 48 + Math.sin(i * TAU / 8) * 45); g.stroke(); }
      g.beginPath(); g.arc(48, 48, 25, 0, TAU); g.stroke();
      g.strokeStyle = rgradient(g, [10, 10, 86, 86, ['#f4f6f0', '#8d999a', '#39464b']]);
      g.lineWidth = 5;
      g.beginPath(); g.arc(48, 48, 43.5, 0, TAU); g.stroke();
      return c;
    });
    return DISH;
  }

  /** 弧段：起止角、粗细 */
  function arc(ctx, r, a0, a1, w, style) {
    ctx.strokeStyle = style;
    ctx.lineWidth = w;
    ctx.beginPath(); ctx.arc(CORE.x, CORE.y, r, a0, a1); ctx.stroke();
  }

  let hitMemo = { v: 0, seed: 1 };

  /** 在已平移缩放到“格”坐标的 ctx 上画基地 */
  function paintBase(ctx, art, t, st) {
    const hp = clamp(st.hpRatio === undefined ? 1 : st.hpRatio);
    const hit = clamp(st.hit || 0);
    const shock = clamp(st.shock || 0);
    const crit = smooth((0.4 - hp) / 0.06);
    const dead = hp <= 0;
    const px = 1 / art.s;
    ctx.lineCap = 'butt';
    ctx.drawImage(art.c, -art.left, -art.top, art.W, art.H);

    // 窗灯：血量越低熄得越多，临界的会闪
    for (let i = 0; i < art.windows.length; i++) {
      const v = art.windows[i];
      const gap = hp - v.off * 0.86;
      if (gap < 0 || dead) continue;
      let a = 0.92;
      if (gap < 0.08 && hp < 0.95) a = hash(Math.floor(t * 11) + i * 7) < 0.45 ? 0.15 : 0.8;
      ctx.globalAlpha = a;
      ctx.fillStyle = v.warm ? '#ffc27a' : '#9fefff';
      ctx.fillRect(v.x, v.y, v.w, v.h);
      ctx.globalAlpha = a * 0.75;
      ctx.fillStyle = v.warm ? '#fff0cf' : '#eaffff';
      ctx.fillRect(v.x + v.w * 0.1, v.y + v.h * 0.12, v.w * 0.8, v.h * 0.34);
    }
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < art.windows.length; i += 2) {
      const v = art.windows[i];
      if (hp - v.off * 0.86 < 0.08 && hp < 0.95) continue;
      glow(ctx, v.warm ? AMBER : CYAN, v.x + v.w / 2, v.y + v.h / 2, 0.36, 0.3, 0.3);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;

    for (const b of art.wounds) {
      const a = smooth((b.at - hp) / 0.05);
      if (!a) continue;
      ctx.globalAlpha = a;
      ctx.drawImage(b.c, b.x - b.R, b.y - b.R, b.R * 2, b.R * 2);
    }
    ctx.globalAlpha = 1;

    // 雷达：抛物面绕竖轴转，横向压扁
    const spin = t * (dead ? 0 : 1.1);
    const face = Math.cos(spin);
    ctx.save();
    ctx.translate(-1.74, -6.4);
    ctx.fillStyle = '#28333a'; ctx.fillRect(-0.03, 0, 0.06, 0.24);
    ctx.rotate(-0.12);
    const rw = Math.max(0.06, Math.abs(face) * 0.36);
    ctx.drawImage(dishes()[face > 0 ? 0 : 1], -rw, -0.4, rw * 2, 0.72);
    ctx.strokeStyle = '#39454b'; ctx.lineWidth = 0.03;
    ctx.beginPath(); ctx.moveTo(0, -0.05); ctx.lineTo(Math.sin(spin) * 0.3, -0.05); ctx.stroke();
    ctx.fillStyle = '#e88a3a'; ctx.fillRect(Math.sin(spin) * 0.3 - 0.03, -0.08, 0.06, 0.06);
    ctx.restore();

    // 小炮台：缓慢扫视
    const aim = dead ? 0.3 : Math.sin(t * 0.6) * 0.14 - 0.08;
    ctx.save();
    ctx.translate(-0.42, -3.12);
    ctx.scale(1.25, 1.25);
    ctx.save();
    ctx.rotate(aim);
    ctx.fillStyle = '#1c252a'; ctx.fillRect(0.02, -0.1, 0.4, 0.05); ctx.fillRect(0.02, -0.01, 0.4, 0.05);
    ctx.fillStyle = '#97a4a7'; ctx.fillRect(0.02, -0.1, 0.4, 0.016); ctx.fillRect(0.02, -0.01, 0.4, 0.016);
    ctx.restore();
    ctx.fillStyle = '#39454b';
    ctx.beginPath(); ctx.moveTo(-0.22, 0.1); ctx.lineTo(-0.2, -0.1); ctx.lineTo(-0.1, -0.18); ctx.lineTo(0.08, -0.18); ctx.lineTo(0.18, -0.06); ctx.lineTo(0.18, 0.1); ctx.fill();
    ctx.fillStyle = '#c9d0cc';
    ctx.beginPath(); ctx.moveTo(-0.2, -0.08); ctx.lineTo(-0.1, -0.18); ctx.lineTo(0.08, -0.18); ctx.lineTo(0.14, -0.1); ctx.fill();
    ctx.fillStyle = crit > 0.5 ? '#ff4a34' : '#7fe9f5'; ctx.fillRect(0.04, -0.06, 0.1, 0.04);
    ctx.restore();

    paintReactor(ctx, t, hp, crit, st, px, dead);

    // 告急：整体红光脉动 + 旋转警灯
    if (crit) {
      const p = Math.pow(0.5 + 0.5 * Math.sin(t * 6), 2);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = crit * (0.14 + 0.34 * p);
      ctx.drawImage(art.alarm, -art.left, -art.top, art.W, art.H);
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.globalCompositeOperation = 'lighter';
    const lamps = [[-0.98, -7.3, 0], [-0.13, -2.92, 1.6], [-0.36, -5.98, 3], [-3.05, -3.92, 4.2]];
    for (const [x, y, ph] of lamps) {
      const p = crit ? Math.pow(0.5 + 0.5 * Math.sin(t * 6 + ph), 2) : Math.pow(0.5 + 0.5 * Math.sin(t * 1.8 + ph), 10);
      if (dead) break;
      glow(ctx, crit ? '255,52,34' : ORANGE, x, y, crit ? 0.4 + p * 0.55 : 0.32, 0.25 + p * 0.75);
      glow(ctx, '255,235,215', x, y, 0.07, 0.5 + p * 0.5);
    }

    // 火与烟
    for (const b of art.wounds) {
      const a = smooth((b.at - 0.04 - hp) / 0.12);
      if (!a) continue;
      const power = b.fire * a;
      ctx.globalCompositeOperation = 'source-over';
      const smoke = puff();
      const n = 7;
      for (let i = 0; i < n; i++) {
        const k = frac(t * 0.22 + i / n + b.seed * 0.37);
        const r = (0.24 + k * 0.75) * (0.6 + power * 0.5);
        const x = b.x - k * k * 0.9 + Math.sin(k * 5 + i * 2 + b.seed) * 0.13;
        const y = b.y - 0.15 - k * 1.9;
        ctx.globalAlpha = Math.sin(Math.min(1, k * 3) * Math.PI / 2) * (1 - k) * 0.95 * a;
        ctx.drawImage(smoke, x - r, y - r, r * 2, r * 2);
      }
      ctx.globalCompositeOperation = 'lighter';
      glow(ctx, EMBER, b.x, b.y, 0.95 * power, 0.42 + 0.12 * Math.sin(t * 13 + b.seed), 0.95 * power);
      for (let i = 0; i < 12; i++) { // 火舌：贴着裂口底边窜起，越高越细越红
        const k = frac(t * (1.1 + hash(i + b.seed) * 0.6) + i / 12);
        const r = 0.27 * power * (1 - k * 0.72);
        const x = b.x + (hash(i * 3 + b.seed) - 0.5) * b.r * 1.1 * (1 - k * 0.6) + Math.sin(t * 7 + i * 2) * 0.09 * k;
        const y = b.y + b.r * 0.4 - k * 1.15 * power;
        glow(ctx, k < 0.3 ? '255,214,130' : k < 0.62 ? ORANGE : EMBER, x, y, r, (1 - k * k) * 0.95, r * 2.1);
      }
      for (let i = 0; i < 3; i++) { // 飞起的火星
        const k = frac(t * 0.7 + i / 3 + b.seed * 0.2);
        glow(ctx, AMBER, b.x + Math.sin(i * 4 + k * 6) * 0.22, b.y - k * 1.5, 0.045, 1 - k);
      }
    }

    // 受击：墙面闪光加一把火花
    if (hit > hitMemo.v + 0.05) hitMemo.seed = (hitMemo.seed + 1) % 97;
    hitMemo.v = hit;
    if (hit > 0) {
      const hy = -0.5 - hash(hitMemo.seed) * 2;
      const k = 1 - hit;
      glow(ctx, EMBER, -0.12, hy, 1.5, hit * 0.75);
      glow(ctx, '255,240,210', -0.08, hy, 0.6, hit * hit);
      ctx.globalAlpha = hit;
      ctx.strokeStyle = '#ffd9a0';
      ctx.lineWidth = Math.max(0.03, 1.2 * px);
      ctx.beginPath();
      for (let i = 0; i < 12; i++) {
        const a = -Math.PI / 2 + (hash(i + hitMemo.seed * 3) - 0.5) * 3.6;
        const v = 0.5 + hash(i * 5 + hitMemo.seed) * 1.0;
        const at = (q) => [-0.08 + Math.cos(a) * v * q, hy + Math.sin(a) * v * q + q * q * 0.9];
        ctx.moveTo(...at(k)); ctx.lineTo(...at(Math.max(0, k - 0.12)));
      }
      ctx.stroke();
    }

    if (shock > 0 && shock < 1) { // 从反应堆扩散出去的冲击
      const e = 1 - Math.pow(1 - shock, 2.2);
      const fade = 1 - shock;
      const ring = ringSprite();
      for (const [lag, amp] of [[0, 1], [0.16, 0.55]]) {
        const r = Math.max(0, e - lag) * 18;
        ctx.globalAlpha = Math.min(1, fade * 1.5) * amp;
        ctx.drawImage(ring, CORE.x - r, CORE.y - r, r * 2, r * 2);
      }
      glow(ctx, CYAN, CORE.x, CORE.y, 1.5 + e * 5, fade * 0.9);
      glow(ctx, '240,255,255', CORE.x, CORE.y, 0.8 + e, fade);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  function paintReactor(ctx, t, hp, crit, st, px, dead) {
    const warn = hp <= 0.6;
    const rgb = crit > 0.5 ? '255,78,52' : warn ? AMBER : CYAN;
    const hot = crit > 0.5 ? '255,226,196' : warn ? '255,244,214' : '236,255,255';
    // 外圈刻度跟着血量一格格熄灭
    for (let i = 0; i < 20; i++) {
      const a = -Math.PI / 2 + (i * TAU) / 20 + 0.045;
      const f = clamp(hp * 20 - i);
      arc(ctx, 0.585, a, a + TAU / 20 - 0.09, Math.max(0.06, 2 * px), f > 0 ? `rgba(${rgb},${0.35 + 0.65 * f})` : 'rgba(84,96,140,.3)');
    }
    const flicker = crit ? 0.72 + 0.28 * Math.sin(t * 17) * Math.sin(t * 6.3) : 1;
    const power = dead ? 0.03 : (0.38 + hp * 0.62) * flicker * (0.92 + 0.08 * Math.sin(t * 2.4));
    ctx.globalCompositeOperation = 'lighter';
    glow(ctx, rgb, CORE.x, CORE.y, 0.7 + 0.75 * hp, power * 0.55);
    glow(ctx, rgb, CORE.x, CORE.y, 0.46, power);
    glow(ctx, hot, CORE.x, CORE.y, 0.2 + 0.13 * hp, power);
    // 约束环在球体里翻转
    ctx.globalAlpha = power * 0.6;
    ctx.lineWidth = Math.max(0.018, 0.7 * px);
    ctx.strokeStyle = `rgb(${hot})`;
    for (let i = 0; i < 3; i++) {
      const p = t * (0.9 + i * 0.35) + i * 1.05;
      ctx.beginPath();
      ctx.ellipse(CORE.x, CORE.y, 0.36, Math.max(0.02, 0.36 * Math.abs(Math.sin(p))), i * 1.05 + t * 0.2, 0, TAU);
      ctx.stroke();
    }
    // 输往主塔的能量脉冲
    if (!dead) for (let i = 0; i < 3; i++) {
      const k = frac(t * 0.45 + i / 3);
      glow(ctx, rgb, -1.65 + 0.02 * k, -3.0 - k * 1.95, 0.13, Math.sin(k * Math.PI) * power);
      glow(ctx, rgb, -3.0 + k * 0.65, -1.82, 0.12, Math.sin(k * Math.PI) * power);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    // 玻璃罩高光
    ctx.strokeStyle = 'rgba(240,255,255,.5)';
    ctx.lineWidth = 0.035;
    ctx.beginPath(); ctx.arc(CORE.x, CORE.y, 0.38, Math.PI * 1.08, Math.PI * 1.42); ctx.stroke();

    if (st.lastStandReady) { // 最后防线就绪：环外的青色充能弧
      const pulse = 0.7 + 0.3 * Math.sin(t * 3);
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 3; i++) {
        const a = t * 0.8 + (i * TAU) / 3;
        arc(ctx, 0.86, a, a + 1.45, Math.max(0.055, 1.8 * px), `rgba(${CYAN},${0.95 * pulse})`);
        arc(ctx, 0.86, a, a + 1.45, Math.max(0.15, 4 * px), `rgba(${CYAN},.2)`);
        const b = -t * 1.2 + (i * TAU) / 3;
        arc(ctx, 0.96, b, b + 0.5, Math.max(0.03, px), `rgba(210,252,255,${0.8 * pulse})`);
        glow(ctx, CYAN, CORE.x + Math.cos(a + 1.45) * 0.86, CORE.y + Math.sin(a + 1.45) * 0.86, 0.2, pulse);
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
    }
  }

  function drawBase(ctx, t, st) {
    if (!B) return;
    ctx.save();
    const jolt = (st && st.jolt) || 0;
    ctx.translate(B.fieldX - jolt * jolt * 0.09 * B.s, B.groundY);
    ctx.scale(B.s, B.s);
    paintBase(ctx, B.base, t, st || {});
    ctx.restore();
  }

  /**
   * 基地血量：贴在机身上的一条小血条，和方块的血条是一家。
   * k 剩余比例，ghost 慢半拍的残影，hit 受击 1 → 0，pulse 告急时的脉动 0 → 1
   */
  function drawVitals(ctx, { k, ghost, hit, pulse }) {
    if (!B || k <= 0) return;
    const { s } = B;
    const w = Math.round(1.05 * s);
    const h = Math.max(4, Math.round(0.12 * s));
    const x = Math.round(B.fieldX + CORE.x * s - w / 2);
    const y = Math.round(B.groundY + VITALS_Y * s);
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = hit > 0.4 ? '#ffffff' : '#06070f';
    ctx.fillRect(x - 1.5, y - 1.5, w + 3, h + 3);
    ctx.fillStyle = '#20253f';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x, y, w * ghost, h);
    ctx.fillStyle = k > 0.6 ? '#59e36b' : k > 0.35 ? '#ffb52e' : pulse > 0.5 ? '#ff8a78' : '#ff4055';
    ctx.fillRect(x, y, w * k, h);
    ctx.fillStyle = 'rgba(255,255,255,.35)';
    ctx.fillRect(x, y, w * k, Math.max(1, h * 0.3));
    ctx.restore();
  }

  // ---------- 主界面 ----------

  let T = null;
  // 主界面的颜色：靛紫的夜，配橙色的行星和巢里的光
  const DUSK = { cool: { hue: 236, s: 0.95, l: 1.02 }, sky: ['#04050f', '#0a0d26', '#1b1f52', '#3a3a86'], nebula: ['#4a56c0', '#8a4a5c'], haze: ['70,72,150', '80,84,168', '140,146,214'], fog: ['#6c7ad0', '#a8543c', '#a9b6ea'], spore: '150,196,255' };

  function buildTitle(w, h, dpr) {
    const k = Math.min(dpr, 2, 2200 / w); // 限制图层像素量，桌面高分屏不至于吃太多内存
    const P = 26;
    T = { key: `${w}|${h}|${dpr}`, w, h };
    const G = h * 0.8; // 前哨站所在台地
    const s = Math.min(h * 0.082, w * 0.046);
    const bx = w * 0.755;
    T.G = G; T.s = s; T.bx = bx;

    const sky = newLayer(w, h, Math.min(k, 1.5), P);
    paintSky(sky, h * 0.82, { x: w * 0.7, y: h * 0.34, r: Math.min(h * 0.39, w * 0.2), a: 1 }, { ...PLAIN, ...DUSK });

    const far = newLayer(w, h, Math.min(k, 1.5), P);
    const farGlow = newLayer(w, h, 1, P);
    far.dye = DUSK.cool;
    const haze = (y0, a, b) => [0, y0, 0, h * 0.84, [a, b]];
    ridge(far, h * 0.67, h * 0.16, { seed: 4, wave: h * 0.24, sharp: true, fill: haze(h * 0.5, '#1a434a', '#3f7470'), texA: 0.4, vol: 5, light: '#9fd2c6', lightA: 0.3, darkA: 0.25 });
    arch(far, w * 0.44, h * 0.8, h * 0.62, h * 0.45, 6, { fill: haze(h * 0.35, '#153a41', '#356663'), texA: 0.5, texB: 0.3, vol: 9, light: '#a8d8cb', lightA: 0.36, darkA: 0.5, rim: '#d5f0e2', rimA: 0.4 });
    hive(far, farGlow, w * 0.965, h * 0.84, h * 0.4, h * 0.72, 8, { fill: haze(h * 0.2, '#0a2229', '#234a49'), texA: 0.55, light: '#a8d8cb', lightA: 0.3, darkA: 0.55, rim: '#d5f0e2', rimA: 0.35 });
    hive(far, farGlow, w * 0.865, h * 0.84, h * 0.2, h * 0.36, 21, { fill: haze(h * 0.4, '#17393f', '#386663'), texA: 0.5, light: '#a8d8cb', lightA: 0.3, darkA: 0.45, rim: '#d5f0e2', rimA: 0.3 });

    const mid = newLayer(w, h, k, P);
    const midGlow = newLayer(w, h, 1, P);
    mid.dye = DUSK.cool;
    const o = { fill: [0, h * 0.3, 0, h * 0.9, ['#0c272d', '#0a2126', '#173b3b']], texA: 0.55, light: '#86c2b4', lightA: 0.42, darkA: 0.7, vol: 6, rim: '#b9ead9', rimA: 0.5, thread: 'rgba(12,38,42,.9)', gill: '#17514a' };
    fungus(mid, midGlow, w * 0.535, h * 0.92, h * 0.5, 2, o);
    fungus(mid, midGlow, w * 0.47, h * 0.92, h * 0.3, 5, { ...o, caps: 3 });
    fungus(mid, midGlow, w * 0.905, h * 0.94, h * 0.32, 13, { ...o, caps: 3 });
    ridge(mid, h * 0.83, h * 0.1, { seed: 14, wave: h * 0.2, sharp: true, fill: [0, h * 0.74, 0, h, ['#0d2a2e', '#071619']], texA: 0.6, vol: 6, light: '#86c2b4', lightA: 0.35, darkA: 0.6, rim: '#9ad2c2', rimA: 0.35 });

    // 台地：前哨站脚下的断崖，右侧斜坡是虫群来路
    const land = newLayer(w, h, k, P);
    land.dye = DUSK.cool;
    const cliff = [[bx - s * 6.6, h + 60], [bx - s * 6.2, G + s * 1.5], [bx - s * 5.6, G + s * 0.12], [bx - s * 5.2, G], [bx + s * 0.8, G], [bx + s * 1.4, G + s * 0.4], [bx + s * 2.6, G + s * 0.55], [w + 60, G + s * 0.2], [w + 60, h + 60]];
    mass(land, (g) => rough(g, cliff, s * 0.12, 8, 4), { fill: [0, G, 0, h, ['#2c4a49', '#12282b', '#050d10']], texA: 0.95, texB: 0.6, texScale: [0.8, 1.1], vol: s * 0.5, light: '#a5d6c6', lightA: 0.42, darkA: 0.85, rim: '#d7f3e4', rimA: 0.55, rimW: 1.3 });
    land.dye = null; // 平台是金属，不跟着夜色变
    mass(land, (g) => { g.moveTo(bx - s * 5.5, G - s * 0.1); g.lineTo(bx + s * 0.6, G - s * 0.1); g.lineTo(bx + s * 0.4, G + s * 0.26); g.lineTo(bx - s * 5.3, G + s * 0.26); g.closePath(); },
      { fill: [0, G - s * 0.1, 0, G + s * 0.26, ['#74848a', '#2e393e', '#12191d']], tex: 'metal', texA: 0.6, rim: '#e4f6f6', rimA: 0.7 });
    land.g.fillStyle = `rgba(${CYAN},.9)`;
    for (let i = 0; i < 10; i++) land.g.fillRect(bx - s * 5.1 + i * s * 0.58, G + s * 0.06, s * 0.24, Math.max(1, s * 0.05));
    T.base = bakeBase(s, Math.min(dpr, 2.5), 5.3, true);

    // 前景：近乎全黑的岩石和菌丝，框住画面
    const front = newLayer(w, h, Math.min(k, 1.5), P);
    front.dye = DUSK.cool;
    const near = { fill: [0, h * 0.7, 0, h, ['#0a1b1f', '#03090b']], texA: 0.7, texB: 0.4, vol: h * 0.03, light: '#5f938c', lightA: 0.3, darkA: 0.9, rim: '#8fc8b9', rimA: 0.35 };
    mass(front, (g) => rough(g, [[-60, h + 60], [-60, h * 0.83], [w * 0.1, h * 0.86], [w * 0.24, h * 0.925], [w * 0.42, h * 0.95], [w * 0.55, h * 1.0], [w * 0.62, h + 60]], h * 0.018, 3), near);
    mass(front, (g) => rough(g, [[w + 60, h + 60], [w + 60, h * 0.86], [w * 0.95, h * 0.9], [w * 0.88, h * 0.965], [w * 0.74, h * 0.99], [w * 0.7, h + 60]], h * 0.018, 5), near);

    Object.assign(T, { sky, far, farGlow, mid, midGlow, land, front });
    // 左侧压暗给标题让位，底部和顶部压角
    const shade = makeCanvas(256, 128);
    const g = shade.getContext('2d');
    g.fillStyle = rgradient(g, [0, 0, 256, 0, [[0, 'rgba(6,7,22,.82)'], [0.3, 'rgba(7,8,26,.68)'], [0.46, 'rgba(7,8,26,.36)'], [0.62, 'rgba(7,8,26,0)'], [0.93, 'rgba(7,8,26,0)'], [1, 'rgba(6,7,22,.4)']]]);
    g.fillRect(0, 0, 256, 128);
    g.fillStyle = rgradient(g, [0, 0, 0, 128, [[0, 'rgba(1,5,8,.45)'], [0.25, 'rgba(1,5,8,0)'], [0.8, 'rgba(1,5,8,0)'], [1, 'rgba(1,5,8,.6)']]]);
    g.fillRect(0, 0, 256, 128);
    T.shade = shade;
    // 探照灯锥
    const beam = makeCanvas(256, 96);
    const b = beam.getContext('2d');
    const img = b.createImageData(256, 96);
    for (let y = 0, i = 0; y < 96; y++) for (let x = 0; x < 256; x++, i += 4) {
      const u = x / 255;
      const v = Math.abs(y - 47.5) / (4 + u * 42);
      img.data[i] = 176; img.data[i + 1] = 236; img.data[i + 2] = 240;
      img.data[i + 3] = 255 * Math.pow(clamp(1 - v), 1.3) * Math.pow(1 - u, 1.5) * 0.75;
    }
    b.putImageData(img, 0, 0);
    T.beam = beam;
    T.bug = bakeBug(k);
  }

  /** 爬行体的甲壳贴图：r = 1 单位，朝左；腿逐帧另画 */
  function bakeBug(k) {
    const z = 44;
    const L = newLayer(z * 3.4, z * 1.7, Math.max(1.5, k), 6);
    const at = (p) => [z * 1.6 + p[0] * z, z * 1.35 + p[1] * z];
    const look = { tex: 'flesh', texScale: [0.25, 0.25], texA: 0.5, light: '#bfeede', lightA: 0.5, darkA: 0.8, rim: '#d2fff0', rimA: 0.7, rimW: 1.1 };
    const part = (pts, a, b) => { const p = pts.map(at); mass(L, (g) => blob(g, p), { ...look, fill: [0, 0, 0, z * 1.6, [a, b]], vol: z * 0.1, box: boxOf(p) }); };
    // 后翘的尾刺，躯干，然后从后往前压五片背甲
    part([[0.5, -0.5], [1.0, -0.62], [1.35, -0.98], [1.62, -1.02], [1.42, -0.72], [1.1, -0.32], [0.6, -0.24]], '#1c2f31', '#060d0f');
    part([[-0.9, -0.42], [-0.3, -0.62], [0.5, -0.6], [0.9, -0.4], [0.5, -0.18], [-0.3, -0.14], [-0.8, -0.24]], '#15201f', '#050a0c');
    for (let i = 4; i >= 0; i--) {
      const x = -0.52 + i * 0.31;
      const h = 0.44 - Math.abs(i - 1.4) * 0.07;
      part([[x - 0.26, -0.36], [x - 0.2, -0.5 - h * 0.62], [x + 0.06, -0.52 - h], [x + 0.42, -0.6 - h * 0.86], [x + 0.3, -0.5], [x + 0.18, -0.3]], '#1c3231', '#060d0f');
    }
    part([[-0.62, -0.62], [-0.98, -0.66], [-1.34, -0.44], [-1.5, -0.2], [-1.22, -0.27], [-0.86, -0.24], [-0.6, -0.34]], '#1f3534', '#070e10');
    part([[-1.16, -0.26], [-1.4, -0.12], [-1.46, 0.06], [-1.24, -0.06], [-0.92, -0.18]], '#3a4f4a', '#0d1719');
    const g = L.g;
    g.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 4; i++) { const [x, y] = at([-0.34 + i * 0.3, -0.42]); glow(g, EMBER, x, y, z * 0.24, 0.8); glow(g, AMBER, x, y, z * 0.09, 1); }
    for (let i = 0; i < 3; i++) { const [x, y] = at([-1.08 + i * 0.12, -0.46 - i * 0.03]); glow(g, AMBER, x, y, z * 0.075, 1); }
    return { L, z };
  }

  /** 虫群：甲壳贴图加六条交替迈动的细长节肢，朝左爬 */
  function crawler(ctx, x, y, r, t, seed) {
    const { L, z } = T.bug;
    const bob = Math.sin(t * 6 + seed * 9) * r * 0.05;
    ctx.save();
    ctx.translate(x, y);
    ctx.lineCap = ctx.lineJoin = 'round';
    const leg = (i, back) => {
      const p = t * 6 + seed * 9 + (i + back) * Math.PI + i * 0.4;
      const hx = (-0.45 + i * 0.42) * r;
      const fx = hx + (-0.85 + i * 0.82) * r + Math.cos(p) * r * 0.22 + back * r * 0.16;
      const fy = -Math.max(0, Math.sin(p)) * r * 0.24;
      const kx = mix(hx, fx, 0.62);
      const ky = -r * (1.02 - Math.abs(i - 1) * 0.1) + bob;
      for (const [w, style, o] of [[0.13, back ? '#071013' : '#0a1518', 0], [0.03, back ? 'rgba(120,180,170,.2)' : 'rgba(170,230,214,.5)', -0.03]]) {
        ctx.strokeStyle = style;
        ctx.lineWidth = Math.max(0.5, r * w);
        ctx.beginPath(); ctx.moveTo(hx, -r * 0.42 + bob); ctx.lineTo(kx, ky + o * r); ctx.stroke();
        ctx.lineWidth = Math.max(0.5, r * w * 0.6);
        ctx.beginPath(); ctx.moveTo(kx, ky + o * r); ctx.quadraticCurveTo(mix(kx, fx, 0.75), ky * 0.6, fx, fy); ctx.stroke();
      }
    };
    for (let i = 0; i < 3; i++) leg(i, 1);
    const f = r / z;
    const beat = 0.5 + 0.5 * Math.sin(t * 3 + seed * 20);
    ctx.drawImage(L.c, (-1.6 * z - L.pad) * f, (-1.35 * z - L.pad) * f + bob, (L.c.width / L.k) * f, (L.c.height / L.k) * f);
    for (let i = 0; i < 3; i++) leg(i, 0);
    ctx.globalCompositeOperation = 'lighter';
    glow(ctx, EMBER, r * 0.1, -r * 0.45, r * 1.15, 0.25 + 0.3 * beat);
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  /** 漂浮体：兜帽状的半透明外膜，里面吊着一串发光器官，长丝拖在身后 */
  function drifter(ctx, x, y, r, t, seed, a) {
    const p = t * 1.3 + seed * 19;
    const q = 1 + Math.sin(p) * 0.13;
    const W = r * 0.82 / q;
    const H = r * 1.35 * q;
    ctx.save();
    ctx.translate(x, y + Math.sin(p - 0.9) * r * 0.25);
    ctx.rotate(-0.42 + Math.sin(p * 0.5) * 0.08);
    ctx.lineCap = 'round';
    for (let i = 0; i < 7; i++) {
      const u = (i - 3) / 3;
      let px = u * W * 0.8;
      let py = r * 0.1;
      const len = r * (1.6 + hash(i + seed * 50) * 2.2);
      ctx.strokeStyle = i % 3 ? '#6fc9b4' : '#d98a62';
      for (let j = 0; j < 5; j++) { // 分段变细变淡，摆动逐段滞后
        const nx = px + Math.sin(p - j * 0.8 + i) * r * 0.16 + r * 0.1 * j * 0.5;
        const ny = py + len / 5;
        ctx.globalAlpha = a * 0.6 * (1 - j / 5.5);
        ctx.lineWidth = Math.max(0.4, r * 0.09 * (1 - j / 5.5));
        ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(nx, ny); ctx.stroke();
        px = nx; py = ny;
      }
    }
    ctx.globalAlpha = a * 0.8;
    ctx.fillStyle = '#0c2b30';
    ctx.beginPath();
    ctx.moveTo(-W, r * 0.3);
    ctx.bezierCurveTo(-W * 1.25, -H * 0.55, -W * 0.5, -H, W * 0.1, -H * 1.02);
    ctx.bezierCurveTo(W * 0.8, -H * 0.94, W * 1.15, -H * 0.4, W * 0.9, r * 0.12);
    ctx.lineTo(W * 0.62, r * 0.42); ctx.lineTo(W * 0.34, r * 0.08); ctx.lineTo(0, r * 0.5); ctx.lineTo(-W * 0.4, r * 0.1); ctx.lineTo(-W * 0.7, r * 0.52);
    ctx.fill();
    ctx.globalAlpha = a * 0.55;
    ctx.strokeStyle = '#a5ecd6';
    ctx.lineWidth = Math.max(0.5, r * 0.05);
    ctx.beginPath(); ctx.moveTo(-W, r * 0.3); ctx.bezierCurveTo(-W * 1.25, -H * 0.55, -W * 0.5, -H, W * 0.1, -H * 1.02); ctx.stroke();
    ctx.globalAlpha = a * 0.25;
    for (const u of [-0.45, 0.05, 0.5]) { ctx.beginPath(); ctx.moveTo(u * W, r * 0.12); ctx.quadraticCurveTo(u * W * 1.3, -H * 0.5, W * 0.1, -H * 0.98); ctx.stroke(); }
    ctx.globalCompositeOperation = 'lighter';
    glow(ctx, SPORE, 0, -H * 0.4, r * 1.7, a * 0.32);
    for (let i = 0; i < 3; i++) glow(ctx, i ? AMBER : '255,226,170', W * (0.1 - i * 0.16), -H * (0.62 - i * 0.24), r * (0.3 - i * 0.05), a * (0.75 + 0.25 * Math.sin(p * 2 - i)));
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  function drawTitle(ctx, w, h, t) {
    const dpr = ctx.getTransform ? Math.abs(ctx.getTransform().a) || 1 : 1;
    if (!T || T.key !== `${w}|${h}|${dpr}`) buildTitle(w, h, dpr);
    const { G, s, bx } = T;
    const [mist, warm, pale] = DUSK.fog.map(fogStrip);
    const pan = Math.sin(t * 0.07); // 缓慢横移，越近的层走得越多
    ctx.save();
    ctx.globalAlpha = 1;
    blit(ctx, T.sky, pan * 3);
    blit(ctx, T.far, pan * 7);
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.7 + 0.25 * Math.sin(t * 1.2);
    blit(ctx, T.farGlow, pan * 7);
    ctx.globalCompositeOperation = 'source-over';
    drawFog(ctx, mist, 0, w, h * 0.42, h * 0.5, h * 2.6, t * 6, 0.42);

    for (let i = 0; i < 7; i++) { // 天上漂来的一群
      const k = frac(hash(i * 5 + 2) + t * 0.0035 * (1 + hash(i)));
      const x = w * (1.04 - k * 0.22);
      const y = h * (0.1 + hash(i + 20) * 0.42) + Math.sin(t * 0.5 + i) * h * 0.012;
      drifter(ctx, x + pan * 9, y, h * (0.013 + hash(i + 9) * 0.02), t, hash(i + 3), 0.85 * smooth(k * 8) * smooth((1 - k) * 5));
    }

    blit(ctx, T.mid, pan * 11);
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.62 + 0.25 * Math.sin(t * 0.9);
    blit(ctx, T.midGlow, pan * 11);
    ctx.globalCompositeOperation = 'source-over';
    drawFog(ctx, pale, 0, w, h * 0.58, h * 0.36, h * 2.2, t * 9, 0.26);

    const px = pan * 15;
    // 探照灯从指挥舱扫向来敌
    ctx.globalCompositeOperation = 'lighter';
    for (const [ox, oy, a0, sw, len, a] of [[-0.2, -5.5, 0.3, 0.13, 9.5, 0.75], [-0.3, -3.1, 0.12, 0.1, 7, 0.5], [-1.7, -5.6, -2.0, 0.16, 9, 0.3]]) {
      ctx.save();
      ctx.translate(bx + px + ox * s, G + oy * s);
      ctx.rotate(a0 + Math.sin(t * 0.35 + oy) * sw);
      ctx.globalAlpha = a;
      ctx.drawImage(T.beam, 0, -s * 1.5, len * s, s * 3);
      ctx.restore();
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.save();
    ctx.translate(bx + px, G);
    ctx.scale(s, s);
    paintBase(ctx, T.base, t, { hpRatio: 1 });
    ctx.restore();
    blit(ctx, T.land, px);

    // 虫群：沿坡脊排开，剪影衬在雾上；越靠前越小，显得一路排到远处
    for (let i = 5; i >= 0; i--) {
      const r = s * (0.44 + i * 0.05 + hash(i + 2) * 0.1);
      const x = bx + px + s * (2.0 + i * 1.12 + hash(i) * 0.3) + Math.sin(t * 0.3 + i) * s * 0.15;
      crawler(ctx, x, G + s * (0.6 + (i % 2) * 0.1), r, t, hash(i + 5));
    }
    drawFog(ctx, warm, w * 0.6, w, G - s * 1.5, s * 3, h * 1.6, t * 8, 0.3);
    drawFog(ctx, pale, 0, w, h * 0.76, h * 0.26, h * 1.9, t * 15, 0.24);
    blit(ctx, T.front, pan * 24);
    crawler(ctx, w * 0.9 + pan * 24, h * 0.975, h * 0.075, t * 0.6, 0.31);

    ctx.globalAlpha = 1;
    ctx.drawImage(T.shade, 0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 34; i++) {
      const x = frac(hash(i) - t * 0.006 * (0.5 + hash(i + 7))) * w;
      const y = frac(hash(i + 60) - t * 0.008 * (0.4 + hash(i + 8))) * h;
      const quiet = x < w * 0.45 ? 0.35 : 1;
      glow(ctx, i % 4 ? DUSK.spore : AMBER, x, y, h * (0.003 + hash(i + 4) * 0.008), quiet * (0.45 + 0.3 * Math.sin(t * 1.4 + i)));
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  return { build, setStage, drawBack, drawHive, drawBase, drawVitals, drawFront, drawHiveFront, burrow, drawTitle };
})();
