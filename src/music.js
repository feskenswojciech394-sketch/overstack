/* 背景音乐：全部用 WebAudio 实时合成，没有音频文件。
 *
 * 全曲只有一个主题动机：A–E–B 两次五度往上跳，落在 C，节奏是 3+3+2。
 * 主界面完整唱出来，准备阶段只露片段，战斗里缩短成短句，最后一波全力奏出，
 * 巢主在场时被它的低吼（A 和降 B 来回碾）压住，只冒得出半句，
 * 胜利时最后一个音改成升 C（转为大调），失败时没能升上去，往下掉到降 B。
 *
 * 结构：SECTIONS 是写好的段落（和弦 + 旋律 + 副旋律），FORMS 决定每个场景怎么排段落和配器。
 * 改曲子只动这两处和 BASS / ARPS / DRUMS；音量平衡在 MIX。 */
var Music = (() => {
  // ───────────── 乐谱 ─────────────

  // 和弦：低音音名 + 铺底的四个音（相邻和弦之间尽量少动）
  const CHORDS = {
    Am: ['A', 'A3 C4 E4 B4'], F: ['F', 'A3 C4 F4 G4'], C: ['C', 'G3 C4 E4 G4'], G: ['G', 'G3 B3 D4 A4'],
    Dm: ['D', 'A3 C4 D4 F4'], Em: ['E', 'G3 B3 D4 E4'], Es: ['E', 'A3 B3 E4 B4'], E: ['E', 'G#3 B3 E4 B4'],
    Bb: ['Bb', 'Bb3 D4 F4 A4'], Gm: ['G', 'Bb3 D4 F4 G4'], Am7: ['A', 'A3 C4 E4 G4'], Bbt: ['Bb', 'Bb3 D4 F4 Bb4'], Adim: ['A', 'A3 C4 Eb4 A4'], A7: ['A', 'A3 C#4 E4 G4'],
    'D/F#': ['F#', 'A3 D4 F#4 A4'], 'C/E': ['E', 'G3 C4 E4 G4'], A: ['A', 'A3 C#4 E4 B4'], D: ['A', 'A3 D4 F#4 A4'],
    A5: ['A', 'A3 E4 A4 E5'],
  };

  // 每小节一个和弦；旋律写成 音名:长度，单位是十六分音符，. 是休止，| 是小节线
  const SECTIONS = {
    intro: { chords: 'Am Am', lead: '.:16|.:16' },
    // 主题前句和后句
    T1: {
      chords: 'Am F C G Am F Dm Em',
      lead: 'A4:6 E5:6 B5:4|C6:8 B5:4 G5:4|E5:10 D5:2 E5:4|D5:12 B4:4|A4:6 E5:6 B5:4|C6:8 D6:4 E6:4|D6:6 C6:6 A5:4|B5:14 .:2',
      low: 'C4:8 E4:8|C4:8 A3:8|G3:8 C4:8|B3:8 D4:8|E4:8 C4:8|A3:8 C4:8|F4:8 D4:8|E4:8 B3:8',
    },
    T2: {
      chords: 'F G Am Em F Dm Bbt E',
      lead: 'A5:6 G5:2 A5:4 C6:4|B5:10 A5:2 G5:4|A5:6 G5:6 E5:4|G5:12 B4:4|A4:6 E5:6 C6:4|D6:8 C6:4 A5:4|Bb5:8 F5:4 D5:4|E5:14 .:2',
      low: 'C4:8 A3:8|B3:8 D4:8|C4:8 E4:8|B3:8 G3:8|A3:8 C4:8|F4:8 D4:8|D4:8 F4:8|E4:8 G#3:8',
    },
    // 主界面的间奏：稀疏的信号声
    J: {
      chords: 'F C Dm Am Bb F Es E',
      lead: 'C6:6 G5:6 A5:4|G5:14 .:2|A5:6 F5:6 E5:4|E5:14 .:2|D5:6 A5:6 F5:4|G5:8 C5:8|B4:6 E5:6 A5:4|G#5:14 .:2',
    },
    // 准备阶段
    P1: {
      chords: 'Am Am F F Dm Dm Em Em',
      lead: 'A4:6 E5:6 B4:4|C5:12 .:4|.:16|.:8 G4:4 A4:4|D4:6 A4:6 E5:4|F5:12 .:4|.:16|.:8 B4:4 G4:4',
    },
    P3: { chords: 'Dm Bb Es E', lead: 'F5:12 E5:4|D5:16|E5:16|G#5:12 B5:4', low: 'D4:16|F4:16|E4:16|E4:16' },
    // 战斗：动机压成 3+3+2 个十六分音符，一问一答
    A: {
      chords: 'Am7 Am F F Dm Dm Em E',
      lead: 'A4:3 E5:3 B5:2 C6:6 .:2|.:8 B5:3 G5:3 E5:2|C5:3 F5:3 C6:2 A5:6 .:2|.:8 G5:3 F5:3 C5:2|D5:3 A5:3 E6:2 F6:6 .:2|.:8 E6:3 C6:3 A5:2|B5:3 G5:3 E5:2 D5:3 E5:3 G5:2|B5:6 G#5:6 E5:4',
      low: 'A3:16|E4:16|C4:16|A3:16|D4:16|A3:16|E4:16|E4:8 G#3:8',
    },
    A2: {
      chords: 'Am7 Am Bb Bb Dm Dm Es E',
      lead: 'C5:12 B4:4|A4:14 .:2|D5:12 F5:4|A5:14 .:2|F5:12 E5:4|D5:14 .:2|E5:8 A5:8|G#5:8 B5:6 .:2',
      low: 'E4:8 C4:8|A3:16|F4:8 D4:8|Bb3:16|A3:8 D4:8|F4:16|E4:16|E4:8 B3:8',
    },
    B: {
      chords: 'F G Am Am F G Em E',
      lead: 'A5:4 G5:2 A5:6 C6:4|B5:6 A5:2 G5:8|A5:4 G5:2 E5:10|.:4 E5:4 A5:4 B5:4|C6:4 A5:2 C6:6 F6:4|D6:6 B5:2 G5:8|G5:4 A5:4 B5:8|B5:6 D6:2 G#5:6 .:2',
      low: 'C4:8 F4:8|D4:8 B3:8|C4:16|E4:16|A3:8 C4:8|B3:8 D4:8|E4:16|E4:8 G#3:8',
    },
    // 抽空的半速段，降 B 和弦带来异星的不安
    C: {
      chords: 'Am Bb Am7 Bbt Dm Bb F E',
      lead: 'E5:16|D5:8 F5:8|E5:6 C5:6 A4:4|Bb4:8 D5:8|F5:16|A5:10 F5:6|C6:8 A5:8|G#5:14 .:2',
      low: '.:16|.:16|A3:16|D4:16|F4:16|D4:16|C4:16|B3:16',
    },
    // 机器段：D 小调，旋律和低音咬同一个节奏
    M: {
      chords: 'Dm Dm Bbt Bbt Gm Gm A7 A7',
      lead: 'D5:3 D5:3 F5:2 A5:3 G5:3 F5:2|D5:3 D5:3 E5:2 F5:8|D5:3 D5:3 F5:2 Bb5:3 A5:3 F5:2|D5:3 D5:3 C5:2 Bb4:8|G5:3 G5:3 A5:2 Bb5:3 A5:3 G5:2|D5:3 D5:3 F5:2 G5:8|E5:3 E5:3 G5:2 A5:3 G5:3 E5:2|C#5:6 E5:6 A5:4',
      low: 'F4:16|D4:16|D4:16|F4:16|G4:16|D4:16|E4:16|E4:16',
    },
    // 最后一波：和弦一级一级往上爬
    X: {
      chords: 'Am Bb C Dm Em F G E',
      lead: 'E5:16|F5:16|G5:16|A5:16|B5:16|C6:16|D6:16|E6:12 D6:4',
      low: 'A3:6 E4:6 C4:4|Bb3:6 F4:6 D4:4|C4:6 G4:6 E4:4|D4:6 A4:6 F4:4|E4:6 B4:6 G4:4|F4:6 C5:6 A4:4|G4:6 D5:6 B4:4|G#4:6 E5:6 B4:4',
    },
    // 巢主：低音 A 和降 B 来回碾，主题冒头半句又被按回去
    K: {
      chords: 'Am7 Am7 Bbt Adim Am7 Am Bbt E',
      lead: 'A4:3 A4:3 Bb4:2 A4:6 .:2|.:8 A4:3 C5:3 Bb4:2|Bb4:3 Bb4:3 D5:2 F5:6 .:2|Eb5:6 D5:2 C5:4 A4:4|A4:3 E5:3 B5:2 C6:6 .:2|.:8 B5:3 G5:3 E5:2|F5:6 D5:6 Bb4:4|G#4:6 B4:6 E5:4',
      low: 'A3:16|A3:8 C4:8|Bb3:16|A3:8 Eb4:8|A3:16|E4:16|D4:16|B3:8 G#3:8',
    },
    // 它蓄力时的喘息段：只剩心跳似的重击，和弦半音往上顶
    K2: {
      chords: 'Am Bbt Am Bbt Dm Bbt Es E',
      lead: '.:16|Bb4:12 A4:4|.:16|Bb4:8 F5:8|F5:12 E5:4|D5:12 F5:4|E5:16|G#5:12 B5:4',
      low: 'A3:16|Bb3:16|C4:16|D4:16|F4:16|D4:16|E4:16|E4:16',
    },
    won: {
      chords: 'G D/F# F C/E Dm E A A',
      lead: 'G4:6 D5:6 A5:4|A5:8 F#5:4 D5:4|A4:6 E5:6 C6:4|G5:12 E5:4|F5:6 A5:6 D6:4|B5:8 G#5:4 E5:4|A4:6 E5:6 B5:4|C#6:16',
      low: 'B3:8 D4:8|D4:16|C4:8 A3:8|G3:8 C4:8|D4:8 F4:8|E4:16|A3:16|E4:16',
    },
    wonRest: { chords: 'A A D D', lead: '.:16|E5:6 B5:10|.:16|D5:6 A5:10' },
    lost: { chords: 'Am Bbt Dm Bbt A5 A5', lead: 'A4:6 E5:6 B5:4|Bb5:8 F5:8|F5:10 E5:2 D5:4|D5:8 Bb4:8|A4:16|.:16' },
    lostRest: { chords: 'A5 A5 A5 A5', lead: '.:16|A4:6 E5:10|.:16|.:16' },
  };

  // 低音节奏：R 根音，8 高八度，5 五度；小写表示只在战况紧张时出现
  const BASS = {
    long: 'R...............',
    heart: 'R.....R...R.....',
    pulse: 'R..R..R.R..R..5.',
    tick: 'R.r.R.r.R.r.R.8.',
    drive: 'R.rR.rR.R.rR.r85',
    gallop: 'R.RRr.R8R.RRr.58',
    machine: 'R..R..R.R..8..5.',
    sixteen: 'RrRRRrR8RrRRRr58',
  };

  // 琶音：数字是和弦音由低到高的序号（0~7，跨两个八度）
  const ARPS = {
    drops: '0...4.......2...',
    eighth: '0.2.4.3.5.3.4.2.',
    three: '0.24.02.4.02.45.',
    roll: '0243524302435464',
    cross: '0240240240245754',
    wide: '0425163504251746',
    climb: '0123123423453456',
  };

  // 鼓：[音色, 十六步力度, 战况门槛]；门槛之上才逐渐出现
  const DRUMS = {
    none: [],
    heart: [['kick', '6.....3.........', 0]],
    clock: [['tick', '6...3...4...3...', 0], ['hat', '..2...2...2...2.', 0.2], ['kick', '7.....4.........', 0]],
    clock2: [['tick', '6...3...4...3..3', 0], ['hat', '3.2.3.2.3.2.3.2.', 0], ['kick', '8.....5...6.....', 0], ['clap', '............5...', 0], ['hat', '.2.2.2.2.2.2.2.2', 0.4]],
    alarm: [['tick', '6.3.4.3.6.3.4.3.', 0], ['hat', '3232323232323232', 0], ['kick', '8...6...8...6...', 0], ['clap', '....4.......5...', 0], ['snare', '..........1.2.34', 0.2]],
    main: [
      ['kick', '9.....8...7.....', 0], ['snare', '....8.......8...', 0], ['hat', '5.3.5.3.5.3.5.3.', 0],
      ['hat', '.2.2.2.2.2.2.2.3', 0.3], ['snare', '.......2.2.....3', 0.45], ['ohat', '..5...5...5...5.', 0.6],
      ['kick', '...3....7..4..5.', 0.7], ['tom', '..............54', 0.75],
    ],
    broken: [
      ['kick', '9..7..8....7..4.', 0], ['snare', '....8..3....8...', 0], ['hat', '4.4.3.4.4.4.3.4.', 0], ['metal', '......4.......3.', 0],
      ['hat', '.3.2.3.2.3.2.3.2', 0.3], ['ohat', '..........5.....', 0.5], ['kick', '........6.....6.', 0.65], ['tom', '..........4..5.6', 0.8],
    ],
    four: [
      ['kick', '9...8...9...8...', 0], ['clap', '....7.......7...', 0], ['ohat', '..4...4...4...4.', 0],
      ['hat', '3.3.3.3.3.3.3.3.', 0.2], ['snare', '....5..2.2..5..3', 0.4], ['hat', '.2.3.2.3.2.3.2.3', 0.5], ['tom', '......4..4....65', 0.7],
    ],
    half: [['kick', '9.........5.....', 0], ['clap', '........7.......', 0], ['metal', '...3........2...', 0], ['hat', '..2...2...2...2.', 0.25], ['tom', '......4...4...43', 0.6]],
    storm: [
      ['kick', '9..8..8.9..8..6.', 0], ['snare', '....9.......9..3', 0], ['hat', '5353535353535353', 0], ['tom', '......6.......65', 0.1],
      ['ohat', '..5...5...5...5.', 0.3], ['snare', '..2....3.3....5.', 0.45], ['kick', '....7.......7...', 0.6], ['metal', '...4..4...4..4..', 0.7],
    ],
    siege: [
      ['kick', '9...9...9...9.7.', 0], ['tom', '6.4.6.4.6.4.6.65', 0], ['snare', '........9.......', 0], ['metal', '6.....5...6.....', 0], ['hat', '4.4.4.4.4.4.4.4.', 0],
      ['snare', '..2...3...2..345', 0.3], ['ohat', '..5...5...5...5.', 0.4], ['kick', '..5...5...5...6.', 0.55], ['hat', '.3.3.3.3.3.3.3.3', 0.6],
    ],
    // 段落最后一小节的过门
    fill1: [['kick', '9.....8.........', 0], ['snare', '....8...4.456.78', 0], ['hat', '5.3.5.3.........', 0]],
    fill2: [['kick', '9..7..8.9.......', 0], ['tom', '........8.87.765', 0], ['snare', '....8.......5.67', 0], ['hat', '4.3.4.3.4.3.....', 0]],
    fill3: [['kick', '9...8...9.......', 0], ['clap', '....7.....7..7.7', 0], ['metal', '........5..5..5.', 0], ['ohat', '..4...4.........', 0]],
    roll: [['kick', '7...7...7...7...', 0], ['snare', '3.3.3.4.44455678', 0]],
  };

  // 一段的配器：[段落, 选项]。lead/bass/arp/drums 写用哪种，low 是副旋律，pad 铺底力度，up 是整体移调的半音数
  const s = (sec, o) => ({ sec, pad: 1, lead: '', bass: '', arp: '', drums: 'none', low: 0, up: 0, ...o });

  const FORMS = {
    title: {
      bpm: 80, gap: 0,
      form: (pass) => [
        ...(pass ? [] : [s('intro', { arp: 'drops', bass: 'long' })]),
        s('T1', { lead: 'glass', bass: 'long', arp: 'drops' }),
        s('T2', { lead: 'glass', bass: 'heart', arp: 'eighth', low: 0.6, drums: 'heart' }),
        s('J', { lead: 'bell', bass: 'long', arp: 'drops' }),
        s('T1', { lead: 'saw', bass: 'heart', arp: 'eighth', low: 1, drums: 'heart' }),
        s('T2', { lead: 'saw', bass: 'heart', arp: 'three', low: 1, drums: 'heart' }),
        s('J', { lead: 'bell', bass: 'long', arp: pass % 2 ? 'eighth' : 'drops', low: 0.5 }),
      ],
    },
    prep: {
      bpm: 100,
      form: (pass) => [
        s('P1', { lead: 'pluck', bass: 'pulse', arp: pass % 2 ? 'three' : 'eighth', drums: 'clock' }),
        s('T1', { lead: 'soft', oct: -1, bass: 'pulse', arp: 'three', drums: 'clock2', low: pass % 2 ? 0.7 : 0, crash: 0.4 }),
        s('P3', { lead: 'soft', bass: 'tick', arp: 'climb', drums: 'alarm', low: 0.8, rise: 2 }),
      ],
    },
    battle: {
      bpm: 120,
      // 四轮的段落顺序、鼓、琶音、音色都不同，一轮 64 小节约两分钟
      form: (pass) => {
        const v = pass % 4;
        const at = (list, i) => list[(i + v) % list.length];
        const lib = {
          A: s('A', { lead: at(['saw', 'square', 'pluck'], 0), bass: at(['drive', 'machine', 'gallop'], 0), arp: at(['three', 'cross', 'roll'], 0), drums: at(['main', 'broken'], 0), low: 0.5 }),
          A2: s('A2', { lead: at(['soft', 'glass'], 0), bass: at(['drive', 'gallop'], 0), arp: at(['roll', 'wide', 'climb'], 0), drums: at(['main', 'four', 'broken'], 0), low: 1 }),
          B: s('B', { lead: at(['saw', 'square'], 1), bass: at(['gallop', 'drive', 'pulse'], 0), arp: at(['wide', 'three', 'cross'], 0), drums: at(['broken', 'main', 'four'], 0), low: 0.7 }),
          C: s('C', { lead: at(['bell', 'glass'], 0), bass: 'heart', arp: at(['eighth', 'three'], 0), drums: 'half', low: 0.9, rise: 2, fill: 'roll', pad: 1.2 }),
          M: s('M', { lead: at(['square', 'pluck', 'saw'], 0), bass: 'machine', arp: at(['cross', 'climb', 'wide'], 0), drums: at(['four', 'broken', 'main'], 0), low: 0.6 }),
          T1: s('T1', { lead: 'saw', bass: at(['drive', 'gallop'], 0), arp: at(['roll', 'cross'], 0), drums: at(['main', 'four'], 0), low: 1 }),
          T2: s('T2', { lead: 'saw', bass: at(['gallop', 'drive'], 0), arp: at(['climb', 'wide', 'roll'], 0), drums: at(['main', 'broken', 'four'], 0), low: 1, rise: 1 }),
        };
        const order = ['A A2 B C T1 T2 M B', 'M A C T1 B A2 T2 A', 'B T1 A2 M C A T1 T2', 'A M B A2 C T2 M T1'][v].split(' ');
        const fills = ['fill1', 'fill2', 'fill3'];
        // 后半轮有一次整体上移两个半音，听久了也有新鲜感
        const again = { arp: at(['wide', 'climb', 'three', 'roll'], 1), drums: at(['four', 'main', 'broken'], 1), bass: 'pulse' }; // 同一轮里第二次出现时换配器
        return order.map((k, i) => ({ fill: fills[(i + v) % 3], ...lib[k], ...(order.indexOf(k) < i ? again : null), crash: 0.6, up: v % 2 && i >= 4 && i < 6 ? 2 : 0 }));
      },
    },
    final: {
      bpm: 132,
      form: (pass) => {
        const v = pass % 2;
        return [
          s('T1', { lead: 'hero', bass: 'gallop', arp: v ? 'wide' : 'roll', drums: 'storm', low: 1, crash: 1, fill: 'fill2' }),
          s('T2', { lead: 'hero', bass: 'sixteen', arp: 'climb', drums: 'storm', low: 1, crash: 0.7, fill: 'fill1' }),
          s('X', { lead: 'soft', bass: 'sixteen', arp: 'climb', drums: 'four', low: 1, crash: 0.7, rise: 2, fill: 'roll', pad: 1.2 }),
          s('A', { lead: v ? 'square' : 'saw', bass: 'gallop', arp: 'cross', drums: 'storm', low: 0.8, crash: 0.8, fill: 'fill3' }),
          s('T1', { lead: 'hero', bass: 'sixteen', arp: 'wide', drums: 'storm', low: 1, crash: 1, up: 2, fill: 'fill1' }),
          s('T2', { lead: 'hero', bass: 'gallop', arp: 'roll', drums: 'storm', low: 1, crash: 0.7, up: 2, fill: 'fill2' }),
          s(v ? 'M' : 'C', { lead: v ? 'square' : 'bell', bass: v ? 'machine' : 'heart', arp: 'cross', drums: v ? 'broken' : 'half', low: 1, crash: 0.8, rise: 2, fill: 'roll' }),
        ];
      },
    },
    // 和 final 同速，换过去拍子不断
    boss: {
      bpm: 132,
      form: (pass) => [
        s('K', { lead: 'square', oct: -1, bass: 'sixteen', arp: 'cross', drums: 'siege', low: 1, crash: 1, fill: 'fill2', pad: 1.2 }),
        s('K', { lead: 'hero', bass: 'sixteen', arp: 'roll', drums: 'storm', low: 1, crash: 0.8, fill: 'fill3' }),
        s('K2', { lead: 'soft', bass: 'heart', arp: 'three', drums: 'half', low: 1, crash: 0.8, rise: 2, fill: 'roll', pad: 1.3 }),
        s('K', { lead: 'hero', bass: 'gallop', arp: 'wide', drums: 'siege', low: 1, crash: 1, up: 1, fill: 'fill1' }),
        s(pass % 2 ? 'M' : 'X', { lead: 'square', bass: 'sixteen', arp: 'climb', drums: 'storm', low: 1, crash: 0.8, rise: 2, fill: 'roll' }),
      ],
    },
    won: {
      bpm: 88,
      form: (pass) => (pass
        ? [s('wonRest', { lead: 'bell', bass: 'long', arp: 'drops', pad: 0.7, thin: 0.5 })]
        : [s('won', { lead: 'saw', bass: 'heart', arp: 'eighth', low: 1, drums: 'heart', crash: 0.6 })]),
    },
    lost: {
      bpm: 66,
      form: (pass) => (pass
        ? [s('lostRest', { lead: 'bell', bass: 'long', pad: 0.6, thin: 0.4 })]
        : [s('lost', { lead: 'glass', bass: 'long', pad: 1, drums: 'none', crash: 0.8 })]),
    },
  };

  // 各声部音量；cut 是滤波器在战况 0 和 1 时的频率
  const MIX = {
    title: { gain: 1, pad: 0.062, bass: 0.17, arp: 0.2, lead: 0.12, low: 0.11, drum: 0.3, echo: 0.42, room: 0.55, cut: [1000, 1000], sway: 0.5 },
    prep: { gain: 1, pad: 0.05, bass: 0.21, arp: 0.24, lead: 0.12, low: 0.08, drum: 0.3, echo: 0.3, room: 0.32, cut: [800, 1800] },
    battle: { gain: 1, pad: 0.045, bass: 0.24, arp: 0.24, lead: 0.11, low: 0.075, drum: 0.36, echo: 0.24, room: 0.22, cut: [900, 2600] },
    final: { gain: 0.93, pad: 0.045, bass: 0.21, arp: 0.2, lead: 0.13, low: 0.085, drum: 0.33, echo: 0.22, room: 0.25, cut: [1300, 3000] },
    boss: { gain: 0.9, pad: 0.055, bass: 0.23, arp: 0.18, lead: 0.12, low: 0.1, drum: 0.33, echo: 0.2, room: 0.28, cut: [1100, 2700] },
    won: { gain: 1, pad: 0.065, bass: 0.18, arp: 0.22, lead: 0.13, low: 0.1, drum: 0.3, echo: 0.36, room: 0.5, cut: [1500, 1500] },
    lost: { gain: 1, pad: 0.06, bass: 0.16, arp: 0.2, lead: 0.12, low: 0.05, drum: 0.3, echo: 0.42, room: 0.6, cut: [700, 700], sway: 0.3 },
  };

  // 旋律音色。waves：[波形, 频率倍数, 音分偏移, 音量]
  const VOICES = {
    glass: { waves: [['sine', 1, 0, 0.56], ['triangle', 1, 5, 0.25]], fm: [2, 0.9], a: 0.03, d: 0.6, s: 0.55, r: 0.7 },
    bell: { waves: [['sine', 1, 0, 0.9]], fm: [3.01, 1.3], a: 0.004, d: 0.45, s: 0.12, r: 0.9 },
    pluck: { waves: [['sawtooth', 1, -4, 0.4], ['square', 1, 5, 0.25]], a: 0.004, d: 0.12, s: 0.12, r: 0.12 },
    spark: { waves: [['sawtooth', 1, 0, 0.6]], a: 0.003, d: 0.08, s: 0.1, r: 0.1 },
    soft: { waves: [['triangle', 1, -4, 0.7], ['sawtooth', 1, 5, 0.2]], a: 0.06, d: 0.4, s: 0.75, r: 0.3 },
    saw: { waves: [['sawtooth', 1, -7, 0.5], ['sawtooth', 1, 7, 0.5], ['sine', 1, 0, 0.4]], a: 0.015, d: 0.3, s: 0.65, r: 0.2, glide: 0.04 },
    square: { waves: [['square', 1, -5, 0.3], ['square', 1, 6, 0.26], ['sine', 1, 0, 0.3]], a: 0.008, d: 0.18, s: 0.5, r: 0.14 },
    hero: { waves: [['sawtooth', 1, -9, 0.36], ['sawtooth', 1, 8, 0.36], ['square', 0.5, 0, 0.26]], a: 0.012, d: 0.35, s: 0.75, r: 0.2, glide: 0.045 },
    low: { waves: [['sawtooth', 1, -4, 0.45], ['triangle', 1, 4, 0.6]], a: 0.09, d: 0.5, s: 0.8, r: 0.22 },
  };

  // ───────────── 乐谱解析 ─────────────

  const PITCH = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const pc = (n) => (PITCH[n[0]] + (n[1] === '#' ? 1 : n[1] === 'b' ? 11 : 0)) % 12;
  const midi = (n) => pc(n) + 12 * (Number(n.slice(-1)) + 1);
  const hz = (m) => 440 * 2 ** ((m - 69) / 12);

  /** 旋律文字 → 起始步 → { m, len, from }，from 是紧接着的前一个音，用来滑音 */
  function parseLine(text) {
    const out = {};
    let step = 0, prev = null;
    for (const tok of text.split(/[|\s]+/)) {
      const [name, len] = tok.split(':');
      if (name === '.') prev = null;
      else { out[step] = { m: midi(name), len: Number(len), from: prev }; prev = midi(name); }
      step += Number(len);
    }
    return out;
  }

  const chords = {};
  for (const [k, [root, notes]] of Object.entries(CHORDS)) {
    const v = notes.split(' ').map(midi);
    chords[k] = { root: pc(root), pad: v, arp: [...v, ...v.map((m) => m + 12)] };
  }
  const sections = {};
  for (const [k, x] of Object.entries(SECTIONS)) {
    sections[k] = { chords: x.chords.split(' '), lead: parseLine(x.lead), low: x.low ? parseLine(x.low) : {} };
  }

  // ───────────── 音频节点 ─────────────

  const AHEAD = 0.45;  // 提前排多少秒的音，主线程卡住时靠它撑
  const TICK = 60;     // 毫秒
  const MAX_VOICES = 62; // 含已排未响的；超过就省掉战况附加的声部

  let ac = null, out = null, bus = null, duckGain = null, hush = null, level = null, room = null;
  let recipes = null;  // 鼓声的做法
  let kit = {};        // 算好的鼓声
  let vibrato = null;
  let volume = 1, paused = false, timer = 0, stopAt = 0;
  let want = null;     // 外部要的场景
  let cur = null;      // 正在播的场景
  let pending = null;  // { name, at }
  let old = [];        // 正在淡出的场景
  let nextT = 0;
  let heat = 0, heatGoal = 0, heatAt = 0;
  let voices = 0;
  let battlePos = 0;   // 战斗曲跨波次接着往下走，不每波从头来
  const debug = { log: null, solo: null }; // 只给离线检查用

  const ramp = (x, a, b) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };

  function gainNode(v, to) {
    const g = ac.createGain();
    g.gain.value = v;
    if (to) g.connect(to);
    return g;
  }
  function lowpass(f, q, to) {
    const n = ac.createBiquadFilter();
    n.type = 'lowpass';
    n.frequency.value = f;
    n.Q.value = q;
    n.connect(to);
    return n;
  }
  function panner(p, to) {
    if (!ac.createStereoPanner) return gainNode(1, to);
    const n = ac.createStereoPanner();
    n.pan.value = p;
    n.connect(to);
    return n;
  }

  /** 逐采样写一段声音，fn(时间, 噪声) → 振幅 */
  function render(seconds, fn, channels = 1) {
    const sr = ac.sampleRate, len = Math.floor(seconds * sr);
    const buf = ac.createBuffer(channels, len, sr);
    for (let c = 0; c < channels; c++) {
      const d = buf.getChannelData(c);
      let seed = 12345 + c * 777;
      for (let i = 0; i < len; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
        d[i] = fn(i / sr, seed / 2147483648);
      }
      const tail = Math.min(len, Math.floor(sr * 0.008)); // 收尾淡出，避免爆音
      for (let i = 0; i < tail; i++) d[len - 1 - i] *= i / tail;
    }
    return buf;
  }

  /** 每种鼓声的做法；第一次用到或空闲时才算，不让第一次点击卡住 */
  function buildKit() {
    const TAU = Math.PI * 2, { exp, sin, tanh, min, sign } = Math;
    const sr = ac.sampleRate;
    // 一阶低通，每种声音各用一份状态
    const lp = (f) => { let y = 0; const k = 1 - exp(-TAU * f / sr); return (x, f2) => (y += (x - y) * (f2 ? 1 - exp(-TAU * f2 / sr) : k)); };
    const hp = (f) => { const l = lp(f); return (x) => x - l(x); };
    // 音高从 a 滑到 b 的正弦
    const sweep = (t, a, b, k) => sin(TAU * (b * t + (a - b) * (1 - exp(-t * k)) / k));
    const metal = (t, base) => sign(sin(TAU * base * t)) + sign(sin(TAU * base * 1.34 * t)) + sign(sin(TAU * base * 1.79 * t)) + sign(sin(TAU * base * 2.53 * t));
    const h1 = hp(7000), h2 = hp(7000), h3 = hp(6000), h4 = hp(6000);
    const s1 = lp(6500), s2 = hp(900), c1 = lp(4200), c2 = hp(900), k1 = lp(3000), m1 = lp(5000), i1 = lp(400), i2 = lp(3000), r1 = lp(500), r2 = hp(250), t1 = lp(1200);
    return {
      // 失真加了奇次泛音，小喇叭上也听得出鼓点
      kick: () => render(0.38, (t, n) => tanh(2.1 * sweep(t, 190, 47, 32) * exp(-t * 9)) * 0.85 + k1(n) * exp(-t * 220) * 0.5),
      snare: () => render(0.32, (t, n) => 0.75 * s2(s1(n)) * (exp(-t * 17) + 0.25 * exp(-t * 7)) + tanh(1.4 * sweep(t, 330, 178, 40)) * exp(-t * 22) * 0.5),
      clap: () => render(0.4, (t, n) => c2(c1(n)) * (t < 0.03 ? exp(-(t % 0.011) * 260) : exp(-(t - 0.03) * 14)) * 1.1),
      hat: () => render(0.07, (t, n) => h2(h1(metal(t, 410) * 0.2 + n * 0.7)) * exp(-t * 70)),
      ohat: () => render(0.26, (t, n) => h4(h3(metal(t, 410) * 0.2 + n * 0.6)) * exp(-t * 15) * min(1, t * 400)),
      // 准备阶段的钟摆声，两个不成整数比的高音
      tick: () => render(0.09, (t) => (sin(TAU * 1318 * t) * 0.6 + sin(TAU * 2093 * t) * 0.25) * exp(-t * 60) * min(1, t * 1500)),
      tom: () => render(0.42, (t, n) => tanh(1.6 * sweep(t, 210, 98, 18) * exp(-t * 8)) * 0.8 + t1(n) * exp(-t * 40) * 0.5),
      metal: () => render(0.5, (t) => m1(sin(TAU * 220 * t + 3.2 * exp(-t * 9) * sin(TAU * 311 * t)) * 0.6 + sin(TAU * 587 * t) * 0.2) * exp(-t * 10)),
      crash: () => render(2.4, (t, n) => tanh(1.8 * sweep(t, 95, 36, 6) * exp(-t * 3.2)) * 0.6 + i2(n) * exp(-t * 2.6) * 0.5 + i1(n) * exp(-t * 1.8) * 0.7),
      rise: () => render(2, (t, n) => r2(r1(n, 300 + 2600 * (t / 2) ** 2)) * (t / 2) ** 2 * min(1, (2 - t) * 60)),
    };
  }

  /** 1.7 秒的混响脉冲，两声道不相关，高频衰减更快 */
  function roomImpulse() {
    let y = 0;
    return render(1.7, (t, n) => {
      const k = 0.55 * Math.exp(-t * 2.2) + 0.03;
      y += (n - y) * k;
      return y * Math.exp(-t * 3.6) * Math.min(1, t * 90);
    }, 2);
  }

  /** 每个场景一套自己的声部通道，切换时整套交叉淡化 */
  function makeRig(name, t) {
    const mix = MIX[name];
    const rig = { name, mix, spec: FORMS[name], nodes: [], lfos: [], step: 0, index: 0, pass: 0, padDue: true, chord: '', shift: 0 };
    const keep = (n) => { rig.nodes.push(n); return n; };
    rig.dry = keep(gainNode(0, bus));
    rig.wet = keep(gainNode(0, room));
    for (const g of [rig.dry, rig.wet]) {
      g.gain.setValueAtTime(0, t - 0.005);
      g.gain.linearRampToValueAtTime(mix.gain, t);
    }
    rig.pump = keep(gainNode(1, rig.dry)); // 底鼓响时把铺底、低音、琶音压一下
    const send = keep(gainNode(mix.room, rig.wet));

    // 左右交替的附点八分回声
    const beat = 60 / rig.spec.bpm;
    const dL = keep(ac.createDelay(1.5)), dR = keep(ac.createDelay(1.5));
    dL.delayTime.value = dR.delayTime.value = beat * 0.75;
    const dull = keep(lowpass(2200, 0.3, dL));
    dL.connect(keep(panner(-0.7, rig.dry)));
    dR.connect(keep(panner(0.7, rig.dry)));
    dL.connect(dR);
    dR.connect(keep(gainNode(0.4, dull)));
    const echo = keep(gainNode(mix.echo, dull));

    const channel = (key, { cut = 0, q = 0.7, wet = 0, ech = 0, pumped = false }) => {
      const g = keep(gainNode(debug.solo && !debug.solo.includes(key) ? 0 : mix[key], pumped ? rig.pump : rig.dry));
      if (wet) g.connect(keep(gainNode(wet, send)));
      if (ech) g.connect(keep(gainNode(ech, echo)));
      return cut ? keep(lowpass(cut, q, g)) : g;
    };
    const cut = mix.cut[0];
    rig.pad = channel('pad', { cut, wet: 0.9, pumped: true });
    const merge = keep(ac.createChannelMerger(2));
    merge.connect(rig.pad);
    rig.padL = keep(gainNode(1)); rig.padL.connect(merge, 0, 0);
    rig.padR = keep(gainNode(1)); rig.padR.connect(merge, 0, 1);
    rig.bass = channel('bass', { pumped: true });
    rig.arp = channel('arp', { cut: cut * 1.4, q: 2.5, wet: 0.5, ech: 0.7, pumped: true });
    rig.arpL = keep(panner(-0.45, rig.arp));
    rig.arpR = keep(panner(0.45, rig.arp));
    rig.lead = channel('lead', { cut: cut * 2.4, wet: 0.7, ech: 0.8 });
    rig.low = channel('low', { cut: cut * 1.1, wet: 0.7 });
    rig.drum = channel('drum', { wet: 0.16 });
    rig.drumL = keep(panner(-0.35, rig.drum));
    rig.drumR = keep(panner(0.4, rig.drum));

    if (mix.sway) { // 铺底的明暗缓慢起伏
      const lfo = ac.createOscillator();
      lfo.frequency.value = 0.06;
      lfo.connect(keep(gainNode(cut * mix.sway, rig.pad.frequency)));
      lfo.start(t);
      rig.lfos.push(lfo);
      keep(lfo);
    }
    rig.setHeat = (x, at) => {
      const f = mix.cut[0] * (mix.cut[1] / mix.cut[0]) ** x;
      rig.pad.frequency.setTargetAtTime(f, at, 0.4);
      rig.arp.frequency.setTargetAtTime(f * 1.4, at, 0.4);
      rig.lead.frequency.setTargetAtTime(Math.min(4200, f * 2.4), at, 0.4);
      rig.low.frequency.setTargetAtTime(f * 1.1, at, 0.4);
    };
    rig.setHeat(calm(name) ? 0 : heat, t);
    return rig;
  }

  const FIGHT = new Set(['battle', 'final', 'boss']);
  const calm = (name) => name === 'title' || name === 'won' || name === 'lost';

  function fadeRig(rig, t, time) {
    for (const g of [rig.dry, rig.wet]) g.gain.setTargetAtTime(0, t, time);
    rig.deadAt = t + time * 9;
    old.push(rig);
  }

  function dropRig(rig) {
    for (const l of rig.lfos) l.stop();
    for (const n of rig.nodes) n.disconnect();
  }

  /** 音源结束后把整条音的节点断开 */
  function track(src, chain, count) {
    voices += count;
    src.onended = () => { voices -= count; for (const n of chain) n.disconnect(); };
  }

  function note(dest, voice, t, len, m, vel, from) {
    const g = ac.createGain();
    const { a, d, r } = voice;
    const hold = Math.max(len, a + 0.01);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vel, t + a);
    g.gain.setTargetAtTime(vel * voice.s, t + a, d);
    g.gain.setTargetAtTime(0, t + hold, r / 6);
    g.connect(dest);
    const f = hz(m), end = t + hold + r * 1.15;
    const chain = [g];
    let last = null;
    for (const [type, ratio, cents, amp] of voice.waves) {
      const o = ac.createOscillator();
      o.type = type;
      o.detune.value = cents;
      if (from && voice.glide) {
        o.frequency.setValueAtTime(hz(from) * ratio, t);
        o.frequency.exponentialRampToValueAtTime(f * ratio, t + voice.glide);
      } else o.frequency.setValueAtTime(f * ratio, t);
      if (len > 0.5 && voice.a > 0.005) { // 长音后半段加颤音
        o.detune.setValueCurveAtTime(vibrato.map((v) => v + cents), t + 0.12, len - 0.12);
      }
      const og = gainNode(amp, g);
      o.connect(og);
      o.start(t);
      o.stop(end);
      chain.push(o, og);
      last = o;
      if (voice.fm && ratio === 1 && type === 'sine') {
        const mod = ac.createOscillator();
        mod.frequency.value = f * voice.fm[0];
        const depth = ac.createGain();
        depth.gain.setValueAtTime(f * voice.fm[1], t);
        depth.gain.setTargetAtTime(f * voice.fm[1] * 0.12, t, 0.22);
        mod.connect(depth).connect(o.frequency);
        mod.start(t);
        mod.stop(end);
        chain.push(mod, depth);
      }
    }
    track(last, chain, voice.waves.length + (voice.fm ? 1 : 0));
  }

  function padChord(rig, t, len, notes, vel) {
    const attack = Math.min(0.7, len * 0.3), end = t + len + 0.5;
    [rig.padL, rig.padR].forEach((side, i) => {
      const g = ac.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(vel, t + attack);
      g.gain.setTargetAtTime(0, t + len - 0.05, 0.085);
      g.connect(side);
      const chain = [g];
      let last;
      notes.forEach((m, k) => {
        const o = ac.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = hz(m);
        o.detune.value = (i ? 1 : -1) * (5 + k * 1.7);
        o.connect(g);
        o.start(t);
        o.stop(end);
        chain.push(o);
        last = o;
      });
      track(last, chain, notes.length);
    });
  }

  /** 低音：锯齿波走滤波包络，再叠一层高八度，让小喇叭听得到音高 */
  function bassNote(rig, t, len, m, vel, bright) {
    const g = ac.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vel, t + 0.006);
    g.gain.setTargetAtTime(vel * 0.6, t + 0.006, 0.15);
    g.gain.setTargetAtTime(0, t + len, 0.02);
    g.connect(rig.bass);
    const f = lowpass(250, 3, g);
    f.frequency.setValueAtTime(bright, t);
    f.frequency.setTargetAtTime(Math.max(240, bright * 0.35), t, 0.09);
    const chain = [g, f];
    let last;
    for (const [type, ratio, cents, amp] of [['sawtooth', 1, 0, 0.6], ['square', 2, 6, 0.24]]) {
      const o = ac.createOscillator();
      o.type = type;
      o.frequency.value = hz(m) * ratio;
      o.detune.value = cents;
      const og = gainNode(amp, f);
      o.connect(og);
      o.start(t);
      o.stop(t + len + 0.15);
      chain.push(o, og);
      last = o;
    }
    track(last, chain, 2);
  }

  const sample = (name) => (kit[name] ??= recipes[name]());

  function hit(dest, name, t, vel, rate = 1) {
    const src = ac.createBufferSource();
    src.buffer = sample(name);
    src.playbackRate.value = rate;
    const g = gainNode(vel, dest);
    src.connect(g);
    src.start(t);
    track(src, [src, g], 1);
  }

  // ───────────── 编排 ─────────────

  /** 当前播到哪一段的哪一小节；走完一轮自动进下一轮 */
  function place(rig) {
    if (!rig.form) rig.form = rig.spec.form(rig.pass);
    let part = rig.form[rig.index];
    if (rig.step >= sections[part.sec].chords.length * 16) {
      rig.step = 0;
      rig.index++;
      if (rig.index >= rig.form.length) { rig.index = 0; rig.pass++; rig.form = rig.spec.form(rig.pass); }
      part = rig.form[rig.index];
    }
    return part;
  }

  const LEAD_ACCENT = [1, 0.8, 0.85, 0.8];

  function playStep(rig, t) {
    const part = place(rig);
    const sec = sections[part.sec];
    const { step, spec } = rig;
    const bars = sec.chords.length;
    const bar = Math.floor(step / 16), i = step % 16;
    const sixteenth = 15 / spec.bpm;
    const x = calm(rig.name) ? 0 : heat;
    const up = part.up;
    const name = sec.chords[bar];
    const chord = chords[name];
    const thin = part.thin || 1;
    const busy = voices > MAX_VOICES;
    const put = (what, m, len) => { if (debug.log) debug.log.push({ t, scene: rig.name, sec: part.sec, pass: rig.pass, bar, i, what, m: m === undefined ? null : m, len, chord: name, up }); };

    // 铺底：相同和弦连成一个长音
    if ((i === 0 && (bar === 0 || sec.chords[bar - 1] !== name)) || rig.padDue) {
      let end = bar + 1;
      while (end < bars && sec.chords[end] === name) end++;
      const len = (end * 16 - step) * sixteenth;
      padChord(rig, t, len, chord.pad.map((m) => m + up), 0.5 * part.pad * (1 + 0.15 * x));
      chord.pad.forEach((m) => put('pad', m + up, len));
      rig.padDue = false;
    }

    // 低音，根音落在 A1~G#2
    if (part.bass) {
      const pat = BASS[part.bass], c = pat[i];
      if (c !== '.') {
        const soft = c === 'r' ? ramp(x, 0.25, 0.7) : 1;
        if (soft > 0.05) {
          let gap = 1;
          while (i + gap < 16 && (pat[i + gap] === '.' || (pat[i + gap] === 'r' && ramp(x, 0.25, 0.7) <= 0.05))) gap++;
          const root = 33 + ((chord.root + up - 9 + 24) % 12);
          const m = root + (c === '8' ? 12 : c === '5' ? 7 : 0);
          const len = gap * sixteenth * (gap > 6 ? 0.96 : 0.82);
          bassNote(rig, t, len, m, (i % 8 === 0 ? 1 : 0.82) * soft * thin, 480 + 1500 * x + (i % 8 === 0 ? 220 : 0));
          put('bass', m, len);
        }
      }
    }

    // 琶音；战况紧张时叠一层高八度
    if (part.arp) {
      const c = ARPS[part.arp][i];
      if (c !== '.') {
        const m = chord.arp[Number(c)] + up;
        const vel = (i % 4 === 0 ? 0.85 : 0.6) * (0.62 + 0.38 * x) * thin;
        const voice = part.arp === 'drops' ? VOICES.bell : rig.name === 'final' || rig.name === 'boss' ? VOICES.spark : VOICES.pluck; // 最后一波和巢主声部最多，琶音省一个振荡器
        note(i % 4 < 2 ? rig.arpL : rig.arpR, voice, t, sixteenth * 0.9, m, vel);
        put('arp', m, sixteenth);
        const high = ramp(x, 0.5, 0.95);
        if (high > 0.05 && !busy && i % 2 === 0) {
          note(i % 4 < 2 ? rig.arpR : rig.arpL, VOICES.spark, t, sixteenth * 0.6, m + 12, vel * 0.8 * high);
          put('arpHigh', m + 12, sixteenth);
        }
      }
    }

    // 旋律和副旋律
    const l = part.lead && sec.lead[step];
    if (l) {
      const m = l.m + up + 12 * (part.oct || 0);
      const from = l.from ? l.from + up + 12 * (part.oct || 0) : null;
      note(rig.lead, VOICES[part.lead], t, l.len * sixteenth * 0.95, m, LEAD_ACCENT[i >> 2] * thin, from);
      put('lead', m, l.len * sixteenth);
    }
    const w = part.low && sec.low[step];
    if (w) {
      note(rig.low, VOICES.low, t, w.len * sixteenth * 0.97, w.m + up, part.low);
      put('low', w.m + up, w.len * sixteenth);
    }

    // 鼓
    const lastBar = bar === bars - 1;
    for (const [sound, pat, gate] of DRUMS[lastBar && part.fill ? part.fill : part.drums]) {
      const c = pat[i];
      if (c === '.') continue;
      const amt = gate ? ramp(x, gate - 0.12, gate + 0.18) : 1;
      if (amt < 0.05 || (busy && gate)) continue;
      const vel = (Number(c) / 9) ** 1.4 * amt;
      const quiet = { kick: 0.62, hat: 0.6, ohat: 0.42, tick: 0.6, metal: 0.42, snare: 1, clap: 1, tom: 0.7 }[sound] * (0.72 + 0.28 * x);
      hit(sound === 'hat' || sound === 'tick' ? rig.drumL : sound === 'ohat' || sound === 'metal' ? rig.drumR : rig.drum, sound, t, vel * quiet, sound === 'tom' ? 1.25 - i * 0.03 : sound === 'metal' ? (i % 8 < 4 ? 1 : 1.335) : 1);
      put(sound, undefined, vel);
      if (sound === 'kick') {
        rig.pump.gain.setTargetAtTime(1 - 0.5 * vel, t, 0.006);
        rig.pump.gain.setTargetAtTime(1, t + 0.05, 0.07);
      }
    }
    if (step === 0 && part.crash) hit(rig.drum, 'crash', t, 0.55 * part.crash);
    if (part.rise && step === (bars - part.rise) * 16) riser(rig.drum, t, part.rise * 16 * sixteenth, 0.4);

    rig.step++;
  }

  function riser(dest, t, len, vel) { hit(dest, 'rise', t, vel, 2 / len); }

  /** 从 name 场景的开头（战斗曲从上次的下一段）开始 */
  function begin(name, t) {
    if (cur) {
      if (cur.name === 'battle' && !calm(name)) battlePos = cur.pass * 8 + cur.index + 1;
      fadeRig(cur, t, FIGHT.has(name) ? 0.12 : name === 'lost' ? 0.3 : 0.5);
    }
    cur = name ? makeRig(name, t) : null;
    if (name === 'battle') {
      // 不从抽空的段落进场，刚开打就没劲了
      const form = FORMS.battle.form(battlePos >> 3);
      if (form[battlePos % 8].sec === 'C') battlePos++;
      cur.pass = battlePos >> 3;
      cur.index = battlePos % 8;
    }
    nextT = t;
  }

  function pump() {
    if (!ac) return;
    const now = ac.currentTime;
    if (stopAt) {
      if (now >= stopAt) halt();
      return;
    }
    for (const rig of old) if (now > rig.deadAt) dropRig(rig);
    old = old.filter((rig) => now <= rig.deadAt);

    const raw = Object.keys(recipes).find((k) => !kit[k]);
    if (raw) sample(raw); // 每次只备一种

    // 战况平滑，约两秒跟上
    const dt = Math.min(0.5, Math.max(0, now - heatAt));
    heatAt = now;
    heat += (heatGoal - heat) * (1 - Math.exp(-dt / 0.9));
    if (cur && !calm(cur.name) && Math.abs(heat - (cur.heatSet ?? -1)) > 0.015) { cur.heatSet = heat; cur.setHeat(heat, now); }

    if (!cur) {
      if (pending) { begin(pending.name, Math.max(now + 0.06, pending.at)); pending = null; }
      if (!cur) {
        if (!old.length) { clearInterval(timer); timer = 0; }
        return;
      }
    }
    // 落后太多（切后台、长时间卡顿）就跳过去，不补放，拍子仍在原来的格子上
    while (nextT < now + 0.01) {
      place(cur);
      cur.step++;
      cur.padDue = true;
      nextT += 15 / cur.spec.bpm;
    }
    while (nextT < now + AHEAD) {
      if (pending && nextT >= pending.at - 0.001) {
        const { name } = pending;
        pending = null;
        begin(name, nextT);
        if (!cur) return;
      }
      playStep(cur, nextT);
      nextT += 15 / cur.spec.bpm;
    }
  }

  /** 场景切换点：战斗、胜负落在下一拍，其余等下一小节（慢曲子等半小节） */
  function queue(name) {
    if (!cur) { pending = { name, at: 0 }; return; }
    if (cur.name === name) { pending = null; return; }
    const now = ac.currentTime, len = 15 / cur.spec.bpm;
    const fight = FIGHT.has(name);
    const urgent = !name || fight || name === 'won' || name === 'lost';
    const grid = urgent ? 4 : cur.spec.bpm < 90 ? 8 : 16;
    let at = nextT, step = cur.step;
    while (step % grid || at < now + (fight ? 0.7 : 0.05)) { step++; at += len; }
    pending = { name, at };
    if (fight) riser(cur.drum, now + 0.03, at - now - 0.03, 0.5);
  }

  function run() {
    if (timer || !ac || volume <= 0 || !want) return;
    timer = setInterval(pump, TICK);
    heatAt = ac.currentTime;
    queue(want);
    pump();
  }

  /** 彻底停下，不留任何节点在跑 */
  function halt() {
    clearInterval(timer);
    timer = 0;
    stopAt = 0;
    if (cur) {
      if (cur.name === 'battle') battlePos = cur.pass * 8 + cur.index + 1;
      dropRig(cur);
      cur = null;
    }
    old.forEach(dropRig);
    old = [];
    pending = null;
    level.disconnect();
  }

  return {
    /** destination 应当已经经过总静音和限幅 */
    attach(context, destination) {
      if (ac) return;
      ac = context;
      out = destination;
      level = gainNode(volume);
      if (volume > 0) level.connect(out);
      hush = lowpass(paused ? 480 : 18000, 0.5, level);
      duckGain = gainNode(paused ? 0.5 : 1, hush);
      bus = gainNode(1, duckGain);
      room = ac.createConvolver();
      room.buffer = roomImpulse();
      room.connect(bus);
      recipes = buildKit();
      vibrato = Array.from({ length: 64 }, (_, k) => Math.sin(k * 1.05) * 9 * Math.min(1, k / 40));
      run();
    },
    scene(name) {
      if (name !== null && !FORMS[name]) return;
      if (name === want) return;
      want = name;
      if (calm(name)) battlePos = 0; // 一局结束，战斗曲下次从头来
      if (!ac || volume <= 0) return;
      if (timer) { if (!stopAt) queue(name); } else run();
    },
    intensity(x) { heatGoal = Math.min(1, Math.max(0, Number(x) || 0)); },
    duck() {
      if (!ac || !timer) return;
      const g = duckGain.gain, t = ac.currentTime, base = paused ? 0.5 : 1;
      g.cancelScheduledValues(t);
      g.setTargetAtTime(base * 0.3, t, 0.05);
      g.setTargetAtTime(base, t + 0.9, 0.7);
    },
    setVolume(v) {
      v = Math.min(1, Math.max(0, Number(v) || 0));
      if (v === volume) return;
      volume = v;
      if (!ac) return;
      if (v > 0) {
        if (stopAt) halt();
        level.disconnect();
        level.connect(out);
      }
      level.gain.setTargetAtTime(v, ac.currentTime, 0.06);
      if (v > 0) run();
      else if (timer) stopAt = ac.currentTime + 0.5;
    },
    pause(flag) {
      flag = !!flag;
      if (flag === paused) return;
      paused = flag;
      if (!ac) return;
      const t = ac.currentTime;
      hush.frequency.setTargetAtTime(flag ? 480 : 18000, t, flag ? 0.12 : 0.25);
      duckGain.gain.cancelScheduledValues(t);
      duckGain.gain.setTargetAtTime(flag ? 0.5 : 1, t, 0.15);
    },
    _pump: pump,
    _debug: debug,
  };
})();
