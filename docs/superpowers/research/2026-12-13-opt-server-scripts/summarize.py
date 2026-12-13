import json, sys
for f in sys.argv[1:]:
    d=json.load(open(f)); print('#####', f)
    for k,v in d['phases'].items():
        if k=='ready': v={'alex':{x:v['alex_all_3_servers'][x] for x in ['n','p50','p95','bytes']},'u26':{x:v['user26_one_server'][x] for x in ['p50','p95']},'proc':v['proc']}
        print(k, json.dumps(v))
    print('total',d['total'])
