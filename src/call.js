// 一次与对方的 WebRTC 连接：音视频 + 直连数据通道。
// 固定由一方发起，音视频槽位一次建好，之后开关摄像头只换轨道，不需要重新协商。
const STALL_MS = 5_000;
const MAX_BITRATE = 600_000; // 跨国线路带宽有限

export class Call {
  constructor({ initiator, iceServers, iceTransportPolicy, connectMs, tracks, send, onChannel, onStatus, onTracks }) {
    Object.assign(this, { initiator, iceServers, iceTransportPolicy, connectMs, tracks, send, onChannel, onStatus, onTracks });
    this.n = 0;
    this.failures = 0;
    this.early = []; // 比 offer/answer 先到的候选地址
    this.status = 'connecting';
    this.pc = null;
    this.channel = null;
    this.redialAt = 0;
    this.since = Date.now();
    if (initiator) this.#dial();
    this.timer = setInterval(() => this.#watch(), 1000);
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.#teardown();
  }

  /** 换掉发给对方的轨道，null 表示关闭。 */
  setTrack(kind, track) {
    this.tracks[kind] = track;
    this.#sender(kind)?.replaceTrack(track).catch(() => {});
  }

  /** 换了中继服务器设置后重新连接。 */
  redial(iceServers) {
    this.iceServers = iceServers;
    this.failures = 0;
    if (this.initiator) this.#dial();
  }

  async signal({ n, d }) {
    if (this.closed) return;
    try {
      if (d.type === 'offer' && !this.initiator && n >= this.n) {
        this.n = n;
        const pc = this.#open();
        await pc.setRemoteDescription(d);
        for (const t of pc.getTransceivers()) {
          t.direction = 'sendrecv';
          await t.sender.replaceTrack(this.tracks[t.receiver.track.kind] ?? null);
        }
        await pc.setLocalDescription();
        this.send({ n, d: { type: 'answer', sdp: pc.localDescription.sdp } });
        await this.#flush(pc);
      } else if (n === this.n && d.type === 'answer' && this.pc?.signalingState === 'have-local-offer') {
        await this.pc.setRemoteDescription(d);
        await this.#flush(this.pc);
      } else if (d.type === 'retry') {
        if (n === this.n && this.initiator) this.#soon();
      } else if (d.candidate) {
        this.early.push({ n, candidate: d.candidate });
        if (this.pc?.remoteDescription) await this.#flush(this.pc);
      }
    } catch (e) {
      if (this.closed || n !== this.n) return; // 已经挂断，或被新一轮连接取代
      console.warn('[call]', e);
      if (d.type === 'offer') this.send({ n, d: { type: 'retry' } });
      else this.#soon();
    }
  }

  async #flush(pc) {
    const list = this.early.filter((c) => c.n === this.n);
    this.early = this.early.filter((c) => c.n > this.n);
    for (const { candidate } of list) await pc.addIceCandidate(candidate).catch(() => {});
  }

  #sender(kind) {
    return this.pc?.getTransceivers().find((t) => t.receiver.track.kind === kind)?.sender;
  }

  #open() {
    this.#teardown();
    const n = this.n;
    const pc = new RTCPeerConnection({ iceServers: this.iceServers, iceTransportPolicy: this.iceTransportPolicy });
    this.pc = pc;
    this.since = Date.now();
    const channel = pc.createDataChannel('game', { negotiated: true, id: 0 });
    // 只有连接真正通畅时才用直连通道，否则消息会卡在里面
    const refresh = () => {
      if (this.pc !== pc) return;
      const usable = pc.connectionState === 'connected' && channel.readyState === 'open' ? channel : null;
      if (usable !== this.channel) this.onChannel((this.channel = usable));
    };
    channel.onopen = refresh;
    channel.onclose = refresh;
    pc.onicecandidate = (e) => e.candidate && this.send({ n, d: { candidate: e.candidate.toJSON() } });
    pc.ontrack = () => this.pc === pc && this.onTracks(pc.getReceivers().map((r) => r.track).filter(Boolean));
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      this.since = Date.now();
      if (pc.connectionState === 'connected') {
        this.failures = 0;
        this.#limitBitrate();
        this.#set('connected');
      } else if (this.status === 'connected') this.#set('connecting');
      refresh();
    };
    return pc;
  }

  async #dial() {
    this.redialAt = 0;
    const n = (this.n = Math.max(this.n + 1, Date.now())); // 换了 Call 实例也保持递增
    const pc = this.#open();
    for (const kind of ['audio', 'video']) {
      pc.addTransceiver(this.tracks[kind] ?? kind, { direction: 'sendrecv' });
    }
    try {
      await pc.setLocalDescription();
      if (this.pc === pc) this.send({ n, d: { type: 'offer', sdp: pc.localDescription.sdp } });
    } catch (e) {
      if (this.closed || n !== this.n) return;
      console.warn('[call]', e);
      this.#soon();
    }
  }

  /** 协商出错时很快重拨，不必等到超时。 */
  #soon() {
    if (this.initiator) this.redialAt = Date.now() + 1000;
  }

  #watch() {
    const state = this.pc?.connectionState;
    const waited = Date.now() - this.since;
    if (state === 'connected') return;
    if (this.redialAt && Date.now() >= this.redialAt) return this.#dial();
    const patience = this.connectMs * Math.min(1 + this.failures / 2, 3);
    const dead = (state === 'failed' && waited > 1000) || (state === 'disconnected' && waited > STALL_MS) || waited > patience;
    if (!dead) return;
    this.failures++;
    this.since = Date.now();
    this.#set('failed');
    if (this.initiator) this.#dial();
  }

  async #limitBitrate() {
    const sender = this.#sender('video');
    const p = sender?.getParameters();
    if (!p?.encodings?.length) return;
    p.encodings[0].maxBitrate = MAX_BITRATE;
    await sender.setParameters(p).catch(() => {});
  }

  #set(status) {
    this.status = status;
    this.onStatus(status);
  }

  #teardown() {
    const pc = this.pc;
    this.pc = null;
    if (!pc) return;
    if (this.channel) this.onChannel((this.channel = null));
    pc.close();
  }
}
