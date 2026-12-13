import fs from 'node:fs';
const META = JSON.parse(fs.readFileSync(new URL('./seed-meta.json', import.meta.url)));
const BASE = process.argv[2];
for (const who of ['alex']) { const u = META.users[who];
  console.log('MARK', who, new Date().toISOString());
  await new Promise((res) => { const t = performance.now(); const ws = new WebSocket(BASE.replace('http', 'ws') + '/gateway');
    ws.onopen = () => ws.send(JSON.stringify({ op: 'Hello', d: { token: u.token, client_version: 5 } }));
    ws.onmessage = (m) => { console.log('ready', who, (performance.now() - t).toFixed(1)); ws.close(); setTimeout(res, 500); }; }); }
console.log('MARK end', new Date().toISOString());
