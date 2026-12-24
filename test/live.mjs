// 用真实的公网服务器测试 src/config.js 里的每一个中继和 STUN。需要能直接上网的机器。
import assert from 'node:assert/strict';
import { defaults } from '../src/config.js';
import { MqttClient } from '../src/mqtt.js';
import { browser, line, pair, runAll, seesVideo } from './browser.mjs';

const PAIRS = 12;

/** 多组两两通信，看消息能否双向送达。只看连接成功与否会漏掉“单向失灵”。 */
async function reliability(relay) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const pairs = await Promise.all(
    Array.from({ length: PAIRS }, async (_, i) => {
      await wait(i * 250);
      const topic = `tpc1/live-${crypto.randomUUID()}`;
      const t = Date.now();
      const got = { A: 0, B: 0 };
      const open = (me) => {
        const onMessage = (m) => String.fromCharCode(m[0]) !== me && (got[me] ||= Date.now() - t);
        return new MqttClient({ ...relay, topic, onMessage, onStatus() {} });
      };
      const links = { A: [open('A')], B: [] };
      await wait(300);
      links.B.push(open('B'));
      const say = (who) => links[who][0].publish(new TextEncoder().encode(who));
      for (let k = 0; k < 20 && !(got.A && got.B); k++) {
        say('A');
        say('B');
        await wait(500);
      }
      // 单向失灵时，让听不到的一方再开一条连接，看能不能恢复
      const deaf = !got.A && got.B ? 'A' : got.A && !got.B ? 'B' : null;
      let cured = 0;
      for (let k = 1; deaf && !cured && k <= 6; k++) {
        links[deaf].push(open(deaf));
        for (let j = 0; j < 5; j++) {
          await wait(500);
          say(deaf === 'A' ? 'B' : 'A');
        }
        if (got[deaf]) cured = k;
      }
      for (const c of [...links.A, ...links.B]) c.close();
      return { ...got, deaf, cured };
    }),
  );
  const both = pairs.filter((p) => p.A && p.B && !p.deaf).map((p) => Math.max(p.A, p.B)).sort((x, y) => x - y);
  const deaf = pairs.filter((p) => p.deaf);
  return [
    `双向 ${both.length}/${PAIRS}（中位 ${both[both.length >> 1]}ms）`,
    `单向失灵 ${deaf.length}${deaf.length ? `（重连几次后恢复：${deaf.map((p) => p.cured || '没恢复').join('、')}）` : ''}`,
    `全不通 ${PAIRS - both.length - deaf.length}`,
  ].join('，');
}

let working = 0;
const relays = defaults.relays.map((relay) => [
  `中继 ${relay.url}`,
  async () => {
    const config = { relays: [relay], iceServers: defaults.iceServers };
    const stats = reliability(relay);
    const trace = [];
    const onSocket = (ws) => {
      const t = Date.now();
      const log = (text) => trace.length < 40 && trace.push(`${Date.now() - t}ms ${text}`);
      const head = (f) => Buffer.from(f.payload).subarray(0, 24).toString('hex');
      ws.on('framesent', (f) => log(`→ ${head(f)}`));
      ws.on('framereceived', (f) => log(`← ${head(f)}`));
      ws.on('socketerror', (e) => log(`错误 ${e}`));
      ws.on('close', () => log('关闭'));
    };
    try {
      const [a, b] = await pair(null, { config, onSocket }, { config, onSocket });
      await line(a, b, 'e2e4 e7e5 g1f3 b8c6');
      await Promise.all([seesVideo(a), seesVideo(b)]);
      working++;
      return await stats;
    } catch (e) {
      return `【不可用】${await stats}\n${e.message.split('\n')[0]}\n${trace.join('\n') || '没有建立任何连接'}`;
    }
  },
]);

/** 单个 STUN 偶尔不通不要紧，至少两个可用才算通过。 */
const stun = async () => {
  const page = await (await browser.newContext()).newPage();
  await page.goto('about:blank');
  const found = await page.evaluate(
    (servers) =>
      Promise.all(
        servers.map(async (s) => {
          for (let k = 0; k < 3; k++) {
            const pc = new RTCPeerConnection({ iceServers: [s] });
            pc.createDataChannel('x');
            const ok = new Promise((resolve) => {
              pc.onicecandidate = (e) => e.candidate?.type === 'srflx' && resolve(true);
              setTimeout(() => resolve(false), 8000);
            });
            try {
              await pc.setLocalDescription();
              return [s.urls, await ok];
            } catch {
              pc.close(); // 浏览器偶发的内部错误，换一个新连接就好，网页里也是这样处理的
            }
          }
          return [s.urls, false];
        }),
      ),
    defaults.iceServers,
  );
  const text = found.map(([url, ok]) => `${ok ? '✔' : '✘'} ${url}`).join('  ');
  assert.ok(found.filter(([, ok]) => ok).length >= 2, text);
  return text;
};

/** 用户实际的用法：默认配置，全部中继同时连。这一项必须通过。 */
const asShipped = async () => {
  const config = { relays: defaults.relays, iceServers: defaults.iceServers };
  const t = Date.now();
  const [a, b] = await pair(null, { config }, { config });
  const met = Date.now() - t;
  await Promise.all([seesVideo(a), seesVideo(b)]);
  const video = Date.now() - t;
  await line(a, b, 'e2e4 e7e5 g1f3 b8c6');
  return `碰头 ${met}ms，看到视频 ${video}ms`;
};

const ok = await runAll([...relays, ['STUN', stun], ...[1, 2, 3].map((i) => [`默认配置 #${i}`, asShipped])]);
// 网页会同时连接全部中继，坏掉一个不影响使用；少于两个就该换了
console.log(`可用中继 ${working}/${relays.length}`);
process.exit(ok && working >= 2 ? 0 : 1);
