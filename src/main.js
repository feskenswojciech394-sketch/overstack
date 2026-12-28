/* 把逻辑、画面、剧情和操作接起来。 */
(() => {
  const $ = (id) => document.getElementById(id);
  const app = $('app');
  const canvas = $('game');
  const renderer = new Renderer(canvas, CONFIG);
  const giver = (id) => CONFIG.stages.findIndex((s) => s.gives.includes(id) || s.skill === id); // 到哪一关得到这个模块或技能
  const typeById = Object.fromEntries(CONFIG.blocks.map((t) => [t.id, t]));
  const STEP = 1 / 60;

  const LOW_HP = 0.35; // 基地血量低于这个比例时报警
  const el = (tag, props, ...kids) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...kids);
    return node;
  };
  const picture = (size, draw) => {
    const c = el('canvas', { width: size, height: size });
    draw(c);
    return c;
  };
  /** 'ground+' 是强化型的裂颚体 */
  const foeKind = (key) => key.replace('+', '');
  const foesOf = (stages) => new Set(stages.flatMap((s) => s.waves.flatMap((w) => Object.keys(w.enemies).map(foeKind))));
  const tint = (node, color) => { node.style.setProperty('--c', color); return node; };

  // 要瞄准的技能。数值在 config.js 的 skills，用途在 story.js
  const SKILLS = {
    bomb: { name: '投弹', color: '#ff9a3d', hint: '点一下要炸的地方' },
    ray: { name: '射线', color: '#7fd8ff', hint: '点一下要照的那一列' },
  };

  const skillName = { move: '挪动', freeze: '冰冻', ...Object.fromEntries(Object.entries(SKILLS).map(([k, s]) => [k, s.name])) };

  let settings = loadSettings();

  // ---------- 进度和编队 ----------

  const STAGES = CONFIG.stages;
  const MODULES = CONFIG.blocks.filter((t) => !t.special);
  const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(`overstack.${key}`)) ?? fallback; } catch { return fallback; } };
  const write = (key, value) => { try { localStorage.setItem(`overstack.${key}`, JSON.stringify(value)); } catch { /* 存不了就只管这一次 */ } };

  const saved = loadProgress();
  let { cleared } = saved;     // 开到第几关：前面这些和下一关都能打
  const fails = saved.fails;   // 关卡 id → 连输了几次，守住就清掉
  const best = saved.stars;    // 关卡 id → 拿过的最多星星，没守住过就没有
  let squad = read('loadout', CONFIG.loadout.initial);
  const fresh = new Set(); // 刚得到、还没点过的模块
  // 模块 id → 强化了几次。“全部解锁”另存一份，关掉后原来那份还在
  const upgrades = { upgrades: tidy(read('upgrades', {})), upgradesAll: tidy(read('upgradesAll', {})) };
  function tidy(saved) {
    const ok = Object.entries(saved || {}).filter(([id, n]) => typeById[id] && n > 0);
    return Object.fromEntries(ok.map(([id, n]) => [id, Math.min(CONFIG.upgrade.max, Math.floor(n))]));
  }
  /** 进度按关卡 id 存。没有新存档就从只有五关时的旧存档搬过来，旧的留着不动 */
  function loadProgress() {
    const count = (n, max) => Math.min(max, Math.max(0, Math.floor(n) || 0));
    const save = read('save', null);
    if (save && typeof save === 'object') {
      const pick = (saved, max) => Object.fromEntries(STAGES.map((s) => [s.id, count(saved?.[s.id], max)]).filter(([, n]) => n));
      return { cleared: count(save.cleared, STAGES.length), stars: pick(save.stars, 3), fails: pick(save.fails, 99) };
    }
    const old = ['anchor', 'scree', 'spire', 'gallery', 'heart'];
    const done = count(read('progress', 0), old.length);
    const had = read('stars', []);
    const stars = Object.fromEntries(old.map((id, i) => [id, Math.max(count(had?.[i], 3), i < done ? 1 : 0)]).filter(([, n]) => n));
    // 当时每守住一关得到的模块。新关卡至少开到能拿到它们的那一关，已经有的不会没了
    const gave = [[], ['mine', 'gauss'], ['flak', 'guard'], ['emp'], ['drone']].slice(0, done + 1).flat();
    const reach = Math.max(done && STAGES.findIndex((s) => s.id === old[done - 1]) + 1, ...gave.map(giver));
    return { cleared: reach, stars, fails: {} };
  }
  const saveProgress = () => write('save', { cleared, stars: best, fails });
  const upgradeKey = () => (settings.all ? 'upgradesAll' : 'upgrades');
  const boosts = () => upgrades[upgradeKey()];

  const passed = () => (settings.all ? STAGES.length : cleared);
  const isOpen = (i) => i <= passed();
  const unlocked = (id) => Game.modules(CONFIG, passed()).includes(id);
  /** 去掉没解锁的，不够最少种数就用默认编队补 */
  function fixSquad() {
    const { min, max, initial } = CONFIG.loadout;
    const want = Array.isArray(squad) ? squad.filter(unlocked) : [];
    for (const id of initial) if (want.length < min && !want.includes(id)) want.push(id);
    squad = MODULES.map((t) => t.id).filter((id) => want.includes(id)).slice(0, max);
    if (!isOpen(stage)) stage = frontier();
  }
  const bestOf = (i) => best[STAGES[i].id] || 0;
  /** 第一个还没守住的关 */
  function frontier() {
    const i = STAGES.findIndex((_, n) => !bestOf(n));
    return i < 0 ? STAGES.length - 1 : i;
  }
  let stage = frontier(); // 出战页选中的关
  const starsLeft = () => {
    const total = settings.all ? STAGES.length * 3 : STAGES.reduce((n, _, i) => n + bestOf(i), 0);
    return Math.max(0, total - Object.values(boosts()).reduce((a, b) => a + b, 0));
  };
  fixSquad();
  const createGame = () => new Game(CONFIG, { ...settings, loadout: [...squad], stage, cleared: passed(), upgrades: { ...boosts() }, retries: fails[STAGES[stage].id] });
  /** 失败支援现在让敌人弱了几成，写成“−14%”；没有就是空的 */
  const support = (i) => {
    const less = Math.round((1 - Game.ease(CONFIG, { ...settings, retries: fails[STAGES[i].id] })) * 100);
    return less ? `失败支援：敌人血量和伤害 −${less}%` : '';
  };

  let game = createGame();
  let running = false; // 主菜单、剧情、暂停、设置、结算时为 false
  let bossFell = -99; // 巢主倒下的时刻
  let started = false; // false 时在主界面一侧，画布画标题背景

  // 操作状态
  let selected = null;               // 队列方块 id，或 'stash'、'barrier'
  let move = null;                   // 挪动模式：{ blockId: null | id }
  let tool = null;                   // 正在瞄准的技能：'bomb'、'ray'
  let spot = null;                   // 技能瞄着哪：{ x, y }，场地坐标
  let again = false;                 // 按下时这个按钮本来就选中，原地松手就是取消
  let aimCol = null;
  let pointer = null;                // 正在按住的指针 id
  const slots = Array(CONFIG.queue.capacity).fill(null); // 从左到右，先来的在左边
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const slides = new Map(); // 每块滑到哪了，见 slideQueue

  // ---------- 设置 ----------

  function loadSettings() {
    try {
      const s = { ...CONFIG.defaults, ...JSON.parse(localStorage.getItem('overstack.settings') || '{}') };
      return { music: s.music !== false, bag: !!s.bag, smash: !!s.smash, stash: !!s.stash, easy: !!s.easy, all: !!s.all };
    } catch { return { ...CONFIG.defaults, all: false }; }
  }
  // 看过的内容只自动出现一次
  const seen = (key) => { try { return !!localStorage.getItem(`overstack.${key}`); } catch { return false; } };
  const markSeen = (key) => write(key, 1);
  function describe(s) {
    const on = [s.easy && '简单模式', s.bag && '抽牌发放', s.smash && '砸怪', s.stash && '暂存格'].filter(Boolean);
    return `${STAGES[s.stage].name} · 编队 ${s.loadout.length} 种${on.map((x) => ` · ${x}`).join('')}`;
  }

  let settingsBack = null; // 从哪个界面进来的，取消时回去
  function openSettings(from) {
    settingsBack = from;
    running = false;
    if (from) from.hidden = true;
    $('set-bag').checked = settings.bag;
    $('set-music').checked = settings.music;
    $('set-smash').checked = settings.smash;
    $('set-stash').checked = settings.stash;
    $('set-easy').checked = settings.easy;
    $('set-all').checked = settings.all;
    $('settings-ok').textContent = '保存';
    $('settings-note').hidden = !(started && !game.over);
    $('settings').hidden = false;
  }
  function closeSettings() {
    $('settings').hidden = true;
    if (settingsBack) settingsBack.hidden = false;
    else running = started && !game.over;
  }
  $('settings').addEventListener('submit', (e) => {
    e.preventDefault();
    const rules = () => JSON.stringify({ ...settings, music: 0, all: 0 }); // 只改音乐或解锁，不用重开
    const before = rules();
    settings = {
      music: $('set-music').checked,
      bag: $('set-bag').checked, smash: $('set-smash').checked, stash: $('set-stash').checked,
      easy: $('set-easy').checked,
      all: $('set-all').checked,
    };
    write('settings', settings);
    fixSquad();
    Sound.setMusic(settings.music);
    if (rules() !== before && started && !game.over) { $('settings').hidden = true; newGame(); return; }
    if (!started) { game = createGame(); layout(); syncPanels(); }
    if (settingsBack === $('result')) showResult(); // “再来有失败支援”按新设置重写
    closeSettings();
  });
  $('settings-cancel').onclick = closeSettings;
  $('btn-settings').onclick = () => {
    if (running) { releasePointer(); openSettings(null); }
  };
  $('menu-settings').onclick = () => openSettings($('menu'));
  $('result-settings').onclick = () => openSettings($('result'));

  // ---------- 档案 ----------

  let codexBack = null; // 从哪个界面进来的，关闭时回去
  function openCodex(from) {
    codexBack = from;
    from.hidden = true;
    $('codex').hidden = false;
    $('codex').querySelector('.scroll').scrollTop = 0;
  }
  function closeCodex() {
    $('codex').hidden = true;
    codexBack.hidden = false;
  }
  $('menu-codex').onclick = () => openCodex($('menu'));
  $('paused-codex').onclick = () => openCodex($('paused'));
  $('codex-close').onclick = closeCodex;

  // ---------- 开场剧情和操作要领 ----------

  let act = 0;
  let storyDone = null;
  function playStory(done) {
    storyDone = done;
    for (const id of ['menu', 'sortie']) $(id).hidden = true;
    $('story').hidden = false;
    showAct(0);
    $('story-next').focus({ preventScroll: true });
  }
  function showAct(i) {
    act = i;
    const { id, tag, lines } = STORY.acts[i];
    document.querySelectorAll('.art').forEach((a) => a.classList.toggle('on', a.dataset.act === id));
    const head = el('small', {}, tag);
    if (id === 'link') head.prepend(document.querySelector('.xian').cloneNode(true));
    const box = $('story-text');
    box.replaceChildren(head, ...lines.map((t) => el('p', { textContent: t })));
    box.classList.toggle('talk', id === 'link');
    box.classList.remove('in');
    void box.offsetWidth; // 重新触发入场动画
    box.classList.add('in');
    $('story-dots').replaceChildren(...STORY.acts.map((_, n) => el('i', { className: n <= i ? 'on' : '' })));
    $('story-next').textContent = i === STORY.acts.length - 1 ? '完成' : '继续';
  }
  function endStory() {
    if ($('story').hidden) return;
    markSeen('story');
    $('story').hidden = true;
    storyDone();
  }
  $('story').onclick = (e) => { // 点哪里都能推进
    if (e.target.closest('#story-skip') || act === STORY.acts.length - 1) endStory();
    else showAct(act + 1);
  };

  let briefDone = null;
  function openBrief(from, label, done) {
    from.hidden = true;
    briefDone = done || (() => { from.hidden = false; });
    $('brief-go').textContent = label;
    $('brief').hidden = false;
  }
  $('brief-go').onclick = () => {
    markSeen('brief');
    $('brief').hidden = true;
    briefDone();
  };
  $('menu-brief').onclick = () => openBrief($('menu'), '返回');
  $('paused-brief').onclick = () => openBrief($('paused'), '返回');
  $('menu-story').onclick = () => playStory(() => { $('menu').hidden = false; });

  // ---------- 出战页：选关和编队 ----------

  // 本关有它专门对付的敌人时，给模块加个小标记
  const COUNTERS = {
    flak: ['对空', (f) => f.fly],
    guard: ['拦弹', (f) => f.shot || f.missile],
    gauss: ['穿甲', (f) => f.armor || f.shield || f.resist],
    emp: ['破膜', (f) => f.shield],
  };
  function lockIcon() {
    const box = el('span', { className: 'lock' });
    box.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5.5 11h13v9h-13zM8.500 11V7.500a3.500 3.500 0 0 1 7 0V11"/></svg>';
    return box;
  }

  let sortieBack = null; // 从哪个界面进来的，返回时回去
  let focus = null;      // 正在看哪个模块
  function openSortie(from, at = stage) {
    sortieBack = from;
    from.hidden = true;
    stage = at;
    focus = null;
    fixSquad();
    drawSortie();
    $('sortie').hidden = false;
  }
  function closeSortie() {
    $('sortie').hidden = true;
    sortieBack.hidden = false;
  }
  const eliteMark = () => el('em', { className: 'elite', textContent: '强' });
  // 模块或技能的名字、颜色和图标
  const nameOf = (id) => (typeById[id] || SKILLS[id]).name;
  const colorOf = (id) => (typeById[id] || SKILLS[id]).color;
  const skillIcon = (name, size = 160) => picture(size, (c) => Icons.skill(c, name));
  const giftIcon = (id, size) => (typeById[id] ? picture(size, (c) => Tiles.icon(c, id, 1)) : skillIcon(id, size));
  const starRow = (n) => el('span', { className: 'stars' }, ...[1, 2, 3].map((i) => el('i', { className: i <= n ? 'on' : '', textContent: '★' })));

  /** problem：操作没做成的原因，优先显示 */
  function drawSortie(problem) {
    const { min, max } = CONFIG.loadout;
    $('stages').replaceChildren(...STAGES.map((s, i) => {
      const open = isOpen(i);
      const state = !open ? el('small', {}, lockIcon()) : bestOf(i) ? el('small', {}, starRow(bestOf(i))) : el('small', { textContent: '可出战' });
      const btn = el('button', { type: 'button', className: open ? '' : 'locked' }, el('i', { textContent: i + 1 }), el('b', { textContent: s.name }), state);
      btn.style.setProperty('--i', i);
      btn.setAttribute('aria-pressed', i === stage);
      btn.setAttribute('aria-label', `${s.name}，${!open ? '未解锁' : bestOf(i) ? `已守住，${bestOf(i)} 颗星` : '可出战'}`);
      btn.onclick = () => {
        if (!open) { drawSortie(`先守住${STAGES[i - 1].name}，才能去${s.name}。`); return; }
        stage = i;
        drawSortie();
        $('stages').children[i].focus({ preventScroll: true });
      };
      return btn;
    }));

    const { gives, skill, waves } = STAGES[stage];
    const kinds = foesOf([STAGES[stage]]);
    const foes = Object.keys(CONFIG.enemies).filter((k) => kinds.has(k));
    const hasElite = (k) => waves.some((w) => w.enemies[`${k}+`]);
    $('stage-foes').style.setProperty('--n', foes.length);
    $('stage-foes').replaceChildren(...foes.map((k) => {
      const { name, color } = CONFIG.enemies[k];
      return tint(el('span', { title: hasElite(k) ? `${name}，有强化型` : name }, picture(128, (cv) => Foes.icon(cv, k)), hasElite(k) ? eliteMark() : '', el('small', { textContent: name })), color);
    }));
    // 走到这一关新得到的东西；开局自带的不提
    const gifts = stage ? [...gives, ...(skill ? [skill] : [])] : [];
    $('stage-gift').hidden = !gifts.length;
    $('stage-gift').replaceChildren(...gifts.map((id) => tint(el('span', {}, giftIcon(id, 96), el('small', {}, el('span', { textContent: typeById[id] ? '新模块' : '新技能' }), el('b', { textContent: nameOf(id) }))), colorOf(id))));
    $('stage-tip').textContent = STORY.stages[STAGES[stage].id].tip;

    $('squad-hint').textContent = support(stage) || '带得少，容易凑齐';
    $('squad-hint').classList.toggle('help', !!support(stage));
    $('squad-count').textContent = `已选 ${squad.length}/${max}`;
    $('star-left').textContent = `★ ${starsLeft()}`;
    $('star-left').title = '没花掉的星星';
    $('squad').replaceChildren(...[...MODULES, typeById.barrier].map((t) => {
      const open = t.special || unlocked(t.id);
      const on = t.special || squad.includes(t.id);
      const btn = tint(el('button', { type: 'button', className: [!open && 'locked', t.special && 'own', t.id === focus && 'focus'].filter(Boolean).join(' ') },
        picture(144, (cv) => Tiles.icon(cv, t.id, on ? 1 : 0)), el('b', { textContent: t.name })), t.color);
      btn.dataset.id = t.id;
      if (!t.special) btn.setAttribute('aria-pressed', on);
      if (open) btn.append(dots(boosts()[t.id] || 0));
      else btn.append(lockIcon(), el('small', {}, ...['守住', STAGES[giver(t.id) - 1].name, '后得到'].map((w) => el('span', { textContent: w }))));
      const [mark, beats] = COUNTERS[t.attack] || [];
      if (open && mark && foes.some((k) => beats(hasElite(k) ? { ...CONFIG.enemies[k], shield: CONFIG.elite.shield } : CONFIG.enemies[k]))) btn.append(el('em', { textContent: mark }));
      if (fresh.has(t.id)) btn.append(el('em', { textContent: '新', className: 'new' }));
      if (t.special) btn.append(el('em', { textContent: '自带', className: 'plain' }));
      btn.onclick = () => pickModule(t, open);
      return btn;
    }));
    drawDetail(problem || (squad.length < min ? `至少带 ${min} 种，还差 ${min - squad.length} 种。` : ''));
    $('sortie-go').disabled = squad.length < min;
  }
  const dots = (n) => el('span', { className: 'dots', title: `强化 ${n} 次` }, ...Array.from({ length: CONFIG.upgrade.max }, (_, i) => el('i', { className: i < n ? 'on' : '' })));

  /** 底部那一行：正在看的模块是干什么的，能不能强化 */
  function drawDetail(problem) {
    const { min, max } = CONFIG.loadout;
    const t = typeById[focus];
    const open = t && (t.special || unlocked(t.id));
    const n = (t && boosts()[t.id]) || 0;
    const left = starsLeft();
    const box = $('squad-note');
    box.classList.toggle('warn', !!problem);
    if (!t) box.replaceChildren(problem || (left ? `有 ${left} 颗星没花。点一个模块强化，血量、威力、射程各加 ${CONFIG.upgrade.step * 100}%，随时能退。` : `带 ${min} 到 ${max} 种，空投只发选中的。点一下看用途。`));
    else {
      const { use, role } = STORY.tiles[t.attack];
      const boost = 1 + n * CONFIG.upgrade.step;
      const figure = !open ? '' : t.special ? `血量 ${Math.round(t.hp * CONFIG.levels[t.startLevel].hp * boost)}` : `射程 ${+(t.range * boost).toFixed(1)} 格`;
      const swap = t.special || !open ? '' : squad.includes(t.id) ? '再点取下' : '再点带上';
      box.replaceChildren(
        el('b', { textContent: t.name }), el('span', { textContent: [use, figure].filter(Boolean).join(' · ') }),
        el('small', { textContent: problem || (open ? `${role}。${swap && `${swap}。`}` : `${role}。守住${STAGES[giver(t.id) - 1].name}后得到。`) }));
    }
    $('upgrade').hidden = !open;
    $('refund').hidden = !open || !n;
    $('upgrade').disabled = n >= CONFIG.upgrade.max || left < 1;
    $('upgrade').textContent = n >= CONFIG.upgrade.max ? '已满' : '强化 ★1';
    $('upgrade').title = `血量、威力、射程加 ${CONFIG.upgrade.step * 100}%，出手快 ${CONFIG.upgrade.step * 100}%。随时能退`;
  }
  /** 第一次点是看说明（没带的顺手带上），再点一次取下 */
  function pickModule(t, open) {
    const { max } = CONFIG.loadout;
    const again = focus === t.id;
    const on = squad.includes(t.id);
    let problem = '';
    focus = t.id;
    fresh.delete(t.id);
    if (open && !t.special && (again || !on)) {
      if (!on && squad.length >= max) problem = `最多带 ${max} 种，先取下一种，再带${t.name}。`;
      else squad = MODULES.map((m) => m.id).filter((id) => (id === t.id ? !on : squad.includes(id)));
      if (squad.length >= CONFIG.loadout.min) write('loadout', squad);
    }
    drawSortie(problem);
    $('squad').querySelector(`[data-id="${t.id}"]`).focus({ preventScroll: true });
  }
  function upgrade(by) {
    const mine = boosts();
    const n = (mine[focus] || 0) + by;
    if (n > CONFIG.upgrade.max || n < 0 || (by > 0 && starsLeft() < 1)) return;
    mine[focus] = n;
    if (!n) delete mine[focus];
    write(upgradeKey(), mine);
    drawSortie();
  }
  $('upgrade').onclick = () => upgrade(1);
  $('refund').onclick = () => upgrade(-1);
  $('sortie-back').onclick = closeSortie;
  $('sortie-go').onclick = launch;
  $('result-squad').onclick = () => openSortie($('result'), STAGES.indexOf(game.stage));

  /** 第一次进第一关先放剧情；没看过操作要领的先看要领 */
  function launch() {
    const brief = () => (seen('brief') ? newGame() : openBrief($('sortie'), '进入战场', newGame));
    if (stage > 0 || seen('story')) brief();
    else playStory(brief);
  }

  // ---------- 弦的通讯 ----------

  const comms = { list: [], left: 0, told: null, phase: '' };
  function resetComms() {
    Object.assign(comms, { list: [], left: 0, told: new Set(), phase: 'prep' });
    $('comms').classList.remove('show', 'talk');
    say(game.ease < 1 ? STORY.comms.retry : STORY.stages[game.stage.id].open);
    if (game.stage.skill === 'ray') say(STORY.comms.rayUnlock);
  }
  /** urgent 会打断正在说的话。只是一条浮条，不暂停也不挡操作 */
  function say(line, urgent = false) {
    if (urgent) { comms.list.length = 0; comms.left = 0; }
    comms.list.push({ line, at: game.time });
  }
  /** 每局只说一次 */
  function sayOnce(key, urgent) {
    if (comms.told.has(key)) return;
    comms.told.add(key);
    say(STORY.comms[key], urgent);
  }
  function listen(events) {
    let early = false;
    for (const e of events) {
      if (e.type === 'merge') {
        sayOnce(e.from === 0 ? 'merge' : 'upgrade');
        if (e.tier.shield) sayOnce('shield');
        else if (e.tier.up > 1) sayOnce('jump');
      }
      else if (e.type === 'lastStand') sayOnce('lastStand', true);
      else if (e.type === 'boss') sayOnce('bossIn');
      else if (e.type === 'bossDown') { bossFell = game.time; sayOnce('bossDown', true); }
      else if (e.type === 'goo') sayOnce('goo');
      else if (e.type === 'callWave') { early = true; if (e.bonus) toast(`多发 ${e.bonus} 块`); }
      else if (e.type === 'wave') {
        // 第一种新敌人和开场白合成一句，其余的排队
        const earlier = foesOf(STAGES.slice(0, STAGES.indexOf(game.stage))); // 前面的关里见过的不再介绍
        const intros = [...new Set(e.fresh.map(foeKind))].filter((k) => !earlier.has(k)).map((k) => STORY.foes[k].intro);
        say((STORY.comms.waveStart[e.wave] || '') + (intros.shift() || ''), true);
        intros.forEach((t) => say(t));
      }
    }
    if (early) sayOnce('callWave'); // 排在这一波的开场白后面
    if (game.phase === 'gap' && comms.phase !== 'gap') say(STORY.comms.waveEnd[game.wave] || '', true);
    comms.phase = game.phase;
    if (game.phase === 'prep' && game.countdown() <= 10) sayOnce('soon');
    if (game.baseHp > 0 && game.baseHp <= CONFIG.base.hp * LOW_HP) sayOnce('low', true);
  }
  function tickComms(dt) {
    if (comms.left > 0) {
      comms.left -= dt;
      if (comms.left <= 0.3) $('comms').classList.remove('show', 'talk'); // 留 0.3 秒淡出
      return;
    }
    while (comms.list.length && game.time - comms.list[0].at > 14) comms.list.shift(); // 过时的不说了
    const next = comms.list.shift();
    if (!next || !next.line) return;
    $('comms-text').textContent = next.line;
    $('comms').classList.add('show', 'talk');
    comms.left = Math.min(5, Math.max(3, 1.4 + next.line.length * 0.13)) + 0.3;
    Sound.ui('comms');
  }

  // ---------- 流程 ----------

  function newGame() {
    game = createGame();
    $('waves').replaceChildren(...game.waves.map(() => el('span', {}, el('i', {}))));
    cache.clear();
    slides.clear();
    renderer.reset();
    selected = null;
    move = tool = null;
    releasePointer();
    slots.fill(null);
    bossFell = -99;
    started = true;
    running = true;
    app.classList.remove('title');
    for (const id of ['menu', 'paused', 'result', 'sortie']) $(id).hidden = true;
    resetComms();
    layout();
    arrive();
  }
  /** 每关的背景要现画，大约半秒。换了关就先盖一张落地牌，画完再揭开、开始计时 */
  let scenery = game.stage.id;
  function arrive() {
    if (scenery === game.stage.id) return;
    scenery = game.stage.id;
    running = false;
    $('drop').replaceChildren(el('small', { textContent: `第 ${STAGES.indexOf(game.stage) + 1} 关` }), el('b', { textContent: game.stage.name }));
    $('drop').className = 'overlay';
    $('drop').hidden = false;
    setTimeout(() => { // 等牌子先画出来
      Scene.setStage(scenery);
      running = true;
      $('drop').classList.add('gone');
      setTimeout(() => { if ($('drop').classList.contains('gone')) $('drop').hidden = true; }, 350);
      if (document.hidden) pause();
    }, 80);
  }
  function goTitle() {
    started = false;
    running = false;
    app.classList.add('title');
    for (const id of ['paused', 'result', 'sortie']) $(id).hidden = true;
    $('menu').hidden = false;
  }
  function pause() {
    if (!running) return;
    running = false;
    releasePointer();
    $('paused').hidden = false;
  }
  // 浏览器要求在点击里启动声音
  document.addEventListener('click', (e) => {
    Sound.unlock();
    if (e.target.closest('button, #story, input')) Sound.ui('click');
  }, true);
  $('start').onclick = () => openSortie($('menu'));
  $('restart').onclick = newGame;
  $('quit').onclick = goTitle;
  $('result-menu').onclick = goTitle;
  $('resume').onclick = () => { $('paused').hidden = true; running = true; };
  $('btn-pause').onclick = pause;
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });

  let soundOn = true;
  $('btn-sound').onclick = () => {
    soundOn = !soundOn;
    Sound.setMuted(!soundOn);
    $('btn-sound').setAttribute('aria-pressed', soundOn);
    $('btn-sound').title = `声音：${soundOn ? '开' : '关'}`;
  };

  const canFull = !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);
  $('btn-full').hidden = !canFull;
  $('btn-full').onclick = async () => {
    try {
      if (document.fullscreenElement) { await document.exitFullscreen(); return; }
      await document.documentElement.requestFullscreen();
      await screen.orientation.lock('landscape');
    } catch { /* 浏览器不支持就保持原样 */ }
  };

  let gained = []; // 这一局守住后新得到的模块和技能
  function showResult() {
    const s = game.stats;
    const won = game.phase === 'won';
    $('result').classList.toggle('won', won);
    const at = STAGES.indexOf(game.stage);
    const next = won && STAGES[at + 1];
    const { endings, stages, tiles, skills } = STORY;
    const ending = next ? { ...endings.held, lines: [stages[game.stage.id].won] } : endings[won ? 'won' : 'lost'];
    const fill = (t) => t.replace('{wave}', game.wave + 1).replace('{name}', game.stage.name);
    $('result-title').textContent = fill(ending.title);
    $('result-story').replaceChildren(...ending.lines.map((t) => el('p', { textContent: fill(t) })));
    $('result-gain').hidden = !gained.length;
    $('result-gain').replaceChildren(...gained.map((id) => tint(el('li', {},
      giftIcon(id, 128),
      el('p', {}, el('b', { textContent: `${typeById[id] ? '新模块' : '新技能'}：${nameOf(id)}` }), typeById[id] ? tiles[typeById[id].attack].use : `对付${skills[id].use}`)), colorOf(id))));
    $('again').textContent = next ? '下一关' : '再来';
    $('again').onclick = next ? () => openSortie($('result'), at + 1) : () => { stage = at; newGame(); };
    $('result-sub').textContent = `${won ? '守住全部波次' : `第 ${game.wave + 1} 波失守`} · 用时 ${clock(game.time)} · 基地剩余\u00a0${game.baseHp}/${CONFIG.base.hp} · ${describe(game.settings)}${won && at > cleared ? ' · 跳关不记进度' : ''}${!won && support(at) ? ` · 再来有${support(at)}` : ''}`.replaceAll(' · ', '\u00a0· '); // 换行时点号留在行尾
    const { hp } = CONFIG.stars;
    const lost = game.lostCap;
    const marks = [
      [won, '守住', '这一关'],
      [won && game.baseHp >= CONFIG.base.hp * hp, '基地血量', `${Math.round(hp * 100)}% 以上`],
      [won && s.lost <= lost, `丢的模块不超过 ${lost} 块`, `路障不算，这局丢了 ${s.lost}`],
    ];
    $('result-stars').replaceChildren(...marks.map(([got, ...why]) => el('li', { className: got ? 'got' : '' }, el('b', { textContent: '★' }), el('p', {}, ...why.map((w) => el('span', { textContent: w }))))));
    const drought = s.drought.count ? `${typeById[s.drought.type].name} ${s.drought.count} 块` : '没等过';
    const rows = [
      ['放置数', s.placed], ['激活数', s.activated],
      ['继续升级', s.upgraded ? `${s.upgraded} 次，最高 ${s.maxLevel} 级` : '0 次'], ['最大连锁', s.maxChain],
      ...CONFIG.fall.merges.filter((m) => m.shield || m.up > 1).map((m) => [`${m.count} 合 1`, `${s.merges[m.count] || 0} 次`]),
      ['最久没等到', drought], game.settings.easy ? ['最后防线', s.lastStandAt === null ? '没用到' : `${clock(s.lastStandAt)} 触发`] : ['消灭敌人', s.kills],
    ];
    $('result-stats').replaceChildren(...rows.map(([k, v]) => el('div', {}, el('dt', { textContent: k }), el('dd', { textContent: v }))));
    const [head, field, total] = document.querySelectorAll('#result tr');
    for (const tr of [head, field, total]) while (tr.children.length > 1) tr.lastChild.remove();
    game.waves.forEach((_, i) => {
      const w = s.waves[i];
      head.append(el('th', { textContent: i + 1, scope: 'col' }));
      field.append(el('td', { textContent: w ? w.onField : '–' }));
      total.append(el('td', { textContent: w ? w.total : '–' }));
    });
    $('result').hidden = false;
  }

  // ---------- 布局 ----------

  let rotated = false;
  let dockTop = 0; // 底下那条的上沿，画布坐标
  function layout() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    rotated = vh > vw && matchMedia('(pointer: coarse)').matches;
    const w = rotated ? vh : vw;
    const h = rotated ? vw : vh;
    app.classList.toggle('rot', rotated);
    app.style.width = `${w}px`;
    app.style.height = `${h}px`;
    app.style.setProperty('--vw', `${vw}px`);
    app.classList.toggle('slim', w < 720);
    app.classList.toggle('tight', w < 640);
    $('stash').hidden = !game.settings.stash;
    for (const name of ['bomb', 'ray']) $(`skill-${name}`).hidden = !game.skillOpen(name);
    // 底下那条的格子：跟着屏幕高度走，窄屏上以全部放得下为准
    const hud = getComputedStyle($('hud'));
    const pad = (side) => parseFloat(hud[`padding${side}`]);
    const inner = w - pad('Left') - pad('Right');
    const shown = [...$('skills').children].filter((b) => !b.hidden);
    shown.forEach((b, i) => { b.querySelector('kbd').textContent = i + 1; });
    const count = shown.length + slots.length;
    const gap = h > 560 ? 8 : 5;
    // 技能和队列各自里面有缝，两组之间至少空 14
    const tile = Math.floor(Math.min(88, Math.max(44, h * 0.136), (inner - 14 - gap * (count - 2)) / count));
    dockTop = h - pad('Bottom') - tile;
    const head = h > 560 ? 46 : 34;
    app.style.setProperty('--tile', `${tile}px`);
    app.style.setProperty('--gap', `${gap}px`);
    app.style.setProperty('--head', `${head}px`);
    // 画布铺满，场地避开刘海和底下那条；顶上几样浮在天空里，只让出一小条
    renderer.resize(w, h, Math.min(2, window.devicePixelRatio || 1), {
      left: pad('Left') - 4, right: pad('Right') - 4,
      top: pad('Top') + head * 0.62, bottom: pad('Bottom') + tile,
    });
    app.style.setProperty('--field', `${Math.round(Math.max(renderer.fieldWidth, (tile + gap) * count + 60))}px`);
  }
  window.addEventListener('resize', layout);
  document.addEventListener('fullscreenchange', layout);

  /** 屏幕坐标 → 画布坐标。旋转后屏幕的 y 轴就是游戏的 x 轴 */
  function canvasPoint(e) {
    const r = canvas.getBoundingClientRect();
    return rotated ? [e.clientY - r.top, r.right - e.clientX] : [e.clientX - r.left, e.clientY - r.top];
  }
  // 场地的点击范围比地面线低一点，会伸到底下那条里。到它的上沿为止，不然点格子上半截就把方块扔下去了
  const inField = (e, find) => { const [x, y] = canvasPoint(e); return y < dockTop ? find(x, y) : null; };
  const cellFromEvent = (e) => inField(e, (x, y) => renderer.cellAt(x, y));
  const spotFromEvent = (e) => inField(e, (x, y) => renderer.pointAt(x, y)); // 带小数，投弹和射线用

  // ---------- 操作：按下瞄准，滑动调整，松手确认 ----------

  function releasePointer() { pointer = aimCol = spot = null; }
  /** 收起技能准星。手指还按着的话这一下作废，免得松手时改成放方块 */
  function dropTool() { if (tool) { tool = null; releasePointer(); } }

  function currentSource() {
    if (selected === 'stash' && game.stashed) return 'stash';
    if (selected === 'barrier' && game.barriers) return 'barrier';
    if (game.queue.some((q) => q.id === selected)) return selected;
    selected = game.queue.length ? game.queue[0].id : null; // 没选时默认最早来的那块
    return selected;
  }
  function sourceType() {
    const src = currentSource();
    if (src === 'stash') return game.stashed.type;
    if (src === 'barrier') return 'barrier';
    const item = game.queue.find((q) => q.id === src);
    return item ? item.type : null;
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (!running || pointer !== null || e.button > 0) return;
    e.preventDefault();
    const cell = cellFromEvent(e);
    if (!cell) return;
    pointer = e.pointerId;
    again = false;
    if (tool) { spot = spotFromEvent(e); return; }
    if (move && !move.blockId) {
      const b = game.board.get(cell.col, cell.row);
      if (b) move.blockId = b.id;
      else { toast('先点一个要挪的方块'); pointer = null; }
      return;
    }
    aimCol = cell.col;
  });

  window.addEventListener('pointermove', (e) => {
    if (!running) return;
    if (pointer !== null ? e.pointerId !== pointer : e.pointerType !== 'mouse') return;
    if (tool) { spot = spotFromEvent(e); return; }
    const cell = cellFromEvent(e);
    aimCol = cell && !(move && !move.blockId) ? cell.col : null;
  });

  window.addEventListener('pointerup', (e) => {
    if (e.pointerId !== pointer) return;
    pointer = null;
    const cell = running ? cellFromEvent(e) : null;
    if (e.pointerType !== 'mouse') aimCol = spot = null;
    if (cell && tool) fire(spotFromEvent(e));
    else if (cell) commit(cell.col);
    else if (again) { if (tool) tool = null; else if (selected === 'barrier') selected = null; }
  });
  window.addEventListener('pointercancel', (e) => { if (e.pointerId === pointer) releasePointer(); });

  function fire({ x, y }) {
    if (!(tool === 'bomb' ? game.bomb(x, y) : game.ray(x))) toast(`${SKILLS[tool].name}还没好`);
    tool = spot = null;
  }

  function commit(col) {
    if (move) {
      const from = move.blockId && game.board.find(move.blockId);
      if (!from) { move.blockId = null; return; }
      if (from.col === col) return; // 刚选中，等下一次点目标列
      if (game.move(move.blockId, col)) move = null;
      else toast('这一列满了');
      return;
    }
    const src = currentSource();
    if (src === null) { toast('队列空了，等下一块'); return; }
    if (!game.place(src, col)) { toast('这一列满了'); return; }
    selected = null;
  }

  let toastTimer = 0;
  function toast(text) {
    $('toast').textContent = text;
    $('toast').classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $('toast').classList.remove('show'), 1100);
  }

  $('skill-move').onclick = () => {
    if (!running) return;
    dropTool();
    if (move) { move = null; return; }
    if (game.cooldowns.move > 0) return;
    let any = false;
    game.board.forEach(() => { any = true; });
    if (!any) { toast('场上还没有方块'); return; }
    move = { blockId: null };
    aimCol = null;
    toast('点一个方块，再点目标列');
  };
  $('skill-freeze').onclick = () => {
    if (running && game.cooldowns.freeze <= 0 && !game.freeze()) toast('场上没有敌人');
  };
  $('stash').onclick = () => {
    if (!running) return;
    dropTool();
    move = null;
    if (game.stashed) { selected = 'stash'; return; }
    const src = currentSource();
    if (src !== null && game.stash(src)) selected = null;
    else if (src === 'barrier') toast('路障不用暂存');
  };

  // 路障、投弹、射线：点一下选中，再点一下取消，也可以直接拖进场地
  const pickBarrier = () => {
    if (!running) return false;
    if (!game.barriers) { toast('路障还在焊，稍等'); return false; }
    move = tool = null;
    selected = 'barrier';
    return true;
  };
  const pickTool = (name) => {
    if (!running || game.cooldowns[name] > 0) return false;
    if (!game.enemies.length) { toast('场上没有敌人'); return false; }
    move = aimCol = null;
    if (tool !== name) toast(SKILLS[name].hint);
    tool = name;
    return true;
  };
  const holdable = (btn, isOn, pick, drop) => {
    btn.addEventListener('pointerdown', (e) => {
      if (pointer !== null || e.button > 0) return;
      const on = isOn();
      if (pick()) { pointer = e.pointerId; again = on; }
    });
    btn.addEventListener('click', (e) => { if (!e.detail) (isOn() ? drop : pick)(); }); // 键盘
  };
  holdable($('barrier'), () => selected === 'barrier' && !move && !tool, pickBarrier, () => { selected = null; });
  for (const name of ['bomb', 'ray']) holdable($(`skill-${name}`), () => tool === name, () => pickTool(name), () => { tool = null; });

  const slotButtons = slots.map((_, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tile slot';
    btn.append(el('canvas', { width: 192, height: 192 }), el('b', {}), el('em', { textContent: '可合成' })); // 首个子元素必须是画布
    const pick = () => {
      if (!running || slots[i] === null) return false;
      move = tool = null;
      selected = slots[i];
      return true;
    };
    btn.addEventListener('pointerdown', (e) => {
      if (pointer === null && pick()) { pointer = e.pointerId; again = false; } // 也可以直接从队列拖进场地
    });
    btn.addEventListener('click', pick); // 键盘
    $('slots').append(btn);
    return btn;
  });

  window.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('keydown', (e) => {
    // 键盘：1 到 6 对应底下从左到右的技能。带修饰键的是浏览器快捷键；正按着瞄准时不换，免得松手变成别的
    if (/^[1-6]$/.test(e.key)) {
      if (running && !e.repeat && pointer === null && !(e.ctrlKey || e.altKey || e.metaKey)) [...$('skills').children].filter((b) => !b.hidden)[e.key - 1]?.click();
      return;
    }
    if (e.key !== 'Escape') return;
    if (!$('story').hidden) { endStory(); return; }
    if (!$('codex').hidden) { closeCodex(); return; }
    if (!$('sortie').hidden) { closeSortie(); return; }
    if (!running) return;
    if (tool) dropTool();
    else if (move) move = null;
    else pause();
  });

  // ---------- 面板 ----------

  const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  const cache = new Map();
  /** 值变了才动 DOM */
  function set(key, value, apply) {
    if (cache.get(key) === value) return;
    cache.set(key, value);
    apply(value);
  }
  const text = (node, v) => set(node, v, () => { node.textContent = v; });

  /** 档案、操作要领和剧情里的图，内容来自 CONFIG 和 STORY，只需生成一次 */
  function drawGuides() {
    const tile = (type, level, size = 160) => picture(size, (c) => Tiles.icon(c, type, level));
    $('codex-foes').replaceChildren(...Object.entries(CONFIG.enemies).map(([kind, c]) => {
      const first = STAGES.find((s) => foesOf([s]).has(kind));
      const { lore, tip } = STORY.foes[kind];
      return tint(el('li', {},
        picture(256, (cv) => Foes.icon(cv, kind)),
        el('div', {},
          el('b', { textContent: c.name }), el('i', { textContent: c.fly ? '飞行' : '地面', className: c.fly ? 'fly' : '' }), el('i', { textContent: `${first.name}起` }),
          el('p', { textContent: `${c.desc}。${lore}` }), el('p', { textContent: `应对：${tip}`, className: 'tip' }))), c.color);
    }));
    const { elite, skills } = STORY;
    $('codex-elite').replaceChildren(eliteMark(), el('b', { textContent: elite.name.replace('{name}', '型') }), `${elite.desc}。${elite.tip}`);
    $('codex-skills').replaceChildren(...['move', 'freeze', 'bomb', 'ray'].map((name) => {
      const at = giver(name);
      return tint(el('li', {}, skillIcon(name), el('div', {},
        el('b', { textContent: skillName[name] }), at > 0 ? el('i', { textContent: `守住${STAGES[at - 1].name}后得到` }) : '',
        el('p', { textContent: `${skills[name].role}。`, className: 'use' }), el('p', { textContent: /用$/.test(skills[name].use) ? skills[name].use : `适合对付${skills[name].use}` }))), SKILLS[name]?.color || '#5fe3e0');
    }));
    $('codex-blocks').replaceChildren(...CONFIG.blocks.map((t) => {
      const { use, role, lore } = STORY.tiles[t.attack];
      const from = t.special ? '自带，不占编队' : giver(t.id) > 0 ? `守住${STAGES[giver(t.id) - 1].name}后得到` : '';
      return tint(el('li', {}, tile(t.id, 1), el('div', {},
        el('b', { textContent: t.name }), from ? el('i', { textContent: from }) : '',
        el('p', { textContent: `${use}。${role}。`, className: 'use' }), el('p', { textContent: lore }))), t.color);
    }));

    const arrow = (d) => {
      const box = el('span', {});
      box.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
      return box.firstChild;
    };
    const [a, b, c] = CONFIG.loadout.initial;
    const { merges, maxLevel } = CONFIG.fall;
    const [merge, shield, jump] = [merges[0], merges.find((m) => m.shield), merges.find((m) => m.up > 1)].map((m) => m.count);
    const pics = [
      [el('span', { className: 'fall' }, tile(b, 0), arrow('M12 2v18M5 13l7 7 7-7'), tile(a, 0), tile(c, 0), tile(a, 0))],
      [...Array.from({ length: merge }, () => tile(a, 0)), arrow('M3 12h17M13 5l7 7-7 7'), Object.assign(tile(a, 1), { className: 'big' })],
      // 左右各两块、中间空着，第五块落进去，直接变高级的
      [el('span', { className: 'five' }, ...Array.from({ length: jump }, () => tile(b, 0)), arrow('M12 2v18M5 13l7 7 7-7')),
        arrow('M3 12h17M13 5l7 7-7 7'), Object.assign(tile(b, merges.find((m) => m.up > 1).up), { className: 'big' })],
      [tile('barrier', 1), arrow('M21 12H4M11 5l-7 7 7 7'), Object.assign(picture(200, (c) => Foes.icon(c, 'ground')), { className: 'big' })],
      [Object.assign(tint(el('span', {}, skillIcon('bomb')), SKILLS.bomb.color), { className: 'aim' }), arrow('M3 12h17M13 5l7 7-7 7'), Object.assign(picture(200, (c) => Foes.icon(c, 'leech')), { className: 'big' })],
    ];
    const fill = { merge, shield, jump, level: maxLevel, prep: CONFIG.timing.prep, waves: STAGES[0].waves.length };
    const text = (t) => t.replace(/\{(\w+)\}/g, (_, k) => fill[k]);
    $('brief-list').replaceChildren(...STORY.brief.map((r, i) => el('li', {},
      el('div', { className: 'pic' }, ...pics[i]), el('b', { textContent: text(r.title) }), el('p', { textContent: text(r.text) }))));

    for (const name of Icons.names) Icons.skill($(name === 'barrier' || name === 'stash' ? name : `skill-${name}`).querySelector('canvas'), name, true);
    document.querySelectorAll('[data-foe]').forEach((c) => Foes.icon(c, c.dataset.foe));
    document.querySelectorAll('.trio canvas').forEach((c) => Tiles.icon(c, a, 0));
    Tiles.icon(document.querySelector('.fused'), a, 2);
  }

  /** 现在放下就能合成的种类 → 最好能到哪一档。遍历所有列，不必每帧算 */
  let fits = new Map();
  let fitTimer = 0;
  function syncFits(dt) {
    fitTimer -= dt;
    if (fitTimer > 0) return;
    fitTimer = 0.15;
    const cols = Array.from({ length: game.board.cols }, (_, c) => c);
    const inHand = new Set(game.queue.map((q) => q.type));
    fits = new Map();
    for (const type of inHand) {
      const best = Math.max(0, ...cols.map((c) => game.board.preview(c, type)?.tier?.count || 0));
      if (best) fits.set(type, CONFIG.fall.merges.find((m) => m.count === best));
    }
  }

  /** 新块从底下升进自己那格；前面用掉一块，后面的往左补。按钮跟着动，看到哪就点到哪 */
  function slideQueue(dt) {
    const ids = game.queue.map((q) => q.id);
    for (const id of slides.keys()) if (!ids.includes(id)) slides.delete(id);
    const pitch = slotButtons[1].offsetLeft - slotButtons[0].offsetLeft;
    slotButtons.forEach((btn, i) => {
      let [x, y] = [0, 0];
      if (i < ids.length) {
        const s = slides.get(ids[i]) || { x: i, y: 1, to: i, from: i, rise: 0, age: 0 };
        slides.set(ids[i], s);
        if (s.to !== i) Object.assign(s, { from: s.x, to: i, age: 0 }); // 目标变了就从现在的位置接着走
        s.age += dt;
        s.rise += dt;
        // 前七成赶到位，剩下的时间轻轻弹回一点再停住
        const ease = (k, over) => { const u = Math.min(1, k / 0.72); return u < 1 ? u * (1.6 - 0.6 * u) : 1 - over * Math.sin(Math.PI * (Math.min(1, k) - 0.72) / 0.28); };
        const go = (age, time) => (calm.matches ? 1 : Math.min(1, age / time));
        s.x = s.from + (i - s.from) * ease(go(s.age, 0.24 + Math.abs(i - s.from) * 0.05), 0.05);
        s.y = 1 - ease(go(s.rise, 0.34), -0.06);
        [x, y] = [s.x - i, s.y];
      }
      const px = [x * pitch, y * btn.offsetHeight].map((v) => Math.round(v * 2) / 2);
      set(`slide${i}`, px.join(), () => { btn.style.transform = px[0] || px[1] ? `translate(${px[0]}px, ${px[1]}px)` : ''; });
    });
  }

  function syncPanels() {
    const src = currentSource();
    const busy = move || tool; // 正在瞄准别的，手里这块先不亮
    const ids = game.queue.map((q) => q.id);
    slots.forEach((_, i) => { slots[i] = ids[i] ?? null; });
    slotButtons.forEach((btn, i) => {
      const item = game.queue.find((q) => q.id === slots[i]);
      set(`slot${i}`, item ? item.type : '', (type) => {
        btn.classList.toggle('empty', !type);
        btn.setAttribute('aria-label', type ? typeById[type].name : '空位');
        Tiles.icon(btn.firstChild, type, 0);
        btn.children[1].textContent = type ? typeById[type].name : '';
        if (type) tint(btn, typeById[type].color);
      });
      const tier = item && fits.get(item.type);
      set(`fit${i}`, !!tier, (on) => btn.classList.toggle('fit', on));
      if (tier) text(btn.lastChild, tier.up > 1 ? `升 ${tier.up} 级` : tier.shield ? '带护盾' : '可合成');
      set(`on${i}`, !!item && src === item.id && !busy, (on) => btn.classList.toggle('on', on));
    });
    // 下一块落在第一个空格里，进度画在那格
    const next = game.queueFull ? -1 : game.queue.length;
    set('nextSlot', next, () => slotButtons.forEach((btn, i) => btn.classList.toggle('next', i === next)));
    if (next >= 0) {
      const done = Math.round(Math.min(1, Math.max(0, 1 - game.dealTimer / game._dealInterval())) * 60) / 60;
      set('deal', done, (v) => $('slots').style.setProperty('--deal', v));
    }

    set('stash', game.stashed ? game.stashed.type : '', (type) => {
      const pic = $('stash').querySelector('canvas');
      if (type) Tiles.icon(pic, type, 0); else Icons.skill(pic, 'stash', true);
      if (type) tint($('stash'), typeById[type].color);
      $('stash').classList.toggle('none', !type);
      $('stash').classList.add('ready');
      $('stash').querySelector('b').textContent = type ? '取出' : '暂存';
    });
    set('stashOn', src === 'stash' && !busy, (on) => $('stash').classList.toggle('picked', on));

    // 冷却的扇形分 60 格走，不必每帧重画
    const cool = (id, left) => set(`${id}Cool`, Math.round(left * 60) / 60, (v) => $(id).style.setProperty('--cool', v));
    const { cooldown, max } = CONFIG.skills.barrier;
    text($('barrier').querySelector('em'), String(game.barriers));
    cool('barrier', game.barriers < max ? game.barrierTimer / cooldown : 0);
    set('barrierReady', game.barriers > 0, (on) => $('barrier').classList.toggle('ready', on));
    set('barrierOn', src === 'barrier' && !busy, (on) => {
      $('barrier').classList.toggle('on', on);
      $('barrier').querySelector('b').textContent = on ? '取消' : '路障';
    });

    const foes = game.enemies.length > 0;
    const usable = { move: game.board.stacks.some((s) => s.length), freeze: foes, bomb: foes, ray: foes };
    const active = tool || (move && 'move');
    for (const name of Object.keys(usable)) {
      const left = game.cooldowns[name];
      const btn = $(`skill-${name}`);
      const cooling = left > 0;
      set(`${name}Ready`, !cooling && usable[name], (on) => btn.classList.toggle('ready', on));
      set(`${name}On`, name === active, (on) => btn.classList.toggle('on', on));
      cool(btn.id, left / CONFIG.skills[name].cooldown);
      text(btn.querySelector('em'), cooling ? String(Math.ceil(left)) : '');
      text(btn.querySelector('b'), name === active ? '取消' : skillName[name]);
    }

    text($('hp'), `基地血量 ${game.baseHp}/${CONFIG.base.hp}`); // 看得见的那份画在基地上，这里给读屏用
    const total = game.waves.length;
    const left = game.countdown();
    if (game.phase === 'prep') { text($('phase'), `准备 ${Math.ceil(left)} 秒`); text($('phase-sub'), '先铺方块'); }
    else if (game.phase === 'gap') { text($('phase'), `第 ${game.wave + 2} 波 ${Math.ceil(left)} 秒后`); text($('phase-sub'), `共 ${total} 波`); }
    else { text($('phase'), `第 ${game.wave + 1}/${total} 波`); text($('phase-sub'), `剩 ${game.toSpawn.length + game.enemies.length}`); }
    set('alert', game.phase === 'wave' || (left !== null && left <= 5), (on) => $('phase').closest('.phase').classList.toggle('alert', on));
    syncWaves();
    syncNext();
  }

  /** 准备和间歇时预告下一波，也能提前叫它来 */
  function syncNext() {
    const show = game.phase === 'prep' || game.phase === 'gap' ? game.nextWave : null;
    set('next', show, (w) => {
      $('next').hidden = !w;
      if (!w) return;
      $('next-name').textContent = w.name;
      $('next-foes').replaceChildren(...Object.entries(w.enemies).map(([key, n]) => {
        const kind = foeKind(key);
        const { name, color } = CONFIG.enemies[kind];
        const elite = key !== kind;
        return tint(el('span', { title: `${elite ? STORY.elite.name.replace('{name}', name) : name} ${n} 只` },
          picture(96, (cv) => Foes.icon(cv, kind)), elite ? eliteMark() : '', el('b', { textContent: n })), color);
      }));
    });
    if (!show) return;
    const earned = Math.floor(game.countdown() / CONFIG.timing.callBonus);
    const bonus = Math.min(earned, CONFIG.queue.capacity - game.queue.length);
    text($('next-bonus'), bonus ? `多发 ${bonus} 块` : earned ? '队列已满' : '');
  }
  $('next-go').onclick = () => { if (running) game.callWave(); };

  /** 波次进度：打完的填满，当前波按消灭的敌人填，下一波闪烁 */
  function syncWaves() {
    const { phase, wave } = game;
    const next = phase === 'prep' || phase === 'gap' ? wave + 1 : -1;
    [...$('waves').children].forEach((seg, i) => {
      let done = i < wave || (i === wave && (phase === 'gap' || phase === 'won')) ? 1 : 0;
      if (i === wave && (phase === 'wave' || phase === 'lost')) {
        const all = Object.values(game.waves[i].enemies).reduce((a, b) => a + b, 0);
        done = Math.max(0, 1 - (game.toSpawn.length + game.enemies.length) / all);
      }
      set(`wave${i}`, done, () => { seg.firstChild.style.transform = `scaleX(${done})`; });
      set(`waveState${i}`, i === next ? 'next' : i === wave && phase === 'wave' ? 'now' : '', (c) => { seg.className = c; });
    });
  }

  // ---------- 主循环 ----------

  let last = 0;
  let acc = 0;
  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (running) {
      acc += dt;
      while (acc >= STEP) { game.update(STEP); acc -= STEP; }
      renderer.consume(game.events);
      Sound.consume(game.events);
      listen(game.events);
      tickComms(dt);
      game.events.length = 0;
      if (move && move.blockId && !game.board.find(move.blockId)) move.blockId = null; // 选中的方块没了
      if (tool && (game.cooldowns[tool] > 0 || !game.enemies.length)) dropTool(); // 敌人清光了，不用再瞄
      if (game.over) { running = false; releasePointer(); move = tool = null; endGame(); }
    }
    score();
    if (!started) renderer.drawTitle(dt);
    else drawBattle(dt);
    requestAnimationFrame(frame);
  }

  /** 配乐跟着局面走：场景看阶段，紧张程度看敌人离基地多近、血还剩多少 */
  function score() {
    const { phase, wave } = game;
    const last = wave === game.waves.length - 1;
    Sound.music.scene(!started ? 'title' : game.over ? phase : phase === 'prep' ? 'prep' : game.boss ? 'boss' : last ? 'final' : 'battle');
    Sound.music.pause(started && !running && !game.over);
    Sound.beam(running && !!game.rayNow);
    if (!started || game.over) return;
    const near = game.enemies.reduce((m, e) => Math.max(m, 1 - e.x / CONFIG.grid.cols), 0);
    const crowd = Math.min(1, game.enemies.length / 22);
    const hurt = 1 - game.baseHp / CONFIG.base.hp;
    Sound.music.intensity(phase === 'prep' ? game.phaseTime / CONFIG.timing.prep : Math.min(1, crowd * 0.45 + near * 0.3 + hurt * 0.5));
  }

  function endGame() {
    const ended = game;
    $('comms').classList.remove('show', 'talk');
    // 进度当场就存，不等结算页。靠“全部解锁”跳到后面的关，打赢也不记
    const at = STAGES.indexOf(game.stage);
    gained = [];
    if (at <= cleared && game.stars > bestOf(at)) best[game.stage.id] = game.stars;
    if (game.phase === 'won' && at === cleared) {
      const toys = () => [...Game.modules(CONFIG, passed()), ...Game.skills(CONFIG, passed())];
      const had = toys();
      cleared++;
      gained = toys().filter((id) => !had.includes(id));
      gained.forEach((id) => fresh.add(id));
    }
    const { id } = game.stage;
    if (game.phase === 'won') delete fails[id]; else fails[id] = (fails[id] || 0) + 1;
    saveProgress();
    const rest = game.time - bossFell < 2 ? 2400 : 900; // 巢主刚倒下：等它炸完再出结算
    setTimeout(() => { if (started && game === ended) showResult(); }, rest); // 期间可能已经重开
  }

  function drawBattle(dt) {
    const picked = move && move.blockId ? game.board.find(move.blockId) : null;
    const view = {
      aim: tool || aimCol === null || (move && (!picked || picked.col === aimCol)) ? null : { col: aimCol },
      type: tool ? null : picked ? picked.block.type : sourceType(),
      level: picked ? picked.block.level : currentSource() === 'barrier' ? typeById.barrier.startLevel : 0,
      picked: picked ? move.blockId : null,
      goo: picked ? picked.block.goo : 0,
      moving: !!move,
      skill: tool, // 准星和范围由画面那边画
      at: spot,
    };
    renderer.draw(game, view, running || game.over ? dt : 0);
    syncFits(dt);
    syncPanels();
    slideQueue(running || $('drop').hidden ? dt : 0); // 暂停、开设置、结束时让滑到一半的滑完；换关的牌子盖着时先不动
  }

  Sound.setMusic(settings.music);
  drawGuides();
  Scene.setStage(scenery); // 头一次布局就按要打的那关画，进场不用再等
  layout();
  requestAnimationFrame((t) => { last = t; frame(t); });

  window.__overstack = { get game() { return game; }, renderer }; // 调试用：控制台里可以看当前局面
})();
