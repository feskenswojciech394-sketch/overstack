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
  if (extra.row !== undefined) e.y = e.home = extra.row + 0.5;
  return e;
}

test('设置默认：玩法开关和简单模式全关', () => {
  assert.deepEqual(make().settings, { music: true, bag: false, smash: false, stash: false, easy: false, loadout: ['laser', 'plasma', 'repair'], stage: 0, upgrades: {} });
});

test('抽牌：每包里编队的几种各一块', () => {
  const g = make({ bag: true });
  const n = g.types.length;
  for (let pack = 0; pack < 20; pack++) {
    g.pack = [];
    assert.equal(new Set(Array.from({ length: n }, () => g._nextType())).size, n);
  }
});

test('队列只发编队里的模块；一路通关就全齐了', () => {
  const kinds = (loadout) => { const g = make({ loadout }); return [...new Set(Array.from({ length: 500 }, () => g._nextType()))].sort(); };
  const all = Game.modules(CONFIG, CONFIG.stages.length);
  assert.deepEqual(all.slice().sort(), CONFIG.blocks.filter((t) => !t.special).map((t) => t.id).sort());
  assert.equal(new Set(all).size, all.length, '没有重复给的');
  assert.deepEqual(kinds(all), all.slice().sort());
  assert.deepEqual(kinds(['laser', 'mine', 'emp']), ['emp', 'laser', 'mine']);
  assert.deepEqual(Game.modules(CONFIG, 0), CONFIG.loadout.initial);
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
  put(g, 4, 'plasma'); put(g, 5, 'plasma');
  const c = put(g, 9, 'plasma');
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
  const g = make();
  put(g, 5, 'repair'); put(g, 5, 'laser');
  put(g, 3, 'laser'); put(g, 4, 'laser');
  g.board.get(5, 0).hp = 1;
  enemy(g, 'ground', 6.5, { hp: 9999 });
  step(g, 2);
  assert.equal(g.stats.activated, 1);
  assert.equal(g.board.get(4, 0).level, 1, '塌落触发，合成在中间那列');
});

test('水母微微起伏着慢慢往前飘：不换行，平均速度不变，比地面怪慢', () => {
  const g = make();
  const { bob, speed } = CONFIG.enemies.jelly;
  const e = enemy(g, 'jelly', 13, { row: 5 });
  step(g, 1); // 先从出场高度滑进起伏的节奏
  const [ys, x0] = [[], e.x];
  for (let i = 0; i < Math.round(bob.period * 120); i++) { g._updateEnemies(1 / 60); ys.push(e.y); assert.equal(e.row, 5); }
  assert.ok(Math.abs(Math.max(...ys) - Math.min(...ys) - bob.height * 2) < 0.02);
  assert.ok(bob.height <= 0.2 && speed < CONFIG.enemies.ground.speed);
  assert.ok(Math.abs(x0 - e.x - speed * bob.period * 2) < 0.1);
});

test('水母：靠近方块先蓄力再俯冲，炸到一片，离得越远伤得越轻；够不着就飞到基地', () => {
  const { dive, blast, baseDamage } = CONFIG.enemies.jelly;
  const g = make();
  const near = put(g, 6, 'laser');
  const behind = put(g, 5, 'plasma');
  const far = put(g, 2, 'laser');
  const e = enemy(g, 'jelly', 9, { row: 2 });
  while (!e.charge) g.update(1 / 60);
  assert.ok(e.x > 7, '隔着一段就停下');
  assert.deepEqual(e.aims, [{ x: 6.5, y: 0.5 }], '先告诉玩家要撞哪');
  const { x } = e;
  step(g, dive.delay * 0.8);
  assert.equal(e.x, x);
  step(g, 2);
  assert.ok(e.dead && g.events.some((v) => v.type === 'dive') && g.events.some((v) => v.type === 'blast' && v.range === blast.radius));
  const [a, b] = [near, behind].map((o) => o.maxHp - o.hp);
  assert.ok(a > blast.damage * 0.8 && a <= blast.damage && b > 0 && b < a);
  assert.equal(far.hp, far.maxHp);

  const over = enemy(g, 'jelly', 4, { row: 5 });
  step(g, 6);
  assert.ok(over.dead);
  assert.equal(g.baseHp, CONFIG.base.hp - baseDamage);
});

test('俯冲到一半目标没了：换附近的；附近也没有就飞回原来的高度', () => {
  const g = make();
  const b = put(g, 6, 'laser');
  const e = enemy(g, 'jelly', 8, { row: 2 });
  while (!e.diving) g.update(1 / 60);
  step(g, 0.3);
  g.board.remove(6, 0);
  step(g, 1.5);
  assert.ok(!e.dead && !e.diving && Math.abs(e.y - 2.5) < 0.2);
  assert.ok(!g.board.find(b.id));
});

test('防空只打空中；激光打地面', () => {
  const g = make();
  put(g, 5, 'flak', 1);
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

test('维修：每次修范围内伤得最重的一块，不修自己；灰块什么都不做', () => {
  const g = make();
  const healer = put(g, 5, 'repair', 1);
  const worst = put(g, 6, 'laser');
  const light = put(g, 4, 'laser');
  const far = put(g, 9, 'laser');
  Object.assign(worst, { hp: 10 });
  Object.assign(light, { hp: 80 });
  Object.assign(healer, { hp: 10 });
  Object.assign(far, { hp: 10 });
  g.update(1 / 60);
  const { amount } = g._statsOf({ type: 'repair', level: 1 });
  assert.deepEqual([worst.hp, light.hp, healer.hp, far.hp], [10 + amount, 80, 10, 10]);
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

test('机器人每关打 4 局：都能结束，数值不坏，整体有输有赢，记录齐全', () => {
  let wins = 0;
  const games = CONFIG.stages.length * 4;
  CONFIG.stages.forEach((s, stage) => {
    for (let seed = 1; seed <= 4; seed++) {
      const loadout = [...new Set([...CONFIG.loadout.initial, ...Game.modules(CONFIG, stage).slice(-2)])];
      const g = make({ stage, loadout }, seed);
      const bot = new Bot(g);
      while (!g.over && g.time < 600) {
        bot.update(1 / 30);
        g.update(1 / 30);
        g.events.length = 0;
        for (const e of g.enemies) assert.ok([e.x, e.y, e.hp, e.shield].every(Number.isFinite) && e.hp <= e.maxHp, `${e.kind} 数值坏了`);
      }
      assert.ok(g.over, `${s.name} 种子 ${seed} 没有结束`);
      if (g.phase !== 'won') continue;
      wins++;
      assert.ok(g.stars >= 1 && g.stars <= 3);
      assert.equal(g.stats.waves.length, s.waves.length);
      assert.ok(g.time > 120 && g.time < 540, `${s.name} 种子 ${seed} 用时 ${g.time}`);
    }
  });
  assert.ok(wins >= games * 0.2 && wins < games, `胜 ${wins}/${games}`);
});

test('路障：自己攒，不进随机队列，投下就是 1 级', () => {
  const { initial, max, cooldown } = CONFIG.skills.barrier;
  const g = make({ loadout: Game.modules(CONFIG, 9) });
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

test('路障扛得住：同一群怪啃，撑的时间是普通灰块的三倍以上；三块相连会升级', () => {
  const survive = (type, level) => {
    const g = make();
    const b = put(g, 6, type, level);
    for (let i = 0; i < 6; i++) enemy(g, 'ground', 8);
    let t = 0;
    while (g.board.find(b.id) && t < 120) { step(g, 0.1); t += 0.1; }
    return t;
  };
  assert.ok(survive('barrier', 1) > survive('laser', 0) * 3);
  const g = make();
  put(g, 5, 'barrier', 1); put(g, 6, 'barrier', 1);
  g.place('barrier', 7);
  step(g, 1);
  assert.equal(g.board.get(7, 0).level, 2);
  assert.equal(g.activeCount(), 0, '路障不算进激活数');
  assert.equal(g.hasAttackers(), false);
});

test('水母正面撞一次约扣普通灰块三分之一的血', () => {
  const ratio = CONFIG.enemies.jelly.blast.damage / CONFIG.blocks[0].hp;
  assert.ok(ratio > 0.25 && ratio < 0.45, `实际 ${ratio}`);
});

test('升级回满血；一个高一级的顶两三个低一级的，射程更远', () => {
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
  // 升级主要涨射速和射程，单发伤害只涨一点，模块的分工才不会被等级抹平
  const at = (type, level) => g._statsOf({ type, level });
  for (let level = 2; level <= 5; level++) {
    const [low, high] = [at('plasma', level - 1), at('plasma', level)];
    const gain = (high.damage / high.cooldown) / (low.damage / low.cooldown);
    assert.ok(gain > 2.2 && gain < 3.5, `${level} 级总输出是上一级的 ${gain} 倍`);
    assert.ok(high.damage < low.damage * 1.3 && high.range > low.range + 1);
  }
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

test('蚀酸炮体隔着几格停下，射程内随便挑一块打，墙后也躲不掉；边打边逼近', () => {
  const g = make();
  const blocks = [3, 4, 5].flatMap((c) => [put(g, c, 'laser'), put(g, c, 'plasma')]);
  const wall = put(g, 6, 'barrier', 1);
  for (const b of [...blocks, wall]) b.hp = b.maxHp = 1e6;
  const e = enemy(g, 'spitter', 10);
  step(g, 3);
  assert.ok(e.x > 7 + e.radius + 1, '隔着几格');
  const { x } = e;
  step(g, 30);
  assert.ok(e.x < x);
  assert.ok(blocks.filter((b) => b.hp < b.maxHp).length >= 3 && wall.hp < wall.maxHp);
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

test('投孢翼体从最高处飞过，炸下面的列顶；防空能打它', () => {
  const g = make();
  const blocks = [3, 4, 5, 6, 7].map((c) => put(g, c, 'plasma'));
  const e = enemy(g, 'bomber', 8.5);
  step(g, 5);
  assert.equal(e.row, 6);
  assert.ok(blocks.some((b) => b.hp < b.maxHp));
  put(g, 1, 'flak', 1);
  const hp = e.hp;
  step(g, 1);
  assert.ok(e.hp < hp || e.dead);
});

test('每波预告没见过的敌人；前面关卡见过的不再预告；全部种类都会出场', () => {
  const fresh = CONFIG.stages.flatMap((_, stage) => {
    const g = make({ stage });
    return g.waves.flatMap(() => { g._startWave(); return g.events.at(-1).fresh; });
  });
  assert.deepEqual(fresh.sort(), Object.keys(CONFIG.enemies).sort());
});

test('保底：差一块能合成的种类最多白等 3 块，没有输出时只等 1 块', () => {
  for (const [phase, wait] of [['prep', CONFIG.queue.pityWait], ['wave', CONFIG.queue.pityWaitNoAttack]]) {
    const g = make();
    g.rng = () => 0.99; // 纯随机的话永远是维修
    g.phase = phase;
    g.queue = [];
    put(g, 3, 'laser'); put(g, 4, 'laser');
    const dealt = Array.from({ length: wait + 1 }, () => { g._deal(); return g.queue.at(-1).type; });
    assert.deepEqual(dealt, [...Array(wait).fill('repair'), 'laser']);
  }
});

test('简单模式的补给：方块被打掉，下一块更快到；平时不变', () => {
  for (const easy of [true, false]) {
    const g = make({ easy });
    put(g, 5, 'laser').hp = 1;
    const before = g.dealTimer;
    g._damageBlock(5, 0, 10);
    assert.equal(g.dealTimer, before - (easy ? CONFIG.easy.supplyPerLoss : 0));
  }
});

test('简单模式的失败支援：连输越多敌人越弱，有上限；平时输几次都一样', () => {
  const { step: cut, max } = CONFIG.easy.retry;
  const foe = (settings) => { const g = make({ easy: true, ...settings }); return { hp: enemy(g, 'brute', 8).hp, harm: g._enrage() }; };
  const full = foe({});
  assert.equal(full.harm, 1);
  const two = foe({ retries: 2 });
  assert.ok(Math.abs(two.hp / full.hp - (1 - cut * 2)) < 0.01);
  assert.equal(two.harm, 1 - cut * 2);
  assert.deepEqual(foe({ retries: 99 }), foe({ retries: max }));
  assert.deepEqual(foe({ retries: 'x' }), full);
  assert.deepEqual(foe({ retries: 3, easy: false }), full);
});

test('最后防线：基地跌到一半时推回敌人、削血、补满队列，每局只有一次；平时没有', () => {
  const hard = make();
  hard.baseHp = 1;
  assert.equal(hard._lastStand(), false);
  const g = make({ easy: true });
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
  put(g, 5, 'plasma');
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
  for (const col of [6, 7]) put(g, col, 'plasma', 1);
  g.move(put(g, 11, 'plasma', 1).id, 8);
  step(g, 1);
  assert.deepEqual([g.stats.activated, g.stats.upgraded, g.stats.merges], [1, 1, { 3: 1, 5: 1 }]);
});

// ---------- 每种武器的专长 ----------

test('激光：几级就几道光束，各照各的；照够时间歇一会儿；打甲壳像挠痒', () => {
  const g = make();
  put(g, 5, 'laser', 3);
  const foes = [7.5, 8, 8.5, 9].map((x) => enemy(g, 'ground', x, { hp: 1e6, maxHp: 1e6 }));
  g.update(1 / 60);
  assert.equal(g.beams.length, 3);
  step(g, 1);
  assert.equal(foes.filter((e) => e.hp < e.maxHp).length, 3);

  const one = make();
  put(one, 5, 'laser', 1);
  const foe = enemy(one, 'ground', 7, { hp: 1e6, maxHp: 1e6 });
  const { beam, cooldown, damage } = one._statsOf({ type: 'laser', level: 1 });
  step(one, beam.time + 0.1);
  assert.equal(one.beams.length, 0, '照完了');
  assert.ok(Math.abs(foe.maxHp - foe.hp - damage * beam.time) < 1e-6);
  step(one, cooldown);
  assert.equal(one.beams.length, 1, '歇完接着照');

  const dealt = (kind) => {
    const h = make();
    put(h, 5, 'laser', 3);
    const e = enemy(h, kind, 8, { hp: 1e6, maxHp: 1e6 });
    step(h, 3);
    return e.maxHp - e.hp;
  };
  assert.ok(dealt('brute') < dealt('ground') / 2);
});

test('等离子：打中的吃满，旁边的吃一部分', () => {
  const g = make();
  put(g, 5, 'plasma', 1);
  const [a, b, c] = [8, 8.6, 11.5].map((x) => enemy(g, 'ground', x));
  for (let i = 0; i < 90 && a.hp === a.maxHp; i++) g.update(1 / 60);
  const { damage, spill } = g._statsOf({ type: 'plasma', level: 1 });
  assert.ok(Math.abs(a.maxHp - a.hp - damage) < 1e-9 && Math.abs(b.maxHp - b.hp - damage * spill) < 1e-9);
  assert.equal(c.hp, c.maxHp);
});

test('高斯：瞄血最多的，一炮打穿整条直线，无视甲壳和护膜', () => {
  const g = make();
  put(g, 3, 'gauss', 1);
  const line = [enemy(g, 'ground', 6), enemy(g, 'brute', 9)];
  const above = enemy(g, 'jelly', 7, { row: 4 });
  line[1].shield = line[1].maxShield = 100;
  g.update(1 / 60);
  const { damage, spill } = g._statsOf({ type: 'gauss', level: 1 });
  const [passed, aimed] = line.map((e) => e.maxHp - e.hp);
  assert.ok(Math.abs(aimed - damage) < 1e-9 && Math.abs(passed - damage * spill) < 1e-9, '瞄准的吃满，路上的吃一部分');
  assert.equal(line[1].shield, 100);
  assert.equal(above.hp, above.maxHp);
});

test('护膜先挨打，打破那一下不漏伤害；甲壳减伤对护膜无效', () => {
  const g = make();
  const e = enemy(g, 'brute', 9);
  e.shield = e.maxShield = 10;
  g._damageEnemy(e, 6);
  g._damageEnemy(e, 50);
  assert.deepEqual([e.shield, e.hp], [0, e.maxHp]);
  assert.ok(g.events.some((ev) => ev.type === 'foeShieldBreak'));
  g._damageEnemy(e, 50);
  assert.ok(e.hp < e.maxHp);
});

test('结膜母体：给身边同伴套护膜，不套同类和远处的；瘫痪时停下', () => {
  const g = make();
  const { aura } = CONFIG.enemies.warden;
  const [m, other] = [enemy(g, 'warden', 11), enemy(g, 'warden', 11.5)];
  other.shield = other.maxShield = 0;
  m.stun = 0.5;
  other.aura = 99;
  const near = enemy(g, 'ground', 10);
  const far = enemy(g, 'ground', 11 + aura.range + 1);
  step(g, 0.2);
  assert.equal(near.shield, 0);
  step(g, 0.5);
  assert.equal(near.shield, Math.round(near.maxHp * aura.ratio));
  assert.deepEqual([far.shield, other.shield], [0, 0]);
});

test('电磁：不扣血，清掉护膜并瘫痪；瘫痪后有一段免疫；没有可电的就不放', () => {
  const g = make();
  const t = g._statsOf({ type: 'emp', level: 1 });
  put(g, 5, 'emp', 1);
  const foes = Array.from({ length: t.targets + 1 }, (_, i) => enemy(g, 'ground', 8 + i * 0.3));
  const last = foes[t.targets];
  last.shield = last.maxShield = 20;
  g.update(1 / 60);
  assert.equal(last.shield, 0, '先电有护膜的');
  assert.equal(foes.filter((e) => e.stun > 0).length, t.targets);
  assert.ok(foes.every((e) => e.hp === e.maxHp));
  const { x } = last;
  step(g, t.stun - 0.1);
  assert.equal(last.x, x, '瘫痪时不动');
  g._damageEnemy(last, 10);
  assert.ok(Math.abs(last.maxHp - last.hp - 10 * (1 + t.expose)) < 1e-9, '瘫痪时多受伤害');
  step(g, 0.3);
  assert.ok(last.x < x);
  g.events.length = 0;
  g.board.get(5, 0).timer = 0;
  for (const e of foes) e.immune = 5;
  g.update(1 / 60);
  assert.ok(!g.events.some((e) => e.type === 'emp'));
  assert.equal(g._statsOf({ type: 'emp', level: 3 }).targets, t.targets + 4);
  assert.ok(!g.hasAttackers(), '只有电磁不算有输出');
});

test('拦截平时打怪，敌弹飞来时拦下', () => {
  const g = make();
  const guard = put(g, 5, 'guard', 1);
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

test('地雷提前在墙外布雷，有上限；地面怪踩到才炸，飞行的不触发', () => {
  const g = make();
  put(g, 5, 'mine', 1);
  step(g, 20);
  const { stock } = CONFIG.blocks.find((t) => t.id === 'mine');
  assert.equal(g.mines.length, stock);
  assert.ok(g.mines.every((m) => m.x > 6));
  enemy(g, 'jelly', 12, { row: 3 });
  step(g, 2);
  assert.equal(g.mines.length, stock);
  const foe = enemy(g, 'ground', 13);
  for (let i = 0; i < 600 && foe.hp === foe.maxHp; i++) g.update(1 / 60);
  assert.ok(foe.hp < foe.maxHp);
});

test('地雷会算提前量：雷不会全落在走动的敌人身后，占满名额停摆', () => {
  for (let seed = 1; seed <= 10; seed++) {
    const g = make({}, seed);
    put(g, 5, 'mine', 3);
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

test('地雷的方块没了，布下的雷还在；方块砸在雷上，雷就地引爆', () => {
  const g = make();
  put(g, 5, 'mine', 1);
  step(g, 10);
  const [{ x }] = g.mines;
  g.board.remove(5, 0);
  step(g, 1);
  assert.equal(g.mines.length, 2);
  put(g, Math.floor(x), 'laser');
  g.update(1 / 60);
  assert.ok(g.mines.every((m) => Math.floor(m.x) !== Math.floor(x)));
});

test('无人机：几级几架，追着敌人切；方块没了无人机也没了', () => {
  const g = make();
  put(g, 5, 'drone', 2);
  g.update(1 / 60);
  assert.equal(g.drones.length, 2);
  const foe = enemy(g, 'jelly', 9, { row: 3 });
  step(g, 1.5);
  assert.ok(foe.dead || foe.hp < foe.maxHp);
  g.board.remove(5, 0);
  g.update(1 / 60);
  assert.equal(g.drones.length, 0);
});

test('无人机跟着方块：挪动后还在，升级后变多，被合成吃掉的那几架收走', () => {
  const g = make();
  const a = put(g, 3, 'drone', 1);
  put(g, 4, 'drone', 1);
  const c = put(g, 9, 'drone', 1);
  g.update(1 / 60);
  assert.equal(g.drones.length, 3);
  g.move(c.id, 5);
  g.update(1 / 60);
  assert.equal(g.drones.length, 3, '还在半空，无人机不收');
  step(g, 1);
  assert.equal(c.level, 2);
  assert.ok(!g.board.find(a.id));
  assert.deepEqual(g.drones.map((d) => d.owner), [c.id, c.id]);
});

// ---------- 星星和强化 ----------

test('星星：没守住 0 颗；守住 1 颗，血量够、丢得少各加 1 颗；路障被打掉不算丢', () => {
  const g = make();
  assert.equal(g.stars, 0);
  g.phase = 'won';
  assert.equal(g.stars, 3);
  g.baseHp = 1;
  assert.equal(g.stars, 2);
  g.stats.lost = g.lostCap;
  assert.equal(g.stars, 2);
  g.stats.lost++;
  assert.equal(g.stars, 1);
  const h = make();
  put(h, 5, 'barrier', 1);
  put(h, 6, 'laser');
  h._damageBlock(5, 0, 1e9);
  h._damageBlock(6, 0, 1e9);
  assert.equal(h.stats.lost, 1);
});

test('强化：血量、威力、射程变高，冷却变短；没强化的不变', () => {
  const { max, step: each } = CONFIG.upgrade;
  const full = max * each;
  const [a, b] = [make(), make({ upgrades: { plasma: max } })];
  const s = (g, type) => g._statsOf({ type, level: 2 });
  for (const key of ['damage', 'range']) assert.ok(Math.abs(s(b, 'plasma')[key] / s(a, 'plasma')[key] - (1 + full)) < 1e-9);
  assert.ok(Math.abs(s(b, 'plasma').cooldown / s(a, 'plasma').cooldown - (1 - full)) < 1e-9);
  assert.equal(b._maxHp('plasma', 0), Math.round(CONFIG.blocks.find((b) => b.id === 'plasma').hp * (1 + full)));
  assert.deepEqual(s(b, 'laser'), s(a, 'laser'));
});

test('激光照着敌人时被挪远：立刻断开，不会隔空再打一下', () => {
  const g = make();
  const laser = put(g, 6, 'laser', 1);
  const { range, beam } = g._statsOf(laser);
  const foe = enemy(g, 'ground', 6.5 + range - 0.5);
  g.freezeLeft = 99;
  g.update(1 / 60);
  while (laser.beams[0].tick < beam.tick - 1.5 / 60) g.update(1 / 60); // 停在下一次结算的前一步
  const { hp } = foe;
  assert.ok(g.move(laser.id, 0));
  step(g, 2);
  assert.equal(foe.hp, hp);
  assert.equal(g.beams.length, 0);
});

test('强化次数是坏值时当 0，超过上限按上限，不认识的模块忽略', () => {
  const hp = (upgrades) => make({ upgrades })._maxHp('laser', 1);
  const { max } = CONFIG.upgrade;
  for (const bad of [undefined, null, {}, { laser: 'x' }, { laser: -3 }, { laser: NaN }, { 没有这种: 2 }]) assert.equal(hp(bad), hp({}));
  assert.equal(hp({ laser: 99 }), hp({ laser: max }));
  assert.ok(make({ upgrades: { laser: 99 } })._statsOf({ type: 'laser', level: 1 }).cooldown > 0);
});

test('维修：没有要修的方块时一点点补基地，满了就停', () => {
  const g = make();
  put(g, 5, 'repair', 1);
  const healer = g.board.get(5, 0);
  const stats = g._statsOf(healer);
  g.baseHp = CONFIG.base.hp - 1;
  const mend = (times) => { for (let i = 0; i < times; i++) g._mend(healer, stats, 5.5, 0.5); };
  mend(Math.floor(0.8 / stats.base));
  assert.equal(g.baseHp, CONFIG.base.hp - 1, '攒够才加');
  mend(Math.ceil(0.4 / stats.base));
  assert.equal(g.baseHp, CONFIG.base.hp);
  assert.equal(g._mend(healer, stats, 5.5, 0.5), false, '满了就停');
});

// ---------- 新敌人 ----------

const tough = (b) => { b.hp = b.maxHp = 1e6; return b; };
const events = (g, type) => g.events.filter((e) => e.type === type);

test('强化型：血、伤害、体型按倍率涨，自带护膜；种类名还是原来的，不当新敌人介绍', () => {
  const { elite, enemies } = CONFIG;
  const g = make();
  const [a, b] = [enemy(g, 'ground', 9), enemy(g, 'ground+', 9)];
  assert.deepEqual([b.kind, b.elite, a.elite], ['ground', true, false]);
  assert.ok(Math.abs(b.maxHp / a.maxHp - elite.hp) < 0.02);
  assert.equal(b.shield, Math.round(b.maxHp * elite.shield));
  assert.ok(Math.abs(b.radius - enemies.ground.radius * elite.scale) < 1e-9);
  const bite = (kind) => {
    const h = make();
    const w = tough(put(h, 5, 'laser'));
    enemy(h, kind, 6.6);
    step(h, 3);
    return w.maxHp - w.hp;
  };
  assert.ok(Math.abs(bite('ground+') / bite('ground') - elite.damage) < 0.35);

  const h = make();
  h.waves = [{ name: '一', enemies: { ground: 1 }, duration: 5, bursts: 1, hpMul: 1 }, { name: '二', enemies: { 'ground+': 1, 'popper+': 1, popper: 1 }, duration: 5, bursts: 1, hpMul: 1 }];
  h._startWave();
  h._startWave();
  assert.deepEqual(h.events.at(-1).fresh, ['popper']);
  assert.equal(h.events.at(-1).name, '二');
});

test('范围近战：正面吃满，波及的只吃一部分；够得着墙后面才伤得到，太远的没事', () => {
  const hit = (reach) => {
    const g = make();
    g.cfg = { ...CONFIG, enemies: { ...CONFIG.enemies, ground: { ...CONFIG.enemies.ground, biteDamage: 10, sweep: { reach, ratio: 0.5 } } } };
    const blocks = [[7, 'plasma'], [7, 'laser'], [6, 'laser'], [3, 'laser']].map(([c, type]) => tough(put(g, c, type)));
    enemy(g, 'ground', 8.6);
    step(g, 6);
    return blocks.map((b) => b.maxHp - b.hp);
  };
  const [short, long] = [hit(1.2), hit(2.2)];
  assert.ok(short[0] > 0);
  assert.deepEqual(short, [short[0], short[0] / 2, 0, 0]);
  assert.deepEqual(long, [short[0], short[0] / 2, short[0] / 2, 0]);
  assert.ok(CONFIG.enemies.brute.sweep.reach > CONFIG.enemies.brute.radius + 1.25, '巨兽一定扫得到墙后一格');
});

test('爆腹甲虫：贴到墙前引信烧完才炸，炸到墙后；烧完前打死或电到就没事', () => {
  const { fuse, damage, radius } = CONFIG.enemies.popper.burst;
  const scene = () => {
    const g = make();
    const blocks = [6, 5, 3].map((c) => tough(put(g, c, 'laser')));
    const e = enemy(g, 'popper', 7.4);
    while (!e.charge) g.update(1 / 60);
    return { g, blocks, e };
  };
  const a = scene();
  step(a.g, fuse * 0.8);
  assert.ok(a.blocks.every((b) => b.hp === b.maxHp));
  step(a.g, fuse * 0.4);
  assert.ok(a.e.dead && events(a.g, 'burst')[0].range === radius);
  assert.deepEqual(a.blocks.map((b) => b.maxHp - b.hp), [damage, damage, 0]);

  const b = scene();
  b.g._damageEnemy(b.e, 1e6);
  step(b.g, fuse * 2);
  assert.equal(events(b.g, 'burst').length, 0);

  const c = scene();
  c.g._zap(c.g._statsOf({ type: 'emp', level: 1 }), 5, 0.5, [c.e]);
  assert.equal(c.e.charge, 0);
  step(c.g, c.e.stun + fuse * 0.5);
  assert.equal(events(c.g, 'burst').length, 0, '瘫痪后引信从头烧');
});

test('黏囊水母：粘住的方块不开火、不合成，预览也不算它；黏液干了自动合成', () => {
  const g = make();
  const blocks = [5, 6, 7].map((c) => put(g, c, 'plasma'));
  const gun = put(g, 5, 'laser', 1);
  const { goo } = CONFIG.enemies.slime;
  g._blast(enemy(g, 'slime', 7.5, { row: 1 }), CONFIG.enemies.slime);
  g.enemies = [];
  assert.ok(blocks[1].goo > 0 && blocks[2].goo > 0 && blocks.every((b) => b.hp > 0));
  assert.equal(events(g, 'goo').length, 1);
  gun.goo = goo;
  const foe = enemy(g, 'brute', 9, { hp: 1e6, maxHp: 1e6, x: 9 });
  g.freezeLeft = goo - 1;
  assert.equal(g.board.preview(8, 'plasma').merge, false);
  step(g, goo - 1);
  assert.equal(foe.hp, foe.maxHp, '粘着的炮不开火');
  assert.ok(blocks.every((b) => b.level === 0));
  g.enemies = [];
  step(g, 2);
  assert.equal(g.stats.activated, 1, '黏液干了自动合');
  assert.ok(!(gun.goo > 0));
});

test('噬能飞虱：绕过路障叮后面的模块，吸多少回多少；各叮各的；方块没了换一块', () => {
  const g = make();
  tough(put(g, 7, 'barrier', 1));
  const [a, b] = [5, 4].map((c) => tough(put(g, c, 'laser')));
  const bugs = [0, 1].map(() => enemy(g, 'leech', 9, { row: 3, hp: 5 }));
  step(g, 7);
  assert.ok(bugs.every((e) => e.latched));
  assert.notEqual(bugs[0].prey, bugs[1].prey, '各叮各的');
  assert.ok(a.hp < a.maxHp && b.hp < b.maxHp, `${a.maxHp - a.hp} ${b.maxHp - b.hp}`);
  assert.ok(bugs.every((e) => e.hp > 5 && e.hp <= e.maxHp));
  const [one, two] = bugs;
  g.enemies = [one];
  const mine = g.board.find(one.prey);
  g.board.remove(mine.col, mine.row);
  g.update(1 / 60);
  assert.equal(one.latched, null, '方块没了先松口');
  step(g, 5);
  assert.ok(one.latched && one.prey === two.prey, '换了一块');
});

test('噬能飞虱：叮着的方块被挪走就松口，不隔空吸；瘫痪也松口，冰冻时停下但不松', () => {
  const g = make();
  const b = tough(put(g, 4, 'laser'));
  const e = enemy(g, 'leech', 6, { row: 2 });
  step(g, 4);
  assert.ok(e.latched);
  g.freeze();
  const { hp } = b;
  step(g, 1);
  assert.ok(e.latched && b.hp === hp);
  g.freezeLeft = 0;
  g._zap(g._statsOf({ type: 'emp', level: 1 }), 4, 0.5, [e]);
  assert.equal(e.latched, null);
  step(g, e.stun + 3);
  assert.ok(e.latched);
  const before = b.hp;
  g.move(b.id, 12);
  step(g, 0.3);
  assert.equal(e.latched, null);
  step(g, 2);
  assert.ok(b.hp >= before - 20, '挪远了追不上');
});

test('浮囊巢体：停在远处蓄力，放两枚打不同方块的追踪弹；一个目标只放一枚；慢慢逼近', () => {
  const { missile } = CONFIG.enemies.floater;
  for (const n of [1, 3]) {
    const g = make();
    const blocks = Array.from({ length: n }, (_, i) => tough(put(g, 4 + i, 'laser')));
    const e = enemy(g, 'floater', 10, { row: 4 });
    for (let i = 0; i < 1200 && !e.charge; i++) g.update(1 / 60);
    assert.equal(e.aims.length, Math.min(n, missile.count));
    const aimed = e.aims.map((a) => g.board.get(Math.floor(a.x), Math.floor(a.y)));
    step(g, missile.windup + 0.05);
    assert.deepEqual(g.foeShots.map((s) => [s.homing, s.target]), aimed.map((b) => [true, b.id]), '蓄力时锁的就是要打的');
    assert.equal(events(g, 'foeLaunch').length, Math.min(n, missile.count));
    const { x } = e;
    step(g, 4);
    assert.deepEqual(blocks.filter((b) => b.hp < b.maxHp).length, Math.min(n, missile.count));
    step(g, 40);
    assert.ok(e.x < x - 1 && !e.dead, '越打越近，不会永远够不着');
  }
});

test('追踪弹：目标没了改找最近的，场上空了就消失；拦截能打掉', () => {
  const shot = (g, target) => { const s = { x: 11, y: 5, tx: 0, ty: 0, col: 0, row: 0, kind: 'floater', damage: 30, speed: 3, homing: true, target, age: 0, dx: -0.5, dy: 0.87 }; g.foeShots.push(s); return s; };
  const g = make();
  const other = put(g, 6, 'laser');
  const s = shot(g, 12345);
  g.update(1 / 60);
  assert.equal(s.target, other.id);
  assert.ok(Math.abs(Math.hypot(s.dx, s.dy) - 1) < 1e-9);
  step(g, 4);
  assert.equal(other.maxHp - other.hp, 30);
  assert.equal(g.foeShots.length, 0);
  shot(g, other.id);
  g.board.remove(6, 0);
  step(g, 0.1);
  assert.equal(g.foeShots.length, 0);

  const h = make();
  const guard = put(h, 6, 'guard', 1);
  shot(h, guard.id);
  step(h, 5);
  assert.equal(h.stats.intercepted, 1);
  assert.equal(guard.hp, guard.maxHp);
});

test('三瞳柱兽：蓄力后同时照三块不同的方块，照着时不走；冰冻、瘫痪会断；减伤对高斯无效', () => {
  const { rays, resist } = CONFIG.enemies.tripod;
  const g = make();
  const blocks = [3, 4, 5, 6].map((c) => tough(put(g, c, 'laser')));
  const e = enemy(g, 'tripod', 9);
  const ready = () => { for (let i = 0; i < 900 && !e.rays.length; i++) g.update(1 / 60); };
  ready();
  assert.equal(e.rays.length, rays.count);
  assert.equal(new Set(e.rays.map((r) => r.x)).size, rays.count);
  const { x } = e;
  step(g, rays.time);
  assert.deepEqual([e.x, e.rays.length], [x, 0]);
  assert.equal(blocks.filter((b) => b.hp < b.maxHp).length, rays.count);
  const hurt = blocks.find((b) => b.hp < b.maxHp);
  assert.ok(Math.abs(hurt.maxHp - hurt.hp - rays.dps * rays.time) < 1e-6);
  ready();
  g.freeze();
  assert.deepEqual(e.rays, []);
  g.freezeLeft = 0;
  ready();
  g._zap(g._statsOf({ type: 'emp', level: 1 }), 5, 0.5, [e]);
  assert.deepEqual([e.rays.length, e.charge, e.shield], [0, 0, 0]);
  Object.assign(e, { stun: 0, hp: e.maxHp });
  g._damageEnemy(e, 10);
  assert.ok(Math.abs(e.maxHp - e.hp - 10 * resist) < 1e-9);
  g._damageEnemy(e, 10, true);
  assert.ok(Math.abs(e.maxHp - e.hp - 10 * resist - 10) < 1e-9);
});

test('巢主：登场和倒下有通知，一轮打六下、在几块里轮着打；给同伴回血但不给自己回', () => {
  const { volley, mend } = CONFIG.enemies.boss;
  const g = make();
  const blocks = [5, 6].map((c) => tough(put(g, c, 'laser')));
  const e = enemy(g, 'boss', 9.5);
  assert.equal(g.boss, e);
  assert.equal(events(g, 'boss').length, 1);
  const pal = enemy(g, 'ground', 10, { hp: 1, speed: 0 });
  e.hp -= 100;
  g.update(1 / 60);
  assert.equal(pal.hp, 1 + pal.maxHp * mend.ratio);
  assert.equal(e.hp, e.maxHp - 100);
  for (let i = 0; i < 900 && !events(g, 'strike').length; i++) g.update(1 / 60);
  step(g, volley.gap * volley.count);
  assert.equal(events(g, 'strike').length, volley.count);
  const lost = blocks.map((b) => b.maxHp - b.hp);
  assert.ok(lost[1] >= volley.damage * 3 && Math.abs(lost[0] - volley.damage * 3) < 1e-6, '两块各挨三下');
  g._damageEnemy(e, 1e9);
  g._damageEnemy(e, 1e9);
  assert.equal(events(g, 'bossDown').length, 1);
  assert.equal(g.boss, null);
});

test('电磁对巢主一次只削一部分护膜，削完才破；别的敌人照旧一下清光', () => {
  const g = make();
  const [boss, pal] = [enemy(g, 'boss', 9), enemy(g, 'tripod', 9)];
  const t = g._statsOf({ type: 'emp', level: 1 });
  const strip = t.bossStrip ?? 0.35;
  assert.ok(strip > 0 && strip < 1);
  g._zap(t, 5, 0.5, [boss, pal]);
  assert.equal(pal.shield, 0);
  assert.ok(Math.abs(boss.shield - boss.maxShield * (1 - strip)) < 1e-6 && boss.stun > 0);
  assert.equal(events(g, 'foeShieldBreak').length, 1);
  for (let i = 1; i < Math.ceil(1 / strip); i++) g._zap(t, 5, 0.5, [boss]);
  assert.equal(boss.shield, 0);
  assert.equal(boss.hp, boss.maxHp);
  assert.equal(events(g, 'foeShieldBreak').length, 2);
});

test('几个电磁轮流电，巢主照样能出手和逼近，不会被锁死', () => {
  const g = make();
  tough(put(g, 7, 'barrier', 1));
  for (const c of [5, 6]) for (let i = 0; i < 3; i++) tough(put(g, c, 'emp', 1));
  const e = enemy(g, 'boss', 10.8);
  step(g, 25);
  const { x } = e;
  assert.ok(events(g, 'emp').length > 3 && events(g, 'strike').length >= 12, `${events(g, 'emp').length} ${events(g, 'strike').length}`);
  step(g, 50);
  assert.ok(e.x < x);
});

test('最后防线会打断蓄力、光束、叮吸和俯冲', () => {
  const g = make({ easy: true });
  tough(put(g, 3, 'laser'));
  const foes = ['tripod', 'leech', 'jelly', 'floater', 'popper', 'boss'].map((k) => enemy(g, k, 6));
  for (const e of foes) Object.assign(e, { charge: 0.5, rays: [{ x: 1, y: 1 }], aims: [{ x: 1, y: 1 }], rayLeft: 1, latched: {}, diving: true, hits: 3, prey: 1 });
  g.baseHp = CONFIG.base.hp / 2;
  assert.ok(g._lastStand());
  for (const e of foes) assert.deepEqual([e.charge, e.rays.length, e.aims.length, e.rayLeft, e.latched, e.diving, e.hits, e.prey], [0, 0, 0, 0, null, false, 0, null], e.kind);
});

test('每种敌人对着不还手的方块，最后都会闯进基地或把方块打没，不会僵住', () => {
  for (const kind of Object.keys(CONFIG.enemies)) {
    const g = make();
    for (const c of [3, 4, 5]) { put(g, c, 'laser'); put(g, c, 'plasma'); }
    g.baseHp = 1e6;
    g.toSpawn = [];
    g.phase = 'none';
    g.queue = [];
    const foes = Array.from({ length: 12 }, () => enemy(g, kind, 12));
    for (let t = 0; t < 400 && foes.some((e) => !e.dead); t += 1 / 20) { g.dealTimer = 9; g.barriers = 0; g.update(1 / 20); }
    assert.ok(foes.every((e) => e.dead), `${kind} 僵住了`);
  }
});

// ---------- 投弹、射线、提前开战 ----------

test('投弹：落下来才炸，空中地面都伤，不伤自己的方块；没解锁、没敌人、冷却中都放不出来', () => {
  const { fall, damage, radius, cooldown } = CONFIG.skills.bomb;
  const g = make();
  assert.equal(g.bomb(8, 1), false, '没有敌人时不浪费');
  const b = put(g, 7, 'laser');
  const [a, c, far] = [enemy(g, 'brute', 8), enemy(g, 'bomber', 8, { row: 1 }), enemy(g, 'brute', 8 + radius + 1.5)];
  g.freezeLeft = 9;
  assert.ok(g.bomb(8, 1));
  assert.equal(g.bomb(8, 1), false);
  assert.equal(g.cooldowns.bomb, cooldown);
  step(g, fall * 0.8);
  assert.equal(a.hp, a.maxHp);
  step(g, fall * 0.4);
  assert.ok(a.hp < a.maxHp && (c.dead || c.hp < c.maxHp));
  assert.deepEqual([far.hp, b.hp], [far.maxHp, b.maxHp]);
  assert.equal(events(g, 'bombHit').length, 1);
  g.wave = g.waves.length - 1;
  assert.equal(g._skillPower(), Math.max(1, g.waves.at(-1).hpMul / 2));
  assert.ok(damage > 0);
});

test('射线：照一整列，一共照满时间，列外的没事；没到那一关用不了，通过关的回头也能用', () => {
  const { time, damage, width } = CONFIG.skills.ray;
  const at = CONFIG.stages.findIndex((s) => s.skill === 'ray');
  assert.ok(at > 0);
  assert.deepEqual(Game.skills(CONFIG, at - 1), ['bomb']);
  assert.deepEqual(Game.skills(CONFIG, at), ['bomb', 'ray']);
  const locked = make();
  enemy(locked, 'ground', 9);
  assert.equal(locked.skillOpen('ray') || locked.ray(9), false);
  const g = make({ stage: 0, cleared: at });
  const [low, high, away] = [enemy(g, 'ground', 9), enemy(g, 'jelly', 9, { row: 5 }), enemy(g, 'ground', 9 + width + 0.6)];
  for (const e of g.enemies) e.hp = e.maxHp = 1e6;
  g.freezeLeft = 99;
  assert.ok(g.ray(9));
  assert.equal(g.rayNow.width, width);
  step(g, time + 0.1);
  assert.equal(g.rayNow, null);
  for (const e of [low, high]) assert.ok(Math.abs(e.maxHp - e.hp - damage * time * g._skillPower()) < 1e-6);
  assert.equal(away.hp, away.maxHp);
});

test('提前开战：立刻开下一波，省下的时间换方块，队列满了不多发；打着的时候不能按', () => {
  const g = make();
  const per = CONFIG.timing.callBonus || 10;
  g.queue = [];
  g.phaseTime = CONFIG.timing.prep - per * 2.5;
  assert.equal(g.nextWave, g.waves[0]);
  assert.ok(g.callWave());
  assert.deepEqual([g.phase, g.wave, g.queue.length, events(g, 'callWave')[0].bonus], ['wave', 0, 2, 2]);
  assert.equal(g.nextWave, g.waves[1]);
  assert.equal(g.callWave(), false);
  const h = make();
  step(h, 5);
  h.callWave();
  assert.ok(h.queue.length <= CONFIG.queue.capacity);
  g.wave = g.waves.length - 1;
  assert.equal(g.nextWave, null);
});

test('第三颗星允许丢的块数每关放宽一点', () => {
  const { lost, lostStep } = CONFIG.stars;
  assert.equal(make().lostCap, lost);
  assert.equal(make({ stage: 4 }).lostCap, lost + lostStep * 4);
});
