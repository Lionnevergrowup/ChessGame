// 极简 MQTT 3.1.1 客户端（WebSocket，QoS 0，只订阅一个主题），带自动重连。
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const KEEPALIVE_S = 50;
const PING_MS = 25_000;
const REPLY_MS = 10_000;

const str = (s) => {
  const b = encoder.encode(s);
  return [b.length >> 8, b.length & 255, ...b];
};

export function packet(header, body) {
  const head = [header];
  let n = body.length;
  do {
    const byte = n % 128;
    n = Math.floor(n / 128);
    head.push(n ? byte | 128 : byte);
  } while (n);
  const out = new Uint8Array(head.length + body.length);
  out.set(head);
  out.set(body, head.length);
  return out;
}

/** 把字节流切成一个个 MQTT 报文；一个 WebSocket 帧可能含多个或半个报文。 */
export function createParser(onPacket) {
  let buffer = new Uint8Array(0);
  return (chunk) => {
    const joined = new Uint8Array(buffer.length + chunk.length);
    joined.set(buffer);
    joined.set(chunk, buffer.length);
    buffer = joined;
    for (;;) {
      let length = 0;
      let i = 1;
      let done = false;
      for (; i < buffer.length && i <= 4; i++) {
        length += (buffer[i] & 127) * 128 ** (i - 1);
        if (!(buffer[i] & 128)) {
          done = true;
          i++;
          break;
        }
      }
      if (!done || buffer.length < i + length) return;
      onPacket(buffer[0], buffer.slice(i, i + length));
      buffer = buffer.slice(i + length);
    }
  };
}

export class MqttClient {
  constructor({ url, username, password, topic, onMessage, onStatus }) {
    Object.assign(this, { url, username, password, topic, onMessage, onStatus });
    this.ready = false;
    this.retry = 0;
    this.closed = false;
    this.connect();
  }

  connect() {
    clearTimeout(this.retryTimer);
    if (this.closed || this.ws) return;
    let ws;
    try {
      ws = new WebSocket(this.url, 'mqtt');
    } catch {
      return this.#later();
    }
    this.ws = ws;
    ws.binaryType = 'arraybuffer';
    this.#expectReply();
    const parse = createParser((header, body) => this.#receive(header, body));
    ws.onopen = () => {
      const id = 'c' + crypto.getRandomValues(new Uint32Array(2)).join('');
      const flags = 2 | (this.username ? 128 : 0) | (this.password ? 64 : 0);
      const body = [...str('MQTT'), 4, flags, KEEPALIVE_S >> 8, KEEPALIVE_S & 255, ...str(id.slice(0, 22))];
      if (this.username) body.push(...str(this.username));
      if (this.password) body.push(...str(this.password));
      ws.send(packet(0x10, body));
    };
    ws.onmessage = (e) => ws === this.ws && parse(new Uint8Array(e.data));
    ws.onclose = () => ws === this.ws && this.#drop();
  }

  publish(payload) {
    if (!this.ready || this.ws.readyState !== 1) return false;
    const topic = str(this.topic);
    const body = new Uint8Array(topic.length + payload.length);
    body.set(topic);
    body.set(payload, topic.length);
    this.ws.send(packet(0x30, body));
    return true;
  }

  /** 从后台切回来或网络恢复时调用：立刻确认连接还活着，断了就马上重连。 */
  poke() {
    this.retry = 0;
    if (this.ready) this.#ping();
    else if (!this.ws) this.connect();
  }

  /** 立刻换一条新连接。正在重连时不打扰它。 */
  restart() {
    if (!this.ready) return;
    this.#drop();
    this.connect();
  }

  close() {
    this.closed = true;
    clearTimeout(this.retryTimer);
    this.#drop();
  }

  #receive(header, body) {
    const type = header >> 4;
    if (type === 2) {
      if (body[1] !== 0) return this.#drop();
      this.ws.send(packet(0x82, [0, 1, ...str(this.topic), 0]));
    } else if (type === 9) {
      if (body[2] === 0x80) return this.#drop();
      clearTimeout(this.replyTimer);
      this.ready = true;
      this.retry = 0;
      this.pingTimer = setInterval(() => this.#ping(), PING_MS);
      this.onStatus();
    } else if (type === 13) {
      clearTimeout(this.replyTimer);
    } else if (type === 3) {
      const n = (body[0] << 8) | body[1];
      if (decoder.decode(body.subarray(2, 2 + n)) === this.topic) this.onMessage(body.subarray(2 + n));
    }
  }

  #ping() {
    if (this.ws?.readyState !== 1) return this.#drop();
    this.ws.send(packet(0xc0, []));
    this.#expectReply();
  }

  #expectReply() {
    clearTimeout(this.replyTimer);
    this.replyTimer = setTimeout(() => this.#drop(), REPLY_MS);
  }

  #drop() {
    const ws = this.ws;
    this.ws = null;
    clearTimeout(this.replyTimer);
    clearInterval(this.pingTimer);
    const was = this.ready;
    this.ready = false;
    try {
      ws?.close();
    } catch {}
    if (was) this.onStatus();
    if (!this.closed) this.#later();
  }

  #later() {
    clearTimeout(this.retryTimer);
    const wait = Math.min(30_000, 1000 * 2 ** this.retry++) * (0.7 + Math.random() * 0.6);
    this.retryTimer = setTimeout(() => this.connect(), wait);
  }
}
