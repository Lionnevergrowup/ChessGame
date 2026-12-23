import { config } from './config.js';
import { answerDraw, claimDraw, colorOf, derive, freshState, offerDraw, other, play, playAgain, resign } from './game.js';
import { Session } from './session.js';
import { Room, deriveKeys, findCode, newCode } from './room.js';
import { Call } from './call.js';
import { Media } from './media.js';
import { Board } from './board.js';
import { cleanIce, loadTurn, resolveTurn, saveTurn } from './turn.js';

const $ = (id) => document.getElementById(id);
const TITLE = document.title;
const LAST_ROOM = 'chess:last';
const shareable = location.protocol.startsWith('http');

let session = null;
let room = null;
let call = null;
let code = findCode(location.hash);
let created = false;
let record = null; // 本机存档的键
let confirmResign = 0;
let usedIce = '';

const board = new Board($('board'), (move) => session?.act((s) => play(s, myColor(), move)));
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
  if (session) return;
  if (!globalThis.crypto?.subtle) return show($('lobby-notice'), '请用 https 开头的网址打开，或者换用新版浏览器。');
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
    reconnect: () => room?.reconnect(),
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

function onMedia(kind) {
  call?.setTrack(kind, media.tracks[kind]);
  if (kind === 'video') $('self-video').srcObject = media.tracks.video && new MediaStream([media.tracks.video]);
  session?.setMedia(media.status);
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

  // 棋手
  for (const [el, c] of [[$('player-top'), them], [$('player-me'), me]]) {
    el.dataset.color = c;
    el.classList.toggle('turn', seated && !d.over && d.turn === c);
  }
  $('presence').textContent = online ? '在线' : peer ? '离线' : '还没来';
  $('presence').dataset.on = online;
  $('link').textContent = room.connected || room.direct ? '' : '正在连接服务器…';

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
      actions.push(offer, button(sure ? '确定认输？' : '认输', askResign, sure ? 'danger' : ''));
    }
  }
  if ($('status').textContent !== status) $('status').textContent = status;
  const sig = actions.map((b) => b.textContent + b.className + b.disabled).join('|') + state.g + state.moves.length;
  if ($('actions').dataset.sig !== sig) {
    $('actions').dataset.sig = sig;
    $('actions').replaceChildren(...actions);
  }
  document.title = mine && peer ? `● 轮到你了` : TITLE;

  // 棋谱
  if ($('moves').childElementCount !== d.sans.length || $('moves').dataset.g !== String(state.g)) {
    $('moves').dataset.g = state.g;
    $('moves').replaceChildren(
      ...d.sans.map((san, i) => {
        const li = document.createElement('li');
        li.textContent = san;
        if (i % 2 === 0) li.dataset.n = `${i / 2 + 1}.`;
        return li;
      }),
    );
    $('moves').scrollTop = $('moves').scrollHeight;
  }

  // 视频
  const connected = call?.status === 'connected';
  const seeing = connected && peer?.media.cam;
  let text = '';
  if (full) text = '房间已满。如果是你自己换了设备，先关掉原来的页面。';
  else if (!peer) text = shareable ? '把链接发给对方，等对方加入' : `把房间码发给对方：${code}`;
  else if (!online) text = '对方离线了，回来后会自动接上';
  else if (call?.status === 'failed') text = '视频暂时连不上，还在重试。棋可以照常下。';
  else if (!connected) text = '正在连接视频…';
  else if (!peer.media.cam) text = peer.media.mic ? '对方没开摄像头，可以语音' : '对方没开摄像头和麦克风';
  $('remote-text').textContent = text;
  $('remote-cover').classList.toggle('clear', !!seeing);
  $('invite').hidden = !!peer || full;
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

async function keepAwake() {
  try {
    if (document.visibilityState === 'visible') await navigator.wakeLock?.request('screen');
  } catch {}
}

// ---- 事件 ----

$('enter').onclick = enter;
$('resume').onclick = () => {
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
  room.poke();
  session.sync();
  keepAwake();
});

// ---- 首页 ----

board.render(derive(freshState()), { color: 'w', active: null });
$('with-media').checked = store.get('chess:media') ?? true;
if (!shareable) $('invite').textContent = '复制房间码';
if (code) {
  $('lobby-text').textContent = '对方邀请你下一盘棋。点“加入对局”，浏览器询问时请允许使用摄像头和麦克风。';
  $('enter').textContent = '加入对局';
  $('join').hidden = true;
} else if (store.get(LAST_ROOM)) $('resume').hidden = false;
if (/MicroMessenger/i.test(navigator.userAgent)) {
  show($('lobby-notice'), '微信里可能无法视频。请点右上角的“···”，选择“在浏览器打开”。');
}
