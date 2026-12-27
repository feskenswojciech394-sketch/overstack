// 一个反应不快的简单机器人：能合成就合成，否则凑对子，再不行就摊平。只用来估平衡和做冒烟测试。
// combo 是憋到几块才合：3 是有就合；4、5 会在不急的时候左右各摆两块、中间留空最后补。
// 够得近的（含维修）往前放，够得远的放后面。
module.exports = class Bot {
  constructor(game, { delay = 1.2, frontCol = 9, combo = 3 } = {}) {
    Object.assign(this, { game, delay, frontCol, combo, timer: 0 });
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
    const calm = this.combo > 3 && this.calm();
    if (p.merge && (!calm || p.tier.count >= this.combo)) return 100 + p.tier.count * 10 + col * 0.1;
    if (p.merge) return 6 + p.tier.count; // 不急：有地方憋就先憋，没地方再合
    const same = (c, r) => { const b = board.get(c, r); return b && !b.level && b.type === type; };
    let s = -p.row * 1.5 + col * (this.game.typeById[type].range > 5 ? 0.03 : 0.2);
    if (same(col, p.row - 1)) s += 6;
    for (const d of [-1, 1]) if (same(col + d, p.row)) s += 6;
    if (this.combo > 3) s += this.fiveSetup(type, col, p.row, same);
    const under = board.get(col, p.row - 1);
    if (under && !under.level && !same(col, p.row - 1)) s -= 2; // 压住别的灰块
    if (p.row >= 5) s -= 20;
    if (wave < 0 && this.game.queue.length < 3) s -= 1;
    return s;
  }

  /** 场上已有输出、敌人离墙还远、队列没堵死，才有工夫憋 */
  calm() {
    const g = this.game;
    return g.baseHp > g.cfg.base.hp * 0.4 && (g.phase !== 'wave' || (g.hasAttackers() && g.enemies.length < 8));
  }

  /** 放在这里之后，离「两块、空一格、两块」还差多少；空位那格不能先被填上 */
  fiveSetup(type, col, row, same) {
    const { board } = this.game;
    let best = 0;
    for (const mid of [col - 2, col - 1, col + 1, col + 2]) {
      if (mid < 2 || mid > this.frontCol || board.columnCount(mid) > row) continue;
      const sides = [mid - 2, mid - 1, mid + 1, mid + 2];
      const ok = sides.every((c) => c === col || same(c, row) || (board.columnCount(c) <= row && c <= this.frontCol + 1));
      if (ok) best = Math.max(best, 4 + 6 * sides.filter((c) => c !== col && same(c, row)).length);
    }
    return best;
  }
};
