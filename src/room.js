// 房间的消息通道：房间码 → 主题名与密钥；消息加密后发往所有中继，直连建立后优先走直连。
import { MqttClient } from './mqtt.js';

const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'; // 32 个字符，去掉易混淆的 l o 0 1
const MAX_PER_RELAY = 3;
const CODE_LENGTH = 20; // 100 位随机数，猜不到

export const newCode = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(CODE_LENGTH)), (b) => ALPHABET[b & 31]).join('');

/** 从链接或者一段粘贴的文字里找出房间码，优先看 # 后面的。 */
export function findCode(text) {
  // 不用正则的后行断言：iOS 16.4 以前的 Safari 不支持，会让整个网页失效
  const find = (s) => s.split(/[^a-z0-9]+/).find((word) => word.length === CODE_LENGTH && [...word].every((c) => ALPHABET.includes(c)));
  const s = String(text).toLowerCase();
  return find(s.slice(s.indexOf('#') + 1)) ?? find(s) ?? null;
}

const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

export async function deriveKeys(code) {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', enc.encode(code), 'HKDF', false, ['deriveBits', 'deriveKey']);
  const params = (info) => ({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('two-player-chess/1'), info: enc.encode(info) });
  return {
    topic: 'tpc1/' + hex(await crypto.subtle.deriveBits(params('topic'), base, 128)),
    key: await crypto.subtle.deriveKey(params('key'), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
  };
}

export async function seal(key, message) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(message)));
  const out = new Uint8Array(12 + data.byteLength);
  out.set(iv);
  out.set(new Uint8Array(data), 12);
  return out;
}

export async function unseal(key, bytes) {
  const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12));
  return JSON.parse(new TextDecoder().decode(data));
}

export class Room {
  constructor({ topic, key, relays, sid, onMessage, onStatus, overlapMs = 3000 }) {
    Object.assign(this, { key, sid, onMessage, overlapMs });
    this.channel = null;
    this.counter = 0;
    this.seen = new Set();
    this.queue = { in: Promise.resolve(), out: Promise.resolve() };
    this.open = (relay, onStatus) => {
      const client = new MqttClient({
        ...relay,
        topic,
        onStatus,
        onMessage: (bytes) => this.#inOrder('in', () => unseal(key, bytes).then((m) => this.#receive(m, client))),
      });
      return client;
    };
    this.onStatus = () => onStatus(this.connected);
    this.links = relays.map((relay) => ({ relay, clients: [this.open(relay, this.onStatus)], changing: false }));
    // 关页面时来不及做异步加密，所以提前备好“再见”
    seal(key, this.#stamp({ t: 'bye' })).then((bytes) => (this.goodbye = bytes));
  }

  get clients() {
    return this.links.flatMap((link) => link.clients);
  }

  get connected() {
    return this.clients.some((c) => c.ready);
  }

  get direct() {
    return this.channel?.readyState === 'open';
  }

  setChannel(channel) {
    this.channel = channel;
    if (channel) {
      channel.onmessage = (e) => {
        try {
          this.#receive(JSON.parse(e.data));
        } catch {}
      };
    }
  }

  send(message, { relay = true } = {}) {
    const m = this.#stamp(message);
    if (this.direct) {
      try {
        this.channel.send(JSON.stringify(m));
      } catch {
        relay = true;
      }
    } else relay = true;
    if (relay) this.#inOrder('out', async () => {
      const bytes = await seal(this.key, m);
      this.clients.forEach((c) => c.publish(bytes));
    });
  }

  sayGoodbye() {
    if (this.direct) this.channel.send(JSON.stringify(this.#stamp({ t: 'bye' })));
    if (this.goodbye) this.clients.forEach((c) => c.publish(this.goodbye));
  }

  /**
   * 给每个中继换一条新连接。先接上新的，新旧并用一会儿再断开旧的，所以即使是误判也不会丢消息。
   * alone：一直没听到对方。这时哪条连接听到了对方就留下哪条，否则两边同时换，可能只是互换了节点。
   */
  reconnect({ alone = false } = {}) {
    for (const link of this.links) {
      if (link.changing || !link.clients.some((c) => c.ready)) continue; // 没连上的本来就在重试
      link.changing = true;
      link.clients.forEach((c) => (c.heard = false));
      let started = false;
      const next = this.open(link.relay, () => {
        if (next.ready && !started) {
          started = true;
          setTimeout(() => {
            const keep = link.clients.filter((c) => c === next || (alone && c.heard)).slice(-MAX_PER_RELAY);
            for (const c of link.clients) if (!keep.includes(c)) c.close();
            link.clients = keep;
            link.changing = false;
          }, this.overlapMs);
        }
        this.onStatus();
      });
      link.clients.push(next);
    }
  }

  poke() {
    this.clients.forEach((c) => c.poke());
  }

  /** 加解密是异步的，排队保证消息先后顺序。解不开的消息（别人的噪音）直接忽略。 */
  #inOrder(name, job) {
    this.queue[name] = this.queue[name].then(job).catch(() => {});
  }

  #stamp(m) {
    return { ...m, s: this.sid, k: `${this.sid}.${this.counter++}` };
  }

  #receive(m, client) {
    if (!m || typeof m !== 'object' || m.s === this.sid) return;
    if (client) client.heard = true;
    if (this.seen.has(m.k)) return;
    this.seen.add(m.k);
    if (this.seen.size > 1000) this.seen.delete(this.seen.values().next().value);
    this.onMessage(m);
  }
}
