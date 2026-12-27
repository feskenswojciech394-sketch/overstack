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
  };
  const PALETTE = {}; // 后台线程里没有 CONFIG，颜色由主线程发来
  function colorOf(kind) {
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

  class Sculpt {
    constructor() { this.n = 0; this.join = false; }

    begin(size, scale, lift = 1) {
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
      const cx = x * k + w / 2, cy = y * k + this.h / 2;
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
      const cx = x * k + w / 2, cy = y * k + this.h / 2, reach = hypot(rx, ry) * k;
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
      const ax = xa * k + w / 2, ay = ya * k + this.h / 2, bx = xb * k + w / 2, by = yb * k + this.h / 2;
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
      const iris = { ground: [190, 30, 130], runner: [200, 24, 20], splitter: [40, 60, 200], bomber: [110, 20, 130], jelly: [120, 20, 160] }[kind] || null;
      const dim = kind === 'runner' ? 0.3 : 0.56; // 橙色压太暗会变成棕色
      const vivid = c.map((v) => clamp((v - 110) * 1.35 + 110, 0, 255)); // 比配置色更饱和，暗处才不发灰
      const shell = material({ shadow: mix(vivid, INK, 0.92), mid: mix(vivid, night, dim), light: mix(vivid, [235, 245, 255], 0.38), spec: 0.95, gloss: 38, rim: mix(c, [150, 230, 255], 0.35), rimPower: 1.3, blend: 0.02, iris });
      memo.set(kind, {
        c,
        shell,
        // 甲片的薄边透着体内的光，暗背景里靠它勾出一节一节的形状
        plate: material({ ...shell, ridge: 24, blend: 0, bump: 0.45, glow: mix(vivid, WHITE, 0.15), glowAt: (u, v, n, nz) => clamp((0.5 - nz) * 2) * (0.35 + n * 0.75), glowFlat: true, heat: 0.4 }),
        limb: material({ ...shell, mid: mix(vivid, night, 0.62), light: mix(vivid, WHITE, 0.35), spec: 0.7, blend: 0.04, bump: 0.15 }),
        claw: material({ shadow: mix(c, INK, 0.85), mid: mix(c, [84, 74, 88], 0.55), light: mix(c, [255, 250, 238], 0.8), spec: 0.8, gloss: 40, blend: 0.03, bump: 0.1 }),
        glow: material({ glow: vivid, blend: 0, heat: 0.7, mid: c, light: WHITE, bump: 0 }),
      });
    }
    return memo.get(kind);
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
      S.tube([[hx - 0.36, hy + 0.09, 0.52], [hx - 0.18, hy + 0.055, 0.54], [hx + 0.06, hy + 0.01, 0.52]], 0.02, 0.04, M.eye);
      wing(1, 0.1, by - 0.16, 0.92, 0.12);
    },

    // 结膜母体：细瘦的爬行身子，背上撑开一面发光的膜扇，长须往四周探
    warden(S, g, bloom, p, bite) {
      const M = mats('warden');
      const c = M.c, pale = mix(c, WHITE, 0.55), deep = mix(c, [196, 70, 20], 0.62);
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
  function squeeze(p) {
    p = frac(p);
    return p < 0.24 ? smooth(p / 0.24) : 0.5 + 0.5 * cos(PI * ((p - 0.24) / 0.76) ** 0.72);
  }

  function drawJelly(S, g, bloom, p) {
    const c = mats('jelly').c;
    const pale = mix(c, WHITE, 0.55), deep = mix(c, [70, 10, 110], 0.55), hot = [255, 226, 150];
    const s0 = squeeze(p), s1 = squeeze(p - 0.07); // 伞缘比伞顶慢半拍
    const flare = 1 - s1;
    // 收缩时向前窜，舒张时滑行着被水拖慢
    const surge = -0.17 * squeeze(p - 0.13) + 0.08;
    const H = 0.64 + 0.38 * s0, W = 1.0 - 0.27 * s0, mw = 1.1 - 0.58 * s1, my = 0.06 + 0.22 * s1, ry = 0.17 + 0.05 * flare;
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
        const pull = 1 - 0.45 * q * (0.5 + 0.5 * sq);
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
    [[-2.6, 1.35, 0], [-2.0, 1.55, 0.3], [-1.2, 1.5, 0.6], [-0.55, 1.3, 0.15]].forEach(([a, len, o]) => ribbon(g, strand(a, len, 0.13, 0.45, o), 0.05, 0.015, fade(len, deep, 0.75)));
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
    for (let i = 0; i < 4; i++) {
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
    vol.addColorStop(0, css(WHITE, 0.4)); vol.addColorStop(0.35, css(WHITE, 0)); vol.addColorStop(0.6, css(deep, 0)); vol.addColorStop(1, css([40, 4, 70], 0.62));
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
    // 近侧触手，带刺细胞亮点
    [[2.75, 1.5, 0.1], [2.1, 1.75, 0.5], [1.45, 1.6, 0.85], [0.85, 1.72, 0.35], [0.3, 1.45, 0.65]].forEach(([a, len, o]) => {
      const pts = strand(a, len, 0.17, 0.5, o);
      ribbon(g, pts, 0.075, 0.016, fade(len, c, 0.95));
      line(g, pts.slice(0, 9), 0.018, css(WHITE, 0.6));
      for (const i of [3, 6, 9]) { g.fillStyle = css(pale, 0.95); g.beginPath(); g.arc(...pts[i], 0.034 - i * 0.0015, 0, TAU); g.fill(); }
    });
    g.restore();
    bloom.restore();
  }

  // ---------- 烘帧 ----------
  const HALF_W = 2.0, HALF_H = 1.75; // 贴图半宽、半高，以体型半径为单位
  // 走完一个行走循环前进多远，以体型半径为单位 = 步数 × 2 × 步幅 ÷ 着地占比。步态跟着走过的路程走，脚才不打滑
  // 疾足幼体腿太短，照实算会快得只剩残影，放慢一半
  const GAIT = { ground: 0.64 / 0.6, runner: 1.6, splitter: 1.6 / 0.6, spitter: 1.8 / 0.6, brute: 0.68 / 0.66, warden: 1.12 / 0.6 };
  // 循环时长（秒）与帧数：[行走, 攻击]。行走时长只在不知道走了多远时用，比如图鉴
  const LOOP = {
    ground: [[0.44, 16], [0.5, 16]],
    runner: [[0.26, 14], [0.32, 12]],
    splitter: [[1.1, 36], [0.7, 18]],
    spitter: [[1.26, 36], [1.1, 26]],
    brute: [[0.96, 28], [0.9, 24]],
    jelly: [[1.35, 40]],
    bomber: [[0.62, 24]],
    warden: [[1.2, 30], [1, 24]],
    unknown: [[1.6, 24]],
  };
  const known = (kind) => (Object.hasOwn(DEFAULT_COLOR, kind) ? kind : 'unknown');
  const loopOf = (kind, bite) => { const l = LOOP[known(kind)]; return l[bite ? 1 : 0] || l[0]; };
  const hasBite = (kind) => LOOP[known(kind)].length > 1;

  const sculpt = new Sculpt();
  let work = null, workBloom = null, mini = null;

  /** 画一帧到新画布，r 是体型半径对应的像素数 */
  function render(kind, p, bite, r) {
    const ss = r < 30 ? 2 : r < 60 ? 1.5 : r < 100 ? 1.25 : 1; // 小图多采样，边缘才细腻
    const w = ceil(HALF_W * 2 * r), h = ceil(HALF_H * 2 * r), W = ceil(w * ss), H = ceil(h * ss), k = r * ss;
    if (!work || work.width !== W || work.height !== H) {
      work = makeCanvas(W, H); workBloom = makeCanvas(W, H); mini = makeCanvas(W / 5, H / 5);
    }
    const g = work.getContext('2d'), b = workBloom.getContext('2d');
    for (const q of [g, b]) {
      q.setTransform(1, 0, 0, 1, 0, 0);
      q.clearRect(0, 0, W, H);
      q.setTransform(k, 0, 0, k, W / 2, H / 2);
    }
    sculpt.begin([W, H], k, r < 44 ? 1.38 : r < 70 ? 1.15 : 1); // 小图整体提亮，暗背景里才看得清
    const id = known(kind);
    BUILD[id](sculpt, g, b, p, bite, kind);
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
  const BUDGET = 60e6;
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
  const frameKey = (kind, bite, n, r) => `${kind}|${bite ? 1 : 0}|${n}|${r}`;
  const bake = (kind, bite, n, r) => render(kind, n / loopOf(kind, bite)[1], bite, r);
  function frame(kind, bite, n, r) {
    const key = frameKey(kind, bite, n, r);
    return peek(key) || store(key, bake(kind, bite, n, r));
  }

  // 一次刷新里现做贴图最多花几毫秒，超了就先用替代品顶着，免得卡一下
  let spent = 0, spentAt = -1e9;
  function afford(limit, make) {
    const now = performance.now();
    if (now - spentAt > 12) { spentAt = now; spent = 0; }
    if (spent >= limit) return null;
    const made = make();
    spent += performance.now() - now;
    return made;
  }
  function nearby(kind, bite, n, r) {
    const steps = loopOf(kind, bite)[1];
    const exact = peek(frameKey(kind, bite, n, r));
    if (exact) return [exact, n];
    const own = !crew.length && afford(4, () => frame(kind, bite, n, r));
    if (own) return [own, n];
    for (let d = 1; d <= steps / 2; d++) {
      for (const m of [(n - d + steps) % steps, (n + d) % steps]) {
        const c = cache.get(frameKey(kind, bite, m, r));
        if (c) return [c, m];
      }
    }
    return [frame(kind, bite, n, r), n];
  }

  // ---------- 预烘 ----------
  let crew = [], round0 = 0, awaited = 0; // 后台线程；round0 是批次号，尺寸一变旧批次作废
  function hire() {
    if (crew.length || hire.failed || typeof Worker !== 'function' || typeof OffscreenCanvas !== 'function') return;
    try {
      const code = `const F = (${build})(true); let queue = [], batch = 0, busy = false;
        const run = () => {
          const job = queue.shift();
          if (!job) { busy = false; return; }
          const img = F.bake(...job).transferToImageBitmap();
          postMessage({ batch, job, img }, [img]);
          setTimeout(run);
        };
        onmessage = ({ data }) => { F.setColors(data.colors); queue = data.jobs; batch = data.batch; if (!busy) { busy = true; run(); } };`;
      const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      const spare = (navigator.hardwareConcurrency || 2) - 1;
      crew = Array.from({ length: clamp(spare, 1, 2) }, () => {
        const w = new Worker(url);
        w.onmessage = ({ data: { batch, job, img } }) => {
          const key = frameKey(...job);
          if (batch === round0 && !cache.has(key)) store(key, img); else img.close();
          if (batch === round0 && --awaited === 0) warmDeaths();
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

  function warmJobs() {
    const jobs = [];
    const cfg = typeof CONFIG !== 'undefined' ? CONFIG.enemies : {};
    // 先每隔几帧烘一张，让每种动作尽快有得用，再补齐中间帧
    for (const [first, every] of [[0, 4], [2, 4], [1, 2]]) {
      for (const bite of [false, true]) {
        for (const kind of Object.keys(DEFAULT_COLOR)) {
          if (!cfg[kind] || (bite && !hasBite(kind))) continue;
          const r = pixels(cfg[kind].radius * CELL), steps = loopOf(kind, bite)[1];
          for (let i = first; i < steps; i += every) jobs.push([kind, bite, i, r]);
        }
      }
    }
    return jobs;
  }

  function warm() {
    round0++;
    const jobs = warmJobs();
    hire();
    awaited = jobs.length;
    if (crew.length) {
      const colors = {};
      for (const kind of Object.keys(DEFAULT_COLOR)) if (CONFIG.enemies[kind]) colors[kind] = CONFIG.enemies[kind].color;
      crew.forEach((w, i) => w.postMessage({ batch: round0, colors, jobs: jobs.filter((_, n) => n % crew.length === i) }));
      return;
    }
    trickle(jobs.map((j) => () => cache.has(frameKey(...j)) || frame(...j)), warmDeaths);
  }
  /** 死亡用的碎片和溶解图，第一只怪死之前备好 */
  function warmDeaths() {
    const jobs = [];
    for (const kind of Object.keys(DEFAULT_COLOR)) {
      const cfg = typeof CONFIG !== 'undefined' && CONFIG.enemies[kind];
      if (!cfg) continue;
      const R = pixels(cfg.radius * CELL);
      if (SHARDS[kind]) jobs.push(() => shards(kind, SHARDS[kind], R));
      else for (let n = 0; n < 8; n++) jobs.push(() => eroded(kind, R, n / 8 + 0.01));
    }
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

  const pixels = (r) => max(6, round(r * DPR));

  function setScale(s, dpr) {
    if (s === CELL && dpr === DPR) return;
    stopWarm();
    CELL = s; DPR = dpr || 1;
    dropAll();
    if (s > 0) warm();
  }

  function draw(ctx, kind, x, y, r, pose = {}) {
    const { t = 0, seed = 0, hurt = false, frozen = false } = pose;
    const bite = !!pose.biting && hasBite(kind);
    const [time, steps] = loopOf(kind, bite), R = pixels(r);
    // bob 是起伏到哪了：水母一缩一窜；翼体上升时连扇几下，下沉时张着翅膀滑
    const { bob, walked, climb = 0 } = pose;
    const phase = kind === 'jelly' && bob !== undefined ? frac(bob)
      : kind === 'bomber' && bob !== undefined ? frac(bob * 4 - 0.4 * cos(bob * TAU))
        : !bite && walked !== undefined && GAIT[kind] ? frac(walked / GAIT[kind] + seed * 3.7) : frac(t / time + seed * 3.7);
    let [img, n] = nearby(kind, bite, floor(phase * steps), R);
    let glare = false;
    if (hurt || frozen) {
      const base = img, key = `${frameKey(kind, bite, n, R)}|${frozen ? 'f' : 'h'}`;
      const tinted = peek(key) || afford(5, () => store(key, frozen ? freeze(base, R) : whiten(base)));
      if (tinted) img = tinted;
      glare = hurt && (frozen || !tinted); // 冻着挨打，或来不及做闪白图：叠一层加亮
    }
    const w = img.width / R * r, h = img.height / R * r;
    if (kind === 'jelly' || kind === 'bomber') {
      // 每只的倾角略有不同，还会缓慢飘移
      const sway = 0.09 * sin(t * 0.9 + seed * TAU) + (seed - 0.5) * 0.16;
      ctx.save();
      ctx.translate(x, y);
      // 往上窜时抬头、身子拉长，下沉时放平、摊开
      ctx.rotate(kind === 'jelly' ? sway + climb * 0.3 : sway * 0.6 + climb * 0.16);
      if (kind === 'jelly') ctx.scale(1 - climb * 0.05, 1 + climb * 0.07);
      put(ctx, img, -w / 2, -h / 2, w, h, glare);
      ctx.restore();
    } else put(ctx, img, x - w / 2, y - h / 2, w, h, glare);
  }
  function put(ctx, img, x, y, w, h, glare) {
    ctx.drawImage(img, x, y, w, h);
    if (!glare) return;
    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(img, x, y, w, h);
    ctx.globalCompositeOperation = 'source-over';
  }

  // ---------- 小贴图：光点、液滴、环 ----------
  function sprite(name, size, paint) {
    const S0 = max(8, ceil(size)), key = `fx|${name}|${S0}`;
    const hit = peek(key);
    if (hit) return hit;
    const c = makeCanvas(S0, S0), g = c.getContext('2d');
    g.setTransform(S0 / 2, 0, 0, S0 / 2, S0 / 2, S0 / 2);
    paint(g);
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
    const src = frame(kind, false, 0, R), w = src.width, h = src.height;
    const c = makeCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(src, 0, 0);
    const d = g.getImageData(0, 0, w, h).data;
    const seeds = Array.from({ length: count }, (_, i) => {
      const a = i * 2.4, q = sqrt((i + 0.4) / count);
      return [cos(a) * q * 1.35, sin(a) * q * 0.95 + 0.05];
    });
    const box = seeds.map(() => [w, h, 0, 0]), label = new Uint8Array(w * h).fill(255);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (d[(y * w + x) * 4 + 3] < 40) continue;
        const u = (x - w / 2) / R, v = (y - h / 2) / R, jag = (noiseSoft(u * 9 + 30, v * 9 + 30) - 0.5) * 0.5;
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
      list.push({ img, x: ((x0 + x1) / 2 - w / 2) / R, y: ((y0 + y1) / 2 - h / 2) / R });
    });
    pieces.set(key, list);
    return list;
  }
  const SHARDS = { ground: 11, brute: 13, warden: 14 }; // 碎成几块；没列出的种类用溶解
  const EMBER = { runner: [255, 200, 90], splitter: [190, 236, 255], spitter: [226, 250, 150], jelly: [255, 236, 200], bomber: [255, 190, 130] };
  function eroded(kind, R, k) {
    const n = clamp(floor(k * 8), 0, 7), key = `diss|${kind}|${R}|${n}`;
    return peek(key) || store(key, dissolve(frame(kind, false, 0, R), R, n / 8, EMBER[kind] || WHITE));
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
    const R = pixels(r), e = 1 - (1 - k) ** 2, scale = (r / R) * (1 - 0.25 * k);
    shards(kind, SHARDS[kind] || 8, R).forEach(({ img, x: ox, y: oy }, i) => {
      const v = speed * (0.7 + 0.6 * rand(seed, i)), far = hypot(ox, oy) + 0.25;
      const px = x + (ox + ox / far * v * e) * r, py = y + (oy + oy / far * v * 0.7 * e - up * (0.6 + 0.8 * rand(seed, i + 5)) * k + gravity * k * k) * r;
      blit(ctx, img, px, py, img.width * scale, img.height * scale, (1 - k) * 2.2, (rand(seed, i + 9) - 0.5) * spin * k);
    });
  }

  const DEATH = {
    // 甲壳崩裂，紫色体液溅地
    ground(ctx, x, y, r, k, seed, c) {
      flash(ctx, x, y, r * (1.2 + k * 1.4), 0.9 - k * 2.6, c);
      flyApart(ctx, 'ground', x, y, r, k, seed, { speed: 1.2, gravity: 1.9, spin: 3.2, up: 1.1 });
      splash(ctx, x, y, r, k, seed, mix(c, [255, 70, 190], 0.45), { count: 11, floorY: y + r });
    },
    // 身子一弓翻倒，化成橙色浆点
    runner(ctx, x, y, r, k, seed, c) {
      const R = pixels(r), w = HALF_W * 2 * r, h = HALF_H * 2 * r;
      const pop = sin(PI * min(1, k * 1.3)) * 0.8;
      blit(ctx, eroded('runner', R, k * 1.1), x + k * r * 0.6, y - pop * r, w * (1 - k * 0.45), h * (1 + k * 0.3), (1 - k) * 2, k * 3.6);
      splash(ctx, x, y + r * 0.3, r, k, seed, c, { count: 8, speed: 2.6, size: 0.36, floorY: y + r });
      flash(ctx, x, y, r * 1.1, 0.7 - k * 3, c);
    },
    // 两囊撕开，中间拉出黏丝，囊液喷涌
    splitter(ctx, x, y, r, k, seed, c) {
      const R = pixels(r), img = eroded('splitter', R, max(0, k * 1.5 - 0.5));
      const e = 1 - (1 - k) ** 2.4, gap = 0.75 * e, w = img.width, h = img.height;
      ctx.globalAlpha = clamp((1 - k) * 2);
      for (const s of [-1, 1]) {
        ctx.save();
        ctx.translate(x + s * gap * r, y + k * k * r * 0.35);
        ctx.rotate(s * 0.55 * e);
        ctx.scale(1 + 0.12 * e, 1 - 0.3 * e);
        const sx = s < 0 ? 0 : w / 2;
        ctx.drawImage(img, sx, 0, w / 2, h, s < 0 ? -HALF_W * r : 0, -HALF_H * r, HALF_W * r, HALF_H * 2 * r);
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
    spitter(ctx, x, y, r, k, seed, c) {
      const R = pixels(r), w = HALF_W * 2 * r, h = HALF_H * 2 * r;
      const j = clamp(k / 0.22), q = clamp((k - 0.18) / 0.82);
      if (k < 0.22) blit(ctx, frame('spitter', false, 9, R), x, y - 0.1 * r * j, w * (1 + 0.22 * j), h * (1 + 0.22 * j), 1);
      else blit(ctx, eroded('spitter', R, q * 1.3), x, y + r * 0.45 * q, w * 1.08, h * (1 - 0.45 * q), (1 - q) * 1.8);
      flash(ctx, x + 0.4 * r, y - 0.25 * r, r * (0.7 + 1.5 * k), k < 0.22 ? j : 1.1 - q * 2, c);
      if (q > 0) {
        blit(ctx, dropSprite(c, r * 2), x + 0.2 * r, y + 0.96 * r, r * 3.4 * sqrt(q), r * 0.6, (1 - q) * 1.5);
        splash(ctx, x + 0.3 * r, y - 0.2 * r, r, q, seed, c, { count: 16, speed: 2.4, up: 1.6, size: 0.4, floorY: y + r });
        for (let i = 0; i < 5; i++) ring(ctx, x + (rand(seed, i) - 0.4) * 1.8 * r, y + r * (0.9 - q * (0.3 + rand(seed, i + 5) * 0.7)), r * 0.08 * (1 + q), r * 0.08 * (1 + q), 1, css(mix(c, WHITE, 0.5)), (1 - q) * 0.9);
      }
    },
    // 缝里白光一闪，沉重的甲板掀飞
    brute(ctx, x, y, r, k, seed, c) {
      const fire = mix(c, [255, 180, 50], 0.5);
      flash(ctx, x, y, r * (1.5 + k), 1.2 - k * 2.8, fire);
      ring(ctx, x, y + r * 0.95, r * (0.5 + 2 * k), r * (0.08 + 0.26 * k), r * 0.12 * (1 - k) + 0.5, css(fire), (1 - k) * 0.8);
      flyApart(ctx, 'brute', x, y - r * 0.06 * sin(k * PI), r, k, seed, { speed: 1.1, gravity: 2.1, spin: 2.4, up: 1.3 });
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 14; i++) {
        const v = 0.6 + rand(seed, i), w = r * 0.3 * (1 - k);
        blit(ctx, glowDot(fire, r * 0.4), x + (rand(seed, i + 20) - 0.5) * 2.6 * r * (0.5 + k), y + r * (0.4 - v * 2 * k), w, w * 1.5, (1 - k) * 1.4);
      }
      ctx.globalCompositeOperation = 'source-over';
    },
    // 伞盖鼓起自爆：光环、向外甩的断触手
    jelly(ctx, x, y, r, k, seed, c) {
      const R = pixels(r), w = HALF_W * 2 * r, h = HALF_H * 2 * r, e = 1 - (1 - k) ** 3;
      flash(ctx, x, y, r * (1.1 + 1.3 * e), 1.3 - k * 2.6, mix(c, [255, 120, 120], 0.3));
      blit(ctx, eroded('jelly', R, k * 1.25), x, y, w * (1 + 0.55 * e), h * (1 + 0.4 * e), (1 - k) * 2);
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
    bomber(ctx, x, y, r, k, seed, c) {
      const R = pixels(r), w = HALF_W * 2 * r, h = HALF_H * 2 * r, amber = [255, 176, 70];
      blit(ctx, eroded('bomber', R, max(0, k * 1.3 - 0.25)), x + 0.3 * k * r, y + 1.9 * k * k * r, w * (1 - 0.35 * k), h * (1 - 0.15 * k), (1 - k) * 2.4, -2.1 * k * k - 0.3 * k);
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
    warden(ctx, x, y, r, k, seed, c) {
      const e = 1 - (1 - k) ** 3;
      flash(ctx, x, y - 0.3 * r, r * (1.3 + 1.2 * e), 1.1 - k * 2.6, c);
      ring(ctx, x, y - 0.3 * r, r * (0.5 + 1.7 * e), r * (0.45 + 1.4 * e), r * 0.14 * (1 - k) + 0.4, css(mix(c, WHITE, 0.4)), (1 - k) * 0.9);
      flyApart(ctx, 'warden', x, y, r, k, seed, { speed: 1, gravity: 1.2, spin: 2.6, up: 0.9 });
      splash(ctx, x, y - 0.2 * r, r, k, seed, c, { count: 10, speed: 1.8, up: 0.9, gravity: 1.8, size: 0.26, floorY: y + r });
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
    DEATH[known(kind)](ctx, x, y, r, max(0, k), seed, colorOf(kind), kind);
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
    const size = s * (kind === 'bomber' ? 0.86 : 0.8), n = floor(frac(t * 2.6) * SHOT_FRAMES);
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
  const filmSprite = (stage, size) => sprite(`film${stage}`, size, (g) => {
    const c = FILM, rose = [255, 120, 70], pale = mix(c, WHITE, 0.6), thin = [1, 0.85, 0.68, 0.55][stage];
    const edge = (k) => {
      g.beginPath();
      for (let i = 0; i <= 120; i++) {
        const a = i / 120 * TAU, q = k * (0.9 + 0.022 * sin(a * 3 + 1) + 0.016 * sin(a * 7));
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
    g.lineWidth = 0.018;
    for (let i = 0; i < 26; i++) {
      const a = i * 2.4, d = 0.5 + 0.36 * rand(21, i), s = 0.08 + 0.09 * rand(22, i);
      g.beginPath(); g.ellipse(cos(a) * d, sin(a) * d, s * 1.3, s * 0.8, a + PI / 2, 0, TAU);
      g.strokeStyle = css(pale, (0.12 + (d - 0.5) * 1.1) * thin); g.stroke();
    }
    // 斜着的反光带
    g.lineCap = 'round';
    for (const [R, w, a] of [[0.74, 0.1, 0.6], [0.6, 0.035, 0.45]]) {
      g.beginPath(); g.arc(0, 0, R, PI * 1.06, PI * 1.42);
      g.lineWidth = w; g.strokeStyle = css(WHITE, a * thin); g.stroke();
    }
    g.beginPath(); g.arc(0, 0, 0.76, PI * 0.1, PI * 0.36);
    g.lineWidth = 0.05; g.strokeStyle = css(pale, 0.4 * thin); g.stroke();
    g.restore();
    edge(1);
    g.lineWidth = 0.05; g.strokeStyle = css(mix(c, WHITE, 0.3), 0.95 * (0.5 + thin / 2)); g.stroke();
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
      hole(1.05); g.lineWidth = 0.07; g.strokeStyle = css(pale, 0.95); g.stroke();
      g.globalCompositeOperation = 'source-over';
    });
  });
  /** 敌人身上的护膜：琥珀色的薄膜泡，缓慢蠕动；ratio 是剩余比例，越低越稀薄、破洞越多 */
  function drawShield(ctx, x, y, r, ratio, t = 0, seed = 0) {
    if (ratio <= 0) return;
    const stage = ratio > 0.75 ? 0 : ratio > 0.5 ? 1 : ratio > 0.25 ? 2 : 3;
    const a = t * 1.9 + seed * TAU, sq = 0.035 * sin(a), w = r * 3.3 * (1 + sq), h = r * 2.9 * (1 - sq);
    ctx.save();
    ctx.translate(x, y - r * 0.04);
    ctx.rotate(0.07 * sin(a * 0.6 + 1));
    ctx.drawImage(filmSprite(stage, r * 3.3 * DPR), -w / 2, -h / 2, w, h);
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
    const beat = floor(t * 13 + seed * 17), n = beat % ZAPS, size = r * 2.9, flip = floor(rand(3.1, beat % 97) * 4);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(flip & 1 ? -1 : 1, flip & 2 ? -1 : 1);
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.7 + 0.3 * rand(7.7, beat % 89);
    ctx.drawImage(zapSprite(n, size * DPR), -size / 2, -size / 2, size, size);
    ctx.restore();
  }

  // ---------- 图鉴 ----------
  // [相位, 缩放, 水平偏移, 垂直偏移]：各自挑一个最好看的瞬间，按身形居中
  const PORTRAIT = {
    ground: [0.1, 0.275, 0.02, -0.12], runner: [0.1, 0.265, -0.12, -0.42], splitter: [0.2, 0.34, 0.08, 0], spitter: [0.25, 0.285, 0.12, 0.05],
    brute: [0.05, 0.315, 0, 0.16], jelly: [0.86, 0.29, -0.1, -0.1], bomber: [0.02, 0.3, -0.08, 0.1], warden: [0.1, 0.28, -0.04, 0.2], unknown: [0, 0.4, 0, 0],
  };
  function icon(canvas, kind) {
    const { width: w, height: h } = canvas, g = canvas.getContext('2d');
    const [p, k, ox, oy] = PORTRAIT[known(kind)], r = min(w, h) * k;
    g.clearRect(0, 0, w, h);
    const img = render(kind, p, false, max(6, r));
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, w / 2 - img.width / 2 + ox * r, h / 2 - img.height / 2 + oy * r);
  }

  if (isWorker) return { bake, setColors: (c) => Object.assign(PALETTE, c) };
  return { setScale, draw, drawDeath, drawShot, drawShield, drawStun, icon };
})(false);
if (typeof module !== 'undefined') module.exports = Foes;
