import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { answerBack, answerDraw, askBack, backTo, claimDraw, colorOf, derive, freshState, merge, offerDraw, parseState, play, playAgain, resign, whyStuck } from '../src/game.js';

/** 按 UCI 走一串棋，每一步都必须合法。 */
function run(line, state = freshState()) {
  for (const u of line.split(' ')) {
    const next = play(state, derive(state).turn, { from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
    assert.ok(next, `应当合法：${u}`);
    state = next;
  }
  return state;
}
const illegal = (s, u) =>
  assert.equal(play(s, derive(s).turn, { from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }), null, `应当不合法：${u}`);
const piece = (s, sq) => { const p = derive(s).chess.get(sq); return p ? p.color + p.type : null; };
const shuffle = (n) => Array(n).fill('g1f3 g8f6 f3g1 f6g8').join(' ');

test('轮流走棋，不能替对方走，不能走不合法的棋', () => {
  const s = freshState();
  assert.equal(play(s, 'b', { from: 'e7', to: 'e5' }), null);
  illegal(s, 'e2e5');
  illegal(s, 'e1e2');
  assert.equal(piece(run('e2e4'), 'e4'), 'wp');
});

test('王车易位：短、长，以及不允许的情况', () => {
  let s = run('e2e4 e7e5 g1f3 b8c6 f1c4 d7d6 e1g1');
  assert.deepEqual([piece(s, 'g1'), piece(s, 'f1')], ['wk', 'wr']);
  s = run('c8g4 h2h3 d8d7 a2a3 e8c8', s);
  assert.deepEqual([piece(s, 'c8'), piece(s, 'd8')], ['bk', 'br']);
  illegal(run('e2e4 e7e5 g1f3 b8c6 f1c4 d7d6 e1e2 a7a6 e2e1 a6a5'), 'e1g1'); // 王动过
  illegal(run('e2e4 b7b6 g1f3 c8a6 g2g3 a6f1 h1f1 a7a6'), 'e1g1'); // 车动过
  illegal(run('e2e4 b7b6 g1h3 c8a6 f1e2 a6e2 a2a3 e2c4'), 'e1g1'); // 经过受攻击的格子
});

test('吃过路兵，而且只能马上吃', () => {
  const ready = run('e2e4 a7a6 e4e5 d7d5');
  const taken = run('e5d6', ready);
  assert.deepEqual([piece(taken, 'd6'), piece(taken, 'd5')], ['wp', null]);
  illegal(run('h2h3 a6a5', ready), 'e5d6');
});

test('兵升变可选四种棋子，必须选择', () => {
  const ready = run('a2a4 b7b5 a4b5 a7a6 b5a6 c8b7 a6b7 h7h6');
  for (const p of 'qrbn') assert.equal(piece(run(`b7a8${p}`, ready), 'a8'), 'w' + p);
  illegal(ready, 'b7a8');
  illegal(ready, 'b7a8k');
});

test('被将军必须应将；被牵制的棋子不能动', () => {
  illegal(run('e2e4 f7f6 d1h5'), 'a7a6');
  illegal(run('e2e4 e7e5 d2d3 f8b4'), 'a2a3');
  illegal(run('d2d4 e7e6 b1c3 f8b4 a2a3 a7a6'), 'c3d5');
});

test('将死与逼和', () => {
  const mate = run('f2f3 e7e5 g2g4 d8h4');
  assert.deepEqual(derive(mate).over, { winner: 'b', reason: 'checkmate' });
  illegal(mate, 'a2a3');
  const stale = run('e2e3 a7a5 d1h5 a8a6 h5a5 h7h5 h2h4 a6h6 a5c7 f7f6 c7d7 e8f7 d7b7 d8d3 b7b8 d3h7 b8c8 f7g6 c8e6');
  assert.deepEqual(derive(stale).over, { winner: null, reason: 'stalemate' });
});

test('三次重复由行棋方申请，五次重复自动和棋', () => {
  const two = run(shuffle(1));
  assert.equal(claimDraw(two, 'w'), null);
  const three = run(shuffle(2));
  assert.equal(derive(three).claim, 'threefold');
  assert.equal(derive(three).over, null);
  assert.equal(claimDraw(three, 'b'), null);
  assert.deepEqual(derive(claimDraw(three, 'w')).over, { winner: null, reason: 'threefold' });
  assert.deepEqual(derive(run(shuffle(4))).over, { winner: null, reason: 'fivefold' });
});

/** 用 chess.js 直接生成一局：每步由 pick 从合法着法里挑，直到 done。返回 UCI 列表。 */
function generate(pick, done) {
  const chess = new Chess();
  const line = [];
  while (!done(chess)) {
    const m = pick(chess.moves({ verbose: true }));
    if (!m || line.length > 600) return null;
    chess.move(m);
    line.push(m.from + m.to + (m.promotion ?? ''));
  }
  return line;
}

/** 不动兵、不吃子、尽量不重复局面，直到无进展半回合数达到 n。 */
function quiet(n, r = 7) {
  const seen = new Map();
  const start = r;
  const rand = () => (r = (r * 48271) % 2147483647);
  const line = generate(
    (moves) => {
      const options = moves
        .filter((m) => m.piece !== 'p' && !m.captured)
        .map((m) => ({ m, key: m.after.split(' ').slice(0, 4).join(' '), tie: rand() }))
        .sort((a, b) => (seen.get(a.key) ?? 0) - (seen.get(b.key) ?? 0) || a.tie - b.tie);
      if (options[0]) seen.set(options[0].key, (seen.get(options[0].key) ?? 0) + 1);
      return options[0]?.m;
    },
    (chess) => Number(chess.fen().split(' ')[4]) >= n,
  );
  return line ? { ...freshState(), moves: line } : quiet(n, start + 1); // 走进死路就换个种子
}

test('五十回合由行棋方申请，七十五回合自动和棋', () => {
  const long = quiet(150); // 全程无进展，所以前 n 步的计数就是 n
  const first = (n) => ({ ...freshState(), moves: long.moves.slice(0, n) });
  assert.equal(derive(first(99)).claim === 'fifty', false);
  const s100 = first(100);
  assert.equal(derive(s100).claim, 'fifty');
  assert.equal(derive(s100).over, null);
  assert.deepEqual(derive(claimDraw(s100, 'w')).over, { winner: null, reason: 'fifty' });
  assert.equal(derive(first(149)).over, null);
  assert.deepEqual(derive(long).over, { winner: null, reason: 'seventyfive' });
});

test('子力不足自动和棋', () => {
  let found = 0;
  for (let seed = 1; found < 3; seed++) {
    assert.ok(seed < 500, '没能生成子力不足的对局');
    let r = seed;
    const rand = (n) => (r = (r * 48271) % 2147483647) % n;
    const moves = generate(
      (all) => {
        const captures = all.filter((m) => m.captured);
        const from = captures.length ? captures : all;
        return from[rand(from.length)];
      },
      (chess) => chess.isInsufficientMaterial(),
    );
    if (!moves || derive({ ...freshState(), moves }).over.reason !== 'material') continue;
    found++;
    const left = derive({ ...freshState(), moves }).chess.board().flat().filter(Boolean).map((p) => p.type).sort().join('');
    assert.match(left, /^(b*kk|kkn)$/);
    assert.notEqual(derive({ ...freshState(), moves: moves.slice(0, -1) }).over?.reason, 'material');
  }
});

test('提和：对方走棋即失效，可拒绝，可接受，同一局面不能反复提', () => {
  let s = offerDraw(run('e2e4'), 'w');
  assert.equal(derive(s).offer, 'w');
  assert.equal(derive(run('e7e5', s)).offer, null);
  const no = answerDraw(s, 'b', false);
  assert.equal(derive(no).offer, null);
  assert.equal(offerDraw(no, 'w'), null);
  assert.equal(answerDraw(s, 'w', true), null); // 不能替对方接受
  assert.deepEqual(derive(answerDraw(s, 'b', true)).over, { winner: null, reason: 'agree' });
  s = offerDraw(freshState(), 'w'); // 提和后自己走棋，提议仍有效
  assert.equal(derive(run('e2e4', s)).offer, 'w');
});

test('悔棋：对方同意才退回；对方已经应了就两步一起收回', () => {
  const base = run('e2e4 e7e5 g1f3');
  assert.equal(answerBack(base, 'b', true), null); // 没人请求
  const asked = askBack(base, 'w');
  assert.deepEqual(asked.moves, base.moves); // 只是请求，棋盘不动
  assert.deepEqual(derive(asked).back, { w: true, b: false });
  assert.equal(answerBack(asked, 'w', true), null); // 不能替对方同意
  const done = answerBack(asked, 'b', true);
  assert.deepEqual([done.moves, done.rev, derive(done).turn], [['e2e4', 'e7e5'], 1, 'w']);
  assert.deepEqual(answerBack(askBack(run('b8c6', base), 'w'), 'b', true).moves, ['e2e4', 'e7e5']); // 收回两步
  assert.deepEqual(answerBack(askBack(base, 'b'), 'w', true).moves, ['e2e4']); // 轮到自己时也是收回两步
  assert.deepEqual(answerBack(askBack(run('e2e4'), 'w'), 'b', true).moves, []);
});

test('悔棋：没走过棋、棋局结束后不能悔；拒绝或继续走棋后请求作废', () => {
  assert.equal(askBack(freshState(), 'w'), null);
  assert.equal(askBack(run('e2e4'), 'b'), null);
  assert.equal(askBack(run('f2f3 e7e5 g2g4 d8h4'), 'w'), null);
  assert.equal(askBack(resign(run('e2e4'), 'b'), 'w'), null);
  const asked = askBack(run('e2e4 e7e5 g1f3'), 'w');
  assert.equal(askBack(asked, 'w'), null);
  const no = answerBack(asked, 'b', false);
  assert.deepEqual([no.moves.length, derive(no).back.w, askBack(no, 'w')], [3, false, null]);
  const moved = run('b8c6', asked);
  assert.equal(derive(moved).back.w, false);
  assert.equal(answerBack(moved, 'b', true), null);
  assert.ok(askBack(moved, 'w')); // 局面变了，可以再请求
});

test('悔棋退回后，迟到的旧消息不会把收回的棋步带回来', () => {
  const old = run('e2e4 e7e5 g1f3');
  const done = answerBack(askBack(old, 'w'), 'b', true);
  for (const late of [old, askBack(old, 'w'), run('b8c6 f1c4 g8f6', old), resign(old, 'w')]) {
    assert.deepEqual(merge(done, late), done);
    assert.deepEqual(merge(late, done), done);
  }
  assert.deepEqual(merge(run('d2d4', done), old).moves, ['e2e4', 'e7e5', 'd2d4']);
  // 吃过的子、易位权利也要还原
  const castled = run('e2e4 e7e5 g1f3 b8c6 f1c4 f8c5 e1g1');
  assert.ok(run('e1g1', answerBack(askBack(castled, 'w'), 'b', true)));
});

test('认输；再来一局需双方同意并换先', () => {
  let s = resign(run('e2e4'), 'w');
  assert.deepEqual(derive(s).over, { winner: 'b', reason: 'resign' });
  assert.equal(playAgain(freshState(), 'w'), null);
  s = playAgain(s, 'w');
  assert.equal(s.g, 1);
  s = playAgain(s, 'b');
  assert.deepEqual(s, freshState(2));
  assert.deepEqual([colorOf(0, 1), colorOf(1, 1), colorOf(0, 2), colorOf(1, 2)], ['w', 'b', 'b', 'w']);
});

test('merge 与顺序无关、可重复，同时操作也能一致', () => {
  const base = run('e2e4 e7e5');
  const variants = [
    base,
    run('g1f3', base),
    run('g1f3 b8c6', base),
    offerDraw(base, 'b'),
    answerDraw(offerDraw(base, 'b'), 'w', false),
    answerDraw(offerDraw(base, 'b'), 'w', true),
    resign(base, 'b'),
    resign(base, 'w'),
    playAgain(resign(base, 'w'), 'b'),
    playAgain(resign(base, 'w'), 'w'),
    askBack(base, 'w'),
    askBack(base, 'b'),
    answerBack(askBack(base, 'w'), 'b', false),
    answerBack(askBack(base, 'w'), 'b', true),
    answerBack(askBack(base, 'b'), 'w', true),
    run('d7d5', answerBack(askBack(base, 'b'), 'w', true)),
    freshState(2),
  ];
  for (const a of variants) {
    assert.deepEqual(merge(a, a), a);
    for (const b of variants) {
      assert.deepEqual(merge(a, b), merge(b, a));
      assert.deepEqual(merge(merge(a, b), b), merge(a, b));
      for (const c of variants) {
        // 棋局结束后不能同意悔棋，所以“悔过棋”和“双方都要再来一局”不会同时出现
        const all = [a, b, c];
        if (all.some((s) => s.rev) && all.some((s) => s.again.w) && all.some((s) => s.again.b)) continue;
        assert.deepEqual(merge(merge(a, b), c), merge(a, merge(b, c)));
      }
    }
  }
});

test('拒绝网络上收到的非法状态', () => {
  const s = resign(run('e2e4 e7e5'), 'w');
  assert.deepEqual(parseState(JSON.parse(JSON.stringify(s))), s);
  const back = answerBack(askBack(run('e2e4 e7e5'), 'w'), 'b', true);
  assert.deepEqual(parseState(JSON.parse(JSON.stringify(back))), back);
  assert.equal(JSON.stringify(parseState(JSON.parse(JSON.stringify(back)))), JSON.stringify(back)); // 字段顺序也要一致，同步时靠它比较
  const { rev, back: _, ...legacy } = run('e2e4 e7e5'); // 旧版存档
  assert.deepEqual(parseState(legacy), run('e2e4 e7e5'));
  for (const bad of [null, 1, {}, { ...s, g: 0 }, { ...s, rev: -1 }, { ...s, rev: 1.5 }, { ...s, back: { w: { ply: 'x' } } }, { ...s, moves: ['e2e5'] }, { ...s, moves: ['x'] }, { ...s, moves: 'e2e4' }, { ...s, end: { type: 'win' } }]) {
    assert.equal(parseState(bad), null);
  }
});

test('点了动不了的棋子：说得出原因', () => {
  const why = (fen, square) => whyStuck(new Chess(fen), square);
  const start = new Chess().fen();
  assert.equal(why(start, 'e2'), null);
  assert.equal(why(start, 'g1'), null);
  assert.equal(why(start, 'c1'), 'blocked');
  assert.equal(why(start, 'e1'), 'king');
  // 黑后在 a5 斜着盯住 e1 的王，c3 的马不能走开
  assert.equal(why('rn2kb1r/ppp2ppp/4pn2/q7/3P2b1/2N2N2/PPP1BPPP/R1BQK2R w KQkq - 0 7', 'c3'), 'pinned');
  // 被将军：c1 的象能挡，a1 的车帮不上忙
  const check = 'rnb1kbnr/pppp1ppp/8/4p3/4P3/3P4/PPP2qPP/RNBQKBNR w KQkq - 0 4';
  assert.equal(why(check, 'a1'), 'check');
  assert.equal(why(check, 'e1'), null);
  // 被牵制的子若能沿着线走就不算动不了
  assert.equal(why('4k3/8/8/8/4r3/8/4R3/4K3 w - - 0 1', 'e2'), null);
});
