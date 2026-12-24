// 棋盘：点选或拖动走子，标出可走的格子，兵升变时弹出选择。
const FILES = 'abcdefgh';
export const NAMES = { p: '兵', n: '马', b: '象', r: '车', q: '后', k: '王' };
const side = (c) => (c === 'w' ? '白' : '黑');
const calm = matchMedia('(prefers-reduced-motion: reduce)');

// 名字画在棋子里面，拖动和滑动时会跟着走。只有棋盘带 names 这个类时才显示。
const pieceSvg = (id) => `<svg class="piece ${id[0]}" viewBox="0 0 40 40" aria-hidden="true"><use href="#p-${id}"/><g class="name"><circle cx="30.7" cy="9.3" r="8.7"/><text x="30.7" y="13.8">${NAMES[id[1]]}</text></g></svg>`;

export class Board {
  constructor(root, onMove, onSelect = () => {}) {
    this.root = root;
    this.onMove = onMove;
    this.onSelect = onSelect;
    this.plies = 0;
    this.color = 'w';
    this.active = null; // 当前能走棋的颜色；null 表示只能看
    this.selected = null;
    this.moves = [];
    this.squares = new Map();
    this.#build();
    root.addEventListener('pointerdown', (e) => this.#down(e));
    root.addEventListener('click', (e) => this.#click(e));
    root.addEventListener('keydown', (e) => this.#keys(e));
  }

  /**
   * @param {{chess, last, check, turn}} d
   * @param {{color: string, active: string|null, marks?: string}} o  marks：不用点选就标出这个格子上棋子的走法
   */
  render(d, { color, active, marks = null }) {
    if (color !== this.color) {
      this.color = color;
      this.#build();
    }
    const fen = d.chess.fen();
    const moved = fen !== this.fen;
    if (moved || active !== this.active || marks) {
      this.selected = marks;
      this.#endDrag();
      this.#closePromotion();
    }
    this.active = active;
    this.moves = active || marks ? d.chess.moves({ verbose: true }) : [];
    for (const [name, el] of this.squares) {
      const p = d.chess.get(name);
      const id = p ? p.color + p.type : '';
      if (el.dataset.piece !== id) {
        el.dataset.piece = id;
        el.querySelector('.piece')?.remove();
        if (p) el.insertAdjacentHTML('beforeend', pieceSvg(id));
      }
      el.setAttribute('aria-label', name + (p ? ` ${side(p.color)}${NAMES[p.type]}` : ''));
      el.classList.toggle('last', name === d.last?.from || name === d.last?.to);
      el.classList.toggle('check', d.check && p?.type === 'k' && p.color === d.turn);
      el.classList.toggle('own', !!active && p?.color === active);
    }
    const plies = d.sans?.length ?? this.plies + 1;
    if (moved && this.fen && d.last && !this.dropped && plies > this.plies) this.#slide(d.last); // 悔棋退回时不滑动
    this.plies = plies;
    this.dropped = false;
    this.fen = fen;
    this.#mark();
  }

  #build() {
    this.root.replaceChildren();
    this.squares.clear();
    const flip = this.color === 'b';
    for (let i = 0; i < 64; i++) {
      const row = i >> 3;
      const col = i & 7;
      const file = FILES[flip ? 7 - col : col];
      const rank = flip ? row + 1 : 8 - row;
      const name = file + rank;
      const el = document.createElement('button');
      el.type = 'button';
      el.className = `square ${(row + col) % 2 ? 'dark' : 'light'}`;
      el.dataset.square = name;
      el.dataset.piece = '';
      el.tabIndex = i === 56 ? 0 : -1;
      if (col === 0) el.insertAdjacentHTML('beforeend', `<span class="rank" aria-hidden="true">${rank}</span>`);
      if (row === 7) el.insertAdjacentHTML('beforeend', `<span class="file" aria-hidden="true">${file}</span>`);
      this.root.append(el);
      this.squares.set(name, el);
    }
  }

  #mark() {
    const targets = new Map(this.moves.filter((m) => m.from === this.selected).map((m) => [m.to, m]));
    for (const [name, el] of this.squares) {
      el.classList.toggle('selected', name === this.selected);
      el.classList.toggle('target', targets.has(name));
      el.classList.toggle('capture', !!targets.get(name)?.captured);
    }
  }

  #select(name) {
    this.selected = name && this.squares.get(name).classList.contains('own') ? name : null;
    this.#mark();
    this.onSelect();
  }

  async #try(from, to, dropped = false) {
    const options = this.moves.filter((m) => m.from === from && m.to === to);
    if (!options.length) return false;
    let promotion;
    if (options[0].promotion) {
      promotion = await this.#choose(to);
      if (!promotion) return this.#select(null);
    }
    this.dropped = dropped;
    this.onMove({ from, to, promotion });
    return true;
  }

  #click(e) {
    const name = e.target.closest('.square')?.dataset.square;
    if (!name || !this.active) return;
    if (this.suppressClick) {
      this.suppressClick = false;
      return;
    }
    if (this.selected && this.squares.get(name).classList.contains('target')) this.#try(this.selected, name);
    else this.#select(name === this.selected ? null : name);
  }

  #keys(e) {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -8, ArrowDown: 8 }[e.key];
    const from = e.target.closest('.square');
    if (!step || !from) return;
    e.preventDefault();
    const all = [...this.squares.values()];
    const i = all.indexOf(from);
    if (Math.abs(step) === 1 && i >> 3 !== (i + step) >> 3) return;
    const next = all[i + step];
    if (!next) return;
    from.tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  }

  // ---- 拖动 ----

  #down(e) {
    this.suppressClick = false;
    const el = e.target.closest('.square');
    if (!el?.classList.contains('own') || e.button || this.drag) return;
    const drag = { from: el.dataset.square, x: e.clientX, y: e.clientY, id: e.pointerId, piece: el.querySelector('.piece'), on: false };
    drag.move = (ev) => ev.pointerId === drag.id && this.#dragMove(ev);
    drag.up = (ev) => ev.pointerId === drag.id && this.#dragUp(ev);
    this.drag = drag;
    addEventListener('pointermove', drag.move);
    addEventListener('pointerup', drag.up);
    addEventListener('pointercancel', drag.up);
  }

  #dragMove(e) {
    const d = this.drag;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.on) {
      if (Math.hypot(dx, dy) < 6) return;
      d.on = true;
      this.#select(d.from);
      d.piece.classList.add('dragging');
      // 以指针为中心
      const r = d.piece.getBoundingClientRect();
      d.ox = d.x - (r.left + r.width / 2);
      d.oy = d.y - (r.top + r.height / 2);
    }
    d.piece.style.transform = `translate(${dx + d.ox}px, ${dy + d.oy}px)`;
    const over = this.#at(e);
    for (const [name, el] of this.squares) el.classList.toggle('hover', name === over && el.classList.contains('target'));
  }

  #dragUp(e) {
    const { on, from } = this.drag;
    this.#endDrag();
    if (!on) return;
    this.suppressClick = true;
    setTimeout(() => (this.suppressClick = false)); // 松手在别的格子上时不会有 click
    const to = e.type === 'pointerup' && this.#at(e);
    if (to) this.#try(from, to, true);
  }

  #endDrag() {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    removeEventListener('pointermove', d.move);
    removeEventListener('pointerup', d.up);
    removeEventListener('pointercancel', d.up);
    d.piece.classList.remove('dragging');
    d.piece.style.transform = '';
    for (const el of this.squares.values()) el.classList.remove('hover');
  }

  #at(e) {
    return document.elementsFromPoint(e.clientX, e.clientY).find((x) => x.classList.contains('square') && this.root.contains(x))?.dataset.square;
  }

  #slide(move) {
    if (calm.matches) return;
    this.#glide(move.from, move.to);
    // 易位时车也要一起滑过去，不然看不出它是从哪里来的
    const rank = move.from[1];
    if (move.isKingsideCastle()) this.#glide(`h${rank}`, `f${rank}`);
    if (move.isQueensideCastle()) this.#glide(`a${rank}`, `d${rank}`);
  }

  #glide(from, to) {
    const a = this.squares.get(from).getBoundingClientRect();
    const b = this.squares.get(to).getBoundingClientRect();
    this.squares.get(to).querySelector('.piece')?.animate(
      [{ transform: `translate(${a.left - b.left}px, ${a.top - b.top}px)`, zIndex: 3 }, { transform: 'none', zIndex: 3 }],
      { duration: 200, easing: 'ease-out' },
    );
  }

  // ---- 升变 ----

  #choose(square) {
    this.#closePromotion();
    return new Promise((resolve) => {
      const box = document.createElement('div');
      box.className = 'promotion';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-label', '兵升变为');
      const col = (this.color === 'w' ? FILES.indexOf(square[0]) : 7 - FILES.indexOf(square[0])) * 12.5;
      box.innerHTML = `<div class="choices" style="left:${col}%">${[...'qnrb']
        .map((t) => `<button type="button" value="${t}" aria-label="${NAMES[t]}">${pieceSvg(this.active + t)}</button>`)
        .join('')}</div>`;
      const done = (v) => {
        box.remove();
        this.promotion = null;
        resolve(v);
      };
      this.promotion = done;
      box.addEventListener('click', (e) => {
        e.stopPropagation();
        done(e.target.closest('button')?.value ?? null);
      });
      box.addEventListener('keydown', (e) => e.key === 'Escape' && done(null));
      this.root.append(box);
      box.querySelector('button').focus();
    });
  }

  #closePromotion() {
    this.promotion?.(null);
  }
}
