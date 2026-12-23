// 用独立实现的 MQTT 服务器 (aedes) 验证自己写的客户端。
import test from 'node:test';
import assert from 'node:assert/strict';
import { startBroker } from './broker.mjs';
import { createParser, packet } from '../src/mqtt.js';
import { Room, deriveKeys, findCode, newCode, seal, unseal } from '../src/room.js';

const until = async (fn, ms = 5000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    assert.ok(Date.now() < end, `超时：${fn}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

test('报文切分：任意切割都能还原', () => {
  const bodies = [0, 1, 127, 128, 300, 20000].map((n) => new Uint8Array(n).fill(n % 251));
  const stream = Buffer.concat(bodies.map((b) => packet(0x30, b)));
  for (const step of [1, 2, 3, 100, 129, stream.length]) {
    const got = [];
    const parse = createParser((h, b) => got.push(b));
    for (let i = 0; i < stream.length; i += step) parse(stream.subarray(i, i + step));
    assert.deepEqual(got.map((b) => b.length), bodies.map((b) => b.length));
  }
});

test('房间码：能从链接和聊天文字中找出来', () => {
  const code = newCode();
  assert.match(code, /^[a-z2-9]{20}$/);
  assert.equal(findCode(`https://someone.github.io/ChessGame/#${code}`), code);
  assert.equal(findCode(`来下棋 https://x.dev/#${code} 快点`), code);
  assert.equal(findCode(`  ${code.toUpperCase()} `), code);
  assert.equal(findCode('hello'), null);
});

test('加密：正确的房间码才能解开', async () => {
  const [a, b] = [await deriveKeys(newCode()), await deriveKeys(newCode())];
  assert.notEqual(a.topic, b.topic);
  const box = await seal(a.key, { hi: '你好' });
  assert.deepEqual(await unseal(a.key, box), { hi: '你好' });
  await assert.rejects(unseal(b.key, box));
});

test('两个房间成员经由两个中继通信：去重、断一个不影响、重连', async () => {
  const brokers = [await startBroker(), await startBroker({ username: 'public', password: 'public' })];
  const relays = [{ url: brokers[0].url }, { url: brokers[1].url, username: 'public', password: 'public' }];
  const keys = await deriveKeys(newCode());
  const got = [];
  const a = new Room({ ...keys, relays, sid: 'A', onMessage() {}, onStatus() {} });
  const b = new Room({ ...keys, relays, sid: 'B', onMessage: (m) => got.push(m), onStatus() {} });
  try {
    const ready = () => [a, b].every((r) => r.clients.every((c) => c.ready));
    await until(ready);
    a.send({ t: 'x', big: '棋'.repeat(9000) });
    await until(() => got.length === 1);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(got.length, 1); // 两个中继各来一份，只收一次
    assert.equal(got[0].big.length, 9000);

    const port = brokers[0].port;
    await brokers[0].stop();
    await until(() => !a.clients[0].ready && !b.clients[0].ready);
    a.send({ t: 'y' });
    await until(() => got.length === 2);

    brokers[0] = await startBroker({ port });
    await until(ready, 8000);
    a.sayGoodbye();
    await until(() => got.length === 3);
    assert.equal(got[2].t, 'bye');
  } finally {
    [a, b].forEach((r) => r.clients.forEach((c) => c.close()));
    await Promise.all(brokers.map((x) => x.stop()));
  }
});
