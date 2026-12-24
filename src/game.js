// 棋局状态与规则。
//
// 双方各自保存一份完整状态并互相广播，用 merge() 合并。merge 与顺序无关、可重复执行，
// 所以消息丢失、重复、乱序，或者两人同时操作，最终都会得到相同的结果。
import { Chess } from 'chess.js';

export const other = (c) => (c === 'w' ? 'b' : 'w');

export const freshState = (g = 1) => ({
  g, // 第几局；奇数局 0 号座位执白，之后每局换先
  rev: 0, // 本局悔过几次棋；悔棋后棋谱变短，靠它判断哪一份更新
  moves: [], // UCI，例如 e2e4、e7e8q
  end: null, // 棋盘之外的终局：{type:'resign',by} | {type:'agree'} | {type:'claim',by,reason}
  offer: { w: null, b: null }, // 提和：{ply, declined}
  back: { w: null, b: null }, // 请求悔棋：{ply, declined}
  again: { w: false, b: false }, // 再来一局
});

export const colorOf = (seat, g) => ((seat === 0) === (g % 2 === 1) ? 'w' : 'b');

const toUci = (m) => m.from + m.to + (m.promotion ?? '');
const fromUci = (u) => ({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
const positionKey = (chess) => chess.fen().split(' ').slice(0, 4).join(' ');

// 每次心跳都要校验对方的棋谱，长对局重放较慢，所以记住最近几个结果。
const cache = new Map();

/** 按顺序重放棋步；遇到不合法的一步会抛错。返回值只读。 */
function replay(moves) {
  const id = moves.join();
  const hit = cache.get(id);
  if (hit) return hit;
  const result = replayFresh(moves);
  cache.set(id, result);
  if (cache.size > 4) cache.delete(cache.keys().next().value);
  return result;
}

function replayFresh(moves) {
  const chess = new Chess();
  const seen = new Map([[positionKey(chess), 1]]);
  const sans = [];
  let last = null;
  let repeats = 1;
  for (const uci of moves) {
    last = chess.move(fromUci(uci));
    if (toUci(last) !== uci) throw new Error(`bad move ${uci}`);
    sans.push(last.san);
    const key = positionKey(chess);
    repeats = (seen.get(key) ?? 0) + 1;
    seen.set(key, repeats);
  }
  return { chess, sans, last, repeats };
}

/**
 * 轮到走棋的一方点了一个动不了的棋子：原因是什么。能动则返回 null。
 * king：王没有安全的格子；check：被将军，这个棋子救不了；pinned：一动王就会被吃；blocked：被挡住。
 */
export function whyStuck(chess, square) {
  if (chess.moves({ square }).length) return null;
  const piece = chess.get(square);
  if (piece.type === 'k') return 'king';
  if (chess.isCheck()) return 'check';
  const free = new Chess(chess.fen());
  free.remove(free.findPiece({ type: 'k', color: piece.color })[0]); // 没有王，就不受“不能送王”的限制
  return free.moves({ square }).length ? 'pinned' : 'blocked';
}

/** 由状态推导界面和规则判断需要的一切。 */
export function derive(state) {
  const { chess, sans, last, repeats } = replay(state.moves);
  const turn = chess.turn();
  const halfmoves = Number(chess.fen().split(' ')[4]);

  let over = null;
  if (chess.isCheckmate()) over = { winner: other(turn), reason: 'checkmate' };
  else if (chess.isStalemate()) over = { winner: null, reason: 'stalemate' };
  else if (chess.isInsufficientMaterial()) over = { winner: null, reason: 'material' };
  else if (repeats >= 5) over = { winner: null, reason: 'fivefold' };
  else if (halfmoves >= 150) over = { winner: null, reason: 'seventyfive' };
  else if (state.end?.type === 'resign') over = { winner: other(state.end.by), reason: 'resign' };
  else if (state.end?.type === 'agree') over = { winner: null, reason: 'agree' };
  else if (state.end?.type === 'claim') over = { winner: null, reason: state.end.reason };

  // 三次重复、五十回合：按规则需要由轮到走棋的一方主动申请
  const claim = over ? null : repeats >= 3 ? 'threefold' : halfmoves >= 100 ? 'fifty' : null;

  // 提和一直有效，直到对方拒绝或者走出下一步
  const live = (c) => {
    const o = state.offer[c];
    if (over || !o || o.declined || o.ply > state.moves.length) return false;
    for (let ply = o.ply; ply < state.moves.length; ply++) {
      if ((ply % 2 === 0 ? 'w' : 'b') !== c) return false;
    }
    return true;
  };
  const offer = live('w') ? 'w' : live('b') ? 'b' : null;

  // 请求悔棋只在当前局面有效，任何一方走了下一步就作废
  const wants = (c) => !over && state.back[c]?.ply === state.moves.length && !state.back[c].declined;
  const back = { w: wants('w'), b: wants('b') };

  return { chess, sans, last, turn, over, claim, offer, back, check: chess.inCheck() };
}

// ---- 本地操作：返回新状态；不允许时返回 null ----

export function play(state, color, move) {
  const d = derive(state);
  if (d.over || d.turn !== color) return null;
  const moves = [...state.moves, toUci(move)];
  try {
    replay(moves);
  } catch {
    return null;
  }
  return { ...state, moves };
}

export const resign = (state, color) =>
  derive(state).over ? null : { ...state, end: { type: 'resign', by: color } };

export function offerDraw(state, color) {
  const d = derive(state);
  if (d.over || d.offer) return null;
  const ply = state.moves.length;
  if (state.offer[color]?.ply === ply) return null; // 同一局面只能提一次
  return { ...state, offer: { ...state.offer, [color]: { ply, declined: false } } };
}

export function answerDraw(state, color, accept) {
  const from = other(color);
  if (derive(state).offer !== from) return null;
  if (accept) return { ...state, end: { type: 'agree' } };
  return { ...state, offer: { ...state.offer, [from]: { ...state.offer[from], declined: true } } };
}

export function claimDraw(state, color) {
  const d = derive(state);
  if (!d.claim || d.turn !== color) return null;
  return { ...state, end: { type: 'claim', by: color, reason: d.claim } };
}

/** 悔棋要退回到第几步：收回自己最近的一步，对方已经应了就连对方那步一起收回。没走过棋返回 -1。 */
export const backTo = (state, color) => {
  const n = state.moves.length;
  return (n % 2 === 1 ? 'w' : 'b') === color ? n - 1 : n - 2;
};

export function askBack(state, color) {
  const ply = state.moves.length;
  if (derive(state).over || backTo(state, color) < 0 || state.back[color]?.ply === ply) return null; // 同一局面只能请求一次
  return { ...state, back: { ...state.back, [color]: { ply, declined: false } } };
}

export function answerBack(state, color, accept) {
  const from = other(color);
  if (!derive(state).back[from]) return null;
  if (!accept) return { ...state, back: { ...state.back, [from]: { ...state.back[from], declined: true } } };
  return { ...freshState(state.g), rev: state.rev + 1, moves: state.moves.slice(0, backTo(state, from)) };
}

export const playAgain = (state, color) =>
  derive(state).over ? settle({ ...state, again: { ...state.again, [color]: true } }) : null;

/** 双方都同意再来一局后，进入下一局。 */
const settle = (state) => (state.again.w && state.again.b ? freshState(state.g + 1) : state);

// ---- 合并 ----

const mergeOffer = (a, b) => {
  if (!a || !b) return a ?? b;
  if (a.ply !== b.ply) return a.ply > b.ply ? a : b;
  return { ply: a.ply, declined: a.declined || b.declined };
};

const endRank = { agree: 3, claim: 2, resign: 1 };
const mergeEnd = (a, b) => {
  if (!a || !b) return a ?? b;
  if (a.type !== b.type) return endRank[a.type] > endRank[b.type] ? a : b;
  return JSON.stringify(a) >= JSON.stringify(b) ? a : b;
};

const mergeMoves = (a, b) => {
  if (a.length !== b.length) return a.length > b.length ? a : b;
  return a.join() >= b.join() ? a : b;
};

export function merge(a, b) {
  if (a.g !== b.g) return a.g > b.g ? a : b;
  if (a.rev !== b.rev) return a.rev > b.rev ? a : b;
  return settle({
    g: a.g,
    rev: a.rev,
    moves: mergeMoves(a.moves, b.moves),
    end: mergeEnd(a.end, b.end),
    offer: { w: mergeOffer(a.offer.w, b.offer.w), b: mergeOffer(a.offer.b, b.offer.b) },
    back: { w: mergeOffer(a.back.w, b.back.w), b: mergeOffer(a.back.b, b.back.b) },
    again: { w: a.again.w || b.again.w, b: a.again.b || b.again.b },
  });
}

/** 检查网络上收到（或本地存储里读到）的状态，不合法返回 null。 */
export function parseState(raw) {
  try {
    const isColor = (c) => c === 'w' || c === 'b';
    const offer = (o) => {
      if (o == null) return null;
      if (!Number.isInteger(o.ply) || o.ply < 0) throw new Error('offer');
      return { ply: o.ply, declined: !!o.declined };
    };
    const end = (e) => {
      if (e == null) return null;
      if (e.type === 'agree') return { type: 'agree' };
      if (e.type === 'resign' && isColor(e.by)) return { type: 'resign', by: e.by };
      if (e.type === 'claim' && isColor(e.by) && ['threefold', 'fifty'].includes(e.reason)) {
        return { type: 'claim', by: e.by, reason: e.reason };
      }
      throw new Error('end');
    };
    if (!Number.isSafeInteger(raw.g) || raw.g < 1) return null;
    const rev = raw.rev ?? 0; // 旧版存档没有这一项
    if (!Number.isSafeInteger(rev) || rev < 0) return null;
    if (!Array.isArray(raw.moves) || raw.moves.length > 12000) return null;
    if (!raw.moves.every((m) => /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(m))) return null;
    replay(raw.moves);
    return {
      g: raw.g,
      rev,
      moves: [...raw.moves],
      end: end(raw.end),
      offer: { w: offer(raw.offer?.w), b: offer(raw.offer?.b) },
      back: { w: offer(raw.back?.w), b: offer(raw.back?.b) },
      again: { w: !!raw.again?.w, b: !!raw.again?.b },
    };
  } catch {
    return null;
  }
}
