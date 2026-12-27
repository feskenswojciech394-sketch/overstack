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
    mergeCount: 3,        // 相连几个合成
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
    enrageAfter: 40,      // 最后一波打了这么久还没结束，敌人伤害开始逐渐增加，防止僵局
    enrageRate: 0.08,     // 每秒增加的比例
  },

  /*
   * 每一级的倍率，下标就是等级。0 级是灰色未激活，只能当墙。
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
  defaults: { bag: false, smash: false, stash: false, rescue: true, typeCount: 4 },

  smash: { damage: 30 },

  skills: {
    move: { cooldown: 18 },
    freeze: { cooldown: 30, duration: 3 },
  },

  /*
   * 方块种类。前 4 种是正式种类，后 6 种只在「10 种」模式出现。
   * attack:
   *   laser   瞬间命中最近的敌人      pulse  以自己为中心的范围伤害
   *   missile 追踪弹，只打空中        heal   修复周围一圈方块
   *   bolt    占位用的简单追踪弹，空地都打
   * hp 是灰块时的血量。肉盾是唯一的高血量方块，专门当墙；其他都偏脆。
   */
  blocks: [
    { id: 'laser',   name: '激光',   shape: 'triangle', color: '#ff5470', hp: 60, attack: 'laser',   cooldown: 0.55, damage: 7,  range: 5.5 },
    { id: 'pulse',   name: '冲击波', shape: 'circle',   color: '#ffb02e', hp: 60, attack: 'pulse',   cooldown: 1.9,  damage: 17, range: 2.8 },
    { id: 'missile', name: '导弹',   shape: 'diamond',  color: '#38c6ff', hp: 60, attack: 'missile', cooldown: 1.6,  damage: 34, range: 9, speed: 9 },
    { id: 'shield',  name: '肉盾',   shape: 'cross',    color: '#4be38a', hp: 200, attack: 'heal', cooldown: 1.2, amount: 7, range: 1 },

    { id: 'ex1', name: '占位·方',   shape: 'square',    color: '#c08bff', hp: 60, attack: 'bolt', cooldown: 1.0, damage: 10, range: 5,   speed: 11 },
    { id: 'ex2', name: '占位·五边', shape: 'pentagon',  color: '#ff8ad8', hp: 60, attack: 'bolt', cooldown: 1.4, damage: 14, range: 5,   speed: 11 },
    { id: 'ex3', name: '占位·六边', shape: 'hexagon',   color: '#8fa4ff', hp: 60, attack: 'bolt', cooldown: 0.7, damage: 7,  range: 4.5, speed: 12 },
    { id: 'ex4', name: '占位·星',   shape: 'star',      color: '#ffe85c', hp: 60, attack: 'bolt', cooldown: 2.0, damage: 21, range: 6,   speed: 10 },
    { id: 'ex5', name: '占位·环',   shape: 'ring',      color: '#5ef0dc', hp: 60, attack: 'bolt', cooldown: 1.2, damage: 12, range: 5,   speed: 11 },
    { id: 'ex6', name: '占位·沙漏', shape: 'hourglass', color: '#ff9466', hp: 60, attack: 'bolt', cooldown: 1.6, damage: 16, range: 5.5, speed: 11 },
  ],

  enemies: {
    // maxBiters：同一格墙最多几只同时啃，其余排在后面等。怪堆得再多，墙掉血的速度也有上限
    ground: { hp: 46, speed: 1.15, radius: 0.34, biteInterval: 0.8, biteDamage: 9, baseDamage: 2, maxBiters: 3, queueGap: 0.3 },
    // blastDamage：约等于普通灰块血量（60）的三分之一
    jelly:  { hp: 40, speed: 1.35, radius: 0.32, blastDamage: 20, baseDamage: 2, rows: [2, 3, 4, 5] },
  },

  // 5 波。敌人分 bursts 股、在 duration 秒内出完，两股之间留喘息；hpMul = 血量倍率
  waves: [
    { ground: 8,  jelly: 5,  duration: 14, bursts: 2, hpMul: 1.2 },
    { ground: 13, jelly: 13, duration: 17, bursts: 2, hpMul: 2.1 },
    { ground: 17, jelly: 19, duration: 20, bursts: 2, hpMul: 2.7 },
    { ground: 17, jelly: 16, duration: 20, bursts: 2, hpMul: 3.0 },
    { ground: 22, jelly: 27, duration: 24, bursts: 3, hpMul: 4.0 },
  ],
};
if (typeof module !== 'undefined') module.exports = CONFIG;
