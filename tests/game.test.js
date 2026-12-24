const test = require('node:test');
const assert = require('node:assert/strict');
const CONFIG = require('../config.js');
const Game = require('../src/game.js');
const Bot = require('../tools/bot.js');

function seeded(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const make = (settings, seed = 1) => new Game(CONFIG, settings, seeded(seed));
const step = (g, seconds) => { for (let t = 0; t < seconds; t += 1 / 60) g.update(1 / 60); };

let uid = 1000;
function put(g, col, type, active = false) {
  const hp = active ? CONFIG.blockHp.active : CONFIG.blockHp.gray;
  const b = { id: uid++, type, active, hp, maxHp: hp, timer: 0 };
  g.board.stacks[col].push(b);
  return b;
}
function enemy(g, kind, x, extra = {}) {
  g.wave = 0;
  g._spawn({ kind });
  const e = Object.assign(g.enemies.at(-1), { x }, extra);
  if (extra.row !== undefined) e.y = extra.row + 0.5;
  return e;
}

test('设置默认全关，4 种方块', () => {
  assert.deepEqual(make().settings, { bag: false, smash: false, stash: false, typeCount: 4 });
});

test('抽牌：每 4 块四种各一', () => {
  const g = make({ bag: true });
  for (let pack = 0; pack < 20; pack++) {
    g.pack = [];
    assert.equal(new Set([1, 2, 3, 4].map(() => g._nextType())).size, 4);
  }
});

test('10 种模式会发到全部 10 种，4 种模式只有 4 种', () => {
  const kinds = (n) => { const g = make({ typeCount: n }); return new Set(Array.from({ length: 500 }, () => g._nextType())).size; };
  assert.equal(kinds(4), 4);
  assert.equal(kinds(10), 10);
});

test('队列满了就暂停发放', () => {
  const g = make();
  step(g, 40);
  assert.equal(g.queue.length, CONFIG.queue.capacity);
});

test('可以放队列里任意一块，放置数 +1', () => {
  const g = make();
  const { id, type } = g.queue[2];
  assert.ok(g.place(id, 5));
  assert.equal(g.queue.some((q) => q.id === id), false);
  step(g, 1);
  assert.equal(g.board.get(5, 0).type, type);
  assert.equal(g.stats.placed, 1);
});

test('暂存格：关闭时不可用；打开后存一块、取一块', () => {
  assert.equal(make().stash(1), false);
  const g = make({ stash: true });
  const [a, b] = g.queue;
  assert.ok(g.stash(a.id));
  assert.equal(g.stash(b.id), false, '只能存 1 个');
  assert.ok(g.place('stash', 3));
  assert.equal(g.stashed, null);
});

test('挪动：移到另一列顶部，原列塌落，进入冷却', () => {
  const g = make();
  const a = put(g, 2, 'laser', true);
  const b = put(g, 2, 'heal');
  assert.equal(g.move(a.id, 2), false, '不能移到同一列');
  assert.ok(g.move(a.id, 6));
  step(g, 1);
  assert.equal(g.board.get(6, 0), a);
  assert.equal(g.board.get(2, 0), b);
  assert.equal(g.move(b.id, 7), false, '冷却中');
});

test('挪动灰块也能触发合成', () => {
  const g = make();
  put(g, 4, 'pulse'); put(g, 5, 'pulse');
  const c = put(g, 9, 'pulse');
  g.move(c.id, 6);
  step(g, 1);
  assert.equal(g.board.get(6, 0), c);
  assert.ok(c.active);
  assert.equal(g.stats.activated, 1);
});

test('冰冻：敌人停 3 秒后恢复', () => {
  const g = make();
  assert.equal(g.freeze(), false, '没有敌人时不浪费');
  const e = enemy(g, 'ground', 10);
  assert.ok(g.freeze());
  step(g, 2.9);
  assert.equal(e.x, 10);
  step(g, 0.5);
  assert.ok(e.x < 10);
});

test('地面怪：停下啃，啃穿后继续前进', () => {
  const g = make();
  const b = put(g, 5, 'heal');
  const e = enemy(g, 'ground', 7);
  step(g, 2);
  assert.ok(e.biting && e.x > 6 && b.hp < b.maxHp);
  step(g, 6);
  assert.equal(g.board.get(5, 0), null);
  assert.ok(e.x < 5.5);
});

test('地面怪啃掉底部的方块可以触发合成', () => {
  const g = make();
  put(g, 5, 'heal'); put(g, 5, 'laser');
  put(g, 3, 'laser'); put(g, 4, 'laser');
  g.board.get(5, 0).hp = 1;
  enemy(g, 'ground', 6.5, { hp: 9999 });
  step(g, 2);
  assert.equal(g.stats.activated, 1);
  assert.ok(g.board.get(4, 0).active, '塌落触发，合成在中间那列');
});

test('水母：撞到同高度的方块自爆一次；够不着就飞到基地', () => {
  const g = make();
  for (let i = 0; i < 4; i++) put(g, 6, i % 2 ? 'heal' : 'laser');
  const hit = enemy(g, 'jelly', 9, { row: 3 });
  const over = enemy(g, 'jelly', 9, { row: 4 });
  step(g, 3);
  assert.ok(hit.dead);
  assert.equal(g.board.stacks[6].length, 3, '只炸掉撞到的那一块');
  assert.equal(over.dead, undefined);
  step(g, 7);
  assert.ok(over.dead);
  assert.equal(g.baseHp, CONFIG.base.hp - CONFIG.enemies.jelly.baseDamage);
});

test('导弹只打空中；激光打地面', () => {
  const g = make();
  put(g, 5, 'missile', true);
  const ground = enemy(g, 'ground', 8);
  step(g, 1);
  assert.equal(ground.hp, ground.maxHp);
  const air = enemy(g, 'jelly', 9, { row: 3 });
  step(g, 1);
  assert.ok(air.hp < air.maxHp);
  put(g, 4, 'laser', true);
  step(g, 1);
  assert.ok(ground.dead || ground.hp < ground.maxHp);
});

test('修复：治疗周围方块，不治自己；灰块什么都不做', () => {
  const g = make();
  const healer = put(g, 5, 'heal', true);
  const near = put(g, 6, 'laser');
  const far = put(g, 8, 'laser');
  for (const b of [healer, near, far]) b.hp = 10;
  step(g, 1);
  assert.ok(near.hp > 10);
  assert.equal(healer.hp, 10);
  assert.equal(far.hp, 10);
});

test('砸怪：开关决定落块是否伤敌', () => {
  for (const smash of [false, true]) {
    const g = make({ smash });
    const e = enemy(g, 'ground', 5.5);
    g.freezeLeft = 5;
    g.place(g.queue[0].id, 5);
    step(g, 1);
    assert.equal(e.hp < e.maxHp, smash);
  }
});

test('「最久没等到」：只在差一块能合成且手里没有时计数', () => {
  const g = make();
  g.queue = [];
  g._trackDrought('heal');
  assert.equal(g.stats.drought.count, 0, '没有想凑的种类');
  put(g, 3, 'laser'); put(g, 4, 'laser');
  assert.deepEqual(g.wantedTypes(), ['laser']);
  for (let i = 0; i < 3; i++) g._trackDrought('heal');
  assert.deepEqual(g.stats.drought, { count: 3, type: 'laser' });
  g._trackDrought('laser');
  g._trackDrought('heal');
  assert.equal(g.stats.drought.count, 3, '等到后重新计');
  g.queue = [{ id: 1, type: 'laser' }];
  assert.deepEqual(g.wantedTypes(), [], '手里有就不算');
});

test('什么都不做会输，基地血量归零', () => {
  const g = make();
  step(g, 200);
  assert.equal(g.phase, 'lost');
  assert.equal(g.baseHp, 0);
});

test('机器人完整打 30 局：都能结束，胜局 3～4 分钟左右，记录齐全', () => {
  let wins = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const g = make({}, seed);
    const bot = new Bot(g);
    while (!g.over && g.time < 600) { bot.update(1 / 30); g.update(1 / 30); g.events.length = 0; }
    assert.ok(g.over, `种子 ${seed} 没有结束`);
    if (g.phase !== 'won') continue;
    wins++;
    assert.equal(g.stats.waves.length, 5);
    assert.ok(g.time > 165 && g.time < 280, `种子 ${seed} 用时 ${g.time}`);
  }
  assert.ok(wins >= 10 && wins < 30, `胜 ${wins}/30`);
});
