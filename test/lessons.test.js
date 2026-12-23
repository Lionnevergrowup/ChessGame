// 入门页的每个演示都必须是真实、合法的国际象棋。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Chess } from 'chess.js';
import { demos, pieces } from '../src/lessons.js';

const play = (demo) => {
  const chess = new Chess(demo.fen);
  let last;
  for (const s of demo.steps) if (s.move) last = chess.move({ from: s.move.slice(0, 2), to: s.move.slice(2, 4), promotion: 'q' });
  return { chess, last };
};
const targets = (chess, square) => chess.moves({ square, verbose: true }).map((m) => m.to).sort();

test('每个演示的每一步都合法，结果与文字相符', () => {
  assert.ok(play(demos.short).last.isKingsideCastle());
  assert.ok(play(demos.long).last.isQueensideCastle());
  assert.ok(play(demos.enPassant).last.isEnPassant());
  assert.ok(play(demos.promotion).last.isPromotion());
  assert.ok(play(demos.mate).chess.isCheckmate());
  assert.ok(play(demos.stalemate).chess.isStalemate());
});

test('“现在不能易位”：只因为 f1 被盯住，其余条件都满足', () => {
  const chess = new Chess(demos.blocked.fen);
  assert.deepEqual(targets(chess, 'e1'), ['e2']);
  assert.ok(chess.isAttacked('f1', 'b') && !chess.isAttacked('g1', 'b') && !chess.inCheck());
  chess.remove('h3');
  assert.ok(targets(new Chess(chess.fen()), 'e1').includes('g1'));
});

test('“被将军了”：吃掉、躲开、挡住三种办法都存在', () => {
  const chess = new Chess(demos.check.fen);
  assert.ok(chess.inCheck());
  const step = demos.check.steps[0];
  const texts = new Set(chess.moves({ verbose: true }).map((m) => step.text(m)));
  assert.equal(texts.size, 3);
});

test('六种棋子能走的格子数正确', () => {
  const count = Object.fromEntries(pieces.map((p) => [p.id, targets(new Chess(p.fen, { skipValidation: true }), p.square).length]));
  assert.deepEqual(count, { k: 8, q: 27, r: 14, b: 13, n: 8, p: 4 });
});

test('页面里引用的演示、目录和对局里的解释链接都存在', async () => {
  const html = await readFile('src/rules.html', 'utf8');
  const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
  for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(ids.has(id), id);
  assert.deepEqual([...html.matchAll(/data-demo="([^"]+)"/g)].map((m) => m[1]).sort(), Object.keys(demos).sort());
  const main = await readFile('src/main.js', 'utf8');
  const explained = [...main.slice(main.indexOf('function explain'), main.indexOf('function button')).matchAll(/', '([a-z-]+)'\]/g)].map((m) => m[1]);
  assert.ok(explained.length >= 6);
  for (const id of explained) assert.ok(ids.has(id), id);
});
