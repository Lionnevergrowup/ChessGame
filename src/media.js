// 本机的摄像头和麦克风。
const CONSTRAINTS = {
  video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24, max: 30 }, facingMode: 'user' },
  audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
};

export class Media {
  constructor(onChange) {
    this.onChange = onChange;
    this.tracks = { audio: null, video: null };
    this.opening = new Set(); // 正在等待授权或启动的设备
  }

  get status() {
    return { cam: !!this.tracks.video, mic: !!this.tracks.audio?.enabled };
  }

  /** 设备还开着，但被系统暂停了：切到别的应用、来电话等。这时送出去的是黑屏。 */
  get away() {
    return !!this.tracks.video?.muted;
  }

  /** 打开指定设备；一起打不开时逐个尝试。返回打不开的设备的错误。 */
  async open(kinds) {
    const want = kinds.filter((k) => !this.tracks[k] && !this.opening.has(k));
    if (!want.length) return [];
    want.forEach((k) => this.opening.add(k));
    try {
      return await this.#start(want);
    } finally {
      want.forEach((k) => this.opening.delete(k));
    }
  }

  async #start(want) {
    if (!navigator.mediaDevices?.getUserMedia) return want.map((kind) => ({ kind, name: 'Unsupported' }));
    const get = async (list) => {
      const stream = await navigator.mediaDevices.getUserMedia(Object.fromEntries(list.map((k) => [k, CONSTRAINTS[k]])));
      for (const track of stream.getTracks()) this.#adopt(track);
    };
    try {
      await get(want);
      return [];
    } catch (e) {
      if (want.length === 1 || e.name === 'NotAllowedError') return want.map((kind) => ({ kind, name: e.name }));
      const errors = [];
      for (const kind of want) await get([kind]).catch((err) => errors.push({ kind, name: err.name }));
      return errors;
    }
  }

  #adopt(track) {
    this.tracks[track.kind] = track;
    track.onended = () => {
      if (this.tracks[track.kind] !== track) return;
      this.tracks[track.kind] = null;
      this.onChange(track.kind);
    };
    track.onmute = track.onunmute = () => this.tracks[track.kind] === track && this.onChange(track.kind);
    this.onChange(track.kind);
  }

  async toggleMic() {
    const t = this.tracks.audio;
    if (!t) return this.open(['audio']);
    t.enabled = !t.enabled;
    this.onChange('audio');
    return [];
  }

  /** 关摄像头时真正释放设备，指示灯会熄灭。 */
  async toggleCam() {
    const t = this.tracks.video;
    if (!t) return this.open(['video']);
    this.tracks.video = null;
    t.stop();
    this.onChange('video');
    return [];
  }
}
