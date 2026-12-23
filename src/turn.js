// 可选的视频中继 (TURN)。只需一方填写，临时凭据会通过加密通道发给对方。
const KEY = 'chess:turn';

export const loadTurn = () => {
  try {
    return JSON.parse(localStorage.getItem(KEY));
  } catch {
    return null;
  }
};

export const saveTurn = (v) => (v ? localStorage.setItem(KEY, JSON.stringify(v)) : localStorage.removeItem(KEY));

/** 过滤成浏览器一定能接受的形式。端口 53 会被浏览器拦截，只会拖慢连接。 */
export function cleanIce(list) {
  const out = [];
  for (const s of Array.isArray(list) ? list.slice(0, 6) : []) {
    const urls = [s?.urls ?? []].flat().filter((u) => typeof u === 'string' && /^turns?:[\w.-]+(:\d+)?(\?transport=(udp|tcp))?$/.test(u) && !/:53(\?|$)/.test(u));
    if (urls.length && typeof s.username === 'string' && typeof s.credential === 'string') {
      out.push({ urls: urls.slice(0, 6), username: s.username, credential: s.credential });
    }
  }
  return out;
}

export async function resolveTurn(v) {
  if (!v) return [];
  if (v.kind === 'cloudflare') {
    const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(v.id)}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${v.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: 86400 }),
    });
    if (!res.ok) throw new Error(`Cloudflare 返回 ${res.status}`);
    return cleanIce([(await res.json()).iceServers].flat());
  }
  const urls = v.urls.split(/[\s,]+/).filter(Boolean).map((u) => (/^turns?:/.test(u) ? u : `turn:${u}`));
  const list = cleanIce([{ urls, username: v.username, credential: v.credential }]);
  if (!list.length) throw new Error('地址格式不对，例如 turn:example.com:3478');
  return list;
}
