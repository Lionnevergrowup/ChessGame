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
const ok = await runAll(jobs.map(([name, run]) => [name, async () => run(await startBroker())]));
process.exit(ok ? 0 : 1);
