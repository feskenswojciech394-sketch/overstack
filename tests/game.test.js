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

test('设置默认：三个玩法开关全关，救场机制开', () => {
  assert.deepEqual(make().settings, { music: true, bag: false, smash: false, stash: false, rescue: true, loadout: ['laser', 'plasma', 'repair'], stage: 0, upgrades: {} });
});

test('抽牌：每包里编队的几种各一块', () => {
  const g = make({ bag: true });
  const n = g.types.length;
  for (let pack = 0; pack < 20; pack++) {
    g.pack = [];
    assert.equal(new Set(Array.from({ length: n }, () => g._nextType())).size, n);
  }
});

test('队列只发编队里的模块；通一关多一批，5 关通完全齐', () => {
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
  const g = make({ rescue: false });
  put(g, 5, 'repair'); put(g, 5, 'laser');
  put(g, 3, 'laser'); put(g, 4, 'laser');
  g.board.get(5, 0).hp = 1;
  enemy(g, 'ground', 6.5, { hp: 9999 });
  step(g, 2);
  assert.equal(g.stats.activated, 1);
  assert.equal(g.board.get(4, 0).level, 1, '塌落触发，合成在中间那列');
});

test('水母一窜一沉：高度和所在的行真的会变，不出场地，平均速度不变', () => {
  const g = make();
  const { bob, speed } = CONFIG.enemies.jelly;
  const e = enemy(g, 'jelly', 13, { row: 5 });
  const [ys, rows, x0] = [[], new Set(), e.x];
  for (let i = 0; i < Math.round(bob.period * 120); i++) { g._updateEnemies(1 / 60); ys.push(e.y); rows.add(e.row); }
  assert.ok(Math.abs(Math.max(...ys) - Math.min(...ys) - bob.height * 2) < 0.05);
  assert.ok(rows.size > 1 && Math.max(...ys) + e.radius < CONFIG.grid.rows + 0.1);
  assert.ok(Math.abs(x0 - e.x - speed * bob.period * 2) < 0.1);
});

test('水母：撞到同高度的方块自爆一次；够不着就飞到基地', () => {
  const g = make();
  for (let i = 0; i < 4; i++) put(g, 6, i % 2 ? 'plasma' : 'laser');
  const hit = enemy(g, 'jelly', 9, { row: 2 });
  const over = enemy(g, 'jelly', 9, { row: 5 });
  step(g, 3);
  assert.ok(hit.dead);
  assert.equal(g.board.stacks[6].length, 4);
  const lost = g.board.stacks[6].map((b) => b.maxHp - b.hp);
  assert.deepEqual(lost.filter(Boolean), [CONFIG.enemies.jelly.blastDamage], '只伤到撞上的那一块');
  assert.equal(over.dead, undefined);
  step(g, 7);
  assert.ok(over.dead);
  assert.equal(g.baseHp, CONFIG.base.hp - CONFIG.enemies.jelly.baseDamage);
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

test('机器人每关打 8 局：都能结束，整体有输有赢，记录齐全', () => {
  let wins = 0;
  CONFIG.stages.forEach((_, stage) => {
    for (let seed = 1; seed <= 8; seed++) {
      const loadout = [...new Set([...CONFIG.loadout.initial, ...CONFIG.stages[stage].gives])];
      const g = make({ stage, loadout }, seed);
      const bot = new Bot(g);
      while (!g.over && g.time < 600) { bot.update(1 / 30); g.update(1 / 30); g.events.length = 0; }
      assert.ok(g.over, `第 ${stage + 1} 关种子 ${seed} 没有结束`);
      if (g.phase !== 'won') continue;
      wins++;
      assert.ok(g.stars >= 1 && g.stars <= 3);
      assert.equal(g.stats.waves.length, 5);
      assert.ok(g.time > 150 && g.time < 420, `第 ${stage + 1} 关种子 ${seed} 用时 ${g.time}`);
    }
  });
  assert.ok(wins >= 8 && wins < 40, `胜 ${wins}/40`);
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

test('蚀酸炮体隔着几格停下，打墙顶那一块', () => {
  const g = make();
  const low = put(g, 5, 'laser');
  const top = put(g, 5, 'plasma');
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
  g.stats.lost = CONFIG.stars.lost + 1;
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
