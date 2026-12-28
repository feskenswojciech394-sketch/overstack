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
    // 保底：差一块就能合成的种类，最多白等几块就一定发。场上一个能输出的都没有时，等得更短
    pityWait: 3,
    pityWaitNoAttack: 1,
  },

  timing: {
    prep: 45,             // 准备时间
    waveGap: 3,           // 两波之间
    callBonus: 5,         // 提前开战：每省下这么多秒，立刻多发 1 块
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
   * 简单模式：设置里的开关，默认关。平时没有这些照顾，守不住就是守不住。
   */
  easy: {
    // 补给：每被打掉一个方块，下一块提前几秒到
    supplyPerLoss: 1.8,
    // 最后防线：基地血量第一次跌到这个比例，把敌人全推回墙外、
    // 定住几秒、削掉一部分当前血量，同时补满队列。每局一次
    lastStand: { hpRatio: 0.5, pushBack: 6, stun: 3, cut: 0.5 },
    // 失败支援：同一关每连输一次，敌人血量和伤害各减 step，最多算 max 次；守住就清零
    retry: { step: 0.07, max: 3 },
  },

  // 设置面板的默认值
  defaults: { music: true, bag: false, smash: false, stash: false, easy: false },

  // 编队：出战前从已解锁的模块里选几种，队列只发选中的。
  // 带得少容易凑齐，带得多能应付的情况多。路障不占名额
  loadout: { min: 3, max: 6, initial: ['laser', 'plasma', 'repair'] },

  // 星星：守住一关得 1 颗；基地血量不低于 hp（比例）再得 1 颗；丢的模块不超过 lost 块再得 1 颗，每往后一关多放宽 lostStep 块（路障不算丢，放心拿去顶）
  stars: { hp: 0.7, lost: 18, lostStep: 5 },
  // 强化：花 1 颗星给一种模块强化一次，最多 max 次。每次血量、威力、射程加基础值的 step，冷却减 step
  upgrade: { max: 3, step: 0.05 },

  smash: { damage: 30 },

  skills: {
    move: { cooldown: 18 },
    freeze: { cooldown: 30, duration: 3 },
    // 路障不占队列，自己按时间攒；initial 是开局自带几块，max 是最多攒几块
    barrier: { cooldown: 15, max: 3, initial: 2 },
    bomb: { cooldown: 20, fall: 0.45, damage: 34, radius: 1.1 },      // 点哪炸哪，空中地面都炸；血量倍率按当前波的一半算，后期不至于没用
    ray: { cooldown: 60, time: 3, width: 1.3, damage: 70 },          // 从天上照一整列，damage 是每秒；同样按当前波的一半算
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
   *   路障    挡            不进随机队列，左下角自己攒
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
    { id: 'flak',   name: '防空',   color: '#1fc8ff', casing: '#24528a', trim: '#b4c6cf', hp: 90, attack: 'flak',   cooldown: 1.3,  damage: 64, range: 8.5, speed: 9, blast: 1.1, spill: 0.45 },
    { id: 'repair', name: '维修',   color: '#35f58c', casing: '#25877f', trim: '#e6dab8', hp: 90, attack: 'heal',   cooldown: 1,  amount: 20, range: 3, reach: 1, base: 0.02 },
    { id: 'mine',   name: '地雷',   color: '#e9f53a', casing: '#56622f', trim: '#d09a2c', hp: 90, attack: 'mine',   cooldown: 3.2,  damage: 34, range: 6,   blast: 1.1, spill: 0.5, stock: 2 },
    { id: 'gauss',  name: '高斯',   color: '#b06bff', casing: '#33707c', trim: '#b98aa4', hp: 90, attack: 'gauss',  cooldown: 4.5,  damage: 75, range: 7.5, spill: 0.35 },
    { id: 'guard',  name: '拦截',   color: '#7f95ff', casing: '#a3483a', trim: '#56629e', hp: 90, attack: 'guard',  cooldown: 0.6,  damage: 17,  range: 5.5, speed: 14, intercept: 0.5 },
    // targets 是 1 级时一次电几个，每升一级多两个；stun 是瘫痪几秒，heavy 的敌人减半；immune 秒内不会再被瘫痪；expose 是瘫痪时多受几成伤害；bossStrip 是对巢主一次最多削掉护膜上限的几成
    { id: 'emp',    name: '电磁',   color: '#ff5cc4', casing: '#45569a', trim: '#c4764a', hp: 90, attack: 'emp',    cooldown: 3,  range: 5,   targets: 7, stun: 1.8, immune: 3, expose: 0.8, bossStrip: 0.35 },
    { id: 'drone',  name: '无人机', color: '#22f0e0', casing: '#8c4570', trim: '#c2a9b8', hp: 90, attack: 'drone',  cooldown: 0.6,  damage: 24, range: 5.5, speed: 7 },

    // 路障：不用凑三个，落地就能挡。相连照样升级，变得更厚
    { id: 'barrier', name: '路障', color: '#ffa040', casing: '#b8794e', trim: '#3d3547', hp: 150, attack: 'wall', special: true, startLevel: 1, armor: 1 },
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
  /*
   * 敌人。血量还要乘每波的 hpMul。名字后面带 + 的（如 'ground+'）是强化型，倍率见 elite。
   * fly 走空中，rows 是出场高度；bob 上下微微起伏：height 幅度（格），period 一个来回几秒，rise 上升占的比例，surge 前进快慢的变化幅度
   * sweep 每次出手打到身边 reach 格内的所有方块，正面那块吃满，其余吃 ratio
   * blast 碰到就炸，伤害从中心往外减到 0；dive 离方块 range 格内，停 delay 秒再俯冲过去；goo 炸到的方块几秒内不干活也不能合成
   * burst 走到墙前引信烧 fuse 秒后自爆，没炸之前打死就没事
   * shot 远程弹，random 是在射程内随便挑一块，不只打墙顶；creep 每开一次火逼近几格
   * drain 贴在方块上吸，吸多少自己回多少（乘 heal）；missile 追踪弹，拦截能打掉；rays 同时照几个不同的方块；volley 一轮连打几下
   * shield 自带护膜（血量的倍数），先挨打，打光才掉血；aura 给同伴补满护膜，mend 给同伴回血，瘫痪或冰冻时都停下
   * armor 每次受击减伤；resist 掉血时打几折；heavy 瘫痪时间减半；boss 有血条
   */
  enemies: {
    ground:   { name: '裂颚体', desc: '爬到墙前就啃，成群结队', color: '#8f7bff', hp: 46, speed: 1.15, radius: 0.34, biteInterval: 0.8, biteDamage: 3.5, sweep: { reach: 1.8, ratio: 0.5 }, baseDamage: 2 },
    jelly:    { name: '爆囊水母', desc: '慢慢飘过来，靠近就俯冲自爆', color: '#ff5fc8', fly: true, rows: [2, 3, 4, 5], hp: 40, speed: 0.8, radius: 0.32, bob: { height: 0.12, period: 2.8, rise: 0.4, surge: 0.15 }, dive: { range: 2.2, delay: 0.4, speed: 2 }, blast: { radius: 1.6, damage: 34 }, baseDamage: 2 },
    slime:    { name: '黏囊水母', desc: '炸开一滩黏液，粘住的方块几秒不能用', color: '#5dff7a', fly: true, rows: [2, 3, 4, 5], hp: 40, speed: 0.8, radius: 0.32, bob: { height: 0.12, period: 3.2, rise: 0.4, surge: 0.15 }, dive: { range: 2.2, delay: 0.4, speed: 2 }, blast: { radius: 1.6, damage: 24 }, goo: 6, baseDamage: 2 },
    runner:   { name: '疾足幼体', desc: '跑得快，血少', color: '#ff8a3d', hp: 20, speed: 2.4, radius: 0.24, biteInterval: 0.5, biteDamage: 2, baseDamage: 1 },
    popper:   { name: '爆腹甲虫', desc: '贴到墙前自爆，炸穿一片', color: '#ffb02e', hp: 34, speed: 1.05, radius: 0.3, burst: { fuse: 0.9, radius: 1.7, damage: 55 }, baseDamage: 2 },
    splitter: { name: '双生孢体', desc: '死后裂成 2 只疾足幼体', color: '#4fb4ff', hp: 60, speed: 0.95, radius: 0.38, biteInterval: 0.9, biteDamage: 3.5, sweep: { reach: 1.8, ratio: 0.5 }, baseDamage: 2, split: { kind: 'runner', count: 2 } },
    spitter:  { name: '蚀酸炮体', desc: '隔着几格随机吐酸，墙后也打得到', color: '#b6f03c', hp: 42, speed: 1.0, radius: 0.34, baseDamage: 2, shot: { range: 3.2, creep: 0.3, interval: 2.2, damage: 16, speed: 7, random: true } },
    brute:    { name: '壳甲巨兽', desc: '甲壳极厚，一拳扫到墙后面', color: '#ff5a3c', hp: 150, speed: 0.65, radius: 0.47, armor: 4, heavy: true, biteInterval: 1.5, biteDamage: 14, sweep: { reach: 2.1, ratio: 0.5 }, baseDamage: 4 },
    bomber:   { name: '投孢翼体', desc: '从最高处飞过，往下投孢子弹', color: '#ff4470', fly: true, rows: [6], hp: 55, speed: 0.9, radius: 0.36, bob: { height: 0.1, period: 2.6, rise: 0.45, surge: 0.1 }, blast: { radius: 1.2, damage: 20 }, baseDamage: 2, shot: { range: 0, interval: 1.5, damage: 18, speed: 6 } },
    warden:   { name: '结膜母体', desc: '给身边的同伴套上护膜', color: '#ffcf5a', hp: 80, speed: 0.8, radius: 0.42, biteInterval: 1, biteDamage: 3, baseDamage: 3, shield: 0.4, aura: { range: 2.6, interval: 9, ratio: 0.15 } },
    leech:    { name: '噬能飞虱', desc: '绕过墙，叮住一块就吸，边吸边回血', color: '#c04bff', fly: true, rows: [3, 4, 5], hp: 70, speed: 1.1, radius: 0.32, bob: { height: 0.15, period: 2, rise: 0.45, surge: 0.1 }, drain: { range: 4.5, dps: 20, heal: 1 }, baseDamage: 2 },
    floater:  { name: '浮囊巢体', desc: '停在远处放追踪弹，护膜很厚', color: '#46d8ff', fly: true, rows: [4, 5], hp: 70, speed: 0.45, radius: 0.5, shield: 1.5, bob: { height: 0.1, period: 4, rise: 0.5, surge: 0 }, missile: { range: 6, count: 2, windup: 0.8, interval: 5.5, damage: 24, speed: 3.2 }, baseDamage: 3 },
    tripod:   { name: '三瞳柱兽', desc: '三只眼同时照三块，墙后也躲不掉', color: '#ff3d6e', hp: 190, speed: 0.6, radius: 0.5, heavy: true, resist: 0.5, shield: 0.6, rays: { range: 4.2, count: 3, windup: 0.8, time: 1.2, interval: 3, dps: 24 }, baseDamage: 4 },
    boss:     { name: '巢主', desc: '整座巢的意志，一轮连打六下', color: '#ffe14d', hp: 480, speed: 0.4, radius: 0.85, heavy: true, boss: true, armor: 3, shield: 0.6, volley: { range: 5, count: 6, windup: 1, gap: 0.22, interval: 4.5, damage: 34 }, mend: { range: 3.5, interval: 5, ratio: 0.12 }, baseDamage: 12 },
  },

  elite: { hp: 2.4, shield: 0.5, damage: 1.5, scale: 1.18, baseDamage: 2 }, // 强化型：血、伤害、体型乘几倍，另加血量几成的护膜

  /*
   * 关卡。守住一关才开下一关。gives 是到这一关时新得到的模块，skill 是新得到的技能，总比需要它的敌人早一步或同时到。
   * 每波有个主题（name），敌人分 bursts 股、在 duration 秒内出完，两股之间留喘息；hpMul = 血量倍率。
   */
  stages: [
    {
      id: 'anchor', name: '七号锚地', gives: ['laser', 'plasma', 'repair'], skill: 'bomb', // 教学：只有三种，最容易凑齐
      waves: [
        { name: '先头', enemies: { ground: 9, jelly: 3 }, duration: 14, bursts: 2, hpMul: 1.8 },
        { name: '地面潮', enemies: { ground: 34 }, duration: 17, bursts: 2, hpMul: 4.7 },
        { name: '空袭', enemies: { jelly: 29 }, duration: 18, bursts: 3, hpMul: 6.9 },
        { name: '奔袭', enemies: { ground: 27, 'ground+': 3, runner: 24 }, duration: 20, bursts: 2, hpMul: 8.7 },
        { name: '合围', enemies: { ground: 30, 'ground+': 3, jelly: 20, runner: 17 }, duration: 24, bursts: 3, hpMul: 8.5 },
      ],
    },
    {
      id: 'scree', name: '碎岩坡', gives: ['mine'], // 会自爆的甲虫：一只也别放到墙边
      waves: [
        { name: '先头', enemies: { ground: 10, runner: 4 }, duration: 14, bursts: 2, hpMul: 1.8 },
        { name: '爆破队', enemies: { ground: 22, popper: 11 }, duration: 17, bursts: 2, hpMul: 6.9 },
        { name: '空袭', enemies: { jelly: 25 }, duration: 18, bursts: 3, hpMul: 8.1 },
        { name: '孢体群', enemies: { ground: 25, splitter: 11, popper: 11 }, duration: 21, bursts: 2, hpMul: 12 },
        { name: '合围', enemies: { ground: 29, jelly: 14, popper: 14, runner: 14 }, duration: 24, bursts: 3, hpMul: 11.4 },
      ],
    },
    {
      id: 'mire', name: '黏沼', gives: ['flak'], // 黏液：粘住的方块几秒不能用、不能合
      waves: [
        { name: '先头', enemies: { ground: 9, slime: 4 }, duration: 14, bursts: 2, hpMul: 2 },
        { name: '黏液潮', enemies: { slime: 40, ground: 18 }, duration: 17, bursts: 2, hpMul: 3.2 },
        { name: '空袭', enemies: { jelly: 40, slime: 22, 'jelly+': 4 }, duration: 19, bursts: 3, hpMul: 4.8 },
        { name: '空地夹击', enemies: { ground: 24, popper: 13, splitter: 4, jelly: 34, slime: 8 }, duration: 21, bursts: 2, hpMul: 4.6 },
        { name: '合围', enemies: { slime: 14, 'slime+': 4, jelly: 14, 'jelly+': 4, ground: 12, 'ground+': 1, popper: 9, 'popper+': 6, brute: 1 }, duration: 24, bursts: 3, hpMul: 6.6 },
      ],
    },
    {
      id: 'quarry', name: '裂石场', gives: ['gauss'], // 重甲
      waves: [
        { name: '先头', enemies: { ground: 10, jelly: 3 }, duration: 14, bursts: 2, hpMul: 2 },
        { name: '巨兽', enemies: { brute: 2, ground: 29 }, duration: 17, bursts: 2, hpMul: 5.7 },
        { name: '空袭', enemies: { jelly: 24, slime: 16 }, duration: 19, bursts: 3, hpMul: 7.2 },
        { name: '重甲队', enemies: { brute: 7, splitter: 14 }, duration: 21, bursts: 2, hpMul: 9.9 },
        { name: '合围', enemies: { ground: 33, jelly: 19, brute: 5, popper: 14, 'ground+': 5 }, duration: 24, bursts: 3, hpMul: 9.4 },
      ],
    },
    {
      id: 'spire', name: '酸雾林', gives: ['guard'], // 远程：隔着墙吐酸、从头顶投弹
      waves: [
        { name: '先头', enemies: { ground: 10, spitter: 2 }, duration: 14, bursts: 2, hpMul: 2 },
        { name: '远程压制', enemies: { spitter: 19 }, duration: 17, bursts: 2, hpMul: 5.8 },
        { name: '空袭', enemies: { bomber: 8, jelly: 24 }, duration: 19, bursts: 2, hpMul: 9 },
        { name: '远程压制', enemies: { spitter: 21, ground: 21, runner: 17 }, duration: 21, bursts: 2, hpMul: 11.2 },
        { name: '合围', enemies: { ground: 25, spitter: 17, bomber: 8, slime: 17, brute: 4 }, duration: 24, bursts: 3, hpMul: 9.7 },
      ],
    },
    {
      id: 'gallery', name: '结膜回廊', gives: ['emp'], // 护膜：不破膜就打不动
      waves: [
        { name: '先头', enemies: { ground: 10, warden: 1 }, duration: 14, bursts: 2, hpMul: 2 },
        { name: '护膜队', enemies: { ground: 35, warden: 5 }, duration: 17, bursts: 2, hpMul: 6 },
        { name: '空袭', enemies: { jelly: 18, slime: 12, bomber: 5 }, duration: 19, bursts: 2, hpMul: 7 },
        { name: '重甲队', enemies: { 'ground+': 5, ground: 20, brute: 2, warden: 5, spitter: 10 }, duration: 21, bursts: 2, hpMul: 11 },
        { name: '合围', enemies: { ground: 35, 'ground+': 2, jelly: 28, splitter: 10, warden: 5 }, duration: 24, bursts: 3, hpMul: 12 },
      ],
    },
    {
      id: 'roost', name: '噬光穹顶', gives: [], skill: 'ray', // 绕过墙直接叮后排的飞虱
      waves: [
        { name: '先头', enemies: { ground: 8, leech: 2 }, duration: 14, bursts: 2, hpMul: 2 },
        { name: '虫群', enemies: { leech: 17, ground: 17 }, duration: 17, bursts: 2, hpMul: 4.8 },
        { name: '地面潮', enemies: { ground: 38, popper: 17, runner: 17 }, duration: 20, bursts: 2, hpMul: 7.6 },
        { name: '虫群', enemies: { leech: 21, bomber: 8 }, duration: 21, bursts: 2, hpMul: 8.8 },
        { name: '合围', enemies: { 'ground+': 8, ground: 21, leech: 15, spitter: 13, slime: 13 }, duration: 24, bursts: 3, hpMul: 8 },
      ],
    },
    {
      id: 'drift', name: '浮囊海', gives: ['drone'], // 停在远处放追踪弹
      waves: [
        { name: '先头', enemies: { ground: 8, floater: 1 }, duration: 14, bursts: 2, hpMul: 2 },
        { name: '导弹雨', enemies: { floater: 10, ground: 21 }, duration: 18, bursts: 2, hpMul: 5.8 },
        { name: '空袭', enemies: { jelly: 31, slime: 18, leech: 9 }, duration: 20, bursts: 2, hpMul: 8.1 },
        { name: '重甲队', enemies: { brute: 10, floater: 8, warden: 5 }, duration: 21, bursts: 2, hpMul: 10.4 },
        { name: '合围', enemies: { ground: 31, floater: 10, 'jelly+': 10, popper: 16, spitter: 13 }, duration: 25, bursts: 3, hpMul: 9.4 },
      ],
    },
    {
      id: 'pillars', name: '三瞳柱林', gives: [], // 三束光同时照三块
      waves: [
        { name: '先头', enemies: { ground: 8, runner: 6, spitter: 2 }, duration: 14, bursts: 2, hpMul: 2 },
        { name: '巨瞳', enemies: { tripod: 4, ground: 16 }, duration: 18, bursts: 2, hpMul: 4.5 },
        { name: '空袭', enemies: { floater: 8, leech: 12, jelly: 16 }, duration: 20, bursts: 2, hpMul: 7.4 },
        { name: '远程压制', enemies: { 'spitter+': 8, spitter: 12, warden: 4 }, duration: 21, bursts: 2, hpMul: 8.3 },
        { name: '合围', enemies: { tripod: 6, ground: 20, popper: 16, slime: 16, leech: 8 }, duration: 25, bursts: 3, hpMul: 7.4 },
      ],
    },
    {
      id: 'heart', name: '巢心', gives: [], // 全都来，最后是巢主
      waves: [
        { name: '先头', enemies: { ground: 8, jelly: 5, spitter: 2 }, duration: 14, bursts: 2, hpMul: 2 },
        { name: '空袭', enemies: { jelly: 24, slime: 12, leech: 10, floater: 2 }, duration: 18, bursts: 2, hpMul: 5.1 },
        { name: '重甲队', enemies: { brute: 6, tripod: 2, warden: 4, ground: 16 }, duration: 20, bursts: 2, hpMul: 8.2 },
        { name: '虫群', enemies: { leech: 14, popper: 16, runner: 24, 'spitter+': 4 }, duration: 21, bursts: 2, hpMul: 9.7 },
        { name: '巢主', enemies: { boss: 1, ground: 24, jelly: 20, popper: 8, warden: 2 }, duration: 24, bursts: 3, hpMul: 7.2 },
      ],
    },
  ],
};
if (typeof module !== 'undefined') module.exports = CONFIG;
