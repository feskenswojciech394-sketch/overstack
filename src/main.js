/* 把逻辑、画面和操作接起来。 */
(() => {
  const $ = (id) => document.getElementById(id);
  const app = $('app');
  const canvas = $('game');
  const renderer = new Renderer(canvas, CONFIG);
  const typeById = Object.fromEntries(CONFIG.blocks.map((t) => [t.id, t]));
  const STEP = 1 / 60;

  let settings = loadSettings();
  let game = new Game(CONFIG, settings);
  let running = false; // 主菜单、暂停、设置、结算时为 false
  let started = false;

  // 操作状态
  let selected = null;               // 队列方块 id 或 'stash'
  let move = null;                   // 挪动模式：{ blockId: null | id }
  let aimCol = null;
  let pointer = null;                // 正在按住的指针 id
  const slots = Array(CONFIG.queue.capacity).fill(null); // 每格固定位置，免得一放就错位误点

  // ---------- 设置 ----------

  function loadSettings() {
    try {
      const s = { ...CONFIG.defaults, ...JSON.parse(localStorage.getItem('overstack.settings') || '{}') };
      return { bag: !!s.bag, smash: !!s.smash, stash: !!s.stash, rescue: !!s.rescue, typeCount: s.typeCount === 10 ? 10 : 4 };
    } catch { return { ...CONFIG.defaults }; }
  }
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
    $('set-smash').checked = settings.smash;
    $('set-stash').checked = settings.stash;
    $('set-rescue').checked = settings.rescue;
    $(`types-${settings.typeCount}`).checked = true;
    $('settings-ok').textContent = started && !game.over ? '保存并重开' : '保存';
    $('settings').hidden = false;
  }
  function closeSettings() {
    $('settings').hidden = true;
    if (settingsBack) settingsBack.hidden = false;
    else running = started && !game.over;
  }
  $('settings').addEventListener('submit', (e) => {
    e.preventDefault();
    settings = {
      bag: $('set-bag').checked, smash: $('set-smash').checked, stash: $('set-stash').checked,
      rescue: $('set-rescue').checked,
      typeCount: $('types-10').checked ? 10 : 4,
    };
    try { localStorage.setItem('overstack.settings', JSON.stringify(settings)); } catch { /* 存不了就只管这一次 */ }
    if (started && !game.over) { $('settings').hidden = true; newGame(); return; }
    if (!started) { game = new Game(CONFIG, settings); layout(); syncPanels(); }
    closeSettings();
  });
  $('settings-cancel').onclick = closeSettings;
  $('btn-settings').onclick = () => {
    if (!$('settings').hidden || !$('codex').hidden) return;
    openSettings([$('menu'), $('paused'), $('result')].find((o) => !o.hidden) || null);
  };
  $('menu-settings').onclick = () => openSettings($('menu'));
  $('result-settings').onclick = () => openSettings($('result'));

  // ---------- 图鉴 ----------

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
    for (const id of ['menu', 'paused', 'result']) $(id).hidden = true;
    layout();
  }
  function pause() {
    if (!running) return;
    running = false;
    releasePointer();
    $('paused').hidden = false;
  }
  $('start').onclick = () => { Sound.unlock(); newGame(); };
  $('again').onclick = () => { Sound.unlock(); newGame(); };
  $('restart').onclick = newGame;
  $('resume').onclick = () => { Sound.unlock(); $('paused').hidden = true; running = true; };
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
    $('result-title').textContent = won ? '守住了' : `第 ${game.wave + 1} 波失守`;
    $('result-sub').textContent = `用时 ${clock(game.time)} · 基地剩余 ${game.baseHp}/${CONFIG.base.hp} · ${describe(game.settings)}`;
    const drought = s.drought.count ? `${s.drought.count} 块（${typeById[s.drought.type].name}）` : '没等过';
    const rows = [
      ['放置数', s.placed], ['激活数', s.activated],
      ['继续升级', s.upgraded ? `${s.upgraded} 次，最高 ${s.maxLevel} 级` : '0 次'], ['最大连锁', s.maxChain],
      ['最久没等到', drought], ['最后防线', s.lastStandAt === null ? '没用到' : `${clock(s.lastStandAt)} 触发`],
    ];
    $('result-stats').replaceChildren(...rows.map(([k, v]) => {
      const div = document.createElement('div');
      div.append(Object.assign(document.createElement('dt'), { textContent: k }), Object.assign(document.createElement('dd'), { textContent: v }));
      return div;
    }));
    const [head, field, total] = document.querySelectorAll('#result tr');
    for (const tr of [head, field, total]) while (tr.children.length > 1) tr.lastChild.remove();
    CONFIG.waves.forEach((_, i) => {
      const w = s.waves[i];
      head.append(Object.assign(document.createElement('th'), { textContent: i + 1, scope: 'col' }));
      field.append(Object.assign(document.createElement('td'), { textContent: w ? w.onField : '–' }));
      total.append(Object.assign(document.createElement('td'), { textContent: w ? w.total : '–' }));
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
    app.style.setProperty('--left', `${Math.round(Math.min(104, Math.max(58, w * 0.09)))}px`);
    app.style.setProperty('--right', `${Math.round(Math.min(104, Math.max(58, w * 0.09)))}px`);
    $('stash').hidden = !game.settings.stash;
    const stage = $('stage');
    renderer.resize(stage.clientWidth, stage.clientHeight, Math.min(2, window.devicePixelRatio || 1));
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
    if (game.queue.some((q) => q.id === selected)) return selected;
    selected = game.queue.length ? game.queue[0].id : null; // 没选时默认最早来的那块
    return selected;
  }
  function sourceType() {
    const src = currentSource();
    if (src === 'stash') return game.stashed.type;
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
  };

  const slotButtons = slots.map((_, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.append(Object.assign(document.createElement('canvas'), { width: 128, height: 128 }));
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

  // 按攻击方式说明作用：[图例短句, 图鉴一句话]
  const ROLES = {
    laser: ['打最近的', '瞬间命中最近的敌人，空中地面都打'],
    pulse: ['打一圈', '伤害身边一圈的所有敌人'],
    missile: ['只打空中', '追踪飞行敌人，打不到地面'],
    heal: ['当墙、修复', '血厚，适合当墙；激活后修复周围的方块'],
  };
  const el = (tag, props, ...kids) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...kids);
    return node;
  };
  const icon = (draw) => {
    const c = el('canvas', { width: 128, height: 128 });
    draw(c);
    return c;
  };

  /** 菜单和图鉴的内容都来自 CONFIG，只需生成一次 */
  function drawGuides() {
    const basic = CONFIG.blocks.slice(0, 4);
    $('rule-merge').textContent = `同种灰块上下左右连上 ${CONFIG.fall.mergeCount} 个就合成并激活；同级的还能再合成，最高 ${CONFIG.fall.maxLevel} 级。`;
    $('rule-goal').textContent = `${CONFIG.timing.prep} 秒后敌人从右边来，守住左边的基地，共 ${CONFIG.waves.length} 波。`;
    $('legend').replaceChildren(...basic.map((t) => el('li', {},
      icon((c) => Renderer.drawTile(c, t, 1)),
      el('span', {}, el('b', { textContent: t.name }), el('small', { textContent: ROLES[t.attack][0] })))));
    $('codex-blocks').replaceChildren(...basic.map((t) => el('li', {},
      icon((c) => Renderer.drawTile(c, t, 1)),
      el('div', {}, el('b', { textContent: t.name }), el('p', { textContent: ROLES[t.attack][1] })))));
    $('codex-foes').replaceChildren(...Object.entries(CONFIG.enemies).map(([kind, c]) => {
      const first = CONFIG.waves.findIndex((w) => w.enemies[kind]);
      const tags = [el('i', { textContent: c.fly ? '飞行' : '地面', className: c.fly ? 'fly' : '' })];
      if (first >= 0) tags.push(el('i', { textContent: `第 ${first + 1} 波` }));
      return el('li', {},
        icon((cv) => Renderer.drawFoeIcon(cv, kind, c)),
        el('div', {}, el('b', { textContent: c.name }), ...tags, el('p', { textContent: c.desc })));
    }));
    $('waves').replaceChildren(...CONFIG.waves.map(() => el('span', {}, el('i', {}))));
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
        Renderer.drawTile(btn.firstChild, typeById[type]);
      });
      set(`on${i}`, !!item && src === item.id && !move, (on) => btn.classList.toggle('on', on));
    });
    const full = game.queueFull;
    set('full', full, () => $('deal').parentNode.classList.toggle('full', full));
    if (!full) $('deal').style.transform = `scaleX(${Math.min(1, Math.max(0, 1 - game.dealTimer / game._dealInterval()))})`;
    else $('deal').style.transform = '';

    set('stash', game.stashed ? game.stashed.type : '', (type) => {
      Renderer.drawTile($('stash').querySelector('canvas'), typeById[type]);
      $('stash').classList.toggle('none', !type);
      $('stash').lastChild.textContent = type ? '取出' : '空';
    });
    set('stashOn', src === 'stash' && !move, (on) => $('stash').classList.toggle('picked', on));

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
    set('low', game.baseHp <= CONFIG.base.hp * 0.35, (low) => $('hp').closest('.base').classList.toggle('low', low));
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
      game.events.length = 0;
      if (move && move.blockId && !game.board.find(move.blockId)) move.blockId = null; // 选中的方块没了
      if (game.over) { running = false; releasePointer(); move = null; setTimeout(showResult, 700); }
    }
    const picked = move && move.blockId ? game.board.find(move.blockId) : null;
    const view = {
      aim: aimCol === null || (move && (!picked || picked.col === aimCol)) ? null : { col: aimCol },
      type: picked ? picked.block.type : sourceType(),
      level: picked ? picked.block.level : 0,
      picked: picked ? move.blockId : null,
      moving: !!move,
    };
    renderer.draw(game, view, running || game.over ? dt : 0);
    syncPanels();
    requestAnimationFrame(frame);
  }

  drawGuides();
  layout();
  requestAnimationFrame((t) => { last = t; frame(t); });

  window.__overstack = { get game() { return game; } }; // 调试用：控制台里可以看当前局面
})();
