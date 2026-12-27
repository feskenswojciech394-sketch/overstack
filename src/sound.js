/* 用振荡器合成的提示音，没有音频文件。必须在用户点击后调用 unlock()。 */
var Sound = (() => {
  let ac = null;
  let muted = false;

  function tone(freq, dur, { type = 'sine', vol = 0.12, to = freq, delay = 0 } = {}) {
    if (!ac || muted) return;
    const t = ac.currentTime + delay;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(to, t + dur);
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain).connect(ac.destination);
    osc.start(t);
    osc.stop(t + dur);
  }

  const play = {
    land: () => tone(150, 0.08, { type: 'triangle', to: 80 }),
    merge: (e) => [0, 4, 7].forEach((n, i) => tone(330 * 2 ** ((n + (e.chain - 1) * 3) / 12), 0.22, { type: 'triangle', delay: i * 0.05 })),
    wave: () => { for (let i = 0; i < 3; i++) { tone(620, 0.26, { type: 'sawtooth', vol: 0.09, delay: i * 0.55 }); tone(440, 0.26, { type: 'sawtooth', vol: 0.09, delay: i * 0.55 + 0.27 }); } },
    blast: () => tone(220, 0.3, { type: 'sawtooth', to: 40 }),
    blockBreak: () => tone(300, 0.14, { type: 'square', vol: 0.05, to: 90 }),
    foeHit: () => tone(190, 0.09, { type: 'triangle', vol: 0.045, to: 80 }),
    baseHit: () => tone(110, 0.4, { type: 'square', vol: 0.12, to: 50 }),
    lastStand: () => { tone(90, 0.7, { type: 'sawtooth', to: 700 }); tone(700, 0.6, { type: 'triangle', delay: 0.6, to: 900 }); },
    freeze: () => tone(1400, 0.5, { to: 500 }),
    won: () => [0, 4, 7, 12].forEach((n, i) => tone(392 * 2 ** (n / 12), 0.35, { type: 'triangle', delay: i * 0.13 })),
    lost: () => [0, -3, -7].forEach((n, i) => tone(262 * 2 ** (n / 12), 0.4, { type: 'triangle', delay: i * 0.2 })),
  };

  return {
    unlock() {
      try {
        ac = ac || new (window.AudioContext || window.webkitAudioContext)();
        ac.resume();
      } catch { /* 没有声音也能玩 */ }
    },
    setMuted(v) { muted = v; },
    consume(events) {
      const seen = new Set(); // 同一帧同一种声音只响一次
      for (const e of events) {
        if (!play[e.type] || seen.has(e.type)) continue;
        seen.add(e.type);
        play[e.type](e);
      }
    },
  };
})();
