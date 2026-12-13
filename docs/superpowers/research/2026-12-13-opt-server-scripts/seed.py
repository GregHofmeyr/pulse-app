#!/usr/bin/env python3
"""Seed a migrated Pulse SQLite DB with a large, realistic-ish dataset.

usage: seed.py DB_PATH [--messages N]
Writes tokens for every user to tokens.json next to this script (token -> sha256 stored in sessions).
"""
import hashlib, json, os, random, sqlite3, sys, time

random.seed(42)
DB = sys.argv[1]
N_MSG = int(sys.argv[sys.argv.index('--messages') + 1]) if '--messages' in sys.argv else 300_000
HERE = os.path.dirname(os.path.abspath(__file__))

CROCK = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
def ulid(ms):
    v = (ms << 80) | random.getrandbits(80)
    s = []
    for _ in range(26):
        s.append(CROCK[v & 31]); v >>= 5
    return ''.join(reversed(s))

def stamp(ms):
    t = time.gmtime(ms // 1000)
    return time.strftime('%Y-%m-%dT%H:%M:%S', t) + '.%03dZ' % (ms % 1000)

NOW = int(time.time() * 1000)
START = NOW - 730 * 86400 * 1000  # two years of history

db = sqlite3.connect(DB)
db.execute('PRAGMA foreign_keys=OFF')
db.execute('PRAGMA journal_mode=WAL')
db.execute('PRAGMA synchronous=OFF')
c = db.cursor()

# ---- users + sessions
names = ['alex', 'sam', 'kim', 'jo'] + [f'user{i:02d}' for i in range(5, 31)]
users = []
tokens = {}
for i, n in enumerate(names):
    uid = ulid(START + i)
    users.append(uid)
    c.execute("INSERT INTO users (id, username, password_hash, created_at, display_name, last_seen_at) VALUES (?,?,?,?,?,?)",
              (uid, n, 'x', stamp(START + i), n.capitalize(), stamp(NOW - 3600_000)))
    tok = f'loadtest-token-{n}-' + hashlib.sha256(n.encode()).hexdigest()[:20]
    tokens[n] = {'id': uid, 'token': tok}
    c.execute("INSERT INTO sessions (token_hash, user_id, created_at, last_used_at, expires_at) VALUES (?,?,?,?,?)",
              (hashlib.sha256(tok.encode()).hexdigest(), uid, stamp(NOW), stamp(NOW), stamp(NOW + 80 * 86400_000)))

# ---- servers
server_defs = [('Main', users[:30]), ('Games', users[:20]), ('Small', users[:12])]
servers = []
for si, (sname, members) in enumerate(server_defs):
    sid = ulid(START + 1000 + si)
    servers.append((sid, members))
    c.execute("INSERT INTO servers (id, name, created_by, created_at) VALUES (?,?,?,?)", (sid, sname, members[0], stamp(START + 1000)))
    for u in members:
        c.execute("INSERT INTO server_members (server_id, user_id, joined_at) VALUES (?,?,?)", (sid, u, stamp(START + 2000)))

# ---- channels (13 per server: 8 text, 2 voice, quotes, clips, builds) = 39 + DMs/groups
channels = []  # (id, server_id or None, kind, members, weight)
for si, (sid, members) in enumerate(servers):
    kinds = ['text'] * 8 + ['voice'] * 2 + ['quotes', 'clips', 'builds']
    for pos, k in enumerate(kinds):
        cid = ulid(START + 3000 + si * 100 + pos)
        c.execute("INSERT INTO channels (id, server_id, kind, name, position, created_at) VALUES (?,?,?,?,?,?)",
                  (cid, sid, k, f'{k}-{pos}', pos, stamp(START + 3000)))
        # chat weight: a few busy text channels, voice chat a little, no plain messages in quotes/clips/builds
        w = {'text': [40, 20, 10, 6, 4, 3, 2, 1][pos] if k == 'text' else 0, 'voice': 1}.get(k, 0)
        if si > 0:
            w = w * (0.5 if si == 1 else 0.25)
        channels.append((cid, sid, k, members, w))
# 15 1:1 DMs among the first 10 users + 4 groups
dm_pairs = set()
while len(dm_pairs) < 15:
    a, b = random.sample(users[:10], 2)
    dm_pairs.add(tuple(sorted((a, b))))
for i, (a, b) in enumerate(sorted(dm_pairs)):
    cid = ulid(START + 5000 + i)
    c.execute("INSERT INTO channels (id, server_id, kind, name, position, created_at) VALUES (?,?,?,?,?,?)",
              (cid, None, 'dm', None, 0, stamp(START + 5000)))
    for u in (a, b):
        c.execute("INSERT INTO channel_members (channel_id, user_id, added_at) VALUES (?,?,?)", (cid, u, stamp(START + 5000)))
    channels.append((cid, None, 'dm', [a, b], 2))
for i in range(4):
    cid = ulid(START + 6000 + i)
    mem = random.sample(users[:12], 5)
    c.execute("INSERT INTO channels (id, server_id, kind, name, position, created_at) VALUES (?,?,?,?,?,?)",
              (cid, None, 'group', f'group {i}', 0, stamp(START + 6000)))
    for u in mem:
        c.execute("INSERT INTO channel_members (channel_id, user_id, added_by, added_at) VALUES (?,?,?,?)", (cid, u, mem[0], stamp(START + 6000)))
    channels.append((cid, None, 'group', mem, 3))

WORDS = ('the a to and of is in it you that for on with this was are have be at not but so just like what '
         'game play tonight raid build boss loot patch server lag ping voice stream clip quote lol nice gg wp '
         'deadlock dota valorant elden ring factorio minecraft pizza beer friday weekend movie music spotify '
         'meeting work tired sleep coffee tomorrow later anyone online join queue rank ladder hero item skill '
         'tree damage armor shield speed crit mana cooldown ultimate support carry jungle mid lane farm push '
         'retreat ward smoke rotation strat meta nerf buff update release bug crash fix restart install '
         'download fps graphics settings monitor mouse keyboard headset mic audio echo noise').split()

def sentence():
    n = random.choice([2, 3, 4, 5, 6, 8, 10, 14, 20])
    return ' '.join(random.choice(WORDS) for _ in range(n))

EMOJI = ['👍', '😂', '❤️', '🔥', '😮', '🎉', 'gg', '💀']

# ---- messages, spread over two years in id order
chat = [ch for ch in channels if ch[4] > 0]
weights = [ch[4] for ch in chat]
times = sorted(random.randint(START + 10_000, NOW - 60_000) for _ in range(N_MSG))
msg_rows, mention_rows, reaction_rows = [], [], []
by_channel = {ch[0]: [] for ch in channels}
for ms in times:
    ch = random.choices(chat, weights)[0]
    cid, sid, kind, members, _ = ch
    author = random.choice(members)
    mid = ulid(ms)
    content = sentence()
    reply = None
    if by_channel[cid] and random.random() < 0.06:
        reply = random.choice(by_channel[cid][-200:])
    mentioned = []
    if random.random() < 0.04:
        mentioned = random.sample([m for m in members if m != author], k=min(len(members) - 1, random.choice([1, 1, 2])))
        content = ' '.join('@' + names[users.index(m)] for m in mentioned) + ' ' + content
    deleted = stamp(ms + 1000) if random.random() < 0.01 else None
    msg_rows.append((mid, cid, author, 'normal', '' if deleted else content, reply, stamp(ms), deleted))
    by_channel[cid].append(mid)
    for m in mentioned:
        mention_rows.append((mid, m, 1))
    if random.random() < 0.10:
        for e in random.sample(EMOJI, k=random.choice([1, 1, 2, 3, 4])):
            for u in random.sample(members, k=min(len(members), random.choice([1, 1, 2, 3, 5]))):
                reaction_rows.append((mid, u, e, stamp(ms + 5000)))

t0 = time.time()
c.executemany("INSERT INTO messages (id, channel_id, author_id, kind, content, reply_to_id, created_at, deleted_at) VALUES (?,?,?,?,?,?,?,?)", msg_rows)
c.executemany("INSERT OR IGNORE INTO mentions (message_id, user_id, explicit) VALUES (?,?,?)", mention_rows)
c.executemany("INSERT OR IGNORE INTO reactions (message_id, user_id, emoji, created_at) VALUES (?,?,?,?)", reaction_rows)
print(f'messages {len(msg_rows)} mentions {len(mention_rows)} reactions {len(reaction_rows)} in {time.time()-t0:.1f}s')

# ---- builds: 5k across the three builds channels, ~25 games per server, plus comment threads
build_chs = [ch for ch in channels if ch[2] == 'builds']
games = {}
for si, (sid, members) in enumerate(servers):
    games[sid] = []
    for g in range(25):
        gid = ulid(START + 7000 + si * 100 + g)
        gname = f'{random.choice(WORDS).capitalize()} {random.choice(WORDS).capitalize()} {g}'
        c.execute("INSERT INTO games (id, server_id, name, name_key, created_by, created_at) VALUES (?,?,?,?,?,?)",
                  (gid, sid, gname, gname.lower(), members[0], stamp(START + 7000)))
        games[sid].append(gid)
build_rows, bmsg, comments, atts = [], [], [], []
btimes = sorted(random.randint(START + 20_000, NOW - 60_000) for _ in range(5000))
for ms in btimes:
    ch = random.choices(build_chs, [6, 3, 1])[0]
    cid, sid, _, members, _ = ch
    mid = ulid(ms)
    author = random.choice(members)
    title = f'{random.choice(WORDS)} {random.choice(WORDS)} build'
    notes = sentence() + ' ' + sentence()
    gid = random.choice(games[sid] + [None])
    archived = random.random() < 0.2
    bmsg.append((mid, cid, author, 'normal', f'{title}\n{notes}', None, stamp(ms), None))
    build_rows.append((mid, cid, title, gid, notes, 0, stamp(ms + 1000) if archived else None, author if archived else None,
                       stamp(ms + 3600_000) if random.random() < 0.3 else None))
    # comments: a thread under some builds
    for k in range(random.choice([0, 0, 0, 1, 2, 5])):
        cms = ms + (k + 1) * 60_000
        comments.append((ulid(cms), cid, random.choice(members), 'normal', sentence(), None, stamp(cms), None, mid))
c.executemany("INSERT INTO messages (id, channel_id, author_id, kind, content, reply_to_id, created_at, deleted_at) VALUES (?,?,?,?,?,?,?,?)", bmsg)
c.executemany("INSERT INTO builds (message_id, channel_id, title, game_id, notes, quick_drop, archived_at, archived_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?)", build_rows)
c.executemany("INSERT INTO messages (id, channel_id, author_id, kind, content, reply_to_id, created_at, deleted_at, thread_root_id) VALUES (?,?,?,?,?,?,?,?,?)", comments)
print(f'builds {len(build_rows)} comments {len(comments)}')

# ---- attachments on ~4% of chat messages
for (mid, cid, author, _, _, _, created, deleted) in random.sample(msg_rows, k=len(msg_rows) // 25):
    for p in range(random.choice([1, 1, 1, 2, 4])):
        aid = ulid(START + random.randint(0, 10**9))
        kind = random.choice(['image', 'image', 'image', 'video', 'file'])
        atts.append((aid, f'att/{aid}', author, cid, mid, p, f'file{p}.{"png" if kind=="image" else "mp4" if kind=="video" else "zip"}',
                     'image/png' if kind == 'image' else 'video/mp4' if kind == 'video' else 'application/zip', kind,
                     random.randint(10_000, 20_000_000), 1280 if kind != 'file' else None, 720 if kind != 'file' else None, created))
c.executemany("INSERT INTO attachments (id, key, user_id, channel_id, message_id, position, name, content_type, kind, size, width, height, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", atts)
print(f'attachments {len(atts)}')

# ---- read states: every member of every channel; most close to the end, ~20% far behind, some never caught up
rs = []
for (cid, sid, kind, members, _) in channels:
    ids = by_channel[cid]
    for u in members:
        if not ids:
            rs.append((u, cid, None)); continue
        r = random.random()
        if r < 0.6:
            point = ids[-1 - random.randint(0, min(5, len(ids) - 1))]
        elif r < 0.85:
            point = ids[max(0, len(ids) - 1 - random.randint(10, 500))]
        else:
            point = ids[max(0, len(ids) - 1 - random.randint(2000, 40000))]
        rs.append((u, cid, point))
c.executemany("INSERT INTO read_states (user_id, channel_id, last_read_message_id) VALUES (?,?,?)", rs)
print(f'read_states {len(rs)}')

db.commit()
db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
db.close()
meta = {'users': tokens, 'servers': [s for s, _ in servers],
        'channels': [{'id': ch[0], 'server': ch[1], 'kind': ch[2], 'members': ch[3], 'weight': ch[4]} for ch in channels],
        'games': games}
json.dump(meta, open(os.path.join(HERE, 'seed-meta.json'), 'w'), indent=1)
print('ok')
