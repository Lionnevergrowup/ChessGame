import { Chess } from 'chess.js';
import { Board } from './board.js';
import { demos, pieces } from './lessons.js';

const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};

const boardOf = (label) => {
  const root = el('div', { className: 'board names' });
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', label);
  return root;
};

const view = (chess, last = null) => ({ chess, last, check: chess.inCheck(), turn: chess.turn() });

// 六种棋子
for (const { name, square, fen, text } of pieces) {
  const chess = new Chess(fen, { skipValidation: true });
  const root = boardOf(`${name}的走法`);
  const board = new Board(root, () => {});
  board.render({ chess, last: null, check: false, turn: 'w' }, { color: 'w', active: null, marks: square });
  document.getElementById('piece-list').append(el('div', {}, root, el('h3', { textContent: name }), el('p', { textContent: text })));
}

// 互动演示
for (const host of document.querySelectorAll('[data-demo]')) {
  const demo = demos[host.dataset.demo];
  host.className = 'demo';
  const root = boardOf(demo.title);
  const say = el('p', { className: 'say' });
  say.setAttribute('role', 'status');
  const next = el('button', { type: 'button' });
  const again = el('button', { type: 'button', textContent: '重来' });
  host.append(el('h3', { textContent: demo.title }), root, say, el('div', { className: 'row' }, next, again));

  let chess;
  let at;
  let ask; // 当前这一步的提示
  const board = new Board(root, (move) => attempt(move));

  function show(last = null) {
    const step = demo.steps[at];
    const active = step ? (step.you ? chess.turn() : null) : demo.from ? chess.turn() : null;
    board.render(view(chess, last), { color: 'w', active });
    next.hidden = !step || !!step.any;
    next.textContent = step?.you ? '替我走' : '下一步';
    next.className = step && !step.you ? 'primary' : '';
    again.hidden = at === 0;
  }

  function reset() {
    chess = new Chess(demo.fen);
    at = 0;
    host.dataset.state = '';
    say.textContent = ask = demo.start;
    show();
  }

  function advance(move) {
    const step = demo.steps[at];
    const done = chess.move(move);
    at++;
    host.dataset.state = at === demo.steps.length ? 'done' : '';
    say.textContent = ask = typeof step.text === 'function' ? step.text(done) : step.text;
    show(done);
  }

  function attempt({ from, to, promotion }) {
    const step = demo.steps[at];
    if (step && (step.any || step.move === from + to)) return advance({ from, to, promotion });
    host.dataset.state = 'wrong';
    say.textContent = `这一步也能走，不过这里要练的是另一步。${ask}`;
    show();
  }

  next.onclick = () => {
    const { move } = demo.steps[at];
    advance({ from: move.slice(0, 2), to: move.slice(2, 4), promotion: 'q' });
  };
  again.onclick = reset;
  reset();
}

// 在对局页面的弹窗里打开时，不需要“回去下棋”
if (window.top !== window) for (const id of ['back', 'back2']) document.getElementById(id).hidden = true;
