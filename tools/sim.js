/*
 * 平衡模拟：node tools/sim.js [每格局数，默认 60]
 * 让机器人用不同编队打每一关，按「关卡 × 打法」出表。每格是 胜率/翻盘率：
 * 翻盘率 = 基地跌到一半以下之后还守住的比例，比胜率更能说明「还能救」。60 局的误差大约 ±6%。
 */
const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
const CONFIG = require('../config.js');
const Game = require('../src/game.js');
const Bot = require('./bot.js');

const THREADS = 3;
const n = Number(process.argv[2]) || 60;
// 每关的合理编队：带上这一关的克制模块，一共不超过 5 种
const PICKS = {
  anchor: ['laser', 'plasma', 'repair'],
  scree: ['laser', 'plasma', 'repair', 'gauss'],
  spire: ['laser', 'plasma', 'repair', 'flak', 'guard'],
  gallery: ['laser', 'plasma', 'repair', 'gauss', 'emp'],
  heart: ['laser', 'plasma', 'repair', 'gauss', 'drone'],
};
const normal = { delay: 1.2 };
// stars 是打到这一关时手里的星星，平均花在编队上：一般人每关算 1.5 颗，慢手算 1 颗
const usual = (stage) => Math.round(stage * 1.5);
const COLUMNS = [
  { name: '合理编队', stars: usual, bot: normal },
  { name: '从不强化', stars: () => 0, bot: normal },
  { name: '初始三种', loadout: () => CONFIG.loadout.initial, stars: usual, bot: normal },
  { name: '全部都带', loadout: (stage) => Game.modules(CONFIG, stage), stars: usual, bot: normal },
  { name: '慢手 2.5s', stars: (stage) => stage, bot: { delay: 2.5 } },
  { name: '憋五连', stars: usual, bot: { ...normal, combo: 5 } },
  { name: '关救场', set: { rescue: false }, stars: usual, bot: normal },
  { name: '强化 9 次', stars: () => 9, bot: normal },
];

function play(stage, { loadout, bot, set, stars }) {
  const picks = loadout ? loadout(stage) : PICKS[CONFIG.stages[stage].id];
  const upgrades = {};
  for (let i = 0; i < stars(stage); i++) upgrades[picks[i % picks.length]] = Math.floor(i / picks.length) + 1;
  const g = new Game(CONFIG, { stage, loadout: picks, upgrades, ...set });
  const b = new Bot(g, bot);
  let critical = false;
  while (!g.over && g.time < 900) {
    b.update(1 / 30);
    g.update(1 / 30);
    g.events.length = 0;
    critical ||= g.baseHp <= CONFIG.base.hp / 2;
  }
  return { won: g.phase === 'won', critical, wave: g.wave, time: g.time, hp: g.baseHp, stars: g.stars, ...g.stats };
}

if (!isMainThread) {
  parentPort.on('message', ([stage, col]) => parentPort.postMessage(Array.from({ length: n }, () => play(stage, COLUMNS[col]))));
} else {
  const jobs = CONFIG.stages.flatMap((_, stage) => COLUMNS.map((__, col) => [stage, col]));
  const cells = CONFIG.stages.map(() => []);
  let next = 0;
  let left = jobs.length;
  for (let i = 0; i < THREADS; i++) {
    const worker = new Worker(__filename, { argv: [n] });
    let job;
    const give = () => { job = jobs[next++]; if (job) worker.postMessage(job); else worker.terminate(); };
    worker.on('message', (games) => { cells[job[0]][job[1]] = games; if (!--left) print(cells); give(); });
    worker.on('error', (e) => { throw e; });
    give();
  }
}

function print(cells) {
  const wide = (s) => [...String(s)].reduce((w, c) => w + (c > '\u2e80' ? 2 : 1), 0);
  const pad = (s, w) => s + ' '.repeat(Math.max(1, w - wide(s)));
  const avg = (a, k) => (a.length ? a.reduce((x, g) => x + g[k], 0) / a.length : 0);
  const share = (a, test) => (a.length ? `${Math.round((a.filter(test).length / a.length) * 100)}%` : '-');
  const table = (title, heads, rows) => {
    console.log(`\n${title}`);
    for (const row of [heads, ...rows]) console.log(row.map((c, i) => pad(c, i ? 12 : 14)).join(''));
  };
  const name = (i) => `${i + 1} ${CONFIG.stages[i].name}`;
  table(`胜率/危急后翻盘率（每格 ${n} 局）`, ['关卡', ...COLUMNS.map((c) => c.name)], cells.map((row, i) => [
    name(i), ...row.map((games) => `${share(games, (g) => g.won)}/${share(games.filter((g) => g.critical), (g) => g.won)}`),
  ]));
  console.log(`\n${CONFIG.stages.map((s) => `${s.name}：${PICKS[s.id].map((id) => CONFIG.blocks.find((b) => b.id === id).name).join('、')}`).join('\n')}`);
  table('合理编队的细节（剩血、丢模块、星星只算守住的局）', ['关卡', '危急过', '剩血', '丢模块', '放置', '2 星以上', '3 星', '败在第几波', '用时', '憋五连到 3 级'], cells.map((row, i) => {
    const [games, combo] = [row[0], row[COLUMNS.findIndex((c) => c.bot.combo)]];
    const won = games.filter((g) => g.won);
    const lostAt = CONFIG.stages[i].waves.map((_, w) => games.filter((g) => !g.won && g.wave === w).length).join('/');
    return [name(i), share(games, (g) => g.critical), avg(won, 'hp').toFixed(1), avg(won, 'lost').toFixed(1), avg(games, 'placed').toFixed(0),
      share(won, (g) => g.stars > 1), share(won, (g) => g.stars > 2), lostAt, `${avg(games, 'time').toFixed(0)}s`, share(combo, (g) => g.maxLevel >= 3)];
  }));
}
