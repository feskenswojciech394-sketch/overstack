/*
 * 敌人的画法。
 *
 * 身体不是平面图形，而是一台很小的软件雕刻机（Sculpt）塑出来的：用椭球和锥管堆形体，
 * 逐像素算高度、法线、遮挡和高光，再叠上发光。半透明的膜、触手用普通 Canvas 画。
 * 这些活只在烘帧时做一次，烘好的循环帧存成贴图；游戏里每只敌人每帧只是一两次贴图。
 * 烘帧放在后台线程里（把本函数自己的源码交给 Worker 再跑一份）；开不了线程就趁空闲慢慢烘。
 *
 * 坐标约定：以体型半径为 1，中心 (0,0)，脸朝左，地面怪脚底 y=1，z 朝观众。
 */
var Foes = (function build(isWorker) {
  'use strict';
  const TAU = Math.PI * 2;
  const { sin, cos, abs, min, max, sqrt, floor, ceil, hypot, atan2, PI } = Math;
  const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, k) => a + (b - a) * k;
  const smooth = (k) => { k = clamp(k); return k * k * (3 - 2 * k); };
  const frac = (v) => v - floor(v);
  const wave = (p) => sin(p * TAU);

  // ---------- 颜色 ----------
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
  const css = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
  const INK = [5, 9, 18];
  const WHITE = [255, 255, 255];
  const DEFAULT_COLOR = {
    ground: '#8f7bff', runner: '#ff8a3d', splitter: '#4fb4ff', spitter: '#b6f03c',
    brute: '#ff5a3c', jelly: '#ff5fc8', bomber: '#ff4470', warden: '#ffcf5a',
    popper: '#ffb02e', slime: '#5dff7a', leech: '#c04bff', floater: '#46d8ff', tripod: '#ff3d6e', boss: '#ffe14d',
  };
  const GOLD = [255, 204, 92];
  /*
   * 贴图名：种类，或“种类.部件”（一只怪拆成几张叠着画，部件各动各的）；末尾带 + 是强化型。
   * gilt 为真时正在画强化型：材质由 gilded 统一换成深色镶金，造型里的 crest 多长几根刺。
   */
  const plain = (name) => name.replace('+', '');
  const kindOf = (name) => plain(name).split('.')[0];
  let gilt = false;
  let fuse = 0; // 正在画的那只囊有多亮，0–1
  const PALETTE = {}; // 后台线程里没有 CONFIG，颜色由主线程发来
  function colorOf(name) {
    const kind = kindOf(name);
    if (PALETTE[kind]) return rgb(PALETTE[kind]);
    const cfg = typeof CONFIG !== 'undefined' && CONFIG.enemies[kind];
    return rgb((cfg && cfg.color) || DEFAULT_COLOR[kind] || '#b9a8ff');
  }

  function makeCanvas(w, h) {
    if (isWorker) return new OffscreenCanvas(max(1, ceil(w)), max(1, ceil(h)));
    const c = document.createElement('canvas');
    c.width = max(1, ceil(w));
    c.height = max(1, ceil(h));
    return c;
  }

  // ---------- 噪声：64x64 可平铺 ----------
  const NOISE = new Float32Array(4096);
  {
    let a = 7;
    const raw = Array.from({ length: 4096 }, () => {
      a = (a * 1664525 + 1013904223) >>> 0;
      return a / 4294967296;
    });
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        // 两个尺度混合，粗的给斑块，细的给颗粒
        const gx = x / 4, gy = y / 4;
        const x0 = floor(gx), y0 = floor(gy), fx = smooth(gx - x0), fy = smooth(gy - y0);
        const at = (i, j) => raw[(j % 16) * 64 + (i % 16)];
        const big = lerp(lerp(at(x0, y0), at(x0 + 1, y0), fx), lerp(at(x0, y0 + 1), at(x0 + 1, y0 + 1), fx), fy);
        NOISE[y * 64 + x] = big * 0.93 + raw[y * 64 + x] * 0.07;
      }
    }
  }
  const noise = (x, y) => NOISE[((floor(y) & 63) << 6) | (floor(x) & 63)];
  const rand = (seed, i) => frac(sin(seed * 91.7 + i * 12.9898) * 43758.5453);

  // ---------- 雕刻机 ----------
  /** 材质。ramp：暗部/中间/亮部；rim：背光边缘；glow：自发光颜色，按 glowAt 分布 */
  function material(o) {
    return {
      shadow: INK, mid: [90, 90, 110], light: [220, 220, 240], spec: 0.5, gloss: 26, rim: [120, 160, 220], rimPower: 0.6,
      bump: 0.35, grain: 9, ridge: 0, glow: null, heat: 0.5, iris: null, blend: 0.06, glass: 0, ...o,
    };
  }

  /** 强化型的材质：甲壳压深，边缘和尖刺镶金；纯发光的不动 */
  const gildedOf = new Map();
  function gilded(m) {
    if (m.glow && !m.glowAt) return m;
    if (!gildedOf.has(m)) {
      gildedOf.set(m, m.horn
        ? { ...m, shadow: [84, 36, 10], mid: [226, 152, 44], light: [255, 246, 196], spec: 1.3, gloss: 44, rim: GOLD, rimPower: 1.2 }
        : { ...m, shadow: mix(m.shadow, INK, 0.4), mid: mix(m.mid.map((v) => v * 0.68), [44, 18, 66], 0.2), light: mix(m.light, GOLD, 0.35), rim: GOLD, rimPower: m.rimPower * 1.4, spec: m.spec * 1.15 });
    }
    return gildedOf.get(m);
  }

  class Sculpt {
    constructor() { this.n = 0; this.join = false; }

    begin(size, scale, lift = 1, cx = size[0] / 2, cy = size[1] / 2) {
      this.cx = cx; this.cy = cy; // 原点在哪一列、哪一行
      this.w = size[0]; this.h = size[1];
      this.k = scale;
      this.lift = lift;
      this.id = 0; // 第几个零件。贴图纹理按它错开，零件动了花纹也不会滑动
      const n = this.w * this.h;
      if (n > this.n) {
        this.n = n;
        for (const f of ['Z', 'NX', 'NY', 'NZ', 'U', 'V']) this[f] = new Float32Array(n);
        this.M = new Uint8Array(n);
      }
      if (!this.canvas || this.canvas.width !== this.w || this.canvas.height !== this.h) {
        this.canvas = makeCanvas(this.w, this.h);
        this.glowCanvas = makeCanvas(this.w, this.h);
        this.pen = this.canvas.getContext('2d', { willReadFrequently: true });
        this.glowPen = this.glowCanvas.getContext('2d', { willReadFrequently: true });
        this.img = this.pen.createImageData(this.w, this.h);
        this.glowImg = this.pen.createImageData(this.w, this.h);
      }
      this.box = null;
      this.clear();
    }

    clear() {
      const [x0, y0, x1, y1] = this.box || [0, 0, this.w - 1, this.h - 1];
      for (let y = y0; y <= y1; y++) this.Z.fill(-1e9, y * this.w + x0, y * this.w + x1 + 1);
      this.mats = [];
      this.box = [this.w, this.h, 0, 0];
    }

    _tag() { return (this.id++ * 0.83) % 7; }

    _mat(m) {
      if (gilt) m = gilded(m);
      let i = this.mats.indexOf(m);
      if (i < 0) i = this.mats.push(m) - 1;
      return i;
    }

    _bounds(x0, y0, x1, y1) {
      x0 = max(0, floor(x0)); y0 = max(0, floor(y0));
      x1 = min(this.w - 1, ceil(x1)); y1 = min(this.h - 1, ceil(y1));
      const b = this.box;
      if (x0 < b[0]) b[0] = x0;
      if (y0 < b[1]) b[1] = y0;
      if (x1 > b[2]) b[2] = x1;
      if (y1 > b[3]) b[3] = y1;
      return [x0, y0, x1, y1];
    }

    _put(i, z, nx, ny, nz, u, v, m, blend) {
      const dz = z - this.Z[i];
      if (dz <= -blend) return;
      if (dz < blend && blend > 0) {
        // 高度相近的两块揉在一起，接缝就是软的
        const k = 0.5 + 0.5 * dz / blend;
        this.NX[i] = lerp(this.NX[i], nx, k);
        this.NY[i] = lerp(this.NY[i], ny, k);
        this.NZ[i] = lerp(this.NZ[i], nz, k);
        this.Z[i] = lerp(this.Z[i], z, k) + blend * k * (1 - k);
        if (k > 0.5) { this.M[i] = m; this.U[i] = u; this.V[i] = v; }
        return;
      }
      this.Z[i] = z; this.NX[i] = nx; this.NY[i] = ny; this.NZ[i] = nz;
      this.U[i] = u; this.V[i] = v; this.M[i] = m;
    }

    /** 椭球 */
    e(x, y, z, rx, ry, rz, rot, mat) {
      const { k, w } = this;
      const m = this._mat(mat), cs = cos(rot), sn = sin(rot), tag = this._tag();
      const cx = x * k + this.cx, cy = y * k + this.cy;
      const ex = hypot(rx * cs, ry * sn) * k, ey = hypot(rx * sn, ry * cs) * k;
      const [x0, y0, x1, y1] = this._bounds(cx - ex, cy - ey, cx + ex, cy + ey);
      for (let py = y0; py <= y1; py++) {
        for (let px = x0; px <= x1; px++) {
          const dx = (px - cx) / k, dy = (py - cy) / k;
          const a = (dx * cs + dy * sn) / rx, b = (dy * cs - dx * sn) / ry;
          const q = 1 - a * a - b * b;
          if (q <= 0) continue;
          const h = sqrt(q);
          const na = a / rx, nb = b / ry, nz = h / rz;
          const l = 1 / sqrt(na * na + nb * nb + nz * nz);
          this._put(py * w + px, z + rz * h, (na * cs - nb * sn) * l, (na * sn + nb * cs) * l, nz * l, a * rx + tag, b * ry + tag * 0.7, m, mat.blend);
        }
      }
    }

    /**
     * 甲片：俯视是圆角方块（n 越大越方），顶面平、边缘陡。
     * tilt 让一端翘起，层层相叠时像瓦片；rough 让边缘崩缺。
     */
    p(x, y, z, rx, ry, rz, rot, mat, { n = 3, tilt = 0, rough = 0, taper = 0 } = {}) {
      const { k, w } = this;
      const m = this._mat(mat), tag = this._tag(), cs = cos(rot), sn = sin(rot), E = 0.36;
      const cx = x * k + this.cx, cy = y * k + this.cy, reach = hypot(rx, ry) * k;
      const [x0, y0, x1, y1] = this._bounds(cx - reach, cy - reach, cx + reach, cy + reach);
      for (let py = y0; py <= y1; py++) {
        for (let px = x0; px <= x1; px++) {
          const dx = (px - cx) / k, dy = (py - cy) / k;
          const a = (dx * cs + dy * sn) / rx;
          if (a > 1 || a < -1) continue;
          const b = (dy * cs - dx * sn) / (ry * (1 + taper * a));
          if (b > 1 || b < -1) continue;
          const A = abs(a), B = abs(b);
          let d = A ** n + B ** n;
          if (rough) d += (noiseSoft(a * 5 + tag * 9 + 20, b * 5 + tag * 5 + 20) - 0.5) * rough;
          if (d >= 1) continue;
          d = max(0, d);
          const h = (1 - d) ** E, slope = rz * E * n * min(9, (1 - d) ** (E - 1));
          const na = slope * A ** (n - 1) * (a < 0 ? -1 : 1) / rx - tilt / rx, nb = slope * B ** (n - 1) * (b < 0 ? -1 : 1) / ry;
          const l = 1 / sqrt(na * na + nb * nb + 1);
          this._put(py * w + px, z + rz * h + tilt * a, (na * cs - nb * sn) * l, (na * sn + nb * cs) * l, l, a * rx + tag, b * ry + tag * 0.7, m, mat.blend);
        }
      }
    }

    /** 两端粗细不同的锥管 */
    c(xa, ya, za, ra, xb, yb, zb, rb, mat) {
      const { k, w } = this;
      const m = this._mat(mat), tag = this._tag();
      const ax = xa * k + this.cx, ay = ya * k + this.cy, bx = xb * k + this.cx, by = yb * k + this.cy;
      const Ra = max(ra * k, 0.6), Rb = max(rb * k, 0.6);
      const vx = bx - ax, vy = by - ay, vv = vx * vx + vy * vy || 1e-6, len = sqrt(vv) / k;
      const [x0, y0, x1, y1] = this._bounds(min(ax - Ra, bx - Rb), min(ay - Ra, by - Rb), max(ax + Ra, bx + Rb), max(ay + Ra, by + Rb));
      for (let py = y0; py <= y1; py++) {
        for (let px = x0; px <= x1; px++) {
          const qx = px - ax, qy = py - ay;
          let t = (qx * vx + qy * vy) / vv;
          // 管子接头处让筒身盖过半球端帽，否则会鼓成一串珠子
          const cap = t < 0 || t > 1, bias = this.join ? (cap ? -0.006 : 0.006) : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const dx = qx - vx * t, dy = qy - vy * t, R = Ra + (Rb - Ra) * t;
          const q = 1 - (dx * dx + dy * dy) / (R * R);
          if (q <= 0) continue;
          const nz = sqrt(q);
          this._put(py * w + px, za + (zb - za) * t + (R / k) * nz + bias, dx / R, dy / R, nz, t * len + tag, (dx * vy - dy * vx) / sqrt(vv) / k, m, this.join ? 0 : mat.blend);
        }
      }
    }

    /** 沿一串点 [x,y,z] 的管子，粗细从 r0 收到 r1 */
    tube(pts, r0, r1, mat, power = 1) {
      if (pts.length > 2 && pts.length < 8) pts = rounded(pts);
      const n = pts.length - 1;
      const r = (i) => lerp(r0, r1, (i / n) ** power);
      this.join = true; // 同一根管子的接头不鼓包
      for (let i = 0; i < n; i++) this.c(...pts[i], r(i), ...pts[i + 1], r(i + 1), mat);
      this.join = false;
    }

    /** 算光照，叠到 g 上；发光部分另存一份给泛光用 */
    flush(g, bloom, alpha = 1) {
      const { lift, w, h, Z, NX, NY, NZ, U, V, M, img, glowImg, k, box } = this;
      const out = img.data, gl = glowImg.data;
      if (box[2] < box[0]) return;
      for (let y = box[1]; y <= box[3]; y++) { out.fill(0, (y * w + box[0]) * 4, (y * w + box[2] + 1) * 4); gl.fill(0, (y * w + box[0]) * 4, (y * w + box[2] + 1) * 4); }
      const LX = -0.5, LY = -0.68, LZ = 0.54;
      const HX = -0.285, HY = -0.387, HZ = 0.877; // 光源与视线的半角
      const d1 = max(1, round(k * 0.05)), d2 = max(2, round(k * 0.13));
      const tex = k > 60 ? noiseSoft : noise; // 放大看时才需要平滑的纹理
      const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? -1e9 : Z[y * w + x]);
      for (let y = box[1]; y <= box[3]; y++) {
        for (let x = box[0]; x <= box[2]; x++) {
          const i = y * w + x, z = Z[i];
          if (z < -1e8) continue;
          const m = this.mats[M[i]];
          let nx = NX[i], ny = NY[i], nz = NZ[i];
          const u = U[i], v = V[i];
          const nu = u * m.grain, nv = v * m.grain;
          const n0 = tex(nu * 4 + 9, nv * 4 + 5);
          if (m.bump) {
            nx += (n0 - tex(nu * 4 + 10, nv * 4 + 5)) * m.bump;
            ny += (n0 - tex(nu * 4 + 9, nv * 4 + 6)) * m.bump;
          }
          if (m.ridge) {
            const r = sin(u * m.ridge + n0 * 1.4);
            nx += r * 0.2; ny += r * 0.05;
          }
          const l = 1 / sqrt(nx * nx + ny * ny + nz * nz);
          nx *= l; ny *= l; nz *= l;
          // 上方、左上的东西投下影子；四周更高的地方形成缝隙暗部
          let occ = 0;
          for (const d of [d1, d2]) {
            const s1 = at(x - d, y - d) - z, s2 = at(x, y - d) - z, s3 = at(x - d, y) - z, s4 = at(x + d, y) - z;
            const lim = 0.5;
            occ += (s1 > 0.02 ? min(lim, s1) * 1.0 : 0) + (s2 > 0.02 ? min(lim, s2) * 0.8 : 0) + (s3 > 0.02 ? min(lim, s3) * 0.5 : 0) + (s4 > 0.02 ? min(lim, s4) * 0.4 : 0);
          }
          const shade = 1 - min(0.72, occ * 1.15);
          const dif = clamp((nx * LX + ny * LY + nz * LZ) * 0.8 + 0.09) * shade;
          const fres = (1 - nz) * (1 - nz);
          const hd = max(0, nx * HX + ny * HY + nz * HZ);
          const spec = (hd ** m.gloss) * m.spec * shade * (0.6 + n0 * 0.7);
          const rim = fres * clamp(0.35 + nx * 0.75 - ny * 0.15) * m.rimPower * 1.5;
          const depth = z < 0 ? max(0.42, 1 + z * 0.6) : 1; // 远侧的肢体沉进暗处
          const tone = clamp(dif * (0.86 + n0 * 0.28));
          const from = tone < 0.5 ? m.shadow : m.mid, to = tone < 0.5 ? m.mid : m.light, q = tone < 0.5 ? tone * 2 : tone * 2 - 1;
          const o = i * 4;
          let g0 = 0;
          const under = 0.55 * clamp(ny * 0.8 + 0.25 + (n0 - 0.5) * 0.5) * (0.25 + 0.75 * shade); // 朝下的面泛出另一种色相
          if (m.glow) {
            g0 = m.glowAt ? m.glowAt(u, v, n0, nz, ny) : 1;
            g0 = clamp(g0) * (m.glowFlat ? 1 : 0.35 + 0.65 * nz);
          }
          for (let ch = 0; ch < 3; ch++) {
            let val = (from[ch] + (to[ch] - from[ch]) * q) + spec * 255 + rim * m.rim[ch];
            if (m.iris) val += (m.iris[ch] - val) * under;
            val *= depth * lift;
            if (g0) {
              // 最亮处偏白热
              const hot = m.glow[ch] + (255 - m.glow[ch]) * max(0, g0 - 0.4) * m.heat;
              val = val * (1 - g0 * 0.85) + hot * g0;
              gl[o + ch] = m.glow[ch];
            }
            out[o + ch] = val;
          }
          if (g0) gl[o + 3] = 255 * g0;
          out[o + 3] = m.glass ? 255 * clamp(m.glass + fres * 1.5 + spec) : 255;
        }
      }
      const area = [box[0], box[1], box[2] - box[0] + 1, box[3] - box[1] + 1];
      this.pen.putImageData(img, 0, 0, ...area);
      stamp(g, this.canvas, area, alpha);
      if (bloom) {
        this.glowPen.putImageData(glowImg, 0, 0, ...area);
        stamp(bloom, this.glowCanvas, area, alpha);
      }
      this.clear();
    }
  }
  const round = Math.round;

  /** 折线插成顺滑曲线（Catmull-Rom），肢体才像肉而不像铁丝 */
  function rounded(p) {
    const out = [];
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[max(0, i - 1)], b = p[i], c = p[i + 1], d = p[min(p.length - 1, i + 2)];
      for (let j = 0; j < 3; j++) {
        const t = j / 3;
        out.push([0, 1, 2].map((q) => 0.5 * (2 * b[q] + (c[q] - a[q]) * t + (2 * a[q] - 5 * b[q] + 4 * c[q] - d[q]) * t * t + (3 * b[q] - a[q] - 3 * c[q] + d[q]) * t * t * t)));
      }
    }
    out.push(p[p.length - 1]);
    return out;
  }

  function stamp(g, canvas, area, alpha) {
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = alpha;
    g.drawImage(canvas, ...area, ...area);
    g.restore();
  }

  // ---------- 肢体 ----------
  /** 步态：身体向左走，着地的脚相对身体向右滑。返回 [前后位移, 抬高] */
  function step(p, stride, lift, duty = 0.6) {
    p = frac(p);
    if (p < duty) return [lerp(-stride, stride, p / duty), 0];
    const q = (p - duty) / (1 - duty);
    return [lerp(stride, -stride, smooth(q)), sin(PI * q) * lift];
  }

  /** 两节骨头解膝盖位置；dir 决定往哪边弯 */
  function knee(hx, hy, fx, fy, a, b, dir) {
    const dx = fx - hx, dy = fy - hy, d = clamp(hypot(dx, dy), abs(a - b) + 0.01, a + b - 0.001);
    const base = atan2(dy, dx), bend = Math.acos(clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1));
    return [hx + cos(base + bend * dir) * a, hy + sin(base + bend * dir) * a];
  }

  /** 节肢：髋 → 高耸的膝 → 尖足 */
  function limb(S, { hip, foot, z, a, b, r, dir, mat, tip }) {
    const [kx, ky] = knee(hip[0], hip[1], foot[0], foot[1], a, b, dir);
    const out = z > 0 ? 0.14 : -0.14;
    S.c(hip[0], hip[1], z * 0.6, r * 1.25, kx, ky, z + out, r * 0.8, mat);
    S.e(kx, ky, z + out, r * 1.05, r * 1.05, r, 0, mat);
    const mx = lerp(kx, foot[0], 0.55) + (foot[0] - kx) * 0.12, my = lerp(ky, foot[1], 0.5);
    S.c(kx, ky, z + out, r * 0.85, mx, my, z, r * 0.62, mat);
    S.c(mx, my, z, r * 0.62, foot[0], foot[1], z, r * 0.16, tip || mat);
  }

  /** 弯曲的渐细带子（触手、翼骨、丝） */
  function ribbon(g, pts, w0, w1, fill, power = 1) {
    const n = pts.length - 1, L = [], R = [];
    for (let i = 0; i <= n; i++) {
      const a = pts[max(0, i - 1)], b = pts[min(n, i + 1)];
      const dx = b[0] - a[0], dy = b[1] - a[1], l = hypot(dx, dy) || 1;
      const w = lerp(w0, w1, (i / n) ** power) / 2;
      L.push([pts[i][0] - (dy / l) * w, pts[i][1] + (dx / l) * w]);
      R.push([pts[i][0] + (dy / l) * w, pts[i][1] - (dx / l) * w]);
    }
    g.beginPath();
    curve(g, L, true);
    curve(g, R.reverse(), false);
    g.closePath();
    g.fillStyle = fill;
    g.fill();
  }
  function curve(g, p, start) {
    if (start) g.moveTo(p[0][0], p[0][1]); else g.lineTo(p[0][0], p[0][1]);
    for (let i = 1; i < p.length - 1; i++) g.quadraticCurveTo(p[i][0], p[i][1], (p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2);
    g.lineTo(p[p.length - 1][0], p[p.length - 1][1]);
  }
  function line(g, pts, width, color) {
    g.beginPath();
    curve(g, pts, true);
    g.lineWidth = width;
    g.strokeStyle = color;
    g.stroke();
  }

  function halo(g, x, y, r, c, a, hot = 0) {
    const f = g.createRadialGradient(x, y, 0, x, y, r);
    f.addColorStop(0, css(mix(c, WHITE, hot), a));
    f.addColorStop(0.35, css(c, a * 0.5));
    f.addColorStop(1, css(c, 0));
    g.fillStyle = f;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }

  // ---------- 各种敌人的材质 ----------
  const memo = new Map();
  function mats(kind) {
    if (!memo.has(kind)) {
      const c = colorOf(kind);
      const night = [10, 10, 30];
      const iris = { ground: [190, 30, 130], runner: [200, 24, 20], splitter: [40, 60, 200], bomber: [110, 20, 130], jelly: [120, 20, 160], leech: [30, 90, 170], floater: [20, 60, 170] }[kind] || null;
      const dim = kind === 'runner' ? 0.3 : 0.56; // 橙色压太暗会变成棕色
      const vivid = c.map((v) => clamp((v - 110) * 1.35 + 110, 0, 255)); // 比配置色更饱和，暗处才不发灰
      const shell = material({ shadow: mix(vivid, INK, 0.92), mid: mix(vivid, night, dim), light: mix(vivid, [235, 245, 255], 0.38), spec: 0.95, gloss: 38, rim: mix(c, [150, 230, 255], 0.35), rimPower: 1.3, blend: 0.02, iris });
      memo.set(kind, {
        c,
        shell,
        // 甲片的薄边透着体内的光，暗背景里靠它勾出一节一节的形状
        plate: material({ ...shell, ridge: 24, blend: 0, bump: 0.45, glow: mix(vivid, WHITE, 0.15), glowAt: (u, v, n, nz) => clamp((0.5 - nz) * 2) * (0.35 + n * 0.75), glowFlat: true, heat: 0.4 }),
        limb: material({ ...shell, mid: mix(vivid, night, 0.62), light: mix(vivid, WHITE, 0.35), spec: 0.7, blend: 0.04, bump: 0.15 }),
        claw: material({ horn: true, shadow: mix(c, INK, 0.85), mid: mix(c, [84, 74, 88], 0.55), light: mix(c, [255, 250, 238], 0.8), spec: 0.8, gloss: 40, blend: 0.03, bump: 0.1 }),
        glow: material({ glow: vivid, blend: 0, heat: 0.7, mid: c, light: WHITE, bump: 0 }),
      });
    }
    return memo.get(kind);
  }

  /** 画布上手绘的膜和触手用的亮边色，强化型偏金 */
  const sheen = (c) => (gilt ? mix(mix(c, WHITE, 0.35), GOLD, 0.75) : mix(c, WHITE, 0.55));

  /** 强化型多长的金刺：[x, y, z, 伸出 dx, dy, 根部粗细] */
  function crest(S, M, list) {
    if (!gilt) return;
    for (const [x, y, z, dx, dy, r] of list) {
      S.tube([[x, y, z], [x + dx * 0.38 - dy * 0.12, y + dy * 0.55 + dx * 0.12, z], [x + dx, y + dy, z - 0.04]], r * 1.25, 0.01, M.claw, 1.2);
      S.e(x, y, z + 0.03, r * 1.5, r * 1.1, r, 0, M.claw);
    }
  }

  function popperMats() {
    const M = mats('popper');
    if (M.sac) return M;
    const c = M.c;
    M.armor = material({ shadow: [22, 6, 16], mid: [128, 38, 44], light: [255, 186, 140], spec: 1, gloss: 36, rim: mix(c, WHITE, 0.3), rimPower: 1.2, ridge: 26, blend: 0, bump: 0.55, grain: 7, iris: [150, 30, 90], glow: c, glowFlat: true, glowAt: (u, v, n, nz) => clamp((0.42 - nz) * 2) * (0.2 + n * 0.6) });
    M.leg = material({ ...M.armor, ridge: 0, mid: [104, 32, 44], blend: 0.04, bump: 0.12 });
    M.sac = material({ shadow: mix(c, [120, 20, 10], 0.6), mid: mix(c, [255, 110, 20], 0.35), light: mix(c, WHITE, 0.65), spec: 1.3, gloss: 54, rim: mix(c, WHITE, 0.5), rimPower: 1.6, bump: 0.1, blend: 0.16, heat: 0.8,
      glow: mix(c, [255, 140, 30], 0.35), glowAt: (u, v, n, nz, ny) => 0.1 + nz * (0.22 + fuse * 0.5) + clamp(ny * 0.7 + 0.3) * 0.3 + (n > 0.62 ? 0.2 : 0) + fuse * 0.22 });
    M.hot = material({ glow: [255, 232, 140], glowFlat: true, blend: 0, bump: 0 });
    return M;
  }

  function floaterMats() {
    const M = mats('floater');
    if (M.bone) return M;
    const c = M.c;
    M.bone = material({ shadow: [10, 18, 44], mid: [62, 92, 142], light: [226, 244, 255], spec: 0.95, gloss: 36, rim: mix(c, WHITE, 0.35), rimPower: 1.2, ridge: 16, blend: 0.02, iris: [30, 60, 160] });
    M.seed = material({ shadow: [110, 26, 20], mid: [246, 124, 62], light: [255, 236, 190], spec: 0.8, gloss: 26, blend: 0.04, bump: 0.12, glow: [255, 150, 70], glowAt: (u, v, n, nz) => 0.16 + nz * 0.24 + n * 0.12 });
    M.tip = material({ glow: [255, 214, 130], blend: 0, bump: 0 });
    M.eye = material({ glow: [255, 196, 110], glowFlat: true, blend: 0, bump: 0 });
    return M;
  }

  const TRIPOD_EYES = [[-0.22, -0.8, 0.2], [-0.52, -0.3, 0.21], [0.06, -0.26, 0.18]]; // 三只眼 [x, y, 半径]
  function tripodMats() {
    const M = mats('tripod');
    if (M.bone) return M;
    const c = M.c;
    const bone = { shadow: [38, 20, 44], mid: [150, 124, 146], light: [255, 244, 228], spec: 0.7, gloss: 28, rim: mix(c, WHITE, 0.25), rimPower: 1.1, bump: 0.9, grain: 7, blend: 0, iris: [150, 30, 90] };
    // 骨面上的裂纹里透红
    M.mask = material({ ...bone, glow: c, glowFlat: true, heat: 0.4, glowAt: (u, v, n, nz) => max(clamp((0.4 - nz) * 2) * (0.2 + n * 0.6), (1 - abs(noiseSoft(u * 5 + 12, v * 5 + 44) - 0.5) * 22) * clamp(noiseSoft(u * 3 + 50, v * 3 + 8) * 3 - 1.2)) });
    M.bone = material({ ...bone, ridge: 34 });
    M.flesh = material({ shadow: [40, 4, 26], mid: mix(c, [120, 10, 50], 0.5), light: mix(c, WHITE, 0.55), spec: 1, gloss: 24, rim: mix(c, WHITE, 0.3), rimPower: 1.1, bump: 0.25, ridge: 26, blend: 0.07 });
    M.seam = material({ glow: mix(c, [255, 120, 120], 0.3), glowFlat: true, blend: 0, bump: 0 });
    M.socket = material({ shadow: [20, 4, 18], mid: [92, 26, 50], light: [220, 140, 150], spec: 0.8, gloss: 24, blend: 0, bump: 0.2 });
    M.ball = material({ shadow: [60, 6, 24], mid: [244, 196, 190], light: [255, 250, 244], spec: 1.5, gloss: 70, blend: 0, bump: 0.05 });
    M.iris = material({ shadow: [120, 0, 30], mid: c, light: mix(c, WHITE, 0.5), spec: 1.4, gloss: 60, glow: mix(c, [255, 90, 90], 0.3), glowAt: (u, v, n, nz) => 0.45 + n * 0.5, blend: 0, grain: 14 });
    M.pupil = material({ shadow: [14, 0, 10], mid: [30, 0, 18], light: [120, 60, 90], spec: 1.6, gloss: 80, blend: 0, bump: 0 });
    return M;
  }

  const BOSS = { head: [-0.92, -1.2], core: [-0.68, -0.5] };
  function bossMats() {
    const M = mats('boss');
    if (M.gold) return M;
    const c = M.c;
    M.armor = material({ shadow: [14, 8, 34], mid: [82, 52, 148], light: [222, 206, 255], spec: 1, gloss: 34, rim: GOLD, rimPower: 1.15, ridge: 14, bump: 0.4, blend: 0.01, iris: [140, 40, 120] });
    M.hide = material({ shadow: [16, 6, 30], mid: [92, 40, 104], light: [230, 170, 220], spec: 0.8, gloss: 22, rim: mix(c, WHITE, 0.2), rimPower: 0.9, ridge: 30, blend: 0.05 });
    M.gold = material({ shadow: [84, 36, 10], mid: [220, 148, 42], light: [255, 246, 190], spec: 1.3, gloss: 42, rim: [255, 236, 170], rimPower: 1.1, bump: 0.3, blend: 0.01, iris: [190, 60, 60] });
    M.brood = material({ shadow: [56, 14, 40], mid: [168, 66, 74], light: [255, 190, 130], spec: 0.9, gloss: 22, glow: mix(c, [255, 120, 40], 0.55), glowAt: (u, v, n) => 0.04 + max(0, n - 0.42) * 1.1, blend: 0.08, bump: 0.5, heat: 0.5 });
    M.pit = material({ shadow: [30, 8, 40], mid: [96, 34, 74], light: [190, 90, 130], spec: 0.3, blend: 0, bump: 0.2, glow: [255, 130, 40], glowAt: (u, v, n, nz) => (1 - nz) * 0.5 });
    M.egg = material({ shadow: [200, 90, 30], mid: [255, 200, 90], light: [255, 252, 220], spec: 1.2, gloss: 40, glow: mix(c, [255, 200, 90], 0.3), glowAt: (u, v, n, nz) => 0.35 + nz * 0.5, blend: 0, heat: 0.7 });
    M.core = material({ glow: mix(c, [255, 240, 180], 0.35), glowFlat: true, blend: 0, bump: 0, heat: 0.8 });
    return M;
  }

  function scythe(S, g, bloom, q, sx, late) {
    const M = bossMats(), k = smooth(clamp(q * 1.16 - late)), sy = -0.4, z = 0;
    const a = lerp(2.25, 3.75, k), b = lerp(2.0, 4.05, k); // 上臂、镰刀各指向哪
    const ex = sx + cos(a) * 0.74, ey = sy + sin(a) * 0.62, dir = [cos(b), sin(b)], side = [-dir[1], dir[0]];
    S.c(sx, sy, z, 0.18, ex, ey, z, 0.12, M.hide);
    S.p(sx, sy, z + 0.06, 0.27, 0.25, 0.22, a, M.armor, { n: 2.6, tilt: 0.05, rough: 0.06 });
    S.p(lerp(sx, ex, 0.55), lerp(sy, ey, 0.55), z + 0.08, 0.27, 0.165, 0.16, a, M.armor, { n: 2.8, tilt: 0.06 });
    S.p(lerp(sx, ex, 0.3), lerp(sy, ey, 0.3), z + 0.2, 0.04, 0.18, 0.1, a, M.gold, { n: 2.6 });
    S.c(ex, ey, z + 0.05, 0.12, ex - side[0] * 0.05 - dir[0] * 0.34, ey - side[1] * 0.05 - dir[1] * 0.34, z, 0.012, M.claw);
    // 镰刀：外弯，一条金刃，背上几根倒刺
    const pts = [0, 0.25, 0.5, 0.75, 1].map((t) => { const l = 1.2 * t, w = 0.3 * sin(PI * t * 0.92); return [ex + dir[0] * l + side[0] * w, ey + dir[1] * l + side[1] * w, z]; });
    S.tube(pts, 0.15, 0.014, M.armor, 1.3);
    S.tube(pts.map(([x, y, h], i) => [x - side[0] * 0.075 * (1 - i / 5), y - side[1] * 0.075 * (1 - i / 5), h + 0.06]), 0.075, 0.012, M.gold, 1.3);
    for (const i of [1, 2, 3]) S.c(...pts[i], 0.055, pts[i][0] + side[0] * 0.2 + dir[0] * 0.1, pts[i][1] + side[1] * 0.2 + dir[1] * 0.1, z, 0.008, M.claw);
    if (k > 0.3) halo(bloom, pts[4][0], pts[4][1], 0.3 * k, M.c, 0.7 * k, 0.5);
    S.flush(g, bloom);
  }

  // ---------- 造型。每个函数画一帧：p 是循环内的相位 0..1，bite 是攻击姿态 ----------
  const BUILD = {
    // 裂颚体：贴地的多节肢掠食者，叠甲、背棘、四瓣裂开的颚
    ground(S, g, bloom, p, bite) {
      const M = mats('ground');
      M.flesh ||= material({ shadow: [30, 8, 34], mid: [120, 40, 104], light: [255, 150, 200], spec: 0.9, gloss: 18, blend: 0.08 });
      M.throat ||= material({ glow: [255, 70, 170], blend: 0, bump: 0 });
      M.eye ||= material({ glow: [255, 214, 120], glowFlat: true, blend: 0, bump: 0 });
      // 猛地合上、慢慢张开
      const snap = bite ? (p < 0.62 ? smooth(p / 0.62) : 1 - smooth((p - 0.62) / 0.16)) : 0.34 + 0.1 * wave(p);
      const lunge = bite ? -0.24 * (p > 0.5 && p < 0.95 ? sin(PI * (p - 0.5) / 0.45) : 0) + 0.06 * snap : 0;
      const bob = bite ? 0 : 0.035 * wave(p * 2);
      const hips = [[-0.42, -0.98], [-0.02, -0.2], [0.42, 0.52], [0.8, 1.22]];
      for (const side of [-1, 1]) {
        hips.forEach(([hx, fx], i) => {
          const [dx, up] = bite ? [0, 0] : step(p + i * 0.27 + (side > 0 ? 0.5 : 0), 0.32, 0.2);
          limb(S, { hip: [hx + lunge, 0.34 + bob], foot: [fx + dx + side * 0.05, 0.98 - up - (side < 0 ? 0.09 : 0)], z: side * 0.45, a: 0.64, b: 0.86, r: 0.1, dir: i < 2 ? 1 : -1, mat: M.limb, tip: M.claw });
        });
      }
      // 腹部软肉
      S.e(0.2 + lunge, 0.36 + bob, 0, 0.95, 0.2, 0.3, 0.02, M.flesh);
      // 背甲从尾到头层层压上，每片后缘翘起
      for (let i = 0; i < 7; i++) {
        const k = i / 6, x = 1.16 - i * 0.3 + lunge * (0.4 + 0.6 * k);
        const y = 0.22 - 0.27 * sin(PI * (0.1 + k * 0.74)) + bob + 0.025 * wave(p - k * 0.5);
        const ry = lerp(0.2, 0.47, sin(PI * (0.08 + k * 0.64))), lean = 0.3 - k * 0.32;
        const len = [0.16, 0.34, 0.24, 0.46, 0.3, 0.42, 0.2][i];
        S.c(x + 0.06, y - ry * 0.7, 0.05 + i * 0.03, 0.095, x + 0.2 + len * 0.5, y - ry * 0.86 - len, 0.02, 0.008, M.claw);
        S.p(x, y, i * 0.05, 0.29, ry, 0.3, lean, M.plate, { n: 2.4, tilt: 0.1, taper: 0.1, rough: 0.12 });
        // 下缘的侧甲像裙边一样斜着外张，缝里有荧光
        S.p(x + 0.07, y + ry * 0.78, 0.26 + i * 0.03, 0.17, 0.12, 0.1, 0.75, M.shell, { n: 2.2, tilt: 0.06 });
        if (i > 0 && i < 6) S.e(x + 0.14, y + ry * (0.1 + 0.16 * (i % 2)), 0.36 + i * 0.05, 0.03, 0.075, 0.03, 0.35, M.glow);
      }
      S.tube([[1.25 + lunge * 0.4, 0.2 + bob, 0], [1.5, 0.12, 0], [1.72, -0.06 + 0.05 * wave(p), 0]], 0.11, 0.015, M.limb);
      // 头
      const hx = -0.86 + lunge * 1.25, hy = 0.2 + bob;
      S.e(hx + 0.16, hy - 0.04, 0.26, 0.4, 0.3, 0.3, 0.2, M.shell);
      S.e(hx - 0.2, hy + 0.12, 0.2, 0.24, 0.14 + 0.1 * snap, 0.18, 0, M.throat);
      S.c(hx + 0.2, hy - 0.24, 0.4, 0.08, hx + 0.56, hy - 0.62, 0.4, 0.008, M.claw);
      const jaw = (side, up, len, z) => {
        // 每瓣颚：一截弯管，内缘带齿
        const a = (up ? -1 : 1) * (0.12 + snap * 0.72) + PI, ca = cos(a), sa = sin(a) * -1, pts = [];
        const ox = hx - 0.1, oy = hy + (up ? -0.02 : 0.2);
        for (let i = 0; i <= 5; i++) {
          const q = i / 5, lx = q * len, ly = (up ? 1 : -1) * 0.34 * (q * q - q * 0.9) * 1.6;
          pts.push([ox + lx * ca - ly * sa * 0.2, oy + lx * sa + ly, z + 0.06 * sin(q * PI)]);
        }
        S.tube(pts, 0.13, 0.018, up ? M.shell : M.limb, 1.3);
        for (const i of [2, 3, 4]) S.c(...pts[i], 0.04, pts[i][0] + 0.04, pts[i][1] + (up ? 0.17 : -0.17), z, 0.006, M.claw);
      };
      jaw(-1, true, 0.66, 0.02); jaw(-1, false, 0.6, 0.02);
      jaw(1, true, 0.76, 0.4); jaw(1, false, 0.68, 0.38);
      crest(S, M, [[hx + 0.24, hy - 0.26, 0.44, 0.1, -0.66, 0.085], [hx + 0.5, hy - 0.34, 0.4, 0.3, -0.72, 0.09], [hx + 0.06, hy - 0.2, 0.46, -0.16, -0.46, 0.065]]);
      for (const [ex, ey, r] of [[0.0, -0.09, 0.055], [0.14, -0.13, 0.04], [0.1, 0.02, 0.032]]) S.e(hx + ex, hy + ey, 0.54, r * 1.5, r, 0.04, 0.45, M.eye);
      S.flush(g, bloom);
    },

    // 疾足幼体：波浪起伏的细长蜈蚣
    runner(S, g, bloom, p, bite) {
      const M = mats('runner');
      M.eye ||= material({ glow: [255, 236, 150], glowFlat: true, blend: 0, bump: 0 });
      M.belly ||= material({ shadow: [44, 12, 10], mid: [190, 78, 34], light: [255, 214, 150], spec: 0.9, gloss: 20, blend: 0.08, bump: 0.1 });
      const N = 11, jab = bite ? -0.2 * max(0, wave(p)) : 0;
      const at = (k) => {
        // 起伏从头传到尾，尾巴摆幅更大；啃咬时前半身立起来
        const x = lerp(-1.18, 1.5, k) + jab * (1 - k);
        const rear = bite ? -0.42 * smooth(1 - k * 2.6) : -0.12 * smooth(1 - k * 5);
        return [x, 0.42 + rear + (0.1 + 0.12 * k) * wave(p - k * 1.35)];
      };
      for (const side of [-1, 1]) {
        for (let i = 1; i < N - 1; i++) {
          const k = i / (N - 1), [x, y] = at(k);
          const [dx, up] = bite && k > 0.3 ? [0, 0] : step(p - k * 1.7 + (side > 0 ? 0.5 : 0), 0.2, 0.2, 0.55);
          const fy = bite && k < 0.3 ? y + 0.42 : 0.99 - up - (side < 0 ? 0.08 : 0);
          const fx = x + 0.1 + dx + (k - 0.4) * 0.12;
          S.c(x, y + 0.06, side * 0.16, 0.055, lerp(x, fx, 0.4) - 0.09, lerp(y, fy, 0.32), side * 0.36, 0.045, M.limb);
          S.c(lerp(x, fx, 0.4) - 0.09, lerp(y, fy, 0.32), side * 0.36, 0.045, fx, fy, side * 0.34, 0.01, M.limb);
        }
      }
      for (let i = N - 1; i >= 0; i--) {
        const k = i / (N - 1), [x, y] = at(k), r = 0.15 + 0.15 * sin(PI * (0.2 + 0.62 * (1 - k)));
        const [x2, y2] = at(min(1, k + 0.05));
        const rot = atan2(y2 - y, x2 - x);
        S.e(x, y + 0.08, 0, 0.17, r * 0.85, r, rot, M.belly);
        S.p(x, y - 0.03, 0.04 + (1 - k) * 0.12, 0.185, r * 1.08, r * 0.9, rot + 0.2, M.plate, { n: 2.3, tilt: 0.07 });
        if (i % 2) S.e(x + 0.03, y + 0.02, 0.09 + (1 - k) * 0.12 + r * 0.9, 0.045, 0.06, 0.03, 0, M.eye);
        if (i > 1 && i % 3 === 0) S.c(x, y - r * 0.8, 0.08, 0.045, x + 0.19, y - r - 0.16, 0.05, 0.006, M.claw);
      }
      const [tx, ty] = at(1);
      for (const s of [-1, 1]) S.tube([[tx, ty, 0], [tx + 0.24, ty - 0.12 - 0.05 * s, 0.05 * s], [tx + 0.5, ty - 0.12 - 0.16 * s + 0.1 * wave(p - 0.4), 0.1 * s]], 0.05, 0.008, M.limb);
      const [hx, hy] = at(0);
      S.e(hx - 0.1, hy, 0.24, 0.27, 0.2, 0.2, 0.1, M.shell);
      const open = bite ? 0.5 + 0.5 * wave(p + 0.25) : 0.35;
      for (const s of [-1, 1]) {
        const y = hy + 0.08;
        S.tube([[hx - 0.24, y, 0.3 + s * 0.06], [hx - 0.42, y + s * (0.08 + 0.12 * open), 0.34], [hx - 0.55, y + s * 0.04 * open + 0.03, 0.34]], 0.06, 0.01, M.claw);
        S.tube([[hx - 0.16, hy - 0.13, 0.3 * s], [hx - 0.32, hy - 0.42 - s * 0.05, 0.2 * s], [hx - 0.05 + 0.1 * s, hy - 0.72 + 0.06 * wave(p - 0.2), 0.2 * s], [hx + 0.34 + 0.1 * s, hy - 0.76 + 0.1 * wave(p - 0.4), 0.1 * s]], 0.035, 0.008, M.limb);
      }
      crest(S, M, [[hx + 0.02, hy - 0.16, 0.34, 0.2, -0.5, 0.06], [hx + 0.3, hy - 0.24, 0.26, 0.28, -0.46, 0.055]]);
      S.e(hx - 0.16, hy - 0.04, 0.42, 0.08, 0.05, 0.04, 0.5, M.eye);
      S.e(hx - 0.02, hy - 0.06, 0.43, 0.045, 0.03, 0.03, 0.5, M.eye);
      S.flush(g, bloom);
    },

    // 双生孢体：两只半透明囊，里面各蜷着一只疾足幼体
    splitter(S, g, bloom, p, bite) {
      const M = mats('splitter');
      const R = mats('runner');
      M.root ||= material({ ...M.limb, mid: mix(M.c, [20, 40, 80], 0.4), spec: 0.9, gloss: 20, blend: 0.1 });
      M.embryo ||= material({ shadow: [80, 22, 20], mid: [235, 110, 40], light: [255, 226, 150], spec: 0.6, gloss: 14, blend: 0.03, glow: R.c, glowAt: (u, v, n) => 0.18 + n * 0.2, ridge: 30 });
      M.heart ||= material({ glow: [255, 220, 130], glowFlat: true, blend: 0, bump: 0 });
      M.skin ||= material({ shadow: mix(M.c, INK, 0.7), mid: mix(M.c, [30, 70, 130], 0.25), light: mix(M.c, WHITE, 0.6), spec: 1.1, gloss: 46, rim: mix(M.c, WHITE, 0.35), rimPower: 1.7, bump: 0.12, glass: 0.14, blend: 0.2 });
      const beat = 0.5 + 0.5 * wave(p);
      const lunge = bite ? -0.2 * max(0, wave(p)) : 0;
      const sway = 0.05 * wave(p);
      const pods = [
        { x: 0.58 + sway * 0.5, y: -0.12 - 0.03 * beat, r: 0.68 + 0.03 * wave(p + 0.5), rot: 0.25 + sway, z: -0.12, ph: 0.4 },
        { x: -0.52 + lunge + sway, y: 0.0 + 0.04 * beat, r: 0.76 + 0.035 * beat, rot: -0.22 + sway * 1.5 + lunge * 0.5, z: 0.1, ph: 0 },
      ];
      halo(g, 0, 0, 1.5, M.c, 0.2);
      // 根须一样的伪足，末端盘在地上
      for (let i = 0; i < 9; i++) {
        const hx = -1.0 + i * 0.25, z = i % 2 ? 0.25 : -0.3, out = hx < 0 ? -1 : 1;
        const [dx, up] = bite ? [0, 0] : step(p * 4 + i * 0.37, 0.2, 0.15);
        const x = hx * 1.12 + dx, y = 0.98 - up - (i % 2 ? 0 : 0.07);
        S.tube([[hx * 0.78, 0.4, z], [hx * 0.95 + out * 0.07, 0.62, z], [x + out * 0.02, y - 0.16, z], [x - 0.02, y - 0.03, z], [x - 0.15, y, z]], 0.13, 0.018, M.root);
      }
      S.e(0, 0.42, -0.1, 0.92, 0.22, 0.3, 0, M.root);
      S.flush(g, bloom);
      for (const [n, pod] of pods.entries()) {
        // 囊液的深色底，胚胎就从暗处透出来
        g.save();
        g.translate(pod.x, pod.y);
        g.rotate(pod.rot);
        const f = g.createRadialGradient(0.12, 0.18, 0.05, 0, 0, pod.r * 1.1);
        f.addColorStop(0, css(mix(M.c, [255, 190, 120], 0.35), 0.95));
        f.addColorStop(0.5, css(mix(M.c, INK, 0.42), 0.94));
        f.addColorStop(1, css(mix(M.c, INK, 0.72), 0.92));
        g.fillStyle = f;
        g.beginPath(); g.ellipse(0, 0, pod.r * 0.93, pod.r * 0.98, 0, 0, TAU); g.fill();
        g.restore();
        // 蜷着的幼体：螺旋身体，抽动时松紧变化
        const twitch = wave(p * 2 + pod.ph), turn = pod.rot + 0.35 * wave(p + pod.ph) + n * 2.4, pts = [];
        for (let i = 0; i <= 10; i++) {
          const q = i / 10, a = turn + q * (4.5 + 0.4 * twitch), rr = pod.r * (0.56 - 0.36 * q);
          pts.push([pod.x + 0.02 + cos(a) * rr, pod.y + 0.06 + sin(a) * rr * 1.05, 0]);
          if (i > 1 && i < 10) S.c(pts[i][0], pts[i][1], 0, 0.035, pts[i][0] - cos(a + 0.3 * twitch) * 0.17, pts[i][1] - sin(a + 0.3 * twitch) * 0.17, 0.05, 0.01, M.embryo);
        }
        S.tube(pts, 0.17, 0.05, M.embryo);
        S.e(pts[0][0], pts[0][1], 0.05, 0.19, 0.16, 0.18, turn, M.embryo);
        S.e(pts[0][0] - 0.03, pts[0][1] - 0.03, 0.22, 0.05, 0.05, 0.03, 0, M.heart);
        S.flush(g, bloom);
        // 外膜
        const cs = cos(pod.rot), sn = sin(pod.rot);
        const bulge = (dx, dy, k, rx, ry) => S.e(pod.x + (dx * cs - dy * sn) * k, pod.y + (dx * sn + dy * cs) * k, pod.z, pod.r * rx, pod.r * ry, 0.6 * rx, pod.rot, M.skin);
        bulge(0, 0, 1, 1, 1.06);
        bulge(n ? 0.14 : -0.12, -0.3, pod.r, 0.78, 0.84 + 0.05 * beat);
        bulge(n ? -0.1 : 0.12, 0.3, pod.r, 0.94, 0.78);
        S.flush(g, bloom);
        // 膜上的血管
        g.save();
        g.translate(pod.x, pod.y); g.rotate(pod.rot); g.scale(pod.r, pod.r * 1.1);
        g.lineCap = 'round';
        for (let i = 0; i < 5; i++) {
          const a = 2.5 + i * 0.52 + n * 0.3, w = [], b = [];
          for (let j = 0; j <= 5; j++) {
            const q = 0.98 - j * 0.125, d = a + 0.13 * sin(j * 1.9 + i * 2);
            w.push([cos(d + PI * 0.4) * q, sin(d + PI * 0.4) * q]);
            if (j > 1) b.push([cos(d + PI * 0.4 + (j - 1) * 0.09) * q, sin(d + PI * 0.4 + (j - 1) * 0.09) * q]);
          }
          line(g, w, 0.03, css(mix(M.c, WHITE, 0.35), 0.4 + 0.35 * beat));
          line(g, b, 0.018, css(mix(M.c, WHITE, 0.35), 0.4));
        }
        g.restore();
      }
      // 两囊之间的韧带，绷着要断
      for (let i = 0; i < 4; i++) {
        const y = -0.42 + i * 0.25, d = 0.05 * wave(p + i * 0.3);
        S.tube([[pods[1].x + 0.42, y, 0.62], [-0.06 + d, y + 0.1, 0.62], [0.14 + d, y + 0.08, 0.62], [pods[0].x - 0.36, y - 0.06, 0.58]], 0.04, 0.03, M.root);
      }
      crest(S, M, [[pods[1].x - 0.22, pods[1].y - 0.7, 0.4, -0.16, -0.5, 0.09], [pods[1].x + 0.24, pods[1].y - 0.7, 0.4, 0.06, -0.56, 0.1], [pods[0].x + 0.1, pods[0].y - 0.66, 0.3, 0.22, -0.5, 0.09]]);
      // 啃咬用的吻：发光的口，一圈长短不一的钩须
      const mx = pods[1].x - 0.6, my = 0.24, open = bite ? 0.5 + 0.5 * wave(p + 0.3) : 0.2;
      M.maw ||= material({ glow: mix(M.c, [160, 255, 240], 0.5), blend: 0, bump: 0 });
      S.e(mx - 0.02, my, 0.36, 0.09, 0.13 + 0.07 * open, 0.08, 0.15, M.maw);
      for (let i = 0; i < 7; i++) {
        const o = (i - 3) / 3, len = 0.3 + 0.16 * ((i * 5) % 3) / 2, w = 0.05 * wave(p + i * 0.2);
        S.tube([[mx + 0.04, my + o * 0.18, 0.42], [mx - 0.16, my + o * (0.24 + 0.16 * open) + w * 0.5, 0.46], [mx - len, my + o * (0.12 + 0.3 * open) + 0.1 + w, 0.44]], 0.055, 0.008, M.root);
      }
      S.flush(g, bloom);
    },

    // 蚀酸炮体：后面是鼓胀的酸囊，前面是抬起的炮管口器
    spitter(S, g, bloom, p, bite) {
      const M = mats('spitter');
      const c = M.c;
      M.body ||= material({ shadow: [8, 18, 16], mid: [58, 84, 48], light: [206, 226, 150], spec: 0.8, gloss: 30, rim: mix(c, WHITE, 0.2), rimPower: 0.9, ridge: 20, blend: 0.02, iris: [10, 90, 90] });
      M.leg ||= material({ ...M.body, ridge: 0, mid: [44, 66, 46], blend: 0.04, bump: 0.15 });
      // 酸液：下半囊亮，上面浮着气泡斑
      M.acid ||= material({ shadow: mix(c, INK, 0.6), mid: mix(c, [60, 120, 20], 0.35), light: mix(c, WHITE, 0.55), spec: 1.2, gloss: 50, rim: mix(c, WHITE, 0.5), rimPower: 1.6, bump: 0.1, glow: c, glowAt: (u, v, n, nz, ny) => 0.12 + nz * 0.26 + clamp(ny * 0.7 + 0.32) * 0.42 + (n > 0.64 ? 0.22 : 0), blend: 0.14, heat: 0.7 });
      M.hot ||= material({ glow: mix(c, [255, 255, 170], 0.4), glowFlat: true, blend: 0, bump: 0 });
      // 走路时慢慢鼓；开火时先憋足再猛缩
      const swell = bite ? (p < 0.62 ? smooth(p / 0.62) : 1 - smooth((p - 0.62) / 0.14)) : 0.5 + 0.4 * wave(p);
      const kick = bite && p > 0.62 ? sin(PI * clamp((p - 0.62) / 0.38)) * (1 - (p - 0.62) / 0.38) : 0;
      const crouch = bite ? 0.1 : 0.03 * wave(p * 3);
      const feet = [[-0.3, -0.78], [0.12, 0.05], [0.55, 0.95]];
      for (const s of [-1, 1]) {
        feet.forEach(([hx, fx], i) => {
          const [dx, up] = bite ? [(i - 1) * 0.14, 0] : step(p * 3 + i * 0.34 + (s > 0 ? 0.5 : 0), 0.3, 0.18);
          limb(S, { hip: [hx + kick * 0.1, 0.3 + crouch], foot: [fx + dx + s * 0.07, 0.98 - up - (s < 0 ? 0.09 : 0)], z: s * 0.42, a: 0.62, b: 0.84, r: 0.1, dir: i < 1 ? 1 : -1, mat: M.leg, tip: M.claw });
        });
      }
      const bx = kick * 0.12;
      S.e(0.1 + bx, 0.28 + crouch, 0, 0.72, 0.28, 0.36, 0.1, M.body);
      // 酸囊
      const sr = 0.6 + 0.12 * swell, sx = 0.6 + bx, sy = -0.3 + crouch - 0.08 * swell;
      S.e(sx - 0.06, sy + 0.08, -0.05, sr * 1.12, sr * 0.84, 0.55, -0.35, M.acid);
      S.e(sx + 0.14, sy - 0.2, -0.05, sr * 0.78, sr * 0.82, 0.52, 0.3, M.acid);
      S.e(sx + 0.42, sy + 0.24, 0.05, sr * 0.62, sr * 0.52, 0.42, 0.5, M.acid);
      S.e(sx - 0.36, sy - 0.26, 0.12, sr * 0.44, sr * 0.4, 0.36, 0, M.acid);
      // 抱住酸囊的甲质肋条，囊一鼓就被撑开
      for (let i = 0; i < 4; i++) {
        const base = -0.42 + i * 0.36, bow = (i - 1.2) * 0.2, pts = [];
        for (let j = 0; j <= 6; j++) {
          const q = j / 6;
          pts.push([sx + (base + bow * sin(q * PI * 0.6)) * (0.92 + 0.14 * swell), 0.34 + crouch - q * (0.98 - abs(base - 0.1) * 0.5) * (0.9 + 0.16 * swell), 0.36 + 0.3 * sin(PI * (0.12 + q * 0.7))]);
        }
        S.tube(pts, 0.085, 0.012, M.body);
      }
      // 颈与炮管：分节，朝左上
      const nx = -0.42 + bx, ny = 0.2 + crouch;
      S.tube([[0.0 + bx, 0.2 + crouch, 0.22], [nx, ny, 0.28], [nx - 0.1, ny - 0.18, 0.3]], 0.34, 0.27, M.body);
      const a = -2.62 + (bite ? 0.04 : 0.06 * wave(p)) - kick * 0.12, back = kick * 0.18;
      const ux = cos(a), uy = sin(a), ox = nx - 0.04 - ux * back, oy = ny - 0.2 - uy * back;
      for (let i = 0; i < 5; i++) {
        const q = i * 0.15, bulge = bite ? 0.05 * max(0, 1 - abs(p * 5.2 - i - 0.2)) : 0;
        S.p(ox + ux * q, oy + uy * q, 0.3 + i * 0.02, 0.135, 0.26 + i * 0.012 + bulge, 0.26, a, M.body, { n: 2.6, tilt: -0.05 });
      }
      const mx = ox + ux * 0.8, my = oy + uy * 0.8;
      // 喇叭口与三瓣唇
      S.c(ox + ux * 0.62, oy + uy * 0.62, 0.36, 0.24, mx, my, 0.36, 0.3, M.leg);
      S.e(mx + ux * 0.05, my + uy * 0.05, 0.58, 0.1, 0.2, 0.1, a, M.hot);
      for (const s of [-1, 0.1, 1]) S.c(mx - ux * 0.02 - uy * 0.26 * s, my - uy * 0.02 + ux * 0.26 * s, 0.5 + (s === 0.1 ? -0.3 : 0), 0.1, mx + ux * 0.44 - uy * (0.3 + 0.14 * swell) * s, my + uy * 0.26 + ux * (0.3 + 0.14 * swell) * s, 0.4, 0.01, M.claw);
      S.e(ox + ux * 0.3 + 0.02, oy + uy * 0.3 - 0.06, 0.66, 0.06, 0.05, 0.04, 0.5, M.hot);
      S.e(ox + ux * 0.14 + 0.02, oy + uy * 0.14 - 0.03, 0.64, 0.045, 0.036, 0.04, 0.5, M.hot);
      crest(S, M, [[ox - 0.06, oy - 0.18, 0.5, 0.24, -0.6, 0.085], [ox + ux * 0.3, oy + uy * 0.3 - 0.2, 0.5, 0.06, -0.5, 0.07], [sx + 0.36, sy - 0.5, 0.1, 0.3, -0.42, 0.09]]);
      S.flush(g, bloom);
      if (bite) halo(bloom, mx + ux * 0.1, my + uy * 0.1, 0.3 + 0.6 * kick, c, 0.3 + 0.6 * max(kick, swell * 0.5), 0.6);
    },

    // 壳甲巨兽：板块之间透出熔火
    brute(S, g, bloom, p, bite) {
      const M = mats('brute');
      const c = M.c;
      const plateMat = { shadow: [12, 8, 14], mid: mix(c, [26, 22, 34], 0.84), light: [196, 140, 130], spec: 0.75, gloss: 26, rim: mix(c, [255, 170, 80], 0.4), rimPower: 1.2, bump: 0.9, grain: 7 };
      // 甲片边缘被内火烤得发红
      M.slab ||= material({ ...plateMat, blend: 0, glow: mix(c, [255, 140, 40], 0.4), glowFlat: true, heat: 0.45,
        glowAt: (u, v, n, nz) => {
          const crack = 1 - abs(noiseSoft(u * 7 + 40, v * 7 + 40) - 0.5) * 15; // 甲片上的龟裂
          return max(clamp((0.48 - nz) * 2.4) * (0.4 + n * 0.8), crack * clamp(noiseSoft(u * 3 + 9, v * 3 + 31) * 3.2 - 1.1));
        } });
      M.rock ||= material({ ...plateMat, blend: 0.03 });
      M.magma ||= material({ shadow: [90, 12, 6], mid: [240, 70, 24], light: [255, 200, 90], glow: mix(c, [255, 160, 40], 0.45), glowAt: (u, v, n) => 0.3 + n * 0.9, blend: 0.05, bump: 0.3, spec: 0, heat: 0.7 });
      M.hot ||= material({ glow: [255, 214, 110], glowFlat: true, blend: 0, bump: 0 });
      const ram = bite ? (p < 0.55 ? 0.12 * smooth(p / 0.55) : 0.12 * (1 - p) / 0.45 - 0.42 * sin(PI * clamp((p - 0.55) / 0.45) ** 0.6)) : 0;
      // 每迈一步身体先沉后起
      const heave = bite ? 0 : 0.05 * cos(p * 2 * TAU), roll = bite ? 0 : 0.025 * wave(p);
      const leg = (hx, fx, ph, side, w) => {
        const [dx, up] = bite ? [0, 0] : step(p + ph, 0.34, 0.19, 0.66);
        const x = fx + dx, y = 0.8 - up - (side < 0 ? 0.08 : 0), z = side * 0.42, top = 0.05 + heave;
        const kx = lerp(hx, x, 0.6) - 0.08, ky = lerp(top, y, 0.5);
        S.c(hx, top, z, 0.26 * w, kx, ky, z + 0.04, 0.19 * w, M.magma);
        S.c(kx, ky, z + 0.04, 0.17 * w, x, y, z + 0.04, 0.17 * w, M.magma);
        S.p(lerp(hx, kx, 0.4), lerp(top, ky, 0.42), z + 0.16, 0.3 * w, 0.25 * w, 0.2, 1.2, M.slab, { n: 2.8, tilt: 0.05, rough: 0.3 });
        S.p(lerp(kx, x, 0.5) - 0.03, lerp(ky, y, 0.52), z + 0.18, 0.2 * w, 0.21 * w, 0.18, 1.45, M.slab, { n: 3, tilt: 0.05, taper: 0.2, rough: 0.3 });
        S.p(x - 0.05, y + 0.07, z + 0.14, 0.31 * w, 0.13, 0.22, 0, M.rock, { n: 2.6 });
        for (const i of [-1, 0, 1]) S.c(x - 0.18 + i * 0.13, y + 0.06, z + 0.3, 0.075, x - 0.31 + i * 0.12, y + 0.18, z + 0.34, 0.012, M.claw);
      };
      leg(-0.44, -0.62, 0.5, -1, 1); leg(0.76, 0.76, 0.0, -1, 0.9);
      // 熔火内核，甲板盖在上面，缝里露出来
      S.e(0.02, -0.34 + heave, 0, 0.82, 0.66, 0.46, 0.2 + roll, M.magma);
      S.e(0.62, -0.02 + heave, 0, 0.66, 0.46, 0.42, 0.3 + roll, M.magma);
      leg(0.84, 0.98, 0.5, 1, 0.92);
      // [x, y, 长, 高, 转角, 层]：肩背高耸，往尾部塌下去，后片压在前片底下
      const slabs = [
        [1.16, 0.16, 0.27, 0.36, 0.75, 0], [0.96, -0.22, 0.34, 0.36, 0.72, 1], [0.6, -0.55, 0.36, 0.42, 0.5, 2], [0.1, -0.78, 0.4, 0.42, 0.12, 3],
        [-0.42, -0.62, 0.34, 0.42, -0.42, 4], [0.62, 0.12, 0.3, 0.25, 0.3, 2], [0.12, -0.1, 0.33, 0.29, 0.1, 3],
      ];
      slabs.forEach(([x, y, rx, ry, rot, lay], i) => {
        const breathe = 0.02 * wave(p + i * 0.13);
        S.p(x + ram * 0.35 + (x - 0.3) * breathe, y + heave + (y + 0.2) * breathe * 2, 0.22 + lay * 0.055, rx * 0.95, ry * 0.95, 0.2, rot + roll, M.slab, { n: 3.2, tilt: 0.09, rough: 0.34, taper: 0.12 });
      });
      leg(-0.26, -0.3, 0.0, 1, 1.12);
      // 背上的岩棘
      for (const [x, y, dx, dy, r] of [[1.06, -0.38, 0.38, -0.26, 0.11], [0.74, -0.78, 0.36, -0.36, 0.14], [0.26, -1.02, 0.3, -0.42, 0.16], [-0.26, -0.92, 0.14, -0.36, 0.13]]) S.c(x + ram * 0.35, y + heave + 0.04, 0.2, r, x + dx + ram * 0.3, y + dy + heave, 0.1, 0.012, M.rock);
      // 低垂的头：攻城锤一样的额甲、獠牙、眼缝
      const hx = -0.88 + ram, hy = 0.16 + heave * 1.4 + (bite ? -ram * 0.15 : 0.02 * wave(p * 2 - 0.2));
      S.e(hx + 0.24, hy - 0.08, 0.2, 0.34, 0.34, 0.3, 0, M.magma);
      S.p(hx + 0.06, hy + 0.24, 0.32, 0.29, 0.14, 0.2, 0.2, M.rock, { n: 2.6 });
      S.e(hx - 0.06, hy + 0.1, 0.42, 0.24, 0.1, 0.16, 0.1, M.magma);
      S.p(hx - 0.04, hy - 0.16, 0.46, 0.42, 0.24, 0.24, -0.5, M.slab, { n: 2.8, rough: 0.22, taper: 0.25 });
      S.e(hx - 0.13, hy + 0.02, 0.72, 0.12, 0.034, 0.05, -0.35, M.hot);
      S.tube([[hx - 0.2, hy - 0.16, 0.6], [hx - 0.46, hy - 0.28, 0.6], [hx - 0.64, hy - 0.62, 0.55]], 0.14, 0.012, M.claw);
      S.tube([[hx + 0.06, hy - 0.4, 0.3], [hx - 0.1, hy - 0.62, 0.3], [hx - 0.12, hy - 0.86, 0.3]], 0.1, 0.012, M.claw);
      crest(S, M, [[hx + 0.2, hy - 0.36, 0.5, 0.12, -0.72, 0.12], [-0.16 + ram * 0.35, -0.9 + heave, 0.42, 0.02, -0.6, 0.13], [0.48 + ram * 0.35, -0.9 + heave, 0.4, 0.24, -0.62, 0.14]]);
      for (const [o, l] of [[-0.24, 0.26], [-0.08, 0.19], [0.06, 0.14]]) S.c(hx + o, hy + 0.25, 0.54, 0.06, hx + o - 0.08, hy + 0.25 - l, 0.58, 0.008, M.claw);
      S.flush(g, bloom);
    },

    jelly: drawJelly,

    // 投孢翼体：膜翼、垂尾，腹下一串孢子囊
    bomber(S, g, bloom, p) {
      const M = mats('bomber');
      const c = M.c;
      M.spore ||= material({ shadow: [120, 30, 20], mid: [255, 150, 60], light: [255, 244, 190], glow: [255, 176, 70], glowAt: (u, v, n, nz) => 0.42 + nz * 0.35 + (n > 0.6 ? 0.25 : 0), spec: 0.9, gloss: 40, blend: 0.03 });
      M.eye ||= material({ glow: [255, 224, 150], glowFlat: true, blend: 0, bump: 0 });
      M.bone ||= material({ ...M.limb, mid: mix(c, [60, 24, 44], 0.35), light: mix(c, WHITE, 0.6), blend: 0.05 });
      // 下拍快、上抬慢；越靠翼尖相位越滞后
      const flap = (q) => { q = frac(q); const k = q < 0.42 ? q / 0.42 * 0.5 : 0.5 + (q - 0.42) / 0.58 * 0.5; return 0.28 + 0.66 * cos(k * TAU); };
      const lift = 0.1 * wave(p - 0.05); // 下拍时身体被抬起
      const wing = (side, sx, sy, size, dim) => {
        const pt = (o, a, l) => [o[0] + side * cos(a) * l * size, o[1] - sin(a) * l * size];
        const a0 = flap(p), a1 = flap(p - 0.09) * 0.9 - 0.12, a2 = flap(p - 0.19) * 1.05 - 0.2, a3 = flap(p - 0.27) * 1.1 - 0.25;
        const root = [sx, sy], elbow = pt(root, a0 + 0.35, 0.5), wrist = pt(elbow, a1 + 0.1, 0.46);
        const fingers = [[0.28, 0.95], [-0.38, 0.92], [-0.98, 0.8], [-1.6, 0.68]].map(([fan, len]) => {
          const mid = pt(wrist, a2 + fan, len * 0.55);
          return [wrist, mid, pt(mid, a3 + fan - 0.22, len * 0.5)];
        });
        const tail = [sx + side * 0.12, sy + 0.62];
        const trace = () => {
          g.beginPath();
          g.moveTo(...root);
          g.quadraticCurveTo(elbow[0], elbow[1] - 0.05, ...wrist);
          g.quadraticCurveTo(...fingers[0][1], ...fingers[0][2]);
          let prev = fingers[0][2];
          for (const end of [...fingers.slice(1).map((f) => f[2]), tail]) {
            const m = [(prev[0] + end[0]) / 2, (prev[1] + end[1]) / 2];
            g.quadraticCurveTo(lerp(m[0], wrist[0], 0.36), lerp(m[1], wrist[1], 0.36), ...end);
            prev = end;
          }
          g.closePath();
        };
        trace();
        const f = g.createRadialGradient(...wrist, 0.05, ...wrist, 1.15 * size);
        const base = mix(c, INK, dim);
        f.addColorStop(0, css(mix(base, [255, 170, 120], 0.3), 0.85));
        f.addColorStop(0.5, css(mix(base, [150, 10, 70], 0.3), 0.55));
        f.addColorStop(1, css(mix(base, [255, 120, 150], 0.45), 0.42));
        g.fillStyle = f;
        g.fill();
        g.lineWidth = 0.03;
        g.strokeStyle = css(mix(base, WHITE, 0.45), 0.75);
        g.stroke();
        // 膜上的细血管
        g.save();
        trace(); g.clip();
        for (let i = 0; i < 3; i++) {
          const A = fingers[i], B = fingers[i + 1];
          for (let j = 1; j < 5; j++) {
            const q = j / 5, a = [lerp(A[0][0], A[2][0], q), lerp(A[0][1], A[2][1], q)], b = [lerp(B[0][0], B[2][0], q * 0.8), lerp(B[0][1], B[2][1], q * 0.8)];
            line(g, [a, [(a[0] + b[0]) / 2 + 0.05 * (j % 2 ? 1 : -1), (a[1] + b[1]) / 2], b], 0.016, css(mix(base, [255, 200, 190], 0.5), 0.5));
          }
        }
        g.restore();
        S.tube([[...root, 0], [...elbow, 0.05], [...wrist, 0.05]], 0.1, 0.06, M.bone);
        for (const fg of fingers) S.tube(fg.map((q) => [...q, 0.02]), 0.045, 0.012, M.bone);
        S.c(...wrist, 0.05, 0.05, wrist[0] - 0.08, wrist[1] - 0.2 * size, 0.08, 0.008, M.claw);
        S.flush(g, bloom);
      };
      const by = -0.12 - lift;
      wing(-1, -0.16, by - 0.14, 0.8, 0.42);
      // 尾
      S.tube([[0.32, by + 0.14, 0], [0.7, by + 0.24 + 0.05 * wave(p - 0.2), 0], [1.02, by + 0.16 + 0.1 * wave(p - 0.35), 0], [1.36, by + 0.24 + 0.15 * wave(p - 0.5), 0]], 0.17, 0.015, M.limb);
      // 孢子囊随惯性晃
      const sw = 0.07 * wave(p - 0.3);
      for (const [x, y, r, z] of [[0.3, 0.62, 0.17, -0.1], [-0.18, 0.68, 0.2, 0], [0.08, 0.84, 0.25, 0.12], [0.22, 0.5, 0.18, 0.1], [-0.06, 0.5, 0.19, 0.12]]) {
        const px = x + sw * (y - 0.1), py = y - lift * 0.5 - 0.06;
        S.c(x * 0.6, by + 0.3, z, 0.05, px, py, z, 0.035, M.limb);
        S.e(px, py, z, r, r * 1.12, r, 0, M.spore);
      }
      for (let i = 4; i >= 0; i--) {
        const x = 0.36 - i * 0.17;
        S.p(x, by + 0.06 - i * 0.012, 0.05 + i * 0.045, 0.2, 0.2 + 0.085 * sin(PI * (i + 0.8) / 5.2), 0.2, 0.35, M.plate, { n: 2.4, tilt: 0.07 });
      }
      // 头：无眼的长额盔，底下垂着一排摄食须，侧面一道感光缝
      const hx = -0.5, hy = by + 0.03 + 0.04 * wave(p - 0.1);
      for (let i = 0; i < 6; i++) {
        const x = hx - 0.3 + i * 0.085, l = 0.3 + 0.13 * ((i * 7) % 4) / 3, d = 0.06 * wave(p - 0.25 - i * 0.07);
        S.tube([[x, hy + 0.08, 0.2], [x - 0.05 + d * 0.4, hy + 0.1 + l * 0.5, 0.22], [x + 0.05 + d, hy + 0.1 + l, 0.22]], 0.045, 0.008, i % 2 ? M.limb : M.claw);
      }
      S.p(hx - 0.08, hy - 0.03, 0.26, 0.4, 0.17, 0.24, -0.22, M.shell, { n: 2.3, taper: 0.3 });
      S.tube([[hx + 0.2, hy - 0.16, 0.24], [hx + 0.42, hy - 0.36, 0.22], [hx + 0.74, hy - 0.42, 0.18]], 0.1, 0.01, M.shell);
      crest(S, M, [[hx - 0.06, hy - 0.14, 0.42, 0.1, -0.5, 0.075], [hx + 0.14, hy - 0.16, 0.38, 0.3, -0.52, 0.08]]);
      S.tube([[hx - 0.36, hy + 0.09, 0.52], [hx - 0.18, hy + 0.055, 0.54], [hx + 0.06, hy + 0.01, 0.52]], 0.02, 0.04, M.eye);
      wing(1, 0.1, by - 0.16, 0.92, 0.12);
    },

    // 结膜母体：细瘦的爬行身子，背上撑开一面发光的膜扇，长须往四周探
    warden(S, g, bloom, p, bite) {
      const M = mats('warden');
      const c = M.c, pale = sheen(c), deep = mix(c, [196, 70, 20], 0.62);
      M.body ||= material({ shadow: [8, 10, 26], mid: [58, 70, 104], light: [214, 226, 244], spec: 0.9, gloss: 34, rim: mix(c, WHITE, 0.25), rimPower: 1.1, ridge: 22, blend: 0.02, iris: [150, 70, 40] });
      M.leg ||= material({ ...M.body, ridge: 0, mid: [48, 58, 92], blend: 0.04, bump: 0.15 });
      M.rib ||= material({ shadow: mix(deep, INK, 0.55), mid: mix(c, deep, 0.45), light: mix(c, WHITE, 0.6), spec: 0.8, gloss: 30, rim: pale, rimPower: 1, blend: 0.03, bump: 0.1, glow: c, glowAt: () => 0.22 });
      M.sac ||= material({ shadow: mix(deep, INK, 0.3), mid: mix(c, deep, 0.35), light: mix(c, WHITE, 0.6), spec: 1.1, gloss: 44, glow: mix(c, [255, 150, 40], 0.45), glowAt: (u, v, n, nz) => 0.2 + nz * 0.32 + (n > 0.62 ? 0.25 : 0), blend: 0.08, heat: 0.45 });
      M.eye ||= material({ glow: [255, 236, 170], glowFlat: true, blend: 0, bump: 0 });
      const lunge = bite ? sin(PI * smooth(p)) ** 2 : 0;
      const sway = bite ? 0.04 * wave(p) : 0.03 * wave(p * 2), bob = bite ? 0.05 * lunge : 0.025 * wave(p * 4);

      // 膜扇：七根骨撑开半圆，攻击时整面往前压
      const ox = 0.2, oy = 0.12 + bob, N = 7;
      const ribs = Array.from({ length: N }, (_, i) => {
        const q = i / (N - 1) - 0.5;
        const a = -PI / 2 - 0.02 + q * (2.62 + 0.14 * wave(p - 0.1)) + 0.05 * wave(p - abs(q) * 0.5) - 0.2 * lunge + sway;
        const len = (1.54 - 0.8 * q * q) * (1 + 0.025 * wave(p - 0.2 - i * 0.09));
        const at = (k, off) => [ox + cos(a + off) * len * k, oy + sin(a + off) * len * k];
        const curl = q * 0.34;
        return [[ox, oy], at(0.36, -curl * 0.5), at(0.7, -curl * 0.2), at(1, curl * 0.5)];
      });
      const along = (rib, k) => {
        const x = k * 3, i = min(2, floor(x));
        return [lerp(rib[i][0], rib[i + 1][0], x - i), lerp(rib[i][1], rib[i + 1][1], x - i)];
      };
      const outline = () => {
        g.beginPath();
        g.moveTo(ox, oy);
        g.quadraticCurveTo(...ribs[0][1], ...ribs[0][2]);
        g.lineTo(...ribs[0][3]);
        for (let i = 1; i < N; i++) {
          const a = ribs[i - 1][3], b = ribs[i][3];
          g.quadraticCurveTo(lerp((a[0] + b[0]) / 2, ox, 0.3), lerp((a[1] + b[1]) / 2, oy, 0.3), ...b);
        }
        g.lineTo(...ribs[N - 1][2]);
        g.quadraticCurveTo(...ribs[N - 1][1], ox, oy);
        g.closePath();
      };
      outline();
      const film = g.createRadialGradient(ox, oy, 0.1, ox, oy, 1.55);
      film.addColorStop(0, css(pale, 0.9));
      film.addColorStop(0.3, css(c, 0.62));
      film.addColorStop(0.68, css(deep, 0.5));
      film.addColorStop(1, css(mix(c, deep, 0.25), 0.72));
      g.fillStyle = film;
      g.fill();
      g.save();
      g.clip();
      // 膜上的泡孔：像一层没长匀的胞衣
      for (let i = 0; i < 30; i++) {
        const j = i % (N - 1), k = 0.34 + 0.62 * rand(11, i), m = 0.25 + 0.5 * rand(12, i);
        const A = along(ribs[j], k), B = along(ribs[j + 1], k), x = lerp(A[0], B[0], m), y = lerp(A[1], B[1], m), s = 0.035 + 0.075 * rand(13, i) * k;
        g.beginPath(); g.ellipse(x, y, s, s * 1.35, atan2(y - oy, x - ox) + PI / 2, 0, TAU);
        g.fillStyle = css(mix(c, WHITE, 0.3), 0.2); g.fill();
        g.lineWidth = 0.014; g.strokeStyle = css(pale, 0.55); g.stroke();
      }
      for (let j = 0; j < N - 1; j++) {
        for (const k of [0.5, 0.68, 0.86]) {
          const A = along(ribs[j], k), B = along(ribs[j + 1], k - 0.05);
          line(g, [A, [lerp(lerp(A[0], B[0], 0.5), ox, 0.1), lerp(lerp(A[1], B[1], 0.5), oy, 0.1)], B], 0.014, css(pale, 0.4));
        }
      }
      // 一圈圈亮光从根部往外推：它在给同伴送膜
      for (const o of [0, 0.5]) {
        const q = frac(p * (bite ? 1 : 2) + o), R = 0.3 + q * 1.3;
        g.beginPath(); g.arc(ox, oy, R, 0, TAU);
        g.lineWidth = 0.13; g.strokeStyle = css(pale, 0.42 * sin(PI * q)); g.stroke();
      }
      g.restore();
      outline();
      g.lineWidth = 0.04; g.strokeStyle = css(pale, 0.85); g.lineJoin = 'round'; g.stroke();
      ribs.forEach((rib, i) => {
        S.tube(rib.map(([x, y]) => [x, y, -0.3]), 0.055, 0.018, M.rib);
        const [x, y] = rib[3], big = 0.075 + 0.02 * wave(p * 2 - 0.3 - abs(i - 3) * 0.12);
        S.e(x, y, -0.2, big, big, big, 0, M.sac);
        halo(bloom, x, y, 0.2, c, 0.55);
      });
      halo(bloom, ox, oy - 0.4, 0.95, c, 0.4);
      S.flush(g, bloom);

      // 腿：三对细足
      const feet = [[-0.42, -0.86], [0.1, 0.16], [0.6, 1.06]];
      for (const s of [-1, 1]) {
        feet.forEach(([hx, fx], i) => {
          const [dx, up] = bite ? [(i - 1) * 0.08, 0] : step(p * 2 + i * 0.34 + (s > 0 ? 0.5 : 0), 0.28, 0.2);
          limb(S, { hip: [hx, 0.46 + bob], foot: [fx + dx + s * 0.06, 0.98 - up - (s < 0 ? 0.08 : 0)], z: s * 0.36, a: 0.5, b: 0.7, r: 0.075, dir: i < 1 ? 1 : -1, mat: M.leg, tip: M.claw });
        });
      }
      // 身子：低伏的一串节，背上托着发光的膜囊
      for (let i = 0; i < 5; i++) {
        const x = 0.86 - i * 0.3, h = 0.2 + 0.09 * sin(PI * (i + 0.6) / 5);
        S.p(x, 0.46 + bob + 0.015 * wave(p * 2 - i * 0.12), 0.05 + i * 0.05, 0.25, h, 0.26, -0.06, M.body, { n: 2.5, tilt: 0.07 });
      }
      S.tube([[0.95, 0.46 + bob, 0], [1.24, 0.4 + 0.05 * wave(p - 0.2), 0], [1.5, 0.2 + 0.09 * wave(p - 0.35), 0]], 0.14, 0.012, M.leg);
      S.e(ox, oy + 0.06, 0.16, 0.3, 0.24, 0.26, -0.1, M.sac);
      S.e(ox - 0.26, oy + 0.16, 0.2, 0.15, 0.13, 0.16, 0, M.sac);
      // 头：扁长，前伸，一排小眼
      const hx = -0.62 - 0.3 * lunge, hy = 0.36 + bob + 0.12 * lunge;
      S.tube([[-0.36, 0.44 + bob, 0.24], [hx + 0.1, hy + 0.02, 0.3]], 0.2, 0.17, M.leg);
      S.p(hx - 0.1, hy, 0.32, 0.32, 0.18, 0.22, 0.12, M.body, { n: 2.3, taper: 0.35 });
      for (let i = 0; i < 3; i++) S.e(hx - 0.24 + i * 0.13, hy - 0.05 - i * 0.012, 0.52, 0.04, 0.036, 0.04, 0, M.eye);
      crest(S, M, [[hx + 0.06, hy - 0.14, 0.44, 0.06, -0.56, 0.08], [hx - 0.14, hy - 0.12, 0.44, -0.16, -0.42, 0.07]]);
      const gape = 0.05 + (bite ? 0.22 * abs(wave(p * 1.5)) : 0.03 * wave(p));
      S.c(hx - 0.3, hy + 0.06, 0.36, 0.07, hx - 0.62, hy + 0.08 - gape * 0.4, 0.34, 0.012, M.claw);
      S.c(hx - 0.24, hy + 0.13, 0.32, 0.07, hx - 0.52, hy + 0.2 + gape, 0.3, 0.012, M.claw);
      S.flush(g, bloom);

      // 长须：从头和膜囊往前、往后甩，须尖发亮
      const feelers = [[hx - 0.12, hy - 0.12, -1.7, -0.22, 0.1], [hx - 0.02, hy - 0.14, -1.42, -0.74, 0.35], [ox + 0.24, oy + 0.06, 1.66, 0.66, 0.2], [ox + 0.16, oy + 0.02, 1.68, 0.1, 0.65]];
      for (const [x0, y0, x1, y1, o] of feelers) {
        const pts = [];
        for (let i = 0; i <= 9; i++) {
          const q = i / 9, arch = sin(PI * q) * 0.3;
          pts.push([lerp(x0, x1, q) + 0.05 * q * wave(p - q * 0.5 + o), lerp(y0, y1, q) - arch + 0.12 * q * wave(p - q * 0.8 + o)]);
        }
        ribbon(g, pts, 0.07, 0.02, css(mix(c, deep, 0.3), 0.95));
        line(g, pts, 0.016, css(pale, 0.7));
        halo(g, ...pts[9], 0.11, c, 1, 0.8);
        halo(bloom, ...pts[9], 0.18, c, 0.7);
      }
    },

    // 爆腹甲虫：腿和前半身。腹囊单独一张，引信烧起来时才好单独鼓
    popper(S, g, bloom, p) {
      const M = popperMats();
      const bob = 0.03 * wave(p * 4);
      const feet = [[-0.5, -0.74], [-0.14, 0.02], [0.32, 0.8]];
      for (const s of [-1, 1]) {
        feet.forEach(([hx, fx], i) => {
          const [dx, up] = step(p * 2 + i * 0.36 + (s > 0 ? 0.5 : 0), 0.3, 0.2);
          limb(S, { hip: [hx, 0.42 + bob], foot: [fx + dx + s * 0.05, 0.98 - up - (s < 0 ? 0.09 : 0)], z: s * 0.46, a: 0.46, b: 0.62, r: 0.095, dir: -1, mat: M.leg, tip: M.claw });
        });
      }
      // 腰：几节收紧的环，把鼓囊勒住
      for (let i = 0; i < 3; i++) S.p(0.3 - i * 0.2, 0.42 + bob, i * 0.05, 0.17, 0.24 + i * 0.05, 0.26, 0.12, M.armor, { n: 2.4, tilt: 0.06 });
      // 前胸：一面宽盾，两侧有棱
      const x = -0.5, y = 0.22 + bob;
      S.p(x + 0.06, y, 0.2, 0.42, 0.44, 0.34, 0.2, M.armor, { n: 2.5, tilt: 0.08, taper: 0.12, rough: 0.06 });
      S.p(x - 0.02, y - 0.1, 0.34, 0.25, 0.27, 0.24, 0.24, M.armor, { n: 2.2, tilt: 0.06 });
      for (const [dx, dy, l] of [[0.24, -0.34, 0.34], [-0.04, -0.4, 0.26]]) S.c(x + dx, y + dy + 0.08, 0.3, 0.08, x + dx + 0.16, y + dy - l, 0.26, 0.008, M.claw);
      for (const [dx, dy] of [[0.2, 0.12], [0.05, 0.22]]) S.e(x + dx, y + dy, 0.5, 0.045, 0.075, 0.03, 0.3, M.hot);
      // 头：低着往前拱，额上一对短角
      const hx = -1.02, hy = 0.38 + bob + 0.02 * wave(p * 4 - 0.2);
      S.e(hx + 0.08, hy, 0.4, 0.3, 0.27, 0.24, 0.2, M.leg);
      S.p(hx - 0.02, hy - 0.1, 0.52, 0.28, 0.2, 0.18, -0.25, M.armor, { n: 2.3, taper: 0.25, tilt: 0.05 });
      for (const [z, l] of [[0.2, 0.9], [0.66, 1]]) S.tube([[hx, hy - 0.18, z], [hx - 0.26, hy - 0.32 * l, z], [hx - 0.34, hy - 0.68 * l, z]], 0.1, 0.01, M.claw);
      for (const s of [-1, 1]) S.tube([[hx - 0.14, hy + 0.12, 0.3 + s * 0.08], [hx - 0.36, hy + 0.14 + s * 0.06, 0.5], [hx - 0.46, hy + 0.3, 0.5]], 0.07, 0.012, M.claw);
      S.e(hx - 0.12, hy + 0.05, 0.64, 0.085, 0.05, 0.04, 0.45, M.hot);
      S.e(hx + 0.05, hy + 0.06, 0.63, 0.05, 0.035, 0.03, 0.45, M.hot);
      crest(S, M, [[x + 0.3, y - 0.3, 0.34, 0.3, -0.62, 0.1], [hx - 0.02, hy - 0.2, 0.5, -0.02, -0.6, 0.075]]);
      S.flush(g, bloom);
    },

    // 腹囊：q 是引信烧了多少，越烧越鼓越亮，鞘翅被撑开
    'popper.sac'(S, g, bloom, q) {
      const M = popperMats();
      fuse = q;
      const R = 0.68 + 0.24 * q, x = 0.52, y = 0.08 - 0.2 * q;
      halo(bloom, x, y, R * 1.5, mix(M.c, [255, 120, 30], 0.3), 0.35 + 0.65 * q, q * 0.5);
      S.e(x, y, -0.1, R * 1.06, R * 0.96, 0.6, -0.28, M.sac);
      S.e(x + 0.28 * R, y - 0.3 * R, -0.05, R * 0.74, R * 0.7, 0.55, 0.2, M.sac);
      S.e(x - 0.36 * R, y - 0.28 * R, -0.05, R * 0.58, R * 0.6, 0.5, 0, M.sac);
      S.e(x + 0.5 * R, y + 0.34 * R, 0, R * 0.5, R * 0.42, 0.42, 0.4, M.sac);
      // 囊上的气泡，烧得越旺越多
      for (let i = 0; i < 6 + floor(q * 7); i++) {
        const a = rand(61, i) * TAU, d = R * (0.25 + 0.6 * rand(62, i)), s = 0.05 + 0.06 * rand(63, i) + 0.03 * q;
        S.e(x + cos(a) * d * 1.1, y - 0.08 + sin(a) * d * 0.9, 0.5 - d * 0.35, s, s, s, 0, M.hot);
      }
      // 勒在外面的甲带：平时箍着，涨起来就被崩开
      const spread = 1 + 0.12 * q;
      for (let i = 0; i < 3; i++) {
        const o = -0.52 + i * 0.5, pts = [];
        for (let j = 0; j <= 6; j++) {
          const u = j / 6 - 0.5, b = 1 - 0.32 * o * o;
          pts.push([x + (o * (0.92 + 0.2 * q) + (0.22 + 0.1 * o) * (1 - 4 * u * u) * (o < 0 ? -0.6 : 0.8)) * R * 1.05, y + u * 1.94 * R * b * spread - 0.06, 0.12 + 0.52 * cos(u * PI)]);
        }
        S.tube(pts, 0.105 - 0.03 * q, 0.05, M.armor, 1.6);
      }
      // 背脊：一片片翘起的鞘翅残片
      for (let i = 0; i < 4; i++) {
        const a = -2.5 + i * 0.52 + 0.06 * q, d = R * (0.98 + 0.08 * q);
        S.p(x + 0.06 + cos(a) * d, y - 0.1 + sin(a) * d * 0.96, 0.1 + i * 0.02, 0.27, 0.16, 0.14, a + PI / 2 + 0.25 * q, M.armor, { n: 2.3, tilt: 0.08, rough: 0.12 });
        S.c(x + 0.06 + cos(a) * d, y - 0.1 + sin(a) * d * 0.96, 0.18, 0.07, x + 0.16 + cos(a) * (d + 0.3), y - 0.1 + sin(a) * (d + 0.28), 0.14, 0.008, M.claw);
      }
      crest(S, M, [[x + 0.45 * R, y - 0.8 * R, 0.1, 0.34, -0.42, 0.09], [x + 0.95 * R, y - 0.25 * R, 0.1, 0.46, -0.16, 0.08]]);
      S.flush(g, bloom);
      fuse = 0;
    },

    slime: drawJelly,

    // 噬能飞虱：驼背、大复眼、一根长口器。叮上之后腹部一鼓一鼓地往里抽
    leech(S, g, bloom, p, bite) {
      const M = mats('leech');
      const c = M.c;
      M.body ||= material({ shadow: [18, 8, 34], mid: [96, 58, 150], light: [236, 214, 255], spec: 0.95, gloss: 34, rim: mix(c, WHITE, 0.3), rimPower: 1.2, ridge: 22, blend: 0.02, iris: [30, 90, 170] });
      M.leg ||= material({ ...M.body, ridge: 0, mid: [84, 50, 138], blend: 0.03, bump: 0.12 });
      M.gut ||= material({ shadow: mix(c, INK, 0.6), mid: mix(c, [70, 20, 140], 0.25), light: mix(c, WHITE, 0.6), spec: 1.2, gloss: 48, rim: mix(c, WHITE, 0.5), rimPower: 1.5, bump: 0.08, blend: 0.1, heat: 0.75,
        glow: mix(c, [255, 120, 255], 0.4), glowAt: (u, v, n, nz) => 0.12 + fuse * (0.2 + nz * 0.55) + (n > 0.62 ? 0.2 : 0) });
      M.eye ||= material({ shadow: [60, 0, 60], mid: [255, 60, 190], light: [255, 214, 246], spec: 1.4, gloss: 60, glow: [255, 70, 200], glowAt: (u, v, n, nz) => 0.08 + 0.3 * nz, bump: 0.9, grain: 15, blend: 0 });
      M.vein ||= material({ glow: mix(c, WHITE, 0.45), glowFlat: true, blend: 0, bump: 0 });
      const suck = bite ? 0.5 - 0.5 * cos(p * TAU) : 0, sway = 0.05 * wave(p);
      const bob = bite ? 0.03 * wave(p - 0.1) : 0;
      const jump = (hx, hy, kx, ky, fx, fy, z, r) => { // 折成 Z 形的腿
        S.c(hx, hy, z * 0.6, r * 1.3, kx, ky, z, r * 0.85, M.leg);
        S.e(kx, ky, z, r, r, r, 0, M.leg);
        S.c(kx, ky, z, r * 0.8, lerp(kx, fx, 0.6) + 0.06, lerp(ky, fy, 0.55), z, r * 0.55, M.leg);
        S.c(lerp(kx, fx, 0.6) + 0.06, lerp(ky, fy, 0.55), z, r * 0.55, fx, fy, z, 0.012, M.claw);
      };
      const by = -0.12 + bob;
      for (const s of [-1, 1]) {
        const d = sway * s, z = s * 0.34;
        if (bite) { // 六条腿扒住
          jump(-0.3, by + 0.16, -0.78, by - 0.06 + s * 0.04, -1.1 + s * 0.05, 0.74, z, 0.06);
          jump(-0.02, by + 0.24, -0.34, by + 0.5, -0.62 + s * 0.06, 0.96, z, 0.06);
          jump(0.24, by + 0.22, 0.9 + d, by - 0.36 + s * 0.06, 0.34 + s * 0.08, 1.02, z, 0.1);
        } else { // 飞着时垂在下面晃
          jump(-0.3, by + 0.18, -0.62 + d, by + 0.42, -0.52 + d * 2, by + 0.86, z, 0.055);
          jump(-0.04, by + 0.26, -0.24 + d, by + 0.6, -0.06 + d * 2.4, by + 1.02, z, 0.055);
          jump(0.24, by + 0.22, 0.86 + d, by - 0.16 + s * 0.06, 0.94 + d * 2, by + 0.94, z, 0.1);
        }
      }
      // 腹：半透明的囊，外面箍着甲环；抽一口鼓一下
      const full = bite ? 0.16 + 0.14 * suck : 0.02 * wave(p * 2);
      fuse = bite ? 0.55 + 0.45 * suck : 0.12;
      const ab = [];
      for (let i = 0; i < 5; i++) {
        const k = i / 4, a = 0.1 + k * 0.95;
        ab.push([0.32 + 0.74 * sin(a) * (1 + full * 0.3), by + 0.02 + 0.78 * (1 - cos(a)) * (1 + full * 0.3) + sway * k * 0.6, (0.4 - 0.23 * k * k) * (1 + full * (1.2 - k * 0.6)), a]);
      }
      for (let i = 4; i >= 0; i--) S.e(ab[i][0], ab[i][1], 0, ab[i][2] * 0.78, ab[i][2], ab[i][2], ab[i][3], M.gut);
      ab.forEach(([x, y, r, a], i) => S.p(x - 0.05 * cos(a) + 0.02, y - r * 0.5, 0.16 + (4 - i) * 0.04, 0.15, r * 0.62, r * 0.5, a, M.body, { n: 2.3, tilt: 0.07 }));
      S.c(ab[4][0], ab[4][1], 0, 0.1, ab[4][0] + 0.02, ab[4][1] + 0.34, 0, 0.01, M.claw);
      // 驼背的胸
      S.e(0.02, by - 0.06, 0.08, 0.44, 0.38, 0.38, 0.1, M.body);
      for (let i = 0; i < 3; i++) S.p(0.24 - i * 0.22, by - 0.18 + 0.02 * i, 0.22 + i * 0.05, 0.22, 0.3 - i * 0.02, 0.26, 0.28 - i * 0.2, M.body, { n: 2.3, tilt: 0.09, rough: 0.05 });
      for (const [x, l] of [[0.26, 0.3], [0.04, 0.36], [-0.18, 0.26]]) S.c(x, by - 0.4, 0.2, 0.06, x + 0.2, by - 0.42 - l, 0.16, 0.008, M.claw);
      // 头和口器
      const hx = -0.52, hy = by + 0.06 + (bite ? 0.03 * suck : 0);
      S.e(hx + 0.12, hy, 0.18, 0.3, 0.26, 0.26, 0.3, M.body);
      S.e(hx - 0.06, hy - 0.04, 0.32, 0.21, 0.23, 0.18, 0.2, M.eye);
      const tip = bite ? [-1.12, 1.02] : [-1.24 + sway, hy + 0.66 + sway], root = [hx - 0.16, hy + 0.16];
      const mid = [lerp(root[0], tip[0], 0.45) - (bite ? 0.02 : 0.08), lerp(root[1], tip[1], 0.45) + (bite ? 0 : -0.04)];
      S.c(...root, 0.3, 0.12, ...mid, 0.3, 0.07, M.leg);
      S.c(...mid, 0.3, 0.055, ...tip, 0.3, 0.014, M.claw);
      for (const s of [-1, 1]) S.tube([[hx - 0.12, hy + 0.12, 0.3 + s * 0.1], [hx - 0.4, hy + 0.12 + s * 0.08, 0.34], [hx - 0.46, hy + 0.36 + s * 0.06 + sway * 0.5, 0.34]], 0.04, 0.008, M.leg);
      for (const s of [-1, 1]) S.tube([[hx - 0.02, hy - 0.2, 0.26 * s], [hx - 0.26, hy - 0.5, 0.2 * s], [hx - 0.62 - 0.06 * s, hy - 0.56 + 0.06 * wave(p - 0.2) + 0.08 * s, 0.2 * s]], 0.03, 0.007, M.leg);
      if (bite) { // 光点顺着口器一节节往上走
        for (let i = 0; i < 4; i++) {
          const q = frac(i / 4 + p), low = q < 0.55, k = low ? q / 0.55 : (q - 0.55) / 0.45, [A, B] = low ? [tip, mid] : [mid, root];
          const x = lerp(A[0], B[0], k), y = lerp(A[1], B[1], k);
          S.e(x, y, 0.42, 0.05, 0.05, 0.04, 0, M.vein);
          halo(bloom, x, y, 0.16, c, 0.6, 0.5);
        }
        halo(bloom, 0.62, by + 0.2, 0.7, c, 0.35 + 0.4 * suck, 0.2);
      }
      crest(S, M, [[0.12, by - 0.36, 0.3, 0.16, -0.62, 0.075], [-0.16, by - 0.32, 0.34, -0.02, -0.56, 0.07], [hx + 0.02, hy - 0.2, 0.4, -0.28, -0.4, 0.055]]);
      S.flush(g, bloom);
      fuse = 0;
    },

    // 两对翅膀扇成一片虚影
    'leech.wing'(S, g, bloom, p) {
      const c = mats('leech').c, pale = sheen(c), up = 0.5 + 0.5 * wave(p);
      for (const [x, y, len, wide, base, dim] of [[0.16, -0.36, 1.0, 0.26, -0.95, 0.75], [0.02, -0.4, 1.32, 0.3, -1.28, 1]]) {
        for (let i = 0; i < 3; i++) {
          const a = base + (up - 0.5) * 0.85 + (i - 1) * 0.17, k = i === 1 ? 1 : 0.45;
          g.save();
          g.translate(x, y); g.rotate(a);
          g.beginPath(); g.moveTo(0, 0);
          g.bezierCurveTo(len * 0.35, -wide * 1.2, len * 0.95, -wide * 1.25, len, -wide * 0.15);
          g.bezierCurveTo(len * 0.95, wide * 0.75, len * 0.4, wide * 0.55, 0, 0);
          const f = g.createLinearGradient(0, 0, len, 0);
          f.addColorStop(0, css(c, 0.5 * k * dim)); f.addColorStop(0.6, css(mix(c, [120, 220, 255], 0.55), 0.3 * k * dim)); f.addColorStop(1, css(pale, 0.42 * k * dim));
          g.fillStyle = f; g.fill();
          g.lineWidth = 0.025; g.strokeStyle = css(pale, 0.7 * k * dim); g.stroke();
          if (i === 1) for (const v of [-0.62, -0.2, 0.25]) line(g, [[0.04, 0], [len * 0.5, v * wide * 1.1], [len * 0.9, v * wide * 0.9]], 0.016, css(pale, 0.55 * dim));
          g.restore();
        }
      }
    },

    // 浮囊巢体：一只大气囊拖着骨架，囊里看得见没长成的弹
    floater(S, g, bloom, p) {
      const M = floaterMats();
      const c = M.c, pale = sheen(c), deep = mix(c, [10, 40, 130], 0.6), hot = [255, 176, 90];
      const br = 0.02 * wave(p), bx = 0.06, by = -0.5, rx = 1.2 * (1 + br), ry = 0.74 * (1 - br);
      const strand = (x, len, o, sway) => Array.from({ length: 12 }, (_, i) => {
        const q = i / 11;
        return [x + sway * q ** 1.1 * wave(p - q * 0.8 + o) + 0.22 * q * q, 0.2 + len * q];
      });
      const fade = (len, col, a) => {
        const f = g.createLinearGradient(0, 0.2, 0, 0.2 + len);
        f.addColorStop(0, css(col, a)); f.addColorStop(0.6, css(col, a * 0.7)); f.addColorStop(1, css(col, 0.06));
        return f;
      };
      g.lineCap = 'round'; g.lineJoin = 'round';
      // 远侧触须
      [[-0.5, 1.1, 0.1], [0.1, 1.45, 0.55], [0.55, 1.25, 0.3], [0.85, 0.95, 0.8]].forEach(([x, len, o]) => ribbon(g, strand(x, len, o, 0.12), 0.08, 0.02, fade(len, deep, 0.85)));
      // 囊顶的帆：几根骨撑起来的薄膜
      const N = 7, ribs = Array.from({ length: N }, (_, i) => {
        const k = i / (N - 1), a = PI * (1.14 + k * 0.72), h = 0.2 + 0.38 * sin(PI * (0.12 + k * 0.76)) ** 1.2;
        const x = bx + cos(a) * rx, y = by + sin(a) * ry;
        return [[x, y + 0.05], [x + 0.1 + 0.05 * wave(p - k * 0.5), y - h]];
      });
      g.beginPath(); g.moveTo(...ribs[0][0]);
      ribs.forEach(([, b], i) => {
        if (!i) { g.lineTo(...b); return; }
        const a = ribs[i - 1][1];
        g.quadraticCurveTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 0.13, ...b);
      });
      g.lineTo(...ribs[N - 1][0]); g.closePath();
      const sail = g.createLinearGradient(0, by - ry - 0.5, 0, by);
      sail.addColorStop(0, css(mix(pale, [255, 150, 220], 0.35), 0.75)); sail.addColorStop(0.6, css(c, 0.45)); sail.addColorStop(1, css(deep, 0.5));
      g.fillStyle = sail; g.fill(); g.lineWidth = 0.03; g.strokeStyle = css(pale, 0.9); g.stroke();
      ribs.forEach((r) => line(g, [r[0], [(r[0][0] + r[1][0]) / 2 + 0.02, (r[0][1] + r[1][1]) / 2], r[1]], 0.035, css(pale, 0.85)));

      // 气囊：深色囊液 → 里面的胚弹 → 半透明外膜
      const bag = (k) => {
        g.beginPath(); g.moveTo(bx - rx * k, by + 0.06);
        g.bezierCurveTo(bx - rx * 1.02 * k, by - ry * 0.95 * k, bx - rx * 0.4 * k, by - ry * 1.12 * k, bx + rx * 0.08, by - ry * 1.02 * k);
        g.bezierCurveTo(bx + rx * 0.72 * k, by - ry * 0.95 * k, bx + rx * 1.08 * k, by - ry * 0.3 * k, bx + rx * 1.1 * k, by + 0.16 * k);
        g.bezierCurveTo(bx + rx * 0.98 * k, by + ry * 0.86 * k, bx - rx * 0.8 * k, by + ry * 1.12 * k, bx - rx * k, by + 0.06);
        g.closePath();
      };
      halo(g, bx, by, 1.5, c, 0.22);
      bag(0.985);
      const f = g.createRadialGradient(bx + 0.1, by + 0.2, 0.05, bx, by, 1.2);
      f.addColorStop(0, css(mix(c, [255, 210, 170], 0.4), 0.95)); f.addColorStop(0.4, css(mix(c, deep, 0.45), 0.92)); f.addColorStop(1, css(mix(deep, INK, 0.45), 0.94));
      g.fillStyle = f; g.fill();
      for (const [x, y, r, a, o] of [[-0.5, -0.46, 0.2, 0.5, 0], [-0.02, -0.66, 0.17, -0.3, 0.3], [0.08, -0.26, 0.21, 0.15, 0.6], [0.56, -0.5, 0.19, -0.6, 0.15]]) {
        const d = 0.03 * wave(p + o), t = a + 0.15 * wave(p + o + 0.2), cx = cos(t), sy = sin(t);
        S.tube([[x + cx * r * 1.5, y + d + sy * r * 1.5, 0], [x, y + d, 0], [x - cx * r * 1.4, y + d - sy * r * 1.4, 0]], r * 0.35, r * 0.85, M.seed);
        S.e(x - cx * r * 1.25, y + d - sy * r * 1.25, 0.1, r * 0.72, r * 0.62, r * 0.5, t, M.seed);
        halo(bloom, x - cx * r, y + d - sy * r, r * 1.8, hot, 0.5);
      }
      S.flush(g, bloom);
      g.save(); bag(1); g.clip();
      const film = g.createRadialGradient(bx - 0.1, by + 0.02, 0.2, bx, by, 1.25);
      film.addColorStop(0, css(c, 0.08)); film.addColorStop(0.55, css(c, 0.26)); film.addColorStop(0.85, css(mix(c, deep, 0.2), 0.66)); film.addColorStop(1, css(pale, 0.9));
      g.fillStyle = film; g.fillRect(-2, -2, 4, 3.2);
      const vol = g.createLinearGradient(-0.7, -1.25, 0.6, 0.35);
      vol.addColorStop(0, css(WHITE, 0.4)); vol.addColorStop(0.32, css(WHITE, 0)); vol.addColorStop(0.62, css(deep, 0)); vol.addColorStop(1, css([4, 14, 60], 0.72));
      g.fillStyle = vol; g.fillRect(-2, -2, 4, 3.2);
      // 囊壁的经线
      for (let i = 0; i < 7; i++) {
        const k = -0.86 + i * 0.29;
        const seam = () => { g.beginPath(); g.moveTo(bx + 0.05 + k * 0.25, by - ry * 1.05); g.bezierCurveTo(bx + k * rx * 1.05, by - ry * 0.7, bx + k * rx * 1.18, by + ry * 0.3, bx + k * rx * 0.72, by + ry); };
        seam(); g.lineWidth = 0.055; g.strokeStyle = css(deep, 0.4); g.stroke();
        seam(); g.lineWidth = 0.02; g.strokeStyle = css(pale, 0.55); g.stroke();
      }
      for (let i = 0; i < 18; i++) { g.fillStyle = css(pale, 0.4); g.beginPath(); g.ellipse(bx + (rand(71, i) - 0.5) * 2.1, by + (rand(72, i) - 0.7) * 1.1, 0.03, 0.02, 0.4, 0, TAU); g.fill(); }
      g.restore();
      bag(1); g.lineWidth = 0.035; g.strokeStyle = css(mix(pale, WHITE, 0.25), 0.9); g.stroke();
      g.beginPath(); g.moveTo(bx - rx * 0.86, by - 0.12);
      g.bezierCurveTo(bx - rx * 0.8, by - ry * 0.7, bx - rx * 0.45, by - ry * 0.92, bx - rx * 0.08, by - ry * 0.9);
      g.bezierCurveTo(bx - rx * 0.4, by - ry * 0.74, bx - rx * 0.66, by - ry * 0.52, bx - rx * 0.86, by - 0.12);
      g.fillStyle = css(WHITE, 0.7); g.fill();
      g.beginPath(); g.ellipse(bx + rx * 0.42, by - ry * 0.74, 0.16, 0.045, 0.32, 0, TAU); g.fillStyle = css(WHITE, 0.45); g.fill();

      // 龙骨和抱住气囊的肋
      for (let i = 0; i < 4; i++) {
        const x = -0.62 + i * 0.46, o = (i - 1.5) * 0.24;
        S.tube([[x, 0.2, 0.3], [x + o * 0.7, 0.02, 0.6], [x + o * 1.35, -0.32, 0.66], [x + o * 1.3 + 0.04, -0.62 + 0.05 * abs(i - 1.5), 0.5]], 0.1, 0.018, M.bone);
      }
      for (let i = 0; i < 6; i++) S.p(0.92 - i * 0.33, 0.2 + 0.01 * wave(p - i * 0.1), i * 0.045, 0.25, 0.17 + 0.05 * sin(PI * (i + 0.6) / 6), 0.24, -0.04, M.bone, { n: 2.4, tilt: 0.08, rough: 0.06 });
      S.tube([[1.0, 0.2, 0], [1.32, 0.12 + 0.04 * wave(p - 0.2), 0], [1.6, 0.26 + 0.07 * wave(p - 0.35), 0]], 0.13, 0.012, M.bone);
      // 头：前端一簇小眼
      S.p(-1.02, 0.2, 0.26, 0.28, 0.19, 0.22, 0.12, M.bone, { n: 2.3, taper: 0.25 });
      for (const [x, y, r] of [[-1.14, 0.17, 0.055], [-1.0, 0.13, 0.045], [-1.04, 0.26, 0.04], [-0.88, 0.17, 0.035]]) S.e(x, y, 0.47, r * 1.2, r, 0.04, 0.2, M.eye);
      for (const s of [-1, 1]) S.tube([[-1.18, 0.28, 0.24], [-1.42, 0.36 + s * 0.05, 0.24], [-1.5, 0.56 + s * 0.06 + 0.04 * wave(p + s * 0.2), 0.22]], 0.05, 0.008, M.claw);
      crest(S, M, [[-0.86, 0.06, 0.36, -0.34, -0.5, 0.09], [-1.06, 0.1, 0.4, -0.42, -0.24, 0.075], [0.98, 0.12, 0.2, 0.5, -0.36, 0.09]]);
      S.flush(g, bloom);
      // 近侧触须
      [[-0.78, 0.95, 0.4], [-0.2, 1.3, 0], [0.42, 1.5, 0.65], [0.7, 1.1, 0.2]].forEach(([x, len, o]) => {
        const pts = strand(x, len, o, 0.15);
        ribbon(g, pts, 0.1, 0.02, fade(len, c, 0.95));
        line(g, pts.slice(0, 8), 0.02, css(WHITE, 0.5));
        for (const i of [3, 6, 9]) { halo(g, ...pts[i], 0.07, pale, 0.9, 0.4); halo(bloom, ...pts[i], 0.12, c, 0.4); }
      });
    },

    // 两个弹舱：q 是张开多少。单独一张，叠在身子上
    'floater.pod'(S, g, bloom, q) {
      const M = floaterMats();
      const open = smooth(q), hot = [255, 150, 70];
      for (const [x, y, s, z] of [[0.36, 0.42, 0.88, 0], [-0.42, 0.44, 1, 0.3]]) {
        const a = PI * 0.5 + 0.62, ux = cos(a), uy = sin(a), vx = -uy, vy = ux; // 舱口朝左下
        S.tube([[x + 0.14 * s, y - 0.26 * s, z], [x + 0.08 * s, y - 0.1 * s, z], [x, y, z]], 0.12 * s, 0.17 * s, M.bone);
        S.e(x + ux * 0.1 * s, y + uy * 0.1 * s, z, 0.25 * s, 0.22 * s, 0.22 * s, a, M.bone);
        // 弹头从里面顶出来
        const out = 0.2 + 0.26 * open;
        S.e(x + ux * out * s, y + uy * out * s, z + 0.06, 0.24 * s, 0.13 * s, 0.13 * s, a, M.seed);
        if (open > 0.05) S.e(x + ux * (out + 0.17) * s, y + uy * (out + 0.17) * s, z + 0.14, 0.08 * s, 0.07 * s, 0.05, a, M.tip);
        for (const o of [-1, 0.15, 1]) { // 三片舱瓣
          const w = o * (0.14 + 0.2 * open) * s, b = z + (o === 0.15 ? 0.2 * (1 - open * 0.2) : 0.08), l = 0.52 - 0.08 * open;
          S.tube([
            [x + vx * o * 0.14 * s, y + vy * o * 0.14 * s, b],
            [x + ux * 0.26 * s + vx * (w * 1.25 + o * 0.05 * s), y + uy * 0.26 * s + vy * (w * 1.25 + o * 0.05 * s), b + 0.05],
            [x + ux * l * s + vx * w * (0.3 + 1.3 * open), y + uy * l * s + vy * w * (0.3 + 1.3 * open), b],
          ], 0.12 * s, 0.018, M.shell);
        }
        halo(bloom, x + ux * 0.4 * s, y + uy * 0.4 * s, (0.25 + 0.4 * open) * s, hot, 0.2 + 0.75 * open, 0.3);
      }
      S.flush(g, bloom);
    },

    // 三瞳柱兽的三条腿：膝盖高过身子，小腿像石柱
    'tripod.legs'(S, g, bloom, p) {
      const M = tripodMats();
      [[0.32, 2 / 3, -0.5, 0.86], [1.24, 1 / 3, 0, 0.96], [-1.12, 0, 0.3, 1]].forEach(([fx, ph, z, s]) => {
        const [dx, up] = step(p + ph, 0.5, 0.3, 0.7);
        const x = fx + dx, y = 0.9 - up - (z < 0 ? 0.1 : 0), hx = clamp(fx, -0.4, 0.4) * 0.8, hy = -0.5;
        const [kx, ky] = z < 0 ? [lerp(hx, x, 0.55) + 0.22, -0.92 - up * 0.3] : knee(hx, hy, x, y - 0.1, 1.02, 1.62, fx < 0 ? 1 : -1);
        S.c(hx, hy, z * 0.5, 0.2 * s, kx, ky, z, 0.13 * s, M.flesh);
        const th = atan2(ky - hy, kx - hx), a = atan2(y - ky, x - kx), len = hypot(x - kx, y - ky);
        const on = (q, side = 0) => [lerp(kx, x, q) - sin(a) * side * s, lerp(ky, y, q) + cos(a) * side * s];
        S.p(lerp(hx, kx, 0.55), lerp(hy, ky, 0.55), z + 0.1, 0.36 * s, 0.17 * s, 0.17, th, M.mask, { n: 3, tilt: 0.05, rough: 0.2 });
        // 小腿是一根石柱：上粗下细，两道箍，正面一条红缝
        S.c(kx, ky, z + 0.02, 0.21 * s, ...on(0.94), z + 0.02, 0.12 * s, M.bone);
        S.p(...on(0.36), z + 0.12, len * 0.3, 0.185 * s, 0.16, a, M.mask, { n: 4, tilt: 0.04, rough: 0.22, taper: -0.12 });
        S.p(...on(0.76), z + 0.1, len * 0.19, 0.145 * s, 0.13, a, M.mask, { n: 4, tilt: 0.04, rough: 0.22, taper: -0.12 });
        S.e(...on(0.36, 0.02), z + 0.285, len * 0.2, 0.024, 0.02, a, M.seam);
        for (const q of [0.62, 0.95]) S.p(...on(q), z + 0.12, 0.06, (0.24 - q * 0.08) * s, 0.2, a, M.bone, { n: 2.6 });
        S.p(kx, ky, z + 0.14, 0.23 * s, 0.24 * s, 0.24, a + 0.4, M.mask, { n: 2.8, rough: 0.2 });
        S.c(kx, ky - 0.08, z + 0.1, 0.1 * s, kx + (fx < 0 ? -0.06 : 0.12), ky - 0.44 * s, z, 0.01, M.claw);
        S.p(x, y + 0.02, z + 0.1, 0.25 * s, 0.11, 0.2, 0, M.bone, { n: 2.6 });
        for (const o of [-1, 0, 1]) S.c(x + o * 0.14 - 0.02, y, z + 0.22, 0.075, x + o * 0.2 - 0.05, y + 0.1, z + 0.24, 0.02, M.claw);
      });
      S.flush(g, bloom);
    },

    // 三瞳柱兽的身子：一张倒三角的骨面，三只大眼
    tripod(S, g, bloom, p) {
      const M = tripodMats();
      const breathe = 0.018 * wave(p);
      const x = -0.02, y = -0.5;
      // 背鳍，三片
      [[0.42, -0.3, 0.62, -0.72], [0.2, -0.52, 0.34, -1.02], [-0.06, -0.6, 0.04, -1.0]].forEach(([dx, dy, tx, ty], i) => {
        const w = 0.03 * wave(p - i * 0.12);
        S.tube([[x + dx, y + dy + 0.12, -0.2], [x + dx + (tx - dx) * 0.4 - 0.06, y + (dy + ty) / 2, -0.2], [x + tx + w, y + ty, -0.24]], 0.2, 0.012, M.bone);
      });
      // 身子
      S.e(x + 0.12, y + 0.02, 0, 0.74 + breathe, 0.68 + breathe, 0.52, 0.2, M.flesh);
      S.e(x + 0.2, y + 0.48, -0.05, 0.42, 0.34, 0.36, 0, M.flesh);
      for (const [dx, dy, rx, ry, rot] of [[0.66, -0.12, 0.24, 0.42, 0.25], [0.52, 0.32, 0.26, 0.28, 0.7], [0.5, -0.46, 0.27, 0.26, -0.5]]) S.p(x + dx + breathe, y + dy, 0.14, rx, ry, 0.2, rot, M.bone, { n: 2.6, tilt: 0.08, rough: 0.14 });
      // 下巴垂着的须
      for (let i = 0; i < 6; i++) {
        const q = i / 5, sx = x - 0.34 + q * 0.7, l = 0.32 + 0.2 * ((i * 3) % 4) / 3, d = 0.07 * wave(p * 2 - i * 0.13);
        S.tube([[sx, y + 0.5, 0.1], [sx - 0.03 + d * 0.4, y + 0.66 + l * 0.4, 0.12], [sx + 0.04 + d, y + 0.72 + l, 0.1]], 0.07, 0.01, i % 2 ? M.flesh : M.claw);
      }
      // 骨面：一整块倒三角的盾，中间起棱，三个眼窝
      S.p(x - 0.2, y - 0.1, 0.3, 0.74, 0.62, 0.3, PI / 2, M.mask, { n: 3.4, taper: -0.42, rough: 0.1 });
      S.p(x - 0.26, y - 0.56, 0.5, 0.5, 0.15, 0.2, -0.06, M.mask, { n: 2.8, rough: 0.16, tilt: 0.03 });
      S.tube([[x - 0.27, y - 0.02, 0.6], [x - 0.3, y + 0.26, 0.62], [x - 0.3, y + 0.52, 0.5]], 0.075, 0.11, M.bone);
      TRIPOD_EYES.forEach(([ex, ey, r], i) => {
        S.e(ex, ey, 0.52, r * 1.36, r * 1.3, 0.12, 0, M.socket);
        S.e(ex - 0.02, ey, 0.56, r * 1.05, r * 1.02, 0.14, 0, M.ball);
        S.e(ex - 0.045, ey + 0.01, 0.665, r * 0.66, r * 0.68, 0.06, 0, M.iris);
        S.e(ex - 0.06, ey + 0.01, 0.71, r * (0.15 + 0.05 * wave(p + i / 3)), r * 0.46, 0.05, 0, M.pupil);
        // 眼眶上沿压下来的骨檐
        for (const o of [-1, 0, 1]) S.p(ex + o * r * 0.82, ey - r * (1.06 - 0.3 * o * o), 0.62, r * 0.5, r * 0.3, 0.14, o * 0.62, M.mask, { n: 2.6, tilt: 0.03 });
        halo(bloom, ex - 0.04, ey, r * 2, M.c, 0.5);
      });
      for (const [dx, dy, tx, ty] of [[-0.6, -0.52, -0.86, -0.98], [0.2, -0.62, 0.26, -1.14]]) S.tube([[x + dx, y + dy, 0.4], [x + (dx + tx) / 2 - 0.08, y + (dy + ty) / 2 + 0.06, 0.4], [x + tx, y + ty, 0.36]], 0.13, 0.012, M.claw); // 额角
      // 两颊的獠牙
      for (const [dx, dy, tx, ty, z] of [[-0.62, 0.22, -0.86, 0.66, 0.4], [0.14, 0.3, 0.12, 0.76, 0.4], [-0.34, 0.56, -0.44, 0.92, 0.46]]) S.c(x + dx, y + dy, z, 0.11, x + tx, y + ty, z, 0.012, M.claw);
      crest(S, M, [[x - 0.42, y - 0.66, 0.4, -0.34, -0.56, 0.1], [x + 0.06, y - 0.72, 0.36, 0.1, -0.76, 0.11], [x + 0.62, y - 0.42, 0.2, 0.46, -0.5, 0.1]]);
      S.flush(g, bloom);
    },

    // 巢主的腿：三对，粗、稳，一次只抬一两条
    'boss.legs'(S, g, bloom, p) {
      const M = bossMats();
      const feet = [[-0.5, -0.86, 0], [0.34, 0.3, 0.36], [1.02, 1.46, 0.68]];
      for (const s of [-1, 1]) {
        feet.forEach(([hx, fx, ph], i) => {
          const [dx, up] = step(p + ph + (s > 0 ? 0.5 : 0), 0.3, 0.2, 0.72);
          const x = fx + dx + s * 0.1, y = 0.94 - up - (s < 0 ? 0.1 : 0), z = s * 0.4, hy = 0.12;
          const [kx, ky] = knee(hx, hy, x, y, 0.62, 0.78, i < 2 ? 1 : -1), a = atan2(y - ky, x - kx);
          S.c(hx, hy, z, 0.24, kx, ky, z + 0.05, 0.17, M.hide);
          S.c(kx, ky, z + 0.05, 0.16, x, y - 0.04, z + 0.05, 0.1, M.hide);
          S.p(lerp(hx, kx, 0.55), lerp(hy, ky, 0.55), z + 0.16, 0.3, 0.2, 0.18, atan2(ky - hy, kx - hx), M.armor, { n: 2.6, tilt: 0.06, rough: 0.08 });
          for (let j = 0; j < 3; j++) S.p(lerp(kx, x, 0.2 + j * 0.25), lerp(ky, y, 0.2 + j * 0.25), z + 0.16, 0.16, 0.19 - j * 0.03, 0.16, a, M.armor, { n: 3, tilt: 0.06 });
          S.p(lerp(kx, x, 0.32), lerp(ky, y, 0.32), z + 0.3, 0.035, 0.16, 0.08, a, M.gold, { n: 2.6 });
          S.p(kx, ky, z + 0.2, 0.19, 0.19, 0.2, 0.5, M.armor, { n: 2.6 });
          S.c(kx, ky - 0.06, z + 0.16, 0.09, kx + (i < 2 ? -0.1 : 0.14), ky - 0.36, z + 0.1, 0.01, M.claw);
          S.p(x, y + 0.01, z + 0.12, 0.2, 0.09, 0.16, 0, M.armor, { n: 2.5 });
          for (const o of [-1, 0, 1]) S.c(x + o * 0.1 - 0.04, y, z + 0.22, 0.065, x + o * 0.16 - 0.12, y + 0.07, z + 0.24, 0.014, M.claw);
        });
      }
      S.flush(g, bloom);
    },

    // 巢主的身子：后面是一座育卵的穹顶，前面直起上身，头上一圈骨冠
    boss(S, g, bloom, p) {
      const M = bossMats();
      const c = M.c, br = wave(p), b2 = wave(p - 0.18);
      const hx = BOSS.head[0], hy = BOSS.head[1] + 0.025 * b2;
      // 冠后面的光轮
      const cx = hx + 0.3, cy = hy - 0.12;
      halo(g, cx, cy, 1.35, c, 0.4 + 0.08 * br);
      halo(bloom, cx, cy, 1.0, c, 0.35);
      const N = 9, horns = Array.from({ length: N }, (_, i) => {
        const k = i / (N - 1);
        return [-PI * (0.86 - k * 0.92) + 0.02 * wave(p - k * 0.4), 0.62 + 0.5 * sin(PI * (0.18 + k * 0.66)) + (i % 2 ? -0.16 : 0.14)];
      });
      const at = (a, d, bend = 0) => [cx + cos(a + bend) * d, cy + sin(a + bend) * d];
      // 冠骨之间的薄膜
      g.beginPath(); g.moveTo(cx, cy);
      horns.forEach(([a, l], i) => { const e = at(a, l * 0.72); if (!i) g.lineTo(...e); else g.quadraticCurveTo(...at((a + horns[i - 1][0]) / 2, 0.5), ...e); });
      g.closePath();
      const film = g.createRadialGradient(cx, cy, 0.1, cx, cy, 1);
      film.addColorStop(0, css([255, 240, 190], 0.75)); film.addColorStop(0.45, css(c, 0.42)); film.addColorStop(1, css([150, 60, 200], 0.5));
      g.fillStyle = film; g.fill();
      g.lineWidth = 0.03; g.strokeStyle = css(mix(c, WHITE, 0.4), 0.8); g.stroke();
      horns.forEach(([a, l], i) => {
        const pts = [at(a, 0.16), at(a, l * 0.5, -0.05), at(a, l * 0.82, 0.02), at(a, l, 0.12)].map((q) => [...q, -0.1]);
        S.tube(pts, i % 2 ? 0.075 : 0.105, 0.012, M.gold);
        if (!(i % 2)) S.e(...at(a, l * 0.55, -0.045), 0.02, 0.035, 0.07, 0.04, a + PI / 2, M.core);
      });
      S.flush(g, bloom);

      // 穹顶：里面是亮的，甲板之间一个个育卵的窝
      const ax = 0.74, ay = -0.3 + 0.012 * br, k = 1 + 0.014 * br;
      S.e(ax, ay, 0, 1.02 * k, 0.8 * k, 0.62, 0.12, M.brood);
      S.e(ax + 0.62, ay + 0.24, -0.05, 0.62 * k, 0.5 * k, 0.5, 0.35, M.brood);
      const slabs = [[1.62, 0.02, 0.26, 0.34, 0.8, 0], [1.42, -0.46, 0.32, 0.32, 0.65, 1], [1.02, -0.84, 0.36, 0.3, 0.3, 2], [0.48, -0.96, 0.38, 0.3, -0.06, 3], [0.02, -0.74, 0.3, 0.3, -0.4, 4]];
      slabs.forEach(([x, y, rx, ry, rot, lay], i) => {
        const d = 0.012 * wave(p - i * 0.1);
        S.p(x + d, y - d, 0.24 + lay * 0.05, rx, ry, 0.24, rot, M.armor, { n: 2.8, tilt: 0.1, rough: 0.1, taper: 0.1 });
        S.p(x + d + sin(rot) * -ry * 0.72, y - d + cos(rot) * ry * 0.72, 0.36 + lay * 0.05, rx * 0.8, 0.05, 0.1, rot, M.gold, { n: 3 }); // 下缘镶边
      });
      for (const [x, y, dx, dy, r] of [[1.6, -0.24, 0.42, -0.3, 0.12], [1.28, -0.72, 0.4, -0.5, 0.14], [0.8, -1.06, 0.3, -0.58, 0.15], [0.3, -1.1, 0.2, -0.46, 0.13]]) S.tube([[x, y, 0.2], [x + dx * 0.4, y + dy * 0.62, 0.18], [x + dx, y + dy, 0.12]], r, 0.012, M.claw);
      [[0.3, -0.42, 0.17], [0.72, -0.5, 0.19], [1.12, -0.4, 0.17], [0.5, -0.08, 0.18], [0.92, -0.06, 0.2], [1.32, -0.02, 0.15], [0.14, -0.1, 0.13]].forEach(([x, y, r], i) => {
        const q = 0.5 + 0.5 * wave(p + i * 0.37);
        S.e(x, y, 0.5, r * 1.22, r * 1.16, 0.14, 0.2, M.gold);
        S.e(x, y, 0.585, r * 0.92, r * 0.86, 0.09, 0, M.pit);
        S.e(x - 0.01, y + 0.02, 0.64, r * (0.5 + 0.08 * q), r * (0.58 + 0.06 * q), 0.08, 0.5, M.egg);
        halo(bloom, x, y, r * 1.6, c, 0.3 + 0.35 * q, 0.2);
      });
      // 裙甲：盖住腿根，一片片垂着
      for (let i = 0; i < 7; i++) {
        const x = 1.5 - i * 0.33, d = 0.02 * wave(p - i * 0.09);
        S.p(x + d, 0.24 + 0.04 * sin(i * 2.1), 0.42 + i * 0.02, 0.21, 0.32, 0.16, 0.12, M.armor, { n: 3, tilt: 0.05, rough: 0.08, taper: -0.1 });
        S.p(x + d - 0.03, 0.46 + 0.04 * sin(i * 2.1), 0.55 + i * 0.02, 0.15, 0.045, 0.08, 0.12, M.gold, { n: 2.6 });
        S.c(x + d - 0.02, 0.5, 0.56, 0.06, x + d - 0.07, 0.74, 0.54, 0.01, M.claw);
      }
      // 直起的上身，胸口一颗核
      S.tube([[0.12, 0.02, 0.3], [-0.34, -0.12, 0.36], [-0.56, -0.56, 0.36], [hx + 0.18, hy + 0.12, 0.34]], 0.5, 0.2, M.hide);
      [[-0.1, 0.08, 0.34, 0.36, 0.3], [-0.42, -0.02, 0.3, 0.36, 0.7], [-0.36, -0.44, 0.27, 0.3, 1.1], [-0.52, -0.76, 0.2, 0.25, 1.2]].forEach(([x, y, rx, ry, rot], i) => S.p(x, y + 0.01 * wave(p - i * 0.1), 0.5 + i * 0.03, rx, ry, 0.24, rot, M.armor, { n: 2.5, tilt: 0.07, rough: 0.06 }));
      const [ox, oy] = BOSS.core;
      S.p(ox + 0.03, oy, 0.66, 0.25, 0.29, 0.14, 0.2, M.gold, { n: 2.2 });
      S.e(ox + 0.01, oy, 0.72, 0.2, 0.23, 0.09, 0.2, M.pit);
      S.e(ox, oy, 0.76, 0.14 + 0.012 * br, 0.165 + 0.012 * br, 0.1, 0.2, M.core);
      halo(bloom, ox, oy, 0.6, c, 0.75, 0.4);
      // 头：长吻、盔额、四只眼一字排开
      S.e(hx + 0.06, hy + 0.04, 0.42, 0.38, 0.31, 0.28, 0.2, M.hide);
      const gape = 0.04 + 0.03 * wave(p - 0.3);
      S.tube([[hx + 0.06, hy + 0.22, 0.42], [hx - 0.24, hy + 0.38 + gape, 0.46], [hx - 0.58, hy + 0.42 + gape, 0.44]], 0.15, 0.03, M.hide);
      S.e(hx - 0.2, hy + 0.23, 0.48, 0.28, 0.08, 0.1, 0.22, M.core);
      S.p(hx - 0.14, hy, 0.54, 0.48, 0.235, 0.24, 0.3, M.armor, { n: 2.6, taper: 0.32, rough: 0.05, tilt: 0.04 });
      S.p(hx - 0.2, hy - 0.18, 0.7, 0.36, 0.05, 0.12, 0.34, M.gold, { n: 2.4 });
      for (let i = 0; i < 4; i++) S.e(hx - 0.42 + i * 0.16, hy - 0.055 + 0.045 * i, 0.8 - i * 0.012, 0.07, 0.036, 0.03, 0.62, M.core);
      for (const [o, l] of [[-0.5, 0.28], [-0.36, 0.23], [-0.22, 0.18]]) S.c(hx + o, hy + 0.15 - o * 0.06, 0.64, 0.05, hx + o - 0.05, hy + 0.15 - o * 0.06 + l, 0.64, 0.008, M.claw);
      for (const s of [0, 1]) S.tube([[hx - 0.02, hy + 0.24, 0.62 - s * 0.3], [hx - 0.34, hy + 0.56, 0.62 - s * 0.3], [hx - 0.74, hy + 0.58 - s * 0.05, 0.58 - s * 0.3]], 0.1, 0.012, M.claw);
      crest(S, M, [[hx + 0.02, hy - 0.2, 0.7, -0.12, -0.8, 0.09]]);
      S.flush(g, bloom);
    },

    // 巢主的一对镰臂：q 从拄着地到高举，放下来就是一下重击
    'boss.near': (S, g, bloom, q) => scythe(S, g, bloom, q, -0.24, 0),
    'boss.far': (S, g, bloom, q) => scythe(S, g, bloom, q, -0.4, 0.16),

    // 没有专门画法的种类：漂浮的几丁质孢核
    unknown(S, g, bloom, p, bite, kind) {
      const M = mats(kind);
      for (let i = 0; i < 9; i++) {
        const a = i / 9 * TAU + 0.1 * wave(p), r = 1.05 + 0.12 * wave(p + i / 9);
        S.tube([[cos(a) * 0.5, sin(a) * 0.5, 0], [cos(a + 0.18) * 0.8, sin(a + 0.18) * 0.8, 0], [cos(a) * r, sin(a) * r, 0]], 0.13, 0.012, M.claw);
      }
      S.e(0, 0, 0, 0.72, 0.68, 0.6, 0, M.plate);
      S.e(-0.2, 0, 0.36, 0.26, 0.3 + 0.04 * wave(p), 0.24, 0, M.glow);
      S.flush(g, bloom);
    },
  };

  /** 伞盖的收缩量：前四分之一急收，其余慢慢舒张 */
  function pump(p) {
    p = frac(p);
    return p < 0.24 ? smooth(p / 0.24) : 0.5 + 0.5 * cos(PI * ((p - 0.24) / 0.76) ** 0.72);
  }

  /** 爆囊水母和黏囊水母共用一套伞盖；黏囊的伞更矮更宽，长着疣，底下吊的是黏液囊 */
  function drawJelly(S, g, bloom, p, bite, name) {
    const goo = kindOf(name) === 'slime';
    const c = mats(kindOf(name)).c;
    const pale = sheen(c), deep = mix(c, goo ? [0, 70, 84] : [70, 10, 110], 0.55), hot = goo ? [240, 255, 130] : [255, 226, 150];
    const squeeze = (q) => 0.16 + 0.5 * pump(q); // 慢慢漂，只轻轻收缩，不是一窜一窜的
    const s0 = squeeze(p), s1 = squeeze(p - 0.07); // 伞缘比伞顶慢半拍
    const flare = 1 - s1;
    // 收缩时向前窜，舒张时滑行着被水拖慢
    const surge = -0.17 * squeeze(p - 0.13) + 0.08;
    const H = goo ? 0.56 + 0.26 * s0 : 0.64 + 0.38 * s0, W = (goo ? 1.1 : 1) - 0.27 * s0, mw = 1.1 - 0.58 * s1, my = 0.06 + 0.22 * s1, ry = 0.17 + 0.05 * flare;
    const tilt = -0.62 + 0.06 * wave(p - 0.1);
    const place = (k) => {
      k.translate(-0.3, -0.3);
      k.rotate(tilt);
      k.translate(0, surge);
      k.scale(1.12, 1.12);
      k.lineCap = 'round'; k.lineJoin = 'round';
    };
    g.save(); place(g);
    bloom.save(); place(bloom);

    /** 触手：根部跟着伞缘，往下每一节都重复上一节稍早的动作 */
    const strand = (a, len, sway, lag, off, inner = 1) => {
      const pts = [], N = 13;
      for (let i = 0; i <= N; i++) {
        const q = i / N, sq = squeeze(p - 0.07 - q * lag);
        const m = (1.1 - 0.58 * sq) * inner;
        const pull = 1 - 0.45 * q * (0.5 + 0.5 * sq) * (goo ? 0.4 : 1);
        const sink = 0.5 - 0.5 * wave(p + 0.1 - q * 0.12); // 下沉时触手被水托着，往外散、往上飘
        const x = cos(a) * m * pull * (1 + 0.3 * sink * q) + sway * q ** 0.8 * wave(p - q * 0.95 + off) + 0.2 * q * q;
        const y = my + sin(a) * ry * inner * (1 - q) + len * q * (0.86 + 0.24 * squeeze(p - 0.14 - q * lag)) * (1.06 - 0.24 * sink * q);
        pts.push([x, y]);
      }
      return pts;
    };
    const fade = (len, col, a) => {
      const f = g.createLinearGradient(0, my, 0, my + len);
      f.addColorStop(0, css(col, a)); f.addColorStop(0.55, css(col, a * 0.75)); f.addColorStop(1, css(col, 0.08));
      return f;
    };

    // 远侧触手
    [[-2.6, 1.35, 0], [-2.0, 1.55, 0.3], [-1.2, 1.5, 0.6], [-0.55, 1.3, 0.15]].slice(goo ? 1 : 0).forEach(([a, len, o]) => ribbon(g, strand(a, len, 0.13, 0.45, o), 0.05, 0.015, fade(len, deep, 0.75)));
    // 伞腔内壁
    const inside = g.createRadialGradient(0, my - 0.1, 0.05, 0, my, mw);
    inside.addColorStop(0, css(mix(c, hot, 0.25), 0.75));
    inside.addColorStop(1, css(mix(deep, INK, 0.4), 0.85));
    g.fillStyle = inside;
    g.beginPath(); g.ellipse(0, my, mw, ry, 0, 0, TAU); g.fill();

    // 口腕：带褶皱的宽带
    [[-0.95, 1.12, 0.05], [0.95, 1.2, 0.45], [-0.3, 1.38, 0.75], [0.35, 1.28, 0.2]].forEach(([a, len, o], n) => {
      const mid = strand(a + PI / 2, len, 0.15, 0.5, o, 0.32), L = [], R = [];
      mid.forEach(([x, y], i) => {
        const q = i / (mid.length - 1), w = 0.15 * (1 - q * 0.8), fr = 0.055 * (1 - q * 0.5);
        L.push([x - w - fr * sin(i * 2.5 - p * TAU), y]);
        R.push([x + w + fr * sin(i * 2.7 - p * TAU + 1), y]);
      });
      g.beginPath(); curve(g, L, true); curve(g, R.reverse(), false); g.closePath();
      g.fillStyle = fade(len, n % 2 ? pale : mix(c, pale, 0.4), 0.55);
      g.fill();
      line(g, mid, 0.035, fade(len, WHITE, 0.6));
    });

    // 伞盖轮廓：左缘 → 顶 → 右缘 → 前侧带裂瓣的下缘
    const LOBES = 7;
    const dome = () => {
      g.moveTo(-mw, my);
      g.bezierCurveTo(-W * 1.16, my - 0.2, -W * 1.02, -H, 0, -H);
      g.bezierCurveTo(W * 1.02, -H, W * 1.16, my - 0.2, mw, my);
    };
    const hem = (drop) => {
      let px = mw, py = my;
      for (let i = 1; i <= LOBES; i++) {
        const a = i / LOBES * PI, x = cos(a) * mw, y = my + sin(a) * ry, am = (i - 0.5) / LOBES * PI;
        // 收缩时裂瓣向内卷，舒张时外翻
        const cur = drop * (0.5 + 0.9 * flare), k = 1 + 0.18 * flare - 0.3 * s1;
        g.quadraticCurveTo(cos(am) * mw * k, my + sin(am) * ry + cur * 1.9, x, y);
        px = x; py = y;
      }
      return [px, py];
    };
    // 伞内器官：先画在膜后面
    const core = -0.16 - 0.1 * s0, pulse = 0.75 + 0.25 * s0;
    halo(g, 0, core, 0.72, c, 0.6, 0.2);
    if (goo) { // 几泡裹着核的黏液
      for (const [x, y, r] of [[-0.42, 0.02, 0.2], [0.02, -0.12, 0.26], [0.44, 0.04, 0.19], [-0.16, 0.16, 0.15], [0.26, 0.18, 0.13]]) {
        const yy = core + y + 0.02 * wave(p + x);
        g.beginPath(); g.ellipse(x * W, yy, r, r * 0.92, 0, 0, TAU);
        g.fillStyle = css(mix(deep, INK, 0.2), 0.55); g.fill();
        g.lineWidth = 0.035; g.strokeStyle = css(mix(c, hot, 0.5), 0.9); g.stroke();
        halo(g, x * W + r * 0.15, yy + r * 0.1, r * 0.75, hot, 0.95, 0.4);
      }
    } else for (let i = 0; i < 4; i++) {
      const a = -0.75 + i * 0.5, x = sin(a) * 0.52 * W, y = core + 0.05 - cos(a) * 0.12;
      g.save();
      g.translate(x, y); g.rotate(a * 0.9); g.scale(1 - abs(a) * 0.35, 1);
      g.beginPath(); g.ellipse(0, 0, 0.13, 0.19 * pulse + 0.03, 0, PI * 0.72, PI * 2.28);
      g.lineWidth = 0.085; g.strokeStyle = css(mix(c, hot, 0.35), 0.95); g.stroke();
      g.lineWidth = 0.032; g.strokeStyle = css([255, 246, 222], 0.95); g.stroke();
      g.restore();
    }
    // 引爆囊
    halo(g, 0, core + 0.14, 0.34, hot, 0.95 * pulse, 0.7);
    halo(bloom, 0, core + 0.1, 0.6, mix(c, hot, 0.4), 0.7 * pulse, 0.3);

    // 半透明伞膜：中间薄、边缘厚
    g.beginPath(); dome(); hem(0.09); g.closePath();
    const film = g.createRadialGradient(0.06, core + 0.12, 0.1, 0, core + 0.05, 1.05);
    film.addColorStop(0, css(c, 0.08));
    film.addColorStop(0.5, css(c, 0.32));
    film.addColorStop(0.8, css(mix(c, deep, 0.25), 0.68));
    film.addColorStop(1, css(pale, 0.92));
    g.fillStyle = film;
    g.fill();
    g.save(); g.clip();
    // 右下暗、左上亮，做出穹顶的体积
    const vol = g.createLinearGradient(-0.75, -0.8, 0.8, 0.35);
    vol.addColorStop(0, css(WHITE, 0.4)); vol.addColorStop(0.35, css(WHITE, 0)); vol.addColorStop(0.6, css(deep, 0)); vol.addColorStop(1, css(goo ? [0, 44, 60] : [40, 4, 70], 0.62));
    g.fillStyle = vol; g.fillRect(-1.3, -1.3, 2.6, 2.6);
    // 辐管：从顶到缘，沿曲面分布，亮度向外传
    for (let i = 0; i <= 8; i++) {
      const a = -1.35 + i * 0.3375, sx = sin(a), ex = sx * mw, ey = my + cos(a) * ry;
      const path = () => { g.beginPath(); g.moveTo(sx * 0.06, -H * 0.93); g.bezierCurveTo(sx * W * 0.62, -H * 0.86, sx * W * 1.1, my - 0.3, ex, ey); };
      path(); g.lineWidth = 0.05; g.strokeStyle = css(c, 0.5); g.stroke();
      path(); g.lineWidth = 0.02; g.strokeStyle = css(pale, 0.45 + 0.45 * squeeze(p - 0.1)); g.stroke();
      // 分叉
      for (const d of [-0.1, 0.1]) {
        g.beginPath(); g.moveTo(sx * W * 0.86, my - 0.36); g.quadraticCurveTo(sx * W * 0.98 + d * 0.5, my - 0.2, ex + d, ey);
        g.lineWidth = 0.013; g.strokeStyle = css(pale, 0.55); g.stroke();
      }
    }
    // 斑点
    for (let i = 0; i < 16; i++) {
      const a = rand(3, i) * 2.4 - 1.2, d = 0.25 + rand(5, i) * 0.6;
      g.fillStyle = css(pale, 0.4);
      g.beginPath(); g.ellipse(sin(a) * W * d, -H * cos(a * 0.9) * (1.02 - d * 0.62) + 0.05, 0.022, 0.016, a, 0, TAU); g.fill();
    }
    g.restore();
    // 湿润高光
    g.beginPath(); g.moveTo(-W * 0.82, -0.12); g.bezierCurveTo(-W * 0.84, -H * 0.62, -W * 0.5, -H * 0.88, -W * 0.12, -H * 0.93);
    g.bezierCurveTo(-W * 0.42, -H * 0.76, -W * 0.68, -H * 0.5, -W * 0.82, -0.12);
    g.fillStyle = css(WHITE, 0.72); g.fill();
    g.beginPath(); g.ellipse(W * 0.32, -H * 0.72, 0.1, 0.035, 0.55, 0, TAU); g.fillStyle = css(WHITE, 0.5); g.fill();
    // 轮廓光与伞缘
    g.beginPath(); dome(); g.lineWidth = 0.03; g.strokeStyle = css(mix(pale, WHITE, 0.3), 0.85); g.stroke();
    g.beginPath(); g.moveTo(mw, my); hem(0.09); g.lineWidth = 0.055; g.strokeStyle = css(pale, 0.9); g.stroke();
    for (let i = 0; i <= LOBES; i++) {
      const a = i / LOBES * PI, x = cos(a) * mw, y = my + sin(a) * ry;
      halo(g, x, y, 0.075, hot, 1, 0.6);
      halo(bloom, x, y, 0.12, c, 0.5);
    }
    if (goo) {
      for (const [a, d, r] of [[-0.95, 0.86, 0.13], [-0.5, 0.98, 0.17], [0.02, 0.9, 0.12], [0.42, 1.0, 0.18], [0.9, 0.88, 0.13], [-0.2, 0.55, 0.1], [0.62, 0.6, 0.09]]) { // 伞上的疣
        const x = sin(a) * W * d * 0.98, y = my - (H + my) * cos(a * 0.92) * d;
        const f = g.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.08, x, y, r);
        f.addColorStop(0, css(WHITE)); f.addColorStop(0.3, css(mix(c, WHITE, 0.35))); f.addColorStop(0.8, css(mix(c, deep, 0.45))); f.addColorStop(1, css(deep, 0.85));
        g.fillStyle = f; g.beginPath(); g.ellipse(x, y, r, r * 0.86, a * 0.8, 0, TAU); g.fill();
      }
    }
    if (gilt) { // 强化型：伞顶一圈金刺
      for (const a of [-1.05, -0.62, -0.2, 0.22, 0.64]) {
        const x = sin(a) * W * 0.94, y = my - (H + my) * cos(a * 0.94) * 0.97, l = 0.5 - 0.16 * abs(a);
        ribbon(g, [[x, y + 0.05], [x + sin(a) * l * 0.5 + 0.04, y - cos(a) * l * 0.55], [x + sin(a) * l + 0.12, y - cos(a) * l]], 0.17, 0.015, css([232, 160, 48]));
        line(g, [[x - 0.03, y], [x + sin(a) * l * 0.5, y - cos(a) * l * 0.55], [x + sin(a) * l + 0.1, y - cos(a) * l]], 0.03, css([255, 246, 200]));
      }
    }
    if (goo) {
      // 吊着的黏液囊：细颈拉长，囊底攒一滴，滴下去
      [[2.7, 0.62, 0.21, 0.1], [2.05, 1.12, 0.27, 0.55], [1.3, 0.8, 0.23, 0.8], [0.62, 1.2, 0.25, 0.3], [0.2, 0.6, 0.18, 0.65]].forEach(([a, len, r, o]) => {
        const pts = strand(a, len, 0.08, 0.4, o), [x, y] = pts[13], sag = 0.05 * wave(p + o), drop = frac(p + o);
        ribbon(g, pts, 0.11, 0.075, css(mix(c, deep, 0.25), 0.92));
        line(g, pts, 0.022, css(WHITE, 0.55));
        halo(bloom, x, y, r * 1.8, c, 0.45);
        for (const [k, col] of [[1, css(mix(deep, INK, 0.25), 0.95)], [0.86, null]]) {
          g.beginPath(); g.moveTo(x, y - r * 1.35 * k);
          g.bezierCurveTo(x + r * 0.5 * k, y - r * 0.7, x + r * 1.05 * k, y - r * 0.1, x + r * k, y + r * 0.35);
          g.bezierCurveTo(x + r * 0.95 * k, y + (r * 1.12 + sag) * k, x - r * 0.95 * k, y + (r * 1.12 + sag) * k, x - r * k, y + r * 0.35);
          g.bezierCurveTo(x - r * 1.05 * k, y - r * 0.1, x - r * 0.5 * k, y - r * 0.7, x, y - r * 1.35 * k);
          const f = g.createRadialGradient(x - r * 0.3, y - r * 0.1, r * 0.1, x, y + r * 0.2, r * 1.15);
          f.addColorStop(0, css(mix(c, hot, 0.7))); f.addColorStop(0.5, css(c)); f.addColorStop(1, css(mix(c, deep, 0.7)));
          g.fillStyle = col || f; g.fill();
        }
        g.beginPath(); g.ellipse(x - r * 0.35, y - r * 0.12, r * 0.2, r * 0.34, 0.35, 0, TAU); g.fillStyle = css(WHITE, 0.85); g.fill();
        // 黏液一滴滴往正下方落，抵掉伞的倾斜
        const fall = 0.75 * drop * drop, w = 0.075 * (1 - drop * 0.35);
        g.beginPath(); g.ellipse(x + sin(tilt) * fall, y + r + 0.04 + cos(tilt) * fall, w, w * (1 + drop * 0.6), tilt, 0, TAU);
        g.fillStyle = css(mix(c, hot, 0.35), (1 - drop) * 1.6 > 1 ? 1 : (1 - drop) * 1.6); g.fill();
      });
    } else [[2.75, 1.5, 0.1], [2.1, 1.75, 0.5], [1.45, 1.6, 0.85], [0.85, 1.72, 0.35], [0.3, 1.45, 0.65]].forEach( // 近侧触手，带刺细胞亮点
      ([a, len, o]) => {
      const pts = strand(a, len, 0.17, 0.5, o);
      ribbon(g, pts, 0.075, 0.016, fade(len, c, 0.95));
      line(g, pts.slice(0, 9), 0.018, css(WHITE, 0.6));
      for (const i of [3, 6, 9]) { g.fillStyle = css(pale, 0.95); g.beginPath(); g.arc(...pts[i], 0.034 - i * 0.0015, 0, TAU); g.fill(); }
    });
    g.restore();
    bloom.restore();
  }

  // ---------- 烘帧 ----------
  /*
   * 贴图范围 [半宽, 上, 下, 中线偏到哪]，以体型半径为单位，把刺尖、触手和光晕都装下。
   * 改了造型要重新量：放不下的部分会被切出一条直边。
   */
  const BOX = {
    ground: [2.15, 1.1, 1.15], runner: [2.2, 1.05, 1.2], splitter: [1.9, 1.5, 1.5], spitter: [1.95, 1.5, 1.15], brute: [2, 1.75, 1.2],
    jelly: [1.85, 2, 1.85], bomber: [2.1, 1.95, 1.45], warden: [2.2, 1.95, 1.25], unknown: [1.35, 1.35, 1.35],
    popper: [1.65, 0.95, 1.2], 'popper.sac': [2.1, 1.7, 1.5],
    slime: [2.1, 1.9, 2.3],
    leech: [1.55, 1.35, 1.45], 'leech.wing': [1.25, 1.95, -0.15],
    floater: [1.85, 2.05, 1.9], 'floater.pod': [1.55, 0.15, 1.65],
    tripod: [1.25, 2.2, 1], 'tripod.legs': [2.15, 1.7, 1.2],
    boss: [2.25, 2.85, 1], 'boss.legs': [2.25, 0.65, 1.2], 'boss.near': [1.47, 2.35, 1.35, -1.28], 'boss.far': [1.4, 2.35, 1.35, -1.4],
  };
  const boxOf = (name) => BOX[known(name)];
  /** 几个部件叠起来的整只有多大 */
  const wholeBox = (name) => partsOf(name).map(boxOf).reduce(([w, u, d], [half, up, down, mid = 0]) => [max(w, half + abs(mid)), max(u, up), max(d, down)], [0, 0, 0]);
  // 走完一个行走循环前进多远，以体型半径为单位 = 步数 × 2 × 步幅 ÷ 着地占比。步态跟着走过的路程走，脚才不打滑
  // 疾足幼体腿太短，照实算会快得只剩残影，放慢一半
  const GAIT = {
    ground: 0.64 / 0.6, runner: 1.6, splitter: 1.6 / 0.6, spitter: 1.8 / 0.6, brute: 0.68 / 0.66, warden: 1.12 / 0.6,
    popper: 1.2 / 0.6, 'tripod.legs': 1 / 0.7, 'boss.legs': 0.6 / 0.72,
  };
  // 循环时长（秒）与帧数：[行走, 攻击]。行走时长只在不知道走了多远时用，比如图鉴
  const LOOP = {
    ground: [[0.44, 16], [0.5, 16]],
    runner: [[0.26, 14], [0.32, 12]],
    splitter: [[1.1, 36], [0.7, 18]],
    spitter: [[1.26, 36], [1.1, 26]],
    brute: [[0.96, 28], [0.9, 24]],
    jelly: [[2.8, 32]],
    bomber: [[0.62, 24]],
    warden: [[1.2, 30], [1, 24]],
    popper: [[0.57, 24]],
    slime: [[3.2, 32]],
    leech: [[0.9, 16], [0.8, 18]], // 第二组是叮在方块上
    'leech.wing': [[0.09, 4]],
    floater: [[3.6, 30]],
    tripod: [[2.4, 24]],
    'tripod.legs': [[1.2, 32]],
    boss: [[3, 22]],
    'boss.legs': [[1.8, 28]],
    unknown: [[1.6, 24]],
    // 下面几样不循环，按蓄力进度挑帧
    'popper.sac': [[1, 12]],
    'floater.pod': [[1, 9]],
    'boss.near': [[1, 12]],
    'boss.far': [[1, 12]],
  };
  const DIAL = new Set(['popper.sac', 'floater.pod', 'boss.near', 'boss.far']);
  const SLOW = new Set(['jelly', 'slime', 'floater', 'tripod', 'boss']); // 动作慢，前后两帧叠着过渡，不然一格一格的
  const PARTS = { popper: ['popper.sac', 'popper'], leech: ['leech.wing', 'leech'], floater: ['floater', 'floater.pod'], tripod: ['tripod.legs', 'tripod'], boss: ['boss.legs', 'boss.far', 'boss', 'boss.near'] };
  const known = (name) => (Object.hasOwn(LOOP, plain(name)) ? plain(name) : 'unknown');
  const loopOf = (name, bite) => { const l = LOOP[known(name)]; return l[bite ? 1 : 0] || l[0]; };
  const hasBite = (name) => LOOP[known(name)].length > 1;
  const partsOf = (name) => (PARTS[plain(name)] || [plain(name)]).map((id) => (name.endsWith('+') ? `${id}+` : id));

  /**
   * 一只怪此刻由哪几张叠成，从下往上：[贴图名, 攻击姿态, 相位, 横移, 纵移]。
   * walk：走路相位；spin(名字, 攻击姿态)：按时间循环的相位；q：蓄力进度
   */
  function layers(kind, { walk, spin, q, bite, latched }) {
    if (kind === 'popper') return [['popper.sac', false, q, 0, 0.03 * wave(walk * 4)], ['popper', false, walk, 0, 0]];
    if (kind === 'leech') return [['leech.wing', false, spin('leech.wing'), 0, 0], ['leech', latched, spin('leech', latched), 0, 0]];
    if (kind === 'floater') return [['floater', false, spin('floater'), 0, 0], ['floater.pod', false, q, 0, 0]];
    if (kind === 'tripod') return [['tripod.legs', false, walk, 0, 0], ['tripod', false, spin('tripod'), 0.04 * wave(walk), 0.04 * cos(walk * 3 * TAU)]];
    if (kind === 'boss') {
      const dx = 0.02 * wave(walk), dy = 0.025 * cos(walk * 2 * TAU);
      return [['boss.legs', false, walk, 0, 0], ['boss.far', false, q, dx, dy], ['boss', false, spin('boss'), dx, dy], ['boss.near', false, q, dx, dy]];
    }
    return [[kind, bite, bite || !GAIT[kind] ? spin(kind, bite) : walk, 0, 0]];
  }
  /** 光束、弹从身上哪儿出来，[横, 纵]，以体型半径为单位 */
  function muzzle(kind) {
    if (kind === 'tripod') return TRIPOD_EYES.map(([x, y]) => [x - 0.04, y]);
    if (kind === 'floater') return [[-0.78, 0.86], [0.04, 0.8]];
    if (kind === 'boss') return [BOSS.core];
    if (kind === 'leech') return [[-1.12, 1.02]];
    return [[0, 0]];
  }

  const sculpt = new Sculpt();
  let work = null, workBloom = null, mini = null;

  /** 画一帧到新画布，r 是体型半径对应的像素数 */
  function render(name, p, bite, r) {
    const ss = r < 30 ? 2 : r < 60 ? 1.5 : r < 100 ? 1.25 : 1; // 小图多采样，边缘才细腻
    const [half, up, down, mid = 0] = boxOf(name), w = ceil(half * 2 * r), h = ceil((up + down) * r), W = ceil(w * ss), H = ceil(h * ss), k = r * ss;
    if (!work || work.width !== W || work.height !== H) {
      work = makeCanvas(W, H); workBloom = makeCanvas(W, H); mini = makeCanvas(W / 5, H / 5);
    }
    const g = work.getContext('2d'), b = workBloom.getContext('2d');
    for (const q of [g, b]) {
      q.setTransform(1, 0, 0, 1, 0, 0);
      q.clearRect(0, 0, W, H);
      q.setTransform(k, 0, 0, k, (half - mid) * k, up * k);
    }
    sculpt.begin([W, H], k, r < 44 ? 1.38 : r < 70 ? 1.15 : 1, (half - mid) * k, up * k); // 小图整体提亮，暗背景里才看得清
    gilt = name.endsWith('+');
    BUILD[known(name)](sculpt, g, b, p, bite, name);
    gilt = false;
    const out = makeCanvas(w, h), o = out.getContext('2d');
    o.imageSmoothingQuality = 'high';
    // 缩小再放大就是泛光，不依赖 filter
    const m = mini.getContext('2d');
    m.imageSmoothingQuality = 'high';
    m.clearRect(0, 0, mini.width, mini.height);
    m.drawImage(workBloom, 0, 0, mini.width, mini.height);
    o.globalAlpha = 0.55;
    o.drawImage(mini, 0, 0, w, h);
    for (const [d, a] of [[0.07, 0.16], [0.13, 0.09]]) {
      o.globalAlpha = a;
      for (let i = 0; i < 6; i++) o.drawImage(mini, cos(i * PI / 3) * d * r, sin(i * PI / 3) * d * r, w, h);
    }
    o.globalAlpha = 1;
    o.drawImage(work, 0, 0, w, h);
    o.globalCompositeOperation = 'lighter';
    o.globalAlpha = 0.45;
    o.drawImage(mini, 0, 0, w, h);
    return out;
  }

  function copy(src) {
    const c = makeCanvas(src.width, src.height);
    c.getContext('2d').drawImage(src, 0, 0);
    return c;
  }

  /** 受击：在原图上叠白并提亮，明暗关系还在 */
  function whiten(src) {
    const c = copy(src), g = c.getContext('2d');
    g.globalCompositeOperation = 'source-atop';
    g.fillStyle = 'rgba(255,250,245,.42)';
    g.fillRect(0, 0, c.width, c.height);
    g.globalCompositeOperation = 'lighter';
    g.globalAlpha = 0.5;
    g.drawImage(src, 0, 0);
    return c;
  }

  /** 冰冻：按亮度换成冰的色阶，朝上的边缘结霜 */
  function freeze(src, r) {
    const c = makeCanvas(src.width, src.height), g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(src, 0, 0);
    const img = g.getImageData(0, 0, c.width, c.height), d = img.data, w = c.width;
    const alpha = new Uint8Array(w * c.height);
    for (let i = 0; i < alpha.length; i++) alpha[i] = d[i * 4 + 3];
    const reach = max(1, round(r * 0.1));
    for (let i = 0; i < alpha.length; i++) {
      if (!alpha[i]) continue;
      const o = i * 4, x = i % w, y = (i / w) | 0;
      const lum = clamp((d[o] * 0.32 + d[o + 1] * 0.5 + d[o + 2] * 0.18) / 215) ** 0.8;
      const n = noise(x / r * 26, y / r * 26);
      let frost = max(0, n - 0.6) * 0.9;
      if (alpha[i] > 170) for (const m of [1, 2]) if (y < reach * m || alpha[i - reach * m * w] < 90) frost += 0.2 + n * 0.35;
      frost = min(0.92, frost);
      const ice = lum < 0.5 ? mix([16, 48, 92], [84, 178, 236], lum * 2) : mix([84, 178, 236], [236, 252, 255], lum * 2 - 1);
      for (let ch = 0; ch < 3; ch++) d[o + ch] = lerp(ice[ch], [238, 250, 255][ch], frost);
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  /** 溶解：按噪声蚀穿，蚀口发光 */
  function dissolve(src, r, k, glow) {
    const c = copy(src), g = c.getContext('2d', { willReadFrequently: true });
    const img = g.getImageData(0, 0, c.width, c.height), d = img.data, w = c.width;
    for (let i = 0; i < d.length / 4; i++) {
      const o = i * 4;
      if (!d[o + 3]) continue;
      const x = (i % w) / r, y = ((i / w) | 0) / r;
      const n = noiseSoft(x * 14, y * 14) * 0.8 + noiseSoft(x * 34 + 7, y * 34) * 0.3 - k * 1.2;
      if (n < 0) d[o + 3] = 0;
      else if (n < 0.13) {
        const q = 1 - n / 0.13;
        for (let ch = 0; ch < 3; ch++) d[o + ch] = lerp(d[o + ch], glow[ch] + (255 - glow[ch]) * q * 0.6, q);
      }
    }
    g.putImageData(img, 0, 0);
    return c;
  }
  function noiseSoft(x, y) {
    const x0 = floor(x), y0 = floor(y), fx = smooth(x - x0), fy = smooth(y - y0);
    return lerp(lerp(noise(x0, y0), noise(x0 + 1, y0), fx), lerp(noise(x0, y0 + 1), noise(x0 + 1, y0 + 1), fx), fy);
  }

  // ---------- 贴图缓存：超出预算就丢最久没用的 ----------
  const BUDGET = 80e6;
  const cache = new Map();
  let bytes = 0;
  function peek(key) {
    const hit = cache.get(key);
    if (hit) { cache.delete(key); cache.set(key, hit); }
    return hit;
  }
  function store(key, canvas) {
    cache.set(key, canvas);
    bytes += canvas.width * canvas.height * 4;
    for (const [old, c] of cache) {
      if (bytes <= BUDGET || old === key) break;
      cache.delete(old);
      bytes -= c.width * c.height * 4;
      if (c.close) c.close();
    }
    return canvas;
  }
  function dropAll() {
    for (const c of cache.values()) if (c.close) c.close();
    cache.clear(); pieces.clear(); bytes = 0;
  }

  let DPR = 1, CELL = 0, warmTimer = 0;
  let detail = 1; // 出场种类多时整体降一点分辨率，免得缓存装不下、来回重烘
  // 大块头的贴图封顶，画的时候放大一点，省内存
  const pixels = (r, name = '') => min(max(6, round(r * DPR * detail)), { boss: 92, tripod: 84, floater: 84 }[kindOf(name)] || 200);
  /** 一份名单全部烘好占多少字节 */
  const weigh = (names) => names.reduce((sum, name) => sum + partsOf(name).reduce((s, id) => {
    const r = pixels(radiusOf(name) * CELL, name), [half, up, down] = boxOf(id);
    return s + half * 2 * r * (up + down) * r * 4 * (LOOP[known(id)].reduce((n, l) => n + l[1], 0));
  }, 0), 0);
  const frameKey = (name, bite, n, r) => `${name}|${bite ? 1 : 0}|${n}|${r}`;
  const bake = (name, bite, n, r) => {
    const steps = loopOf(name, bite)[1];
    return render(name, DIAL.has(plain(name)) ? n / (steps - 1) : n / steps, bite, r);
  };
  function frame(name, bite, n, r) {
    const key = frameKey(name, bite, n, r);
    return peek(key) || store(key, bake(name, bite, n, r));
  }
  /** 几张叠成一张。get 取某个部件的某一相位 */
  function flatten(kind, plus, r, state, get) {
    const [half, up, down] = wholeBox(kind), c = makeCanvas(half * 2 * r, (up + down) * r), g = c.getContext('2d');
    for (const [id, bite, p, dx, dy] of layers(kind, state)) {
      const img = get(id + plus, bite, p), [, top, , mid = 0] = boxOf(id);
      g.drawImage(img, c.width / 2 + (dx + mid) * r - img.width / 2, (up + dy - top) * r);
    }
    return c;
  }
  /** 整只怪的一张静止图，死亡碎裂用 */
  function still(name, R) {
    const kind = plain(name);
    if (!PARTS[kind]) return frame(name, false, 0, R);
    const key = `still|${name}|${R}`;
    return peek(key) || store(key, flatten(kind, name.slice(kind.length), R, { walk: 0, spin: () => 0, q: 0 }, (id) => frame(id, false, 0, R)));
  }

  // 一次刷新里现做贴图最多花几毫秒，超了就先用替代品顶着，免得卡一下
  let spent = 0, spentAt = -1e9;
  function afford(limit, make) {
    const now = performance.now();
    if (now - spentAt > 12) { spentAt = now; spent = 0; }
    if (spent >= limit) return null;
    const made = make();
    spentAt = performance.now(); // 从做完算起：做得久，也还是同一次刷新
    spent += spentAt - now;
    return made;
  }
  const waits = new Map(); // 一张都还没烘好的，从什么时候开始等
  /** 要的那帧，没有就用最近的一帧顶着；后台一张都没烘好时先返回 null，等太久才自己烘 */
  function nearby(name, bite, n, r) {
    const steps = loopOf(name, bite)[1], dial = DIAL.has(plain(name));
    const exact = peek(frameKey(name, bite, n, r));
    if (exact) return [exact, n];
    if (!crew.length) {
      const own = afford(4, () => frame(name, bite, n, r));
      if (own) return [own, n];
    }
    for (let d = 1; d <= (dial ? steps : steps / 2); d++) {
      for (const at of [n - d, n + d]) {
        if (dial && (at < 0 || at >= steps)) continue;
        const m = (at + steps) % steps, c = cache.get(frameKey(name, bite, m, r));
        if (!c) continue;
        if (crew.length) order(d > (dial ? 1 : steps / 6), name, bite, n, r);
        return [c, m];
      }
    }
    if (crew.length) order(true, name, bite, n, r);
    const key = `${name}|${bite}|${r}`, now = performance.now();
    if (!waits.has(key)) waits.set(key, now);
    if (crew.length && now - waits.get(key) < 80) return null;
    const own = afford(4, () => frame(name, bite, n, r));
    return own && [own, n];
  }

  // ---------- 预烘 ----------
  let crew = [], round0 = 0, idle = new Set(); // 后台线程；round0 是批次号，尺寸一变旧批次作废；idle 是活干完了的
  let cast = null; // 这一局会出场的贴图名，只烘这些
  const ordered = new Map(); // 临时点名要的帧 → 是不是插了队
  const hand = (n) => (n >> 2) % crew.length; // 第 n 帧归哪个线程，同一帧总归同一个，不会烘两遍
  function hire() {
    if (crew.length || hire.failed || typeof Worker !== 'function' || typeof OffscreenCanvas !== 'function') return;
    try {
      const code = `const F = (${build})(true); let queue = [], batch = 0, busy = false;
        const run = () => {
          const job = queue.shift();
          if (!job) { busy = false; postMessage({ batch, done: true }); return; }
          const img = F.bake(...job).transferToImageBitmap();
          postMessage({ batch, job, img }, [img]);
          setTimeout(run);
        };
        onmessage = ({ data }) => {
          if (data.colors) { F.setColors(data.colors); queue = data.jobs; batch = data.batch; }
          else if (data.batch !== batch) return;
          else {
            const same = new Set(data.jobs.map(String)), rest = queue.filter((j) => !same.has(String(j)));
            queue = data.rush ? [...data.jobs, ...rest] : [...rest, ...data.jobs];
          }
          if (!busy) { busy = true; run(); }
        };`;
      const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      const spare = (navigator.hardwareConcurrency || 2) - 1;
      crew = Array.from({ length: clamp(spare, 1, 2) }, () => {
        const w = new Worker(url);
        w.onmessage = ({ data: { batch, job, img, done } }) => {
          if (done) {
            if (batch !== round0 || idle.size === crew.length) return;
            idle.add(w);
            if (idle.size === crew.length) warmDeaths();
            return;
          }
          const key = frameKey(...job);
          if (batch === round0 && !cache.has(key)) store(key, img); else img.close();
          if (batch === round0) ordered.delete(key);
        };
        w.onerror = (e) => { if (e.preventDefault) e.preventDefault(); fire(); };
        return w;
      });
    } catch (e) { hire.failed = true; crew = []; }
  }
  /** 后台线程不可用：退回主线程烘 */
  function fire() {
    if (hire.failed) return;
    hire.failed = true;
    crew.forEach((w) => w.terminate());
    crew = [];
    if (CELL) warm();
  }
  /** 正要用却没有的一帧。rush：连像样的替代都没有，插到最前面 */
  function order(rush, ...job) {
    const key = frameKey(...job);
    if (ordered.has(key) && (ordered.get(key) || !rush)) return;
    ordered.set(key, rush);
    crew[hand(job[2])].postMessage({ batch: round0, jobs: [job], rush });
  }

  const enemies = () => (typeof CONFIG !== 'undefined' ? CONFIG.enemies : {});
  const radiusOf = (name) => enemies()[plain(name)].radius * (name.endsWith('+') ? CONFIG.elite.scale : 1);
  /** 这一局会出场的敌人（带 + 的是强化型）。不说也行，头一次出场时再补烘 */
  function setCast(names) {
    const all = new Set(names.filter((k) => enemies()[plain(k)]));
    for (const k of [...all]) { const { split } = enemies()[plain(k)]; if (split) all.add(split.kind); }
    if (cast && all.size === cast.size && [...all].every((k) => cast.has(k))) return;
    cast = all;
    if (CELL) { stopWarm(); warm(); }
  }
  function warmJobs(names) {
    const jobs = [];
    // 先每隔几帧烘一张，让每种动作尽快有得用，再补齐中间帧
    for (const [first, every] of [[0, 4], [2, 4], [1, 2]]) {
      for (const bite of [false, true]) {
        for (const name of names) {
          const r = pixels(radiusOf(name) * CELL, name);
          for (const part of partsOf(name)) {
            if (bite && !hasBite(part)) continue;
            for (let i = first; i < loopOf(part, bite)[1]; i += every) if (!cache.has(frameKey(part, bite, i, r))) jobs.push([part, bite, i, r]);
          }
        }
      }
    }
    return jobs;
  }

  function warm() {
    round0++;
    ordered.clear(); waits.clear(); idle.clear();
    if (!cast) cast = new Set(typeof CONFIG === 'undefined' ? [] : CONFIG.stages[0].waves.flatMap((w) => Object.keys(w.enemies)));
    detail = 1;
    while (detail > 0.6 && weigh([...cast]) > BUDGET * 0.75) detail -= 0.05; // 余下的留给闪白、冰冻、溶解
    const jobs = warmJobs(cast);
    hire();
    if (crew.length) {
      const colors = {};
      for (const kind of Object.keys(DEFAULT_COLOR)) if (CONFIG.enemies[kind]) colors[kind] = CONFIG.enemies[kind].color;
      crew.forEach((w, i) => w.postMessage({ batch: round0, colors, jobs: jobs.filter((j) => hand(j[2]) === i) }));
      return;
    }
    trickle(jobs.map((j) => () => cache.has(frameKey(...j)) || frame(...j)), warmDeaths);
  }
  /** 名单上没有的临时来了：接着烘它 */
  function join(name) {
    if (!cast || cast.has(name) || !enemies()[plain(name)]) return;
    cast.add(name);
    if (!CELL || !crew.length) return;
    const jobs = warmJobs([name]);
    idle.clear();
    crew.forEach((w, i) => w.postMessage({ batch: round0, jobs: jobs.filter((j) => hand(j[2]) === i) }));
  }
  /** 死亡用的碎片和溶解图，第一只怪死之前备好 */
  function warmDeaths() {
    const jobs = [];
    for (const name of cast) {
      const R = pixels(radiusOf(name) * CELL, name);
      if (SHARDS[plain(name)]) jobs.push(() => shards(name, SHARDS[plain(name)], R));
      else for (let n = 0; n < 8; n++) jobs.push(() => eroded(name, R, n / 8 + 0.01));
    }
    stopWarm();
    trickle(jobs);
  }
  /** 每次空闲做一件 */
  function trickle(jobs, done) {
    const idle = typeof requestIdleCallback === 'function';
    const next = () => {
      warmTimer = 0;
      const job = jobs.shift();
      if (!job) { if (done) done(); return; }
      job();
      queue();
    };
    const queue = () => { warmTimer = idle ? requestIdleCallback(next, { timeout: 200 }) : setTimeout(next, 40); };
    queue();
  }
  function stopWarm() {
    if (!warmTimer) return;
    if (typeof cancelIdleCallback === 'function') cancelIdleCallback(warmTimer); else clearTimeout(warmTimer);
    warmTimer = 0;
  }

  function setScale(s, dpr) {
    if (s === CELL && dpr === DPR) return;
    stopWarm();
    CELL = s; DPR = dpr || 1;
    dropAll();
    if (s > 0) warm();
  }

  // ---------- 画一只 ----------
  /** 每只怪自己记着的一点东西，按 seed 认：蓄力和俯冲都要平滑过渡，时快时慢的动作要累加相位 */
  const minds = new Map();
  function mind(kind, seed, t, charge, dive) {
    let m = minds.get(seed);
    if (!m || t < m.t || t - m.t > 1) {
      if (minds.size > 400) minds.clear();
      minds.set(seed, m = { kind, t, dive, glow: charge, extra: 0, beat: 0 });
    }
    const dt = t - m.t;
    m.t = t;
    m.dive += (dive - m.dive) * (1 - Math.exp(-dt * 9));
    m.glow = max(charge, m.glow - dt * 1.6); // 放完之后余光慢慢退
    m.extra += dt * 0.9 * m.dive;
    m.beat += dt * (3 + 11 * charge);
    return m;
  }

  function draw(ctx, kind, x, y, r, pose = {}) {
    const { t = 0, seed = 0, hurt = false, frozen = false, elite = false, charge = 0, diving = false, latched = null, bob, walked, climb = 0 } = pose;
    const plus = elite ? '+' : '', name = kind + plus;
    join(name);
    const m = mind(kind, seed, t, clamp(charge), diving ? 1 : 0);
    const bite = !!pose.biting && hasBite(kind), start = seed * 3.7, float = FLOAT[kind];
    const spin = (id, b) => {
      // bob 是起伏到哪了：水母跟着一缩一放，俯冲时缩得更勤；翼体上升时连扇几下，下沉时张着翅膀滑
      if (bob !== undefined && (id === 'jelly' || id === 'slime')) return frac(bob + m.extra);
      if (bob !== undefined && id === 'bomber') return frac(bob * 4 - 0.4 * cos(bob * TAU));
      return frac(t / loopOf(id, b)[0] + start);
    };
    const gait = GAIT[partsOf(kind).find((id) => GAIT[id])];
    const walk = gait && walked !== undefined ? frac(walked / gait + start) : gait ? frac(t / loopOf(partsOf(kind).find((id) => GAIT[id]))[0] + start) : 0;
    const q = kind === 'boss' ? m.glow : clamp(charge);
    const list = layers(kind, { walk, spin, q, bite, latched: !!latched }), alpha = ctx.globalAlpha; // 外面可能正在淡入淡出
    const got = list.map(([id, b, p]) => pick(id + plus, b, p, r));
    if (got.includes(null)) return; // 凑齐了才画，不然会缺胳膊少腿

    if (elite) {
      ctx.globalCompositeOperation = 'lighter';
      blit(ctx, glowDot(GOLD, r * 2), x, y, r * 4.6, r * 4.2, (0.4 + 0.08 * sin(t * 2.6 + seed * TAU)) * alpha);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = alpha;
    }
    ctx.save();
    ctx.translate(x, y);
    if (float) {
      // 每只的倾角略有不同，还会缓慢飘移；俯冲时把头扎向左下
      const sway = float.sway * (0.09 * sin(t * 0.9 + seed * TAU) + (seed - 0.5) * 0.16);
      ctx.rotate(latched ? 0 : sway * (1 - m.dive) + climb * float.climb - m.dive * float.dive);
      const swell = 1 + 0.12 * m.glow * float.swell, long = 0.1 * m.dive * float.swell;
      if (float.swell) ctx.scale(swell * (1 - long * 0.6), swell * (1 + long));
    }
    if (kind === 'popper' && q > 0) ctx.translate(0.045 * r * q * sin(t * 71), 0.02 * r * q * sin(t * 93)); // 快炸了，浑身发抖
    list.forEach(([id, b, p, dx, dy], i) => paint(ctx, id + plus, b, p, got[i], dx * r, dy * r, r, hurt, frozen));
    if (!frozen) accents(ctx, kind, r, t, m, list, alpha);
    ctx.restore();
  }
  // 飞的：摇晃幅度、升降时抬头多少、俯冲时低头多少、蓄力时鼓不鼓
  const FLOAT = {
    jelly: { sway: 1, climb: 0.22, dive: 1.15, swell: 1 }, slime: { sway: 1, climb: 0.22, dive: 1.15, swell: 1 },
    bomber: { sway: 0.6, climb: 0.16, dive: 0.3, swell: 0 }, leech: { sway: 0.7, climb: -0.2, dive: 0, swell: 0 }, floater: { sway: 0.35, climb: 0, dive: 0, swell: 0 },
  };

  /** 一个部件此刻该用哪张贴图：[图, 第几帧]，还没烘好是 null */
  function pick(name, bite, p, r) {
    const steps = loopOf(name, bite)[1];
    return nearby(name, bite, DIAL.has(plain(name)) ? round(p * (steps - 1)) : floor(p * steps) % steps, pixels(r, name));
  }
  /** 画一个部件的一帧；动作慢的把下一帧淡淡叠上去 */
  function paint(ctx, name, bite, p, got, x, y, r, hurt, frozen) {
    const steps = loopOf(name, bite)[1], R = pixels(r, name), [, up, , mid = 0] = boxOf(name);
    let [img, n] = got, glare = false;
    if (hurt || frozen) {
      const base = img, key = `${frameKey(name, bite, n, R)}|${frozen ? 'f' : 'h'}`;
      const tinted = peek(key) || afford(5, () => store(key, frozen ? freeze(base, R) : whiten(base)));
      if (tinted) img = tinted;
      glare = hurt && (frozen || !tinted); // 冻着挨打，或来不及做闪白图：叠一层加亮
    }
    const w = img.width / R * r, h = img.height / R * r;
    x += mid * r;
    ctx.drawImage(img, x - w / 2, y - up * r, w, h);
    if (glare) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.drawImage(img, x - w / 2, y - up * r, w, h);
      ctx.globalCompositeOperation = 'source-over';
    } else if (!hurt && !frozen && SLOW.has(plain(name))) {
      const next = peek(frameKey(name, bite, (n + 1) % steps, R));
      if (!next) return;
      const alpha = ctx.globalAlpha;
      ctx.globalAlpha = alpha * frac(p * steps);
      ctx.drawImage(next, x - w / 2, y - up * r, w, h);
      ctx.globalAlpha = alpha;
    }
  }

  /** 蓄力时叠在身上的光，不用另外烘帧 */
  function accents(ctx, kind, r, t, m, list, alpha) {
    const g = m.glow, [, , , dx, dy] = list.find(([id]) => id === kind); // 身子此刻的偏移
    if (g <= 0.01) return;
    const c = colorOf(kind);
    const spot = (x, y, size, a, col = c) => blit(ctx, glowDot(col, r), x * r, y * r, size * 2 * r, size * 2 * r, a * alpha);
    // 光点从四周往一处收
    const gather = (x, y, reach, count, col) => {
      for (let i = 0; i < count; i++) {
        const k = frac(t * 1.7 + i / count), a = i * 2.4 + 0.6 * sin(i * 7), d = reach * (1 - k);
        spot(x + cos(a) * d, y + sin(a) * d, 0.1 + 0.05 * k, g * k * 1.2, col);
      }
    };
    ctx.globalCompositeOperation = 'lighter';
    if (kind === 'popper') {
      const beat = 0.6 + 0.4 * wave(m.beat);
      spot(0.6, -0.12, 0.8 + 0.6 * g, 0.7 * g * beat, [255, 150, 50]);
      spot(0.68, -0.2, 0.35 + 0.2 * g, 0.8 * g * g * beat, [255, 240, 180]);
    } else if (kind === 'jelly' || kind === 'slime') {
      spot(-0.2, -0.4, 0.7 + 0.5 * g, g * (0.55 + 0.25 * wave(m.beat)), kind === 'slime' ? [220, 255, 130] : [255, 220, 150]);
    } else if (kind === 'tripod') {
      for (const [x, y, e] of TRIPOD_EYES) {
        gather(x + dx, y + dy, 0.5, 2, c);
        spot(x + dx - 0.04, y + dy, e * (1.3 + 0.7 * g), 0.75 * g, c);
        spot(x + dx - 0.04, y + dy, e * (0.55 + 0.35 * g), g * g, [255, 236, 226]);
      }
    } else if (kind === 'boss') {
      const [x, y] = BOSS.core;
      gather(x + dx, y + dy, 1.5, 9, [255, 220, 120]);
      spot(x + dx, y + dy, 0.4 + 0.45 * g, 0.85 * g, [255, 196, 80]);
      spot(x + dx, y + dy, 0.2 + 0.16 * g, g * g, [255, 252, 224]);
      spot(BOSS.head[0] + 0.25, BOSS.head[1] - 0.1, 1.4, 0.35 * g, c);
    } else if (kind === 'floater') {
      for (const [x, y] of muzzle('floater')) spot(x, y, 0.3 + 0.25 * g, 0.8 * g, [255, 160, 70]);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = alpha;
  }

  // ---------- 小贴图：光点、液滴、环 ----------
  function sprite(name, size, paint) {
    const S0 = max(8, ceil(size)), key = `fx|${name}|${S0}`;
    const hit = peek(key);
    if (hit) return hit;
    const c = makeCanvas(S0, S0), g = c.getContext('2d');
    g.setTransform(S0 / 2, 0, 0, S0 / 2, S0 / 2, S0 / 2);
    paint(g, S0);
    return store(key, c);
  }
  const glowDot = (c, r) => sprite(`glow${c}`, r * DPR, (g) => halo(g, 0, 0, 1, c, 1, 0.3));
  const dropSprite = (c, r) => sprite(`drop${c}`, r * DPR, (g) => {
    halo(g, 0, 0, 1, c, 0.45);
    const f = g.createRadialGradient(-0.12, -0.14, 0.02, 0, 0, 0.5);
    f.addColorStop(0, css(mix(c, WHITE, 0.8))); f.addColorStop(0.4, css(c)); f.addColorStop(1, css(mix(c, INK, 0.55)));
    g.fillStyle = f;
    g.beginPath(); g.ellipse(0, 0, 0.5, 0.42, 0, 0, TAU); g.fill();
  });
  function blit(ctx, img, x, y, w, h = w, a = 1, rot = 0) {
    if (a <= 0.01 || w <= 0) return;
    ctx.globalAlpha = min(1, a);
    if (rot) {
      ctx.save(); ctx.translate(x, y); ctx.rotate(rot); ctx.drawImage(img, -w / 2, -h / 2, w, h); ctx.restore();
    } else ctx.drawImage(img, x - w / 2, y - h / 2, w, h);
  }

  /** 把一帧按不规则的碎块拆开（带扰动的 Voronoi），每块一张只含自身的小图：{img, x, y}，单位是体型半径 */
  const pieces = new Map();
  function shards(kind, count, R) {
    const key = `${kind}|${R}`;
    if (pieces.has(key)) return pieces.get(key);
    const [half, up, down] = wholeBox(kind), src = still(kind, R), w = src.width, h = src.height;
    const c = makeCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(src, 0, 0);
    const d = g.getImageData(0, 0, w, h).data;
    const seeds = Array.from({ length: count }, (_, i) => {
      const a = i * 2.4, q = sqrt((i + 0.4) / count);
      return [cos(a) * q * half * 0.68, sin(a) * q * (up + down) * 0.3 + (down - up) / 2 + 0.05];
    });
    const box = seeds.map(() => [w, h, 0, 0]), label = new Uint8Array(w * h).fill(255);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (d[(y * w + x) * 4 + 3] < 40) continue;
        const u = (x - w / 2) / R, v = y / R - up, jag = (noiseSoft(u * 9 + 30, v * 9 + 30) - 0.5) * 0.5;
        let best = 1e9, who = 0;
        for (let i = 0; i < count; i++) {
          const q = (u + jag - seeds[i][0]) ** 2 + (v - jag - seeds[i][1]) ** 2;
          if (q < best) { best = q; who = i; }
        }
        label[y * w + x] = who;
        const b = box[who];
        b[0] = min(b[0], x); b[1] = min(b[1], y); b[2] = max(b[2], x); b[3] = max(b[3], y);
      }
    }
    const list = [];
    box.forEach(([x0, y0, x1, y1], i) => {
      if (x1 <= x0 || y1 <= y0) return;
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1, img = makeCanvas(bw, bh), o = img.getContext('2d'), part = o.createImageData(bw, bh);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          if (label[y * w + x] !== i) continue;
          const from = (y * w + x) * 4, to = ((y - y0) * bw + x - x0) * 4;
          for (let ch = 0; ch < 4; ch++) part.data[to + ch] = d[from + ch];
        }
      }
      o.putImageData(part, 0, 0);
      list.push({ img, x: ((x0 + x1) / 2 - w / 2) / R, y: (y0 + y1) / 2 / R - up });
    });
    pieces.set(key, list);
    return list;
  }
  const SHARDS = { ground: 11, brute: 13, warden: 14, tripod: 15, boss: 24 }; // 碎成几块；没列出的种类用溶解
  const EMBER = { runner: [255, 200, 90], splitter: [190, 236, 255], spitter: [226, 250, 150], jelly: [255, 236, 200], bomber: [255, 190, 130], popper: [255, 226, 130], slime: [226, 255, 150], leech: [255, 170, 255], floater: [190, 244, 255] };
  function eroded(kind, R, k) {
    const n = clamp(floor(k * 8), 0, 7), key = `diss|${kind}|${R}|${n}`;
    return peek(key) || store(key, dissolve(still(kind, R), R, n / 8, EMBER[plain(kind)] || WHITE));
  }

  /** 四溅的体液：抛物线，落地成亮斑 */
  function splash(ctx, x, y, r, k, seed, color, { count = 10, speed = 2, up = 1.2, gravity = 3.4, size = 0.34, floorY = Infinity } = {}) {
    const img = dropSprite(color, r * 0.6);
    for (let i = 0; i < count; i++) {
      const a = rand(seed, i) * TAU, v = speed * (0.45 + 0.75 * rand(seed, i + 40));
      const px = x + cos(a) * v * k * r, fall = y + (sin(a) * v * k - up * k + gravity * k * k) * r;
      const landed = fall > floorY, py = min(floorY, fall), w = size * r * (0.5 + rand(seed, i + 80)) * (1 - k * 0.45);
      blit(ctx, img, px, py, landed ? w * 1.7 : w, landed ? w * 0.45 : w, (1 - k) * 1.8);
    }
  }
  function flash(ctx, x, y, r, a, color) {
    if (a <= 0) return;
    ctx.globalCompositeOperation = 'lighter';
    blit(ctx, glowDot(color, r), x, y, r * 2, r * 2, a);
    ctx.globalCompositeOperation = 'source-over';
  }
  function ring(ctx, x, y, rx, ry, w, color, a) {
    if (a <= 0) return;
    ctx.globalAlpha = min(1, a);
    ctx.lineWidth = w;
    ctx.strokeStyle = color;
    ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, TAU); ctx.stroke();
  }

  function flyApart(ctx, kind, x, y, r, k, seed, { speed, gravity, spin, up }) {
    const R = pixels(r, kind), e = 1 - (1 - k) ** 2, scale = (r / R) * (1 - 0.25 * k);
    shards(kind, SHARDS[plain(kind)] || 8, R).forEach(({ img, x: ox, y: oy }, i) => {
      const v = speed * (0.7 + 0.6 * rand(seed, i)), far = hypot(ox, oy) + 0.25;
      const px = x + (ox + ox / far * v * e) * r, py = y + (oy + oy / far * v * 0.7 * e - up * (0.6 + 0.8 * rand(seed, i + 5)) * k + gravity * k * k) * r;
      blit(ctx, img, px, py, img.width * scale, img.height * scale, (1 - k) * 2.2, (rand(seed, i + 9) - 0.5) * spin * k);
    });
  }

  /** 把整只的贴图画在 (x, y)，原点对原点，可以拉伸、旋转 */
  function lay(ctx, name, img, x, y, r, sx, sy, a, rot = 0) {
    if (a <= 0.01) return;
    const [half, up, down] = wholeBox(name);
    ctx.save();
    ctx.globalAlpha = min(1, a);
    ctx.translate(x, y); ctx.rotate(rot); ctx.scale(sx * r, sy * r);
    ctx.drawImage(img, -half, -up, half * 2, up + down);
    ctx.restore();
  }

  const DEATH = {
    // 甲壳崩裂，紫色体液溅地
    ground(ctx, x, y, r, k, seed, c, kind) {
      flash(ctx, x, y, r * (1.2 + k * 1.4), 0.9 - k * 2.6, c);
      flyApart(ctx, kind, x, y, r, k, seed, { speed: 1.2, gravity: 1.9, spin: 3.2, up: 1.1 });
      splash(ctx, x, y, r, k, seed, mix(c, [255, 70, 190], 0.45), { count: 11, floorY: y + r });
    },
    // 身子一弓翻倒，化成橙色浆点
    runner(ctx, x, y, r, k, seed, c, kind) {
      const R = pixels(r);
      const pop = sin(PI * min(1, k * 1.3)) * 0.8;
      lay(ctx, kind, eroded(kind, R, k * 1.1), x + k * r * 0.6, y - pop * r, r, 1 - k * 0.45, 1 + k * 0.3, (1 - k) * 2, k * 3.6);
      splash(ctx, x, y + r * 0.3, r, k, seed, c, { count: 8, speed: 2.6, size: 0.36, floorY: y + r });
      flash(ctx, x, y, r * 1.1, 0.7 - k * 3, c);
    },
    // 两囊撕开，中间拉出黏丝，囊液喷涌
    splitter(ctx, x, y, r, k, seed, c, kind) {
      const R = pixels(r), img = eroded(kind, R, max(0, k * 1.5 - 0.5));
      const e = 1 - (1 - k) ** 2.4, gap = 0.75 * e, w = img.width, h = img.height, [half, up, down] = wholeBox(kind);
      ctx.globalAlpha = clamp((1 - k) * 2);
      for (const s of [-1, 1]) {
        ctx.save();
        ctx.translate(x + s * gap * r, y + k * k * r * 0.35);
        ctx.rotate(s * 0.55 * e);
        ctx.scale(1 + 0.12 * e, 1 - 0.3 * e);
        const sx = s < 0 ? 0 : w / 2;
        ctx.drawImage(img, sx, 0, w / 2, h, s < 0 ? -half * r : 0, -up * r, half * r, (up + down) * r);
        ctx.restore();
      }
      if (k < 0.6) {
        ctx.strokeStyle = css(mix(c, WHITE, 0.5));
        ctx.lineCap = 'round';
        for (let i = 0; i < 5; i++) {
          const snap = 0.3 + 0.07 * i;
          if (k > snap) continue;
          const yy = y + (-0.5 + i * 0.24) * r, half = gap * r + 0.12 * r;
          ctx.globalAlpha = 0.9;
          ctx.lineWidth = r * 0.1 * (1 - k / snap) + 0.6;
          ctx.beginPath(); ctx.moveTo(x - half, yy); ctx.quadraticCurveTo(x, yy + r * 0.35 * e, x + half, yy + r * 0.05); ctx.stroke();
        }
      }
      splash(ctx, x, y, r, k, seed, mix(c, WHITE, 0.2), { count: 14, speed: 1.6, up: 1.9, floorY: y + r });
      flash(ctx, x, y, r * 1.5, 0.9 - k * 2.4, [255, 190, 110]);
    },
    // 酸囊先涨到极限再炸，地上留一滩冒泡的酸
    spitter(ctx, x, y, r, k, seed, c, kind) {
      const R = pixels(r);
      const j = clamp(k / 0.22), q = clamp((k - 0.18) / 0.82);
      if (k < 0.22) lay(ctx, kind, frame(kind, false, 9, R), x, y - 0.1 * r * j, r, 1 + 0.22 * j, 1 + 0.22 * j, 1);
      else lay(ctx, kind, eroded(kind, R, q * 1.3), x, y + r * 0.45 * q, r, 1.08, 1 - 0.45 * q, (1 - q) * 1.8);
      flash(ctx, x + 0.4 * r, y - 0.25 * r, r * (0.7 + 1.5 * k), k < 0.22 ? j : 1.1 - q * 2, c);
      if (q > 0) {
        blit(ctx, dropSprite(c, r * 2), x + 0.2 * r, y + 0.96 * r, r * 3.4 * sqrt(q), r * 0.6, (1 - q) * 1.5);
        splash(ctx, x + 0.3 * r, y - 0.2 * r, r, q, seed, c, { count: 16, speed: 2.4, up: 1.6, size: 0.4, floorY: y + r });
        for (let i = 0; i < 5; i++) ring(ctx, x + (rand(seed, i) - 0.4) * 1.8 * r, y + r * (0.9 - q * (0.3 + rand(seed, i + 5) * 0.7)), r * 0.08 * (1 + q), r * 0.08 * (1 + q), 1, css(mix(c, WHITE, 0.5)), (1 - q) * 0.9);
      }
    },
    // 缝里白光一闪，沉重的甲板掀飞
    brute(ctx, x, y, r, k, seed, c, kind) {
      const fire = mix(c, [255, 180, 50], 0.5);
      flash(ctx, x, y, r * (1.5 + k), 1.2 - k * 2.8, fire);
      ring(ctx, x, y + r * 0.95, r * (0.5 + 2 * k), r * (0.08 + 0.26 * k), r * 0.12 * (1 - k) + 0.5, css(fire), (1 - k) * 0.8);
      flyApart(ctx, kind, x, y - r * 0.06 * sin(k * PI), r, k, seed, { speed: 1.1, gravity: 2.1, spin: 2.4, up: 1.3 });
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 14; i++) {
        const v = 0.6 + rand(seed, i), w = r * 0.3 * (1 - k);
        blit(ctx, glowDot(fire, r * 0.4), x + (rand(seed, i + 20) - 0.5) * 2.6 * r * (0.5 + k), y + r * (0.4 - v * 2 * k), w, w * 1.5, (1 - k) * 1.4);
      }
      ctx.globalCompositeOperation = 'source-over';
    },
    // 伞盖鼓起自爆：光环、向外甩的断触手
    jelly(ctx, x, y, r, k, seed, c, kind) {
      const R = pixels(r), e = 1 - (1 - k) ** 3;
      flash(ctx, x, y, r * (1.1 + 1.3 * e), 1.3 - k * 2.6, mix(c, [255, 120, 120], 0.3));
      lay(ctx, kind, eroded(kind, R, k * 1.25), x, y, r, 1 + 0.55 * e, 1 + 0.4 * e, (1 - k) * 2);
      ring(ctx, x, y, r * (0.3 + 1.7 * e), r * (0.3 + 1.7 * e), r * 0.16 * (1 - k) + 0.4, css(mix(c, WHITE, 0.5)), (1 - k) * 1.1);
      ctx.lineCap = 'round';
      ctx.strokeStyle = css(mix(c, WHITE, 0.25));
      for (let i = 0; i < 9; i++) {
        const a = (i + rand(seed, i)) / 9 * TAU, d = r * (0.4 + (1.1 + rand(seed, i + 7)) * e), l = r * 0.42 * (1 - k * 0.5), bend = 0.9 * sin(k * 9 + i);
        ctx.globalAlpha = clamp((1 - k) * 1.5);
        ctx.lineWidth = r * 0.085 * (1 - k) + 0.4;
        const px = x + cos(a) * d, py = y + sin(a) * d + k * k * r * 0.6;
        ctx.beginPath(); ctx.moveTo(px, py);
        ctx.quadraticCurveTo(px + cos(a + bend) * l * 0.6, py + sin(a + bend) * l * 0.6, px + cos(a) * l, py + sin(a) * l);
        ctx.stroke();
      }
      splash(ctx, x, y, r, k, seed, c, { count: 8, speed: 2.4, up: 0.2, gravity: 1, size: 0.3 });
    },
    // 翅膀瘫下打着旋坠落，孢子飘散
    bomber(ctx, x, y, r, k, seed, c, kind) {
      const R = pixels(r), amber = [255, 176, 70];
      lay(ctx, kind, eroded(kind, R, max(0, k * 1.3 - 0.25)), x + 0.3 * k * r, y + 1.9 * k * k * r, r, 1 - 0.35 * k, 1 - 0.15 * k, (1 - k) * 2.4, -2.1 * k * k - 0.3 * k);
      flash(ctx, x, y + 0.5 * r, r * (0.8 + k), 1 - k * 2.6, amber);
      ctx.globalCompositeOperation = 'lighter';
      const img = glowDot(amber, r * 0.4);
      for (let i = 0; i < 18; i++) {
        const a = rand(seed, i) * TAU, e = 1 - (1 - k) ** 2, d = (0.4 + 1.3 * rand(seed, i + 30)) * e;
        const s = r * (0.16 + 0.2 * rand(seed, i + 60)) * (1 - k * 0.4);
        blit(ctx, img, x + (cos(a) * d + 0.14 * sin(k * 7 + i)) * r, y + (0.45 + sin(a) * d * 0.8 - 0.5 * k) * r, s, s, (1 - k) * 1.8);
      }
      ctx.globalCompositeOperation = 'source-over';
      splash(ctx, x, y, r, k, seed, c, { count: 6, size: 0.26 });
    },
    // 膜扇绷断：一圈亮膜弹开，碎片慢慢飘落
    warden(ctx, x, y, r, k, seed, c, kind) {
      const e = 1 - (1 - k) ** 3;
      flash(ctx, x, y - 0.3 * r, r * (1.3 + 1.2 * e), 1.1 - k * 2.6, c);
      ring(ctx, x, y - 0.3 * r, r * (0.5 + 1.7 * e), r * (0.45 + 1.4 * e), r * 0.14 * (1 - k) + 0.4, css(mix(c, WHITE, 0.4)), (1 - k) * 0.9);
      flyApart(ctx, kind, x, y, r, k, seed, { speed: 1, gravity: 1.2, spin: 2.6, up: 0.9 });
      splash(ctx, x, y - 0.2 * r, r, k, seed, c, { count: 10, speed: 1.8, up: 0.9, gravity: 1.8, size: 0.26, floorY: y + r });
    },
    // 没来得及炸就死了：囊瘪下去，漏一地
    popper(ctx, x, y, r, k, seed, c, kind) {
      const R = pixels(r, kind), e = 1 - (1 - k) ** 2;
      flash(ctx, x + 0.4 * r, y, r * (1 + k), 0.9 - k * 2.6, c);
      const flat = 1 - 0.5 * e; // 贴着地压扁
      lay(ctx, kind, eroded(kind, R, k * 1.2), x + 0.1 * r * e, y + r * (1 - flat), r, 1 + 0.16 * e, flat, (1 - k) * 2);
      blit(ctx, dropSprite(c, r * 2), x + 0.3 * r, y + 0.97 * r, r * 2.6 * sqrt(e), r * 0.42, (1 - k) * 1.4);
      splash(ctx, x + 0.4 * r, y, r, k, seed, c, { count: 11, speed: 1.9, up: 1.3, floorY: y + r });
    },
    // 伞化成一摊黏液往下坠
    slime(ctx, x, y, r, k, seed, c, kind) {
      const R = pixels(r, kind), e = 1 - (1 - k) ** 2;
      flash(ctx, x, y, r * (1 + e), 0.9 - k * 2.4, c);
      lay(ctx, kind, eroded(kind, R, k * 1.15), x, y + 0.9 * k * k * r, r, 1 - 0.12 * e, 1 + 0.35 * e, (1 - k) * 2);
      splash(ctx, x, y + 0.2 * r, r, k, seed, c, { count: 14, speed: 1.3, up: 0.5, gravity: 4.2, size: 0.46 });
      ctx.lineCap = 'round'; ctx.strokeStyle = css(mix(c, WHITE, 0.35));
      for (let i = 0; i < 5; i++) { // 拉长的黏丝
        const px = x + (rand(seed, i + 50) - 0.5) * 1.5 * r, l = (0.5 + rand(seed, i + 60)) * r * (0.3 + 1.3 * k);
        ctx.globalAlpha = clamp((1 - k) * 1.5); ctx.lineWidth = r * 0.09 * (1 - k) + 0.4;
        ctx.beginPath(); ctx.moveTo(px, y + 0.2 * r + k * k * r); ctx.lineTo(px, y + 0.2 * r + k * k * r + l); ctx.stroke();
      }
    },
    // 翅膀断开飘落，身子翻着跟头掉下去，吸来的光散掉
    leech(ctx, x, y, r, k, seed, c, kind) {
      const R = pixels(r, kind);
      flash(ctx, x + 0.4 * r, y, r * (0.9 + k), 1 - k * 2.6, c);
      lay(ctx, kind, eroded(kind, R, max(0, k * 1.3 - 0.2)), x + 0.35 * k * r, y + (2.2 * k * k - 0.4 * k) * r, r, 1, 1, (1 - k) * 2.2, 2.6 * k);
      ctx.fillStyle = css(mix(c, WHITE, 0.6));
      for (const s of [-1, 1]) {
        ctx.save();
        ctx.globalAlpha = (1 - k) * 0.75;
        ctx.translate(x + (0.2 + s * 0.9 * k + 0.12 * sin(k * 12 + s)) * r, y + (-0.7 + 0.8 * k) * r);
        ctx.rotate(s * 0.8 + sin(k * 11) * 0.7);
        ctx.beginPath(); ctx.ellipse(0, 0, 0.6 * r, 0.17 * r, 0, 0, TAU); ctx.fill();
        ctx.restore();
      }
      splash(ctx, x, y, r, k, seed, c, { count: 9, speed: 1.9, up: 0.8, size: 0.3 });
    },
    // 气囊泄了气，打着旋往下栽，剩下的弹一颗颗殉爆
    floater(ctx, x, y, r, k, seed, c, kind) {
      const R = pixels(r, kind), e = 1 - (1 - k) ** 2, amber = [255, 170, 80];
      flash(ctx, x, y - 0.4 * r, r * (1.4 + k), 1.1 - k * 2.6, c);
      ring(ctx, x, y - 0.4 * r, r * (0.6 + 1.6 * e), r * (0.45 + 1.2 * e), r * 0.12 * (1 - k) + 0.4, css(mix(c, WHITE, 0.5)), (1 - k) * 0.9);
      lay(ctx, kind, eroded(kind, R, max(0, k * 1.35 - 0.3)), x - 0.25 * k * r, y + 1.3 * k * k * r, r, 1 + 0.1 * e, 1 - 0.4 * e, (1 - k) * 2.4, -0.75 * k * k);
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 12; i++) { // 漏出来的气
        const q = clamp(k * 1.4 - i * 0.03), w = r * (0.3 + 0.7 * q);
        blit(ctx, glowDot(mix(c, WHITE, 0.3), r * 0.6), x + (0.4 + (0.8 + rand(seed, i)) * q) * r, y + (-0.8 - (0.4 + rand(seed, i + 9)) * q) * r, w, w, (1 - q) * 0.5);
      }
      ctx.globalCompositeOperation = 'source-over';
      [[-0.5, 0.4, 0.12], [0.3, 0.1, 0.3], [-0.1, 0.7, 0.46]].forEach(([dx, dy, at]) => {
        const q = (k - at) / 0.3;
        if (q > 0 && q < 1) { flash(ctx, x + dx * r, y + dy * r + 1.3 * k * k * r, r * (0.4 + 0.8 * q), 1.2 * (1 - q), amber); ring(ctx, x + dx * r, y + dy * r + 1.3 * k * k * r, r * 0.9 * q, r * 0.9 * q, r * 0.08, css(amber), 1 - q); }
      });
      splash(ctx, x, y, r, k, seed, c, { count: 10, speed: 2, up: 0.4, size: 0.26 });
    },
    // 三只眼依次爆掉，然后整个垮塌
    tripod(ctx, x, y, r, k, seed, c, kind) {
      const q = clamp((k - 0.12) / 0.88);
      flyApart(ctx, kind, x, y, r, q, seed, { speed: 0.9, gravity: 2.3, spin: 2.2, up: 0.7 });
      TRIPOD_EYES.forEach(([ex, ey], i) => flash(ctx, x + ex * r, y + ey * r, r * (0.5 + 1.2 * k), 1.5 - abs(k - i * 0.07) * 6, [255, 190, 190]));
      flash(ctx, x, y - 0.4 * r, r * (1.2 + k), 1 - k * 2.4, c);
      ring(ctx, x, y + r * 0.95, r * (0.4 + 2 * q), r * (0.06 + 0.24 * q), r * 0.1 * (1 - q) + 0.5, css(mix(c, WHITE, 0.5)), (1 - q) * 0.8);
      splash(ctx, x, y - 0.4 * r, r, k, seed, c, { count: 14, speed: 2, up: 1.2, floorY: y + r });
    },
    // 巢主：先从甲缝里漏光、浑身发颤，憋到头再整个炸开。时长给够（2 秒左右）才好看
    boss(ctx, x, y, r, k, seed, c, kind) {
      const R = pixels(r, kind), SPLIT = 0.42, j = clamp(k / SPLIT), q = clamp((k - SPLIT) / (1 - SPLIT));
      if (q <= 0) {
        const shake = 0.05 * j * r;
        lay(ctx, kind, still(kind, R), x + shake * sin(k * 260), y + shake * 0.5 * sin(k * 330), r, 1, 1, 1);
        for (let i = 0; i < 12; i++) { // 裂口一处接一处亮起来
          const at = i / 13, p = clamp((j - at) * 5), a = rand(seed, i) * TAU, d = 0.35 + rand(seed, i + 20) * 0.75;
          flash(ctx, x + (0.25 + cos(a) * d * 1.3) * r, y + (-0.5 + sin(a) * d) * r, r * (0.2 + 0.35 * p), p * (0.75 + 0.25 * sin(k * 90 + i)), i % 3 ? [255, 200, 90] : WHITE);
        }
        flash(ctx, x, y - 0.4 * r, r * (0.8 + 2.4 * j), j * j * 0.9, c);
        return;
      }
      flash(ctx, x, y - 0.4 * r, r * (3 + 1.6 * q), 1.5 - q * 2.2, [255, 240, 190]);
      flyApart(ctx, kind, x, y, r, q, seed, { speed: 1.9, gravity: 1.7, spin: 2.6, up: 1.1 });
      for (const [lag, w, s] of [[0, 0.16, 3.4], [0.14, 0.09, 2.6]]) {
        const e = clamp((q - lag) / (1 - lag)), o = 1 - (1 - e) ** 3;
        if (e > 0) ring(ctx, x, y - 0.4 * r, r * (0.5 + s * o), r * (0.45 + s * 0.8 * o), r * w * (1 - e) + 0.6, css(lag ? [200, 130, 255] : mix(c, WHITE, 0.4)), 1 - e);
      }
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 26; i++) { // 余烬往上飘
        const v = 0.5 + rand(seed, i), w = r * (0.1 + 0.16 * rand(seed, i + 70)) * (1 - q * 0.6);
        blit(ctx, glowDot(i % 3 ? [255, 200, 90] : [220, 150, 255], r * 0.3), x + ((rand(seed, i + 30) - 0.5) * 4.2 * (0.5 + 0.6 * q) + 0.15 * sin(q * 6 + i)) * r, y + (0.6 - 2.6 * v * q) * r, w, w, (1 - q) * 1.5);
      }
      ctx.globalCompositeOperation = 'source-over';
      splash(ctx, x, y - 0.3 * r, r, q, seed, c, { count: 18, speed: 3, up: 1.4, size: 0.3, floorY: y + r });
    },
    unknown(ctx, x, y, r, k, seed, c, kind) {
      flash(ctx, x, y, r * (1.2 + k), 1 - k * 2, c);
      flyApart(ctx, kind, x, y, r, k, seed, { speed: 1.6, gravity: 1, spin: 3, up: 0.4 });
      splash(ctx, x, y, r, k, seed, c);
    },
  };

  function drawDeath(ctx, kind, x, y, r, k, seed = 0) {
    if (k >= 1) return;
    ctx.save();
    DEATH[Object.hasOwn(DEATH, plain(kind)) ? plain(kind) : 'unknown'](ctx, x, y, r, max(0, k), seed, colorOf(kind), kind);
    ctx.restore();
  }

  // ---------- 弹 ----------
  const SHOT_FRAMES = 10;
  function shotSprite(kind, n, size) {
    return sprite(`shot|${kind}|${n}`, size, (g) => {
      const p = n / SHOT_FRAMES, c = colorOf(kind);
      if (kind === 'bomber') {
        // 孢子弹：带冠毛的发光囊，冠毛拖在后面
        const amber = [255, 170, 66];
        halo(g, 0.2, 0, 0.72, amber, 0.55);
        for (let i = 0; i < 6; i++) {
          const o = (i - 2.5) / 2.5;
          line(g, [[0.05, o * 0.12], [-0.35, o * 0.3 + 0.04 * wave(p + i * 0.2)], [-0.82 + abs(o) * 0.14, o * 0.42 + 0.09 * wave(p - 0.25 + i * 0.2)]], 0.045, css(mix(c, [255, 200, 180], 0.45), 0.85));
        }
        const f = g.createRadialGradient(0.1, -0.12, 0.03, 0.2, 0, 0.36);
        f.addColorStop(0, '#fffbe0'); f.addColorStop(0.4, css(amber)); f.addColorStop(1, css(mix(c, INK, 0.5)));
        g.fillStyle = f;
        g.beginPath(); g.ellipse(0.2, 0, 0.35, 0.3, 0, 0, TAU); g.fill();
        g.lineWidth = 0.05; g.strokeStyle = css(mix(c, INK, 0.45), 0.8);
        for (const x of [0.02, 0.2, 0.38]) { g.beginPath(); g.ellipse(x, 0, 0.05, 0.29 - abs(x - 0.2) * 0.45, 0, -PI / 2, PI / 2); g.stroke(); }
      } else if (kind === 'floater') {
        // 追踪弹：囊里养大的活弹，尾鳍摆着，屁股喷火
        const amber = [255, 160, 70], bone = mix(c, [20, 40, 90], 0.45), kick = 0.14 * wave(p * 3);
        halo(g, -0.42, 0, 0.55, amber, 0.75);
        for (const [l, w, col] of [[0.52 + kick, 0.17, css(mix(amber, [255, 80, 30], 0.4), 0.85)], [0.34 + kick * 0.7, 0.1, css([255, 238, 190], 0.95)]]) {
          g.beginPath(); g.moveTo(-0.3, -w); g.quadraticCurveTo(-0.3 - l * 0.55, -w * 0.9, -0.3 - l, 0.03 * wave(p)); g.quadraticCurveTo(-0.3 - l * 0.55, w * 0.9, -0.3, w); g.closePath();
          g.fillStyle = col; g.fill();
        }
        for (const s of [-1, 1]) { // 尾鳍
          const y = s * (0.34 + 0.05 * wave(p + s * 0.25));
          g.beginPath(); g.moveTo(0.02, s * 0.1); g.quadraticCurveTo(-0.16, y * 0.9, -0.44, y); g.quadraticCurveTo(-0.3, s * 0.15, -0.32, s * 0.08); g.closePath();
          g.fillStyle = css(mix(c, WHITE, 0.15), 0.85); g.fill(); g.lineWidth = 0.025; g.strokeStyle = css(mix(c, WHITE, 0.6)); g.stroke();
        }
        const f = g.createLinearGradient(0, -0.2, 0, 0.2);
        f.addColorStop(0, css(mix(c, WHITE, 0.7))); f.addColorStop(0.4, css(bone)); f.addColorStop(1, css(mix(bone, INK, 0.65)));
        g.beginPath(); g.moveTo(0.62, 0); g.bezierCurveTo(0.5, -0.2, 0.1, -0.23, -0.32, -0.12); g.lineTo(-0.32, 0.12); g.bezierCurveTo(0.1, 0.23, 0.5, 0.2, 0.62, 0); g.closePath();
        g.fillStyle = f; g.fill(); g.lineWidth = 0.03; g.strokeStyle = css(mix(c, INK, 0.6)); g.stroke();
        g.save(); g.clip();
        g.fillStyle = css(amber); g.fillRect(0.34, -0.3, 0.4, 0.6); // 弹头
        for (const x of [-0.2, -0.02, 0.16]) line(g, [[x, -0.24], [x + 0.06, 0], [x, 0.24]], 0.035, css(mix(c, WHITE, 0.2), 0.8));
        g.restore();
        halo(g, 0.42, 0, 0.26, [255, 214, 130], 0.95, 0.6);
        g.beginPath(); g.ellipse(0.08, -0.1, 0.24, 0.03, 0.06, 0, TAU); g.fillStyle = css(WHITE, 0.8); g.fill();
      } else {
        // 酸液：前钝后尖、边飞边抖，甩出小滴
        halo(g, 0.2, 0, 0.75, c, 0.5);
        const w = 0.05 * wave(p);
        for (const [m, col] of [[1, mix(c, [30, 80, 10], 0.5)], [0.78, c]]) {
          g.beginPath();
          g.moveTo(0.2 + 0.34 * m, w * 0.4);
          g.bezierCurveTo(0.2 + 0.36 * m, 0.36 * m + w, -0.05, 0.32 * m - w, -0.2 - 0.6 * m, 0.09 * wave(p - 0.3));
          g.bezierCurveTo(-0.05, -0.3 * m - w, 0.2 + 0.32 * m, -0.38 * m + w, 0.2 + 0.34 * m, w * 0.4);
          g.fillStyle = css(col); g.fill();
        }
        halo(g, 0.24, 0.02, 0.26, mix(c, [255, 255, 190], 0.6), 0.95, 0.5);
        g.fillStyle = 'rgba(255,255,255,.9)';
        g.beginPath(); g.ellipse(0.26, -0.15, 0.13, 0.05, 0.25, 0, TAU); g.fill();
        for (let i = 0; i < 3; i++) {
          const q = frac(p + i / 3);
          g.fillStyle = css(c, 1 - q);
          g.beginPath(); g.arc(-0.35 - q * 0.55, (i - 1) * 0.2 * (0.5 + q), 0.075 * (1 - q * 0.6), 0, TAU); g.fill();
        }
      }
    });
  }

  function drawShot(ctx, kind, x, y, s, angle, t = 0) {
    const size = s * ({ bomber: 0.86, floater: 1.15 }[kind] || 0.8), n = floor(frac(t * 2.6) * SHOT_FRAMES);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.drawImage(shotSprite(kind, n, size * DPR), -size / 2, -size / 2, size, size);
    ctx.restore();
  }

  // ---------- 护膜和瘫痪 ----------
  const FILM = [255, 207, 90];
  /** 护膜剩余几成对应的破洞：[x, y, 大小]，越往后越破 */
  const HOLES = [[0.5, -0.42, 0.2], [-0.62, 0.3, 0.17], [-0.3, -0.66, 0.24], [0.66, 0.36, 0.22], [0.02, 0.7, 0.2], [-0.74, -0.24, 0.2], [0.2, -0.78, 0.17], [0.8, -0.06, 0.18], [-0.34, 0.66, 0.19]];
  const TORN = [0, 2, 5, 9];
  const filmSprite = (stage, size, fine) => sprite(`film${stage}|${fine}`, size, (g) => { // fine：线条粗细，大泡要收细
    const c = FILM, rose = [255, 120, 70], pale = mix(c, WHITE, 0.6), thin = [1, 0.85, 0.68, 0.55][stage];
    const edge = (k) => {
      g.beginPath();
      for (let i = 0; i <= 120; i++) {
        const a = i / 120 * TAU, q = k * (0.9 + 0.022 * sin(a * 3 + 1) + 0.016 * sin(a * 7)) * (abs(cos(a)) ** 2.5 + abs(sin(a)) ** 2.5) ** -0.4; // 比正圆略方，贴身
        g.lineTo(cos(a) * q, sin(a) * q);
      }
      g.closePath();
    };
    edge(1);
    const f = g.createRadialGradient(-0.12, -0.16, 0.2, 0, 0, 0.92);
    f.addColorStop(0, css(c, 0.05 * thin)); f.addColorStop(0.55, css(c, 0.14 * thin)); f.addColorStop(0.82, css(rose, 0.34 * thin)); f.addColorStop(1, css(c, 0.8 * thin));
    g.fillStyle = f;
    g.fill();
    g.save();
    g.clip();
    // 贴着边缘的泡孔网，越往中间越淡
    g.lineWidth = 0.018 * fine;
    for (let i = 0; i < 26; i++) {
      const a = i * 2.4, d = 0.5 + 0.36 * rand(21, i), s = 0.08 + 0.09 * rand(22, i);
      g.beginPath(); g.ellipse(cos(a) * d, sin(a) * d, s * 1.3, s * 0.8, a + PI / 2, 0, TAU);
      g.strokeStyle = css(pale, (0.12 + (d - 0.5) * 1.1) * thin); g.stroke();
    }
    // 斜着的反光带
    g.lineCap = 'round';
    for (const [R, w, a] of [[0.74, 0.1, 0.6], [0.6, 0.035, 0.45]]) {
      g.beginPath(); g.arc(0, 0, R, PI * 1.06, PI * 1.42);
      g.lineWidth = w * fine; g.strokeStyle = css(WHITE, a * thin); g.stroke();
    }
    g.beginPath(); g.arc(0, 0, 0.76, PI * 0.1, PI * 0.36);
    g.lineWidth = 0.05 * fine; g.strokeStyle = css(pale, 0.4 * thin); g.stroke();
    g.restore();
    edge(1);
    g.lineWidth = 0.05 * fine; g.strokeStyle = css(mix(c, WHITE, 0.3), 0.95 * (0.5 + thin / 2)); g.stroke();
    // 破洞：边缘卷起一圈亮边
    HOLES.slice(0, TORN[stage]).forEach(([x, y, s], n) => {
      const hole = (k) => {
        g.beginPath();
        for (let i = 0; i <= 14; i++) {
          const a = i / 14 * TAU, q = s * k * (0.78 + 0.45 * rand(n + 31, i % 14));
          g.lineTo(x + cos(a) * q, y + sin(a) * q * 0.85);
        }
        g.closePath();
      };
      g.globalCompositeOperation = 'destination-out';
      hole(1); g.fillStyle = '#000'; g.fill();
      g.globalCompositeOperation = 'source-atop';
      hole(1.05); g.lineWidth = 0.07 * fine; g.strokeStyle = css(pale, 0.95); g.stroke();
      g.globalCompositeOperation = 'source-over';
    });
  });
  /** 敌人身上的护膜：琥珀色的薄膜泡，缓慢蠕动；ratio 是剩余比例，越低越稀薄、破洞越多 */
  /*
   * 罩住整只要多大的蛋形：[中心 x, 中心 y, 半宽, 上半高, 下半高]，以体型半径为单位。
   * 护膜和瘫痪的电弧都按它画；种类从 draw 留下的记录里认，所以要先画怪再画护膜。
   */
  const HULL = {
    ground: [-0.03, 0.42, 1.97, 1.43, 0.79], runner: [0.15, 0.35, 2.08, 1.51, 0.78], splitter: [-0.03, 0.45, 1.71, 1.46, 0.73],
    spitter: [0, -0.1, 1.73, 1.15, 1.31], brute: [-0.03, 0.25, 1.85, 1.8, 1.04], jelly: [0, 0, 1.35, 1.41, 1.41],
    bomber: [0.1, -0.27, 1.78, 1.68, 1.48], warden: [-0.02, 0.35, 1.87, 1.96, 0.99], popper: [0.13, -0.03, 1.9, 1.48, 1.16],
    slime: [0.17, 0.25, 1.56, 1.66, 1.46], leech: [-0.13, -0.1, 1.38, 1.66, 1.58], floater: [0.07, -0.08, 1.63, 1.83, 1.63],
    tripod: [0.07, 0.3, 2.27, 2.01, 1.04], boss: [0.15, 0.02, 2.37, 2.68, 1.34], unknown: [0.02, 0, 1.16, 1.21, 1.21],
  };
  const hullOf = (seed) => HULL[minds.get(seed)?.kind] || HULL.unknown;
  /** 圆的膜压成蛋形：上下两半各自缩放 */
  const eggFilm = (stage, size, up, down, fine) => sprite(`film${stage}|${fine}|${up}|${down}`, size, (g, S) => {
    const src = filmSprite(stage, S, fine), mid = round(S * up / (up + down));
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(src, 0, 0, S, S / 2, 0, 0, S, mid);
    g.drawImage(src, 0, S / 2, S, S / 2, 0, mid, S, S - mid);
  });
  function drawShield(ctx, x, y, r, ratio, t = 0, seed = 0) {
    if (ratio <= 0) return;
    const stage = ratio > 0.75 ? 0 : ratio > 0.5 ? 1 : ratio > 0.25 ? 2 : 3, [cx, cy, wide, up, down] = hullOf(seed);
    const a = t * 1.9 + seed * TAU, sq = 0.03 * sin(a), k = r / 0.87; // 膜的边在贴图半径的 0.87 以外
    const size = min(440, 2 * ceil(max(wide * 2, up + down) * k * DPR / 2));
    const fine = CELL ? round(clamp(0.8 * CELL / (wide * r), 0.35, 1) * 20) / 20 : 1;
    ctx.save();
    ctx.translate(x + cx * r, y + cy * r);
    ctx.rotate(0.04 * sin(a * 0.6 + 1));
    ctx.scale(k * (1 + sq), k * (1 - sq));
    ctx.drawImage(eggFilm(stage, size, up, down, fine), -wide, -up, wide * 2, up + down);
    ctx.restore();
  }

  const ZAPS = 6;
  const zapSprite = (n, size) => sprite(`zap${n}`, size, (g) => {
    const c = [255, 96, 214];
    g.lineCap = 'round'; g.lineJoin = 'round';
    for (let i = 0; i < 4; i++) {
      // 沿身体表面爬的一小段折线，偶尔分叉
      const a0 = (i / 4 + rand(n + 41, i) * 0.2) * TAU, span = 0.75 + rand(n + 42, i) * 0.7, R = 0.4 + 0.24 * rand(n + 43, i), pts = [];
      for (let j = 0; j <= 7; j++) {
        const a = a0 + span * j / 7, q = R + (rand(n * 9 + i + 44, j) - 0.5) * 0.34;
        pts.push([cos(a) * q, sin(a) * q]);
      }
      const [bx, by] = pts[3 + (n + i) % 2], out = a0 + span / 2 + 0.4;
      const fork = [[bx, by], [bx + cos(out) * 0.1, by + sin(out) * 0.1], [bx + cos(out - 0.5) * 0.2, by + sin(out - 0.5) * 0.2]];
      for (const [w, col, al] of [[0.17, c, 0.28], [0.075, c, 0.85], [0.032, WHITE, 1]]) {
        g.lineWidth = w; g.strokeStyle = css(col, al);
        for (const s of [pts, fork]) { g.beginPath(); s.forEach(([px, py]) => g.lineTo(px, py)); g.stroke(); }
      }
    }
  });
  /** 瘫痪：几道电弧在身上乱跳 */
  function drawStun(ctx, x, y, r, t = 0, seed = 0) {
    const beat = floor(t * 13 + seed * 17), n = beat % ZAPS, flip = floor(rand(3.1, beat % 97) * 4);
    const [cx, cy, wide, up, down] = hullOf(seed), w = wide * 1.9 * r, h = (up + down) * 0.98 * r;
    ctx.save();
    ctx.translate(x + cx * r, y + (cy + (down - up) / 2) * r);
    ctx.scale(flip & 1 ? -1 : 1, flip & 2 ? -1 : 1);
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.7 + 0.3 * rand(7.7, beat % 89);
    ctx.drawImage(zapSprite(n, min(300, max(w, h) * DPR)), -w / 2, -h / 2, w, h);
    ctx.restore();
  }

  // ---------- 图鉴 ----------
  // [相位, 缩放, 水平偏移, 垂直偏移]：各自挑一个最好看的瞬间，按身形居中
  const PORTRAIT = {
    ground: [0.1, 0.275, 0.02, -0.12], runner: [0.1, 0.265, -0.12, -0.42], splitter: [0.2, 0.34, 0.08, 0], spitter: [0.25, 0.285, 0.12, 0.05],
    brute: [0.05, 0.315, 0, 0.16], jelly: [0.86, 0.29, -0.1, -0.1], bomber: [0.02, 0.3, -0.08, 0.1], warden: [0.1, 0.255, -0.04, 0.2],
    popper: [0.1, 0.3, 0, 0], slime: [0.86, 0.29, -0.1, -0.05], leech: [0.1, 0.28, -0.02, 0.22], floater: [0.1, 0.245, -0.03, 0.12], tripod: [0.12, 0.27, 0.02, 0.3], boss: [0.1, 0.2, 0.12, 0.72],
    unknown: [0, 0.4, 0, 0],
  };
  /** 图鉴像；名字带 + 画强化型 */
  function icon(canvas, name) {
    const { width: w, height: h } = canvas, g = canvas.getContext('2d'), kind = plain(name);
    const [p, k, ox, oy] = PORTRAIT[kind] || PORTRAIT.unknown, r = max(6, min(w, h) * k), [half, up] = wholeBox(kind);
    g.clearRect(0, 0, w, h);
    const img = flatten(kind, name.slice(kind.length), r, { walk: p, spin: () => p, q: { popper: 0.2, floater: 0.7, boss: 0.45 }[kind] || 0, bite: false }, (id, bite, at) => render(id, at, bite, r));
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, w / 2 + (ox - half) * r, h / 2 + (oy - up) * r);
  }

  if (isWorker) return { bake, setColors: (c) => Object.assign(PALETTE, c) };
  return { setScale, setCast, draw, drawDeath, drawShot, drawShield, drawStun, muzzle, icon };
})(false);
if (typeof module !== 'undefined') module.exports = Foes;
