import test from 'node:test';
import assert from 'node:assert/strict';
import { cue } from '../src/sound.js';

const base = { g: 1, rev: 0, plies: 4, over: false, check: false, capture: false, castle: false, asked: false, online: true };
const after = (change, from = {}) => cue({ ...base, ...from }, { ...base, ...from, ...change });

test('提示音：每种情况各响一种，没有变化就不响', () => {
  assert.equal(cue(null, base), null); // 刚打开网页，接着下以前的棋局
  assert.equal(after({}), null);
  assert.equal(after({ plies: 5 }), 'move');
  assert.equal(after({ plies: 5, capture: true }), 'capture');
  assert.equal(after({ plies: 5, castle: true }), 'castle');
  assert.equal(after({ plies: 5, capture: true, check: true }), 'check');
  assert.equal(after({ plies: 5, check: true, over: true }), 'end');
  assert.equal(after({ plies: 3, rev: 1 }), 'back');
  assert.equal(after({ asked: true }), 'ask');
  assert.equal(after({ g: 2, plies: 0 }, { over: true }), 'start');
  assert.equal(after({ online: true }, { online: false }), 'start');
  assert.equal(after({ online: false }), null); // 对方掉线会反复发生，不出声
});
