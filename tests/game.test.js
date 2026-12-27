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
function put(g, col, type, level = 0) {
  const hp = g._maxHp(type, level);
  const b = { id: uid++, type, level, hp, maxHp: hp, timer: 0 };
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

test('设置默认：三个玩法开关全关，救场机制开，4 种方块', () => {
  assert.deepEqual(make().settings, { music: true, bag: false, smash: false, stash: false, rescue: true, typeCount: 4 });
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

test('队列最多 5 个，满了暂停发放，放掉一个再继续', () => {
  const g = make();
  step(g, 40);
  assert.equal(g.queue.length, 5);
  g.place(g.queue[0].id, 0);
  step(g, 3);
  assert.equal(g.queue.length, 5);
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
  const a = put(g, 2, 'laser', 1);
  const b = put(g, 2, 'repair');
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
  assert.equal(c.level, 1);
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
  const b = put(g, 5, 'laser');
  const e = enemy(g, 'ground', 7);
  step(g, 2);
  assert.ok(e.biting && e.x > 6 && b.hp < b.maxHp);
  b.hp = 1;
  step(g, 1.8);
  assert.equal(g.board.get(5, 0), null);
  assert.ok(e.x < 5.5);
});

test('地面怪啃掉底部的方块可以触发合成', () => {
  const g = make({ rescue: false });
  put(g, 5, 'repair'); put(g, 5, 'laser');
  put(g, 3, 'laser'); put(g, 4, 'laser');
  g.board.get(5, 0).hp = 1;
  enemy(g, 'ground', 6.5, { hp: 9999 });
  step(g, 2);
  assert.equal(g.stats.activated, 1);
  assert.equal(g.board.get(4, 0).level, 1, '塌落触发，合成在中间那列');
});

test('水母：撞到同高度的方块自爆一次；够不着就飞到基地', () => {
  const g = make();
  for (let i = 0; i < 4; i++) put(g, 6, i % 2 ? 'pulse' : 'laser');
  const hit = enemy(g, 'jelly', 9, { row: 3 });
  const over = enemy(g, 'jelly', 9, { row: 4 });
  step(g, 3);
  assert.ok(hit.dead);
  assert.equal(g.board.stacks[6].length, 4);
  const lost = g.board.stacks[6].map((b) => b.maxHp - b.hp);
  assert.deepEqual(lost, [0, 0, 0, CONFIG.enemies.jelly.blastDamage], '只伤到撞上的那一块');
  assert.equal(over.dead, undefined);
  step(g, 7);
  assert.ok(over.dead);
  assert.equal(g.baseHp, CONFIG.base.hp - CONFIG.enemies.jelly.baseDamage);
});

test('导弹只打空中；激光打地面', () => {
  const g = make();
  put(g, 5, 'missile', 1);
  const ground = enemy(g, 'ground', 8);
  step(g, 1);
  assert.equal(ground.hp, ground.maxHp);
  const air = enemy(g, 'jelly', 9, { row: 3 });
  step(g, 1);
  assert.ok(air.hp < air.maxHp);
  put(g, 4, 'laser', 1);
  step(g, 1);
  assert.ok(ground.dead || ground.hp < ground.maxHp);
});

test('维修块激活后修复周围方块，不治自己；灰块什么都不做', () => {
  const g = make();
  const healer = put(g, 5, 'repair', 1);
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
  const g = make({ rescue: false });
  g.queue = [];
  g._trackDrought('repair');
  assert.equal(g.stats.drought.count, 0, '没有想凑的种类');
  put(g, 3, 'laser'); put(g, 4, 'laser');
  assert.deepEqual(g.wantedTypes(), ['laser']);
  for (let i = 0; i < 3; i++) g._trackDrought('repair');
  assert.deepEqual(g.stats.drought, { count: 3, type: 'laser' });
  g._trackDrought('laser');
  g._trackDrought('repair');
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

test('机器人完整打 30 局：都能结束，有输有赢，记录齐全', () => {
  let wins = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const g = make({}, seed);
    const bot = new Bot(g);
    while (!g.over && g.time < 600) { bot.update(1 / 30); g.update(1 / 30); g.events.length = 0; }
    assert.ok(g.over, `种子 ${seed} 没有结束`);
    if (g.phase !== 'won') continue;
    wins++;
    assert.equal(g.stats.waves.length, 5);
    assert.ok(g.time > 150 && g.time < 420, `种子 ${seed} 用时 ${g.time}`);
  }
  assert.ok(wins >= 10 && wins < 30, `胜 ${wins}/30`);
});

test('路障：自己攒，不进随机队列，投下就是 1 级', () => {
  const { initial, max, cooldown } = CONFIG.skills.barrier;
  const g = make({ typeCount: 10 });
  assert.ok(Array.from({ length: 300 }, () => g._nextType()).every((t) => t !== 'barrier'));
  assert.equal(g.barriers, initial);
  for (let i = 0; i < initial; i++) assert.ok(g.place('barrier', 4 + i * 2));
  assert.equal(g.place('barrier', 9), false, '用完了');
  step(g, 1);
  assert.equal(g.board.get(4, 0).level, 1);
  step(g, cooldown);
  assert.equal(g.barriers, 1);
  g.phaseTime = 0;
  step(g, cooldown * max);
  assert.equal(g.barriers, max, '攒满为止');
});

test('路障扛得住：同一群怪啃，撑的时间是普通灰块的五倍以上；三块相连会升级', () => {
  const survive = (type, level) => {
    const g = make({ rescue: false });
    const b = put(g, 6, type, level);
    for (let i = 0; i < 6; i++) enemy(g, 'ground', 8);
    let t = 0;
    while (g.board.find(b.id) && t < 120) { step(g, 0.1); t += 0.1; }
    return t;
  };
  assert.ok(survive('barrier', 1) > survive('laser', 0) * 5);
  const g = make();
  put(g, 5, 'barrier', 1); put(g, 6, 'barrier', 1);
  g.place('barrier', 7);
  step(g, 1);
  assert.equal(g.board.get(7, 0).level, 2);
  assert.equal(g.activeCount(), 0, '路障不算进激活数');
  assert.equal(g.hasAttackers(), false);
});

test('水母撞一次约扣普通灰块三分之一的血', () => {
  const ratio = CONFIG.enemies.jelly.blastDamage / CONFIG.blocks[0].hp;
  assert.ok(Math.abs(ratio - 1 / 3) < 0.03, `实际 ${ratio}`);
});

test('升级回满血，每级的总输出都高于三个低一级的方块', () => {
  const g = make();
  assert.equal(CONFIG.fall.maxLevel, 3);
  assert.equal(CONFIG.levels.length, 6, '准备好 5 级的数值');
  const a = put(g, 3, 'laser', 1);
  a.hp = 5;
  put(g, 4, 'laser', 1);
  const c = put(g, 9, 'laser', 1);
  g.move(c.id, 5);
  step(g, 1);
  assert.equal(c.level, 2);
  assert.equal(c.hp, g._maxHp('laser', 2));
  assert.deepEqual([g.stats.activated, g.stats.upgraded, g.stats.maxLevel], [0, 1, 2]);
  const dps = (level) => { const s = g._statsOf({ type: 'laser', level }); return (s.damage * s.count) / s.cooldown; };
  for (let level = 2; level <= 5; level++) assert.ok(dps(level) > dps(level - 1) * 3, `${level} 级`);
});

test('没有排队：走到墙前的怪一起啃，越多啃得越快', () => {
  const lossWith = (n) => {
    const g = make();
    const wall = put(g, 5, 'repair', 3);
    for (let i = 0; i < n; i++) enemy(g, 'ground', 7);
    step(g, 6);
    assert.equal(g.enemies.filter((e) => e.biting).length, n);
    assert.ok(g.enemies.every((e) => e.x < 6.8), '都贴在墙前');
    return wall.maxHp - wall.hp;
  };
  assert.ok(lossWith(10) > lossWith(3) * 2.5);
});

test('疾足幼体比裂颚体快一倍以上', () => {
  const g = make();
  const [a, b] = [enemy(g, 'ground', 12), enemy(g, 'runner', 12)];
  step(g, 2);
  assert.ok(12 - b.x > (12 - a.x) * 2);
});

test('双生孢体死后变成 2 只疾足幼体，且不吃到同一次伤害', () => {
  const g = make();
  const e = enemy(g, 'splitter', 8);
  g._damageEnemy(e, 9999);
  step(g, 1 / 60);
  assert.deepEqual(g.enemies.map((x) => [x.kind, x.hp === x.maxHp]), [['runner', true], ['runner', true]]);
});

test('蚀酸炮体隔着几格停下，打墙顶那一块', () => {
  const g = make();
  const low = put(g, 5, 'laser');
  const top = put(g, 5, 'pulse');
  const e = enemy(g, 'spitter', 10);
  step(g, 5);
  assert.ok(e.x > 7.5);
  assert.equal(low.hp, low.maxHp);
  assert.ok(top.hp < top.maxHp);
  const x = e.x;
  step(g, 3);
  assert.ok(e.x < x, '边打边逼近');
});

test('重甲减伤：弱攻击只剩四分之一，强攻击影响很小', () => {
  const g = make();
  const e = enemy(g, 'brute', 10);
  const { armor } = CONFIG.enemies.brute;
  g._damageEnemy(e, 4);
  assert.equal(e.maxHp - e.hp, 1);
  g._damageEnemy(e, 40);
  assert.equal(e.maxHp - e.hp, 1 + 40 - armor);
});

test('投孢翼体从最高处飞过，炸下面的列顶；导弹能打它', () => {
  const g = make();
  const blocks = [3, 4, 5, 6, 7].map((c) => put(g, c, 'pulse'));
  const e = enemy(g, 'bomber', 8.5);
  step(g, 5);
  assert.equal(e.row, 6);
  assert.ok(blocks.some((b) => b.hp < b.maxHp));
  put(g, 1, 'missile', 1);
  const hp = e.hp;
  step(g, 1);
  assert.ok(e.hp < hp || e.dead);
});

test('每波预告没见过的敌人，全部种类都会出场', () => {
  const g = make();
  const fresh = CONFIG.waves.map(() => { g._startWave(); return g.events.at(-1).fresh; });
  assert.deepEqual(fresh.flat().sort(), Object.keys(CONFIG.enemies).sort());
});

test('保底：差一块能合成的种类最多白等 3 块，没有输出时只等 1 块', () => {
  for (const [phase, wait] of [['prep', CONFIG.rescue.pityWait], ['wave', CONFIG.rescue.pityWaitNoAttack]]) {
    const g = make();
    g.rng = () => 0.99; // 纯随机的话永远是维修
    g.phase = phase;
    g.queue = [];
    put(g, 3, 'laser'); put(g, 4, 'laser');
    const dealt = Array.from({ length: wait + 1 }, () => { g._deal(); return g.queue.at(-1).type; });
    assert.deepEqual(dealt, [...Array(wait).fill('repair'), 'laser']);
  }
});

test('补给：方块被打掉，下一块更快到；关掉救场则不变', () => {
  for (const rescue of [true, false]) {
    const g = make({ rescue });
    put(g, 5, 'laser').hp = 1;
    const before = g.dealTimer;
    g._damageBlock(5, 0, 10);
    assert.equal(g.dealTimer, before - (rescue ? CONFIG.rescue.supplyPerLoss : 0));
  }
});

test('最后防线：基地跌到一半时推回敌人、削血、补满队列，每局只有一次', () => {
  const g = make();
  put(g, 6, 'laser');
  const near = enemy(g, 'jelly', 0.35, { row: 5 });
  const mid = enemy(g, 'ground', 3);
  g.queue = [];
  g.baseHp = CONFIG.base.hp / 2 + 1;
  step(g, 0.1);
  assert.ok(near.dead);
  assert.ok(g.lastStandUsed && g.freezeLeft > 0);
  assert.ok(mid.x > 7, '推回墙外');
  assert.equal(mid.hp, mid.maxHp / 2);
  assert.equal(g.queue.length, 5);
  enemy(g, 'jelly', 0.35, { row: 5 });
  g.freezeLeft = 0;
  step(g, 0.1);
  assert.equal(g.freezeLeft, 0, '不会再触发');
});

// ---------- 四合一、五合一 ----------

test('五合一直接出 2 级，四合一带一层等于新血量的护盾', () => {
  const g = make();
  for (const col of [0, 1, 3, 4]) put(g, col, 'laser');
  g.queue[0].type = 'laser';
  g.place(g.queue[0].id, 2);
  step(g, 1);
  const two = g.board.get(2, 0);
  assert.deepEqual([two.level, two.hp, two.shield], [2, g._maxHp('laser', 2), 0]);

  for (const col of [7, 8, 10]) put(g, col, 'repair');
  g.queue[0].type = 'repair';
  g.place(g.queue[0].id, 9);
  step(g, 1);
  const one = g.board.get(9, 0);
  assert.deepEqual([one.level, one.shield], [1, g._maxHp('repair', 1)]);
  assert.deepEqual(g.stats.merges, { 4: 1, 5: 1 });
  assert.equal(g.stats.activated, 2);
});

test('护盾先挨打，破了才掉血；带护盾的方块被吃掉，护盾转给合成出来的', () => {
  const g = make();
  const b = put(g, 5, 'laser', 1);
  b.shield = 20;
  g._damageBlock(5, 0, 15);
  assert.deepEqual([b.shield, b.hp], [5, b.maxHp]);
  g._damageBlock(5, 0, 15);
  assert.deepEqual([b.shield, b.hp], [0, b.maxHp - 10]);
  assert.ok(g.events.some((e) => e.type === 'shieldBreak'));

  b.shield = 30;
  put(g, 6, 'laser', 1);
  g.move(put(g, 10, 'laser', 1).id, 7);
  step(g, 1);
  assert.deepEqual([g.board.get(7, 0).level, g.board.get(7, 0).shield], [2, 30]);
});

test('护盾和血一起被打穿：方块照样没了，只算损失一块', () => {
  const g = make();
  const b = put(g, 5, 'laser', 1);
  b.shield = 5;
  g._damageBlock(5, 0, b.maxHp + 5);
  assert.equal(g.board.get(5, 0), null);
  assert.equal(g.stats.lost, 1);
});

test('护盾跟着方块走：塌落、挪动后还在，维修不补护盾', () => {
  const g = make();
  put(g, 5, 'pulse');
  const b = put(g, 5, 'laser', 1);
  b.shield = 20;
  g.board.remove(5, 0);
  step(g, 1);
  g.move(b.id, 7);
  put(g, 8, 'repair', 1);
  step(g, 3);
  assert.equal(g.board.get(7, 0), b);
  assert.equal(b.shield, 20);
});

test('统计：五合一从未激活直接到 2 级，只算激活一次；1 级再往上才算升级', () => {
  const g = make();
  for (const col of [0, 1, 3, 4]) put(g, col, 'laser');
  g.move(put(g, 9, 'laser').id, 2);
  step(g, 1);
  assert.deepEqual([g.stats.activated, g.stats.upgraded, g.stats.maxLevel, g.stats.merges], [1, 0, 2, { 5: 1 }]);
  g.cooldowns.move = 0;
  for (const col of [6, 7]) put(g, col, 'pulse', 1);
  g.move(put(g, 11, 'pulse', 1).id, 8);
  step(g, 1);
  assert.deepEqual([g.stats.activated, g.stats.upgraded, g.stats.merges], [1, 1, { 3: 1, 5: 1 }]);
});

// ---------- 每种武器的专长 ----------

test('激光几级就几道光束，总伤害不变', () => {
  const g = make();
  put(g, 5, 'laser', 3);
  const foes = [8, 8.5, 9, 9.5].map((x) => enemy(g, 'brute', x));
  g.update(1 / 60);
  assert.equal(g.events.filter((e) => e.type === 'laser').length, 3);
  assert.equal(foes.filter((e) => e.hp < e.maxHp).length, 3, '各打各的');
});

test('鱼叉挑血最多的打，无视减伤；普通地面怪会被顶退，巨兽顶不动', () => {
  const g = make();
  put(g, 5, 'harpoon', 1);
  const small = enemy(g, 'runner', 7.5);
  const big = enemy(g, 'brute', 9);
  for (let i = 0; i < 60 && big.hp === big.maxHp; i++) g.update(1 / 60);
  assert.equal(big.maxHp - big.hp, g._statsOf({ type: 'harpoon', level: 1 }).damage);
  const from = { push: 0.5 };
  for (const [e, moved] of [[small, 0.5], [big, 0]]) {
    const { x } = e;
    g._strike(e, { from, damage: 0, color: '#fff' });
    assert.ok(Math.abs(e.x - x - moved) < 1e-9);
  }
  // 身后是墙就顶不动，不会卡进墙里
  small.x = 6.7;
  put(g, 7, 'barrier', 1);
  g._strike(small, { from, damage: 0, color: '#fff' });
  assert.equal(small.x, 6.7);
});

test('机枪平时打怪，敌弹飞来时拦下', () => {
  const g = make();
  const guard = put(g, 5, 'gatling', 1);
  const foe = enemy(g, 'ground', 8);
  step(g, 1);
  assert.ok(foe.hp < foe.maxHp);
  g.foeShots.push({ x: 8, y: 1, tx: 6, ty: 0.5, col: 5, row: 0, kind: 'spitter', damage: 11, speed: 7 });
  const hp = guard.hp;
  step(g, 0.1);
  assert.equal(g.foeShots.length, 0);
  assert.equal(g.stats.intercepted, 1);
  assert.equal(guard.hp, hp);
});

test('榴弹提前在墙外布雷，有上限；地面怪踩到才炸，飞行的不触发', () => {
  const g = make();
  put(g, 5, 'mortar', 1);
  step(g, 20);
  const { stock } = CONFIG.blocks.find((t) => t.id === 'mortar');
  assert.equal(g.mines.length, stock);
  assert.ok(g.mines.every((m) => m.x > 6));
  enemy(g, 'jelly', 12, { row: 3 });
  step(g, 2);
  assert.equal(g.mines.length, stock);
  const foe = enemy(g, 'ground', 13);
  for (let i = 0; i < 600 && foe.hp === foe.maxHp; i++) g.update(1 / 60);
  assert.ok(foe.hp < foe.maxHp);
});

test('布雷会算提前量：雷不会全落在走动的敌人身后，占满名额停摆', () => {
  for (let seed = 1; seed <= 10; seed++) {
    const g = make({}, seed);
    put(g, 5, 'mortar', 3);
    const wall = put(g, 6, 'barrier', 1);
    wall.hp = wall.maxHp = 1e9;
    const foe = enemy(g, 'ground', 14, { hp: 1e6 });
    step(g, 12); // 走到墙前开始啃
    assert.ok(foe.biting);
    const { hp } = foe;
    step(g, 6);
    assert.ok(foe.hp < hp, `第 ${seed} 局停摆`);
    assert.ok(g.mines.every((m) => m.x < foe.x + 1), '身后没有废雷');
  }
});

test('布雷的方块没了，布下的雷还在；方块砸在雷上，雷就地引爆', () => {
  const g = make();
  put(g, 5, 'mortar', 1);
  step(g, 10);
  const [{ x }] = g.mines;
  g.board.remove(5, 0);
  step(g, 1);
  assert.equal(g.mines.length, 2);
  put(g, Math.floor(x), 'laser');
  g.update(1 / 60);
  assert.ok(g.mines.every((m) => Math.floor(m.x) !== Math.floor(x)));
});

test('飞锯：几级几片，追着敌人切；方块没了飞锯也没了', () => {
  const g = make();
  put(g, 5, 'saw', 2);
  g.update(1 / 60);
  assert.equal(g.drones.length, 2);
  const foe = enemy(g, 'jelly', 9, { row: 3 });
  step(g, 1.5);
  assert.ok(foe.dead || foe.hp < foe.maxHp);
  g.board.remove(5, 0);
  g.update(1 / 60);
  assert.equal(g.drones.length, 0);
});

test('火焰：点着后持续掉血，燃烧期间减伤失效', () => {
  const g = make();
  const foe = enemy(g, 'brute', 9);
  g._strike(foe, { from: { burn: { time: 3, dps: 6 } }, damage: 1, color: '#fff' });
  const hp = foe.hp;
  g._damageEnemy(foe, 10);
  assert.equal(foe.hp, hp - 10, '10 点伤害没有被减');
  step(g, 1.1);
  assert.equal(foe.hp, hp - 10 - 6);
});

test('飞锯跟着方块：挪动后还在，升级后变多，被合成吃掉的那几片收走', () => {
  const g = make();
  const a = put(g, 3, 'saw', 1);
  put(g, 4, 'saw', 1);
  const c = put(g, 9, 'saw', 1);
  g.update(1 / 60);
  assert.equal(g.drones.length, 3);
  g.move(c.id, 5);
  g.update(1 / 60);
  assert.equal(g.drones.length, 3, '还在半空，飞锯不收');
  step(g, 1);
  assert.equal(c.level, 2);
  assert.ok(!g.board.find(a.id));
  assert.deepEqual(g.drones.map((d) => d.owner), [c.id, c.id]);
});

test('烧死双生孢体：裂出来的幼体没着火', () => {
  const g = make();
  const foe = enemy(g, 'splitter', 9, { hp: 1 });
  g._strike(foe, { from: { burn: { time: 3, dps: 6 } }, damage: 0, color: '#fff' });
  step(g, 0.6);
  assert.ok(foe.dead);
  assert.equal(g.enemies.length, 2);
  assert.ok(g.enemies.every((e) => e.kind === 'runner' && !e.burn));
});
