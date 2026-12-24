import { config } from './config.js';
import { answerBack, answerDraw, askBack, backTo, claimDraw, colorOf, derive, freshState, offerDraw, other, play, playAgain, resign, whyStuck } from './game.js';
import { Session } from './session.js';
import { Room, deriveKeys, findCode, newCode } from './room.js';
import { Call } from './call.js';
import { Media } from './media.js';
import { Board, NAMES } from './board.js';
import { Sound, cue } from './sound.js';
import { cleanIce, loadTurn, resolveTurn, saveTurn } from './turn.js';

const $ = (id) => document.getElementById(id);
const TITLE = document.title;
const LAST_ROOM = 'chess:last'; // 最近进过的房间
const PLAYED_ROOM = 'chess:played'; // 最近真正和对方碰上的房间；误点“创建新房间”后靠它找回原来的棋局
const shareable = location.protocol.startsWith('http');

let session = null;
let entering = false;
let room = null;
let call = null;
let code = findCode(location.hash);
let created = false;
let record = null; // 本机存档的键
let confirmResign = 0;
let confirmLeave = 0;
let usedIce = '';
let scene = null; // 上一次画面的摘要，用来判断该不该响
const sound = new Sound();

const board = new Board($('board'), (move) => session?.act((s) => play(s, myColor(), move)), () => update());
let names = true; // 在棋子上标出名字
const media = new Media(onMedia);
const myColor = () => colorOf(session.seat ?? 0, session.state.g);

const store = {
  get(key) {
    try {
      return JSON.parse(localStorage.getItem(key));
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {}
  },
};

function show(el, text) {
  el.hidden = !text;
  el.textContent = text || '';
}

// ---- 进入房间 ----

/**
 * 同一浏览器开两个窗口时，每个窗口占用不同的席位，这样自己也能试玩；
 * 刷新页面则拿回原来的席位。
 */
async function claimSlot(topic) {
  if (!navigator.locks) return 0;
  const take = (k) =>
    new Promise((resolve) => {
      navigator.locks
        .request(`${topic}/${k}`, { ifAvailable: true }, (lock) => {
          resolve(!!lock);
          return lock ? new Promise(() => {}) : undefined; // 一直占到页面关闭
        })
        .catch(() => resolve(false));
    });
  for (let i = 0; i < 4; i++) {
    if (await take(0)) return 0;
    await new Promise((r) => setTimeout(r, 80)); // 刷新时旧页面可能刚要释放
  }
  for (let k = 1; k < 9; k++) if (await take(k)) return k;
  return 9;
}

async function enter() {
  if (entering) return; // 连点两下只算一次
  if (!globalThis.crypto?.subtle) return show($('lobby-notice'), '请用 https 开头的网址打开，或者换用新版浏览器。');
  entering = true;
  $('enter').disabled = true;
  created = !code;
  code ??= newCode();
  if (shareable) history.replaceState(null, '', `#${code}`);
  const wantMedia = $('with-media').checked;
  store.set('chess:media', wantMedia);

  const { topic, key } = await deriveKeys(code);
  record = `chess:room:${topic}:${await claimSlot(topic)}`;
  const saved = store.get(record);
  store.set(LAST_ROOM, code);

  const sid = newCode();
  session = new Session({
    id: saved?.id ?? newCode(),
    sid,
    seat: saved?.seat ?? (created ? 0 : null),
    state: saved?.state,
    send: (m, o) => room?.send(m, o),
    direct: () => !!room?.direct,
    connected: () => !!room?.connected,
    reconnect: (o) => room?.reconnect(o),
    onChange: update,
    onPeer: startCall,
    onSignal: (m) => call?.signal(m),
  });
  room = new Room({
    topic,
    key,
    relays: config.relays,
    sid,
    onMessage: (m) => session.handle(m),
    onStatus: (connected) => {
      if (connected) session.sync();
      update();
    },
  });
  setInterval(() => session.tick(), 1000);
  document.body.dataset.view = 'room';
  update();
  keepAwake();
  refreshTurn().catch(() => {});
  if (wantMedia) report(await media.open(['audio', 'video']));
}

// ---- 视频 ----

function startCall(peer) {
  if (peer) store.set(PLAYED_ROOM, code);
  call?.close();
  call = null;
  $('remote-video').srcObject = null;
  $('remote-audio').srcObject = null;
  if (!peer) return;
  const iceServers = iceList();
  usedIce = JSON.stringify(iceServers);
  call = new Call({
    initiator: session.id < peer.id,
    iceServers,
    iceTransportPolicy: config.iceTransportPolicy,
    connectMs: config.connectMs,
    tracks: { ...media.tracks },
    send: (m) => room.send({ t: 'rtc', to: peer.sid, ...m }),
    onChannel: (channel) => {
      room.setChannel(channel);
      session.sync();
    },
    onStatus: update,
    onTracks: (tracks) => {
      const pick = (kind) => new MediaStream(tracks.filter((t) => t.kind === kind));
      $('remote-video').srcObject = pick('video');
      $('remote-audio').srcObject = pick('audio');
      $('remote-video').play().catch(() => {});
      hear();
      update();
    },
  });
}

const iceList = () => [...config.iceServers, ...session.ice, ...cleanIce(session.peer?.ice)];

function hear() {
  $('remote-audio').play().then(
    () => ($('unmute').hidden = true),
    (e) => ($('unmute').hidden = e.name !== 'NotAllowedError'),
  );
}

/** 切到后台、接电话等会让浏览器暂停画面和声音，回来后要主动恢复。 */
function resumePlayback() {
  if (document.visibilityState !== 'visible') return;
  for (const id of ['remote-video', 'self-video']) if ($(id).srcObject && $(id).paused) $(id).play().catch(() => {});
  if ($('remote-audio').srcObject && $('remote-audio').paused) hear();
}
for (const id of ['remote-video', 'self-video', 'remote-audio']) $(id).addEventListener('pause', () => setTimeout(resumePlayback));

function onMedia(kind) {
  call?.setTrack(kind, media.tracks[kind]);
  if (kind === 'audio' && media.tracks.audio?.enabled && !media.tracks.audio.muted) sound.renew();
  if (kind === 'video') $('self-video').srcObject = media.tracks.video && new MediaStream([media.tracks.video]);
  session?.setMedia({ ...media.status, away: media.away });
  update();
}

const DEVICE = { audio: '麦克风', video: '摄像头' };
const WHY = {
  NotAllowedError: (d) => `浏览器没有允许使用${d}。请点地址栏旁边的网站设置，改成“允许”，再点上面的按钮打开。`,
  NotFoundError: (d) => `没有找到${d}。`,
  NotReadableError: (d) => `${d}正被其他程序占用（比如微信、Zoom），关掉它再试。`,
  Unsupported: () => '这个浏览器不支持视频通话。请换用 Safari、Chrome 或 Edge 打开。',
};

function report(errors) {
  const groups = new Map();
  for (const { kind, name } of errors) groups.set(name, [...(groups.get(name) ?? []), DEVICE[kind]]);
  show($('notice'), [...groups].map(([name, d]) => (WHY[name] ?? ((x) => `${x}打不开（${name}）。`))(d.join('和'))).join(' '));
}

async function refreshTurn() {
  session.setIce(await resolveTurn(loadTurn()));
  applyIce();
}

/** 中继设置有变化而视频还没连上时，用新设置重拨。 */
function applyIce() {
  if (!call || call.status === 'connected') return;
  const list = iceList();
  if (JSON.stringify(list) === usedIce) return;
  usedIce = JSON.stringify(list);
  call.redial(list);
}

// ---- 画面 ----

const DRAWS = {
  stalemate: '逼和，无子可动',
  material: '双方子力都不足以将死',
  fivefold: '同一局面出现五次',
  seventyfive: '七十五回合没有进展',
  threefold: '同一局面出现三次',
  fifty: '五十回合没有进展',
  agree: '双方同意',
};

function resultText({ winner, reason }, me) {
  if (!winner) return `和棋：${DRAWS[reason]}`;
  const won = winner === me;
  if (reason === 'resign') return won ? '对方认输，你赢了' : '你认输了';
  return won ? '将死，你赢了' : '将死，你输了';
}

/** 新手容易看不懂的走法和结果，当场解释一句。 */
function explain({ last, over, claim }) {
  if (over?.reason === 'stalemate') return ['轮到走棋的一方没有被将军，却一步也走不了，所以算和棋。', 'stalemate'];
  if (over && DRAWS[over.reason] && over.reason !== 'agree') return ['按规则，出现这种情况就算和棋。', 'draw'];
  if (over) return null;
  if (claim) return [claim === 'fifty' ? '五十回合没有吃子也没有动兵，行棋的一方可以要求判和。' : '同一个局面出现了三次，行棋的一方可以要求判和。', 'draw'];
  if (last?.isEnPassant()) return ['吃过路兵：兵走两格想溜过去，被对方的兵当作只走了一格吃掉了。', 'en-passant'];
  if (last?.isKingsideCastle() || last?.isQueensideCastle()) return ['王车易位：王走两格，车跳到另一边，两个棋子一步走完。', 'castling'];
  if (last?.isPromotion()) return ['兵升变：兵走到最后一排，变成了别的棋子。', 'promotion'];
  return null;
}

const HOW = {
  k: '王：横、竖、斜都能走，每次一格。它被困住就输了。',
  q: '后：横、竖、斜都能走，不限格数，威力最大。',
  r: '车：横着或竖着走，不限格数。',
  b: '象：斜着走，不限格数。',
  n: '马：走“日”字，可以跳过别的棋子。',
  p: '兵：往前走一格，第一次可以走两格；吃子要斜着往前吃。',
};

/** 点了动不了的棋子，说明原因，免得以为是网页坏了。 */
const STUCK = {
  king: () => '王现在走不了：旁边的格子要么被自己的棋子占着，要么去了会被吃。',
  check: (name) => `现在被将军，要先救王。这个${name}帮不上忙，换一个棋子试试。`,
  pinned: (name) => `这个${name}现在不能动：它一走开，自己的王就会被吃掉。`,
  blocked: (name) => `这个${name}被别的棋子挡住了，现在走不了。`,
};

function hint(chess, square) {
  const { type } = chess.get(square);
  const stuck = whyStuck(chess, square);
  return [stuck ? STUCK[stuck](NAMES[type]) : HOW[type], stuck === 'check' ? 'check' : 'pieces'];
}

/** 棋谱里的棋子用中文：Nf3 → 马f3。 */
const LETTERS = { K: '王', Q: '后', R: '车', B: '象', N: '马' };
const inChinese = (san) => san.replace('O-O-O', '长易位').replace('O-O', '短易位').replace(/[KQRBN]/g, (c) => LETTERS[c]);

function button(text, onClick, className = '') {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.className = className;
  b.onclick = onClick;
  return b;
}

function update() {
  if (!session) return;
  store.set(record, { id: session.id, seat: session.seat, state: session.state, at: Date.now() });
  applyIce();

  const { state, online, full, peer } = session;
  const me = myColor();
  const them = other(me);
  const d = derive(state);
  const seated = session.seat !== null && !full;
  const mine = seated && !d.over && d.turn === me;
  board.render(d, { color: me, active: mine ? me : null });

  const m = d.last;
  const now = {
    g: state.g, rev: state.rev, plies: state.moves.length, over: !!d.over, check: d.check, online,
    capture: !!m?.captured, castle: !!m && (m.isKingsideCastle() || m.isQueensideCastle()), asked: d.back[them] || d.offer === them,
  };
  sound.play(cue(scene, now), !!$('remote-audio').srcObject);
  scene = now;

  // 棋手
  for (const [el, c] of [[$('player-top'), them], [$('player-me'), me]]) {
    el.dataset.color = c;
    el.classList.toggle('turn', seated && !d.over && d.turn === c);
  }
  $('presence').textContent = online ? '在线' : peer ? '离线' : '还没来';
  $('presence').dataset.on = online;
  $('link').textContent = room.connected || room.direct ? '' : '正在连接服务器…';

  const leaving = Date.now() < confirmLeave;
  $('leave').textContent = leaving ? '确定退出？' : '退出';
  $('leave').classList.toggle('danger', leaving);

  // 状态与操作
  let status;
  const actions = [];
  const act = (fn) => () => session.act(fn);
  if (full) status = '房间里已经有两个人了';
  else if (d.over) {
    status = resultText(d.over, me);
    if (state.again[me]) status += '。等对方同意再来一局…';
    else {
      if (state.again[them]) status += '。对方想再来一局';
      actions.push(button(`再来一局（你执${them === 'w' ? '白' : '黑'}）`, act((s) => playAgain(s, me)), 'primary'));
    }
  } else if (d.back[them]) {
    const both = state.moves.length - backTo(state, them) === 2;
    status = both ? '对方想悔棋，两边各收回一步' : '对方想悔棋，收回刚走的一步';
    actions.push(
      button('同意悔棋', act((s) => answerBack(s, me, true)), 'primary'),
      button('不同意', act((s) => answerBack(s, me, false))),
    );
  } else if (d.offer === them) {
    status = '对方提议和棋';
    actions.push(
      button('同意和棋', act((s) => answerDraw(s, me, true)), 'primary'),
      button('拒绝', act((s) => answerDraw(s, me, false))),
    );
  } else {
    status = mine ? (d.check ? '将军！轮到你走' : '轮到你走') : d.check ? '你将了对方一军，等对方应对' : '等对方走';
    if (!peer) status = '等对方加入';
    if (mine && d.claim) {
      actions.push(button(`判和（${d.claim === 'fifty' ? '五十回合' : '三次重复'}）`, act((s) => claimDraw(s, me)), 'primary'));
    }
    if (peer && state.moves.length) {
      const asked = d.offer === me || state.offer[me]?.ply === state.moves.length;
      const offer = button(d.offer === me ? '已提和' : '提和', act((s) => offerDraw(s, me)));
      offer.disabled = asked;
      const sure = Date.now() < confirmResign;
      if (backTo(state, me) >= 0) {
        const said = state.back[me]?.ply === state.moves.length;
        const back = button(d.back[me] ? '已请求悔棋' : said ? '对方不同意悔棋' : '悔棋', act((s) => askBack(s, me)));
        back.disabled = said;
        actions.push(back);
      }
      actions.push(offer, button(sure ? '确定认输？' : '认输', askResign, sure ? 'danger' : ''));
    }
  }
  if ($('status').textContent !== status) $('status').textContent = status;
  const sig = actions.map((b) => b.textContent + b.className + b.disabled).join('|') + state.g + '.' + state.rev + '.' + state.moves.length;
  if ($('actions').dataset.sig !== sig) {
    $('actions').dataset.sig = sig;
    $('actions').replaceChildren(...actions);
  }
  const note = names && mine && board.selected ? hint(d.chess, board.selected) : explain(d);
  const noteKey = note?.join() ?? '';
  if ($('explain').dataset.key !== noteKey) {
    $('explain').dataset.key = noteKey;
    show($('explain'), note?.[0]);
    if (note && shareable) {
      const a = document.createElement('a');
      a.href = `rules.html#${note[1]}`;
      a.textContent = '详细说明';
      $('explain').append(' ', a);
    }
  }
  document.title = mine && peer ? `● 轮到你了` : TITLE;

  // 棋谱
  const line = d.sans.join(' ');
  if ($('moves').dataset.line !== line) {
    $('moves').dataset.line = line;
    $('moves').replaceChildren(
      ...d.sans.map((san, i) => {
        const li = document.createElement('li');
        li.textContent = inChinese(san);
        if (i % 2 === 0) li.dataset.n = `${i / 2 + 1}.`;
        return li;
      }),
    );
    $('moves').scrollTop = $('moves').scrollHeight;
  }

  // 视频
  const connected = call?.status === 'connected';
  const seeing = connected && peer?.media.cam && !peer.media.away;
  let text = '';
  if (full) text = '房间已满。如果是你自己换了设备，先在原来的设备上点“退出”。';
  else if (!peer) text = shareable ? '把链接发给对方，等对方加入' : `把房间码发给对方：${code}`;
  else if (!online) text = '对方离线了，回来后会自动接上';
  else if (call?.status === 'failed') text = '视频暂时连不上，还在重试。棋可以照常下。点“视频帮助”看办法。';
  else if (!connected) text = '正在连接视频…';
  else if (peer.media.away) text = '对方暂时切走了，回来后画面会恢复';
  else if (!peer.media.cam) text = peer.media.mic ? '对方没开摄像头，可以语音' : '对方没开摄像头和麦克风';
  $('remote-text').textContent = text;
  $('remote-cover').classList.toggle('clear', !!seeing);
  $('invite').hidden = online || full; // 对方离线时也能再发一次链接
  if (!connected) $('unmute').hidden = true;
  $('self-cover').hidden = media.status.cam;
  $('mic').textContent = media.status.mic ? '静音' : '开麦克风';
  $('cam').textContent = media.status.cam ? '关摄像头' : '开摄像头';
  $('mic').setAttribute('aria-pressed', media.status.mic);
  $('cam').setAttribute('aria-pressed', media.status.cam);
}

function askResign() {
  if (Date.now() < confirmResign) {
    confirmResign = 0;
    session.act((s) => resign(s, myColor()));
  } else {
    confirmResign = Date.now() + 3000;
    update();
    setTimeout(update, 3050);
  }
}

/** 点两下才退出，避免误碰。重新打开网页，视频、摄像头和连接就都停了；棋局存在本机，还能回来接着下。 */
function askLeave() {
  if (Date.now() < confirmLeave) {
    history.replaceState(null, '', location.pathname + location.search);
    location.reload();
  } else {
    confirmLeave = Date.now() + 3000;
    update();
    setTimeout(update, 3050);
  }
}

async function keepAwake() {
  try {
    if (document.visibilityState === 'visible') await navigator.wakeLock?.request('screen');
  } catch {}
}

// ---- 事件 ----

$('enter').onclick = enter;
$('resume').onclick = () => {
  code = store.get(PLAYED_ROOM) ?? store.get(LAST_ROOM);
  enter();
};
$('waiting').onclick = () => {
  code = store.get(LAST_ROOM);
  enter();
};
$('join').onsubmit = (e) => {
  e.preventDefault();
  const found = findCode($('code').value);
  if (!found) return show($('lobby-notice'), '没有认出房间码。请把对方发来的整条链接粘贴进来。');
  code = found;
  enter();
};
$('invite').onclick = async () => {
  const text = shareable ? location.href : code;
  try {
    await navigator.clipboard.writeText(text);
    $('invite').textContent = '已复制，去发给对方吧';
  } catch {
    prompt('长按或按 Ctrl+C 复制：', text);
  }
  setTimeout(() => ($('invite').textContent = shareable ? '复制邀请链接' : '复制房间码'), 2500);
};
$('mic').onclick = async () => report(await media.toggleMic());
$('cam').onclick = async () => report(await media.toggleCam());
$('unmute').onclick = hear;
$('leave').onclick = askLeave;
// 点在任何地方都算一次许可，让提示音能响
addEventListener('pointerdown', () => sound.wake(), true);
addEventListener('keydown', () => sound.wake(), true);
$('sound').onclick = () => {
  store.set('chess:sound', !sound.on);
  showSound();
  sound.play('move');
};
$('names').onclick = () => {
  store.set('chess:names', !names);
  showNames();
  update();
};

// 规则在弹窗里看，不离开页面，视频不会断。手机上切到别的标签页摄像头会停。
document.addEventListener('click', (e) => {
  const link = e.target.closest('a[href^="rules.html"]');
  if (!link || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  $('rules-frame').src = link.getAttribute('href');
  $('rules').showModal();
});
$('rules-close').onclick = () => $('rules').close();
$('rules').onclose = () => $('rules-frame').removeAttribute('src');

const showKind = () => {
  for (const el of document.querySelectorAll('#turn [data-kind]')) el.hidden = el.dataset.kind !== $('turn-kind').value;
};
$('turn-kind').onchange = showKind;
$('open-turn').onclick = () => {
  const v = loadTurn();
  $('turn-kind').value = v?.kind ?? 'cloudflare';
  $('cf-id').value = v?.id ?? '';
  $('cf-token').value = v?.token ?? '';
  $('turn-urls').value = v?.urls ?? '';
  $('turn-user').value = v?.username ?? '';
  $('turn-pass').value = v?.credential ?? '';
  show($('turn-notice'), '');
  showKind();
  $('turn').showModal();
  $('turn').scrollTop = 0; // 自动聚焦会把开头滚走
};
$('turn-save').onclick = async () => {
  const value = (id) => $(id).value.trim();
  const v =
    $('turn-kind').value === 'cloudflare'
      ? { kind: 'cloudflare', id: value('cf-id'), token: value('cf-token') }
      : { kind: 'turn', urls: value('turn-urls'), username: value('turn-user'), credential: value('turn-pass') };
  if (Object.values(v).some((x) => !x)) return show($('turn-notice'), '每一项都要填。');
  $('turn-save').disabled = true;
  try {
    session.setIce(await resolveTurn(v));
    saveTurn(v);
    applyIce();
    $('turn').close();
  } catch (e) {
    show($('turn-notice'), `没有保存：${e.message}。请检查填写的内容。`);
  } finally {
    $('turn-save').disabled = false;
  }
};
$('turn-clear').onclick = () => {
  saveTurn(null);
  session.setIce([]);
  $('turn').close();
};

addEventListener('hashchange', () => findCode(location.hash) !== code && location.reload());
addEventListener('pagehide', () => room?.sayGoodbye());
addEventListener('pageshow', (e) => e.persisted && location.reload());
addEventListener('online', () => room?.poke());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !room) return;
  resumePlayback();
  room.poke();
  session.sync();
  keepAwake();
});

function showSound() {
  sound.on = store.get('chess:sound') ?? true;
  $('sound').textContent = sound.on ? '关闭音效' : '打开音效';
}

function showNames() {
  names = store.get('chess:names') ?? true;
  $('board').classList.toggle('names', names);
  $('names').textContent = names ? '隐藏棋子名' : '显示棋子名';
}

// ---- 首页 ----

showNames();
showSound();

board.render(derive(freshState()), { color: 'w', active: null });
$('with-media').checked = store.get('chess:media') ?? true;
if (!shareable) {
  $('invite').textContent = '复制房间码';
  for (const a of document.querySelectorAll('[data-rules]')) a.hidden = true; // 单独一个文件时没有规则页
}
// iPad 的浏览器会自称是 Mac，要靠触摸屏分辨
$('center-stage').hidden = !(/iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));
// 旁边的内容变多变少时，棋谱仍停在最后一步
new ResizeObserver(() => ($('moves').scrollTop = $('moves').scrollHeight)).observe($('moves'));
for (const id of ['remote-video', 'self-video']) {
  // 竖着拿的 iPad、手机送来竖画面，放进横框里要切掉一部分：多留上面，别切掉头
  $(id).onresize = $(id).onloadedmetadata = () => $(id).classList.toggle('tall', $(id).videoHeight > $(id).videoWidth);
}
const last = store.get(LAST_ROOM);
const played = store.get(PLAYED_ROOM);
if (code && (code === last || code === played)) {
  $('lobby-text').textContent = '你的棋局还留着，点下面的按钮接着下。';
  $('enter').textContent = '继续下棋';
  $('join').hidden = true;
} else if (code) {
  $('lobby-text').textContent = '对方邀请你下一盘棋。点“加入对局”，浏览器询问时请允许使用摄像头和麦克风。';
  $('enter').textContent = '加入对局';
  $('join').hidden = true;
} else if (last) {
  // 多半是想接着下，所以把“回到上次的房间”放在最前面
  $('lobby-text').textContent = '上次的棋局还留着，点“回到上次的房间”就能接着下。';
  $('enter').textContent = '创建新房间';
  $('enter').classList.remove('primary');
  $('resume').classList.add('primary');
  $('resume').hidden = false;
  $('enter').before($('resume'), $('waiting'));
  $('waiting').hidden = !played || played === last;
}
if (/MicroMessenger/i.test(navigator.userAgent)) {
  show($('lobby-notice'), '微信里可能无法视频。请点右上角的“···”，选择“在浏览器打开”。');
}
