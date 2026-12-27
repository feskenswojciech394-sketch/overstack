// 一个反应不快的简单机器人：能合成就合成，否则凑对子，再不行就摊平。只用来估平衡和做冒烟测试。
module.exports = class Bot {
  constructor(game, { delay = 1.2, frontCol = 9 } = {}) {
    Object.assign(this, { game, delay, frontCol, timer: 0 });
  }

  update(dt) {
    const g = this.game;
    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = this.delay;
    if (g.enemies.length > 7) g.freeze();
    if (g.barriers && this.wall()) return;
    let best = null;
    for (const item of g.queue) {
      for (let col = 1; col <= this.frontCol; col++) {
        const score = this.score(item.type, col);
        if (score !== null && (!best || score > best.score)) best = { id: item.id, col, score };
      }
    }
    if (best) g.place(best.id, best.col);
  }

  /** 最前面没有结实的路障时，在墙前补一块 */
  wall() {
    const { board, barriers, cfg } = this.game;
    let front = board.cols - 1;
    while (front >= 0 && !board.isBlocked(front)) front--;
    if (front < 4 && barriers < cfg.skills.barrier.max) return false; // 墙还没成形，先攒着
    const lead = board.get(front, 0);
    if (lead && lead.type === 'barrier' && lead.hp > lead.maxHp * 0.4) return false;
    return this.game.place('barrier', Math.min(front + 1, this.frontCol + 2));
  }

  score(type, col) {
    const { board, wave } = this.game;
    const p = board.preview(col, type);
    if (!p) return null;
    if (p.merge) return 100 + col * 0.1;
    const same = (c, r) => { const b = board.get(c, r); return b && !b.level && b.type === type; };
    let s = -p.row * 1.5 + col * 0.1;
    if (same(col, p.row - 1)) s += 6;
    for (const d of [-1, 1]) if (same(col + d, p.row)) s += 6;
    const under = board.get(col, p.row - 1);
    if (under && !under.level && !same(col, p.row - 1)) s -= 2; // 压住别的灰块
    if (p.row >= 5) s -= 20;
    if (wave < 0 && this.game.queue.length < 3) s -= 1;
    return s;
  }
};
