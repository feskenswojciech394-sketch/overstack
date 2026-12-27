/* 用 WebAudio 合成全部音效和环境底噪，没有音频文件。必须在用户点击后调用 unlock()。 */
var Sound = (() => {
  let ac = null;
  let master = null; // 所有音效都经过它
  let beam = null;   // 射线的长音单走一路，暂停、重开时能马上收声
  let echo = null;   // 短回声，给大事件一点空间感
  let noise = null;
  let muted = false;
  let musicOn = true;
  const syncMusic = () => Music.setVolume(musicOn && !muted ? 1 : 0); // 静音时音乐也不再计算
  const lastAt = {};
  // 同一种声音两次之间至少隔几秒；越常触发的隔得越久、声音越轻
  const MIN_GAP = {
    laser: 0.17, 'shoot:plasma': 0.13, 'shoot:flak': 0.13, 'shoot:guard': 0.1, shoot: 0.12, splash: 0.13, rail: 0.16, emp: 0.2, cut: 0.12, intercept: 0.1, mineBlast: 0.14, heal: 1.6,
    dive: 0.28, goo: 0.2, burst: 0.18, latch: 0.25, drain: 1.3, foeHeal: 0.5, strike: 0.14, bombHit: 0.1,
    'foeCharge:popper': 0.32, 'foeCharge:floater': 0.45, 'foeCharge:tripod': 0.7, foeLaunch: 0.14, foeRay: 0.8, 'foeHit:floater': 0.16,
    kill: 0.07, blast: 0.08, foeHit: 0.08, foeShield: 0.25, foeShieldBreak: 0.1, land: 0.05, blockBreak: 0.08, shieldBreak: 0.12,
  };
  // 同时发声太多会拖慢低端手机。已经有 n 个声源在响（含已排好还没响的）时，这些声音就让路；没列出的（预警、合成、基地受击、巢主、技能、界面）用到 MAX 为止
  const MAX = 40;
  const YIELD = Object.fromEntries([
    [18, 'laser heal cut shoot shoot:plasma shoot:flak shoot:guard splash land foeHit drain latch goo foeHeal foeShield'],
    [26, 'kill rail emp intercept mineBlast shieldBreak foeShieldBreak foeLaunch foeRay foeHit:floater dive blast burst blockBreak'],
  ].flatMap(([n, names]) => names.split(' ').map((name) => [name, n])));
  let ends = []; // 每个声源几时停
  const DUCKS = new Set(['lastStand', 'boss', 'bossDown', 'ray']); // 这些响起时音乐让一让

  /** 敌人蓄力和照射各多久，跟着 config 走，声音才能刚好卡在出手那一下 */
  const spell = (kind) => { const c = CONFIG.enemies[kind]; return c.burst ? { windup: c.burst.fuse } : c.missile || c.rays || c.volley; };

  function build() {
    ac = new (window.AudioContext || window.webkitAudioContext)();
    master = ac.createGain();
    master.gain.value = muted ? 0 : 1;
    beam = ac.createGain();
    beam.gain.value = 0;
    beam.connect(master);
    const limit = ac.createDynamicsCompressor();
    const guard = ac.createDynamicsCompressor(); // 总出口只防爆音
    guard.threshold.value = -3;
    guard.knee.value = 0;
    guard.ratio.value = 20;
    guard.attack.value = 0.002;
    master.connect(limit).connect(guard).connect(ac.destination);

    noise = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

    echo = ac.createDelay(1);
    echo.delayTime.value = 0.19;
    const back = ac.createGain();
    back.gain.value = 0.38;
    const dull = ac.createBiquadFilter();
    dull.type = 'lowpass';
    dull.frequency.value = 1600;
    echo.connect(dull).connect(back).connect(echo);
    dull.connect(master);
    ambient();
    Music.attach(ac, guard); // 不过音效的压缩器，免得爆炸一响音乐就忽大忽小
  }

  /** 环境底噪：两个错开一点的低音，加一层缓慢起伏的风 */
  function ambient() {
    const out = ac.createGain();
    out.gain.setValueAtTime(0.0001, ac.currentTime);
    out.gain.exponentialRampToValueAtTime(1, ac.currentTime + 4);
    out.connect(master);
    const drone = ac.createBiquadFilter();
    drone.type = 'lowpass';
    drone.frequency.value = 190;
    const droneGain = ac.createGain();
    droneGain.gain.value = 0.022;
    drone.connect(droneGain).connect(out);
    for (const f of [54.6, 55.3, 82.1]) {
      const o = ac.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.connect(drone);
      o.start();
    }
    const wind = ac.createBufferSource();
    wind.buffer = noise;
    wind.loop = true;
    const band = ac.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 420;
    band.Q.value = 1.6;
    const windGain = ac.createGain();
    windGain.gain.value = 0.012;
    const lfo = ac.createOscillator();
    lfo.frequency.value = 0.07;
    const depth = ac.createGain();
    depth.gain.value = 210;
    lfo.connect(depth).connect(band.frequency);
    wind.connect(band).connect(windGain).connect(out);
    wind.start();
    lfo.start();
  }

  /** 起音很快、指数衰减的包络，接到输出，wet 时再送一份进回声。hold 是衰减前先撑住几秒 */
  function envelope(t, dur, vol, attack, wet, hold = 0, out = master) {
    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + attack);
    if (hold) g.gain.setValueAtTime(vol, t + attack + hold);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    g.connect(out);
    if (wet) g.connect(echo);
    return g;
  }

  /** 振荡器。fm = [频率比, 深度]，调频出金属感或虫鸣感 */
  function tone(freq, dur, { type = 'sine', vol = 0.12, to = freq, delay = 0, attack = 0.004, fm = null, wet = false, hold = 0, out } = {}) {
    const t = ac.currentTime + delay;
    const osc = ac.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(to, t + dur);
    if (fm) {
      const mod = ac.createOscillator();
      const depth = ac.createGain();
      mod.frequency.value = freq * fm[0];
      depth.gain.setValueAtTime(freq * fm[1], t);
      depth.gain.exponentialRampToValueAtTime(0.01, t + dur);
      mod.connect(depth).connect(osc.frequency);
      mod.start(t);
      mod.stop(t + dur);
      ends.push(t + dur);
    }
    osc.connect(envelope(t, dur, vol, attack, wet, hold, out));
    osc.start(t);
    osc.stop(t + dur);
    ends.push(t + dur);
  }

  /** 滤波后的噪声：撞击、气流、湿响 */
  function burst(freq, dur, { type = 'lowpass', vol = 0.12, to = freq, q = 1, delay = 0, attack = 0.003, wet = false, hold = 0, out } = {}) {
    const t = ac.currentTime + delay;
    const src = ac.createBufferSource();
    src.buffer = noise;
    const f = ac.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(freq, t);
    f.frequency.exponentialRampToValueAtTime(to, t + dur);
    src.connect(f).connect(envelope(t, dur, vol, attack, wet, hold, out));
    src.loop = dur > 1;
    src.start(t, Math.random());
    src.stop(t + dur);
    ends.push(t + dur);
  }

  let beaming = false;
  let beamNote = 0;
  let strikeAt = 0; // 巢主这一轮打到第几下
  const play = {
    place: () => burst(500, 0.16, { type: 'bandpass', to: 1500, vol: 0.05 }),
    move: () => burst(500, 0.2, { type: 'bandpass', to: 1500, vol: 0.06 }),
    land: () => { tone(120, 0.12, { to: 52, vol: 0.2 }); burst(1900, 0.05, { vol: 0.07 }); },
    // 合几块就依次响几个音，连锁和高等级整体往上移。四合一收尾是护盾合拢的亮声，五合一多一记低音和长尾音
    merge: (e) => {
      const up = Math.min(12, (e.chain - 1) * 3 + (e.level - 1) * 5);
      const { count, shield, up: rise } = e.tier;
      const big = rise > 1;
      const note = (n) => { const f = 294 * 2 ** ((n + up) / 12); return f > 1800 ? f / 2 : f; }; // 太高会刺耳，降一个八度
      [0, 7, 12, 19, 24].slice(0, count).forEach((n, i) => tone(note(n), 0.5 + i * (big ? 0.24 : 0.06), { delay: i * 0.055, vol: i > 2 ? 0.075 : 0.09, fm: [2.01, 1.1], wet: true }));
      tone(73, 0.4, { vol: 0.16, to: 110 });
      if (shield) {
        burst(700, 0.62, { type: 'bandpass', vol: 0.11, to: 3000, q: 2, delay: 0.12, attack: 0.3, wet: true });
        tone(note(24), 0.8, { vol: 0.05, delay: 0.3, attack: 0.05, fm: [1.5, 0.35], wet: true });
      }
      if (big) {
        tone(110, 0.8, { vol: 0.14, to: 49, delay: 0.24 });
        burst(400, 0.5, { type: 'bandpass', vol: 0.1, to: 2200, q: 1.2, attack: 0.24, wet: true });
      }
    },
    // 光束锁住目标时响一次：短促一声锁定，拖一小段嗡鸣。几道接着起手时轮流取和弦里的音，叠在一起不糊
    laser: () => {
      const f = [220, 330, 262][beamNote++ % 3];
      tone(f * 3, 0.06, { type: 'triangle', vol: 0.022, to: f * 5 });
      tone(f, 0.38, { type: 'triangle', vol: 0.013, to: f * 0.97, delay: 0.03, attack: 0.03, fm: [2.01, 0.5] });
    },
    heal: () => tone(587, 0.16, { vol: 0.009, to: 880, attack: 0.04 }),
    // 三种弹丸的出手声：光球圆润，防空弹是一下点火，拦截炮只有轻轻一嗒
    'shoot:plasma': () => tone(330, 0.17, { vol: 0.024, to: 165, attack: 0.018, fm: [0.5, 0.5] }),
    'shoot:flak': () => { burst(520, 0.19, { type: 'bandpass', vol: 0.075, to: 2300, q: 1.3, attack: 0.02 }); tone(125, 0.08, { vol: 0.035, to: 62 }); },
    'shoot:guard': () => burst(2100, 0.035, { type: 'bandpass', vol: 0.06, to: 1300, q: 3, attack: 0.001 }),
    shoot: () => { tone(210, 0.12, { vol: 0.028, to: 95 }); burst(600, 0.07, { vol: 0.025 }); }, // 抛雷等其余的
    splash: () => burst(1000, 0.11, { type: 'bandpass', vol: 0.05, to: 380, q: 1.1 }),
    // 高斯：蓄能只有一瞬，随后一声沉的
    rail: () => {
      tone(260, 0.06, { type: 'triangle', vol: 0.03, to: 1500, attack: 0.04 });
      tone(165, 0.3, { vol: 0.11, to: 36, delay: 0.05 });
      burst(2800, 0.2, { vol: 0.1, to: 170, delay: 0.05 });
      tone(420, 0.28, { vol: 0.02, to: 300, delay: 0.06, fm: [2.76, 1], wet: true });
    },
    // 电磁：几下零碎的火花，底下一道往下滑的嗡声
    emp: () => {
      tone(880, 0.26, { type: 'sawtooth', vol: 0.032, to: 110, fm: [0.11, 0.6] });
      [0, 0.035, 0.08, 0.15].forEach((d, i) => burst(3000 - i * 550, 0.03, { type: 'bandpass', vol: 0.15 - i * 0.02, q: 2.5, delay: d, attack: 0.001 }));
    },
    intercept: () => { burst(3400, 0.09, { type: 'bandpass', vol: 0.06, to: 1200, q: 2 }); tone(1320, 0.12, { vol: 0.025, to: 660 }); },
    cut: () => burst(4200, 0.08, { type: 'bandpass', vol: 0.03, to: 2600, q: 7 }),
    mineBlast: () => { tone(120, 0.26, { vol: 0.11, to: 40 }); burst(1200, 0.24, { vol: 0.08, to: 140 }); },
    shieldBreak: () => { burst(4200, 0.26, { type: 'bandpass', vol: 0.06, to: 1800, q: 1.2, wet: true }); tone(988, 0.25, { vol: 0.035, to: 370, fm: [2.76, 0.8] }); },
    // 对方的护膜是软的：套上时黏黏地“啵”一声，破了是漏气，和我方护盾的玻璃声分开
    foeShield: () => { tone(150, 0.1, { vol: 0.055, to: 430, attack: 0.03 }); tone(240, 0.09, { vol: 0.045, to: 560, delay: 0.09, attack: 0.02 }); burst(420, 0.2, { vol: 0.03, to: 1100, q: 5, attack: 0.07 }); },
    foeShieldBreak: () => { tone(540, 0.11, { vol: 0.045, to: 130 }); burst(1500, 0.17, { type: 'bandpass', vol: 0.09, to: 320, q: 1.4 }); },
    kill: () => { burst(1100, 0.13, { type: 'bandpass', vol: 0.11, to: 240, q: 5 }); tone(330, 0.14, { vol: 0.03, to: 95, fm: [0.37, 1.4] }); },
    blast: () => { tone(130, 0.4, { vol: 0.2, to: 30 }); burst(1500, 0.38, { vol: 0.16, to: 110 }); },
    blockBreak: () => { burst(2400, 0.2, { type: 'bandpass', vol: 0.12, to: 500, q: 1.4 }); tone(410, 0.24, { vol: 0.05, to: 130, fm: [1.41, 1.6] }); },
    foeHit: () => burst(2600, 0.2, { type: 'bandpass', vol: 0.045, to: 3600, q: 3 }), // 酸液嘶响
    'foeHit:floater': () => { tone(150, 0.24, { vol: 0.1, to: 42 }); burst(1300, 0.22, { vol: 0.09, to: 160 }); }, // 追踪弹是炸开的，不是酸

    // ── 危险预告：越来越急、越来越高，正好在出手那一刻断掉 ──
    dive: () => { tone(760, 0.32, { vol: 0.03, to: 250, attack: 0.03, fm: [0.5, 0.35] }); burst(900, 0.3, { type: 'bandpass', vol: 0.04, to: 2600, q: 1.6, attack: 0.16 }); },
    'foeCharge:popper': () => { // 引信：嗒声一下比一下密
      const { windup } = spell('popper');
      for (let i = 0; i < 6; i++) tone(520 * 1.12 ** i, 0.05, { type: 'triangle', vol: 0.042 + i * 0.008, to: 760 * 1.12 ** i, delay: windup * (1 - (1 - i / 6) ** 1.6) });
      burst(1500, windup, { type: 'bandpass', vol: 0.03, to: 3600, q: 2, attack: windup * 0.9 });
    },
    'foeCharge:floater': () => [0, 0.45, 0.72].forEach((k, i) => tone(494, 0.09, { type: 'square', vol: 0.018 + i * 0.004, delay: k * spell('floater').windup, fm: [1.5, 0.3] })), // 锁定声
    'foeCharge:tripod': () => { // 三只眼依次睁开，叠成不协和的和弦
      const { windup } = spell('tripod');
      [330, 466, 659].forEach((f, i) => tone(f * 0.5, windup * (1 - i * 0.25), { type: 'triangle', vol: 0.034, to: f, delay: windup * i * 0.25, attack: windup * (1 - i * 0.25) * 0.85, fm: [1.01, 0.2] }));
    },
    'foeCharge:boss': () => { // 地底的低吼往上拱
      const { windup } = spell('boss');
      strikeAt = 0;
      tone(49, windup, { type: 'sawtooth', vol: 0.12, to: 104, attack: windup * 0.85, fm: [0.27, 0.6] });
      tone(147, windup, { type: 'triangle', vol: 0.05, to: 311, attack: windup * 0.9 });
      burst(160, windup, { vol: 0.13, to: 900, attack: windup * 0.88 });
    },

    burst: () => { tone(155, 0.32, { vol: 0.14, to: 32 }); burst(1900, 0.28, { vol: 0.12, to: 120 }); burst(2600, 0.16, { type: 'bandpass', vol: 0.05, to: 700, q: 3, delay: 0.05 }); }, // 自爆，带一点碎壳声
    goo: () => { tone(300, 0.16, { vol: 0.05, to: 85, fm: [0.3, 0.9] }); burst(700, 0.26, { vol: 0.09, to: 200, q: 6 }); tone(170, 0.12, { vol: 0.03, to: 360, delay: 0.13, attack: 0.03 }); },
    latch: () => { burst(1700, 0.05, { type: 'bandpass', vol: 0.06, to: 800, q: 4 }); tone(210, 0.12, { vol: 0.03, to: 120, delay: 0.03 }); },
    drain: () => burst(380, 0.3, { type: 'bandpass', vol: 0.08, to: 760, q: 5, attack: 0.14 }), // 一直会有，所以很轻
    foeLaunch: () => { burst(420, 0.36, { type: 'bandpass', vol: 0.075, to: 1700, q: 1.2, attack: 0.05 }); tone(190, 0.2, { vol: 0.04, to: 90 }); },
    foeRay: () => {
      const { time } = spell('tripod');
      tone(659, 0.12, { type: 'triangle', vol: 0.04, to: 233 });
      for (const f of [116.5, 164.8]) tone(f, time, { type: 'sawtooth', vol: 0.017, to: f * 0.94, attack: 0.04, hold: time * 0.55, fm: [0.24, 0.12] });
      burst(1500, time, { type: 'bandpass', vol: 0.02, to: 1100, q: 2, attack: 0.05, hold: time * 0.55 });
    },
    foeHeal: () => [196, 233, 294].forEach((f, i) => tone(f, 0.3, { vol: 0.026, to: f * 1.12, delay: i * 0.08, attack: 0.09, fm: [1.01, 0.25] })),
    boss: () => {
      tone(41, 2.4, { type: 'sawtooth', vol: 0.15, to: 31, attack: 0.3, hold: 0.7, fm: [0.31, 0.8] });
      tone(311, 1.5, { type: 'triangle', vol: 0.05, to: 98, delay: 0.25, attack: 0.2, fm: [0.13, 0.5], wet: true });
      burst(260, 2.2, { vol: 0.17, to: 90, attack: 0.35, hold: 0.5, wet: true });
      tone(65, 0.9, { vol: 0.22, to: 27, delay: 0.06 });
    },
    // 一轮连打，一下比一下重
    strike: () => {
      const k = Math.min(1, strikeAt++ / 5);
      tone(190 + 50 * k, 0.24, { vol: 0.14 + 0.06 * k, to: 40 });
      burst(1700, 0.16, { vol: 0.1 + 0.05 * k, to: 200 });
      tone(311 * 2 ** (k / 2), 0.13, { type: 'triangle', vol: 0.03, to: 156, fm: [1.41, 0.8] });
    },
    bossDown: () => {
      tone(208, 2.6, { type: 'sawtooth', vol: 0.09, to: 26, fm: [0.21, 0.9], wet: true });
      [0, 0.22, 0.5, 0.95].forEach((d, i) => { tone(120 - i * 14, 0.5 + i * 0.2, { vol: 0.13 + i * 0.03, to: 27, delay: d }); burst(1800 - i * 250, 0.42 + i * 0.2, { vol: 0.1 + i * 0.02, to: 100, delay: d }); });
      [0, 7, 12, 19].forEach((n, i) => tone(220 * 2 ** (n / 12), 1.4, { vol: 0.04, delay: 1.15 + i * 0.09, attack: 0.04, fm: [2.005, 0.4], wet: true }));
    },

    // ── 玩家的技能 ──
    bombDrop: (e) => tone(1250, (e.time || 0.45) + 0.04, { vol: 0.026, to: 420, attack: 0.05, hold: (e.time || 0.45) * 0.6 }),
    bombHit: () => { tone(135, 0.5, { vol: 0.23, to: 28 }); burst(2300, 0.42, { vol: 0.17, to: 110 }); burst(600, 0.7, { vol: 0.05, to: 120, delay: 0.08, wet: true }); },
    // 轨道射线：一声点亮，照多久响多久
    ray: (e) => {
      const time = e.time || 3;
      tone(220, 0.35, { type: 'triangle', vol: 0.05, to: 1760, attack: 0.2, wet: true });
      tone(98, time + 0.5, { type: 'sawtooth', vol: 0.034, to: 92, delay: 0.12, attack: 0.1, hold: time * 0.8, fm: [1.005, 0.06], out: beam });
      tone(294, time + 0.4, { type: 'triangle', vol: 0.018, to: 277, delay: 0.12, attack: 0.15, hold: time * 0.8, fm: [2.01, 0.15], out: beam });
      burst(700, time + 0.5, { type: 'bandpass', vol: 0.05, to: 420, q: 0.8, delay: 0.1, attack: 0.12, hold: time * 0.8, out: beam });
      tone(82, 0.8, { vol: 0.2, to: 33, delay: 0.14 });
    },
    // 提前开战：短促上扬，和潮涌的警报分得开
    callWave: () => { [392, 587, 784].forEach((f, i) => tone(f, 0.16 + i * 0.05, { type: 'triangle', vol: 0.04, delay: i * 0.06, fm: [2.01, 0.4] })); tone(98, 0.22, { vol: 0.1, to: 55 }); },

    baseHit: () => { tone(72, 0.5, { vol: 0.28, to: 34 }); tone(196, 0.5, { vol: 0.07, fm: [1.41, 2.2], wet: true }); },
    // 潮涌：地下的低吼，加两声警报
    wave: () => {
      tone(58, 1.6, { type: 'sawtooth', vol: 0.09, to: 41, attack: 0.35, fm: [0.13, 0.7] });
      burst(170, 1.7, { vol: 0.15, to: 80, attack: 0.4 });
      for (const d of [0, 0.42]) tone(523, 0.3, { type: 'square', vol: 0.025, to: 494, delay: d, wet: true });
    },
    freeze: () => { burst(5200, 0.7, { type: 'highpass', vol: 0.05, to: 1800, wet: true }); [1760, 2217, 2960].forEach((f, i) => tone(f, 0.55, { vol: 0.028, delay: i * 0.04, fm: [2.76, 0.6], wet: true })); },
    lastStand: () => { tone(48, 0.7, { type: 'sawtooth', vol: 0.12, to: 420, attack: 0.4 }); tone(110, 1.3, { vol: 0.3, to: 28, delay: 0.62 }); burst(3200, 1.2, { vol: 0.2, to: 90, delay: 0.62, wet: true }); },
    won: () => [0, 7, 12, 16, 19].forEach((n, i) => tone(196 * 2 ** (n / 12), 1.5, { vol: 0.07, delay: i * 0.17, attack: 0.03, fm: [2.005, 0.5], wet: true })),
    lost: () => { tone(110, 2, { type: 'sawtooth', vol: 0.09, to: 29, attack: 0.02 }); burst(900, 1.6, { vol: 0.1, to: 60, wet: true }); },
    // 界面
    click: () => tone(980, 0.05, { type: 'triangle', vol: 0.045, to: 700 }),
    comms: () => [880, 1175].forEach((f, i) => tone(f, 0.09, { vol: 0.03, delay: i * 0.07, fm: [3, 0.4], wet: true })),
  };

  function fire(name, e) {
    if (!ac || muted || !play[name]) return;
    if (ac.currentTime - (lastAt[name] ?? -9) < (MIN_GAP[name] || 0)) return;
    ends = ends.filter((t) => t > ac.currentTime);
    if (ends.length >= (YIELD[name] || MAX)) return; // 没建节点，也不占冷却，等有空位再响
    lastAt[name] = ac.currentTime;
    play[name](e);
  }

  // 切到后台时底噪也要停
  document.addEventListener('visibilitychange', () => { if (ac) document.hidden ? ac.suspend() : ac.resume(); });

  return {
    unlock() {
      try {
        if (!ac) build();
        ac.resume();
      } catch { ac = null; /* 没有声音也能玩 */ }
    },
    setMuted(v) {
      muted = v;
      syncMusic();
      if (ac) master.gain.setTargetAtTime(v ? 0 : 1, ac.currentTime, 0.02);
    },
    music: Music,
    setMusic(on) { musicOn = on; syncMusic(); },
    ui: fire,
    /** 射线正照着才放得出那几声长音，每帧报一次 */
    beam(on) {
      if (!ac || on === beaming) return;
      beaming = on;
      beam.gain.setTargetAtTime(on ? 1 : 0, ac.currentTime, on ? 0.01 : 0.12);
    },
    consume(events) {
      const seen = new Set(); // 同一帧同一种声音只响一次
      for (const e of events) {
const kind = `${e.type}:${e.attack || e.kind}`; // 出手声按武器分，敌人的动静按种类分，互不盖住
        const name = play[kind] ? kind : e.type;
        if (seen.has(name)) continue;
        seen.add(name);
        if (DUCKS.has(name)) Music.duck();
        fire(name, e);
      }
    },
  };
})();
