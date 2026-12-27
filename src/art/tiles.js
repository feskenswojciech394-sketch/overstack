/*
 * 方块贴图。只负责画，不碰游戏状态。
 * 识别靠三层：外壳轮廓、大面积专属颜色、占块面约六成的图形标识。
 * 坐标单位都是格，方块中心是原点，光从左上来。
 */
var Tiles = (() => {
  const TAU = Math.PI * 2;
  const PAD = 1.7;                       // 贴图边长（格），多出来的留给发光
  const INK = '#05080d';
  const LIGHT = [-0.56, -0.83];

  // ---------- 颜色 ----------

  const rgb = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const mix = (a, b, k) => {
    const p = rgb(a);
    const q = rgb(b);
    return `#${p.map((v, i) => Math.round(v + (q[i] - v) * k).toString(16).padStart(2, '0')).join('')}`;
  };
  const alpha = (c, a) => `rgba(${rgb(c).join(',')},${a})`;
  /** d 为 -1..1：背光到受光 */
  const lit = (c, d) => (d > 0 ? mix(c, '#ffffff', Math.min(1, d * 0.6)) : mix(c, '#03060b', Math.min(1, -d * 0.72)));

  function seeded(n) {
    let a = (n * 7919 + 13) >>> 0;
    return () => {
      a = (Math.imul(a, 1664525) + 1013904223) >>> 0;
      return a / 4294967296;
    };
  }

  function offscreen(size) {
    const c = document.createElement('canvas');
    c.width = c.height = Math.max(1, Math.ceil(size));
    return c;
  }

  // ---------- 多边形 ----------

  function ngon(n, r, { x = 0, y = 0, start = -Math.PI / 2, inner = 0 } = {}) {
    const steps = inner ? n * 2 : n;
    return Array.from({ length: steps }, (_, i) => {
      const a = start + (i / steps) * TAU;
      const rr = inner && i % 2 ? r * inner : r;
      return [x + Math.cos(a) * rr, y + Math.sin(a) * rr];
    });
  }
  const box = (x0, y0, x1, y1, c = 0) => (c
    ? [[x0 + c, y0], [x1 - c, y0], [x1, y0 + c], [x1, y1 - c], [x1 - c, y1], [x0 + c, y1], [x0, y1 - c], [x0, y0 + c]]
    : [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
  const flipX = (pts) => pts.map(([x, y]) => [-x, y]).reverse();
  const turn = (pts, a) => pts.map(([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]);
  const move = (pts, dx, dy) => pts.map(([x, y]) => [x + dx, y + dy]);

  /** 每条边的外法线（点按画布顺时针排列） */
  const normals = (pts) => pts.map(([x, y], i) => {
    const [x2, y2] = pts[(i + 1) % pts.length];
    const l = Math.hypot(x2 - x, y2 - y) || 1;
    return [(y2 - y) / l, (x - x2) / l];
  });

  /** 向内收 d；d 为负则向外扩 */
  function inset(pts, d) {
    const n = normals(pts);
    return pts.map(([x, y], i) => {
      const a = n[(i + pts.length - 1) % pts.length];
      const b = n[i];
      const k = d / Math.max(0.2, 1 + a[0] * b[0] + a[1] * b[1]);
      return [x - (a[0] + b[0]) * k, y - (a[1] + b[1]) * k];
    });
  }

  function trace(ctx, ...polys) {
    ctx.beginPath();
    for (const pts of polys) {
      pts.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](x, y));
      ctx.closePath();
    }
  }
  function fill(ctx, pts, style) {
    ctx.fillStyle = style;
    trace(ctx, pts);
    ctx.fill();
  }
  function outline(ctx, pts, style, width) {
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    trace(ctx, pts);
    ctx.stroke();
  }
  function lines(ctx, segs, style, width) {
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.beginPath();
    for (const s of segs) s.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](x, y));
    ctx.stroke();
  }

  /** 左上亮、右下暗的渐变，按多边形外框铺 */
  function sheen(ctx, pts, c, k) {
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs);
    const x1 = Math.max(...xs);
    const g = ctx.createLinearGradient(x0 + (x1 - x0) * 0.2, Math.min(...ys), x0 + (x1 - x0) * 0.8, Math.max(...ys));
    g.addColorStop(0, lit(c, k));
    g.addColorStop(0.45, c);
    g.addColorStop(1, lit(c, -k * 1.3));
    return g;
  }

  /** 抛光金属：亮带、暗带、底部反光，避免看起来像塑料 */
  function metal(ctx, pts, c) {
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const g = ctx.createLinearGradient(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
    for (const [at, d] of [[0, 0.5], [0.28, 0.1], [0.46, -0.3], [0.5, 0.25], [0.72, -0.25], [1, -0.6]]) g.addColorStop(at, lit(c, d));
    return g;
  }

  /** 带斜面的凸起板；sunk 为真时变成凹槽。返回内缘 */
  function plate(ctx, pts, w, color, { edge = color, k = 0.35, power = 0.95, sunk = false, face } = {}) {
    const inner = inset(pts, w);
    ctx.lineJoin = 'round';
    normals(pts).forEach((n, i) => {
      const j = (i + 1) % pts.length;
      const d = (n[0] * LIGHT[0] + n[1] * LIGHT[1]) * (sunk ? -1 : 1);
      const c = lit(edge, d * power);
      trace(ctx, [pts[i], pts[j], inner[j], inner[i]]);
      ctx.fillStyle = ctx.strokeStyle = c;
      ctx.lineWidth = 0.006;
      ctx.fill();
      ctx.stroke();
    });
    fill(ctx, inner, face || sheen(ctx, inner, color, k));
    return inner;
  }

  function rivet(ctx, x, y, r, c) {
    ctx.fillStyle = alpha(INK, 0.75);
    ctx.beginPath(); ctx.arc(x + r * 0.2, y + r * 0.25, r * 1.35, 0, TAU); ctx.fill();
    ctx.fillStyle = lit(c, -0.35);
    ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
    ctx.fillStyle = lit(c, 0.6);
    ctx.beginPath(); ctx.arc(x - r * 0.2, y - r * 0.25, r * 0.6, 0, TAU); ctx.fill();
  }

  // ---------- 图形标识 ----------

  function emblem(shape, r, y = 0) {
    switch (shape) {
      case 'triangle': return [[0, y - r * 1.12], [r * 1.16, y + r * 0.88], [-r * 1.16, y + r * 0.88]];
      case 'circle': return ngon(48, r * 0.98, { y });
      case 'diamond': return ngon(4, r * 1.2, { y });
      case 'cross': {
        const a = r * 0.4;
        const b = r * 1.05;
        return move([[-a, -b], [a, -b], [a, -a], [b, -a], [b, a], [a, a], [a, b], [-a, b], [-a, a], [-b, a], [-b, -a], [-a, -a]], 0, y);
      }
      case 'square': return box(-r * 0.86, y - r * 0.86, r * 0.86, y + r * 0.86);
      case 'pentagon': return ngon(5, r * 1.08, { y: y + r * 0.06 });
      case 'hexagon': return ngon(6, r * 1.06, { y, start: 0 });
      case 'star': return ngon(5, r * 1.24, { y: y + r * 0.08, inner: 0.46 });
      case 'ring': return ngon(48, r * 1.04, { y });
      case 'hourglass': return move([[-r * 0.92, -r], [r * 0.92, -r], [r * 0.16, 0], [r * 0.92, r], [-r * 0.92, r], [-r * 0.16, 0]], 0, y);
      default: return ngon(8, r, { y });
    }
  }

  // ---------- 各种类的外壳 ----------

  /*
   * body   外壳轮廓
   * under  画在外壳下面的升级部件，填在外壳缺角里，让剪影随等级变
   * detail 外壳表面的细节
   */
  const SHELL = {
    // 棱镜炮塔：收尖的塔身，升级长出刀锋
    triangle: {
      body: [[-0.12, -0.47], [0.12, -0.47], [0.47, -0.02], [0.47, 0.47], [-0.47, 0.47], [-0.47, -0.02]],
      em: { r: 0.285, y: 0 },
      under(ctx, m) {
        const blade = m.level > 2 ? [[-0.48, -0.52], [-0.2, -0.3], [-0.4, 0.02], [-0.48, 0.02]] : [[-0.47, -0.42], [-0.26, -0.24], [-0.4, 0.02], [-0.47, 0.02]];
        for (const p of [blade, flipX(blade)]) m.part(p, 0.035);
        if (m.level > 3) for (const p of [[[-0.21, -0.56], [-0.1, -0.44], [-0.24, -0.3]]]) { m.part(p, 0.02); m.part(flipX(p), 0.02); }
      },
      detail(ctx, m) {
        // 右半背光，像棱镜的两个切面
        fill(ctx, [[0, -0.47], [0.12, -0.47], [0.47, -0.02], [0.47, 0.47], [0.3, 0.47]], alpha(INK, 0.22));
        m.seams([[[-0.12, -0.45], [-0.45, 0.14]], [[0.12, -0.45], [0.45, 0.14]]]);
        m.vents(-0.42, 0.2, 0.09, 3);
        m.vents(0.33, 0.2, 0.09, 3);
        m.lamp(box(-0.065, -0.435, 0.065, -0.385));
      },
    },
    // 线圈：整块是圆的，外圈一匝匝绕组
    circle: {
      body: ngon(48, 0.475),
      em: { r: 0.275, y: 0 },
      under(ctx, m) {
        const o = m.level > 2 ? 0.5 : 0.465;
        const clamp = [[-o, -o + 0.07], [-o + 0.07, -o], [-0.17, -o], [-0.17, -0.2], [-0.2, -0.17], [-o, -0.17]];
        for (let i = 0; i < 4; i++) m.part(turn(clamp, (i * TAU) / 4), 0.035);
      },
      detail(ctx, m) {
        const n = 16;
        for (let i = 0; i < n; i++) {
          const a = ((i + 0.5) / n) * TAU;
          const p = turn([[-0.052, -0.448], [0.052, -0.448], [0.038, -0.345], [-0.038, -0.345]], a);
          fill(ctx, inset(p, -0.012), alpha(INK, 0.8));
          const d = -(Math.sin(a) * LIGHT[0] * -1 + Math.cos(a) * LIGHT[1]);
          const c = i % 4 === 1 ? mix(m.coil, '#0b1016', 0.62) : m.coil;
          fill(ctx, p, lit(c, d * 0.6));
          fill(ctx, turn([[-0.046, -0.415], [0.046, -0.415], [0.043, -0.388], [-0.043, -0.388]], a), lit(c, d * 0.6 + 0.4));
        }
      },
    },
    // 斜切发射井：左下、右上两个大切角，升级露出弹头
    diamond: {
      body: [[-0.47, -0.47], [0.04, -0.47], [0.47, -0.04], [0.47, 0.47], [-0.04, 0.47], [-0.47, 0.04]],
      em: { r: 0.285, y: 0 },
      under(ctx, m) {
        const L = m.level > 2 ? 0.66 : 0.59;
        const head = [[0, -L], [0.075, -L + 0.12], [0.075, -0.28], [-0.075, -0.28], [-0.075, -L + 0.12]];
        const xs = m.level > 2 ? [-0.17, 0, 0.17] : [-0.1, 0.1];
        for (const x of xs) {
          const at = (p) => turn(move(p, x, x ? 0.08 : 0), TAU / 8);
          m.part(at(head), 0.028);
          fill(ctx, at([[-0.075, -L + 0.15], [0.075, -L + 0.15], [0.075, -L + 0.19], [-0.075, -L + 0.19]]), INK);
          fill(ctx, at([[-0.028, -L + 0.045], [0, -L], [0.028, -L + 0.045]]), m.light);
        }
        // 左下角的尾焰口
        for (const x of [-0.12, 0.12]) {
          const nozzle = [[x - 0.08, 0.3], [x + 0.08, 0.3], [x + 0.1, L - 0.1], [x - 0.1, L - 0.1]];
          m.part(turn(nozzle, TAU / 8), 0.028);
          fill(ctx, turn([[x - 0.075, L - 0.155], [x + 0.075, L - 0.155], [x + 0.08, L - 0.115], [x - 0.08, L - 0.115]], TAU / 8), m.light);
        }
      },
      detail(ctx, m) {
        m.seams([[[-0.47, -0.2], [-0.2, -0.47]], [[0.47, 0.2], [0.2, 0.47]]]);
        // 沿切角的警示斜条
        for (const s of [1, -1]) {
          for (let i = 0; i < 4; i++) {
            const p = turn([[-0.21 + i * 0.115, -0.335], [-0.155 + i * 0.115, -0.335], [-0.125 + i * 0.115, -0.285], [-0.18 + i * 0.115, -0.285]], TAU / 8 + (s < 0 ? Math.PI : 0));
            fill(ctx, p, m.on ? alpha(m.light, 0.75) : alpha('#c3ccd4', 0.3));
          }
        }
        m.rivets([[-0.36, -0.36], [0.37, 0.27]]);
      },
    },
    // 装甲闸门：最满最厚的方块，四角大包角
    cross: {
      body: box(-0.485, -0.485, 0.485, 0.485, 0.045),
      bevel: 0.075,
      em: { r: 0.29, y: 0 },
      under(ctx, m) {
        const o = m.level > 2 ? 0.545 : 0.515;
        const lug = box(-0.2, -o, 0.2, -0.4, 0.03);
        for (let i = 0; i < 4; i++) m.part(turn(lug, (i * TAU) / 4), 0.025);
      },
      detail(ctx, m) {
        m.seams([[[-0.41, 0], [-0.3, 0]], [[0.3, 0], [0.41, 0]], [[0, -0.41], [0, -0.32]]]);
        const w = m.level > 2 ? 0.27 : 0.235;
        const o = 0.485;
        const corner = [[-o, -o + 0.045], [-o + 0.045, -o], [-o + w, -o], [-o + w, -o + 0.13], [-o + 0.13, -o + w], [-o, -o + w]];
        for (let i = 0; i < 4; i++) {
          const p = turn(corner, (i * TAU) / 4);
          m.drop(() => fill(ctx, inset(p, -0.006), INK));
          plate(ctx, p, 0.022, m.trim, { face: metal(ctx, p, m.trim) });
          const [x, y] = turn([[-0.385, -0.385]], (i * TAU) / 4)[0];
          rivet(ctx, x, y, 0.032, lit(m.trim, -0.2));
        }
      },
    },

    // ---- 占位种类 ----
    square: {
      body: [[-0.34, -0.47], [0.34, -0.47], [0.34, -0.34], [0.47, -0.34], [0.47, 0.34], [0.34, 0.34], [0.34, 0.47], [-0.34, 0.47], [-0.34, 0.34], [-0.47, 0.34], [-0.47, -0.34], [-0.34, -0.34]],
      em: { r: 0.285, y: 0 },
      under(ctx, m) { for (let i = 0; i < 4; i++) m.part(turn(box(-0.48, -0.48, -0.36, -0.36), (i * TAU) / 4), 0.025); },
      detail(ctx, m) { m.rivets([[-0.4, -0.27], [0.4, -0.27], [-0.4, 0.27], [0.4, 0.27]]); },
    },
    pentagon: {
      body: [[-0.47, -0.47], [0.47, -0.47], [0.47, -0.1], [0.26, 0.47], [-0.26, 0.47], [-0.47, -0.1]],
      em: { r: 0.275, y: -0.02 },
      under(ctx, m) { const p = [[-0.47, 0.02], [-0.3, 0.3], [-0.3, 0.47], [-0.47, 0.47]]; m.part(p.reverse(), 0.03); m.part(flipX(p), 0.03); },
      detail(ctx, m) { m.seams([[[-0.45, -0.1], [-0.33, -0.1]], [[0.33, -0.1], [0.45, -0.1]]]); m.rivets([[-0.4, -0.4], [0.4, -0.4]]); },
    },
    hexagon: {
      body: [[-0.27, -0.47], [0.27, -0.47], [0.485, 0], [0.27, 0.47], [-0.27, 0.47], [-0.485, 0]],
      em: { r: 0.275, y: 0 },
      under(ctx, m) { for (const s of [0, 1, 2, 3]) { const p = [[-0.47, -0.46], [-0.33, -0.46], [-0.33, -0.3], [-0.47, -0.12]]; const q = s & 1 ? flipX(p) : p; m.part(s & 2 ? q.map(([x, y]) => [x, -y]).reverse() : q, 0.028); } },
      detail(ctx, m) { m.seams([[[-0.46, 0], [-0.34, 0]], [[0.34, 0], [0.46, 0]]]); m.rivets([[-0.24, -0.4], [0.24, -0.4]]); },
    },
    star: {
      body: [[-0.47, -0.47], [-0.2, -0.47], [0, -0.36], [0.2, -0.47], [0.47, -0.47], [0.47, -0.2], [0.36, 0], [0.47, 0.2], [0.47, 0.47], [-0.47, 0.47], [-0.47, 0.2], [-0.36, 0], [-0.47, -0.2]],
      em: { r: 0.265, y: 0 },
      under(ctx, m) { m.part([[0, -0.52], [0.14, -0.34], [-0.14, -0.34]], 0.025); for (const a of [-1, 1]) m.part(turn([[0, -0.52], [0.14, -0.3], [-0.14, -0.3]], (a * TAU) / 4), 0.025); },
      detail(ctx, m) { m.rivets([[-0.38, -0.38], [0.38, -0.38], [-0.39, 0.3], [0.39, 0.3]]); },
    },
    ring: {
      body: ngon(8, 0.51, { start: TAU / 16 }),
      em: { r: 0.275, y: 0 },
      under(ctx, m) { for (let i = 0; i < 4; i++) m.part(turn([[-0.47, -0.47], [-0.27, -0.47], [-0.47, -0.27]], (i * TAU) / 4), 0.025); },
      detail(ctx, m) { for (let i = 0; i < 8; i++) m.seams([turn([[0, -0.45], [0, -0.35]], ((i + 0.5) * TAU) / 8)]); },
    },
    hourglass: {
      body: [[-0.47, -0.47], [0.47, -0.47], [0.47, -0.27], [0.3, 0], [0.47, 0.27], [0.47, 0.47], [-0.47, 0.47], [-0.47, 0.27], [-0.3, 0], [-0.47, -0.27]],
      em: { r: 0.28, y: -0.01 },
      under(ctx, m) { const p = [[-0.47, -0.17], [-0.36, 0], [-0.47, 0.17]]; m.part(p.reverse(), 0.02); m.part(flipX(p), 0.02); },
      detail(ctx, m) { m.rivets([[-0.4, -0.39], [0.4, -0.39]]); },
    },
  };

  // ---------- 组装 ----------

  function draw(ctx, type, level, px) {
    const { color } = type;
    const on = level > 0;
    const shell = SHELL[type.shape] || SHELL.square;
    const light = mix(color, '#ffffff', 0.62);
    const deep = mix(color, '#070b12', 0.72);

    // 0 级是断电的石墨灰；通电后外壳整片换成专属色；2 级起陶瓷白镶边，3 级起换金
    const skin = on ? mix(color, '#0b1119', [0, 0.44, 0.38, 0.32, 0.26, 0.2][level]) : '#454d57';
    const trim = ['#5d6671', mix(color, '#1a2230', 0.3), '#b9c4cc', '#d79c42', '#ecb958', '#f6e3b4'][level];

    const m = {
      level, on, light, trim,
      coil: on ? (level > 1 ? mix(trim, color, 0.3) : mix(color, '#2a1c08', 0.22)) : '#6d7681',
      part(pts, w) {
        drop(() => fill(ctx, inset(pts, -0.007), INK));
        plate(ctx, pts, w * 0.7, trim, { face: metal(ctx, pts, trim) });
      },
      seams(segs) {
        lines(ctx, segs.map((s) => s.map(([x, y]) => [x + 0.009, y + 0.011])), alpha('#ffffff', 0.2), 0.012);
        lines(ctx, segs, on ? light : alpha(INK, 0.85), on ? 0.02 : 0.017);
      },
      vents(x, y, w, n) {
        for (let i = 0; i < n; i++) {
          fill(ctx, box(x, y + i * 0.06, x + w, y + i * 0.06 + 0.03), INK);
          if (on) fill(ctx, box(x + 0.01, y + i * 0.06 + 0.008, x + w - 0.01, y + i * 0.06 + 0.024), color);
        }
      },
      rivets(list) { for (const [x, y] of list) rivet(ctx, x, y, 0.024, on ? trim : '#7d8894'); },
      lamp(p) { fill(ctx, inset(p, -0.012), INK); fill(ctx, p, on ? light : mix(color, '#20262e', 0.35)); },
    };

    const glow = (blur, a, paint) => {
      ctx.save();
      ctx.shadowColor = alpha(color, a);
      ctx.shadowBlur = px * blur;
      paint();
      ctx.restore();
    };

    const drop = (paint) => {
      ctx.save();
      ctx.shadowColor = 'rgba(0,2,6,.9)';
      ctx.shadowBlur = px * 0.05;
      ctx.shadowOffsetX = px * 0.014;
      ctx.shadowOffsetY = px * 0.022;
      paint();
      ctx.restore();
    };
    m.drop = drop;

    // 外圈光
    if (on) glow(0.1 + level * 0.035, 0.75 + level * 0.05, () => { fill(ctx, shell.body, color); if (level > 2) fill(ctx, shell.body, color); });

    // 底座：垫在缺角后面，堆起来不会漏空
    fill(ctx, box(-0.485, -0.485, 0.485, 0.485, 0.05), INK);
    plate(ctx, box(-0.465, -0.465, 0.465, 0.465, 0.05), 0.02, on ? mix(deep, '#0c1119', 0.45) : '#181d24', { k: 0.15, power: 0.4 });
    if (level > 1) shell.under(ctx, m);

    // 外壳
    drop(() => fill(ctx, inset(shell.body, -0.01), INK));
    const rim = level > 1 ? trim : on ? mix(color, '#0b1119', 0.12) : '#5d6671';
    const face = plate(ctx, shell.body, shell.bevel || 0.05, skin, { edge: rim });
    ctx.save();
    trace(ctx, face);
    ctx.clip();
    brushed(ctx, type.id);
    const wash = ctx.createRadialGradient(-0.32, -0.4, 0.05, -0.1, -0.1, 0.85);
    wash.addColorStop(0, 'rgba(255,255,255,.15)');
    wash.addColorStop(0.4, 'rgba(255,255,255,0)');
    wash.addColorStop(1, 'rgba(0,3,9,.6)');
    ctx.fillStyle = wash;
    ctx.fillRect(-0.5, -0.5, 1, 1);
    ctx.restore();
    outline(ctx, face, alpha(INK, 0.55), 0.012);
    shell.detail(ctx, m);

    // 标识的凹槽
    const { r, y } = shell.em;
    const em = emblem(type.shape, r, y);
    const well = inset(em, -0.05);
    fill(ctx, inset(well, -0.012), alpha(INK, 0.9));
    plate(ctx, well, 0.035, on ? mix(deep, INK, 0.35) : '#12161c', { sunk: true, power: 0.6, k: 0.1 });

    // 标识本体
    if (on) {
      glow(0.13, 1, () => fill(ctx, em, color));
      const g = ctx.createLinearGradient(-r * 0.6, y - r, r * 0.6, y + r);
      g.addColorStop(0, mix(color, '#ffffff', 0.42 + level * 0.03));
      g.addColorStop(0.5, mix(color, '#ffffff', 0.04 + level * 0.02));
      g.addColorStop(1, color);
      plate(ctx, em, 0.035, color, { face: g, power: 0.8 });
    } else {
      plate(ctx, em, 0.035, mix(color, '#141a21', 0.27), { power: 0.6, k: 0.3 });
    }
    if (!on && type.shape === 'ring') plate(ctx, ngon(40, r * 0.5, { y }), 0.03, '#12161c', { sunk: true, edge: mix(color, INK, 0.4) });

    // 透光的玻璃感：中间热、左上一道反光；等级越高热芯越大越白
    if (on) {
      const inner = inset(em, 0.035);
      ctx.save();
      trace(ctx, inner);
      ctx.clip();
      const heat = [0, 0.5, 0.7, 0.85, 0.95, 1.05][level] * r;
      const hot = ctx.createRadialGradient(0, y, 0, 0, y, heat);
      hot.addColorStop(0, alpha('#ffffff', [0, 0.45, 0.95, 1, 1, 1][level]));
      hot.addColorStop(0.45, alpha(mix(color, '#ffffff', 0.7), [0, 0.2, 0.6, 0.85, 0.95, 1][level]));
      hot.addColorStop(1, alpha(color, 0));
      ctx.fillStyle = hot;
      ctx.fillRect(-0.5, -0.5, 1, 1);
      fill(ctx, [[-0.5, -0.5], [0.16, -0.5], [-0.34, 0.5], [-0.5, 0.5]], 'rgba(255,255,255,.14)');
      ctx.restore();
      if (level > 1) outline(ctx, inner, alpha(light, 0.9), 0.012);
      if (type.shape === 'ring') plate(ctx, ngon(40, r * 0.5, { y }), 0.03, INK, { sunk: true, edge: mix(color, INK, 0.4) });
      // 4 级起凹槽外再套一圈能量环，5 级两圈
      if (level > 3) {
        ctx.save();
        trace(ctx, face);
        ctx.clip();
        for (let i = 4; i <= level; i++) glow(0.08, 1, () => outline(ctx, inset(well, -0.012 - (i - 4) * 0.036), light, 0.018));
        ctx.restore();
      }
    }

    if (on) pips(ctx, level, color, px);
  }

  /** 金属拉丝和细划痕，小尺寸下几乎看不见，放大后有质感 */
  function brushed(ctx, id) {
    const rnd = seeded([...id].reduce((n, ch) => n * 31 + ch.charCodeAt(0), 7) % 9973);
    ctx.lineWidth = 0.006;
    for (let i = 0; i < 46; i++) {
      const x = rnd() - 0.6;
      const yy = rnd() - 0.5;
      ctx.strokeStyle = i % 3 ? `rgba(255,255,255,${0.03 + rnd() * 0.05})` : `rgba(0,0,0,${0.06 + rnd() * 0.12})`;
      ctx.beginPath(); ctx.moveTo(x, yy); ctx.lineTo(x + 0.05 + rnd() * 0.25, yy); ctx.stroke();
    }
  }

  /** 底边的等级灯：亮几盏就是几级 */
  function pips(ctx, level, color, px) {
    const w = 0.105;
    const step = 0.16;
    const total = (level - 1) * step + w;
    const y0 = 0.375;
    const bar = [[-total / 2 - 0.05, y0 - 0.035], [total / 2 + 0.05, y0 - 0.035], [total / 2 + 0.085, 0.49], [-total / 2 - 0.085, 0.49]];
    fill(ctx, bar, INK);
    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = px * 0.05;
    for (let i = 0; i < level; i++) fill(ctx, box(-total / 2 + i * step, y0, -total / 2 + i * step + w, y0 + 0.08), '#ffffff');
    ctx.restore();
  }

  // ---------- 缓存和对外接口 ----------

  let cache = new Map();
  const cached = (key, build) => {
    if (!cache.has(key)) cache.set(key, build());
    return cache.get(key);
  };

  function typeOf(id) {
    return CONFIG.blocks.find((b) => b.id === id) || { id: String(id), shape: 'square', color: '#9aa7b4' };
  }

  function render(typeId, level, px) {
    const c = offscreen(px * PAD);
    const ctx = c.getContext('2d');
    ctx.translate(c.width / 2, c.height / 2);
    ctx.scale(px, px);
    draw(ctx, typeOf(typeId), Math.max(0, Math.min(5, level | 0)), px);
    return c;
  }

  const make = (typeId, level, px) => cached(`${typeId}|${level}|${px}`, () => render(typeId, level, px));

  // ---------- 损伤 ----------

  const VARIANTS = 5;
  const FRAMES = 4;

  function wreck(variant, stage, frame, px) {
    const c = offscreen(px);
    const ctx = c.getContext('2d');
    paintWreck(ctx, variant, stage, frame, px);
    // 等级灯那一条擦干净，受损了也要能数清等级
    ctx.globalCompositeOperation = 'destination-out';
    ctx.shadowColor = '#000';
    ctx.shadowBlur = px * 0.05;
    fill(ctx, box(-0.25, 0.375, 0.25, 0.5), '#000');
    return c;
  }

  function paintWreck(ctx, variant, stage, frame, px) {
    const rnd = seeded(variant * 17 + 5);
    ctx.scale(px, px);
    ctx.translate(0.5, 0.5);
    ctx.lineJoin = 'round';

    // 烟熏
    for (let i = 0; i < stage + 1; i++) {
      const a = rnd() * TAU;
      const sx = Math.cos(a) * 0.32;
      const sy = Math.sin(a) * 0.32;
      const soot = ctx.createRadialGradient(sx, sy, 0, sx, sy, 0.24);
      soot.addColorStop(0, `rgba(3,5,9,${stage > 1 ? 0.7 : 0.5})`);
      soot.addColorStop(1, 'rgba(3,5,9,0)');
      ctx.fillStyle = soot;
      ctx.beginPath(); ctx.arc(sx, sy, 0.24, 0, TAU); ctx.fill();
    }

    // 掉漆：露出底下的金属
    for (let i = 0; i < (stage > 1 ? 9 : 5); i++) {
      const a = rnd() * TAU;
      const d = 0.3 + rnd() * 0.08;
      const p = ngon(7, 0.022 + rnd() * 0.035, { x: Math.cos(a) * d, y: Math.sin(a) * d }).map(([x, y]) => [x + (rnd() - 0.5) * 0.05, y + (rnd() - 0.5) * 0.04]);
      fill(ctx, move(p, 0.005, 0.007), alpha('#ffffff', 0.28));
      fill(ctx, p, 'rgba(26,31,38,.92)');
    }

    // 裂纹：从边缘往里走，越走越细
    const cracks = [];
    const n = stage > 1 ? 4 : 3;
    const base = rnd() * TAU;
    for (let i = 0; i < n; i++) {
      let a = base + (i / n) * TAU + rnd() * 0.5;
      let x = Math.cos(a) * 0.46;
      let y = Math.sin(a) * 0.46;
      a += Math.PI;
      const pts = [[x, y]];
      const steps = stage > 1 ? 9 : 7;
      for (let k = 0; k < steps; k++) {
        a += (rnd() - 0.5) * 1.7;
        const len = 0.04 + rnd() * 0.055;
        x += Math.cos(a) * len;
        y += Math.sin(a) * len;
        pts.push([x, y]);
      }
      cracks.push({ pts, w: stage > 1 ? 0.036 : 0.026 });
      const [bx, by] = pts[3];
      const b = a + (rnd() > 0.5 ? 1.1 : -1.1);
      cracks.push({ pts: [[bx, by], [bx + Math.cos(b) * 0.09, by + Math.sin(b) * 0.09], [bx + Math.cos(b + 0.5) * 0.15, by + Math.sin(b + 0.5) * 0.15]], w: 0.018 });
    }
    const wedge = ({ pts, w }, grow) => {
      const L = [];
      const R = [];
      pts.forEach(([x, y], i) => {
        const [px0, py0] = pts[Math.max(0, i - 1)];
        const [px1, py1] = pts[Math.min(pts.length - 1, i + 1)];
        const l = Math.hypot(px1 - px0, py1 - py0) || 1;
        const h = (w * (1 - i / pts.length) + 0.006) / 2 + grow;
        L.push([x - ((py1 - py0) / l) * h, y + ((px1 - px0) / l) * h]);
        R.unshift([x + ((py1 - py0) / l) * h, y - ((px1 - px0) / l) * h]);
      });
      return [...L, ...R];
    };
    for (const k of cracks) fill(ctx, move(wedge(k, 0.002), 0.007, 0.01), alpha('#ffffff', 0.32));
    for (const k of cracks) fill(ctx, wedge(k, 0.003), INK);
    if (stage < 2) return;

    // 大裂口：边上崩掉一块，里面烧着
    const ha = [-2.4, -0.6, 2.75, -1.1, 0.35][variant]; // 避开底边的等级灯
    const hx = Math.cos(ha) * 0.34;
    const hy = Math.sin(ha) * 0.34;
    const hole = ngon(15, 0.13, { x: hx, y: hy }).map(([x, y], i) => { const k = 0.72 + rnd() * 0.3 + (i % 3 ? 0 : 0.25); return [hx + (x - hx) * k, hy + (y - hy) * k]; });
    fill(ctx, move(hole, 0.009, 0.012), alpha('#ffffff', 0.45));
    fill(ctx, hole, INK);
    const heat = ctx.createRadialGradient(hx, hy, 0, hx, hy, 0.14);
    const power = [1, 0.55, 0.85, 0.4][frame];
    heat.addColorStop(0, `rgba(255,170,70,${power})`);
    heat.addColorStop(0.5, `rgba(230,80,20,${power * 0.6})`);
    heat.addColorStop(1, 'rgba(120,20,0,0)');
    fill(ctx, move(hole, 0.01, 0.014), heat);

    // 电火花，每帧走线不同
    if (frame === 3) return;
    const sp = seeded(variant * 31 + frame * 7 + 3);
    ctx.lineCap = 'round';
    for (let i = 0; i < 2; i++) {
      let a = sp() * TAU;
      let x = hx;
      let y = hy;
      const bolt = [[x, y]];
      for (let k = 0; k < 4; k++) {
        a += (sp() - 0.5) * 2;
        x += Math.cos(a) * 0.06;
        y += Math.sin(a) * 0.06;
        bolt.push([x, y]);
      }
      lines(ctx, [bolt], 'rgba(255,170,60,.45)', 0.05);
      lines(ctx, [bolt], '#fff3cf', 0.018);
    }
  }

  return {
    make,
    clear() { cache = new Map(); },

    /** (x, y) 是方块中心，s 是一格边长 */
    drawDamage(ctx, x, y, s, hpRatio, id = 0) {
      if (!(hpRatio < 0.66)) return;
      const stage = hpRatio < 0.33 ? 2 : 1;
      const v = Math.abs(id | 0) % VARIANTS;
      const frame = stage > 1 ? Math.floor(performance.now() / 110 + v * 1.7) % FRAMES : 0;
      const px = Math.max(1, Math.round(s * (ctx.getTransform().a || 1)));
      ctx.drawImage(cached(`d${v}|${stage}|${frame}|${px}`, () => wreck(v, stage, frame, px)), x - s / 2, y - s / 2, s, s);
    },

    icon(canvas, typeId, level = 0) {
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (!typeId) return;
      const size = Math.min(canvas.width, canvas.height);
      const tile = render(typeId, level, size / (level > 0 ? 1.16 : 1.01));
      ctx.drawImage(tile, (canvas.width - tile.width) / 2, (canvas.height - tile.height) / 2);
    },
  };
})();
