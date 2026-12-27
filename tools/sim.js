/*
 * 平衡模拟：node tools/sim.js [局数]
 * 让机器人在不同设置下各打 N 局，输出胜率、时长和统计均值。每种设置一个线程，并行跑。
 */
const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
const CONFIG = require('../config.js');
const Game = require('../src/game.js');
const Bot = require('./bot.js');

function run(settings, botOpts, config) {
  const g = new Game(config, settings);
  const bot = botOpts && new Bot(g, botOpts);
  const dt = 1 / 30;
  g.powerless = 0;    // 有敌人、但没有任何能输出的方块，累计秒数
  g.criticalAt = null; // 基地第一次跌到一半以下
  while (!g.over && g.time < 900) {
    if (bot) bot.update(dt);
    g.update(dt);
    g.events.length = 0;
    if (g.enemies.length && !g.hasAttackers()) g.powerless += dt;
    if (g.criticalAt === null && g.baseHp <= config.base.hp / 2) g.criticalAt = g.time;
  }
  return g;
}

const n = Number(process.argv[2]) || 200;
const base = { ...CONFIG.defaults };
const normal = { delay: 1.2 };
const cases = [
  ['什么都不放', base, null],
  ['4 种 慢手(2.5s)', base, { delay: 2.5 }],
  ['4 种 普通(1.2s)', base, normal],
  ['4 种 憋四连', base, { ...normal, combo: 4 }],
  ['4 种 憋五连', base, { ...normal, combo: 5 }],
  ['4 种 关救场', { ...base, rescue: false }, normal],
  ['4 种 + 抽牌', { ...base, bag: true }, normal],
  ['4 种 + 砸怪', { ...base, smash: true }, normal],
  ['10 种 普通', { ...base, typeCount: 10 }, normal],
  ['10 种 憋四连', { ...base, typeCount: 10 }, { ...normal, combo: 4 }],
  ['10 种 关救场', { ...base, typeCount: 10, rescue: false }, normal],
];
const avg = (a) => (a.length ? (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : '-');
const pct = (a, b) => (b.length ? `${Math.round((a.length / b.length) * 100)}%` : '-');
function report([name, settings, bot]) {
  const gs = Array.from({ length: n }, () => run(settings, bot, CONFIG));
  const won = gs.filter((g) => g.phase === 'won');
  const lost = gs.filter((g) => g.phase === 'lost');
  const critical = gs.filter((g) => g.criticalAt !== null);
  return [
    name.padEnd(14),
    `胜率 ${pct(won, gs)}`,
    `危急过 ${pct(critical, gs)}`,
    `危急后翻盘 ${pct(critical.filter((g) => g.phase === 'won'), critical)}`,
    `危急到输 ${avg(lost.map((g) => g.time - g.criticalAt))}s`,
    `没输出 ${avg(gs.map((g) => g.powerless))}s`,
    `胜局 ${avg(won.map((g) => g.time))}s 败局 ${avg(lost.map((g) => g.time))}s`,
    `败在第 ${[1, 2, 3, 4, 5].map((w) => lost.filter((g) => g.wave + 1 === w).length).join('/')} 波`,
    `放 ${avg(gs.map((g) => g.stats.placed))} 损 ${avg(gs.map((g) => g.stats.lost))}`,
    `激活 ${avg(gs.map((g) => g.stats.activated))} 升级 ${avg(gs.map((g) => g.stats.upgraded))} 最高级 ${avg(gs.map((g) => g.stats.maxLevel))}`,
    `四/五合一 ${[4, 5].map((k) => avg(gs.map((g) => g.stats.merges[k] || 0))).join('/')}`,
    `连锁 ${avg(gs.map((g) => g.stats.maxChain))}`,
    `最久等 ${avg(gs.map((g) => g.stats.drought.count))}`,
  ].join('  ');
}

if (isMainThread) {
  Promise.all(cases.map((_, i) => new Promise((resolve, reject) => {
    new Worker(__filename, { workerData: i, argv: [n] }).on('message', resolve).on('error', reject);
  }))).then((lines) => console.log(lines.join('\n')));
} else {
  parentPort.postMessage(report(cases[workerData]));
}
