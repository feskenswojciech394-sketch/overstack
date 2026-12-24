/*
 * 平衡模拟：node tools/sim.js [局数]
 * 让机器人在不同设置下各打 N 局，输出胜率、时长和统计均值。每种设置一个线程，并行跑。
 */
const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
const CONFIG = require('../config.js');
const Game = require('../src/game.js');
const Bot = require('./bot.js');

function run(settings, botOpts) {
  const g = new Game(CONFIG, settings);
  const bot = botOpts && new Bot(g, botOpts);
  while (!g.over && g.time < 900) {
    if (bot) bot.update(1 / 30);
    g.update(1 / 30);
    g.events.length = 0;
  }
  return g;
}

const n = Number(process.argv[2]) || 200;
const off = { bag: false, smash: false, stash: false, typeCount: 4 };
const cases = [
  ['什么都不放', off, null],
  ['4 种 慢手(2.2s)', off, { delay: 2.2 }],
  ['4 种 普通(1.2s)', off, { delay: 1.2 }],
  ['4 种 + 抽牌', { ...off, bag: true }, { delay: 1.2 }],
  ['4 种 + 砸怪', { ...off, smash: true }, { delay: 1.2 }],
  ['10 种 普通', { ...off, typeCount: 10 }, { delay: 1.2 }],
  ['10 种 + 抽牌', { ...off, typeCount: 10, bag: true }, { delay: 1.2 }],
];
const avg = (a) => (a.length ? (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : '-');
function report([name, settings, bot]) {
  const gs = Array.from({ length: n }, () => run(settings, bot));
  const won = gs.filter((g) => g.phase === 'won');
  return [
    name.padEnd(18),
    `胜率 ${Math.round((won.length / n) * 100)}%`,
    `胜局时长 ${avg(won.map((g) => g.time))}s(最长 ${won.length ? Math.max(...won.map((g) => g.time)).toFixed(0) : '-'})`,
    `败局时长 ${avg(gs.filter((g) => g.phase === 'lost').map((g) => g.time))}s`,
    `胜局剩余血 ${avg(won.map((g) => g.baseHp))}`,
    `放置 ${avg(gs.map((g) => g.stats.placed))}`,
    `激活 ${avg(gs.map((g) => g.stats.activated))}`,
    `最大连锁 ${avg(gs.map((g) => g.stats.maxChain))}`,
    `最久等 ${avg(gs.map((g) => g.stats.drought.count))}`,
    `每波场上 ${[0, 1, 2, 3, 4].map((i) => avg(gs.filter((g) => g.stats.waves[i]).map((g) => g.stats.waves[i].onField))).join('/')}`,
  ].join('  ');
}

if (isMainThread) {
  Promise.all(cases.map((_, i) => new Promise((resolve, reject) => {
    new Worker(__filename, { workerData: i, argv: [n] }).on('message', resolve).on('error', reject);
  }))).then((lines) => console.log(lines.join('\n')));
} else {
  parentPort.postMessage(report(cases[workerData]));
}
