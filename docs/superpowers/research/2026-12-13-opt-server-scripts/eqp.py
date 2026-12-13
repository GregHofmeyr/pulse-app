#!/usr/bin/env python3
"""EXPLAIN QUERY PLAN + timing for SQL files. usage: eqp.py DB file.sql [file.sql...]
Each .sql file: first line `-- params: <json list>` (strings starting with $ are looked up in VARS), then the SQL."""
import json, sqlite3, sys, time
VARS = json.load(open('/tmp/pulse-night/server-opt/vars.json'))
db = sqlite3.connect(f'file:{sys.argv[1]}?mode=ro', uri=True)
for f in sys.argv[2:]:
    src = open(f).read()
    first, sql = src.split('\n', 1)
    params = [VARS.get(p[1:], p) if isinstance(p, str) and p.startswith('$') else p for p in json.loads(first.split(':', 1)[1])]
    # sqlx numbered params (?5) work in sqlite3 too, but then all must be passed in order
    plan = db.execute('EXPLAIN QUERY PLAN ' + sql, params).fetchall()
    best = 1e9
    for _ in range(3):
        t = time.perf_counter(); rows = db.execute(sql, params).fetchall(); best = min(best, time.perf_counter() - t)
    print(f'=== {f}: {best*1000:.1f} ms, {len(rows)} rows')
    for (id_, parent, _, detail) in plan:
        print('   ', id_, parent, detail)
