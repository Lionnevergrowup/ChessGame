// 下棋的提示音：现场合成，很轻很短，不用下载文件。
//
// 不能影响通话：只用独立的 Web Audio 输出，不碰麦克风轨道，也不碰播放对方声音的 <audio>；
// 音量远低于人声，每次不超过半秒。iPad 会把扬声器里的声音从麦克风里消掉，对方基本听不到。
const VOLUME = 0.22;

/** 局面变化时该响哪一种；null 表示不响。a、b 是变化前后的摘要，第一次（a 为空）不响。 */
export function cue(a, b) {
  if (!a) return null;
  if (b.over && !a.over) return 'end';
  if (a.g !== b.g) return 'start';
  if (b.rev > a.rev) return 'back';
  if (b.plies > a.plies) return b.check ? 'check' : b.castle ? 'castle' : b.capture ? 'capture' : 'move';
  if (b.asked && !a.asked) return 'ask'; // 对方请求悔棋或提和
  if (b.online && !a.online) return 'start';
  return null;
}

// 每个音：[开始时间, 种类, 频率, 时长, 相对音量]。knock 是木头敲击声，tone 是柔和的铃声
const SCORES = {
  move: [[0, 'knock', 210, 0.07, 1]],
  capture: [[0, 'knock', 300, 0.05, 1], [0.055, 'knock', 170, 0.09, 1]],
  castle: [[0, 'knock', 210, 0.07, 1], [0.12, 'knock', 230, 0.07, 0.9]],
  check: [[0, 'knock', 210, 0.07, 1], [0.06, 'tone', 740, 0.22, 0.5]],
  back: [[0, 'knock', 230, 0.06, 0.8], [0.09, 'knock', 180, 0.07, 0.8]],
  ask: [[0, 'tone', 587, 0.16, 0.5], [0.13, 'tone', 740, 0.22, 0.5]],
  start: [[0, 'tone', 523, 0.16, 0.45], [0.12, 'tone', 659, 0.24, 0.45]],
  end: [[0, 'tone', 523, 0.18, 0.5], [0.13, 'tone', 659, 0.18, 0.5], [0.26, 'tone', 784, 0.24, 0.5]],
};

export class Sound {
  constructor() {
    this.on = true;
    this.context = null;
  }

  /** 浏览器要求先有点击才能出声，所以每次点击时都叫它一下；被来电等打断后也靠它恢复。 */
  wake() {
    if (!this.on) return null;
    const Context = globalThis.AudioContext;
    if (!Context) return null;
    if (!this.context || this.context.state === 'closed') this.context = new Context({ latencyHint: 'interactive' });
    if (this.context.state !== 'running') this.context.resume().catch(() => {});
    return this.context;
  }

  /** 麦克风打开后，iPad 会切换声音的采样方式，旧的输出可能失真，换一个新的。 */
  renew() {
    const old = this.context;
    this.context = null;
    old?.close().catch(() => {});
    if (old) this.wake();
  }

  /** soft：正在通话，再轻一些。 */
  play(name, soft = false) {
    const context = name && this.wake();
    if (!context) return;
    if (context.state === 'running') return this.#sound(context, name, soft);
    // 有的浏览器刚开始时要等一小会儿才能出声；等太久就算了，免得攒着一起响
    const asked = Date.now();
    context.resume().then(() => Date.now() - asked < 500 && this.#sound(context, name, soft)).catch(() => {});
  }

  #sound(context, name, soft) {
    const start = context.currentTime + 0.01;
    for (const [at, kind, pitch, length, level] of SCORES[name]) {
      const t = start + at;
      const wave = context.createOscillator();
      const volume = context.createGain();
      wave.type = kind === 'knock' ? 'triangle' : 'sine';
      wave.frequency.setValueAtTime(kind === 'knock' ? pitch * 2.2 : pitch, t);
      if (kind === 'knock') wave.frequency.exponentialRampToValueAtTime(pitch, t + 0.02);
      volume.gain.setValueAtTime(0.0001, t);
      volume.gain.exponentialRampToValueAtTime(VOLUME * (soft ? 0.6 : 1) * level, t + (kind === 'knock' ? 0.002 : 0.015));
      volume.gain.exponentialRampToValueAtTime(0.0001, t + length);
      wave.connect(volume).connect(context.destination);
      wave.start(t);
      wave.stop(t + length + 0.02);
    }
  }
}
