import re, sys
marks = [(l.split()[2], l.split()[1]) for l in open(sys.argv[2]) if l.startswith('MARK')]
L = open(sys.argv[1]).read().split('\n')
data = {}
for l in L:
    m = re.search(r'^(\S+Z) .*summary="(.*?)" .*elapsed_secs=([0-9.e-]+)', l)
    if not m: continue
    ts = m.group(1)
    sect = 'pre'
    for t, name in marks:
        if ts >= t: sect = name
    data.setdefault(sect, []).append((float(m.group(3)) * 1000, m.group(2)))
for k, rows in data.items():
    print(f'## {k}: {len(rows)} statements, {sum(r[0] for r in rows):.1f} ms')
    for ms, s in sorted(rows, reverse=True)[:8]: print(f'   {ms:7.2f}  {s[:100]}')
