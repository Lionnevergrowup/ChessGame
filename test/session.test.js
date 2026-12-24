import test from 'node:test';
import assert from 'node:assert/strict';
import { answerBack, askBack, colorOf, derive, play, resign, playAgain } from '../src/game.js';
import { Session } from '../src/session.js';

/** 模拟网络：可丢包、重复、乱序；时间手动推进。 */
function world({ loss = 0, dup = 0, seed = 1 } = {}) {
  let t = 1000;
  let r = seed;
  const rand = () => (r = (r * 48271) % 2147483647) / 2147483647;
  const all = [];
  let count = 0;
  let queue = [];
  const w = {
    lossy: { loss, dup },
    blocked: () => false,
    join(id, saved = {}) {
      const s = { id, off: false, log: [], reconnects: 0 };
      const sid = `${id}-${count++}`;
      s.session = new Session({
        id, sid, ...saved, now: () => t, direct: () => false, connected: () => true,
        reconnect: () => { s.reconnects++; w.onReconnect?.(s); },
        send: (m) => {
          if (s.off) return;
          const text = JSON.stringify({ ...m, s: sid });
          for (const o of all) {
            if (o === s || w.blocked(s, o) || rand() < w.lossy.loss) continue;
            queue.push({ to: o, text });
            if (rand() < w.lossy.dup) queue.push({ to: o, text });
          }
        },
        onChange() {}, onSignal: (m) => s.log.push(['rtc', m]), onPeer: (p) => s.log.push(['peer', p?.sid ?? null]),
      });
      all.push(s);
      s.session.sync();
      return s;
    },
    leave(s) { s.session.send({ t: 'bye' }); s.off = true; all.splice(all.indexOf(s), 1); },
    flush() {
      for (let i = 0; queue.length; i++) {
        assert.ok(i < 5000, '消息风暴');
        const [{ to, text }] = queue.splice(Math.floor(rand() * queue.length), 1);
        if (!to.off) to.session.handle(JSON.parse(text));
      }
    },
    run(seconds) { for (let i = 0; i < seconds; i++) { t += 1000; for (const s of [...all]) if (!s.off) s.session.tick(); w.flush(); } },
  };
  return w;
}
const color = (s) => colorOf(s.session.seat, s.session.state.g);
const move = (s, u) => s.session.act((st) => play(st, color(s), { from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }));

test('创建者执白，加入者执黑，棋步互相同步', () => {
  const w = world();
  const a = w.join('zz', { seat: 0 });
  const b = w.join('aa');
  w.flush();
  assert.ok(a.session.online && b.session.online);
  assert.deepEqual([color(a), color(b)], ['w', 'b']);
  assert.ok(!move(b, 'e7e5'));
  assert.ok(move(a, 'e2e4'));
  w.flush();
  assert.ok(move(b, 'e7e5'));
  w.flush();
  assert.deepEqual(a.session.state, b.session.state);
  assert.deepEqual(a.session.state.moves, ['e2e4', 'e7e5']);
});

test('丢包 40%、重复、乱序时仍能下完并保持一致', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const w = world({ loss: 0.4, dup: 0.3, seed });
    const a = w.join('a', { seat: 0 });
    const b = w.join('b');
    w.run(20);
    const line = 'e2e4 e7e5 f1c4 b8c6 d1h5 g8f6 h5f7'.split(' ');
    line.forEach((u, i) => {
      const s = i % 2 ? b : a;
      for (let k = 0; k < 90 && !move(s, u); k++) w.run(1);
      assert.equal(s.session.state.moves.length, i + 1);
    });
    w.lossy.loss = 0;
    w.run(20);
    assert.deepEqual(a.session.state, b.session.state);
    assert.equal(derive(a.session.state).over.reason, 'checkmate');
  }
});

test('丢包 40%、乱序时反复悔棋，双方始终一致', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const w = world({ loss: 0.4, dup: 0.3, seed });
    const p = [w.join('a', { seat: 0 }), w.join('b')];
    w.run(20);
    let r = seed;
    const rand = (n) => (r = (r * 48271) % 2147483647) % n;
    let undone = 0;
    for (let k = 0; k < 150; k++) {
      for (const s of p) { // 两人各自随意操作，消息还没送到就可能已经做了下一件事
        const me = color(s);
        const st = s.session.state;
        const d = derive(st);
        const x = rand(10);
        if (d.over) break;
        if (d.back[me === 'w' ? 'b' : 'w'] && x < 8) undone += s.session.act((q) => answerBack(q, me, x < 6)) && x < 6;
        else if (x < 2) s.session.act((q) => askBack(q, me));
        else if (d.turn === me) {
          const all = d.chess.moves({ verbose: true });
          const m = all[rand(all.length)];
          s.session.act((q) => play(q, me, m));
        }
      }
      if (rand(3) === 0) w.run(1);
    }
    w.lossy.loss = 0;
    w.run(20);
    assert.deepEqual(p[0].session.state, p[1].session.state, `种子 ${seed}`);
    assert.ok(undone > 0, `种子 ${seed} 没有悔过棋`);
  }
});

test('同时操作：一方认输、一方提交棋步', () => {
  const w = world();
  const a = w.join('a', { seat: 0 });
  const b = w.join('b');
  w.flush();
  move(a, 'e2e4');
  b.session.act((s) => resign(s, 'b'));
  w.flush();
  assert.deepEqual(a.session.state, b.session.state);
  assert.equal(derive(a.session.state).over.winner, 'w');
  a.session.act((s) => playAgain(s, 'w'));
  b.session.act((s) => playAgain(s, 'b'));
  w.flush();
  assert.equal(a.session.state.g, 2);
  assert.deepEqual(a.session.state, b.session.state);
  assert.deepEqual([color(a), color(b)], ['b', 'w']);
});

test('刷新页面后恢复座位和棋局', () => {
  const w = world();
  const a = w.join('a', { seat: 0 });
  let b = w.join('b');
  w.flush();
  move(a, 'e2e4');
  w.flush();
  const saved = JSON.parse(JSON.stringify({ seat: b.session.seat, state: b.session.state }));
  w.leave(b);
  w.flush();
  assert.ok(!a.session.online);
  b = w.join('b', saved);
  w.flush();
  assert.ok(a.session.online && b.session.online);
  assert.equal(color(b), 'b');
  assert.deepEqual(b.session.state.moves, ['e2e4']);
  assert.deepEqual(a.log.map((x) => x[1]), ['b-1', null, 'b-2']);
});

test('第三个人进不来；有人离开后换设备可以接着下', () => {
  const w = world();
  const a = w.join('a', { seat: 0 });
  const b = w.join('b');
  w.flush();
  move(a, 'd2d4');
  w.flush();
  const c = w.join('c');
  w.flush();
  assert.ok(c.session.full && !c.session.online);
  assert.equal(a.session.peer.id, 'b');
  assert.deepEqual(c.session.state.moves, []);
  w.run(60);
  assert.ok(c.session.full);
  a.off = true; // 断网，没有告别
  w.run(20);
  assert.ok(c.session.online && !c.session.full);
  assert.equal(b.session.peer.id, 'c');
  assert.equal(color(c), 'w');
  assert.deepEqual(c.session.state.moves, ['d2d4']);
});

test('三个人同时进来，最终恰好两人配对', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const w = world({ seed, loss: 0.1 });
    const all = ['a', 'b', 'c'].map((id) => w.join(id));
    w.run(30);
    w.lossy.loss = 0;
    w.run(30);
    const on = all.filter((s) => s.session.online);
    assert.equal(on.length, 2, `seed ${seed}`);
    assert.equal(on[0].session.peer.id, on[1].session.id);
    assert.notEqual(color(on[0]), color(on[1]));
  }
});

test('只处理来自当前对手、发给自己的视频信令', () => {
  const w = world();
  const a = w.join('a', { seat: 0 });
  const b = w.join('b');
  w.flush();
  a.log.length = 0;
  a.session.handle({ t: 'rtc', s: b.session.sid, to: a.session.sid, n: 1, d: {} });
  a.session.handle({ t: 'rtc', s: 'stranger', to: a.session.sid, n: 1, d: {} });
  a.session.handle({ t: 'rtc', s: b.session.sid, to: 'someone', n: 1, d: {} });
  assert.equal(a.log.length, 1);
});

test('中继单向失灵：无论该由哪一方重连才能修好，都能很快恢复', () => {
  for (const fixer of ['a', 'b']) {
    const w = world();
    const a = w.join('a', { seat: 0 });
    w.flush();
    w.blocked = (from, to) => from.id === 'a' && to.id === 'b'; // b 听不到 a
    w.onReconnect = (s) => s.id === fixer && (w.blocked = () => false);
    const b = w.join('b');
    w.flush();
    assert.ok(a.session.online && !b.session.online);
    w.run(14);
    assert.ok(b.session.online, `${fixer} 重连后应当恢复`);

    // 下到一半才失灵也能恢复
    w.blocked = (from, to) => from.id === 'b' && to.id === 'a';
    move(a, 'e2e4');
    w.flush();
    assert.ok(move(b, 'e7e5'));
    w.run(60);
    assert.deepEqual(a.session.state.moves, ['e2e4', 'e7e5']);
  }
});

test('独自等人时重连越来越稀疏，不会一直折腾中继', () => {
  const w = world();
  const a = w.join('a', { seat: 0 });
  w.run(600);
  assert.ok(a.reconnects >= 15 && a.reconnects <= 25, `${a.reconnects}`);
});

test('双向都不通、独自等待时会定期重连；一切正常时不会', () => {
  const w = world();
  const a = w.join('a', { seat: 0 });
  w.blocked = () => true;
  const b = w.join('b');
  w.onReconnect = () => (w.blocked = () => false);
  w.run(40);
  assert.ok(a.session.online && b.session.online);
  const before = [a.reconnects, b.reconnects];
  w.run(300);
  assert.deepEqual([a.reconnects, b.reconnects], before);
});
