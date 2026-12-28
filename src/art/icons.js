/*
 * 技能图标：每个技能一幅小插画，有底景、有主体、有光。只负责画，不碰游戏状态。
 * 坐标单位 = 图标边长的 1/100，光从左上来。底下 24 格留给按钮上的名字，主体画在上面。
 */
var Icons = (() => {
  const TAU = Math.PI * 2;
  const INK = '#080a18';

  const linear = (g, x0, y0, x1, y1, stops) => {
    const f = g.createLinearGradient(x0, y0, x1, y1);
    stops.forEach((c, i) => (Array.isArray(c) ? f.addColorStop(...c) : f.addColorStop(i / (stops.length - 1), c)));
    return f;
  };
  const radial = (g, x, y, r, stops) => {
    const f = g.createRadialGradient(x, y, 0, x, y, r);
    stops.forEach((c, i) => (Array.isArray(c) ? f.addColorStop(...c) : f.addColorStop(i / (stops.length - 1), c)));
    return f;
  };
  const poly = (g, pts) => { g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); };
  const fill = (g, pts, color) => { poly(g, pts); g.fillStyle = color; g.fill(); };
  /** 主体的外描边：先描一圈深色，小尺寸下也能从底景里跳出来 */
  const outline = (g, w = 5) => { g.lineWidth = w; g.lineJoin = 'round'; g.strokeStyle = INK; g.stroke(); };
  const glow = (g, x, y, r, color, a = 1) => {
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.globalAlpha = a;
    g.fillStyle = radial(g, x, y, r, [color, `${color}66`, `${color}00`]);
    g.fillRect(x - r, y - r, r * 2, r * 2);
    g.restore();
  };
  const spark = (g, x, y, r, color = '#ffffff') => {
    fill(g, [[x, y - r], [x + r * 0.2, y - r * 0.2], [x + r, y], [x + r * 0.2, y + r * 0.2], [x, y + r], [x - r * 0.2, y + r * 0.2], [x - r, y], [x - r * 0.2, y - r * 0.2]], color);
  };
  /** 正前方看过去的方块：顶面、正面、槽和发光的芯 */
  const cube = (g, x, y, r, { shell, dark, core }) => {
    const c = r * 0.28;
    const body = [[x - r + c, y - r], [x + r - c, y - r], [x + r, y - r + c], [x + r, y + r - c], [x + r - c, y + r], [x - r + c, y + r], [x - r, y + r - c], [x - r, y - r + c]];
    poly(g, body); outline(g, 6);
    fill(g, body, linear(g, x - r, y - r, x + r, y + r, ['#ffffff', shell, dark]));
    const q = r * 0.62;
    fill(g, [[x - q, y - q], [x + q, y - q], [x + q, y + q], [x - q, y + q]], linear(g, x, y - q, x, y + q, ['#0a1020', '#1b2540']));
    glow(g, x, y, q * 1.1, core, 0.55);
    fill(g, [[x, y - q * 0.72], [x + q * 0.72, y], [x, y + q * 0.72], [x - q * 0.72, y]], radial(g, x, y, q * 0.8, ['#ffffff', [0.5, core], core]));
  };

  const paint = {
    // 吊爪把一块提到新位置，原处留着虚影
    move(g) {
      g.fillStyle = linear(g, 0, 0, 60, 100, ['#25c9a4', '#0f7f86', '#0b2c52']); g.fillRect(0, 0, 100, 100);
      glow(g, 62, 30, 58, '#8fffd8', 0.7);
      g.fillStyle = 'rgba(3,20,40,.32)';
      for (let i = 0; i < 4; i++) g.fillRect(4 + i * 25, 0, 2, 100);
      g.save(); // 虚影
      g.setLineDash([7, 5]); g.lineWidth = 3.5; g.strokeStyle = '#d6fff2';
      g.fillStyle = 'rgba(4,24,44,.45)'; g.fillRect(8, 45, 27, 27); g.strokeRect(8, 45, 27, 27);
      g.restore();
      // 吊索和爪子
      g.fillStyle = INK; g.fillRect(59, 0, 12, 16);
      g.fillStyle = linear(g, 61, 0, 69, 0, ['#f2f7ff', '#7c8bb0']); g.fillRect(61.5, 0, 7, 16);
      cube(g, 65, 50, 19, { shell: '#ffc24a', dark: '#a4501c', core: '#ff9a1f' });
      const hub = [[50, 11], [80, 11], [85, 22], [76, 28], [54, 28], [45, 22]];
      const claw = (s) => [[65 + s * 12, 21], [65 + s * 27, 27], [65 + s * 31, 48], [65 + s * 20, 62], [65 + s * 16, 57], [65 + s * 23, 46], [65 + s * 20, 33], [65 + s * 10, 28]];
      for (const s of [-1, 1]) { poly(g, claw(s)); outline(g); fill(g, claw(s), linear(g, 65 - 30, 20, 65 + 30, 60, ['#ffffff', '#b6c4e2', '#56648c'])); }
      poly(g, hub); outline(g);
      fill(g, hub, linear(g, 0, 11, 0, 28, ['#ffffff', '#93a3c8', '#4a5880']));
      g.fillStyle = '#25e0ff'; g.fillRect(58, 17, 14, 4);
      // 从虚影到新位置的弧线箭头
      g.lineCap = 'round'; g.lineWidth = 9; g.strokeStyle = INK; g.beginPath(); g.moveTo(17, 36); g.quadraticCurveTo(19, 17, 34, 15); g.stroke();
      g.lineWidth = 4.5; g.strokeStyle = '#ffffff'; g.stroke();
      const tip = [[31, 5], [45, 15], [32, 25]]; poly(g, tip); outline(g); fill(g, tip, '#ffffff');
    },

    // 一整朵切面冰晶，六根冰棱从中心长出来
    freeze(g) {
      g.fillStyle = radial(g, 50, 40, 78, ['#7fe6ff', '#1f8ff2', '#1a3cb4', '#141a5c']); g.fillRect(0, 0, 100, 100);
      g.strokeStyle = 'rgba(225,250,255,.4)'; g.lineWidth = 1.6; // 四角的霜花
      for (const [x, y, sx, sy] of [[0, 0, 1, 1], [100, 0, -1, 1], [0, 100, 1, -1], [100, 100, -1, -1]]) {
        for (let i = 0; i < 4; i++) { const a = 0.25 + i * 0.36; const l = 24 - (i % 2) * 8; g.beginPath(); g.moveTo(x, y); g.lineTo(x + sx * Math.cos(a) * l, y + sy * Math.sin(a) * l); g.stroke(); }
      }
      glow(g, 50, 40, 46, '#c9f6ff', 0.75);
      const arm = (r, w) => [[0, -4], [w, -r * 0.42], [w * 0.55, -r * 0.78], [0, -r], [-w * 0.55, -r * 0.78], [-w, -r * 0.42]];
      const twig = (s) => [[0, -17], [s * 13, -27], [s * 15, -33], [s * 9, -31], [0, -23]];
      const each = (f) => { for (let i = 0; i < 6; i++) { g.save(); g.translate(50, 40); g.rotate((i * TAU) / 6); f(i); g.restore(); } };
      each(() => { for (const s of [-1, 1]) { poly(g, twig(s)); outline(g, 6); } poly(g, arm(36, 7)); outline(g, 6); });
      each(() => { for (const s of [-1, 1]) fill(g, twig(s), s < 0 ? '#f4feff' : '#8fdcff'); });
      each(() => {
        fill(g, arm(36, 7), '#ffffff');
        fill(g, [[0, -4], [7, -15.1], [3.85, -28], [0, -36]], '#7fd2ff'); // 背光的一半
      });
      fill(g, Array.from({ length: 6 }, (_, i) => [50 + Math.sin((i * TAU) / 6 + TAU / 12) * 9, 40 + Math.cos((i * TAU) / 6 + TAU / 12) * 9]), radial(g, 48, 37, 11, ['#ffffff', '#bff0ff', '#4fb4ff']));
      spark(g, 82, 15, 8); spark(g, 16, 61, 6); spark(g, 87, 62, 4);
    },

    // 带着火尾砸下来的弹舱，底下已经亮起来
    bomb(g) {
      g.fillStyle = linear(g, 0, 0, 0, 100, ['#3a0f3c', '#a3222e', '#ff7a1f', '#ffd35a']); g.fillRect(0, 0, 100, 100);
      glow(g, 50, 92, 62, '#fff0a0', 0.9);
      g.fillStyle = 'rgba(60,8,24,.55)'; // 翻起来的烟
      for (const [x, y, r] of [[2, 84, 17], [18, 96, 16], [98, 82, 18], [84, 95, 16], [6, 66, 9], [95, 63, 9]]) { g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); }
      g.save();
      g.translate(49, 42); g.rotate(0.42); g.scale(1.22, 1.22);
      // 火尾
      fill(g, [[-15, -8], [-19, -34], [-9, -26], [-7, -56], [2, -30], [9, -60], [12, -28], [20, -38], [15, -8]], linear(g, 0, -58, 0, -6, ['#ff5a2a00', '#ff7a2a', '#ffd35a']));
      fill(g, [[-9, -8], [-8, -26], [0, -40], [7, -27], [9, -8]], linear(g, 0, -40, 0, -8, ['#fff3b000', '#fffbe0']));
      const r = 23;
      const nut = Array.from({ length: 8 }, (_, i) => [Math.cos((i + 0.5) * TAU / 8) * r, 6 + Math.sin((i + 0.5) * TAU / 8) * r]);
      poly(g, nut); outline(g, 6);
      fill(g, nut, linear(g, -r, -14, r, 26, ['#ffffff', '#8b98c4', '#343b66', '#171a38']));
      g.save(); poly(g, nut); g.clip(); // 警示带
      g.fillStyle = INK; g.fillRect(-r, -7, r * 2, 8);
      g.fillStyle = '#ffc62e';
      for (let i = -3; i < 4; i++) fill(g, [[i * 10, -7], [i * 10 + 5, -7], [i * 10 + 1, 1], [i * 10 - 4, 1]], '#ffc62e');
      g.restore();
      // 弹芯
      g.beginPath(); g.arc(0, 12, 11, 0, TAU); g.fillStyle = INK; g.fill();
      glow(g, 0, 12, 22, '#ff5a2a', 1);
      g.beginPath(); g.arc(0, 12, 7.5, 0, TAU); g.fillStyle = radial(g, -2, 10, 9, ['#ffffff', '#ffe27a', '#ff5a1f']); g.fill();
      g.restore();
      spark(g, 86, 20, 6, '#ffe9a0'); spark(g, 14, 38, 5, '#ffe9a0');
    },

    // 轨道上照下来的光柱
    ray(g) {
      g.fillStyle = linear(g, 0, 0, 0, 100, ['#1a0d4a', '#5a1fa8', '#d63fae', '#ff9fc0']); g.fillRect(0, 0, 100, 100);
      g.fillStyle = 'rgba(255,255,255,.7)';
      for (const [x, y, r] of [[12, 12, 1.5], [24, 28, 1], [83, 30, 1.6], [90, 10, 1], [15, 46, 1.2], [76, 48, 1]]) { g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); }
      g.save();
      g.globalCompositeOperation = 'lighter';
      fill(g, [[37, 14], [63, 14], [76, 74], [24, 74]], linear(g, 24, 0, 76, 0, ['#3fc8ff00', '#3fc8ffcc', '#3fc8ff00']));
      g.restore();
      const beam = [[43, 16], [57, 16], [61, 72], [39, 72]];
      fill(g, beam, linear(g, 38, 0, 62, 0, ['#49cfff', '#ffffff', '#ffffff', '#49cfff']));
      // 落点：一圈圈推开的光
      g.save(); g.globalCompositeOperation = 'lighter';
      for (const [rx, a, w] of [[43, 0.5, 2.5], [31, 0.85, 3.5]]) { g.globalAlpha = a; g.strokeStyle = '#a6f0ff'; g.lineWidth = w; g.beginPath(); g.ellipse(50, 72, rx, rx * 0.26, 0, 0, TAU); g.stroke(); }
      g.restore();
      glow(g, 50, 71, 30, '#9beaff', 1);
      for (const [x, y] of [[29, 58], [71, 56], [22, 66], [79, 65]]) spark(g, x, y, 4.5, '#e8fbff');
      // 上面的发射器
      for (const s of [-1, 1]) { const wing = [[50 + s * 17, 8], [50 + s * 40, 4], [50 + s * 40, 17], [50 + s * 17, 15]]; poly(g, wing); outline(g); fill(g, wing, linear(g, 50, 4, 50 + s * 40, 17, ['#9adcff', '#3265d8'])); }
      const dish = [[33, 3], [67, 3], [62, 18], [56, 22], [44, 22], [38, 18]];
      poly(g, dish); outline(g);
      fill(g, dish, linear(g, 33, 3, 60, 22, ['#ffffff', '#aebbdc', '#4d5a86']));
      g.fillStyle = '#e8fbff'; g.fillRect(44, 17, 12, 5);
    },

    // 路障的底景：烧红的工地和警示条，主体由方块贴图叠上去
    barrier(g) {
      g.fillStyle = linear(g, 0, 0, 40, 100, ['#ffcf66', '#e27a24', '#6b2614']); g.fillRect(0, 0, 100, 100);
      g.fillStyle = 'rgba(70,20,8,.34)';
      for (let i = -2; i < 6; i++) fill(g, [[i * 26, 0], [i * 26 + 13, 0], [i * 26 - 27, 80], [i * 26 - 40, 80]], 'rgba(90,26,8,.36)');
      glow(g, 46, 38, 46, '#fff0b0', 0.55);
    },

    // 暂存：打开的储物格
    stash(g) {
      g.fillStyle = linear(g, 0, 0, 0, 100, ['#5c74ff', '#3a3cc4', '#1b1652']); g.fillRect(0, 0, 100, 100);
      const box = [[18, 34], [82, 34], [76, 74], [24, 74]];
      poly(g, box); outline(g); fill(g, box, linear(g, 18, 34, 82, 74, ['#dfe6ff', '#7f8fd0', '#39428a']));
      fill(g, [[27, 41], [73, 41], [69, 60], [31, 60]], linear(g, 0, 41, 0, 60, ['#0a0d28', '#2a3a9a']));
      glow(g, 50, 46, 30, '#7fe0ff', 0.8);
      const arrow = [[43, 6], [57, 6], [57, 30], [68, 30], [50, 52], [32, 30], [43, 30]];
      poly(g, arrow); outline(g); fill(g, arrow, linear(g, 0, 6, 0, 52, ['#ffffff', '#9be6ff']));
    },
  };

  /** 画满整张画布，上沿一道高光。label：底下要压名字的话，把那里压暗 */
  function skill(canvas, name, label = false) {
    const g = canvas.getContext('2d');
    const k = canvas.width / 100;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.setTransform(k, 0, 0, k, 0, 0);
    paint[name](g);
    if (name === 'barrier') {
      const rock = document.createElement('canvas');
      rock.width = rock.height = Math.round(canvas.width * 0.78);
      Tiles.icon(rock, 'barrier', 1);
      g.drawImage(rock, 9, 0, 78, 78);
    }
    if (label) { g.fillStyle = linear(g, 0, 62, 0, 100, [[0, '#080a1800'], [0.34, '#080a18a0'], [1, '#080a18e0']]); g.fillRect(0, 62, 100, 38); }
    g.fillStyle = linear(g, 0, 0, 0, 16, ['#ffffff38', '#ffffff00']); g.fillRect(0, 0, 100, 16);
    return canvas;
  }

  return { skill, names: Object.keys(paint) };
})();
