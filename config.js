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
    prepInterval: 2.1,    // 准备阶段每隔几秒来一块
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
   * power 单发伤害或修复量倍率
   * speed 攻击频率倍率
   * range 额外射程（格）
   * 升级主要涨射速和射程，单发伤害只涨一点：激光升到几级都怕甲壳，高斯升到几级都有用，
   * 模块的分工不会被等级抹平。1 级够不远，得放前面冒险；升上去才能退到后排。
   * 一个高一级的约等于 2.5～3 个低一级的，再加上射程和省出来的格子。
   */
  levels: [
    { hp: 1 },
    { hp: 2,  power: 1,   speed: 1,   range: 0 },
    { hp: 5,  power: 1.2, speed: 2.4, range: 1.6 },
    { hp: 13, power: 1.4, speed: 5.5, range: 3.2 },
    { hp: 34, power: 1.6, speed: 12,  range: 4.8 },
    { hp: 88, power: 1.8, speed: 26,  range: 6.4 },
  ],

  /*
   * 「总觉得还能救」的几条机制，对应设置里的「救场机制」开关（默认开）。
   */
  rescue: {
    // 保底：差一块就能合成的种类，最多白等几块就一定发给你
    pityWait: 3,
    pityWaitNoAttack: 1,      // 场上一个能输出的方块都没有时，等得更短
    // 补给：每被打掉一个方块，下一块提前几秒到
    supplyPerLoss: 1.4,
    // 最后防线：基地血量第一次跌到这个比例，把敌人全推回墙外、
    // 定住几秒、削掉一部分当前血量，同时补满队列。每局一次
    lastStand: { hpRatio: 0.5, pushBack: 6, stun: 3, cut: 0.5 },
  },

  // 设置面板的默认值
  defaults: { music: true, bag: false, smash: false, stash: false, rescue: true },

  // 编队：出战前从已解锁的模块里选几种，队列只发选中的。
  // 带得少容易凑齐，带得多能应付的情况多。路障不占名额
  loadout: { min: 3, max: 6, initial: ['laser', 'plasma', 'repair'] },

  // 星星：守住一关得 1 颗；基地血量不低于 hp（比例）再得 1 颗；丢的模块不超过 lost 块再得 1 颗（路障不算丢，放心拿去顶）
  stars: { hp: 0.7, lost: 15 },
  // 强化：花 1 颗星给一种模块强化一次，最多 max 次。每次血量、威力、射程加基础值的 step，冷却减 step
  upgrade: { max: 3, step: 0.05 },

  smash: { damage: 30 },

  skills: {
    move: { cooldown: 18 },
    freeze: { cooldown: 30, duration: 3 },
    // 路障不占队列，自己按时间攒；initial 是开局自带几块，max 是最多攒几块
    barrier: { cooldown: 13, max: 3, initial: 2 },
  },

  /*
   * 模块。每一种回答一个不同的问题，互相替代不了：
   *   激光    小怪太多      锁住目标持续照射，几级就几道光束，各打各的；细水长流，怕甲壳
   *   等离子  怪扎堆        光球命中后溅射，伤害、射程、射速都居中
   *   防空    天上飞的      只打空中，射程远，等级越高导弹飞得越快
   *   维修    墙撑不住      每次修范围内伤得最重的一块，等级越高修得越勤、越远；没有要修的就慢慢补基地
   *   地雷    地面推进      往墙外布雷，踩上就炸一片；打不到飞的
   *   高斯    重甲和护膜    慢、远、单发高；一炮打穿整条直线，无视甲壳和护膜；瞄准的吃满，路上顺带的吃一部分
   *   拦截    敌弹          自动击落酸液和孢子弹；没有敌弹时打最近的敌人，伤害低
   *   电磁    护膜和围攻    不扣血；清掉一片敌人的护膜，并让它们瘫痪一小会儿，瘫痪时多受伤害
   *   无人机  顾不过来      自己追着敌人打，空地通吃，几级就几架
   *   路障    挡            不进随机队列，左侧自己攒
   *
   * hp 是未激活时的血量；cooldown/damage/amount/range 是 1 级时的数值，等级倍率见上面的 levels。
   * base 是维修块没活干时，每次给基地补几点血。
   * spill 是顺带打到的敌人吃几成伤害（等离子旁边的、地雷旁边的、高斯路上的），瞄准的那只吃满。
   * beam 是激光每道照多久（time）、多久结算一次（tick）；激光的 damage 是每道每秒的伤害，cooldown 是照完歇多久。
   * reach 是每升一级射程加几格，不写就用 levels 里的。
   * startLevel 是投下时的等级，默认 0（未激活）；armor 是每次受击固定减伤，至少保留四分之一伤害。
   * special 的不进随机队列，也不占编队名额。
   * color 是核心的颜色，casing、trim 是外壳的主色和配色，画法在 src/art/blocks.js 里用 id 找。
   */
  blocks: [
    { id: 'laser',  name: '激光',   color: '#ff2f4f', casing: '#6e242d', trim: '#c39a62', hp: 90, attack: 'laser',  cooldown: 1.5,  damage: 38, range: 5.5, beam: { time: 1.5, tick: 0.15 } },
    { id: 'plasma', name: '等离子', color: '#ffb01f', casing: '#5f479c', trim: '#b48c55', hp: 90, attack: 'plasma', cooldown: 1.5,  damage: 13, range: 5,   speed: 9,  blast: 0.8, spill: 0.4 },
    { id: 'flak',   name: '防空',   color: '#1fc8ff', casing: '#24528a', trim: '#b4c6cf', hp: 90, attack: 'flak',   cooldown: 1.6,  damage: 40, range: 8.5, speed: 8 },
    { id: 'repair', name: '维修',   color: '#35f58c', casing: '#25877f', trim: '#e6dab8', hp: 90, attack: 'heal',   cooldown: 1,  amount: 60, range: 2, reach: 1, base: 0.02 },
    { id: 'mine',   name: '地雷',   color: '#e9f53a', casing: '#56622f', trim: '#d09a2c', hp: 90, attack: 'mine',   cooldown: 3.2,  damage: 26, range: 6,   blast: 1.1, spill: 0.5, stock: 2 },
    { id: 'gauss',  name: '高斯',   color: '#b06bff', casing: '#33707c', trim: '#b98aa4', hp: 90, attack: 'gauss',  cooldown: 5.5,  damage: 22, range: 7.5, spill: 0.35 },
    { id: 'guard',  name: '拦截',   color: '#7f95ff', casing: '#a3483a', trim: '#56629e', hp: 90, attack: 'guard',  cooldown: 0.6,  damage: 11,  range: 4.5, speed: 14, intercept: 1.2 },
    // targets 是 1 级时一次电几个，每升一级多两个；stun 是瘫痪几秒，heavy 的敌人减半；immune 秒内不会再被瘫痪；expose 是瘫痪时多受几成伤害
    { id: 'emp',    name: '电磁',   color: '#ff5cc4', casing: '#45569a', trim: '#c4764a', hp: 90, attack: 'emp',    cooldown: 3,  range: 5,   targets: 5, stun: 1.8, immune: 3, expose: 0.6 },
    { id: 'drone',  name: '无人机', color: '#22f0e0', casing: '#8c4570', trim: '#c2a9b8', hp: 90, attack: 'drone',  cooldown: 0.6,  damage: 17, range: 5.5, speed: 7 },

    // 路障：不用凑三个，落地就能挡。相连照样升级，变得更厚
    { id: 'barrier', name: '路障', color: '#ffa040', casing: '#b8794e', trim: '#3d3547', hp: 240, attack: 'wall', special: true, startLevel: 1, armor: 2 },
  ],

  /*
   * 敌人种类。通用字段：
   *   hp / speed / radius   血量、速度（格/秒）、体型半径（格）
   *   baseDamage            到达基地扣多少血
   *   fly + rows            飞行，以及可能出现的高度（行号）；没有 fly 就是地面怪
   *   bob                   飞行怪上下起伏：height 上下各几格、period 一个来回几秒、rise 上升占几成时间、
   *                         surge 往上窜时往前冲得多猛（0 是匀速）。所在的行会跟着变
   *   biteInterval/Damage   贴着墙啃的间隔和伤害。所有走到墙前的怪会一起啃
   *   blastDamage           飞行怪撞到方块自爆的伤害
   *   armor                 每次受击固定减伤，但至少保留四分之一伤害
   *   heavy                 体型大，瘫痪时间减半
   *   shot                  远程攻击：range 是离墙几格停下，0 表示边飞边往正下方投；
   *                         creep 是每开一次火逼近几格
   *   split                 死后分裂成什么、几只
   */
  enemies: {
    ground:   { name: '裂颚体', desc: '爬到墙前就啃，成群结队', color: '#8f7bff', hp: 46, speed: 1.15, radius: 0.34, biteInterval: 0.8, biteDamage: 3.5, baseDamage: 2 },
    // blastDamage 约等于普通方块血量（90）的三分之一
    jelly:    { name: '爆囊水母', desc: '撞到方块自爆', color: '#ff5fc8', fly: true, rows: [2, 3, 4, 5], hp: 40, speed: 1.35, radius: 0.32, bob: { height: 0.9, period: 1.8, rise: 0.38, surge: 0.4 }, blastDamage: 30, baseDamage: 2 },
    runner:   { name: '疾足幼体', desc: '跑得快，血少', color: '#ff8a3d', hp: 20, speed: 2.4, radius: 0.24, biteInterval: 0.5, biteDamage: 2, baseDamage: 1 },
    splitter: { name: '双生孢体', desc: '死后裂成 2 只疾足幼体', color: '#4fb4ff', hp: 60, speed: 0.95, radius: 0.38, biteInterval: 0.9, biteDamage: 3.5, baseDamage: 2, split: { kind: 'runner', count: 2 } },
    spitter:  { name: '蚀酸炮体', desc: '隔着几格打墙顶，边打边逼近', color: '#b6f03c', hp: 42, speed: 1.0, radius: 0.34, baseDamage: 2, shot: { range: 2.6, creep: 0.4, interval: 2.2, damage: 16, speed: 7 } },
    brute:    { name: '壳甲巨兽', desc: '甲壳极厚，小伤害打不动', color: '#ff5a3c', hp: 150, speed: 0.65, radius: 0.47, armor: 4, heavy: true, biteInterval: 1.2, biteDamage: 14, baseDamage: 4 },
    bomber:   { name: '投孢翼体', desc: '从最高处飞过，往下投孢子弹', color: '#ff4470', fly: true, rows: [6], hp: 55, speed: 0.95, radius: 0.36, bob: { height: 0.28, period: 2.4, rise: 0.45, surge: 0.15 }, blastDamage: 20, baseDamage: 2, shot: { range: 0, interval: 1.5, damage: 18, speed: 6 } },
    // 护膜先挨打，打光才掉血，不吃甲壳减伤。shield 是自带护膜（血量的倍数）；
    // aura：每隔 interval 秒给 range 格内的同伴补满护膜（对方血量的 ratio 倍），瘫痪或冰冻时停下
    warden:   { name: '结膜母体', desc: '给身边的同伴套上护膜', color: '#ffcf5a', hp: 80, speed: 0.8, radius: 0.42, biteInterval: 1, biteDamage: 3, baseDamage: 3, shield: 0.4, aura: { range: 2.6, interval: 6, ratio: 0.15 } },
  },

  /*
   * 关卡。守住一关才开下一关。gives 是到这一关时新得到的模块，总比需要它的敌人早一步或同时到。
   * 每波的敌人分 bursts 股、在 duration 秒内出完，两股之间留喘息；hpMul = 血量倍率。
   */
  stages: [
    {
      id: 'anchor', name: '七号锚地', gives: ['laser', 'plasma', 'repair'], // 教学：只有三种，最容易凑齐
      waves: [
        { enemies: { ground: 9, jelly: 4 }, duration: 14, bursts: 2, hpMul: 1.8 },
        { enemies: { ground: 13, jelly: 7, runner: 8 }, duration: 17, bursts: 2, hpMul: 6.1 },
        { enemies: { ground: 16, jelly: 9, splitter: 5 }, duration: 18, bursts: 2, hpMul: 9.5 },
        { enemies: { ground: 17, jelly: 11, runner: 12, splitter: 4 }, duration: 20, bursts: 2, hpMul: 11.4 },
        { enemies: { ground: 18, jelly: 13, runner: 12, splitter: 6 }, duration: 24, bursts: 3, hpMul: 10.8 },
      ],
    },
    {
      id: 'scree', name: '碎岩坡', gives: ['mine', 'gauss'], // 重甲和大批地面怪
      waves: [
        { enemies: { ground: 11, jelly: 2, runner: 4 }, duration: 14, bursts: 2, hpMul: 1.8 },
        { enemies: { ground: 14, jelly: 3, brute: 1 }, duration: 17, bursts: 2, hpMul: 6 },
        { enemies: { ground: 14, jelly: 4, runner: 8, brute: 3 }, duration: 20, bursts: 2, hpMul: 8.7 },
        { enemies: { ground: 16, jelly: 5, splitter: 4, brute: 4 }, duration: 21, bursts: 2, hpMul: 10.9 },
        { enemies: { ground: 16, jelly: 6, runner: 8, splitter: 4, brute: 5 }, duration: 24, bursts: 3, hpMul: 9.8 },
      ],
    },
    {
      id: 'spire', name: '酸雾林', gives: ['flak', 'guard'], // 远程：隔着墙吐酸、从头顶投弹
      waves: [
        { enemies: { ground: 10, jelly: 3, spitter: 2 }, duration: 14, bursts: 2, hpMul: 2 },
        { enemies: { ground: 12, jelly: 6, runner: 8, spitter: 5, bomber: 1 }, duration: 17, bursts: 2, hpMul: 6.4 },
        { enemies: { ground: 12, jelly: 8, spitter: 7, bomber: 2 }, duration: 20, bursts: 2, hpMul: 10.4 },
        { enemies: { ground: 13, jelly: 9, runner: 10, spitter: 8, bomber: 3 }, duration: 20, bursts: 2, hpMul: 13 },
        { enemies: { ground: 12, jelly: 10, splitter: 4, spitter: 9, brute: 2, bomber: 4 }, duration: 24, bursts: 3, hpMul: 10.4 },
      ],
    },
    {
      id: 'gallery', name: '结膜回廊', gives: ['emp'], // 护膜：不破膜就打不动
      waves: [
        { enemies: { ground: 9, jelly: 4, warden: 1 }, duration: 14, bursts: 2, hpMul: 2 },
        { enemies: { ground: 12, jelly: 8, runner: 8, warden: 2 }, duration: 17, bursts: 2, hpMul: 5.7 },
        { enemies: { ground: 13, jelly: 9, splitter: 5, warden: 3 }, duration: 20, bursts: 2, hpMul: 9.1 },
        { enemies: { ground: 14, jelly: 10, spitter: 5, brute: 2, warden: 3 }, duration: 20, bursts: 2, hpMul: 11.4 },
        { enemies: { ground: 14, jelly: 11, runner: 10, splitter: 4, brute: 2, warden: 4 }, duration: 24, bursts: 3, hpMul: 9.1 },
      ],
    },
    {
      id: 'heart', name: '巢心', gives: ['drone'], // 全都来
      waves: [
        { enemies: { ground: 8, jelly: 5, runner: 4, spitter: 1 }, duration: 14, bursts: 2, hpMul: 2 },
        { enemies: { ground: 9, jelly: 7, runner: 6, spitter: 3, warden: 1, bomber: 1 }, duration: 17, bursts: 2, hpMul: 5.3 },
        { enemies: { ground: 9, jelly: 7, splitter: 4, spitter: 5, bomber: 2, warden: 1 }, duration: 20, bursts: 2, hpMul: 8.5 },
        { enemies: { ground: 10, jelly: 8, runner: 6, spitter: 4, brute: 3, bomber: 3, warden: 2 }, duration: 21, bursts: 2, hpMul: 10.3 },
        { enemies: { ground: 10, jelly: 9, runner: 8, splitter: 4, spitter: 5, brute: 3, bomber: 3, warden: 2 }, duration: 26, bursts: 3, hpMul: 7.3 },
      ],
    },
  ],
};
if (typeof module !== 'undefined') module.exports = CONFIG;
