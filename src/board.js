/*
 * 棋盘规则：下落、空中吸附、合成、塌落、连锁。
 * 不依赖画面、血量和敌人；游戏和测试用的是同一份代码。
 *
 * 坐标：col 从左往右 0 起，row 从下往上 0 起。
 * 数据：stacks[col] 是已落定的方块，从底到顶连续存放，所以下标就是行号；
 *       falling 是还在空中的方块，带浮点高度 y（y = 行号时正好在那一行）。
 *
 * 规则细节：
 *  - 只消耗正好 3 个。连成 4 或 5 个时，多出来的留在原地。
 *  - 横竖同时成立时先算横向。
 *  - 玩家投下的方块触发：合成在它所在的那格；塌落触发：合成在三个的中间那格。
 *  - 空中吸附只对玩家投下的方块生效，只和已落定的方块配对。合成后继续往下落。
 *  - 连锁数：直接触发的合成是 1；由那次合成引起的塌落再合成是 2，依此类推。
 */
var Board = (() => {
  const EPS = 1e-6;

  class Board {
    /** onEvent(e)：e.type 为 'merge' 或 'land' */
    constructor({ cols, rows, mergeCount = 3, dropSpeed = 13, collapseSpeed = 9, collapseDelay = 0, onEvent = () => {} }) {
      Object.assign(this, { cols, rows, mergeCount, dropSpeed, collapseSpeed, collapseDelay, onEvent });
      this.stacks = Array.from({ length: cols }, () => []);
      this.falling = [];
    }

    // ---------- 查询 ----------

    get(col, row) {
      return (this.stacks[col] && this.stacks[col][row]) || null;
    }

    /** 某列空中的方块，从低到高 */
    fallingIn(col) {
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
      return this.falling.length === 0;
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

    /** 预测把一个灰块投到这一列会停在哪、会不会合成 */
    preview(col, type) {
      if (!this.canDrop(col)) return null;
      const height = this.columnCount(col);
      for (let row = this.rows - 1; row > height; row--) {
        if (this._run(col, row, type, 1, 0)) return { col, row, merge: true, air: true };
      }
      const merge = !!(this._run(col, height, type, 1, 0) || this._run(col, height, type, 0, 1));
      return { col, row: height, merge, air: false };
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
      const landed = this._advance(dt);
      if (!landed.length) return;
      for (const l of landed) this.onEvent({ type: 'land', ...l });
      // 玩家投下的先结算，保证合成位置是「最后落下的那格」
      const tags = new Map(landed.map((l) => [l.block.id, l.chain]));
      for (const kind of ['drop', 'collapse']) {
        for (const l of landed) if (l.kind === kind) this._checkLanded(l, tags);
      }
    }

    /** 一直推进到全部落定（测试用） */
    settle(dt = 1 / 60, limit = 5000) {
      while (!this.isSettled() && limit-- > 0) this.update(dt);
      return this;
    }

    // ---------- 内部 ----------

    _isGray(col, row, type) {
      const b = this.get(col, row);
      return !!b && !b.active && b.type === type;
    }

    /** 假设 (col,row) 是一个 type 灰块，沿 (dx,dy) 能连多长。不足 mergeCount 返回 null */
    _run(col, row, type, dx, dy) {
      let back = 0;
      let fwd = 0;
      while (this._isGray(col - dx * (back + 1), row - dy * (back + 1), type)) back++;
      while (this._isGray(col + dx * (fwd + 1), row + dy * (fwd + 1), type)) fwd++;
      return back + fwd + 1 >= this.mergeCount ? { dx, dy, back, fwd } : null;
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

          if (f.kind === 'drop' && !f.block.active && this._snapInAir(f, target)) {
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
      for (let row = Math.ceil(f.y - EPS) - 1; row >= target - EPS && row > height; row--) {
        if (row >= this.rows) continue;
        const run = this._run(f.col, row, f.block.type, 1, 0);
        if (!run) continue;
        f.y = row;
        f.kind = 'collapse';
        f.chain = 1;
        f.hold = this.collapseDelay;
        this._merge(f.block, f.col, row, this._pick(run, f.col, row, 'self'), 1, true);
        return true;
      }
      return false;
    }

    _checkLanded({ block, col, kind }, tags) {
      const row = this.stacks[col].indexOf(block);
      if (row < 0 || block.active) return; // 已经被同一步里的其它合成用掉
      const run = this._run(col, row, block.type, 1, 0) || this._run(col, row, block.type, 0, 1);
      if (!run) return;
      const cells = this._pick(run, col, row, kind === 'drop' ? 'self' : 'middle');
      const keep = kind === 'drop' ? { col, row } : cells[Math.floor(cells.length / 2)];
      const chain = 1 + Math.max(...cells.map((c) => tags.get(this.get(c.col, c.row).id) || 0));
      this._merge(this.get(keep.col, keep.row), keep.col, keep.row, cells, chain, false);
    }

    /** 从一段连线里选出要消耗的格子：self 尽量以自己为中心且必含自己，middle 取整段正中 */
    _pick({ dx, dy, back, fwd }, col, row, mode) {
      const n = this.mergeCount;
      const len = back + fwd + 1;
      const half = Math.floor(n / 2);
      const start = mode === 'self'
        ? Math.min(Math.max(back - half, 0), len - n)
        : Math.floor((len - n) / 2);
      return Array.from({ length: n }, (_, i) => {
        const k = start + i - back;
        return { col: col + dx * k, row: row + dy * k };
      });
    }

    _merge(keep, col, row, cells, chain, air) {
      const used = cells.filter((c) => c.col !== col || c.row !== row);
      keep.active = true;
      // 同一列从上往下拿，行号才不会错位
      for (const c of [...used].sort((a, b) => b.row - a.row)) this._take(c.col, c.row, chain);
      this.onEvent({ type: 'merge', block: keep, col, row, consumed: used, chain, air });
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
