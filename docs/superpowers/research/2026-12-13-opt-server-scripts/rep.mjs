import fs from 'node:fs';
const META = JSON.parse(fs.readFileSync(new URL('./seed-meta.json', import.meta.url)));
const BASE = process.argv[2]; const srv = META.servers[0];
const users = Object.values(META.users);
for (const q of ['raid', 'gg', 'boss loot', 'xyzzy']) {
  const ts = [];
  for (let i = 0; i < 10; i++) { const u = users[i]; const t = performance.now(); const r = await fetch(`${BASE}/servers/${srv}/search?q=${encodeURIComponent(q)}`, { headers: { authorization: `Bearer ${u.token}` } }); const txt = await r.text(); ts.push(performance.now() - t); if (i == 0) console.log(q, r.status, txt.length); }
  ts.sort((a, b) => a - b); console.log(q, 'p50', ts[5].toFixed(1), 'min', ts[0].toFixed(1));
}
