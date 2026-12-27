/*
 * 棋盘规则：下落、空中吸附、合成升级、塌落、连锁。
 * 不依赖画面、血量和敌人；游戏和测试用的是同一份代码。
 *
 * 坐标：col 从左往右 0 起，row 从下往上 0 起。
 * 方块：{ id, type, level }，level 0 是未激活。
 * 数据：stacks[col] 是已落定的方块，从底到顶连续存放，所以下标就是行号；
 *       falling 是还在空中的方块，带浮点高度 y（y = 行号时正好在那一行）；
 *       pending 是刚升级、原地没动的方块，稍后检查能不能继续升级。
 *
 * 规则细节：
 *  - 同种同级、上下左右相连满 3 个就合成，形状不限；斜着不算相连。
 *  - 一次连上的越多越划算，档位见 merges：3 个升 1 级，4 个升 1 级带护盾，5 个升 2 级。
 *    只消耗那一档的个数，多出来的留在原地。优先消耗离合成点最近的，同样近时先左右、后上下。
 *  - 玩家投下的方块触发：合成在它所在的那格；塌落触发：合成在三个里居中的那格
 *    （三格相连时，总有一格同时挨着另外两格）。
 *  - 升级不会超过 maxLevel：升两级会超时，退到下一档；到顶就不再合成。
 *  - 空中吸附对所有正在下落的方块生效，只和已落定的方块配对。合成后继续往下落。
 *  - 粘着黏液的方块（goo > 0，还剩几秒）不参与合成，黏液干了自动再检查一次。
 *  - 连锁数：直接触发的合成是 1；由那次合成引起的（塌落或接着升级）是 2，依此类推。
 */
var Board = (() => {
  const EPS = 1e-6;
  const SIDES = [[-1, 0], [1, 0], [0, -1], [0, 1]];

  const MERGES = [{ count: 3, up: 1 }, { count: 4, up: 1, shield: 1 }, { count: 5, up: 2 }];

  class Board {
    /** onEvent(e)：e.type 为 'merge' 或 'land' */
    constructor({ cols, rows, merges = MERGES, maxLevel = 3, dropSpeed = 13, collapseSpeed = 9, collapseDelay = 0, onEvent = () => {} }) {
      Object.assign(this, { cols, rows, maxLevel, dropSpeed, collapseSpeed, collapseDelay, onEvent });
      this.merges = [...merges].sort((a, b) => b.count - a.count);
      this.mergeCount = this.merges.at(-1).count; // 至少几个才合成
      this.stacks = Array.from({ length: cols }, () => []);
      this.falling = [];
      this.pending = [];
    }

    // ---------- 查询 ----------

    get(col, row) {
      return (this.stacks[col] && this.stacks[col][row]) || null;
    }

    /** 某列空中的方块，从低到高 */
    fallingIn(col) {
      if (!this.falling.length) return [];
      return this.falling.filter((f) => f.col === col).sort((a, b) => a.y - b.y);
    }

    columnCount(col) {
      return this.stacks[col].length + this.fallingIn(col).length;
    }

    canDrop(col) {
      return col >= 0 && col < this.cols && this.columnCount(col) < this.rows;
    }

    /** 这一列有方块，或者有正在塌下来的方块 */
    isBlocked(col) {
      if (!this.stacks[col]) return false;
      return this.stacks[col].length > 0 || this.falling.some((f) => f.col === col && f.kind === 'collapse');
    }

    isSettled() {
      return this.falling.length === 0 && this.pending.length === 0;
    }

    find(id) {
      for (let col = 0; col < this.cols; col++) {
        const row = this.stacks[col].findIndex((b) => b.id === id);
        if (row >= 0) return { col, row, block: this.stacks[col][row] };
      }
      return null;
    }

    forEach(fn) {
      this.stacks.forEach((s, col) => s.forEach((b, row) => fn(b, col, row)));
    }

    /** 预测把一个方块投到这一列会停在哪、会不会合成；会的话附上是哪一档（tier） */
    preview(col, type, level = 0, goo = 0) {
      if (!this.canDrop(col)) return null;
      const height = this.columnCount(col);
      if (goo > 0) return { col, row: height, merge: false, air: false, tier: null };
      for (let row = this.rows - 1; row > height; row--) {
        const group = this._group(col, row, type, level);
        if (group) return { col, row, merge: true, air: true, tier: this._tier(group.length, level) };
      }
      const group = this._group(col, height, type, level);
      return { col, row: height, merge: !!group, air: false, tier: group && this._tier(group.length, level) };
    }

    // ---------- 操作 ----------

    /** 从这一列上方投下一个方块。列满时返回 false */
    drop(col, block) {
      if (!this.canDrop(col)) return false;
      const above = this.fallingIn(col).pop();
      const y = Math.max(this.rows, above ? above.y + 1 : 0);
      this.falling.push({ block, col, y, kind: 'drop', chain: 0, hold: 0 });
      return true;
    }

    /** 拿走一个已落定的方块（被啃掉、被炸掉、被挪走），上方塌落 */
    remove(col, row) {
      return this.get(col, row) ? this._take(col, row, 0) : null;
    }

    update(dt) {
      this._dryGoo(dt);
      const landed = this._advance(dt);
      for (const l of landed) this.onEvent({ type: 'land', ...l });
      // 玩家投下的先结算，保证合成位置是「最后落下的那格」
      const tags = new Map(landed.map((l) => [l.block.id, l.chain]));
      for (const kind of ['drop', 'collapse']) {
        for (const l of landed) {
          const { level } = l.block;
          // 一次落定可能连上很多个，合成后剩下的再看一遍
          while (l.kind === kind && l.block.level === level && this._mergeAt(l.block, kind === 'drop', tags));
        }
      }
      this._updatePending(dt);
    }

    /** 一直推进到全部落定（测试用） */
    settle(dt = 1 / 60, limit = 5000) {
      while (!this.isSettled() && limit-- > 0) this.update(dt);
      return this;
    }

    // ---------- 内部 ----------

    /**
     * 假设 (col,row) 是一个 type/level 的方块，找出与它相连的同种同级已落定方块。
     * 按由近到远排列，自己在最前。不足 mergeCount 或已到最高级返回 null。
     */
    _group(col, row, type, level) {
      if (level >= this.maxLevel) return null;
      const cells = [{ col, row }];
      for (let i = 0; i < cells.length; i++) {
        for (const [dx, dy] of SIDES) {
          const c = cells[i].col + dx;
          const r = cells[i].row + dy;
          const b = this.get(c, r);
          if (!b || b.goo > 0 || b.type !== type || b.level !== level || cells.some((o) => o.col === c && o.row === r)) continue;
          cells.push({ col: c, row: r });
        }
      }
      return cells.length >= this.mergeCount ? cells : null;
    }

    /** 连上 n 个能用的最高一档 */
    _tier(n, level) {
      return this.merges.find((m) => m.count <= n && level + m.up <= this.maxLevel);
    }

    /** 相连的一组里最居中的一格：挨着的同伴最多，其次离中心最近 */
    _middle(cells) {
      const avg = (k) => cells.reduce((n, c) => n + c[k], 0) / cells.length;
      const cx = avg('col');
      const cy = avg('row');
      const dist = (a, b) => Math.abs(a.col - b.col) + Math.abs(a.row - b.row);
      const score = (c) => cells.filter((o) => dist(o, c) === 1).length * 100 - Math.hypot(c.col - cx, c.row - cy);
      const sorted = [...cells].sort((a, b) => a.col - b.col || a.row - b.row);
      return sorted.reduce((best, c) => (score(c) > score(best) + EPS ? c : best));
    }

    /** 黏液慢慢干；干了的方块排队检查能不能合成 */
    _dryGoo(dt) {
      const dry = (b) => {
        if (!(b.goo > 0)) return;
        b.goo -= dt;
        if (b.goo > 1e-9) return;
        b.goo = 0;
        this.pending.push({ block: b, chain: 0, hold: 0 });
      };
      this.forEach(dry);
      for (const f of this.falling) dry(f.block);
    }

    /** 推进所有空中方块，返回这一步落定的 */
    _advance(dt) {
      const landed = [];
      for (let col = 0; col < this.cols; col++) {
        let below = null; // 同列里下面那个还在空中的方块
        for (const f of this.fallingIn(col)) {
          const stack = this.stacks[col];
          const floor = Math.max(stack.length, below ? below.y + 1 : 0);
          let move = dt;
          if (f.hold > 0) {
            move = Math.max(0, dt - f.hold);
            f.hold = Math.max(0, f.hold - dt);
          }
          const speed = f.kind === 'drop' ? this.dropSpeed : this.collapseSpeed;
          const target = Math.max(floor, f.y - speed * move);

          if (f.hold <= 0 && !(f.block.goo > 0) && this._snapInAir(f, target)) {
            below = f;
            continue;
          }
          f.y = target;
          if (f.y <= stack.length + EPS) {
            this.falling.splice(this.falling.indexOf(f), 1);
            stack.push(f.block);
            landed.push({ block: f.block, col, row: stack.length - 1, kind: f.kind, chain: f.chain });
          } else {
            below = f;
          }
        }
      }
      return landed;
    }

    /** 检查这一步经过的每一行；列顶那一行交给落定结算 */
    _snapInAir(f, target) {
      const height = this.stacks[f.col].length;
      // 刚在空中升过级的，先在原来那一行再看一次
      let row = Math.ceil(f.y - EPS) - (f.upgraded ? 0 : 1);
      f.upgraded = false;
      for (; row >= target - EPS && row > height; row--) {
        if (row >= this.rows) continue;
        const group = this._group(f.col, row, f.block.type, f.block.level);
        if (!group) continue;
        Object.assign(f, { y: row, kind: 'collapse', chain: f.chain + 1, hold: this.collapseDelay, upgraded: true });
        this._merge(f.block, f.col, row, group, f.chain, true);
        return true;
      }
      return false;
    }

    /** 检查一个已落定的方块能否合成。inPlace 为真时合成在它自己那格，否则取居中的那格 */
    _mergeAt(block, inPlace, tags) {
      const at = this.find(block.id);
      const group = at && !(block.goo > 0) && this._group(at.col, at.row, block.type, block.level);
      if (!group) return false;
      const keep = inPlace ? at : this._middle(group);
      const reach = this._group(keep.col, keep.row, block.type, block.level);
      const cells = reach.slice(0, this._tier(reach.length, block.level).count);
      const chain = 1 + Math.max(...cells.map((c) => tags.get(this.get(c.col, c.row).id) || 0));
      const upgraded = this.get(keep.col, keep.row);
      this._merge(upgraded, keep.col, keep.row, reach, chain, false);
      // 原地没动的不会再触发落定，单独排队检查下一级；会往下掉的等落定时检查
      if (this.find(upgraded.id)) this.pending.push({ block: upgraded, chain, hold: this.collapseDelay });
      return true;
    }

    _updatePending(dt) {
      const due = this.pending.filter((p) => (p.hold -= dt) <= 0);
      this.pending = this.pending.filter((p) => p.hold > 0);
      for (const { block, chain } of due) this._mergeAt(block, true, new Map([[block.id, chain]]));
    }

    _merge(keep, col, row, group, chain, air) {
      const from = keep.level;
      const tier = this._tier(group.length, from);
      const used = group.slice(0, tier.count).filter((c) => c.col !== col || c.row !== row);
      keep.level += tier.up;
      // 同一列从上往下拿，行号才不会错位
      const eaten = [...used].sort((a, b) => b.row - a.row).map((c) => this._take(c.col, c.row, chain));
      this.onEvent({ type: 'merge', block: keep, col, row, from, level: keep.level, tier, consumed: used, eaten, chain, air });
    }

    _take(col, row, chain) {
      const [block] = this.stacks[col].splice(row, 1);
      this.stacks[col].splice(row).forEach((b, i) => {
        this.falling.push({ block: b, col, y: row + 1 + i, kind: 'collapse', chain, hold: this.collapseDelay });
      });
      return block;
    }
  }

  return Board;
})();
if (typeof module !== 'undefined') module.exports = Board;
