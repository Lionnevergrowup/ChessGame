// 浏览器测试的公用部分：打开页面、走棋、确认真的看到画面。
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const playwright = createRequire(import.meta.url)('playwright');
const name = process.env.BROWSER ?? 'chromium';
const files = { '/': await readFile('docs/index.html'), '/rules.html': await readFile('docs/rules.html') };
const server = createServer((req, res) => {
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(files[req.url.split('?')[0]] ?? '404');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
export const base = `http://127.0.0.1:${server.address().port}/`;
// 都使用假摄像头，并跳过授权询问。Firefox 默认把本机地址藏在 .local 名字后面，CI 上解析不了，所以关掉
export const browser = await playwright[name].launch(
  name === 'firefox'
    ? { firefoxUserPrefs: { 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true, 'media.autoplay.default': 0, 'media.peerconnection.ice.obfuscate_host_addresses': false } }
    : { channel: process.env.BROWSER_CHANNEL, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
);

export const errors = [];
/** 一个玩家 = 一个独立的浏览器环境。 */
export async function player(broker, who, { config, onSocket, init, ...options } = {}) {
  if (name === 'firefox') delete options.isMobile; // Firefox 不支持模拟手机
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
  if (broker) (broker.contexts ??= []).push(context);
  await context.addInitScript((c) => (globalThis.__CHESS_CONFIG__ = c), { relays: [{ url: broker?.url }], iceServers: [], ...config });
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  if (onSocket) page.on('websocket', onSocket);
  page.on('pageerror', (e) => errors.push(`${who}: ${e.stack}`));
  page.on('console', (m) => m.type() === 'error' && !/WebSocket|wss?:|ERR_|WebRTC: ICE failed/.test(m.text()) && errors.push(`${who}: ${m.text()}`));
  return page;
}
export const sq = (page, s) => page.locator(`[data-square="${s}"]`);
export const press = (page, name) => page.locator('#actions').getByRole('button', { name }).click();
export const status = (page, text, options) => page.locator('#status', { hasText: text }).waitFor(options);
export const piece = (page, s, p) => page.locator(`[data-square="${s}"][data-piece="${p}"]`).waitFor();
export async function move(page, u) {
  await status(page, '轮到你走');
  await sq(page, u.slice(0, 2)).click();
  await sq(page, u.slice(2, 4)).click();
}
/** 双方轮流走，确认每一步都传到对面。 */
export async function line(first, second, moves) {
  let [a, b] = [first, second];
  for (const u of moves.split(' ')) {
    const p = await sq(a, u.slice(0, 2)).getAttribute('data-piece');
    await move(a, u);
    await piece(b, u.slice(2, 4), p);
    [a, b] = [b, a];
  }
}
/** 对方画面确实在动：反复截取像素，至少变化三次。各浏览器的帧计数并不可靠，Firefox 对实时视频恒为 0。 */
export const watchFrames = () => {
  const v = document.getElementById('remote-video');
  if (!document.getElementById('remote-cover').classList.contains('clear') || !v.videoWidth) return (globalThis.__frames = null), false;
  const seen = (globalThis.__frames ??= new Set());
  const c = (globalThis.__canvas ??= Object.assign(document.createElement('canvas'), { width: 32, height: 24 }));
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(v, 0, 0, 32, 24);
  seen.add(g.getImageData(0, 0, 32, 24).data.join());
  return seen.size > 3 && !(globalThis.__frames = null);
};
export const seesVideo = (page) => page.waitForFunction(watchFrames, null, { polling: 100 });
/** 真的收到了对方的声音。不能写成 async：waitForFunction 会把 Promise 本身当成“已满足”。 */
export const hearSound = () => {
  const stream = document.getElementById('remote-audio').srcObject;
  if (!stream?.getAudioTracks().length) return false;
  const ctx = (globalThis.__ctx ??= new AudioContext());
  const node = (globalThis.__an ??= (() => { const n = ctx.createAnalyser(); ctx.createMediaStreamSource(stream).connect(n); return n; })());
  const data = new Float32Array(node.fftSize);
  node.getFloatTimeDomainData(data);
  return data.some((x) => Math.abs(x) > 0.01);
};
export const hearsAudio = (page) => page.waitForFunction(hearSound, null, { polling: 50 });
export async function pair(broker, optA, optB) {
  const a = await player(broker, 'A', optA);
  const b = await player(broker, 'B', optB);
  await a.goto(base);
  await a.click('#enter');
  await a.waitForFunction(() => location.hash.length > 10);
  await b.goto(a.url());
  await b.click('#enter');
  // 公网中继偶尔单向失灵，网页会自己重连，所以多等一会儿
  await Promise.all([status(a, '轮到你走', { timeout: 40_000 }), status(b, '等对方走', { timeout: 40_000 })]);
  return [a, b];
}

/** 跑所有场景，最多同时跑 limit 个，返回是否全部通过。 */
export async function runAll(jobs, limit = Infinity) {
  const queue = [...jobs];
  const results = [];
  const worker = async () => {
    for (let job; (job = queue.shift()); ) {
      const [name, run] = job;
      const t = Date.now();
      try {
        const note = await run();
        console.log(`✔ ${name} (${((Date.now() - t) / 1000).toFixed(1)}s) ${note ?? ''}`);
        results.push(true);
      } catch (e) {
        console.log(`✘ ${name}\n${e.stack}`);
        results.push(false);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, worker));
  if (errors.length) console.log('页面报错：\n' + errors.join('\n'));
  await browser.close();
  return results.every(Boolean) && !errors.length;
}
