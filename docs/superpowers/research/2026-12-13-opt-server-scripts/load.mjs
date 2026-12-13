// Load generator for a local pulse-app-server. Node 22 (global WebSocket + fetch).
// usage: node load.mjs BASE_URL SERVER_PID [phases...]
// phases: ready gw sends history search builds reads all
import fs from 'node:fs';

const BASE = process.argv[2];
const PID = process.argv[3];
const PHASES = process.argv.slice(4).length ? process.argv.slice(4) : ['all'];
const META = JSON.parse(fs.readFileSync(new URL('./seed-meta.json', import.meta.url)));
const USERS = Object.entries(META.users).map(([name, u]) => ({ name, ...u }));
const WS = BASE.replace('http', 'ws') + '/gateway';
const out = { phases: {} };

// ---- process sampling
const CLK = 100, PAGE = 4096;
let samples = [];
function sample() {
  try {
    const st = fs.readFileSync(`/proc/${PID}/stat`, 'utf8').split(') ')[1].split(' ');
    const cpu = (Number(st[11]) + Number(st[12])) / CLK; // utime+stime seconds
    const rss = Number(fs.readFileSync(`/proc/${PID}/statm`, 'utf8').split(' ')[1]) * PAGE;
    const threads = Number(st[17]);
    samples.push({ t: performance.now(), cpu, rss, threads });
  } catch {}
}
const sampler = setInterval(sample, 250);
sample();
function window(label, fromT) {
  const s = samples.filter(x => x.t >= fromT);
  if (s.length < 2) return {};
  const a = s[0], b = s[s.length - 1];
  return {
    cpu_s: +(b.cpu - a.cpu).toFixed(2),
    cpu_pct: +(100 * (b.cpu - a.cpu) / ((b.t - a.t) / 1000)).toFixed(1),
    rss_start_mb: +(a.rss / 1e6).toFixed(1),
    rss_peak_mb: +(Math.max(...s.map(x => x.rss)) / 1e6).toFixed(1),
    rss_end_mb: +(b.rss / 1e6).toFixed(1),
    threads: b.threads,
  };
}

const pct = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return +s[Math.min(s.length - 1, Math.floor(p / 100 * s.length))].toFixed(2); };
const stats = (arr) => ({ n: arr.length, p50: pct(arr, 50), p95: pct(arr, 95), p99: pct(arr, 99), max: pct(arr, 100) });

let ipSeq = 1;
async function api(user, method, path, body) {
  const t = performance.now();
  const r = await fetch(BASE + path, {
    method,
    headers: { authorization: `Bearer ${user.token}`, 'content-type': 'application/json', 'x-pulse-protocol': '5', 'x-forwarded-for': `10.9.${ipSeq % 250}.${(ipSeq++ % 250) + 1}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const txt = await r.text();
  const ms = performance.now() - t;
  if (r.status >= 400) throw Object.assign(new Error(`${method} ${path} -> ${r.status} ${txt.slice(0, 200)}`), { status: r.status });
  return { ms, bytes: txt.length, json: txt ? (() => { try { return JSON.parse(txt); } catch { return null; } })() : null };
}

function connect(user, onEvent) {
  return new Promise((resolve, reject) => {
    const t = performance.now();
    // a distinct "client IP" per socket keeps the per-IP gateway limit out of the way
    const ws = new WebSocket(WS, { headers: { 'x-forwarded-for': `10.8.${ipSeq % 250}.${(ipSeq++ % 250) + 1}` } });
    let ready = false;
    ws.onopen = () => ws.send(JSON.stringify({ op: 'Hello', d: { token: user.token, client_version: 5 } }));
    ws.onmessage = (m) => {
      if (!ready) {
        ready = true;
        const f = JSON.parse(m.data);
        if (f.op !== 'Ready') return reject(new Error('expected Ready, got ' + m.data.slice(0, 100)));
        const sizes = {};
        for (const [k, v] of Object.entries(f.d)) sizes[k] = JSON.stringify(v ?? null).length;
        const hb = setInterval(() => ws.readyState === 1 && ws.send('{"op":"Heartbeat"}'), 20000);
        ws.addEventListener('close', () => clearInterval(hb));
        resolve({ ws, ms: performance.now() - t, bytes: m.data.length, sizes });
        return;
      }
      onEvent?.(m.data);
    };
    ws.onerror = (e) => reject(new Error('ws error ' + (e.message || '')));
    ws.onclose = (e) => { if (!ready) reject(new Error('closed before Ready ' + e.code + ' ' + e.reason)); };
  });
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const chans = META.channels;
const textCh = chans.filter(c => c.kind === 'text');
const busy = textCh.slice(0, 3);
const builds = chans.filter(c => c.kind === 'builds');
const words = ['raid', 'build', 'boss loot', 'deadlock', 'pizza', 'lag', 'factorio', 'crash fix', 'gg', 'tonight'];
const alex = USERS[0];

async function phaseReady() {
  const t0 = performance.now();
  const times = [], bytes = [];
  let sizes;
  for (let i = 0; i < 20; i++) {
    const c = await connect(alex);
    times.push(c.ms); bytes.push(c.bytes); sizes = c.sizes;
    c.ws.close();
    await sleep(100);
  }
  // also a user in one server only
  const small = [];
  for (let i = 0; i < 10; i++) { const c = await connect(USERS[25]); small.push(c.ms); c.ws.close(); await sleep(100); }
  out.phases.ready = { alex_all_3_servers: { ...stats(times), bytes: bytes[0], parts: sizes }, user26_one_server: stats(small), proc: window('ready', t0) };
}

let sockets = [];
let evCount = 0, evBytes = 0;
const fanout = []; // ms from send start to event arrival at each socket
const pending = new Map(); // content tag -> t0
async function phaseGw(n = 100) {
  const t0 = performance.now();
  const times = [];
  // the reconnect herd: everyone at once (8 per user cap: 100 sockets over 30 users = up to 4 each)
  const ps = [];
  for (let i = 0; i < n; i++) {
    const u = USERS[i % USERS.length];
    ps.push(connect(u, (data) => {
      evCount++; evBytes += data.length;
      const m = data.match(/"content":"(lt-[0-9]+)/);
      if (m && pending.has(m[1])) fanout.push(performance.now() - pending.get(m[1]));
    }).then(c => { times.push(c.ms); sockets.push(c.ws); return c; }));
  }
  const res = await Promise.allSettled(ps);
  const failed = res.filter(r => r.status === 'rejected').map(r => r.reason.message);
  await sleep(2000);
  out.phases.gw_herd = { sockets: sockets.length, failed: failed.length, first_fail: failed[0], ready_ms: stats(times), proc: window('gw', t0) };
}

let tagSeq = 0;
async function phaseSends(rounds = 4) {
  const t0 = performance.now();
  const lat = []; let errors = 0, limited = 0;
  fanout.length = 0; evCount = 0;
  // each of 30 users sends `rounds` bursts of 5 into the busy channels of server 1, concurrently
  for (let r = 0; r < rounds; r++) {
    await Promise.all(USERS.map(async (u, i) => {
      for (let k = 0; k < 5; k++) {
        const ch = busy[(i + k) % busy.length];
        const tag = `lt-${++tagSeq}`;
        pending.set(tag, performance.now());
        try {
          const content = (k % 4 === 0 ? `${tag} @${USERS[(i + 1) % 30].name} ` : `${tag} `) + words[k % words.length];
          const res = await api(u, 'POST', `/channels/${ch.id}/messages`, { content, nonce: `n-${tag}` });
          lat.push(res.ms);
        } catch (e) { if (e.status === 429) limited++; else { errors++; if (errors < 3) console.error(e.message); } }
      }
    }));
    await sleep(1500);
  }
  await sleep(1000);
  out.phases.sends = { send_ms: stats(lat), errors, limited, fanout_ms: stats(fanout), events_received: evCount, proc: window('sends', t0) };
}

async function phaseHistory() {
  const t0 = performance.now();
  const lat = [], bytes = [];
  await Promise.all(USERS.slice(0, 20).map(async (u, i) => {
    const ch = textCh[i % textCh.length];
    if (!ch.members.includes(u.id)) return;
    let before = null;
    for (let p = 0; p < 15; p++) {
      const r = await api(u, 'GET', `/channels/${ch.id}/messages?limit=50${before ? '&before=' + before : ''}`);
      lat.push(r.ms); bytes.push(r.bytes);
      if (!r.json?.length) break;
      before = r.json[r.json.length - 1].id;
    }
  }));
  // deep jump: around an old message
  out.phases.history = { page_ms: stats(lat), page_bytes_p50: pct(bytes, 50), proc: window('history', t0) };
}

async function phaseSearch() {
  const t0 = performance.now();
  const srv = [], every = [], conv = [], filt = [];
  await Promise.all(USERS.slice(0, 20).map(async (u, i) => {
    for (let k = 0; k < 4; k++) {
      const w = encodeURIComponent(words[(i + k) % words.length]);
      try { srv.push((await api(u, 'GET', `/servers/${META.servers[0]}/search?q=${w}`)).ms); } catch (e) { console.error(e.message); }
      try { filt.push((await api(u, 'GET', `/servers/${META.servers[0]}/search?from=${USERS[(i + 3) % 30].id}&has=media`)).ms); } catch (e) { console.error(e.message); }
      await sleep(600);
    }
    try { every.push((await api(u, 'GET', `/search?q=${encodeURIComponent(words[i % words.length])}`)).ms); } catch (e) { console.error(e.message); }
  }));
  const dms = chans.filter(c => c.kind === 'dm');
  for (const d of dms.slice(0, 10)) {
    const u = USERS.find(x => x.id === d.members[0]);
    try { conv.push((await api(u, 'GET', `/channels/${d.id}/search?q=game`)).ms); } catch (e) { console.error(e.message); }
  }
  out.phases.search = { server_q: stats(srv), server_from_has_media: stats(filt), everywhere: stats(every), dm_q: stats(conv), proc: window('search', t0) };
}

async function phaseBuilds() {
  const t0 = performance.now();
  const r = { newest: [], updated: [], comments: [], title: [], facets: [], facets_q: [], q: [], search: [], deep: [] };
  const ch = builds[0];
  await Promise.all(USERS.slice(0, 20).map(async (u, i) => {
    for (const sort of ['newest', 'updated', 'comments', 'title']) {
      let before = null, key = null;
      for (let p = 0; p < 3; p++) {
        const q = `/channels/${ch.id}/builds?sort=${sort}${before ? `&before=${before}` : ''}`;
        const res = await api(u, 'GET', q);
        r[sort].push(res.ms);
        if (!res.json?.length) break;
        before = res.json[res.json.length - 1].id;
      }
    }
    r.facets.push((await api(u, 'GET', `/channels/${ch.id}/builds/facets`)).ms);
    r.facets_q.push((await api(u, 'GET', `/channels/${ch.id}/builds/facets?q=build`)).ms);
    r.q.push((await api(u, 'GET', `/channels/${ch.id}/builds?q=${words[i % words.length].split(' ')[0]}`)).ms);
    try { r.search.push((await api(u, 'GET', `/builds/search?q=${words[i % words.length].split(' ')[0]}`)).ms); } catch (e) { console.error(e.message); }
  }));
  // deep page in newest order (older client without before_key, comments sort)
  out.phases.builds = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, stats(v)]));
  out.phases.builds.proc = window('builds', t0);
}

async function phaseReads() {
  const t0 = performance.now();
  const lat = [];
  await Promise.all(USERS.map(async (u, i) => {
    for (const ch of textCh.filter(c => c.members.includes(u.id)).slice(0, 6)) {
      const page = await api(u, 'GET', `/channels/${ch.id}/messages?limit=1`);
      const id = page.json?.[0]?.id; if (!id) continue;
      try { lat.push((await api(u, 'POST', `/channels/${ch.id}/read`, { message_id: id })).ms); } catch (e) { console.error(e.message); }
    }
  }));
  out.phases.reads = { mark_read_ms: stats(lat), proc: window('reads', t0) };
}

const all = PHASES.includes('all');
const t00 = performance.now();
try {
  if (all || PHASES.includes('ready')) await phaseReady();
  if (all || PHASES.includes('gw')) await phaseGw(Number(process.env.SOCKETS || 100));
  if (all || PHASES.includes('sends')) await phaseSends();
  if (all || PHASES.includes('history')) await phaseHistory();
  if (all || PHASES.includes('search')) await phaseSearch();
  if (all || PHASES.includes('builds')) await phaseBuilds();
  if (all || PHASES.includes('reads')) await phaseReads();
  if (all || PHASES.includes('idle')) { const t = performance.now(); await sleep(10000); out.phases.idle_with_sockets = window('idle', t); }
} finally {
  out.total = window('total', t00);
  out.rss_timeline_mb = samples.filter((_, i) => i % 8 === 0).map(s => +(s.rss / 1e6).toFixed(1));
  for (const s of sockets) s.close();
  await sleep(500);
  clearInterval(sampler);
  console.log(JSON.stringify(out, null, 1));
}
