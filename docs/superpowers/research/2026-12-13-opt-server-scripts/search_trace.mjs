import fs from 'node:fs';
const META = JSON.parse(fs.readFileSync(new URL('./seed-meta.json', import.meta.url)));
const BASE = process.argv[2]; const alex = META.users.alex;
const b = META.channels.filter(c => c.kind === 'builds')[0].id, srv = META.servers[0];
const sam = META.users.kim.id;
const calls = [['srv_q', `/servers/${srv}/search?q=raid`], ['srv_from_media', `/servers/${srv}/search?from=${sam}&has=media`],
 ['b_newest', `/channels/${b}/builds`], ['b_updated', `/channels/${b}/builds?sort=updated`], ['b_comments', `/channels/${b}/builds?sort=comments`],
 ['b_title', `/channels/${b}/builds?sort=title`], ['b_facets', `/channels/${b}/builds/facets`], ['b_facets_q', `/channels/${b}/builds/facets?q=build`],
 ['b_q', `/channels/${b}/builds?q=raid`], ['b_search', `/builds/search?q=raid`], ['hist', `/channels/${META.channels[0].id}/messages?limit=50`]];
for (const [n, p] of calls) {
  console.log('MARK', n, new Date().toISOString());
  const t = performance.now(); const r = await fetch(BASE + p, { headers: { authorization: `Bearer ${alex.token}` } }); const txt = await r.text();
  console.log(n, r.status, (performance.now() - t).toFixed(1), 'ms', txt.length, 'B');
  await new Promise(r => setTimeout(r, 300));
}
console.log('MARK end', new Date().toISOString());
