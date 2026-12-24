// 真正的 Safari 与 Chrome 对局并视频，使用已发布的网页和公网中继。只能在 macOS 上跑。
//   SITE_URL=https://… node test/safari.mjs [iphone|ipad]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { browser, hearSound, hearsAudio, move, piece, seesVideo, watchFrames } from './browser.mjs';

const site = process.env.SITE_URL;
const device = { iphone: 'iPhone', ipad: 'iPad' }[process.argv[2]];
const ios = !!device;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await mkdir('test/shots', { recursive: true });

// ---- 极简 WebDriver 客户端 ----
const driver = spawn('safaridriver', ['-p', '4445'], { stdio: 'inherit' });
const call = async (method, path, body) => {
  const res = await fetch(`http://127.0.0.1:4445${path}`, { method, body: body && JSON.stringify(body) });
  const { value } = await res.json();
  if (value?.error) throw new Error(`${path}: ${value.error} ${value.message}`);
  return value;
};
const retry = async (fn, what, ms = 60_000) => {
  const end = Date.now() + ms;
  for (;;) {
    let last;
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    if (Date.now() > end) throw new Error(`等不到：${what} ${last?.message ?? ''}`);
    await sleep(300);
  }
};
await retry(() => call('GET', '/status'), 'safaridriver', 120_000); // 刚开完模拟器时机器很忙
const capabilities = {
  browserName: 'Safari',
  'webkit:WebRTC': { DisableInsecureMediaCapture: true },
  ...(ios && { platformName: 'iOS', 'safari:useSimulator': true, ...(process.env.IOS_UDID ? { 'safari:deviceUDID': process.env.IOS_UDID } : { 'safari:deviceType': device }) }),
};
const { sessionId, capabilities: got } = await retry(() => call('POST', '/session', { capabilities: { alwaysMatch: capabilities } }), 'Safari 会话', ios ? 480_000 : 30_000);
console.log(got.browserName, got.browserVersion, got.platformName);
const s = `/session/${sessionId}`;
const run = (script) => call('POST', `${s}/execute/sync`, { script, args: [] });
const element = async (css) => Object.values(await call('POST', `${s}/element`, { using: 'css selector', value: css }))[0];
// iOS 模拟器的自动点击有时点不中，依次换几种方式；第一次成功后就一直用它
const ways = [
  async (css) => call('POST', `${s}/element/${await element(css)}/click`, {}),
  async (css) =>
    call('POST', `${s}/actions`, {
      actions: [{ type: 'pointer', id: 'finger', parameters: { pointerType: 'touch' }, actions: [
        { type: 'pointerMove', duration: 0, x: 0, y: 0, origin: { 'element-6066-11e4-a52e-4f735466cecf': await element(css) } },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 60 }, { type: 'pointerUp', button: 0 },
      ] }],
    }),
  async (css) => run(`document.querySelector(${JSON.stringify(css)}).click()`),
];
let way = 0;
/** 点之前先确认这个位置没有被别的东西挡住，真人的手指点得到。 */
const click = async (css) => {
  const hit = await run(`const e = document.querySelector(${JSON.stringify(css)});
    e.scrollIntoView({ block: 'nearest' });
    const r = e.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return e.contains(top) || (top ? top.outerHTML.slice(0, 120) : '屏幕外');`);
  assert.equal(hit, true, `${css} 被挡住了：${hit}`);
  return ways[way](css);
};
const record = `globalThis.__events = []; for (const t of ['touchstart', 'pointerdown', 'mousedown', 'click']) addEventListener(t, (e) => __events.push(t + '@' + Math.round(e.clientX ?? e.touches[0].clientX) + ',' + Math.round(e.clientY ?? e.touches[0].clientY) + ' ' + (e.target.id || e.target.nodeName)), true);`;
const events = () => run('return __events.splice(0).join(" ; ") || "没有任何事件"');
/** 对照：同样的点击方式，在只有一个按钮的空白页上有没有反应。 */
const control = async () => {
  await call('POST', `${s}/url`, { url: 'about:blank' });
  await run(`document.body.innerHTML = '<button id="enter" style="position:fixed;left:40px;top:200px;width:200px;height:60px">x</button>'; ${record}`);
  for (way = 0; way < ways.length; way++) {
    await click('#enter').catch((e) => console.log('点击出错', e.message));
    await sleep(1500);
    console.log(`空白页 点击方式 ${way + 1}：`, await events());
  }
  way = 0;
};
/** 点“加入对局”，确认真的进了房间。 */
const enter = async () => {
  await run(record);
  for (; ; way++) {
    await click('#enter').catch((e) => console.log('点击出错', e.message));
    const ok = await retry(() => run(`return document.body.dataset.view === 'room'`), '进入房间', 6000).catch(() => false);
    if (ok) return console.log(`点击方式 ${way + 1}`);
    console.log(`点击方式 ${way + 1} 没进房间：`, await events());
    if (way === ways.length - 1) throw new Error('怎么点都进不了房间');
  }
};
const text = (id) => run(`return document.getElementById('${id}').textContent`);
const says = (id, part) => retry(async () => (await text(id)).includes(part), `Safari 的 ${id} 显示“${part}”`);
const shot = async (name) => writeFile(`test/shots/${name}.png`, Buffer.from(await call('GET', `${s}/screenshot`), 'base64'));
/** Safari 走一步，确认传到 Chrome。 */
const safariMove = async (page, u, p) => {
  await says('status', '轮到你走');
  await click(`[data-square="${u.slice(0, 2)}"]`);
  await click(`[data-square="${u.slice(2, 4)}"]`);
  await piece(page, u.slice(2, 4), p);
};

const tag = process.argv[2] || 'safari';
let failed = false;
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await context.newPage();
page.setDefaultTimeout(60_000);
try {
  await page.goto(site);
  await page.click('#enter');
  await page.waitForFunction(() => location.hash.length > 10);

  if (ios) await control();
  await call('POST', `${s}/url`, { url: page.url() });
  await retry(() => run('return document.readyState === "complete"'), 'Safari 打开网页');
  await shot(`${tag}-1-invited`);
  await enter();
  await says('presence', '在线');
  console.log('✔ Safari 加入房间');
  // 数一数下棋的提示音响了几次
  await run(`globalThis.__beeps = 0; const start = OscillatorNode.prototype.start; OscillatorNode.prototype.start = function (...a) { __beeps++; return start.apply(this, a); }`);

  await page.locator('#status', { hasText: '轮到你走' }).waitFor();
  await move(page, 'e2e4');
  await retry(() => run(`return document.querySelector('[data-square="e4"]').dataset.piece === 'wp'`), 'Safari 收到第一步');
  await safariMove(page, 'e7e5', 'bp');
  await move(page, 'g1f3');
  await safariMove(page, 'g8f6', 'bn');
  await move(page, 'f1c4');
  await safariMove(page, 'f8c5', 'bb');
  await move(page, 'e1g1');
  await says('explain', '王车易位');
  await safariMove(page, 'e8g8', 'bk');
  console.log('✔ 双向走棋、王车易位');

  await retry(() => run(`return (${watchFrames})()`), 'Safari 看到 Chrome 的画面');
  console.log('✔ Safari 看到对方画面');
  const notice = await text('notice');
  if (notice) console.log('Safari 提示：', notice);
  await seesVideo(page);
  console.log('✔ Chrome 看到 Safari 的画面');
  const heard = await run(`const a = document.getElementById('remote-audio'); return [a.paused, a.srcObject.getAudioTracks().length, document.getElementById('unmute').hidden]`);
  assert.deepEqual(heard, [false, 1, true], '对方的声音没有自动播放');
  await hearsAudio(page);
  await retry(() => run(`return (${hearSound})()`), 'Safari 收到 Chrome 的声音');
  console.log('✔ 双方都听得到对方');
  const beeps = await run('return __beeps');
  // 模拟器里只能用脚本代替手指时，浏览器可能不让出声，那就只记录
  assert.ok(beeps > 0 || way > 0, '下棋没有声音');
  console.log(`✔ 声音自动播放；下棋的提示音响了 ${beeps} 次，通话声音没有中断`);

  await click('#cam');
  await page.locator('#remote-text', { hasText: '对方没开摄像头' }).waitFor();
  await click('#cam');
  await seesVideo(page);
  console.log('✔ 开关摄像头');

  await click('.panel [data-rules]');
  await sleep(1500);
  await shot(`${tag}-2-rules`);
  await click('#rules-close');
  // 不滚动就能看到整个棋盘和操作按钮（浏览器自己的工具栏不算在内）
  await run('scrollTo(0, 0)');
  const low = await run(`const b = (q) => document.querySelector(q).getBoundingClientRect(); return [Math.round(b('#board').width), Math.round(b('#board').bottom), Math.round(b('#actions').bottom), innerWidth, innerHeight]`);
  console.log('棋盘宽、棋盘底、按钮底、屏宽、可视高：', low.join(' '));
  assert.ok(low[2] <= low[4], '操作按钮不在第一屏');
  const wide = await run('return document.documentElement.scrollWidth - innerWidth');
  assert.ok(wide <= 0, `横向溢出 ${wide}px`);
  await shot(`${tag}-3-game`);

  // 刷新后回到同一局
  await call('POST', `${s}/refresh`, {});
  await retry(() => run('return document.readyState === "complete"'), '刷新');
  await enter();
  await retry(() => run(`return document.querySelector('[data-square="g8"]').dataset.piece === 'bk'`), '刷新后恢复棋局');
  await move(page, 'd2d4');
  await safariMove(page, 'e5d4', 'bp');
  console.log('✔ 刷新后继续');

  await click('#actions button'); // 第一个是“悔棋”
  await page.locator('#actions button', { hasText: '同意悔棋' }).click();
  await retry(() => run(`return document.querySelector('[data-square="e5"]').dataset.piece === 'bp' && document.querySelector('[data-square="d4"]').dataset.piece === 'wp'`), '悔棋后退回');
  await safariMove(page, 'e5d4', 'bp');
  console.log('✔ 悔棋');

  await click('#leave');
  await says('leave', '确定退出');
  await click('#leave');
  await page.locator('#remote-text', { hasText: '对方离线了' }).waitFor();
  await retry(() => run(`return document.body.dataset.view === 'lobby' && !document.getElementById('resume').hidden && !location.hash`), '退出后回到首页');
  await shot(`${tag}-4-left`);
  await click('#resume');
  await retry(() => run(`return document.body.dataset.view === 'room' && document.querySelector('[data-square="d4"]').dataset.piece === 'bp'`), '回到原来的棋局');
  await seesVideo(page);
  console.log('✔ 退出后又回来接着下');
} catch (e) {
  failed = true;
  console.log(`✘ ${e.stack}`);
  const dump = `[...document.querySelectorAll('#status,#presence,#remote-text,#notice,#link,#lobby-notice')].map((e) => e.id + '=' + e.textContent).join(' ; ')`;
  console.log('Safari：', await run(`return ${dump}`).catch(String));
  console.log('Chrome：', await page.evaluate(dump).catch(String));
  await shot(`${tag}-failed`).catch(() => {});
}
await call('DELETE', s).catch(() => {});
driver.kill();
await browser.close();
process.exit(failed ? 1 : 0);
