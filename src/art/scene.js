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

  /** 横向能无缝滚动的有色雾带：把云图左右交叉淡化 */
  function fogStrip(color) {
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

  function paintSky(L, horizon, planet) {
    const { g, w, h, pad } = L;
    const full = [-pad, -pad, w + pad * 2, h + pad * 2];
    g.fillStyle = rgradient(g, [0, 0, 0, horizon, ['#02060a', '#04111a', '#0a2730', '#1c4a4c']]);
    g.fillRect(...full);
    // 星云
    const cloud = [fogStrip('#2c8f92'), fogStrip('#8a4a36')];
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
    for (let i = 0; i < 260; i++) {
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
      const { x, y, r, a } = planet;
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
    // 地平线上的霾
    g.fillStyle = rgradient(g, [0, horizon * 0.45, 0, horizon, ['rgba(40,110,108,0)', 'rgba(44,112,108,.34)', 'rgba(90,150,132,.42)']]);
    g.fillRect(-pad, horizon * 0.45, w + pad * 2, h);
  }

  // ---------- 地貌部件 ----------

  function ridge(L, y, amp, o) {
    const { w, pad, h } = L;
    const pts = [[-pad - 20, h + pad + 20]];
    for (let x = -pad - 20; x <= w + pad + 20; x += 4) {
      const n = fbm(x / o.wave + o.seed * 9.1, o.seed, 4096, 5, 11, o.sharp);
      pts.push([x, y - (n - 0.45) * amp * 2]);
    }
    pts.push([w + pad + 20, h + pad + 20]);
    mass(L, (g) => { pts.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](p[0], p[1])); g.closePath(); }, { ...o, box: [-pad, y - amp * 1.4, w + pad, h + pad] });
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
        q.strokeStyle = `rgba(${SPORE},.5)`;
        q.lineWidth = Math.max(0.5, H * 0.003);
        for (let j = -7; j <= 7; j++) {
          const u = j / 7.6;
          q.globalAlpha = 0.85 - Math.abs(u) * 0.5;
          q.beginPath();
          q.moveTo(cx + u * W * 0.9, ay + D * (0.09 + 0.1 * (1 - u * u)));
          q.quadraticCurveTo(cx + u * W * 0.55, ay + D * 0.2, mix(cx, ax, 0.8) + u * W * 0.14, ay + D * 0.4);
          q.stroke();
        }
        glow(q, SPORE, cx, ay + D * 0.22, W * 1.0, 0.42, D * 0.55);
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
        if (emit && rnd() < 0.5) { emit.g.globalCompositeOperation = 'lighter'; glow(emit.g, SPORE, sx + (rnd() - 0.5) * 6, sy + len, H * 0.018, 0.8); emit.g.globalCompositeOperation = 'source-over'; }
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
          glow(emit.g, SPORE, cx + u * W, ay - D * (0.1 + v * 0.7 * (1 - u * u)), H * (0.008 + rnd() * 0.012), 0.5 + rnd() * 0.4);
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

  // ---------- 战场 ----------

  let B = null; // 战场的全部预渲染
  let SHARED = null;
  function shared() {
    if (!SHARED) {
      SHARED = { mist: fogStrip('#5aa39d'), warm: fogStrip('#a8543c'), pale: fogStrip('#a9c9c4') };
      const smoke = makeCanvas(64, 64);
      const g = smoke.getContext('2d');
      for (const [x, y, d] of [[-6, 4, 60], [10, 8, 56], [2, -8, 64], [14, -4, 50], [0, 14, 50], [4, 4, 56]]) g.drawImage(glowSprite('255,255,255'), x, y, d, d);
      g.globalCompositeOperation = 'source-in';
      g.fillStyle = rgradient(g, [0, 0, 64, 64, ['#b4b6ae', '#6f7675', '#2b3335']]);
      g.fillRect(0, 0, 64, 64);
      g.globalCompositeOperation = 'source-atop';
      g.globalAlpha = 0.22;
      g.drawImage(textures().cloud, 60, 60, 120, 120, 0, 0, 64, 64);
      SHARED.smoke = smoke;
    }
    return SHARED;
  }

  function build(opt) {
    const key = JSON.stringify(opt);
    if (B && B.key === key) return;
    const { w, h, dpr, s, fieldX, fieldTop, groundY, cols, rows } = opt;
    const k = Math.min(dpr, 2, 2200 / w); // 限制图层像素量，桌面高分屏不至于吃太多内存
    const right = fieldX + cols * s;
    const H = groundY;
    B = { ...opt, key, right };

    // 远层：天空、行星、远山拱
    const far = newLayer(w, h, Math.min(k, 1.5), 24);
    paintSky(far, H, { x: fieldX + cols * s * 0.6, y: H * 0.36, r: H * 0.34, a: 0.8 });
    const hazeFill = (y0, a, b) => [0, y0, 0, H, [a, b]];
    ridge(far, H * 0.74, H * 0.2, { seed: 4, wave: 90, sharp: true, fill: hazeFill(H * 0.55, '#1b4348', '#3a6c68'), texA: 0.35, vol: 5, light: '#8fc7bd', lightA: 0.3, darkA: 0.25 });
    arch(far, fieldX + s * 3.0, H * 0.96, H * 0.72, H * 0.6, 3, { fill: hazeFill(H * 0.35, '#15353b', '#33605d'), texA: 0.5, texB: 0.3, vol: 9, light: '#a8d8cb', lightA: 0.34, darkA: 0.45, rim: '#cfeadb', rimA: 0.35 });
    hive(far, null, right - s * 3.4, H, H * 0.42, H * 0.58, 8, { fill: hazeFill(H * 0.4, '#163439', '#335a57'), texA: 0.5, light: '#a8d8cb', lightA: 0.25, darkA: 0.4, rim: '#c5e2d2', rimA: 0.25 });

    // 中近层
    const near = newLayer(w, h, k, 24);
    const flora = newLayer(w, h, 1, 0);
    const spores = newLayer(w, h, 1, 0);
    const mid = { fill: [0, H * 0.2, 0, H, ['#0e2a30', '#0b2328', '#1a403f']], texA: 0.55, light: '#7fb8ac', lightA: 0.4, darkA: 0.7, vol: 6, rim: '#a5d9c9', rimA: 0.45, thread: 'rgba(14,42,46,.9)', gill: '#17514a' };
    fungus(near, flora, fieldX + s * 0.9, H * 1.02, H * 0.62, 2, mid);
    fungus(near, spores, fieldX + s * 5.6, H * 1.02, H * 0.42, 5, { ...mid, caps: 3 });
    fungus(near, flora, fieldX + s * 7.0, H * 1.02, H * 0.56, 9, mid);
    fungus(near, spores, right - s * 2.2, H * 1.02, H * 0.46, 13, { ...mid, caps: 3 });
    ridge(near, H * 0.93, H * 0.12, { seed: 9, wave: 60, sharp: true, fill: [0, H * 0.8, 0, H, ['#0b2327', '#08191c']], texA: 0.6, vol: 5, light: '#7fb8ac', lightA: 0.35, darkA: 0.6, rim: '#8cc4b5', rimA: 0.35 });

    // 左侧裂谷岩壁，只在基地后面露一点
    const wall = [[-60, -40], [fieldX - s * 1.0, -40], [fieldX - s * 1.35, H * 0.14], [fieldX - s * 0.5, H * 0.34], [fieldX - s * 0.75, H * 0.62], [fieldX + s * 0.1, H * 0.86], [fieldX + s * 0.4, H + 20], [-60, H + 20]];
    const rock = { fill: [0, 0, 0, H, ['#061217', '#0c2226', '#0a1a1d']], texA: 0.75, texB: 0.5, texScale: [0.6, 1.2], vol: 14, light: '#5f938c', lightA: 0.3, darkA: 0.85, rim: '#86bdb0', rimA: 0.12 };
    mass(near, (g) => rough(g, wall, s * 0.24, 4), rock);

    bakeMaw(near, right, s, H, w);
    bakeGround(near, opt, right);

    // 场地：压暗、列带、格点
    const g = near.g;
    const dim = makeCanvas(64, 64);
    const q = dim.getContext('2d');
    q.fillStyle = '#000';
    q.fillRect(14, 16, 36, 48);
    const soft = blurred(blurred(dim, 5), 4);
    g.save();
    g.beginPath(); g.rect(-30, -30, w + 60, H + 30); g.clip();
    g.globalAlpha = 0.66;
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
    B.base = bakeBase(s, Math.min(dpr, 2.5), Math.max(4.4, fieldX / s + 0.3), false);
    const rnd = seeded(90);
    B.motes = Array.from({ length: 26 }, () => ({ x: rnd(), y: rnd(), v: 0.4 + rnd(), p: rnd() * TAU, r: 0.6 + rnd() * 1.2, warm: rnd() < 0.3 }));
  }

  /** 右侧巢穴：岩壁上被蛀开的隧道口，一圈圈骨肋往里退，上方是飞行种出入的孔洞 */
  function bakeMaw(L, right, s, H, w) {
    const span = Math.max(w - right, s * 1.6);
    const cx = right + Math.max(span * 0.62, Math.min(span * 0.8, s * 1.9));
    const cy = H + s * 0.1; // 拱口落在地面上
    const rx = Math.min(cx - right - s * 0.1, s * 1.75);
    const ry = H * 0.47;
    const arc = (k, wob, seed, dx = 0) => { // 不对称的拱形，下端开口在地面
      const pts = [];
      for (let i = 0; i <= 14; i++) {
        const a = Math.PI + (i / 14) * Math.PI;
        const j = 1 + (hash(i * 3.1 + seed) - 0.5) * wob;
        const lean = Math.sin(a) * rx * 0.16;
        pts.push([cx + dx + Math.cos(a) * rx * k * j + lean, cy + Math.sign(Math.sin(a)) * Math.pow(Math.abs(Math.sin(a)), 0.8) * ry * k * j]);
      }
      return pts;
    };
    const shell = [[w + 60, -40], [right + s * 1.0, -40], [right + s * 0.3, H * 0.1], [right + s * 0.5, H * 0.25], [right - s * 0.05, H * 0.42], [right - s * 0.15, H * 0.66], [right - s * 0.6, H * 0.88], [right - s * 1.4, H + 20], [w + 60, H + 20]];
    const rock = { fill: [0, 0, 0, H, ['#0a1b1f', '#101f20', '#1a1715']], texA: 0.85, texB: 0.55, texScale: [0.7, 1.1], vol: 13, light: '#6d9a90', lightA: 0.36, darkA: 0.85, rim: '#8fbfb0', rimA: 0.42 };
    mass(L, (g) => rough(g, shell, s * 0.22, 11), rock);

    // 覆在岩石上的角质：从拱口放射出去的筋膜
    const g = L.g;
    const skin = arc(1.34, 0.16, 5);
    mass(L, (q) => blob(q, [...skin, [cx + rx * 1.4, H + 30], [cx - rx * 1.5, H + 30]]), { fill: [cx - rx * 1.3, 0, cx, 0, ['#172021', '#2a1c18', '#3a1c15']], tex: 'flesh', texScale: [0.55, 0.4], texA: 0.8, vol: s * 0.22, light: '#e0a58c', lightA: 0.3, darkA: 0.9, rim: '#d8b8a4', rimA: 0.3, box: boxOf(skin, s * 0.5) });

    const E = newLayer(w - (right - s * 2.6) + 4, H + s, 1, 0);
    const gx0 = right - s * 2.6;
    const e = E.g;
    e.translate(-gx0, 0);
    e.globalCompositeOperation = 'lighter';

    // 隧道：由外到内逐层变亮的骨肋，中间夹着黑色空隙
    const steps = [[1.08, '#6d5140', '#1d110d'], [0.9, '#7c5038', '#2a130c'], [0.73, '#96502c', '#3a160a'], [0.57, '#bb5a28', '#521c0a'], [0.42, '#de7430', '#7a2a0c']];
    steps.forEach(([k, a, b], i) => {
      const dx = i * rx * 0.05;
      const out = arc(k, 0.13, i * 4 + 1, dx);
      const inn = arc(k * 0.86, 0.1, i * 4 + 2, dx);
      const box = boxOf(out, 8);
      box[3] = H + s * 0.2;
      mass(L, (q) => { blob(q, out, false); blob(q, [...inn].reverse(), false, true); q.closePath(); },
        { fill: [cx - rx * k, H - ry * k, cx + rx * k * 0.6, H, [a, b]], tex: 'flesh', texScale: [0.3, 0.3], texA: 0.7, vol: Math.max(2.5, s * 0.1 * k), light: '#ffdcb8', lightA: 0.5, dark: '#060202', darkA: 0.9, rim: '#ffe2c4', rimA: 0.35, box });
      g.fillStyle = rgradient(g, [0, H - ry * k, 0, H, ['#070303', ['#140604', '#260a05', '#4a1407', '#7a2409', '#d85a1c'][i]]]);
      g.beginPath(); blob(g, inn, false); g.closePath(); g.fill();
      e.save();
      e.beginPath(); blob(e, inn, false); e.closePath(); e.clip();
      glow(e, EMBER, cx + dx, H - ry * k * 0.25, rx * k * 1.2, 0.16 + i * 0.07, ry * k * 0.8);
      if (i === 4) { glow(e, AMBER, cx + dx, H - ry * 0.08, rx * 0.5, 0.9, ry * 0.4); glow(e, '255,240,205', cx + dx, H - ry * 0.05, rx * 0.26, 0.8, ry * 0.24); }
      e.restore();
    });
    // 从拱顶倒垂下来的骨刺
    for (let i = 0; i < 7; i++) {
      const a = Math.PI * (1.12 + i * 0.115);
      const ex = cx + Math.cos(a) * rx * 0.95 + Math.sin(a) * rx * 0.15;
      const ey = cy - Math.pow(-Math.sin(a), 0.8) * ry * 0.95;
      const len = s * (0.3 + hash(i + 2) * 0.42);
      const th = s * (0.05 + hash(i + 9) * 0.035);
      const tx = ex + s * 0.05 + (cx - ex) * 0.12;
      mass(L, (q) => { q.moveTo(ex - th, ey - th); q.quadraticCurveTo(ex - th * 0.6, ey + len * 0.6, tx, ey + len); q.quadraticCurveTo(ex + th * 1.1, ey + len * 0.45, ex + th, ey - th); q.closePath(); },
        { fill: [0, ey, 0, ey + len, ['#4a3529', '#a88a6c', '#ecd6ae']], vol: th * 0.8, light: '#fff0d4', lightA: 0.4, dark: '#1a0705', darkA: 0.7, box: [ex - th * 3, ey - th * 2, ex + th * 3 + s * 0.2, ey + len + 3] });
    }

    // 上方的孔洞：大小不一，边缘有一圈隆起
    const pores = [[0.5, 0.42, 0.34], [1.35, 0.33, 0.24], [1.15, 0.47, 0.17], [0.95, 0.2, 0.27], [1.75, 0.17, 0.3], [0.62, 0.3, 0.13], [2.2, 0.36, 0.26], [1.5, 0.07, 0.16]];
    const roots = [];
    pores.forEach(([dx, fy, rr], i) => {
      const x = right + dx * s;
      const y = H * fy;
      const R = rr * s;
      const ringPts = (k, wob) => Array.from({ length: 11 }, (_, j) => {
        const a = (j / 11) * TAU;
        const q = R * k * (1 + (hash(j + i * 13) - 0.5) * wob);
        return [x + Math.cos(a) * q * 0.86, y + Math.sin(a) * q * 1.08];
      });
      const outer = ringPts(1.55, 0.3);
      mass(L, (q) => blob(q, outer), { fill: [x - R, y - R, x + R, y + R, ['#4b3329', '#2a1814', '#120a09']], tex: 'flesh', texScale: [0.3, 0.3], texA: 0.7, vol: Math.max(2, R * 0.4), light: '#ffc9ab', lightA: 0.4, darkA: 0.9, rim: '#e8c0a6', rimA: 0.3, box: boxOf(outer) });
      const hole = ringPts(0.95, 0.3);
      const hg = g.createRadialGradient(x + R * 0.2, y + R * 0.4, 0, x, y, R * 1.1);
      hg.addColorStop(0, '#8a2c10'); hg.addColorStop(0.55, '#3a0f08'); hg.addColorStop(1, '#0a0303');
      g.fillStyle = hg;
      g.beginPath(); blob(g, hole); g.fill();
      e.save(); e.beginPath(); blob(e, hole); e.clip();
      glow(e, EMBER, x + R * 0.15, y + R * 0.4, R * 1.5, 0.9); glow(e, AMBER, x + R * 0.2, y + R * 0.55, R * 0.8, 0.9);
      e.restore();
      glow(e, EMBER, x, y, R * 3.2, 0.3);
      if (i < 6 && i !== 2) roots.push([x - R * 0.6, y + R * 0.5, Math.PI * (0.98 - (i % 3) * 0.1), s * (0.55 + hash(i + 30) * 0.5)]);
    });
    roots.push([cx - rx * 1.12, H - ry * 0.55, Math.PI * 1.05, s * 0.9], [cx - rx * 1.2, H - ry * 0.25, Math.PI * 0.98, s * 0.75]);

    // 沿地面和岩壁渗出去的光脉
    glow(e, EMBER, right - s * 0.2, H, s * 2.4, 0.5, s * 0.5);
    glow(e, EMBER, cx, H - ry * 0.4, rx * 2.1, 0.3, ry * 1.2);
    const rnd = seeded(17);
    for (let i = 0; i < 18; i++) {
      const a = Math.PI * (1.02 + rnd() * 0.8);
      let x = cx + Math.cos(a) * rx * 1.12;
      let y = cy + Math.sin(a) * ry * 1.05;
      let dir = a + (rnd() - 0.5) * 0.6;
      const n = 6 + Math.floor(rnd() * 9);
      e.lineCap = 'round';
      e.strokeStyle = `rgb(${EMBER})`;
      for (let j = 0; j < n; j++) {
        dir += (rnd() - 0.5) * 0.9;
        const nx = x + Math.cos(dir) * s * 0.12;
        const ny = y + Math.sin(dir) * s * 0.12;
        const f = 1 - j / n;
        e.globalAlpha = f * 0.42;
        e.lineWidth = Math.max(0.5, s * 0.035 * f);
        e.beginPath(); e.moveTo(x, y); e.lineTo(nx, ny); e.stroke();
        x = nx; y = ny;
      }
    }
    E.x = gx0;
    B.maw = { E, cx, cy, rx, ry, roots };
  }

  function bakeGround(L, { w, h, s, fieldX, groundY: G }, right) {
    const { g, pad } = L;
    const k = L.k;
    const depth = h - G;
    const top = [[-pad - 10, G]];
    for (let x = -pad; x <= w + pad; x += 5) top.push([x, G + Math.abs(wobble(x / 14, 6)) * s * 0.05]);
    mass(L, (q) => { top.forEach((p, i) => q[i ? 'lineTo' : 'moveTo'](p[0], p[1])); q.lineTo(w + pad + 10, h + pad + 10); q.lineTo(-pad - 10, h + pad + 10); q.closePath(); },
      { fill: [0, G, 0, h + pad, ['#2b4543', '#142628', '#060d10']], texA: 0.95, texB: 0.55, texScale: [1.3, 0.55], vol: Math.max(4, s * 0.16), light: '#b5dccb', lightA: 0.45, darkA: 0.2, rim: '#d4efdf', rimA: 0.55, rimW: 1.2, box: [-pad, G - 6, w + pad, h + pad] });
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

  /** 巢穴的触须和火星：动得快，要每帧画，盖在背景上 */
  function drawHive(ctx, t, { danger = 0, wave = 0 }) {
    if (!B) return;
    const dt = clamp(t - mood.t, 0, 0.1);
    mood.t = t;
    mood.rage += (clamp(danger * 0.75 + Math.min(1, wave / 15) * 0.35) - mood.rage) * (1 - Math.exp(-dt * 1.2));
    mood.sway += dt * (1 + mood.rage * 1.4);
    mood.spark += dt * (1 + mood.rage);
    const { s } = B;
    const { cx, cy, rx, ry } = B.maw;
    const { rage } = mood;

    // 孔洞和门缘探出来的触须：一条由粗到细的带子。波从根部传向末梢，根部不动，越往外摆得越开
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const N = 12;
    B.maw.roots.forEach(([bx, by, dir, len0], i) => {
      const step = (len0 * (1.08 + rage * 0.3)) / N;
      const pts = [];
      let x = bx; let y = by;
      for (let q = 0; q <= N; q++) {
        const u = q / N;
        const wave = Math.sin(mood.sway * 1.1 + i * 1.9 - u * 3.4) * 0.8 + Math.sin(mood.sway * 0.47 + i * 2.7 - u * 1.8) * 0.4;
        const a = dir + u * (wave * (0.75 + rage * 0.25) + (i % 2 ? 0.35 : -0.3)); // 末项是各自天生的弯
        const half = s * (0.056 * Math.pow(1 - u, 0.8) + 0.008);
        pts.push([x, y, -Math.sin(a) * half, Math.cos(a) * half]);
        x += Math.cos(a) * step; y += Math.sin(a) * step;
      }
      const curve = (list) => { // 过各段中点的平滑曲线
        for (let q = 1; q < list.length - 1; q++) ctx.quadraticCurveTo(list[q][0], list[q][1], (list[q][0] + list[q + 1][0]) / 2, (list[q][1] + list[q + 1][1]) / 2);
        ctx.lineTo(...list[list.length - 1]);
      };
      const side = (k) => pts.map(([px, py, nx, ny]) => [px + nx * k, py + ny * k]);
      const [one, two, lit] = [side(1), side(-1).reverse(), side(0.45)];
      ctx.beginPath(); ctx.moveTo(...one[0]); curve(one); ctx.lineTo(...two[0]); curve(two); ctx.closePath();
      ctx.fillStyle = '#2a1410'; ctx.fill();
      ctx.strokeStyle = '#0d0605'; ctx.lineWidth = Math.max(0.5, s * 0.014); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(...lit[0]); curve(lit);
      ctx.strokeStyle = 'rgba(224,122,84,.6)'; ctx.lineWidth = Math.max(0.5, s * 0.018); ctx.stroke();
      const tip = pts[N];
      ctx.globalCompositeOperation = 'lighter';
      glow(ctx, AMBER, tip[0], tip[1], s * 0.15, 0.5 + rage * 0.4);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
    });

    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 22; i++) { // 裂口喷出的火星，越危险越多，多出来的慢慢亮起
      const k = frac(mood.spark * (0.09 + hash(i) * 0.08) + hash(i + 40));
      const x = cx - rx * 0.5 - k * s * (1.5 + hash(i + 3) * 3.5) + Math.sin(t + i) * s * 0.15;
      const y = cy - ry * hash(i + 7) * 0.8 - k * s * (0.6 + hash(i + 8) * 1.6);
      glow(ctx, i % 3 ? EMBER : AMBER, x, y, s * (0.05 + hash(i + 5) * 0.06), Math.sin(k * Math.PI) * 0.8 * clamp(13 + rage * 10 - i));
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  function drawBack(ctx, t) {
    if (!B) return;
    const { w, h, s, fieldX, groundY: G, right } = B;
    const sh = shared();
    const { rage } = mood;
    ctx.globalAlpha = 1;
    blit(ctx, B.far, Math.sin(t * 0.05) * 6, 0);
    drawFog(ctx, sh.mist, 0, w, G * 0.42, G * 0.62, G * 2.6, t * 5, 0.34);
    blit(ctx, B.near);

    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.42 + 0.2 * Math.sin(t * 0.9);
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
    glow(ctx, EMBER, cx, cy - ry * 0.35, rx * (2.2 + rage * 1.6), rage * (0.18 + 0.2 * beat), ry * 1.5);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;

    ctx.globalCompositeOperation = 'lighter';
    // 飘在场地上的飞行孢子，压得很淡
    for (const m of B.motes) {
      const x = frac(m.x - t * 0.006 * m.v) * w;
      const y = frac(m.y - t * 0.004 * m.v) * G + Math.sin(t * 0.6 + m.p) * s * 0.2;
      glow(ctx, SPORE, x, y, s * 0.05 * m.r + 1, 0.3 + 0.2 * Math.sin(t * 1.3 + m.p));
    }
    ctx.globalCompositeOperation = 'source-over';
    drawFog(ctx, sh.warm, right - s * 2, w, G - s * 1.7, s * 2.2, s * 9, -t * 9, 0.16 + rage * 0.2);
    drawFog(ctx, sh.mist, fieldX * 0.2, w, G - s * 1.2, s * 1.7, s * 16, t * 7, 0.12);
    ctx.globalAlpha = 1;
  }

  function drawFront(ctx, t) {
    if (!B) return;
    const { w, h, s, groundY: G } = B;
    const sh = shared();
    drawFog(ctx, sh.pale, 0, w, G - s * 0.45, s * 1.35, s * 14, t * 13, 0.13);
    ctx.globalCompositeOperation = 'lighter';
    for (const m of B.motes) {
      if (m.p > 3.4) continue;
      const x = frac(m.y * 3 - t * 0.016 * m.v) * (w + 20) - 10;
      const y = frac(m.x * 5 + t * 0.005 * m.v) * h;
      glow(ctx, m.warm ? AMBER : '190,230,225', x, y, 1.2 + m.r * s * 0.035, 0.2 + 0.1 * Math.sin(t + m.p));
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  // ---------- 前哨基地 ----------
  // 单位是格：x 向右、0 在场地左缘；y 向上为负、0 在地面

  const CORE = { x: -1.12, y: -1.98, r: 0.4 };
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
      const smoke = shared().smoke;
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
    const rgb = crit > 0.5 ? '255,78,52' : CYAN;
    const hot = crit > 0.5 ? '255,226,196' : '236,255,255';
    // 外圈 20 段刻度就是血量，从正上方顺时针
    const N = 20;
    const step = TAU / N;
    for (let i = 0; i < N; i++) {
      const a = -Math.PI / 2 + i * step + 0.045;
      const f = clamp(hp * N - i);
      arc(ctx, 0.585, a, a + step - 0.09, Math.max(0.06, 2 * px), f > 0 ? `rgba(${rgb},${0.35 + 0.65 * f})` : 'rgba(80,110,118,.28)');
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

    if (st.lastStandReady) { // 最后防线就绪：环外的青色充能弧，和触发血量的刻痕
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
      const a = -Math.PI / 2 + clamp(st.lastStandRatio === undefined ? 0.5 : st.lastStandRatio) * TAU;
      ctx.save();
      ctx.translate(CORE.x, CORE.y); ctx.rotate(a);
      ctx.fillStyle = '#eaffff';
      ctx.beginPath(); ctx.moveTo(0.63, 0); ctx.lineTo(0.8, -0.085); ctx.lineTo(0.8, 0.085); ctx.fill();
      ctx.restore();
    }
  }

  function drawBase(ctx, t, st) {
    if (!B) return;
    ctx.save();
    ctx.translate(B.fieldX, B.groundY);
    ctx.scale(B.s, B.s);
    paintBase(ctx, B.base, t, st || {});
    ctx.restore();
  }

  // ---------- 主界面 ----------

  let T = null;
  function buildTitle(w, h, dpr) {
    const k = Math.min(dpr, 2, 2200 / w); // 限制图层像素量，桌面高分屏不至于吃太多内存
    const P = 26;
    T = { key: `${w}|${h}|${dpr}`, w, h };
    const G = h * 0.8; // 前哨站所在台地
    const s = Math.min(h * 0.082, w * 0.046);
    const bx = w * 0.755;
    T.G = G; T.s = s; T.bx = bx;

    const sky = newLayer(w, h, Math.min(k, 1.5), P);
    paintSky(sky, h * 0.82, { x: w * 0.7, y: h * 0.34, r: Math.min(h * 0.39, w * 0.2), a: 1 });

    const far = newLayer(w, h, Math.min(k, 1.5), P);
    const farGlow = newLayer(w, h, 1, P);
    const haze = (y0, a, b) => [0, y0, 0, h * 0.84, [a, b]];
    ridge(far, h * 0.67, h * 0.16, { seed: 4, wave: h * 0.24, sharp: true, fill: haze(h * 0.5, '#1a434a', '#3f7470'), texA: 0.4, vol: 5, light: '#9fd2c6', lightA: 0.3, darkA: 0.25 });
    arch(far, w * 0.44, h * 0.8, h * 0.62, h * 0.45, 6, { fill: haze(h * 0.35, '#153a41', '#356663'), texA: 0.5, texB: 0.3, vol: 9, light: '#a8d8cb', lightA: 0.36, darkA: 0.5, rim: '#d5f0e2', rimA: 0.4 });
    hive(far, farGlow, w * 0.965, h * 0.84, h * 0.4, h * 0.72, 8, { fill: haze(h * 0.2, '#0a2229', '#234a49'), texA: 0.55, light: '#a8d8cb', lightA: 0.3, darkA: 0.55, rim: '#d5f0e2', rimA: 0.35 });
    hive(far, farGlow, w * 0.865, h * 0.84, h * 0.2, h * 0.36, 21, { fill: haze(h * 0.4, '#17393f', '#386663'), texA: 0.5, light: '#a8d8cb', lightA: 0.3, darkA: 0.45, rim: '#d5f0e2', rimA: 0.3 });

    const mid = newLayer(w, h, k, P);
    const midGlow = newLayer(w, h, 1, P);
    const o = { fill: [0, h * 0.3, 0, h * 0.9, ['#0c272d', '#0a2126', '#173b3b']], texA: 0.55, light: '#86c2b4', lightA: 0.42, darkA: 0.7, vol: 6, rim: '#b9ead9', rimA: 0.5, thread: 'rgba(12,38,42,.9)', gill: '#17514a' };
    fungus(mid, midGlow, w * 0.535, h * 0.92, h * 0.5, 2, o);
    fungus(mid, midGlow, w * 0.47, h * 0.92, h * 0.3, 5, { ...o, caps: 3 });
    fungus(mid, midGlow, w * 0.905, h * 0.94, h * 0.32, 13, { ...o, caps: 3 });
    ridge(mid, h * 0.83, h * 0.1, { seed: 14, wave: h * 0.2, sharp: true, fill: [0, h * 0.74, 0, h, ['#0d2a2e', '#071619']], texA: 0.6, vol: 6, light: '#86c2b4', lightA: 0.35, darkA: 0.6, rim: '#9ad2c2', rimA: 0.35 });

    // 台地：前哨站脚下的断崖，右侧斜坡是虫群来路
    const land = newLayer(w, h, k, P);
    const cliff = [[bx - s * 6.6, h + 60], [bx - s * 6.2, G + s * 1.5], [bx - s * 5.6, G + s * 0.12], [bx - s * 5.2, G], [bx + s * 0.8, G], [bx + s * 1.4, G + s * 0.4], [bx + s * 2.6, G + s * 0.55], [w + 60, G + s * 0.2], [w + 60, h + 60]];
    mass(land, (g) => rough(g, cliff, s * 0.12, 8, 4), { fill: [0, G, 0, h, ['#2c4a49', '#12282b', '#050d10']], texA: 0.95, texB: 0.6, texScale: [0.8, 1.1], vol: s * 0.5, light: '#a5d6c6', lightA: 0.42, darkA: 0.85, rim: '#d7f3e4', rimA: 0.55, rimW: 1.3 });
    mass(land, (g) => { g.moveTo(bx - s * 5.5, G - s * 0.1); g.lineTo(bx + s * 0.6, G - s * 0.1); g.lineTo(bx + s * 0.4, G + s * 0.26); g.lineTo(bx - s * 5.3, G + s * 0.26); g.closePath(); },
      { fill: [0, G - s * 0.1, 0, G + s * 0.26, ['#74848a', '#2e393e', '#12191d']], tex: 'metal', texA: 0.6, rim: '#e4f6f6', rimA: 0.7 });
    land.g.fillStyle = `rgba(${CYAN},.9)`;
    for (let i = 0; i < 10; i++) land.g.fillRect(bx - s * 5.1 + i * s * 0.58, G + s * 0.06, s * 0.24, Math.max(1, s * 0.05));
    T.base = bakeBase(s, Math.min(dpr, 2.5), 5.3, true);

    // 前景：近乎全黑的岩石和菌丝，框住画面
    const front = newLayer(w, h, Math.min(k, 1.5), P);
    const near = { fill: [0, h * 0.7, 0, h, ['#0a1b1f', '#03090b']], texA: 0.7, texB: 0.4, vol: h * 0.03, light: '#5f938c', lightA: 0.3, darkA: 0.9, rim: '#8fc8b9', rimA: 0.35 };
    mass(front, (g) => rough(g, [[-60, h + 60], [-60, h * 0.83], [w * 0.1, h * 0.86], [w * 0.24, h * 0.925], [w * 0.42, h * 0.95], [w * 0.55, h * 1.0], [w * 0.62, h + 60]], h * 0.018, 3), near);
    mass(front, (g) => rough(g, [[w + 60, h + 60], [w + 60, h * 0.86], [w * 0.95, h * 0.9], [w * 0.88, h * 0.965], [w * 0.74, h * 0.99], [w * 0.7, h + 60]], h * 0.018, 5), near);

    Object.assign(T, { sky, far, farGlow, mid, midGlow, land, front });
    // 左侧压暗给标题让位，底部和顶部压角
    const shade = makeCanvas(256, 128);
    const g = shade.getContext('2d');
    g.fillStyle = rgradient(g, [0, 0, 256, 0, [[0, 'rgba(2,8,12,.86)'], [0.3, 'rgba(2,9,13,.74)'], [0.46, 'rgba(2,9,13,.42)'], [0.62, 'rgba(2,9,13,0)'], [0.93, 'rgba(2,9,13,0)'], [1, 'rgba(2,8,12,.4)']]]);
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
    const sh = shared();
    const pan = Math.sin(t * 0.07); // 缓慢横移，越近的层走得越多
    ctx.save();
    ctx.globalAlpha = 1;
    blit(ctx, T.sky, pan * 3);
    blit(ctx, T.far, pan * 7);
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.7 + 0.25 * Math.sin(t * 1.2);
    blit(ctx, T.farGlow, pan * 7);
    ctx.globalCompositeOperation = 'source-over';
    drawFog(ctx, sh.mist, 0, w, h * 0.42, h * 0.5, h * 2.6, t * 6, 0.42);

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
    drawFog(ctx, sh.pale, 0, w, h * 0.58, h * 0.36, h * 2.2, t * 9, 0.26);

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
    drawFog(ctx, sh.warm, w * 0.6, w, G - s * 1.5, s * 3, h * 1.6, t * 8, 0.3);
    drawFog(ctx, sh.pale, 0, w, h * 0.76, h * 0.26, h * 1.9, t * 15, 0.24);
    blit(ctx, T.front, pan * 24);
    crawler(ctx, w * 0.9 + pan * 24, h * 0.975, h * 0.075, t * 0.6, 0.31);

    ctx.globalAlpha = 1;
    ctx.drawImage(T.shade, 0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 34; i++) {
      const x = frac(hash(i) - t * 0.006 * (0.5 + hash(i + 7))) * w;
      const y = frac(hash(i + 60) - t * 0.008 * (0.4 + hash(i + 8))) * h;
      const quiet = x < w * 0.45 ? 0.35 : 1;
      glow(ctx, i % 4 ? SPORE : AMBER, x, y, h * (0.003 + hash(i + 4) * 0.008), quiet * (0.45 + 0.3 * Math.sin(t * 1.4 + i)));
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  return { build, drawBack, drawHive, drawBase, drawFront, drawTitle };
})();
