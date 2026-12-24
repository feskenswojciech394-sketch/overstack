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
    mergeCount: 3,        // 连续几个合成
  },

  // 方块队列
  queue: {
    capacity: 8,          // 队列满时暂停发放
    initial: 4,           // 开局自带
    prepInterval: 1.7,    // 准备阶段每隔几秒来一块
    battleInterval: 2.6,  // 进攻阶段每隔几秒来一块
  },

  timing: {
    prep: 45,             // 准备时间
    waveGap: 4,           // 两波之间
    waveMax: 38,          // 一波最长多久，到点直接接下一波（最后一波除外）
    enrageRate: 0.12,     // 最后一波超过 waveMax 后，敌人伤害每秒增加的比例，防止僵局
  },

  blockHp: { gray: 60, active: 130 },

  // 设置面板的默认值
  defaults: { bag: false, smash: false, stash: false, typeCount: 4 },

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
   */
  blocks: [
    { id: 'laser',   name: '激光',   shape: 'triangle', color: '#ff5470', attack: 'laser',   cooldown: 0.55, damage: 7,  range: 5.5 },
    { id: 'pulse',   name: '冲击波', shape: 'circle',   color: '#ffb02e', attack: 'pulse',   cooldown: 1.9,  damage: 17, range: 2.8 },
    { id: 'missile', name: '导弹',   shape: 'diamond',  color: '#38c6ff', attack: 'missile', cooldown: 1.6,  damage: 34, range: 9, speed: 9 },
    { id: 'heal',    name: '修复',   shape: 'cross',    color: '#4be38a', attack: 'heal',    cooldown: 1.2,  amount: 9,  range: 1 },

    { id: 'ex1', name: '占位·方',   shape: 'square',    color: '#c08bff', attack: 'bolt', cooldown: 1.0, damage: 10, range: 5,   speed: 11 },
    { id: 'ex2', name: '占位·五边', shape: 'pentagon',  color: '#ff8ad8', attack: 'bolt', cooldown: 1.4, damage: 14, range: 5,   speed: 11 },
    { id: 'ex3', name: '占位·六边', shape: 'hexagon',   color: '#8fa4ff', attack: 'bolt', cooldown: 0.7, damage: 7,  range: 4.5, speed: 12 },
    { id: 'ex4', name: '占位·星',   shape: 'star',      color: '#ffe85c', attack: 'bolt', cooldown: 2.0, damage: 21, range: 6,   speed: 10 },
    { id: 'ex5', name: '占位·环',   shape: 'ring',      color: '#5ef0dc', attack: 'bolt', cooldown: 1.2, damage: 12, range: 5,   speed: 11 },
    { id: 'ex6', name: '占位·沙漏', shape: 'hourglass', color: '#ff9466', attack: 'bolt', cooldown: 1.6, damage: 16, range: 5.5, speed: 11 },
  ],

  enemies: {
    ground: { hp: 46, speed: 0.95, radius: 0.34, biteInterval: 0.7, biteDamage: 11, baseDamage: 2 },
    jelly:  { hp: 40, speed: 1.15, radius: 0.32, blastDamage: 75, baseDamage: 3, rows: [2, 3, 4] },
  },

  // 5 波。duration = 这一波的敌人在多少秒内出完；hpMul = 血量倍率
  waves: [
    { ground: 6, jelly: 2, duration: 16, hpMul: 1.0 },
    { ground: 10, jelly: 4, duration: 19, hpMul: 1.4 },
    { ground: 14, jelly: 7, duration: 21, hpMul: 1.9 },
    { ground: 18, jelly: 10, duration: 23, hpMul: 2.6 },
    { ground: 23, jelly: 13, duration: 25, hpMul: 3.4 },
  ],
};
if (typeof module !== 'undefined') module.exports = CONFIG;
