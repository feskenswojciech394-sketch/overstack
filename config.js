/*
 * 所有可调数值都在这里。改完刷新页面即可生效。
 * 距离单位 = 格，时间单位 = 秒。行号从下往上数，最底行是 0。
 */
var CONFIG = {
  grid: { cols: 14, rows: 7 },

  base: { hp: 20 },

  // 方块下落 / 塌落 / 合成
  fall: {
    dropSpeed: 13,        // 玩家投下的方块，格/秒
    collapseSpeed: 9,     // 塌落的方块，格/秒
    collapseDelay: 0.16,  // 塌落前停顿，方便看清连锁
    // 一次连上几个（count），升几级（up）。shield 是附赠护盾，等于新血量的几倍
    // 要连上 4、5 个，得先把两边摆好、中间留空，最后补一块
    merges: [{ count: 3, up: 1 }, { count: 4, up: 1, shield: 1 }, { count: 5, up: 2 }],
    maxLevel: 3,          // 等级上限；下面 levels 表里准备了 5 级，可以直接调到 5
  },

  // 方块队列
  queue: {
    capacity: 5,          // 队列满时暂停发放
    initial: 4,           // 开局自带
    prepInterval: 1.7,    // 准备阶段每隔几秒来一块
    battleInterval: 3,    // 进攻阶段每隔几秒来一块
  },

  timing: {
    prep: 45,             // 准备时间
    waveGap: 3,           // 两波之间
    waveMax: 34,          // 一波最长多久，到点直接接下一波（最后一波除外）
    enrageAfter: 35,      // 最后一波打了这么久还没结束，敌人伤害开始逐渐增加，防止僵局
    enrageRate: 0.12,     // 每秒增加的比例
  },

  /*
   * 每一级的倍率，下标就是等级。0 级是未激活，只能当墙。
   * hp    血量 = 方块自己的 hp × 这个倍率
   * power 伤害或修复量倍率
   * speed 攻击频率倍率
   * range 额外射程（格）
   * 三个低一级的会并成一个，所以每级的总输出（power × speed）要高于 3 倍，合成才不亏。
   */
  levels: [
    { hp: 1 },
    { hp: 2,  power: 1,    speed: 1,    range: 0 },
    { hp: 5,  power: 2.7,  speed: 1.3,  range: 0.8 },
    { hp: 13, power: 7,    speed: 1.75, range: 1.6 },
    { hp: 34, power: 18,   speed: 2.4,  range: 2.4 },
    { hp: 88, power: 46,   speed: 3.3,  range: 3.2 },
  ],

  /*
   * 「总觉得还能救」的几条机制，对应设置里的「救场机制」开关（默认开）。
   */
  rescue: {
    // 保底：差一块就能合成的种类，最多白等几块就一定发给你
    pityWait: 3,
    pityWaitNoAttack: 1,      // 场上一个能输出的方块都没有时，等得更短
    // 补给：每被打掉一个方块，下一块提前几秒到
    supplyPerLoss: 1.0,
    // 最后防线：基地血量第一次跌到这个比例，把敌人全推回墙外、
    // 定住几秒、削掉一部分当前血量，同时补满队列。每局一次
    lastStand: { hpRatio: 0.5, pushBack: 6, stun: 3, cut: 0.5 },
  },

  // 设置面板的默认值
  defaults: { music: true, bag: false, smash: false, stash: false, rescue: true, typeCount: 4 },

  smash: { damage: 30 },

  skills: {
    move: { cooldown: 18 },
    freeze: { cooldown: 30, duration: 3 },
    // 路障不占队列，自己按时间攒；initial 是开局自带几块，max 是最多攒几块
    barrier: { cooldown: 13, max: 3, initial: 2 },
  },

  /*
   * 方块种类。前 4 种是正式种类，后面几种只在「10 种」模式出现；special 的不进随机队列。
   * 每种武器都有自己的专长，但离了专长也照样能打，免得队列里塞满用不上的。
   * attack:
   *   laser   瞬间命中最近的敌人，几级就几道光束
   *   pulse   以自己为中心的范围伤害
   *   missile 追踪弹，只打空中
   *   heal    修复周围一圈方块
   *   bolt    普通追踪弹，空地都打
   *   lance   重型狙击：挑血最多的打，无视减伤，把地面怪顶退 push 格
   *   guard   平时打最近的敌人；范围内有敌弹时另外拦截，每 intercept 秒一发
   *   mine    往墙外布雷，地面怪踩到就炸 blast 格；每块最多留 stock 颗
   *   drone   放出飞锯自己追着敌人切，几级就几片
   *   burn    命中后燃烧 burn.time 秒，期间减伤失效
   *   wall    不攻击，专门挨打
   * split 表示「几级就几道」，总伤害平分到每一道上。
   * hp 是未激活时的血量；icon 是 src/art/tiles.js 里的核心名；color 是核心和弹道的颜色，casing 和 trim 是外壳的主色和配色。
   * startLevel 是投下时的等级，默认 0（未激活）；armor 是每次受击固定减伤，至少保留四分之一伤害。
   */
  blocks: [
    { id: 'laser',   name: '激光',   icon: 'laser',   color: '#ff2f4f', casing: '#6e242d', trim: '#c39a62', hp: 90, attack: 'laser',   cooldown: 0.55, damage: 7,  range: 5.5, split: true },
    { id: 'pulse',   name: '冲击波', icon: 'pulse',   color: '#ffb01f', casing: '#5f479c', trim: '#b48c55', hp: 90, attack: 'pulse',   cooldown: 1.9,  damage: 17, range: 2.8 },
    { id: 'missile', name: '导弹',   icon: 'missile', color: '#1fc8ff', casing: '#24528a', trim: '#b4c6cf', hp: 90, attack: 'missile', cooldown: 1.6,  damage: 34, range: 9, speed: 9 },
    { id: 'repair',  name: '维修',   icon: 'repair',  color: '#35f58c', casing: '#25877f', trim: '#e6dab8', hp: 90, attack: 'heal',    cooldown: 1.2,  amount: 9, range: 1 },

    { id: 'nail',    name: '钉枪',   icon: 'nail',    color: '#b06bff', casing: '#a8683c', trim: '#64508c', hp: 90, attack: 'bolt',  cooldown: 0.9, damage: 12, range: 5.5, speed: 12 },
    { id: 'harpoon', name: '鱼叉',   icon: 'harpoon', color: '#ff5cc4', casing: '#33707c', trim: '#b98aa4', hp: 90, attack: 'lance', cooldown: 2.6, damage: 28, range: 8,   speed: 22, push: 0.5 },
    { id: 'gatling', name: '机枪',   icon: 'gatling', color: '#7f95ff', casing: '#a3483a', trim: '#56629e', hp: 90, attack: 'guard', cooldown: 0.6, damage: 6,  range: 5,   speed: 14, intercept: 1.2 },
    { id: 'mortar',  name: '布雷',   icon: 'mortar',  color: '#e9f53a', casing: '#6c7a35', trim: '#2f6650', hp: 90, attack: 'mine',  cooldown: 3.2, damage: 12, range: 6,   blast: 1.1, stock: 2 },
    { id: 'saw',     name: '飞锯',   icon: 'saw',     color: '#22f0e0', casing: '#8c4570', trim: '#c2a9b8', hp: 90, attack: 'drone', cooldown: 0.6, damage: 6.5,  range: 6,   speed: 6, split: true },
    { id: 'flame',   name: '火焰',   icon: 'flame',   color: '#ff7a2a', casing: '#45569a', trim: '#c4764a', hp: 90, attack: 'burn',  cooldown: 1.6, damage: 6.5,  range: 5.5, speed: 11, burn: { time: 3, dps: 5 } },

    // 路障：不用凑三个，落地就能挡。三个相连照样升级，变得更厚
    { id: 'barrier', name: '路障',   icon: 'barrier', color: '#ffa040', casing: '#b8794e', trim: '#3d3547', hp: 240, attack: 'wall', special: true, startLevel: 1, armor: 2 },
  ],

  /*
   * 敌人种类。通用字段：
   *   hp / speed / radius   血量、速度（格/秒）、体型半径（格）
   *   baseDamage            到达基地扣多少血
   *   fly + rows            飞行，以及可能出现的高度（行号）；没有 fly 就是地面怪
   *   biteInterval/Damage   贴着墙啃的间隔和伤害。所有走到墙前的怪会一起啃
   *   blastDamage           飞行怪撞到方块自爆的伤害
   *   armor                 每次受击固定减伤，但至少保留四分之一伤害
   *   shot                  远程攻击：range 是离墙几格停下，0 表示边飞边往正下方投；
   *                         creep 是每开一次火逼近几格
   *   split                 死后分裂成什么、几只
   */
  enemies: {
    ground:   { name: '裂颚体', desc: '爬到墙前就啃，成群结队', color: '#8f7bff', hp: 46, speed: 1.15, radius: 0.34, biteInterval: 0.8, biteDamage: 3.5, baseDamage: 2 },
    // blastDamage 约等于普通方块血量（90）的三分之一
    jelly:    { name: '爆囊水母', desc: '撞到方块自爆', color: '#ff5fc8', fly: true, rows: [2, 3, 4, 5], hp: 40, speed: 1.35, radius: 0.32, blastDamage: 30, baseDamage: 2 },
    runner:   { name: '疾足幼体', desc: '跑得快，血少', color: '#ff8a3d', hp: 20, speed: 2.4, radius: 0.24, biteInterval: 0.5, biteDamage: 2, baseDamage: 1 },
    splitter: { name: '双生孢体', desc: '死后裂成 2 只疾足幼体', color: '#4fb4ff', hp: 60, speed: 0.95, radius: 0.38, biteInterval: 0.9, biteDamage: 3.5, baseDamage: 2, split: { kind: 'runner', count: 2 } },
    spitter:  { name: '蚀酸炮体', desc: '隔着几格打墙顶，边打边逼近', color: '#b6f03c', hp: 42, speed: 1.0, radius: 0.34, baseDamage: 2, shot: { range: 2.6, creep: 0.4, interval: 2.2, damage: 11, speed: 7 } },
    brute:    { name: '壳甲巨兽', desc: '甲壳极厚，怕高等级方块', color: '#ff5a3c', hp: 150, speed: 0.65, radius: 0.47, armor: 4, heavy: true, biteInterval: 1.2, biteDamage: 14, baseDamage: 4 },
    bomber:   { name: '投孢翼体', desc: '从最高处飞过，往下投孢子弹', color: '#ff4470', fly: true, rows: [6], hp: 55, speed: 0.95, radius: 0.36, blastDamage: 20, baseDamage: 2, shot: { range: 0, interval: 1.5, damage: 14, speed: 6 } },
  },

  // 5 波。敌人分 bursts 股、在 duration 秒内出完，两股之间留喘息；hpMul = 血量倍率
  // 第 4 波单只血最厚；第 5 波种类最全、分三股来，单只血调低，免得败局全堆在最后
  waves: [
    { enemies: { ground: 7, jelly: 5, runner: 3 }, duration: 14, bursts: 2, hpMul: 1.4 },
    { enemies: { ground: 8, jelly: 11, runner: 6, splitter: 3 }, duration: 17, bursts: 2, hpMul: 3.1 },
    { enemies: { ground: 9, jelly: 15, splitter: 3, spitter: 5, bomber: 2 }, duration: 20, bursts: 2, hpMul: 5 },
    { enemies: { ground: 10, jelly: 14, runner: 6, spitter: 3, brute: 3, bomber: 3 }, duration: 20, bursts: 2, hpMul: 6.2 },
    { enemies: { ground: 9, jelly: 16, runner: 6, splitter: 3, spitter: 3, brute: 3, bomber: 4 }, duration: 24, bursts: 3, hpMul: 4.6 },
  ],
};
if (typeof module !== 'undefined') module.exports = CONFIG;
