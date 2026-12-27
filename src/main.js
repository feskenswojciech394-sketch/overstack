/* 把逻辑、画面、剧情和操作接起来。 */
(() => {
  const $ = (id) => document.getElementById(id);
  const app = $('app');
  const canvas = $('game');
  const renderer = new Renderer(canvas, CONFIG);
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
  const tint = (node, color) => { node.style.setProperty('--c', color); return node; };

  let settings = loadSettings();
  let game = new Game(CONFIG, settings);
  let running = false; // 主菜单、剧情、暂停、设置、结算时为 false
  let started = false; // false 时在主界面一侧，画布画标题背景

  // 操作状态
  let selected = null;               // 队列方块 id，或 'stash'、'barrier'
  let move = null;                   // 挪动模式：{ blockId: null | id }
  let aimCol = null;
  let pointer = null;                // 正在按住的指针 id
  const slots = Array(CONFIG.queue.capacity).fill(null); // 每格固定位置，免得一放就错位误点

  // ---------- 设置 ----------

  function loadSettings() {
    try {
      const s = { ...CONFIG.defaults, ...JSON.parse(localStorage.getItem('overstack.settings') || '{}') };
      return { music: s.music !== false, bag: !!s.bag, smash: !!s.smash, stash: !!s.stash, rescue: !!s.rescue, typeCount: s.typeCount === 10 ? 10 : 4 };
    } catch { return { ...CONFIG.defaults }; }
  }
  // 看过的内容只自动出现一次
  const seen = (key) => { try { return !!localStorage.getItem(`overstack.${key}`); } catch { return false; } };
  const markSeen = (key) => { try { localStorage.setItem(`overstack.${key}`, '1'); } catch { /* 下次再放一遍 */ } };
  function describe(s) {
    const on = [s.bag && '抽牌发放', s.smash && '砸怪', s.stash && '暂存格'].filter(Boolean);
    return `${s.typeCount} 种方块 · 救场${s.rescue ? '开' : '关'}${on.map((x) => ` · ${x}`).join('')}`;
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
    $('set-rescue').checked = settings.rescue;
    $(`types-${settings.typeCount}`).checked = true;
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
    const before = JSON.stringify({ ...settings, music: 0 });
    settings = {
      music: $('set-music').checked,
      bag: $('set-bag').checked, smash: $('set-smash').checked, stash: $('set-stash').checked,
      rescue: $('set-rescue').checked,
      typeCount: $('types-10').checked ? 10 : 4,
    };
    try { localStorage.setItem('overstack.settings', JSON.stringify(settings)); } catch { /* 存不了就只管这一次 */ }
    Sound.setMusic(settings.music);
    const changed = JSON.stringify({ ...settings, music: 0 }) !== before; // 只改音乐不用重开
    if (changed && started && !game.over) { $('settings').hidden = true; newGame(); return; }
    if (!started) { game = new Game(CONFIG, settings); layout(); syncPanels(); }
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
    $('menu').hidden = true;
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

  /** 第一次：剧情 → 操作要领 → 战斗；之后直接开打 */
  function launch() {
    const brief = () => (seen('brief') ? newGame() : openBrief($('menu'), '进入战场', newGame));
    if (seen('story')) brief();
    else playStory(brief);
  }

  // ---------- 弦的通讯 ----------

  const comms = { list: [], left: 0, told: null, phase: '' };
  function resetComms() {
    Object.assign(comms, { list: [], left: 0, told: new Set(), phase: 'prep' });
    $('comms').classList.remove('show', 'talk');
    say(STORY.comms.prep);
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
    for (const e of events) {
      if (e.type === 'merge') {
        sayOnce(e.from === 0 ? 'merge' : 'upgrade');
        if (e.tier.shield) sayOnce('shield');
        else if (e.tier.up > 1) sayOnce('jump');
      }
      else if (e.type === 'lastStand') sayOnce('lastStand', true);
      else if (e.type === 'wave') {
        // 第一种新敌人和开场白合成一句，其余的排队
        const intros = e.fresh.map((k) => STORY.foes[k].intro);
        say((STORY.comms.waveStart[e.wave] || '') + (intros.shift() || ''), true);
        intros.forEach((t) => say(t));
      }
    }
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
    game = new Game(CONFIG, settings);
    renderer.reset();
    selected = null;
    move = null;
    aimCol = null;
    slots.fill(null);
    started = true;
    running = true;
    app.classList.remove('title');
    for (const id of ['menu', 'paused', 'result']) $(id).hidden = true;
    resetComms();
    layout();
  }
  function goTitle() {
    started = false;
    running = false;
    app.classList.add('title');
    for (const id of ['paused', 'result']) $(id).hidden = true;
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
  $('start').onclick = launch;
  $('again').onclick = newGame;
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

  function showResult() {
    const s = game.stats;
    const won = game.phase === 'won';
    $('result').classList.toggle('won', won);
    const ending = STORY.endings[won ? 'won' : 'lost'];
    $('result-title').textContent = ending.title;
    $('result-story').replaceChildren(...ending.lines.map((t) => el('p', { textContent: t.replace('{wave}', game.wave + 1) })));
    $('result-sub').textContent = `${won ? '守住全部波次' : `第 ${game.wave + 1} 波失守`} · 用时 ${clock(game.time)} · 基地剩余 ${game.baseHp}/${CONFIG.base.hp} · ${describe(game.settings)}`;
    const drought = s.drought.count ? `${typeById[s.drought.type].name} ${s.drought.count} 块` : '没等过';
    const rows = [
      ['放置数', s.placed], ['激活数', s.activated],
      ['继续升级', s.upgraded ? `${s.upgraded} 次，最高 ${s.maxLevel} 级` : '0 次'], ['最大连锁', s.maxChain],
      ...CONFIG.fall.merges.filter((m) => m.shield || m.up > 1).map((m) => [`${m.count} 合 1`, `${s.merges[m.count] || 0} 次`]),
      ['最久没等到', drought], ['最后防线', s.lastStandAt === null ? '没用到' : `${clock(s.lastStandAt)} 触发`],
    ];
    $('result-stats').replaceChildren(...rows.map(([k, v]) => el('div', {}, el('dt', { textContent: k }), el('dd', { textContent: v }))));
    const [head, field, total] = document.querySelectorAll('#result tr');
    for (const tr of [head, field, total]) while (tr.children.length > 1) tr.lastChild.remove();
    CONFIG.waves.forEach((_, i) => {
      const w = s.waves[i];
      head.append(el('th', { textContent: i + 1, scope: 'col' }));
      field.append(el('td', { textContent: w ? w.onField : '–' }));
      total.append(el('td', { textContent: w ? w.total : '–' }));
    });
    $('result').hidden = false;
  }

  // ---------- 布局 ----------

  let rotated = false;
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
    app.style.setProperty('--side', `${Math.round(Math.min(108, Math.max(56, w * 0.083)))}px`);
    app.style.setProperty('--head', `${h > 500 ? 48 : 40}px`);
    app.classList.toggle('tight', w < 640);
    $('stash').hidden = !game.settings.stash;
    // 画布铺满，告诉渲染器四边各被面板占了多少
    const skills = $('skills');
    renderer.resize(w, h, Math.min(2, window.devicePixelRatio || 1), {
      left: skills.offsetLeft + skills.offsetWidth,
      right: w - $('queue').offsetLeft,
      top: document.querySelector('header').offsetHeight,
      bottom: parseFloat(getComputedStyle($('hud')).paddingBottom),
    });
  }
  window.addEventListener('resize', layout);
  document.addEventListener('fullscreenchange', layout);

  /** 屏幕坐标 → 场地格子。旋转后屏幕的 y 轴就是游戏的 x 轴 */
  function cellFromEvent(e) {
    const r = canvas.getBoundingClientRect();
    return rotated
      ? renderer.cellAt(e.clientY - r.top, r.right - e.clientX)
      : renderer.cellAt(e.clientX - r.left, e.clientY - r.top);
  }

  // ---------- 操作：按下瞄准，滑动调整，松手确认 ----------

  function releasePointer() { pointer = null; aimCol = null; }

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
    const cell = cellFromEvent(e);
    aimCol = cell && !(move && !move.blockId) ? cell.col : null;
  });

  window.addEventListener('pointerup', (e) => {
    if (e.pointerId !== pointer) return;
    pointer = null;
    const cell = running ? cellFromEvent(e) : null;
    if (e.pointerType !== 'mouse') aimCol = null;
    if (cell) commit(cell.col);
  });
  window.addEventListener('pointercancel', (e) => { if (e.pointerId === pointer) releasePointer(); });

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
    move = null;
    if (game.stashed) { selected = 'stash'; return; }
    const src = currentSource();
    if (src !== null && game.stash(src)) selected = null;
    else if (src === 'barrier') toast('路障不用暂存');
  };

  // 路障：点一下选中，也可以直接拖进场地
  const pickBarrier = () => {
    if (!running) return false;
    if (!game.barriers) { toast('路障还在焊，稍等'); return false; }
    move = null;
    selected = 'barrier';
    return true;
  };
  $('barrier').addEventListener('pointerdown', (e) => {
    if (pointer === null && pickBarrier()) pointer = e.pointerId;
  });
  $('barrier').addEventListener('click', (e) => { if (!e.detail) pickBarrier(); }); // 键盘

  const slotButtons = slots.map((_, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.append(el('canvas', { width: 192, height: 192 }), el('b', {}), el('em', { textContent: '可合成' })); // 首个子元素必须是画布
    const pick = () => {
      if (!running || slots[i] === null) return false;
      move = null;
      selected = slots[i];
      return true;
    };
    btn.addEventListener('pointerdown', (e) => {
      if (pointer === null && pick()) pointer = e.pointerId; // 也可以直接从队列拖进场地
    });
    btn.addEventListener('click', pick); // 键盘
    $('slots').append(btn);
    return btn;
  });

  window.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('story').hidden) { endStory(); return; }
    if (!$('codex').hidden) { closeCodex(); return; }
    if (!running) return;
    if (move) move = null;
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
    const basic = CONFIG.blocks.slice(0, 4);
    $('codex-foes').replaceChildren(...Object.entries(CONFIG.enemies).map(([kind, c]) => {
      const first = CONFIG.waves.findIndex((w) => w.enemies[kind]);
      const { lore, tip } = STORY.foes[kind];
      return tint(el('li', {},
        picture(256, (cv) => Foes.icon(cv, kind)),
        el('div', {},
          el('b', { textContent: c.name }), el('i', { textContent: c.fly ? '飞行' : '地面', className: c.fly ? 'fly' : '' }), el('i', { textContent: `第 ${first + 1} 波出现` }),
          el('p', { textContent: `${c.desc}。${lore}` }), el('p', { textContent: `应对：${tip}`, className: 'tip' }))), c.color);
    }));
    $('codex-blocks').replaceChildren(...[...basic, typeById.barrier, ...CONFIG.blocks.slice(4).filter((t) => !t.special)].map((t) => tint(el('li', {},
      tile(t.id, 1),
      el('div', {}, el('b', { textContent: t.name }), basic.includes(t) || t.special ? '' : el('i', { textContent: '10 种模式' }), el('p', { textContent: `${STORY.tiles[t.attack].role}。${STORY.tiles[t.attack].lore}` }))), t.color)));
    $('waves').replaceChildren(...CONFIG.waves.map(() => el('span', {}, el('i', {}))));

    const arrow = (d) => {
      const box = el('span', {});
      box.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
      return box.firstChild;
    };
    const [a, b, c, d] = basic.map((t) => t.id);
    const { merges, maxLevel } = CONFIG.fall;
    const [merge, shield, jump] = [merges[0], merges.find((m) => m.shield), merges.find((m) => m.up > 1)].map((m) => m.count);
    const pics = [
      [el('span', { className: 'fall' }, tile(b, 0), arrow('M12 2v18M5 13l7 7 7-7'), tile(a, 0), tile(c, 0), tile(d, 0))],
      [...Array.from({ length: merge }, () => tile(a, 0)), arrow('M3 12h17M13 5l7 7-7 7'), Object.assign(tile(a, 1), { className: 'big' })],
      // 左右各两块、中间空着，第五块落进去，直接变高级的
      [el('span', { className: 'five' }, ...Array.from({ length: jump }, () => tile(c, 0)), arrow('M12 2v18M5 13l7 7 7-7')),
        arrow('M3 12h17M13 5l7 7-7 7'), Object.assign(tile(c, merges.find((m) => m.up > 1).up), { className: 'big' })],
      [tile('barrier', 1), arrow('M21 12H4M11 5l-7 7 7 7'), Object.assign(picture(200, (c) => Foes.icon(c, 'ground')), { className: 'big' })],
    ];
    const fill = { merge, shield, jump, level: maxLevel, prep: CONFIG.timing.prep, waves: CONFIG.waves.length };
    const text = (t) => t.replace(/\{(\w+)\}/g, (_, k) => fill[k]);
    $('brief-list').replaceChildren(...STORY.brief.map((r, i) => el('li', {},
      el('div', { className: 'pic' }, ...pics[i]), el('b', { textContent: text(r.title) }), el('p', { textContent: text(r.text) }))));

    Tiles.icon($('barrier').querySelector('canvas'), 'barrier', 1);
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

  function syncPanels() {
    const src = currentSource();
    const ids = game.queue.map((q) => q.id);
    slots.forEach((id, i) => { if (id !== null && !ids.includes(id)) slots[i] = null; });
    for (const id of ids) if (!slots.includes(id)) slots[slots.indexOf(null)] = id;
    slotButtons.forEach((btn, i) => {
      const item = game.queue.find((q) => q.id === slots[i]);
      set(`slot${i}`, item ? item.type : '', (type) => {
        btn.classList.toggle('empty', !type);
        btn.setAttribute('aria-label', type ? typeById[type].name : '空位');
        Tiles.icon(btn.firstChild, type, 0);
        btn.children[1].replaceChildren(...[...(type ? typeById[type].name : '')].map((ch) => el('span', { textContent: ch }))); // 竖排
        if (type) tint(btn, typeById[type].color);
      });
      const tier = item && fits.get(item.type);
      set(`fit${i}`, !!tier, (on) => btn.classList.toggle('fit', on));
      if (tier) text(btn.lastChild, tier.up > 1 ? `升 ${tier.up} 级` : tier.shield ? '带护盾' : '可合成');
      set(`on${i}`, !!item && src === item.id && !move, (on) => btn.classList.toggle('on', on));
    });
    const full = game.queueFull;
    set('full', full, () => $('deal').parentNode.classList.toggle('full', full));
    if (!full) $('deal').style.transform = `scaleX(${Math.min(1, Math.max(0, 1 - game.dealTimer / game._dealInterval()))})`;
    else $('deal').style.transform = '';

    set('stash', game.stashed ? game.stashed.type : '', (type) => {
      Tiles.icon($('stash').querySelector('canvas'), type, 0);
      if (type) tint($('stash'), typeById[type].color);
      $('stash').classList.toggle('none', !type);
      $('stash').lastChild.textContent = type ? '取出' : '空';
    });
    set('stashOn', src === 'stash' && !move, (on) => $('stash').classList.toggle('picked', on));

    const { cooldown, max } = CONFIG.skills.barrier;
    text($('barrier').querySelector('em'), String(game.barriers));
    text($('barrier').lastChild, game.barriers < max ? `${Math.ceil(game.barrierTimer)} 秒 +1` : '已攒满');
    $('barrier').style.setProperty('--cool', game.barriers ? 0 : game.barrierTimer / cooldown);
    set('barrierReady', game.barriers > 0, (on) => $('barrier').classList.toggle('ready', on));
    set('barrierOn', src === 'barrier' && !move, (on) => $('barrier').classList.toggle('on', on));

    const usable = { move: game.board.stacks.some((s) => s.length), freeze: game.enemies.length > 0 };
    for (const name of ['move', 'freeze']) {
      const left = game.cooldowns[name];
      const btn = $(`skill-${name}`);
      const cooling = left > 0;
      set(`${name}Cool`, cooling, () => btn.classList.toggle('cooling', cooling));
      set(`${name}Ready`, !cooling && usable[name], (on) => btn.classList.toggle('ready', on));
      btn.style.setProperty('--cool', left / CONFIG.skills[name].cooldown);
      text(btn.querySelector('em'), cooling ? String(Math.ceil(left)) : '');
      text(btn.lastChild, cooling ? '冷却中' : name === 'move' && move ? '取消' : usable[name] ? '可用' : name === 'move' ? '没方块' : '没敌人');
    }
    set('moveOn', !!move, (on) => $('skill-move').classList.toggle('on', on));

    text($('hp'), `${game.baseHp}/${CONFIG.base.hp}`);
    set('hpFill', game.baseHp / CONFIG.base.hp, (v) => { $('hp-fill').style.transform = `scaleX(${v})`; });
    set('low', game.baseHp <= CONFIG.base.hp * LOW_HP, (low) => $('hp').closest('.base').classList.toggle('low', low));
    const total = CONFIG.waves.length;
    const left = game.countdown();
    if (game.phase === 'prep') { text($('phase'), `准备 ${Math.ceil(left)} 秒`); text($('phase-sub'), '先铺方块'); }
    else if (game.phase === 'gap') { text($('phase'), `第 ${game.wave + 2} 波 ${Math.ceil(left)} 秒后`); text($('phase-sub'), `共 ${total} 波`); }
    else { text($('phase'), `第 ${game.wave + 1}/${total} 波`); text($('phase-sub'), `剩 ${game.toSpawn.length + game.enemies.length} 个敌人`); }
    set('alert', game.phase === 'wave' || (left !== null && left <= 5), (on) => $('phase').closest('.phase').classList.toggle('alert', on));
    syncWaves();
  }

  /** 波次进度：打完的填满，当前波按消灭的敌人填，下一波闪烁 */
  function syncWaves() {
    const { phase, wave } = game;
    const next = phase === 'prep' || phase === 'gap' ? wave + 1 : -1;
    [...$('waves').children].forEach((seg, i) => {
      let done = i < wave || (i === wave && (phase === 'gap' || phase === 'won')) ? 1 : 0;
      if (i === wave && (phase === 'wave' || phase === 'lost')) {
        const all = Object.values(CONFIG.waves[i].enemies).reduce((a, b) => a + b, 0);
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
      if (game.over) { running = false; releasePointer(); move = null; endGame(); }
    }
    score();
    if (!started) renderer.drawTitle(dt);
    else drawBattle(dt);
    requestAnimationFrame(frame);
  }

  /** 配乐跟着局面走：场景看阶段，紧张程度看敌人离基地多近、血还剩多少 */
  function score() {
    const { phase, wave } = game;
    const last = wave === CONFIG.waves.length - 1;
    Sound.music.scene(!started ? 'title' : game.over ? phase : phase === 'prep' ? 'prep' : last ? 'final' : 'battle');
    Sound.music.pause(started && !running && !game.over);
    if (!started || game.over) return;
    const near = game.enemies.reduce((m, e) => Math.max(m, 1 - e.x / CONFIG.grid.cols), 0);
    const crowd = Math.min(1, game.enemies.length / 22);
    const hurt = 1 - game.baseHp / CONFIG.base.hp;
    Sound.music.intensity(phase === 'prep' ? game.phaseTime / CONFIG.timing.prep : Math.min(1, crowd * 0.45 + near * 0.3 + hurt * 0.5));
  }

  function endGame() {
    const ended = game;
    $('comms').classList.remove('show', 'talk');
    setTimeout(() => { if (started && game === ended) showResult(); }, 900); // 期间可能已经重开
  }

  function drawBattle(dt) {
    const picked = move && move.blockId ? game.board.find(move.blockId) : null;
    const view = {
      aim: aimCol === null || (move && (!picked || picked.col === aimCol)) ? null : { col: aimCol },
      type: picked ? picked.block.type : sourceType(),
      level: picked ? picked.block.level : currentSource() === 'barrier' ? typeById.barrier.startLevel : 0,
      picked: picked ? move.blockId : null,
      moving: !!move,
    };
    renderer.draw(game, view, running || game.over ? dt : 0);
    syncFits(dt);
    syncPanels();
  }

  Sound.setMusic(settings.music);
  drawGuides();
  layout();
  requestAnimationFrame((t) => { last = t; frame(t); });

  window.__overstack = { get game() { return game; }, renderer }; // 调试用：控制台里可以看当前局面
})();
