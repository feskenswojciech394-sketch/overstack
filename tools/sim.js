/*
 * 平衡模拟：node tools/sim.js [每格局数，默认 12] [关卡，如 3 或 1,5,10，默认全部]
 * 让机器人用不同打法打每一关，出表。每格是 胜率/翻盘率：
 * 翻盘率 = 基地跌到一半以下之后还守住的比例，比胜率更能说明「还能救」。12 局误差约 ±14%，60 局约 ±6%。
 */
const { Worker, isMainThread, parentPort } = require('node:worker_threads');
const CONFIG = require('../config.js');
const Game = require('../src/game.js');
const Bot = require('./bot.js');

const THREADS = 3;
const STEP = 1 / 30;
const n = Number(process.argv[2]) || 12;
const STAGES = process.argv[3] ? process.argv[3].split(',').map((s) => s - 1) : CONFIG.stages.map((_, i) => i);
// 每关的合理编队：带上这一关的克制模块，一共不超过 5 种
const PICKS = {
  anchor: ['laser', 'plasma', 'repair'],
  scree: ['laser', 'plasma', 'repair', 'mine'],
  mire: ['laser', 'plasma', 'repair', 'flak'],
  quarry: ['laser', 'plasma', 'repair', 'gauss'],
  spire: ['laser', 'plasma', 'repair', 'guard'],
  gallery: ['laser', 'plasma', 'repair', 'gauss', 'emp'],
  roost: ['laser', 'plasma', 'repair', 'flak'],
  drift: ['laser', 'plasma', 'repair', 'gauss', 'guard'],
  pillars: ['laser', 'plasma', 'repair', 'gauss', 'emp'],
  heart: ['laser', 'plasma', 'repair', 'gauss', 'drone'],
};
const normal = { delay: 1.2 };
// stars 是打到这一关时手里的星星，平均花在编队上：一般人每关算 1.5 颗，慢手算 1 颗
const usual = (stage) => Math.round(stage * 1.5);
const COLUMNS = [
  { name: '合理编队', stars: usual, bot: normal },
  { name: '慢手 2.5s', stars: (stage) => stage, bot: { delay: 2.5 } },
  { name: '乌龟流', loadout: () => CONFIG.loadout.initial, stars: usual, bot: { ...normal, style: 'turtle' } },
  { name: '关救场', set: { rescue: false }, stars: usual, bot: normal },
  { name: '从不强化', stars: () => 0, bot: normal },
  { name: '初始三种', loadout: () => CONFIG.loadout.initial, stars: usual, bot: normal },
  { name: '全部都带', loadout: (stage) => Game.modules(CONFIG, stage), stars: usual, bot: normal },
  { name: '憋五连', stars: usual, bot: { ...normal, combo: 5 } },
  { name: '抢着开战', stars: usual, bot: { ...normal, style: 'rush' } },
];

/** 记下每种敌人伤了多少方块。只在模拟里包一层，不改游戏逻辑 */
function audit(g) {
  const log = { harm: {}, back: {}, lostBack: 0 };
  let by = null;
  for (const name of Object.getOwnPropertyNames(Game.prototype)) {
    if (!name.startsWith('_') || name === '_damageEnemy' || Object.getOwnPropertyDescriptor(Game.prototype, name).get) continue;
    const run = g[name];
    g[name] = function audited(e, ...rest) {
      if (!e || !e.kind || !CONFIG.enemies[e.kind]) return run.call(this, e, ...rest);
      const outer = by;
      by = e;
      try { return run.call(this, e, ...rest); } finally { by = outer; }
    };
  }
  const hurt = g._damageBlock;
  g._damageBlock = function audited(col, row, ...rest) {
    const b = this.board.get(col, row);
    if (!b) return hurt.call(this, col, row, ...rest);
    const last = this.events[this.events.length - 1];
    const from = by ? by.kind : last && last.kind && last.type === 'foeHit' ? last.kind : '?';
    let front = this.board.cols - 1;
    while (front >= 0 && !this.board.isBlocked(front)) front--;
    const [hp, shield] = [b.hp, b.shield || 0];
    const out = hurt.call(this, col, row, ...rest);
    const harm = Math.max(0, hp - Math.max(0, b.hp)) + Math.max(0, shield - (b.shield || 0));
    log.harm[from] = (log.harm[from] || 0) + harm;
    if (col < front) {
      log.back[from] = (log.back[from] || 0) + harm;
      if (b.hp <= 0 && b.type !== 'barrier') log.lostBack++;
    }
    return out;
  };
  return log;
}

function play(stage, { loadout, bot, set, stars }) {
  const picks = loadout ? loadout(stage) : PICKS[CONFIG.stages[stage].id];
  const upgrades = {};
  for (let i = 0; i < Math.min(stars(stage), picks.length * CONFIG.upgrade.max); i++) upgrades[picks[i % picks.length]] = Math.floor(i / picks.length) + 1;
  const g = new Game(CONFIG, { stage, loadout: picks, upgrades, ...set });
  const log = audit(g);
  const b = new Bot(g, bot);
  let critical = false;
  let worst = 0; // 两秒内最多丢几块：衡量有没有「一下子没了半个阵地」
  const falls = [];
  while (!g.over && g.time < 900) {
    b.update(STEP);
    const lost = g.stats.lost;
    g.update(STEP);
    for (let i = lost; i < g.stats.lost; i++) falls.push(g.time);
    while (falls.length && falls[0] < g.time - 2) falls.shift();
    worst = Math.max(worst, falls.length);
    g.events.length = 0;
    critical ||= g.baseHp <= CONFIG.base.hp / 2;
  }
  return { won: g.phase === 'won', critical, wave: g.wave, time: g.time, hp: g.baseHp, stars: g.stars, worst, ...log, ...g.stats };
}

if (!isMainThread) {
  parentPort.on('message', ([stage, col]) => parentPort.postMessage(Array.from({ length: n }, () => play(stage, COLUMNS[col]))));
} else {
  const jobs = STAGES.flatMap((stage) => COLUMNS.map((_, col) => [stage, col]));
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
  const table = (title, heads, rows, w = 11) => {
    console.log(`\n${title}`);
    for (const row of [heads, ...rows]) console.log(row.map((c, i) => pad(c, i ? w : 14)).join(''));
  };
  const name = (i) => `${i + 1} ${CONFIG.stages[i].name}`;
  table(`胜率/危急后翻盘率（每格 ${n} 局）`, ['关卡', ...COLUMNS.map((c) => c.name)], STAGES.map((i) => [
    name(i), ...cells[i].map((games) => `${share(games, (g) => g.won)}/${share(games.filter((g) => g.critical), (g) => g.won)}`),
  ]));
  table('合理编队的细节（剩血、丢模块、星星只算守住的局；2 秒崩 = 两秒内最多丢几块，取平均）', ['关卡', '危急过', '剩血', '丢模块', '2 秒崩', '2 星以上', '3 星', '败在第几波', '用时'], STAGES.map((i) => {
    const [games] = cells[i];
    const won = games.filter((g) => g.won);
    const lostAt = CONFIG.stages[i].waves.map((_, w) => games.filter((g) => !g.won && g.wave === w).length).join('/');
    return [name(i), share(games, (g) => g.critical), avg(won, 'hp').toFixed(1), avg(won, 'lost').toFixed(1), avg(games, 'worst').toFixed(1),
      share(won, (g) => g.stars > 1), share(won, (g) => g.stars > 2), lostAt, `${avg(games, 'time').toFixed(0)}s`];
  }));
  table('谁在伤方块（合理编队；括号里是打到最前一列后面的比例）', ['关卡', '地面怪占', '墙后丢', '从多到少'], STAGES.map((i) => {
    const [games] = cells[i];
    const sum = (key) => games.reduce((all, g) => { for (const k in g[key]) all[k] = (all[k] || 0) + g[key][k]; return all; }, {});
    const [harm, back] = [sum('harm'), sum('back')];
    const total = Object.values(harm).reduce((a, b) => a + b, 0) || 1;
    const ground = Object.keys(harm).filter((k) => CONFIG.enemies[k] && !CONFIG.enemies[k].fly).reduce((a, k) => a + harm[k], 0);
    const list = Object.entries(harm).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${CONFIG.enemies[k] ? CONFIG.enemies[k].name : k} ${Math.round((v / total) * 100)}%(${Math.round(((back[k] || 0) / v) * 100)}%)`);
    return [name(i), `${Math.round((ground / total) * 100)}%`, avg(games, 'lostBack').toFixed(1), list.join(' ')];
  }));
}
