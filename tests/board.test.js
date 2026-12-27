const test = require('node:test');
const assert = require('node:assert/strict');
const Board = require('../src/board.js');

/*
 * 用文字画棋盘，最后一行是地面。小写 = 灰块，大写 = 1 级，. = 空。
 * show() 里 2 级以上显示成数字，种类另外断言。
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
    board.stacks[col].push({ id: id++, type: ch.toLowerCase(), level: ch === ch.toLowerCase() ? 0 : 1 });
  }));
  return {
    board,
    events,
    merges: () => events.filter((e) => e.type === 'merge'),
    drop: (col, type, level = 0) => {
      const block = { id: id++, type, level };
      assert.ok(board.drop(col, block));
      return block;
    },
  };
}

function show(board) {
  const height = Math.max(1, ...board.stacks.map((s) => s.length));
  const out = [];
  for (let row = height - 1; row >= 0; row--) {
    out.push(board.stacks.map((s) => (s[row] ? [s[row].type, s[row].type.toUpperCase()][s[row].level] || s[row].level : '.')).join(''));
  }
  return out.join('\n');
}
/** 固定种子的随机数：rnd(n) 给出 0..n-1 */
function random(seed) {
  return (n) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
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

test('不同种类、不同等级不合成', () => {
  const mixed = setup('ab.');
  mixed.drop(2, 'a');
  mixed.board.settle();
  assert.equal(show(mixed.board), 'aba');

  const levels = setup('Aa.');
  levels.drop(2, 'a');
  levels.board.settle();
  assert.equal(show(levels.board), 'Aaa');

  const dropActive = setup('aa.');
  dropActive.drop(2, 'a', 1);
  dropActive.board.settle();
  assert.equal(show(dropActive.board), 'aaA');
});

test('斜着不算相连', () => {
  const { board, drop, merges } = setup(`
    .a.
    abb`);
  drop(2, 'c');
  drop(2, 'a');
  board.settle();
  assert.equal(merges().length, 0);
});

test('L 形：落在拐角，合成在拐角', () => {
  const { board, drop, merges } = setup(`
    .a
    ab`);
  const last = drop(0, 'a');
  board.settle();
  assert.equal(merges().length, 1);
  assert.equal(merges()[0].block, last);
  assert.equal(show(board), 'Ab');
});

test('L 形：落在末端，合成在落点', () => {
  const { board, drop, merges } = setup('aab');
  drop(2, 'c');
  const last = drop(1, 'a');
  board.settle();
  assert.equal(merges()[0].block, last);
  assert.equal(show(board), art(`
    ..c
    .Ab`));
});

test('L 形：塌落触发时合成在拐角那格', () => {
  const { board, merges } = setup(`
    a..
    b..
    ba.
    ca.`);
  const corner = board.get(1, 1);
  board.remove(0, 2); // a 落到第 2 行，还连不上
  board.settle();
  assert.equal(merges().length, 0);
  board.remove(0, 1); // a 落到第 1 行，挨着右边竖着的两个 a
  board.settle();
  assert.equal(merges()[0].block, corner);
  assert.equal(show(board), 'cA.');
});

test('空中吸附也认任意形状', () => {
  const { board, drop, merges } = setup(`
    .a
    .a
    .b
    .c`);
  drop(0, 'a');
  board.settle();
  assert.deepEqual([merges()[0].air, merges()[0].col, merges()[0].row], [true, 0, 3], '碰到上面那个就连上了');
  assert.equal(show(board), art(`
    .b
    Ac`));
});

test('三个 1 级合成 2 级，三个 2 级合成 3 级，到上限为止', () => {
  const { board, drop } = setup('AA.');
  drop(2, 'a', 1);
  board.settle();
  assert.equal(show(board), '..2');
  drop(1, 'a', 2);
  drop(0, 'a', 2);
  board.settle();
  assert.equal(show(board), '3..');
  drop(1, 'a', 3);
  drop(2, 'a', 3);
  board.settle();
  assert.equal(show(board), '333', '3 级是上限，不再合成');
});

test('上限改成 5 时能一路升到 5 级', () => {
  const { board, drop } = setup('...', { maxLevel: 5 });
  for (let level = 0; level < 5; level++) {
    board.stacks.forEach((stack) => { stack.length = 0; });
    for (let col = 0; col < 3; col++) drop(col, 'a', level);
    board.settle();
    assert.equal(Math.max(...board.stacks.flat().map((b) => b.level)), level + 1);
  }
  assert.equal(show(board), '5..');
});

test('原地连续升级算连锁：灰块合成 1 级后，挨着两个 1 级，直接升 2 级', () => {
  const { board, drop, merges } = setup('AA.aa');
  const last = drop(2, 'a');
  board.settle();
  assert.deepEqual(merges().map((m) => [m.level, m.chain]), [[1, 1], [2, 2]]);
  assert.equal(show(board), '..2..');
  assert.equal(board.get(2, 0), last);
});

test('空中连续升级：合成 1 级后在同一行接着升 2 级', () => {
  const { board, drop, merges } = setup(`
    A.aa
    A.bc
    c.cb`);
  drop(1, 'a');
  board.settle();
  assert.deepEqual(merges().map((m) => [m.level, m.chain, m.air]), [[1, 1, true], [2, 2, true]]);
  assert.equal(show(board), art(`
    ..bc
    c2cb`));
});

test('塌落途中经过也会空中吸附', () => {
  const { board, merges } = setup(`
    a..
    a..
    a..`.replace(/a/g, 'x').replace('x', 'a') + `
    xbc
    xcb`);
  // 右边第 2 行放两个 a，左列的 a 从第 4 行一路塌下来会经过
  board.stacks[1].push({ id: 60, type: 'a', level: 0 });
  board.stacks[2].push({ id: 61, type: 'a', level: 0 });
  board.stacks[0].splice(0, 5, { id: 62, type: 'd', level: 0 });
  board.falling.push({ block: { id: 63, type: 'a', level: 0 }, col: 0, y: 4, kind: 'collapse', chain: 1, hold: 0 });
  board.settle();
  assert.deepEqual(merges().map((m) => [m.air, m.row, m.chain]), [[true, 2, 2]]);
});

test('连上 4 个：升 1 级，标记护盾；连上 5 个：直接升 2 级', () => {
  const four = setup('aa.a');
  four.drop(2, 'a');
  four.board.settle();
  assert.equal(show(four.board), '..A.');
  assert.deepEqual([four.merges()[0].level, four.merges()[0].tier.count, four.merges()[0].tier.shield], [1, 4, 1]);

  const five = setup('aa.aa');
  assert.equal(five.board.preview(2, 'a').tier.count, 5);
  five.drop(2, 'a');
  five.board.settle();
  assert.equal(show(five.board), '..2..');
  assert.deepEqual([five.merges()[0].from, five.merges()[0].level, five.merges()[0].eaten.length], [0, 2, 4]);
});

test('升两级会超过上限时退到下一档：五个 2 级按四合一算，多的一个留下', () => {
  const { board, drop, merges } = setup('AA.AA');
  board.forEach((b) => { b.level = 2; });
  drop(2, 'a', 2);
  board.settle();
  assert.deepEqual([merges()[0].level, merges()[0].tier.count], [3, 4]);
  assert.equal(board.stacks.flat().length, 2);
});

test('连上 6 个以上：只消耗最近的 5 个，多的留在原地', () => {
  const { board, drop, merges } = setup(`
    aa.aa
    bcabc
    cbacb`);
  drop(2, 'a');
  board.settle();
  assert.equal(merges().length, 1);
  assert.deepEqual([merges()[0].level, merges()[0].tier.count], [2, 5]);
  assert.equal(board.stacks.flat().filter((b) => b.type === 'a' && b.level === 0).length, 2);
});

test('上限改成 5：各档照常，离上限只差一级时五合一退成四合一', () => {
  for (const [from, to, left] of [[2, 4, 1], [3, 5, 1], [4, 5, 2]]) {
    const { board, drop } = setup('AA.AA', { maxLevel: 5 });
    board.forEach((b) => { b.level = from; });
    drop(2, 'a', from);
    board.settle();
    assert.equal(board.get(2, 0).level, to);
    assert.equal(board.stacks.flat().length, left);
  }
});

test('空中也能五合一', () => {
  const { board, drop, merges } = setup(`
    aa.aa
    bc.bc`);
  drop(2, 'a');
  board.settle();
  assert.deepEqual([merges()[0].air, merges()[0].row, merges()[0].level, merges()[0].tier.count], [true, 1, 2, 5]);
  assert.equal(show(board), 'bc2bc');
});

test('塌落触发的五合一：合成在居中那格', () => {
  const { board, merges } = setup(`
    ..a..
    ..b..
    aacaa`);
  board.stacks[2].splice(0, 1); // 直接抽掉底下两块，让 a 掉进空位
  board.remove(2, 0);
  board.settle();
  assert.equal(show(board), '..2..');
  assert.deepEqual([merges().length, merges()[0].tier.count], [1, 5]);
});

test('横竖同时连上 4 个：形状不限，一起算', () => {
  const { board, drop, merges } = setup(`
    .ab
    acc
    acb`);
  drop(0, 'a');
  board.settle();
  assert.equal(merges().length, 1);
  assert.equal(merges()[0].tier.count, 4);
  assert.equal(show(board), art(`
    ..b
    .cc
    Acb`));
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
  assert.equal(board.drop(0, { id: 99, type: 'c', level: 0 }), false);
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

test('preview 与实际结果一致：位置、档位、等级（随机对照）', () => {
  const rnd = random(7);
  for (const maxLevel of [3, 5]) {
    const seen = { 3: 0, 4: 0, 5: 0, air: 0, none: 0 };
    for (let i = 0; i < 4000; i++) {
      const { board, events, drop } = setup('......', { maxLevel });
      const type = 'a';
      const level = maxLevel - 1 - rnd(3);
      // 随机摆一个还没有东西可合的局面
      for (let col = 0; col < 6; col++) {
        for (let row = 0, h = rnd(4); row < h; row++) {
          const same = rnd(3) && !board._group(col, row, type, level); // 三分之二是同种，摆不下就换一种
          board.stacks[col].push({ id: 1000 + col * 10 + row, type: same ? type : 'bcde'[(col + row * 2) % 4], level });
        }
      }
      const col = rnd(6);
      const p = board.preview(col, type, level);
      const block = drop(col, type, level);
      board.settle();
      const first = events.find((e) => e.type === 'merge');
      if (!p.merge) {
        seen.none++;
        assert.equal(first, undefined);
        assert.equal(board.get(p.col, p.row), block);
        continue;
      }
      seen[p.tier.count]++;
      if (p.air) seen.air++;
      assert.equal(first.block, block);
      assert.deepEqual([first.col, first.row, first.air], [p.col, p.row, p.air]);
      assert.deepEqual([first.tier, first.level, first.eaten.length], [p.tier, level + p.tier.up, p.tier.count - 1]);
      assert.ok(first.level <= maxLevel);
    }
    assert.ok(Object.values(seen).every((n) => n > 20), `样本太少：${JSON.stringify(seen)}`);
  }
});

test('落定后场上不残留可合成的一组（随机压力测试）', () => {
  const rnd = random(99);
  for (const maxLevel of [3, 5]) {
    const { board, drop } = setup('........', { maxLevel });
    for (let i = 0; i < 4000; i++) {
      const col = rnd(8);
      if (rnd(3) === 0 && board.stacks[col].length) board.remove(col, rnd(board.stacks[col].length));
      else if (board.canDrop(col)) drop(col, 'abc'[rnd(3)]);
      if (rnd(3) === 0) board.update(rnd(10) / 60); // 故意在没落定时继续操作
      if (rnd(5) === 0) {
        board.settle();
        board.forEach((b, c, r) => {
          assert.equal(board._group(c, r, b.type, b.level), null, '残留可合成的一组');
        });
      }
    }
  }
});

test('粘着黏液的方块不合成；黏液干了自动检查一次；带着黏液落下的也一样', () => {
  const { board, merges, drop } = setup('aa..');
  board.get(1, 0).goo = 1;
  drop(2, 'a');
  board.settle();
  assert.equal(merges().length, 0);
  assert.equal(board.preview(2, 'a').merge, false);
  for (let i = 0; i < 70; i++) board.update(1 / 60);
  assert.equal(merges().length, 1);
  assert.equal(show(board).replace(/\./g, ''), 'A');

  const b = setup('aa..');
  assert.deepEqual([b.board.preview(2, 'a', 0, 3).merge, b.board.preview(2, 'a').merge], [false, true]);
  b.drop(2, 'a').goo = 2;
  for (let i = 0; i < 90; i++) b.board.update(1 / 60);
  assert.equal(b.merges().length, 0, '落地了还粘着');
  for (let i = 0; i < 60; i++) b.board.update(1 / 60);
  assert.equal(b.merges().length, 1);
});
