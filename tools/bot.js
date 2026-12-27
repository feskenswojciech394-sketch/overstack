// 一个反应不快的简单机器人：能合成就合成，否则凑对子，再不行就摊平。只用来估平衡和做冒烟测试。
// combo 是憋到几块才合：3 是有就合；4、5 会在不急的时候左右各摆两块、中间留空最后补。
// 够得近的（含维修）往前放，够得远的放后面。
// style：'turtle' 是乌龟流，路障一有就堆、优先凑维修，场上有三个能打的就不再凑输出；'rush' 是墙成形了就提前开战。
module.exports = class Bot {
  constructor(game, { delay = 1.2, frontCol = 9, combo = 3, style = '' } = {}) {
    Object.assign(this, { game, delay, frontCol, combo, style, timer: 0, skillTimer: 0 });
  }

  update(dt) {
    const g = this.game;
    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = this.delay;
    this.skills();
    if (this.style === 'rush' && g.phase !== 'wave' && this.settled()) g.callWave();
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

  /** 冰冻、投弹、射线：人看准一次也要时间，所以两次技能之间至少隔两拍 */
  skills() {
    const g = this.game;
    this.skillTimer -= this.delay;
    if (this.skillTimer > 0 || !g.enemies.length) return;
    const foes = g.enemies.filter((e) => !e.dead && e.x < g.board.cols);
    const weight = (e) => e.hp + e.shield;
    const best = (reach) => foes.map((o) => {
      const hit = foes.filter((e) => reach(o, e));
      return { o, n: hit.length, sum: hit.reduce((a, e) => a + weight(e), 0) };
    }).sort((a, b) => b.n - a.n || b.sum - a.sum)[0];
    const big = (e) => e.boss || e.latched || ['tripod', 'floater'].includes(e.kind) || (e.kind === 'popper' && e.charge > 0);
    const { bomb, ray } = g.cfg.skills;
    let used = false;
    if (ray && g.skillOpen('ray') && !g.cooldowns.ray && foes.length > 5) {
      const b = best((o, e) => Math.abs(e.x - o.x) <= ray.width / 2);
      if (b && (b.n > 3 || b.o.boss)) used = g.ray(b.o.x);
    }
    if (!used && bomb && g.skillOpen('bomb') && !g.cooldowns.bomb) {
      const b = best((o, e) => Math.hypot(e.x - o.x, e.y - o.y) <= bomb.radius);
      const target = b && b.n > 2 ? b.o : foes.find(big) || (b && b.n > 1 && b.o);
      if (target) used = g.bomb(target.x, target.y);
    }
    if (!used && foes.length > 7) used = g.freeze();
    if (used) this.skillTimer = this.delay * 2;
  }

  /** 墙和火力都有了，可以提前开战 */
  settled() {
    const g = this.game;
    return g.activeCount() >= 2 + g.wave * 0.7 && g.baseHp > g.cfg.base.hp * 0.5 && g.board.isBlocked(this.frontCol - 1);
  }

  /** 最前面没有结实的路障时，在墙前补一块 */
  wall() {
    const { board, barriers, cfg } = this.game;
    let front = board.cols - 1;
    while (front >= 0 && !board.isBlocked(front)) front--;
    if (front < 4 && barriers < cfg.skills.barrier.max) return false; // 墙还没成形，先攒着
    const lead = board.get(front, 0);
    if (lead && lead.type === 'barrier' && lead.hp > lead.maxHp * 0.4) {
      // 前面还结实：攒满了才往上摞，免得白白浪费；乌龟流有一块摞一块
      if (this.style !== 'turtle' && barriers < cfg.skills.barrier.max) return false;
      const cols = [front, front - 1, front + 1].filter((c) => c > 3 && c <= this.frontCol + 2 && board.columnCount(c) < 4);
      return !!cols.length && this.game.place('barrier', cols[0]);
    }
    return this.game.place('barrier', Math.min(front + 1, this.frontCol + 2));
  }

  score(type, col) {
    const { board, wave } = this.game;
    const p = board.preview(col, type);
    if (!p) return null;
    if (this.style === 'turtle' && p.merge && type !== 'repair' && this.guns() > 2) return -40; // 输出够三个就行，再来的当墙用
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
    if (this.style === 'turtle' && type === 'repair') s += 5;
    return s;
  }

  /** 场上有几个激活的输出 */
  guns() {
    const g = this.game;
    return g._blocks().filter((b) => b.level && g._isAttack(b.type)).length;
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
