const test = require('node:test');
const assert = require('node:assert/strict');
const Board = require('../src/board.js');

/*
 * 用文字画棋盘，最后一行是地面。小写 = 灰块，大写 = 已激活，. = 空。
 */
function setup(art, opts = {}) {
  const lines = art.trim().split('\n').map((l) => l.trim());
  const events = [];
  let id = 1;
  const board = new Board({
    cols: lines[0].length, rows: 7, collapseDelay: 0.1, ...opts,
    onEvent: (e) => events.push(e),
  });
  lines.reverse().forEach((line, row) => [...line].forEach((ch, col) => {
    if (ch === '.') return;
    assert.equal(board.stacks[col].length, row, '画的棋盘里有悬空方块');
    board.stacks[col].push({ id: id++, type: ch.toLowerCase(), active: ch !== ch.toLowerCase() });
  }));
  return {
    board,
    events,
    merges: () => events.filter((e) => e.type === 'merge'),
    drop: (col, type, active = false) => {
      const block = { id: id++, type, active };
      assert.ok(board.drop(col, block));
      return block;
    },
  };
}

function show(board) {
  const height = Math.max(1, ...board.stacks.map((s) => s.length));
  const out = [];
  for (let row = height - 1; row >= 0; row--) {
    out.push(board.stacks.map((s) => (s[row] ? (s[row].active ? s[row].type.toUpperCase() : s[row].type) : '.')).join(''));
  }
  return out.join('\n');
}
const art = (s) => s.trim().split('\n').map((l) => l.trim()).join('\n');

test('方块落到列顶；两个同种不合成', () => {
  const { board, drop, merges } = setup('ab.');
  drop(0, 'a');
  board.settle();
  assert.equal(show(board), art(`
    a..
    ab.`));
  assert.equal(merges().length, 0);
});

test('横向：最后落在边上，合成在落点', () => {
  const { board, drop, merges } = setup('aa..');
  const last = drop(2, 'a');
  board.settle();
  assert.equal(show(board), '..A.');
  assert.equal(merges()[0].block, last);
  assert.equal(merges()[0].chain, 1);
  assert.equal(merges()[0].air, false);
});

test('横向：最后落在中间，合成在中间', () => {
  const { board, drop } = setup('a.a');
  drop(1, 'a');
  board.settle();
  assert.equal(show(board), '.A.');
});

test('竖向：合成的是最后落下的那块，并落回底部', () => {
  const { board, drop, merges } = setup(`
    a
    a
    b`);
  const last = drop(0, 'a');
  board.settle();
  assert.equal(show(board), art(`
    A
    b`));
  assert.equal(merges()[0].block, last);
  assert.equal(merges()[0].row, 3, '合成发生在落点那一行');
});

test('不同种类、已激活方块不参与合成', () => {
  const mixed = setup('ab.');
  mixed.drop(2, 'a');
  mixed.board.settle();
  assert.equal(show(mixed.board), 'aba');

  const active = setup('Aa.');
  active.drop(2, 'a');
  active.board.settle();
  assert.equal(show(active.board), 'Aaa');

  const dropActive = setup('aa.');
  dropActive.drop(2, 'a', true);
  dropActive.board.settle();
  assert.equal(show(dropActive.board), 'aaA');
});

test('斜向不合成', () => {
  const { board, drop, merges } = setup(`
    .a.
    abb`);
  drop(2, 'b', true);
  drop(2, 'a');
  board.settle();
  assert.equal(merges().length, 0);
});

test('连成 4 个、5 个时只消耗 3 个', () => {
  const four = setup('aa.a');
  four.drop(2, 'a');
  four.board.settle();
  assert.equal(show(four.board), 'a.A.');

  const five = setup('aa.aa');
  five.drop(2, 'a');
  five.board.settle();
  assert.equal(show(five.board), 'a.A.a');
});

test('横竖同时成立时先算横向', () => {
  const { board, drop, merges } = setup(`
    .aa
    abc
    acb`);
  drop(0, 'a');
  board.settle();
  assert.equal(merges().length, 1);
  assert.equal(merges()[0].air, false);
  assert.equal(show(board), art(`
    A..
    abc
    acb`));
});

test('空中吸附：右侧两个', () => {
  const { board, drop, merges } = setup(`
    .aa
    .bc
    .cb`);
  drop(0, 'a');
  board.settle();
  assert.equal(merges().length, 1);
  assert.equal(merges()[0].air, true);
  assert.deepEqual([merges()[0].col, merges()[0].row], [0, 2], '在空中那一行合成');
  assert.equal(show(board), art(`
    .bc
    Acb`), '合成后继续落到列顶');
});

test('空中吸附：左右各一个', () => {
  const { board, drop, merges } = setup(`
    a.a
    b.b`);
  drop(1, 'a');
  board.settle();
  assert.equal(merges()[0].air, true);
  assert.equal(show(board), 'bAb');
});

test('空中吸附：经过多行时取先碰到的那一行', () => {
  const { board, drop, merges } = setup(`
    .aa
    .bb
    .aa`);
  drop(0, 'a');
  board.settle();
  assert.equal(merges().length, 1);
  assert.equal(merges()[0].row, 2);
});

test('空中吸附：掉帧（一步跨过好几行）也不会漏', () => {
  const { board, drop, merges } = setup(`
    .aa
    .bc
    .cb`);
  drop(0, 'a');
  board.settle(0.5);
  assert.equal(merges().length, 1);
  assert.equal(merges()[0].row, 2);
});

test('空中吸附：只有一个相邻同种时直接路过', () => {
  const { board, drop, merges } = setup(`
    .ab
    .bc`);
  drop(0, 'a');
  board.settle();
  assert.equal(merges().length, 0);
  assert.equal(show(board), art(`
    .ab
    abc`));
});

test('空中吸附后两侧塌落，继续连锁', () => {
  const { board, drop, merges } = setup(`
    .cc.
    .aac
    .bdb`);
  drop(0, 'a');
  board.settle();
  assert.deepEqual(merges().map((m) => [m.block.type, m.air, m.chain]), [['a', true, 1], ['c', false, 2]]);
  assert.equal(show(board), art(`
    ..C.
    Abdb`));
});

test('塌落触发的横向合成取中间那格', () => {
  const { board, merges } = setup(`
    a..
    b..
    caa`);
  board.remove(0, 0);
  board.settle();
  assert.equal(merges().length, 0);
  board.remove(0, 0); // b 被啃掉，a 落到地面，凑成 aaa
  board.settle();
  assert.equal(show(board), '.A.', '合成在中间，而不是塌下来的第 0 列');
  assert.equal(merges()[0].chain, 1);
});

test('塌落触发的竖向合成取中间那块', () => {
  const { board, merges } = setup(`
    a
    a
    b
    a`);
  const middle = board.get(0, 2);
  board.remove(0, 1);
  board.settle();
  assert.equal(show(board), 'A');
  assert.equal(merges()[0].block, middle);
});

test('啃掉中间后连锁：竖向合成后上方塌落，横向再合成', () => {
  const { board, merges } = setup(`
    c..
    a..
    a..
    bcc
    ade`);
  board.remove(0, 1); // 啃掉夹在中间的 b
  board.settle();
  assert.deepEqual(merges().map((m) => [m.block.type, m.chain]), [['a', 1], ['c', 2]]);
  assert.equal(show(board), art(`
    .C.
    Ade`));
});

test('两次独立的啃咬，连锁数各算各的', () => {
  const { board, merges } = setup(`
    c..
    a..
    a..
    b..
    acc`);
  board.remove(0, 1);
  board.settle();
  assert.equal(show(board), art(`
    c..
    Acc`));
  board.remove(0, 0);
  board.settle();
  assert.deepEqual(merges().map((m) => [m.block.type, m.chain]), [['a', 1], ['c', 1]]);
  assert.equal(show(board), '.C.');
});

test('3 连锁：竖 → 横 → 竖', () => {
  const { board, merges } = setup(`
    c..
    a.d
    a.d
    bcc
    axd`);
  board.remove(0, 1);
  board.settle();
  assert.deepEqual(merges().map((m) => [m.block.type, m.chain]), [['a', 1], ['c', 2], ['d', 3]]);
  assert.equal(show(board), art(`
    .C.
    AxD`));
});

test('一列里被啃掉多块时方块不会丢、不会重叠', () => {
  const { board } = setup(`
    e
    d
    c
    b
    a`);
  board.remove(0, 1);
  board.update(0.05); // 上面三块还在塌落时，底部又被啃掉
  board.remove(0, 0);
  assert.equal(board.columnCount(0), 3);
  while (!board.isSettled()) {
    const ys = board.fallingIn(0).map((f) => f.y);
    ys.forEach((y, i) => assert.ok(i === 0 || y - ys[i - 1] >= 1 - 1e-6, '空中重叠'));
    board.update(1 / 60);
  }
  assert.equal(show(board), art(`
    e
    d
    c`));
});

test('列满不能再放；空中的方块也占位置', () => {
  const { board, drop } = setup(`
    b
    a
    b
    a
    b
    a`);
  drop(0, 'c');
  assert.equal(board.canDrop(0), false);
  assert.equal(board.drop(0, { id: 99, type: 'c', active: false }), false);
  board.settle();
  assert.equal(board.stacks[0].length, 7);
});

test('同一列连续快速投放，顺序不乱', () => {
  const { board, drop } = setup('.');
  drop(0, 'a');
  drop(0, 'b');
  drop(0, 'c');
  board.settle();
  assert.equal(show(board), art(`
    c
    b
    a`));
});

test('preview 与实际结果一致（随机对照）', () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const { board, events, drop } = setup('......');
  let mergesSeen = 0;
  let airSeen = 0;
  for (let i = 0; i < 4000; i++) {
    const col = rnd(6);
    if (rnd(4) === 0 && board.stacks[col].length) {
      board.remove(col, rnd(board.stacks[col].length));
      board.settle();
      continue;
    }
    const type = 'abcd'[rnd(4)];
    const p = board.preview(col, type);
    if (!p) { board.remove(col, 0); board.settle(); continue; }
    events.length = 0;
    const block = drop(col, type);
    board.settle();
    const first = events.find((e) => e.type === 'merge');
    if (p.merge) {
      mergesSeen++;
      if (p.air) airSeen++;
      assert.equal(first.block, block);
      assert.deepEqual([first.col, first.row, first.air], [p.col, p.row, p.air]);
    } else {
      assert.equal(first, undefined);
      assert.equal(board.get(p.col, p.row), block);
    }
  }
  assert.ok(mergesSeen > 100 && airSeen > 10, `样本太少：${mergesSeen}/${airSeen}`);
});

test('落定后场上不残留可合成的三连（随机压力测试）', () => {
  let seed = 99;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const { board, drop } = setup('........');
  for (let i = 0; i < 4000; i++) {
    const col = rnd(8);
    if (rnd(3) === 0 && board.stacks[col].length) board.remove(col, rnd(board.stacks[col].length));
    else if (board.canDrop(col)) drop(col, 'abc'[rnd(3)]);
    if (rnd(3) === 0) board.update(rnd(10) / 60); // 故意在没落定时继续操作
    if (rnd(5) === 0) {
      board.settle();
      board.forEach((b, c, r) => {
        if (b.active) return;
        const same = (cc, rr) => { const o = board.get(cc, rr); return o && !o.active && o.type === b.type; };
        assert.ok(!(same(c + 1, r) && same(c + 2, r)), '残留横向三连');
        assert.ok(!(same(c, r + 1) && same(c, r + 2)), '残留竖向三连');
      });
    }
  }
});
