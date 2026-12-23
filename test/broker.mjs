// 测试用的本地 MQTT-over-WebSocket 服务器。
import http from 'node:http';
import { Aedes } from 'aedes';
import { WebSocketServer, createWebSocketStream } from 'ws';

export async function startBroker({ port = 0, username, password } = {}) {
  const broker = await Aedes.createBroker();
  if (username) broker.authenticate = (c, u, p, cb) => cb(null, u === username && p?.toString() === password);
  const server = http.createServer();
  const wss = new WebSocketServer({ server, handleProtocols: (set) => (set.has('mqtt') ? 'mqtt' : false) });
  wss.on('connection', (ws, req) => {
    const stream = createWebSocketStream(ws);
    stream.on('error', () => {});
    broker.handle(stream, req);
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  port = server.address().port;
  return {
    port,
    url: `ws://127.0.0.1:${port}/mqtt`,
    async stop() {
      wss.clients.forEach((c) => c.terminate());
      await new Promise((r) => server.close(r));
      await new Promise((r) => broker.close(r));
    },
  };
}
