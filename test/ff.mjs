import { startBroker } from './broker.mjs';
import { browser, pair, seesVideo } from './browser.mjs';
const init = (mode) => `
  const R = RTCPeerConnection; globalThis.RTCPeerConnection = class extends R { constructor(...a) { super(...a); globalThis.__pc = this; } };
  if (${mode === 'nored'}) RTCRtpTransceiver.prototype.setCodecPreferences = undefined;
  if (${mode === 'nosound'}) localStorage.setItem('chess:sound', 'false');
`;
for (const mode of ['now', 'nored', 'nosound']) {
  const broker = await startBroker();
  const t = Date.now();
  const [a, b] = await pair(broker, { init: init(mode) }, { init: init(mode) });
  await Promise.all([seesVideo(a), seesVideo(b)]);
  console.log(`== ${mode} 看到画面 ${Date.now() - t}ms`);
  for (const p of [a, b]) {
    const probe = () => p.evaluate(async () => {
      const el = document.getElementById('remote-audio');
      const o = { paused: el.paused, tracks: el.srcObject?.getAudioTracks().map((t) => [t.readyState, t.muted, t.enabled]) };
      for (const r of (await __pc.getStats()).values()) {
        if (r.type === 'inbound-rtp' && r.kind === 'audio') Object.assign(o, { recv: r.bytesReceived, level: r.audioLevel, energy: r.totalAudioEnergy, samples: r.totalSamplesReceived, concealed: r.concealedSamples });
        if (r.type === 'outbound-rtp' && r.kind === 'audio') o.sent = r.bytesSent;
        if (r.type === 'media-source' && r.kind === 'audio') o.src = r.audioLevel;
        if (r.type === 'codec') (o.codecs ??= []).push(r.mimeType + ' ' + (r.sdpFmtpLine ?? ''));
      }
      if (!globalThis.__c) {
        const t0 = performance.now(); globalThis.__c = new AudioContext(); o.create = Math.round(performance.now() - t0);
        globalThis.__n = __c.createAnalyser(); __c.createMediaStreamSource(el.srcObject).connect(__n);
        globalThis.__osc = __c.createOscillator(); globalThis.__n2 = __c.createAnalyser(); __osc.connect(__n2); __osc.start();
        globalThis.__n3 = __c.createAnalyser(); const s = document.getElementById('self-video').srcObject; if (s?.getAudioTracks().length) __c.createMediaStreamSource(s).connect(__n3);
      }
      const peak = (n) => { const d = new Float32Array(n.fftSize); n.getFloatTimeDomainData(d); return Math.max(...d.map(Math.abs)); };
      o.ctx = [__c.state, +__c.currentTime.toFixed(2), 'remote', peak(__n), 'osc', peak(__n2)];
      return o;
    });
    await probe(); await p.waitForTimeout(3000); console.log(JSON.stringify(await probe()));
  }
  console.log((await a.evaluate(() => RTCRtpReceiver.getCapabilities('audio').codecs.map((c) => c.mimeType))).join());
  await a.context().close(); await b.context().close();
}
await browser.close(); process.exit();
