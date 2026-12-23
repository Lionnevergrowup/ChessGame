// 用真实的公网服务器测试 src/config.js 里的每一个中继和 STUN。需要能直接上网的机器。
import assert from 'node:assert/strict';
import { defaults } from '../src/config.js';
import { browser, line, pair, runAll, seesVideo } from './browser.mjs';

const relays = defaults.relays.map((relay) => [
  `中继 ${relay.url}`,
  async () => {
    const config = { relays: [relay], iceServers: defaults.iceServers };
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
    } catch (e) {
      throw new Error(`${e.message}\n连接过程：\n${trace.join('\n') || '没有建立任何连接'}`);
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
          const pc = new RTCPeerConnection({ iceServers: [s] });
          pc.createDataChannel('x');
          const ok = new Promise((resolve) => {
            pc.onicecandidate = (e) => e.candidate?.type === 'srflx' && resolve(true);
            setTimeout(() => resolve(false), 8000);
          });
          await pc.setLocalDescription();
          return [s.urls, await ok];
        }),
      ),
    defaults.iceServers,
  );
  const text = found.map(([url, ok]) => `${ok ? '✔' : '✘'} ${url}`).join('  ');
  assert.ok(found.filter(([, ok]) => ok).length >= 2, text);
  return text;
};

process.exit((await runAll([...relays, ['STUN', stun]])) ? 0 : 1);
