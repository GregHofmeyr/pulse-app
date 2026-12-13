// trace helper: alex + sam online; sam sends (plain, then mentioning alex), alex marks read. /health markers cut the log.
import fs from 'node:fs';
const META = JSON.parse(fs.readFileSync(new URL('./seed-meta.json', import.meta.url)));
const BASE = process.argv[2];
const ch = META.channels[0].id;
const H = (u) => ({ authorization: `Bearer ${u.token}`, 'content-type': 'application/json' });
const mark = async (s) => console.log('MARK', s, new Date().toISOString());
function connect(u) { return new Promise((res, rej) => { const t = performance.now(); const ws = new WebSocket(BASE.replace('http', 'ws') + '/gateway');
  ws.onopen = () => ws.send(JSON.stringify({ op: 'Hello', d: { token: u.token, client_version: 5 } }));
  let r = false; ws.onmessage = (m) => { if (!r) { r = true; console.log('ready', (performance.now() - t).toFixed(1)); res(ws); } }; ws.onerror = rej; }); }
const alex = META.users.alex, sam = META.users.sam;
await mark('ready'); const a = await connect(alex); const s = await connect(sam);
await new Promise(r => setTimeout(r, 1500));
for (const [name, content] of [['send_plain', 'hello there'], ['send_mention', '@alex look at this']]) {
  await mark(name + '_start'); let t = performance.now();
  const r = await fetch(`${BASE}/channels/${ch}/messages`, { method: 'POST', headers: H(sam), body: JSON.stringify({ content, nonce: 'n' + Math.random() }) });
  const m = await r.json(); console.log(name, (performance.now() - t).toFixed(1), r.status);
  await new Promise(r => setTimeout(r, 1500)); await mark(name + '_end');
  globalThis.last = m.id;
}
await mark('read_start'); let t = performance.now();
const r = await fetch(`${BASE}/channels/${ch}/read`, { method: 'POST', headers: H(alex), body: JSON.stringify({ message_id: globalThis.last }) });
console.log('read', (performance.now() - t).toFixed(1), r.status);
await new Promise(r => setTimeout(r, 1500)); await mark('read_end');
a.close(); s.close();
