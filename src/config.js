// 这里的服务器都从中国大陆的家用网络实测过可达性，数据见 README。
export const defaults = {
  // 公共 MQTT 中继：两人碰头、交换视频信令、传棋步。同时连全部，任意一个通就能玩。
  // 中继只看得到随机主题名和密文。
  relays: [
    { url: 'wss://broker.emqx.io:8084/mqtt' },
    { url: 'wss://public.cloud.shiftr.io', username: 'public', password: 'public' },
    { url: 'wss://mqtt-dashboard.com:8884/mqtt' }, // 不太稳定，只当备用
  ],
  // STUN 只用来发现自己的公网地址，不经过任何音视频数据。
  iceServers: [
    { urls: 'stun:stun.miwifi.com:3478' },
    { urls: 'stun:stun.chat.bilibili.com:3478' },
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
  iceTransportPolicy: 'all',
  connectMs: 15_000, // 视频多久没连上算失败；失败后会一直重试
};

export const config = { ...defaults, ...globalThis.__CHESS_CONFIG__ };
