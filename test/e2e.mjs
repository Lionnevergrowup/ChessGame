// 端到端：真实浏览器、假摄像头、本地中继，跑完整流程并截图。
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import Turn from 'node-turn';
import { startBroker } from './broker.mjs';
import { base, hearsAudio, line, move, pair, piece, player, press, runAll, seesVideo, sq, status } from './browser.mjs';

const SHOTS = 'test/shots';
await mkdir(SHOTS, { recursive: true });

const scenarios = {
  async '视频对弈全流程'(broker) {
    const a = await player(broker, 'A');
    await a.goto(base);
    await a.screenshot({ path: `${SHOTS}/1-lobby.png` });
    await a.click('#enter');
    await status(a, '等对方加入');
    await a.screenshot({ path: `${SHOTS}/2-waiting.png` });
    const b = await player(broker, 'B');
    await b.goto(a.url());
    await b.screenshot({ path: `${SHOTS}/3-invited.png` });
    await b.click('#enter');
    await Promise.all([seesVideo(a), seesVideo(b), hearsAudio(a), hearsAudio(b)]);
    await line(a, b, 'e2e4 e7e5 f1c4 b8c6 g1f3');
    await b.screenshot({ path: `${SHOTS}/4-playing-black.png` });

    // 第三个人进不来
    const c = await player(broker, 'C');
    await c.goto(a.url());
    await c.click('#enter');
    await status(c, '房间里已经有两个人了');
    await c.context().close();

    // 关摄像头：对面看到提示；再打开：画面恢复，全程不重连
    await a.click('#cam');
    await b.locator('#remote-text', { hasText: '对方没开摄像头，可以语音' }).waitFor();
    await a.click('#mic');
    await b.locator('#remote-text', { hasText: '对方没开摄像头和麦克风' }).waitFor();
    await a.click('#cam');
    await seesVideo(b);

    // 刷新后回到同一局，视频也恢复
    await b.reload();
    await a.locator('#remote-text', { hasText: /离线|正在连接/ }).waitFor();
    await b.click('#enter');
    await piece(b, 'f3', 'wn');
    await status(b, '轮到你走');
    await Promise.all([seesVideo(a), seesVideo(b)]);

    // 拒绝和棋，然后将死
    await press(b, '提和');
    await press(a, '拒绝');
    await line(b, a, 'f8c5 c2c3 g8f6 d2d4 e5d4 c3d4 c5b4 b1c3 f6e4 e1g1 b4c3 b2c3 d7d5 c1a3 d5c4 f1e1');
    await press(a, '认输');
    await press(a, '确定认输？');
    await status(b, '对方认输，你赢了');
    await a.screenshot({ path: `${SHOTS}/5-over.png` });
    await press(a, '再来一局');
    await status(b, '对方想再来一局');
    await press(b, '再来一局');
    await status(b, '轮到你走'); // 换先
    await line(b, a, 'f2f3 e7e5 g2g4');
    await move(a, 'd8h4');
    await status(a, '将死，你赢了');
    await status(b, '将死，你输了');
  },

  async '悔棋要对方同意；刷新后仍然有效'(broker) {
    const [a, b] = await pair(broker);
    const count = (p, n) => p.waitForFunction((n) => document.querySelectorAll('#moves li').length === n, n);
    await line(a, b, 'e2e4');
    await b.locator('#actions').waitFor();
    assert.equal(await b.locator('#actions button', { hasText: '悔棋' }).count(), 0); // 还没走过棋，没有可悔的
    await line(b, a, 'd7d5 e4d5');

    // 收回刚走的一步：被吃的兵也要回来
    await press(a, '悔棋');
    await status(b, '对方想悔棋，收回刚走的一步');
    await piece(a, 'd5', 'wp'); // 对方同意之前棋盘不动
    await press(b, '同意悔棋');
    await Promise.all([a, b].flatMap((p) => [piece(p, 'e4', 'wp'), piece(p, 'd5', 'bp'), count(p, 2)]));
    await status(a, '轮到你走');
    await line(a, b, 'b1c3 d5e4');

    // 对方已经应了：两步一起收回
    await press(a, '悔棋');
    await status(b, '对方想悔棋，两边各收回一步');
    await press(b, '同意悔棋');
    await Promise.all([a, b].flatMap((p) => [piece(p, 'b1', 'wn'), piece(p, 'd5', 'bp'), count(p, 2)]));

    // 退回后刷新，收回的棋步不会又冒出来
    await a.reload();
    await a.click('#enter');
    await count(a, 2);
    await status(a, '轮到你走');
    await line(a, b, 'e4d5');

    // 不同意；请求后对方直接走棋
    await press(a, '悔棋');
    await press(b, '不同意');
    await a.locator('#actions button', { hasText: '对方不同意悔棋' }).waitFor();
    await line(b, a, 'd8d5 b1c3');
    await press(a, '悔棋');
    await status(b, '对方想悔棋');
    await sq(b, 'd5').click();
    await sq(b, 'a5').click();
    await status(b, '等对方走');
    await status(a, '轮到你走');
    await count(a, 6);
    assert.ok(await a.locator('#actions button', { hasText: '悔棋' }).isEnabled());
  },

  async '棋子上有名字；选中时说明走法；可以关掉并记住'(broker) {
    const [a, b] = await pair(broker);
    const label = a.locator('[data-square="g1"] .name');
    assert.equal(await label.textContent(), '马');
    assert.ok(await label.isVisible());
    await sq(a, 'g1').click();
    await a.locator('#explain', { hasText: '走“日”字' }).waitFor();
    await sq(a, 'g1').click();
    await a.locator('#explain').waitFor({ state: 'hidden' });
    await a.click('#names');
    assert.ok(!(await label.isVisible()));
    await sq(a, 'g1').click();
    assert.ok(!(await a.locator('#explain').isVisible()));
    await a.reload();
    await a.click('#enter');
    await status(a, '轮到你走');
    assert.ok(!(await label.isVisible()));
    await a.click('#names');
    assert.ok(await label.isVisible());
    assert.ok(await b.locator('[data-square="g1"] .name').isVisible()); // 只影响自己这边
  },

  async '下棋有声音，不影响通话；可以关掉并记住'(broker) {
    // 数一数响了几次，并记下提示音有没有碰过通话的声音
    const init = () => {
      globalThis.__beeps = 0;
      const start = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (...a) { globalThis.__beeps++; return start.apply(this, a); };
    };
    const [a, b] = await pair(broker, { init }, { init });
    await Promise.all([hearsAudio(a), hearsAudio(b)]);
    const beeps = (p) => p.evaluate(() => globalThis.__beeps);
    const louder = (p, n) => p.waitForFunction((k) => globalThis.__beeps > k, n);
    const call = (p) => p.evaluate(() => {
      const el = document.getElementById('remote-audio');
      return { paused: el.paused, muted: el.muted, volume: el.volume, track: el.srcObject.getAudioTracks().map((t) => [t.id, t.readyState, t.muted]) };
    });
    for (const p of [a, b]) await p.waitForFunction(() => !document.getElementById('remote-audio').srcObject.getAudioTracks()[0].muted);
    const before = await Promise.all([call(a), call(b)]);
    let n = [await beeps(a), await beeps(b)];
    await line(a, b, 'e2e4 d7d5 e4d5');
    await Promise.all([louder(a, n[0] + 2), louder(b, n[1] + 2)]); // 双方都听得到，吃子是两声
    assert.deepEqual(await Promise.all([call(a), call(b)]), before);
    await Promise.all([hearsAudio(a), hearsAudio(b)]);

    await b.click('#sound');
    n = [await beeps(a), await beeps(b)];
    await line(b, a, 'd8d5');
    await louder(a, n[0]);
    assert.equal(await beeps(b), n[1]); // 只关自己这边
    await b.reload();
    await b.click('#enter');
    await piece(b, 'd5', 'bq');
    assert.equal(await b.locator('#sound').textContent(), '打开音效');
    await line(a, b, 'b1c3');
    assert.equal(await beeps(b), 0);
    await b.click('#sound');
    await louder(b, 0);
  },

  async '退出要点两下；棋局保留，可以回来接着下'(broker) {
    const [a, b] = await pair(broker);
    await Promise.all([seesVideo(a), seesVideo(b)]);
    await line(a, b, 'e2e4 e7e5');
    const leave = a.locator('#leave');
    await leave.click();
    await a.locator('#leave', { hasText: '确定退出？' }).waitFor();
    await a.locator('#leave', { hasText: /^退出$/ }).waitFor(); // 没有接着点，自己恢复
    assert.equal(await a.evaluate(() => document.body.dataset.view), 'room');
    await seesVideo(b);

    await leave.click();
    await leave.click();
    await a.locator('#resume').waitFor();
    assert.equal(new URL(a.url()).hash, '');
    assert.equal(await a.evaluate(() => document.getElementById('self-video').srcObject), null);
    await b.locator('#remote-text', { hasText: '对方离线了' }).waitFor({ timeout: 4000 }); // 马上知道，不用等超时
    await a.screenshot({ path: `${SHOTS}/7-left.png` });

    await a.click('#resume');
    await piece(a, 'e5', 'bp');
    await line(a, b, 'g1f3 b8c6');
    await Promise.all([seesVideo(a), seesVideo(b)]);

    // 误点“创建新房间”：原来的棋局还找得回来，新房间也没有丢
    const old = a.url();
    await leave.click();
    await leave.click();
    await b.locator('#invite').waitFor(); // 对方离线时可以再发一次链接
    assert.equal(await a.locator('#waiting').isVisible(), false);
    await a.click('#enter');
    await status(a, '等对方加入');
    const fresh = a.url();
    assert.notEqual(fresh, old);
    await leave.click();
    await leave.click();
    await a.click('#waiting');
    await status(a, '等对方加入');
    assert.equal(a.url(), fresh);
    await leave.click();
    await leave.click();
    await a.click('#resume');
    assert.equal(a.url(), old);
    await piece(a, 'c6', 'bn');
    await seesVideo(b);
    await b.locator('#invite').waitFor({ state: 'hidden' });
  },

  async '竖着拿时不切头；切到别的应用时对方看到说明；动不了的棋子有解释'(broker) {
    // A 的摄像头送出竖画面，并且可以模拟被系统暂停
    const init = `if (navigator.mediaDevices) {
      const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (c) => {
        const stream = await real(c);
        if (!c.video) return stream;
        const canvas = Object.assign(document.createElement('canvas'), { width: 240, height: 320 });
        const g = canvas.getContext('2d');
        let k = 0;
        setInterval(() => { g.fillStyle = 'hsl(' + (k += 9) + ' 60% 50%)'; g.fillRect(0, 0, 240, 320); }, 50);
        const track = canvas.captureStream(20).getVideoTracks()[0];
        let muted = false;
        Object.defineProperty(track, 'muted', { get: () => muted });
        globalThis.__pause = (v) => { muted = v; track.dispatchEvent(new Event(v ? 'mute' : 'unmute')); };
        return new MediaStream([...stream.getAudioTracks(), track]);
      };
    }`;
    const [a, b] = await pair(broker, { init });
    await Promise.all([seesVideo(a), seesVideo(b)]);
    await b.locator('#remote-video.tall').waitFor();
    assert.ok(!(await a.locator('#remote-video').getAttribute('class'))?.includes('tall'));

    // 对方的画面要明显比自己的大，横竖都一样
    const before = b.viewportSize();
    for (const [width, height] of [[820, 1106], [1180, 746], [390, 664]]) {
      await b.setViewportSize({ width, height });
      const [remote, self] = await b.evaluate(() => ['.remote', '.self'].map((s) => document.querySelector(s).getBoundingClientRect()).map((r) => r.width * r.height));
      assert.ok(remote > self * 2, `${width}x${height}：对方 ${remote}，自己 ${self}`);
    }
    await b.setViewportSize(before);

    await a.evaluate(() => __pause(true));
    await b.locator('#remote-text', { hasText: '对方暂时切走了' }).waitFor();
    await a.evaluate(() => __pause(false));
    await seesVideo(b);

    await sq(a, 'c1').click();
    await a.locator('#explain', { hasText: '这个象被别的棋子挡住了' }).waitFor();
    await line(a, b, 'e2e4 d7d5 e4d5 d8d5 b1c3 d5a5 d2d4 c8g4');
    await sq(a, 'c3').click();
    await a.locator('#explain', { hasText: '这个马现在不能动' }).waitFor();
    assert.equal(await a.locator('#moves li').nth(4).textContent(), '马c3');

    await a.reload();
    await a.locator('#enter', { hasText: '继续下棋' }).waitFor(); // 不再说“对方邀请你”
  },

  async '中继全断后靠直连继续下'(broker) {
    const [a, b] = await pair(broker);
    await Promise.all([seesVideo(a), seesVideo(b)]);
    await broker.stop();
    await line(a, b, 'd2d4 d7d5 c2c4');
  },

  async '直连不通：棋照样能下，一方填中继后视频恢复'(broker) {
    // 只允许走 TURN 中继但又没有配置，等于直连彻底失败
    const config = { iceTransportPolicy: 'relay', connectMs: 3000 };
    const [a, b] = await pair(broker, { config }, { config });
    await line(a, b, 'd2d4 d7d5 c2c4 d5c4');
    await a.locator('#remote-text', { hasText: '视频暂时连不上' }).waitFor();

    const host = Object.values(networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal).address;
    const turn = new Turn({ listeningPort: 34780, listeningIps: [host], relayIps: [host], authMech: 'long-term', credentials: { me: 'secret' } });
    turn.start(); // 不主动停止：媒体还在传时停掉，这个库会抛错；进程退出时自然结束
    await a.click('#open-turn');
    await a.selectOption('#turn-kind', 'turn');
    await a.click('#turn-save');
    await a.locator('#turn-notice', { hasText: '每一项都要填' }).waitFor();
    await a.screenshot({ path: `${SHOTS}/6-turn.png` });
    await a.fill('#turn-urls', `${host}:34780`);
    await a.fill('#turn-user', 'me');
    await a.fill('#turn-pass', 'secret');
    await a.click('#turn-save');
    await Promise.all([seesVideo(a), seesVideo(b)]);
    await line(a, b, 'e2e4');
  },

  async '拖动、升变、吃过路兵、易位、手机界面'(broker) {
    const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
    const [a, b] = await pair(broker, {}, phone);
    await Promise.all([seesVideo(a), seesVideo(b)]);
    await sq(a, 'e2').dragTo(sq(a, 'e4'));
    await piece(b, 'e4', 'wp');
    await line(b, a, 'a7a6 e4e5 d7d5');
    await move(a, 'e5d6');
    await piece(b, 'd6', 'wp');
    await piece(b, 'd5', ''); // 过路兵被吃掉
    await line(b, a, 'c7c5 g1f3 g8f6 f1e2 g7g6');
    await move(a, 'e1g1');
    await piece(b, 'g1', 'wk');
    await piece(b, 'f1', 'wr');
    await line(b, a, 'f8g7 d6e7 e8d7');
    await sq(b, 'd8').isVisible();
    await status(a, '轮到你走');
    await sq(a, 'e7').click();
    await a.screenshot({ path: `${SHOTS}/7-targets.png` });
    await sq(a, 'd8').click();
    await a.locator('.promotion').waitFor();
    await a.screenshot({ path: `${SHOTS}/8-promotion.png` });
    await a.click('.promotion [aria-label="马"]');
    await piece(b, 'd8', 'wn');
    await status(b, '轮到你走');
    await sq(b, 'h8').tap();
    await b.waitForTimeout(250);
    await b.screenshot({ path: `${SHOTS}/9-phone.png`, fullPage: true });
    const wide = await b.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(wide <= 0, `手机上横向溢出 ${wide}px`);
  },

  async '入门页：每个演示都能亲手走完'(broker) {
    const a = await player(broker, 'A', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await a.goto(`${base}rules.html`);
    await a.screenshot({ path: `${SHOTS}/rules-phone.png`, fullPage: true });
    const demo = (id) => a.locator('.demo', { has: a.locator('h3', { hasText: id }) });
    const tap = (d, ...squares) => squares.reduce((p, s) => p.then(() => d.locator(`[data-square="${s}"]`).tap()), Promise.resolve());
    const says = (d, text) => d.locator('.say', { hasText: text }).waitFor();
    for (const [id, squares, text] of [['短易位', ['e1', 'g1'], '完成'], ['长易位', ['e1', 'c1'], '完成'], ['将死', ['e1', 'e8'], '你赢了']]) {
      await tap(demo(id), ...squares);
      await says(demo(id), text);
    }
    // 走了别的合法棋：给出提示，可以接着来
    await demo('短易位').getByRole('button', { name: '重来' }).tap();
    await tap(demo('短易位'), 'a2', 'a3');
    await says(demo('短易位'), '练的是另一步');
    await tap(demo('短易位'), 'e1', 'g1');
    await says(demo('短易位'), '完成');
    // 不能易位时 g1 没有圆点
    await tap(demo('现在不能易位'), 'e1');
    await demo('现在不能易位').locator('[data-square="e2"].target').waitFor();
    assert.equal(await demo('现在不能易位').locator('[data-square="g1"].target').count(), 0);
    await demo('吃过路兵').getByRole('button', { name: '下一步' }).tap();
    await tap(demo('吃过路兵'), 'e5', 'd6');
    await says(demo('吃过路兵'), '吃掉了');
    await demo('吃过路兵').locator('[data-square="d5"][data-piece=""]').waitFor();
    await tap(demo('兵升变'), 'e7', 'e8');
    await demo('兵升变').locator('.promotion [aria-label="后"]').tap();
    await says(demo('兵升变'), '小兵变身');
    for (const [squares, text] of [[['a8', 'e8'], '第一种'], [['e1', 'd1'], '第二种'], [['d2', 'e3'], '第三种']]) {
      await tap(demo('被将军了'), ...squares);
      await says(demo('被将军了'), text);
      await demo('被将军了').getByRole('button', { name: '重来' }).tap();
    }
    await demo('逼和').getByRole('button', { name: '下一步' }).tap();
    await says(demo('逼和'), '和棋');
    const wide = await a.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(wide <= 0, `入门页横向溢出 ${wide}px`);
    await a.click('#back a');
    await a.waitForSelector('#enter');
  },

  async '对局中解释特殊走法；打开规则时视频不断'(broker) {
    const [a, b] = await pair(broker);
    await Promise.all([seesVideo(a), seesVideo(b)]);
    await line(a, b, 'e2e4 e7e5 g1f3 g8f6 f1c4 f8c5');
    await move(a, 'e1g1');
    await b.locator('#explain', { hasText: '王车易位' }).waitFor();
    await b.screenshot({ path: `${SHOTS}/explain.png` });
    await b.click('#explain a');
    await b.frameLocator('#rules-frame').getByRole('heading', { name: '王车易位' }).waitFor();
    await b.waitForTimeout(600);
    await b.screenshot({ path: `${SHOTS}/rules-dialog.png` });
    assert.ok(await b.frameLocator('#rules-frame').locator('#back').isHidden());
    await seesVideo(b); // 规则打开着，视频仍在动
    await b.click('#rules-close');
    await line(b, a, 'e8g8 d2d4');
    await a.locator('#explain').waitFor({ state: 'hidden' });
  },

  async '连点两下、拒绝摄像头、没有摄像头'(broker) {
    const deny = (name) => `if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('x', '${name}'); }`;
    const a = await player(broker, 'A', { init: deny('NotAllowedError') });
    await a.goto(base);
    await a.dblclick('#enter');
    await a.locator('#notice', { hasText: '没有允许使用麦克风和摄像头' }).waitFor();
    const b = await player(broker, 'B', { init: deny('NotFoundError') });
    await b.goto(a.url());
    await b.dblclick('#enter');
    await b.locator('#notice', { hasText: '没有找到' }).waitFor();
    await line(a, b, 'e2e4 e7e5 d2d4');
    await a.locator('#remote-text', { hasText: '对方没开摄像头和麦克风' }).waitFor();
    // 离开后从首页“回到上次的房间”，同样连点
    await a.goto('about:blank');
    await a.goto(base);
    await a.dblclick('#resume');
    await piece(a, 'd4', 'wp');
    await line(b, a, 'e5d4');
  },

  async '网页打不开时：直接打开文件，用房间码加入'(broker) {
    const a = await player(broker, 'A');
    await a.goto(base);
    await a.click('#enter');
    const link = await a.waitForFunction(() => location.hash.length > 10 && location.href).then((h) => h.jsonValue());
    const b = await player(broker, 'B');
    await b.goto(new URL('../docs/index.html', import.meta.url).href);
    assert.ok(await b.locator('.lobby [data-rules]').isHidden());
    await b.fill('#code', '随便写的');
    await b.click('#join button');
    await b.locator('#lobby-notice', { hasText: '没有认出房间码' }).waitFor();
    await b.fill('#code', `来下棋 ${link} 快点`);
    await b.press('#code', 'Enter');
    await line(a, b, 'e2e4 c7c5');
    await Promise.all([seesVideo(a), seesVideo(b)]);
  },

  async '视频协商偶发出错时很快重试'(broker) {
    // 两边的第一次 setLocalDescription 都失败
    const init = `{
      const real = RTCPeerConnection.prototype.setLocalDescription;
      let first = true;
      RTCPeerConnection.prototype.setLocalDescription = function (...a) {
        if (!first) return real.apply(this, a);
        first = false;
        return Promise.reject(new DOMException('模拟出错', 'OperationError'));
      };
    }`;
    const [a, b] = await pair(broker, { init }, { init });
    const t = Date.now();
    await Promise.all([seesVideo(a), seesVideo(b)]);
    assert.ok(Date.now() - t < 10_000, `用了 ${Date.now() - t}ms`);
  },

  async '切到后台被暂停的画面，回来后恢复播放'(broker) {
    const [a, b] = await pair(broker);
    await Promise.all([seesVideo(a), seesVideo(b)]);
    const media = `['remote-video', 'self-video', 'remote-audio'].map((id) => document.getElementById(id))`;
    await a.evaluate(`Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); ${media}.forEach((m) => m.pause())`);
    await a.waitForTimeout(300);
    assert.ok(await a.evaluate(`${media}.every((m) => m.paused)`));
    await a.evaluate(`delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange'))`);
    await seesVideo(a);
    assert.ok(await a.evaluate(`${media}.every((m) => !m.paused)`));
  },

  async '摄像头启动很慢时反复点按钮，只申请一次，关掉后不再占用'(broker) {
    const init = `if (navigator.mediaDevices) {
      globalThis.__opened = [];
      globalThis.__asked = [];
      navigator.mediaDevices.getUserMedia = async (c) => {
        __asked.push(Object.keys(c).join('+'));
        await new Promise((r) => (globalThis.__ready = r)); // 由测试决定摄像头什么时候启动好
        const stream = new MediaStream(); // 合成的轨道，不受测试机器设备数量的影响
        if (c.audio) stream.addTrack(new AudioContext().createMediaStreamDestination().stream.getAudioTracks()[0]);
        if (c.video) {
          const canvas = document.createElement('canvas');
          canvas.getContext('2d');
          stream.addTrack(canvas.captureStream(5).getVideoTracks()[0]);
        }
        __opened.push(...stream.getTracks());
        return stream;
      };
    }`;
    const a = await player(broker, 'A', { init });
    await a.goto(base);
    await a.click('#enter');
    await status(a, '等对方加入');
    await a.waitForFunction(() => globalThis.__ready);
    for (const id of ['#cam', '#mic', '#cam']) await a.click(id);
    await a.evaluate(() => __ready());
    await a.locator('#cam', { hasText: '关摄像头' }).waitFor();
    const got = await a.evaluate(() => ({ asked: __asked, opened: __opened.map((t) => t.kind), notice: document.getElementById('notice').textContent }));
    assert.deepEqual(got, { asked: ['audio+video'], opened: ['audio', 'video'], notice: '' });
    await a.click('#cam');
    assert.equal(await a.evaluate(() => __opened.filter((t) => t.kind === 'video' && t.readyState === 'live').length), 0);
  },

  async '同一浏览器两个窗口也能自己试玩'(broker) {
    const a = await player(broker, 'A');
    await a.goto(base);
    await a.click('#enter');
    await status(a, '等对方加入');
    const b = await a.context().newPage();
    await b.goto(a.url());
    await b.click('#enter');
    await line(a, b, 'e2e4 c7c5');
  },
};

const only = process.argv[2];
const jobs = Object.entries(scenarios).filter(([name]) => !only || name.includes(only));
// 每个场景结束就关掉它的网页，否则视频一直在跑，越往后机器越慢
const ok = await runAll(jobs.map(([name, run]) => [name, async () => {
  const broker = await startBroker();
  try {
    return await run(broker);
  } finally {
    await Promise.all((broker.contexts ?? []).map((c) => c.close().catch(() => {})));
  }
}]), process.env.BROWSER === 'firefox' ? 2 : 4);
process.exit(ok ? 0 : 1);
