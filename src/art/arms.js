/*
 * 武器放出去的东西：弹丸、地雷、飞锯、燃烧的火苗。只负责画，不碰游戏状态。
 * 坐标是屏幕坐标，s 是一格边长；t 是秒，用来做动画。
 */
var Arms = (() => {
  const TAU = Math.PI * 2;
  const STEEL = '#2a3340';
  const EDGE = '#c9d6df';

  function line(ctx, x0, y0, x1, y1, w, color, a) {
    ctx.globalAlpha = a;
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }
  function shape(ctx, pts, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.fill();
  }

  // 弹尾有多长、多粗：[长, 宽, 透明度]。长矛又长又直，机枪是短促的曳光，火球拖一团
  const TAILS = {
    lance: [[2.6, 0.05, 0.4], [1.5, 0.1, 0.55], [0.8, 0.05, 1]],
    guard: [[0.6, 0.07, 0.8]],
    burn: [[0.8, 0.24, 0.3], [0.45, 0.16, 0.6]],
    any: [[0.9, 0.08, 0.35], [0.5, 0.13, 0.6]],
  };

  return {
    /** 弹丸。(dx, dy) 是飞行方向，屏幕坐标 */
    shot(ctx, attack, x, y, dx, dy, s, color) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.globalCompositeOperation = 'lighter';
      for (const [len, w, a] of TAILS[attack] || TAILS.any) line(ctx, x - dx * len * s, y - dy * len * s, x, y, w * s, color, a);
      if (attack === 'lance') {
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        const at = (f, n) => [x + (dx * f - dy * n) * s, y + (dy * f + dx * n) * s];
        shape(ctx, [at(0.26, 0), at(-0.06, 0.12), at(0, 0), at(-0.06, -0.12)], '#ffffff');
      }
      ctx.restore();
    },

    /** 地雷：k 是抛射进度 0..1，落地后为 1。落地的贴着地面，灯一闪一闪 */
    mine(ctx, x, y, s, color, t, k) {
      ctx.save();
      ctx.translate(x, y);
      if (k < 1) ctx.rotate(k * 7);
      const r = s * 0.2;
      shape(ctx, [[-r, 0], [-r * 0.62, -r * 0.8], [r * 0.62, -r * 0.8], [r, 0]], '#0b1016');
      shape(ctx, [[-r * 0.86, -r * 0.08], [-r * 0.55, -r * 0.7], [r * 0.55, -r * 0.7], [r * 0.86, -r * 0.08]], STEEL);
      shape(ctx, [[-r * 0.55, -r * 0.7], [r * 0.55, -r * 0.7], [r * 0.62, -r * 0.55], [-r * 0.62, -r * 0.55]], EDGE);
      const on = 0.5 + 0.5 * Math.sin(t * 7);
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.45 + 0.55 * on;
      ctx.beginPath(); ctx.arc(0, -r * 0.36, r * 0.24, 0, TAU); ctx.fill();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.3 * on;
      ctx.beginPath(); ctx.arc(0, -r * 0.36, r * 0.6, 0, TAU); ctx.fill();
      ctx.restore();
    },

    /** 飞锯：带齿的圆盘，追敌人时转得快 */
    drone(ctx, x, y, s, color, t, busy) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(t * (busy ? 26 : 7));
      const r = s * 0.21;
      const teeth = Array.from({ length: 16 }, (_, i) => {
        const a = (i / 16) * TAU + (i % 2 ? 0.16 : 0);
        const d = i % 2 ? r * 0.72 : r;
        return [Math.cos(a) * d, Math.sin(a) * d];
      });
      shape(ctx, teeth.map(([px, py]) => [px * 1.16, py * 1.16]), '#06090d');
      shape(ctx, teeth, EDGE);
      ctx.fillStyle = STEEL;
      ctx.beginPath(); ctx.arc(0, 0, r * 0.62, 0, TAU); ctx.fill();
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.arc(0, 0, r * 0.32, 0, TAU); ctx.fill();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = busy ? 0.35 : 0.18;
      ctx.beginPath(); ctx.arc(0, 0, r * 1.5, 0, TAU); ctx.fill();
      ctx.restore();
    },

    /** 身上着火：r 是敌人半径 */
    fire(ctx, x, y, r, t, seed, left) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const fade = Math.min(1, left * 2);
      for (let i = 0; i < 4; i++) {
        const beat = 0.65 + 0.35 * Math.sin(t * (11 + i * 2.3) + seed * 40 + i * 2);
        const px = x + (i - 1.5) * r * 0.5;
        const h = r * (0.9 + (i % 3 === 0 ? 0 : 0.5)) * beat;
        const w = r * 0.26;
        const lean = Math.sin(t * 6 + i) * r * 0.16;
        for (const [k, c, a] of [[1, '#ff5a1a', 0.55], [0.55, '#ffd070', 0.8]]) {
          ctx.globalAlpha = a * fade;
          ctx.fillStyle = c;
          ctx.beginPath();
          ctx.moveTo(px - w * k, y - r * 0.2);
          ctx.quadraticCurveTo(px - w * k, y - r * 0.2 - h * k * 0.6, px + lean * k, y - r * 0.2 - h * k);
          ctx.quadraticCurveTo(px + w * k, y - r * 0.2 - h * k * 0.6, px + w * k, y - r * 0.2);
          ctx.fill();
        }
      }
      ctx.restore();
    },
  };
})();
