// 房间里的“人”：谁坐哪个座位、对方是否在线、棋局状态如何同步。不涉及网络细节和界面。
import { freshState, merge, parseState } from './game.js';

const OFFLINE_MS = 13_000;
const BEAT_MS = 4_000;
const DIRECT_RELAY_BEAT_MS = 20_000; // 直连建立后，中继上只需偶尔报到
const FULL_MS = 45_000;

// 公共中继是集群，会出现连接正常、消息却只能单向送达的情况，换个节点重连就好。
// 实测多半是“听不到的一方”订阅没生效，而他只会觉得没人在，所以独自等待时也要重连。
// 能听到的一方可以从对方心跳里“看到了谁”判断对方听不到自己，同样重连。
// 集群内部断联时，两人连到不同节点就互相听不到，多试几次才会碰到一起。
// 头几次试得勤一些，之后每多试一次就多等一会儿，最长 30 秒。
const ALONE_MS = 8_000;
const DEAF_NEW_MS = 8_000; // 刚遇到对方，他却一直没回应我
const DEAF_MS = 12_000; // 原本互通，后来他听不到我了
const PATIENCE_MAX_MS = 30_000;
const QUICK_TRIES = 4;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export class Session {
  /**
   * @param {object} o
   * @param {string} o.id    这台设备在本房间的固定身份（刷新后不变）
   * @param {string} o.sid   本次打开页面的编号（刷新后改变）
   * @param {(msg: object, opts?: {relay?: boolean}) => void} o.send
   * @param {() => boolean} o.direct  是否已有直连通道
   * @param {() => boolean} o.connected  是否连上了至少一个中继
   * @param {(o: {alone: boolean}) => void} o.reconnect  给所有中继换一条连接
   */
  constructor({ id, sid, seat = null, state = null, send, direct, connected, reconnect, onChange, onPeer, onSignal, now = Date.now }) {
    Object.assign(this, { id, sid, seat, send, direct, connected, reconnect, onChange, onPeer, onSignal, now });
    this.state = (state && parseState(state)) ?? freshState();
    this.boot = now();
    this.peer = null;
    this.fullAt = 0;
    this.media = { cam: false, mic: false };
    this.ice = [];
    this.known = new Set();
    this.lastBeat = 0;
    this.lastRelayBeat = 0;
    this.heardAt = now(); // 上次确认对方能听到我
    this.strikes = 0; // 从那以后重连过几次
  }

  get online() {
    return !!this.peer && !this.peer.left && (this.direct() || this.now() - this.peer.seen < OFFLINE_MS);
  }

  get full() {
    return this.fullAt > 0;
  }

  /** 广播自己的全部状态。 */
  sync({ relay = true } = {}) {
    const t = this.now();
    this.lastBeat = t;
    if (relay) this.lastRelayBeat = t;
    this.send(
      {
        t: 'hi',
        i: this.id,
        b: this.boot,
        seat: this.seat,
        peer: this.online ? this.peer.id : null,
        st: this.state,
        media: this.media,
        ice: this.ice,
      },
      { relay },
    );
  }

  /** 应用一个本地操作，例如 act(s => play(s, 'w', move))。 */
  act(fn) {
    const next = fn(this.state);
    if (!next) return false;
    this.state = next;
    this.sync();
    this.onChange();
    return true;
  }

  setMedia(media) {
    this.media = media;
    this.sync();
  }

  setIce(ice) {
    this.ice = ice;
    this.sync();
  }

  tick() {
    const t = this.now();
    if (this.fullAt && t - this.fullAt > FULL_MS) {
      this.fullAt = 0;
      this.onChange();
    }
    if (this.peer?.announced && !this.online) this.#gone();
    const direct = this.direct();
    if (direct) this.strikes = 0;
    if (direct || this.full || !this.connected()) this.heardAt = t;
    const patience = !this.online ? ALONE_MS : this.peer.mutual ? DEAF_MS : DEAF_NEW_MS;
    if (t - this.heardAt >= Math.min(patience * 1.6 ** Math.max(0, this.strikes - QUICK_TRIES + 1), PATIENCE_MAX_MS)) {
      this.heardAt = t;
      this.strikes++;
      this.reconnect({ alone: !this.online });
    }
    if (t - this.lastRelayBeat >= (direct ? DIRECT_RELAY_BEAT_MS : BEAT_MS)) this.sync();
    else if (t - this.lastBeat >= BEAT_MS) this.sync({ relay: false });
  }

  handle(m) {
    if (m.t === 'hi') return this.#hi(m);
    if (!this.peer || m.s !== this.peer.sid) return;
    if (m.t === 'bye') {
      this.peer.left = true;
      this.#gone();
    } else if (m.t === 'rtc' && m.to === this.sid) {
      this.onSignal(m);
    }
  }

  #gone() {
    this.peer.announced = false;
    this.onPeer(null);
    this.onChange();
    this.sync(); // 让门外等候的设备知道有空位
  }

  #hi(m) {
    if (typeof m.i !== 'string' || m.i === this.id) return;
    const unseen = !this.known.has(m.s);
    this.known.add(m.s);

    const available = !m.peer || m.peer === this.id;
    if (this.peer?.id === m.i) {
      if (m.s !== this.peer.sid && m.b < this.peer.boot) return; // 刷新前的旧消息
      if (!available) {
        // 对方其实正在和别人下：我是第三个人
        const announced = this.peer.announced;
        this.peer = null;
        this.fullAt = this.now();
        if (announced) this.onPeer(null);
        return this.onChange();
      }
    } else if (this.online) {
      if (unseen) this.sync(); // 有第三个人敲门，告诉他满员了
      return;
    } else if (!available) {
      this.fullAt = this.now();
      return this.onChange();
    }

    this.fullAt = 0;
    const isNew = this.peer?.sid !== m.s || !this.peer.announced;
    const mutual = m.peer === this.id;
    if (mutual || isNew) {
      this.heardAt = this.now();
      this.strikes = 0;
    }
    this.peer = {
      id: m.i,
      sid: m.s,
      boot: m.b,
      seen: this.now(),
      left: false,
      announced: true,
      mutual: mutual || (!isNew && this.peer.mutual),
      media: { cam: !!m.media?.cam, mic: !!m.media?.mic, away: !!m.media?.away },
      ice: Array.isArray(m.ice) ? m.ice : [],
    };
    const seatBefore = this.seat;
    this.#seat(m);

    const theirs = parseState(m.st);
    if (theirs) this.state = merge(this.state, theirs);
    // !mutual：他还没看到我，马上回应，不等下一次心跳
    if (unseen || isNew || !mutual || seatBefore !== this.seat || (theirs && !same(theirs, this.state))) this.sync();
    if (isNew) this.onPeer(this.peer);
    this.onChange();
  }

  #seat(m) {
    const theirs = m.seat === 0 || m.seat === 1 ? m.seat : null;
    if (this.seat === null) this.seat = theirs === null ? (this.id < m.i ? 0 : 1) : 1 - theirs;
    else if (this.seat === theirs && this.id > m.i) this.seat = 1 - this.seat;
  }
}
