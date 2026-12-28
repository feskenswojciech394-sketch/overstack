# 开发

## 结构

脚本是普通 `<script>`，按 `index.html` 里的顺序加载，每个文件给出一个全局变量。这样双击 `index.html` 就能运行。

| 文件 | 内容 |
| --- | --- |
| `config.js` | 所有数值：场地、队列和保底、节奏、等级、模块、敌人、强化型、关卡、编队、简单模式、技能、星星、强化 |
| `src/board.js` | 棋盘规则：下落、空中合成、塌落、连锁。独立模块，细节写在文件开头 |
| `src/game.js` | 一局的逻辑：发牌、路障、敌人、波次、模块怎么干活、技能、统计。不碰画面 |
| `src/art/tiles.js` | 方块的绘图工具、发光、损伤和护盾 |
| `src/art/blocks.js` | 每种模块的画法 |
| `src/art/arms.js` | 模块放出去的东西：弹丸、地雷、无人机 |
| `src/art/icons.js` | 技能格子上的图标，一个技能一幅小插画，用 `Icons.skill(画布, 名字)` 画 |
| `src/art/foes.js` | 敌人 |
| `src/art/scene.js` | 战场、基地和它的血条、主界面背景 |
| `src/render.js` | 把美术拼成画面：布局、瞄准和合成提示、光束、弹道、特效 |
| `src/music.js` | 配乐 |
| `src/sound.js` | 音效和总音量 |
| `src/story.js` | 剧情、通讯、关卡提示、档案文字 |
| `src/main.js` | 主界面、选关和编队、操作、设置、进度、结算，把上面这些接起来 |

逻辑不知道画面和声音的存在。持续的状态由画面直接读，比如 `game.enemies`、`game.beams`、`game.mines`、`game.drones`、`game.rayNow`；一次性的事放进 `game.events`，由 `main.js` 每帧交给 `render.js` 和 `sound.js`。

## 开一局

```js
new Game(CONFIG, { ...CONFIG.defaults, loadout: ['laser', 'plasma', 'repair'], stage: 0, upgrades: { laser: 1 } }, rng)
```

- `loadout`：编队，模块 id 的数组。不写用 `config.loadout.initial`。
- `stage`：第几关，从 0 数。本关的波次在 `game.waves`。
- `cleared`：守住了几关，决定有哪些技能。不写按 `stage` 算。
- `upgrades`：每种模块强化了几次，不写就是没强化。
- `retries`：同一关连输了几次，简单模式下敌人按 `easy.retry` 减血量和伤害。不写是 0，`easy` 没开时不算。
- `rng`：返回 [0,1) 的函数，测试时换成固定序列，结果可重复。
- `Game.modules(CONFIG, n)`：守住 n 关之后能用哪些模块。
- `Game.skills(CONFIG, n)`：守住 n 关之后有哪些靠关卡解锁的技能，来自 `stages` 的 `skill`。局里用 `game.skillOpen(name)` 查。
- `game.stars`：守住后得几颗星，没守住是 0。第三颗星允许丢几块看 `game.lostCap`，每往后一关多 `stars.lostStep` 块。
- `game.nextWave`：下一波的配置，没有是 null。`game.boss`：场上活着的巢主，没有是 null。
- 操作：`place(来源, 列)`、`move(方块 id, 列)`、`freeze()`、`bomb(x, y)`、`ray(x)`、`callWave()`、`stash(id)`，成功返回 true。

## 存档

全部在 localStorage，键都以 `overstack.` 开头：

| 键 | 内容 |
| --- | --- |
| `overstack.save` | 进度，`{ cleared: 开到第几关, stars: { 关卡 id: 最多星星 }, fails: { 关卡 id: 连输几次 } }` |
| `overstack.progress`、`overstack.stars` | 只有五关时的旧进度，没有 `save` 时从这里搬，搬完留着不动 |
| `overstack.upgrades` | 强化，`{ 模块 id: 次数 }` |
| `overstack.upgradesAll` | “全部解锁”开着时用的那份强化，和正常进度分开 |
| `overstack.loadout` | 上次的编队，模块 id 的数组 |
| `overstack.settings` | 设置面板的开关，`easy` 是“简单模式”，`all` 是“全部解锁”。不认识的旧字段（如 `rescue`）读的时候忽略 |
| `overstack.story`、`overstack.brief` | 剧情、操作要领看过了没有，看过的不再自动弹 |

关卡中间插过新的，旧存档按关卡 `id` 迁移，不清星星和强化。以后再插关卡也要照这个办法，已有的 `id` 不能改。

读出来不合规的会自动修正：没解锁的模块去掉，编队不够最少种数就用默认的补，强化次数超过 `upgrade.max` 就按上限算。声音开关不存，音乐开关存在 `settings` 里。

## 调数值

1. 改 `config.js`，刷新页面就生效。字段的意思写在各段的注释里。
2. 跑 `npm run sim`，让机器人打每一关，按“关卡 × 打法”出表，每格是 `胜率/危急后翻盘率`。
   用法是 `node tools/sim.js [每格局数] [关卡]`：默认每格 12 局、跑全部关卡，`node tools/sim.js 60 3` 只跑第 3 关，`1,5,10` 这样写能挑几关。局数越少越不准，12 局误差大约 ±14%，60 局大约 ±6%。
3. 调某一关时先单跑它看方向，定下来再把全部跑一遍。
4. 主要看**合理编队的胜率**，从第 1 关往后应该慢慢降，不能有哪一关突然卡死。再看第二张表里败在第几波：应该多半败在最后一波，前三波就败得多，说明尖峰太早。翻盘率只作参考。

各种打法在 `tools/sim.js` 的 `COLUMNS` 里：

| 打法 | 看什么 |
| --- | --- |
| 合理编队 | 带上这一关的克制模块，编队写在 `PICKS`。第 1 关八成左右，往后逐关降到四五成 |
| 从不强化 | 星星一颗不花还能不能过 |
| 初始三种 | 不换编队行不行。后面的关应该明显更难，不然编队没有意义 |
| 全部都带 | 带得太杂会难多少 |
| 慢手 | 手速慢的人还有没有机会 |
| 憋五连 | 会憋应该更稳或差不多，不会憋也要能赢 |
| 乌龟流 | 只顾堆路障和维修。胜率应该明显低于合理编队，不然就成了“放几个墙加维修就过关” |
| 简单模式 | 打开以后容易多少，应该明显高于合理编队 |
| 抢着开战 | 一有机会就提前开下一波，会不会反而更赚 |

第二张表是“合理编队”的细节：剩血、丢模块、拿几颗星、败在第几波。调 `stars` 的两条线时看它。

机器人的参数在 `tools/bot.js`：`delay` 是隔几秒放一块，代表手速；`combo` 是憋到几块才合，3 是有就合，4、5 会在局面不急时左右各摆两块、中间留空最后补；`style` 换打法，`turtle` 只堆墙，`rush` 抢着开战。它比真人死板，只能用来比较改动前后。

### 等级

`levels` 是每一级的倍率。`_statsOf` 用它、模块自己的数值和强化次数，算出当前实际数值，画面要射程也从这里取。

升级主要涨射速和射程，单发伤害只涨一点。单发伤害涨多了，高等级激光就能打穿甲壳，高斯便没了用处。

### 合成的档位

`fall.merges` 是一张表，一行一档：`count` 是一次连上几块，`up` 是升几级，`shield` 是送的护盾，等于新血量的几倍，不写就不送。

- 棋盘从大到小找第一个够得着、又不超过 `maxLevel` 的档位。
- 按 `count` 从小到大写。最小的那一档决定至少几块才合成，而且必须只升 1 级，不然快到最高级时找不到能用的档位，会报错。
- 画面提示和结算统计会跟着变。操作要领要用到带护盾和升两级的档位，两种至少各留一个。有几项测试写死了现在的档位。

## 加一种模块

1. `config.js` 的 `blocks` 加一条，注释里有字段说明。先想清楚它对付什么、和已有的有什么不同；答不上来就别加，队列里多一种用不上的，别的就更难凑齐。
2. 放进某一关的 `gives`，每种只能给一次，要早于或同时于需要它的敌人。`special: true` 的不进队列，不用给。
3. `src/art/blocks.js` 里加一个和 `id` 同名的画法，工具在 `tiles.js` 的 `toolbox`。轮廓和核心都要和已有的明显不同，每种只留几个大块面。没写会借用激光的样子。
   颜色在 `config.js`：`color` 是核心的霓虹色，`casing`、`trim` 是外壳的主色和配色，三个最好不同色系。未激活时的压暗、核心大小和发光由工具统一处理。
4. `attack` 能用现成的就用现成的。新的要在 `game.js` 里实现，在 `story.js` 的 `tiles` 里写 `use`、`role`、`lore`，少了会报错。会发射弹丸的，在 `arms.js` 的 `SHOTS` 里加样子，少了也会报错。
5. 出战页一排放所有模块，列数写死在 `style.css` 的 `#squad`（9 种加路障），两处都要跟着改。

现成的 `attack`：

| 值 | 作用 | 专用字段 | 在哪 |
| --- | --- | --- | --- |
| `laser` | 锁住目标持续照射，几级几道 | `beam`：`time` 照多久，`tick` 多久结算一次。`damage` 是每道每秒的伤害，`cooldown` 是照完歇多久 | `_shine` |
| `plasma` | 追踪光球，命中后溅射 | `speed`、`blast` 溅射半径，`spill` 旁边的吃几成 | `_strike` |
| `flak` | 追踪弹，只瞄空中，命中后溅射 | `speed`、`blast`、`spill` | `_act`、`_strike` |
| `heal` | 修伤得最重的一块，没有就补基地 | `amount`、`reach`，`base` 每次给基地补几点 | `_mend` |
| `mine` | 往墙外布雷 | `blast` 爆炸半径，`spill` 旁边的吃几成，`stock` 1 级时最多留几颗 | `_layMine`、`_updateMines` |
| `gauss` | 瞬间贯穿整条直线，无视甲壳和护膜 | `spill` 路上顺带的吃几成 | `_rail` |
| `guard` | 打最近的敌人，并拦截敌弹 | `speed`、`intercept` 隔几秒拦一发 | `_intercept` |
| `emp` | 清护膜、瘫痪，不扣血 | `targets`、`stun`、`immune`，`bossStrip` 对巢主一次削几成护膜，`expose` 瘫痪时多受几成伤害 | `_zap` |
| `drone` | 放出无人机追敌人，几级几架 | `speed` | `_updateDrones` |
| `wall` | 不攻击 | | |

`armor`、`startLevel`、`reach` 每种都能用。新字段要跟着等级或强化变，加在 `_statsOf` 里。

## 加一关

1. `config.js` 的 `stages` 加一条：`id`、`name`、`gives`、`waves`，给技能的再写 `skill`，现成的只有 `bomb` 和 `ray`。顺序就是解锁顺序。每波的 `name` 是主题，`enemies` 写来什么、来多少，名字后面带 `+` 的是强化型，要加引号，如 `'ground+': 3`；`duration`、`bursts`、`hpMul` 的意思见注释。
2. `src/story.js` 的 `stages` 里用同一个 `id` 加 `tip`（出战页怎么防）和 `open`（开局弦说的话），少了会报错；除了最后一关，还要写 `won`。最后一关守住后用 `endings.won`，所以加在末尾时，要给原来的最后一关补上 `won`。
3. 波数不是 5 时，`story.js` 的 `comms.waveStart`、`comms.waveEnd` 也要跟着改，它们按第几波取。
4. `tools/sim.js` 的 `PICKS` 里给这一关写一套合理编队，不然模拟会报错。
5. 背景在 `src/art/scene.js` 的 `THEMES` 里按同一个 `id` 找，没写就用第一关的。
6. 出战页一排放所有关卡，列数写死在 `style.css` 的 `#stages`，要跟着改，再看看窄屏放不放得下。

## 加一种技能

以靠关卡解锁、要瞄准的为例，照着 `bomb` 改：

1. `config.js` 的 `skills` 加一条，至少有 `cooldown`，并写进某一关的 `skill`。
2. `src/game.js`：`cooldowns` 和 `skillOpen` 里加上名字，再写施放的方法。
3. `src/art/icons.js` 的 `paint` 里画图标，`index.html` 的 `#skills` 里加按钮 `skill-名字`。名字要对上，缺一边就报错。图标底下会压名字，主体画在上面。
4. `src/main.js`：`SKILLS`、`fire`、`syncPanels` 的 `usable`，还有几处写着 `['bomb', 'ray']` 的地方。准星在 `src/render.js` 的 `_skillAim`。
5. `src/story.js` 的 `skills` 里写 `use` 和 `role`，少了会报错。

数字键按格子从左到右排，现在到 6 为止，多了要改 `main.js` 里的按键判断。

## 加一种敌人

1. `config.js` 的 `enemies` 加一条，并放进某一波。攻击方式能用下面现成的就用，新的要在 `game.js` 里实现。
2. `src/art/foes.js` 加画法；没有时会用一个通用的样子。
3. `src/story.js` 的 `foes` 里补 `intro`、`lore`、`tip`，少了会报错。
4. 有模块专门对付它时，看看 `main.js` 的 `COUNTERS` 能不能认出来，出战页靠它给模块加小标记。

现成的攻击方式，字段的意思见 `enemies` 上面的注释：

| 字段 | 作用 |
| --- | --- |
| `biteInterval`、`biteDamage` | 走到墙前啃 |
| `sweep` | 每次出手连带打到身边几格 |
| `burst` | 走到墙前，引信烧完自爆 |
| `dive`、`blast`、`goo` | 飞行怪靠近后俯冲，炸一片，可以带黏液 |
| `shot` | 远程弹，`random` 是射程内随便挑一块 |
| `missile` | 停在远处放追踪弹 |
| `drain` | 叮在方块上吸血 |
| `rays` | 同时照几块 |
| `volley` | 一轮连打几下 |
| `aura`、`mend` | 给同伴套护膜、回血 |
| `split` | 死后分裂 |

设计新敌人时先想它怎么绕开“墙加维修”。只会走到墙前啃的，堆多少血都没有威胁。

敌人对象里，`kind` 永远是基础 `id`，强化型看 `elite`。给画面用的状态：`charge` 蓄力进度 0–1，`diving` 正在俯冲，`latched` 叮在哪块上，`rays` 这一刻照着的点。敌弹 `homing` 为真的会拐弯。方块的 `goo` 是还粘着几秒。

## 事件

`game.events` 里每条都有 `type`。坐标单位是格，`color` 是模块的颜色。画面和音效不认识的会忽略。

| 事件 | 什么时候 | 附带 |
| --- | --- | --- |
| `place`、`move` | 玩家投下、挪动 | `col` |
| `land` | 方块落定 | `col, row` |
| `merge` | 合成 | `block, col, row, from, level, tier, consumed, eaten, chain, air, color` |
| `laser` | 光束刚锁住目标，只发一次；照着的过程看 `game.beams` | `x, y, tx, ty, color` |
| `shoot` | 发射弹丸或扔雷 | `attack` |
| `hit` | 弹丸命中，或砸怪 | `x, y, color` |
| `splash` | 等离子、防空弹命中溅射 | `x, y, range, color` |
| `rail` | 高斯开炮，从炮口到射程尽头 | `x, y, tx, ty, color` |
| `emp` | 电磁放电 | `x, y, color, range, targets` |
| `heal` | 维修，连到被修的那块；补基地时连到基地 | `x, y, tx, ty, color` |
| `intercept` | 拦下敌弹 | `x, y, tx, ty, color` |
| `mineBlast` | 地雷爆炸 | `x, y, range, color` |
| `cut` | 无人机打中 | `x, y, color` |
| `shieldBreak` | 方块的护盾破了 | `col, row, block` |
| `blockBreak` | 方块被打掉 | `col, row, block` |
| `foeShield` | 结膜母体给周围套护膜 | `x, y, range` |
| `foeShieldBreak` | 敌人的护膜破了 | `x, y, radius` |
| `foeHeal` | 巢主给周围回血 | `x, y, range` |
| `foeHit` | 酸液、孢子弹、追踪弹打中 | `x, y, kind` |
| `foeCharge` | 敌人开始蓄力 | `x, y, kind` |
| `foeLaunch` | 放出追踪弹 | `x, y, kind` |
| `foeRay` | 柱兽的光束开始照，照着的点看敌人的 `rays` | `x, y, kind` |
| `strike` | 巢主打出一下 | `x, y, tx, ty, kind` |
| `dive` | 飞行怪开始俯冲 | `x, y, kind` |
| `blast` | 飞行怪撞上方块自爆 | `x, y, kind, range` |
| `goo` | 黏液溅开 | `x, y, range` |
| `burst` | 甲虫自爆 | `x, y, range, kind` |
| `latch` | 飞虱叮上方块 | `x, y` |
| `drain` | 正在吸，隔一小会儿发一次 | `x, y, tx, ty` |
| `boss`、`bossDown` | 巢主登场、倒下 | `x, y` |
| `kill` | 敌人被打死 | `x, y, kind, elite` |
| `baseHit` | 敌人到达基地，`toll` 是扣了几点血 | `y, toll` |
| `freeze` | 用了冰冻 | |
| `bombDrop` | 炸弹开始落，`time` 秒后炸 | `x, y, time` |
| `bombHit` | 炸弹炸开 | `x, y, range` |
| `ray` | 轨道射线开始照 | `x, time, width` |
| `callWave` | 提前开战，`bonus` 是多发了几块 | `bonus` |
| `lastStand` | 触发最后防线 | |
| `wave` | 一波开始。`fresh` 是前面的关和波都没见过的敌人 | `wave, name, fresh` |
| `won`、`lost` | 一局结束 | |

## 测试

`npm test`，需要 Node 20 以上，不用安装依赖。只跑一部分：`node --test tests/board.test.js`。覆盖棋盘规则、一局的逻辑和数值约束；画面和声音要打开页面自己看、自己听。

## 约定

- 数值只放在 `config.js`。
- 不使用任何现有游戏的名称、素材和关卡。
- 不加依赖，不加构建步骤。
