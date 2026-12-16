"""Offline structural validation of the B5-01 inventory; no CI or product execution."""
import csv,json,pathlib,collections
p=pathlib.Path(__file__).parent
v=json.loads((p/'source-inventory.json').read_text(encoding='utf-8'))
r=v['crosswalk'];d=v['definitions'];s=v['sources']
assert len(s)==8 and len(d)==74 and len(r)==167
assert len({x['jobId'] for x in r})==167
assert collections.Counter(x['conclusion'] for x in r)=={'success':166,'failure':1}
assert next(x for x in r if x['conclusion']=='failure')['jobId']==153059132789
assert len({a['id'] for x in s for a in x['artifacts']})==168
assert sum(len(x['artifacts']) for x in s)==168
assert {j['jobId'] for x in d for j in x['instances']}=={x['jobId'] for x in r}
assert all(x['target'] and x['requirement'] and x['disposition'] for x in r)
assert all(x['workflowBlob'] and x['lines'][0]<=x['lines'][1] for x in d)
with (p/'source-job-crosswalk.csv').open(encoding='utf-8',newline='') as f: c=list(csv.DictReader(f))
assert len(c)==len(r)
assert all(a=={k:str(b[k]) for k in a} for a,b in zip(c,r))
print('B5-01 structure PASS: 8 runs, 74 definitions, 167 instances, 168 archives; no fresh execution')
