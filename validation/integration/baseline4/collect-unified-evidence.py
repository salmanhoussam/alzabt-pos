"""Read-only aggregation of exact archived CI evidence; no test or application execution."""
import collections,csv,hashlib,json,os,pathlib,re,subprocess,sys,tempfile,urllib.request,urllib.error,urllib.parse,zipfile
P=pathlib.Path
ROOT=P('validation/integration/baseline4')
CFG=json.loads((ROOT/'unified-evidence-register.json').read_text())
API='https://api.github.com/repos/salmanhoussam/alzabt-pos'
ANSI=re.compile(r'\x1b\[[0-9;]*[A-Za-z]')
def write(p,v):
    p.write_text(json.dumps(v,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
def read(p):
    return json.loads(p.read_text(encoding='utf-8-sig'))
def git(*args):
    return subprocess.check_output(['git',*args],text=True).strip()
def bind():
    head=git('rev-parse','HEAD')
    assert head==os.environ['GITHUB_SHA']==os.environ['WORKFLOW_SHA']
    assert os.environ['GITHUB_REPOSITORY']=='salmanhoussam/alzabt-pos'
    assert os.environ['GITHUB_EVENT_NAME']=='push'
    assert os.environ['GITHUB_REF']=='refs/heads/experiment/baseline4-unified-evidence-r1-20261215'
    assert git('rev-list','--parents','-n','1','HEAD')==head+' '+CFG['parent']
    assert git('rev-parse','HEAD^1^{tree}')==CFG['parentTree']
    expected=['.github/workflows/baseline4-unified-evidence-r1.yml',str(ROOT/'collect-unified-evidence.py'),str(ROOT/'unified-evidence-register.json')]
    assert git('diff','--name-status',CFG['parent'],'HEAD').splitlines()==['A\t'+x for x in sorted(expected)]
    for s in CFG['sourceStages']:
        for f in s['references']:
            assert git('rev-parse','HEAD:'+f['path'])==f['blob']
    return head
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        return None
def request(path):
    return urllib.request.Request(API+path,headers={'Authorization':'Bearer '+os.environ['GH_TOKEN'],'Accept':'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','User-Agent':'Baseline4-evidence-reader'})
def api(path):
    with urllib.request.urlopen(request(path),timeout=90) as r:
        return json.load(r)
def archive(a,target):
    # Separate authenticated API request from signed HTTPS download; never forward the token.
    opener=urllib.request.build_opener(NoRedirect())
    try:
        response=opener.open(request('/actions/artifacts/'+str(a['id'])+'/zip'),timeout=90)
    except urllib.error.HTTPError as e:
        if e.code not in (301,302,303,307,308): raise
        url=e.headers['Location']; e.close()
        assert urllib.parse.urlsplit(url).scheme=='https'
        response=urllib.request.urlopen(urllib.request.Request(url,headers={'User-Agent':'Baseline4-evidence-reader'}),timeout=120)
    h=hashlib.sha256()
    with response, target.open('xb') as out:
        while True:
            chunk=response.read(1024*1024)
            if not chunk: break
            h.update(chunk); out.write(chunk)
    assert h.hexdigest()==a['sha256'],a['name']
def read_text(data):
    return data.decode('utf-16') if data.startswith((b'\xff\xfe',b'\xfe\xff')) else data.decode('utf-8-sig',errors='replace')
SERVICE=json.loads((ROOT/'service-manifest.json').read_text())
service_of={p:g['id'] for g in SERVICE['groups'] for p in g['files']}
assert len(service_of)==321
TRACKED=git('ls-files').splitlines()
TEST_PATHS=[p for p in TRACKED if re.search(r'\.test\.[^.]+$',p)]
def source_path(name):
    n=name.replace('\\','/')
    matches=[p for p in TEST_PATHS if n==p or n.endswith('/'+p)]
    return matches[0] if len(matches)==1 else None
def row_source(s,a,member):
    if s['id']=='services' and a['name'] in {'b4-service-'+g['id'] for g in SERVICE['groups']} and member=='full.json':
        return 'canonical-service'
    if s['id']=='m5' and a['name']=='integration-regression' and member=='full.json':
        return 'm5-full-regression'
    if s['id']=='cumulative-reference' and a['name']=='baseline4-current-regression-r1' and member=='full.json':
        return 'cumulative-full-regression'
    if s['id']=='services' and a['name'].startswith('b4-mode-'):
        return 'fresh-shop-mode'
    if s['id']=='w4' and a['name']!='b4-w4-identity':
        return 'fresh-w4'
    if s['id']=='evaluators' and a['name']=='b4-control-r2d-recovery':
        return 'fresh-focused-recovery'
    if s['id']=='m5' and a['name']=='integration-database':
        return 'fresh-database'
    return 'source-specific-observation'
def collect(stage):
    head=bind()
    s=next(x for x in CFG['sourceStages'] if x['id']==stage)
    run=api('/actions/runs/'+str(s['run']))
    assert run['head_sha']==s['commit'] and run['status']=='completed' and run['conclusion']=='success' and run['run_attempt']==s['attempt']
    jobs=api('/actions/runs/'+str(s['run'])+'/attempts/'+str(s['attempt'])+'/jobs?per_page=100')
    assert jobs['total_count']==s['expectedJobs']==len(jobs['jobs'])
    assert all(j['conclusion']=='success' for j in jobs['jobs'])
    actual=api('/actions/runs/'+str(s['run'])+'/artifacts?per_page=100')
    assert actual['total_count']==len(s['artifacts'])==len(actual['artifacts'])
    assert {x['id'] for x in actual['artifacts']}=={x['id'] for x in s['artifacts']}
    out=P('evidence');out.mkdir()
    rows=[];tap=[];receipts=[];gate=None;reports=[]
    for a in s['artifacts']:
        m=next(x for x in actual['artifacts'] if x['id']==a['id'])
        assert m['name']==a['name'] and m['digest']=='sha256:'+a['sha256'] and not m['expired']
        with tempfile.TemporaryDirectory() as td:
            zpath=P(td)/'evidence.zip'; archive(a,zpath)
            with zipfile.ZipFile(zpath) as z:
                infos=z.infolist()
                assert len({i.filename for i in infos})==len(infos),a['name']
                members=[{'path':i.filename,'bytes':i.file_size,'crc32':format(i.CRC,'08x')} for i in infos if not i.is_dir()]
                receipts.append({'stage':stage,'run':s['run'],'commit':s['commit'],'artifact':a['id'],'name':a['name'],'sha256':a['sha256'],'archiveReverified':True,'testsReexecuted':False,'members':members})
                for i in infos:
                    if i.is_dir(): continue
                    member=i.filename
                    if a['name']==s['gate']['artifact'] and member==s['gate']['file']:
                        gate=json.loads(read_text(z.read(i)))
                    if member.lower().endswith('.json') and i.file_size<=64*1024*1024:
                        try: v=json.loads(read_text(z.read(i)))
                        except (ValueError,UnicodeError): continue
                        if not isinstance(v,dict) or not isinstance(v.get('testResults'),list): continue
                        typ=row_source(s,a,member)
                        report={'artifact':a['id'],'member':member,'kind':typ,'suites':len(v['testResults']),'total':v.get('numTotalTests'),'passed':v.get('numPassedTests'),'failed':v.get('numFailedTests'),'pending':v.get('numPendingTests')}
                        reports.append(report)
                        for suite in v['testResults']:
                            if not isinstance(suite,dict): continue
                            name=suite.get('name','')
                            if not isinstance(name,str): continue
                            path=source_path(name)
                            for test in suite.get('assertionResults',[]):
                                if not isinstance(test,dict): continue
                                rows.append({'stage':stage,'run':s['run'],'commit':s['commit'],'artifact':a['id'],'artifactName':a['name'],'member':member,'kind':typ,'sourceFile':path,'rawSuite':name,'fullName':test.get('fullName'),'status':test.get('status')})
                    elif member.lower().endswith(('.log','.txt','.tap')) and i.file_size<=32*1024*1024:
                        for line_no,line in enumerate(read_text(z.read(i)).splitlines(),1):
                            line=ANSI.sub('',line)
                            if re.match(r'^\s*(?:# Subtest:|(?:not )?ok \d+(?: -|$)|# (?:tests|pass|fail|skipped|cancelled|todo) \d+\s*$)',line):
                                tap.append({'stage':stage,'run':s['run'],'commit':s['commit'],'artifact':a['id'],'member':member,'line':line_no,'raw':line.strip()})
    assert isinstance(gate,dict) and gate.get(s['gate']['key'])==s['gate']['value'],stage
    if 'approval' in gate: assert gate['approval'] is False
    if 'accepted' in gate: assert gate['accepted'] is False
    write(out/'stage.json',{'stage':stage,'collectorCommit':head,'sourceCommit':s['commit'],'run':s['run'],'attempt':s['attempt'],'jobs':[{'id':j['id'],'name':j['name'],'conclusion':j['conclusion']} for j in jobs['jobs']],'gate':gate,'reports':reports,'receipts':receipts})
    write(out/'vitest-observations.json',rows)
    write(out/'tap-markers.json',tap)
    print(json.dumps({'stage':stage,'archiveCount':len(receipts),'vitestObservations':len(rows),'tapMarkers':len(tap),'gateVerified':True}))
def merge():
    head=bind()
    out=P('evidence');out.mkdir()
    stages=[];rows=[];tap=[]
    for s in CFG['sourceStages']:
        p=P('reports')/('b4-unified-'+s['id'])
        stage=read(p/'stage.json')
        assert stage['stage']==s['id'] and stage['collectorCommit']==head and stage['sourceCommit']==s['commit'] and stage['run']==s['run']
        assert len(stage['receipts'])==len(s['artifacts'])
        assert {(x['artifact'],x['sha256']) for x in stage['receipts']}=={(x['id'],x['sha256']) for x in s['artifacts']}
        stages.append(stage)
        rows.extend(read(p/'vitest-observations.json'));tap.extend(read(p/'tap-markers.json'))
    def exact(kind):
        result={}
        for r in rows:
            if r['kind']!=kind: continue
            key=(r['sourceFile'],r['fullName'])
            assert key[0] in service_of and isinstance(key[1],str) and key[1].strip() and key not in result,key
            assert r['status'] in ('passed','skipped'),r
            result[key]=r
        assert len(result)==4239 and len({k[0] for k in result})==321
        assert collections.Counter(r['status'] for r in result.values())=={'passed':4232,'skipped':7}
        return result
    canonical=exact('canonical-service')
    m5=exact('m5-full-regression')
    baseline=exact('cumulative-full-regression')
    assert canonical.keys()==m5.keys()==baseline.keys()
    assert all(canonical[k]['status']==m5[k]['status']==baseline[k]['status'] for k in canonical)
    for k,r in canonical.items(): assert r['artifactName']=='b4-service-'+service_of[k[0]]
    observed=collections.defaultdict(list)
    for r in rows:
        key=(r['sourceFile'],r['fullName'])
        if key in canonical:
            r['canonicalIdentityMatched']=True
            observed[key].append({k:r[k] for k in ('stage','run','commit','artifact','member','kind','status')})
        else:
            r['canonicalIdentityMatched']=False
    table=[]
    for (p,n),r in sorted(canonical.items()):
        table.append({'service':service_of[p],'file':p,'fullName':n,'status':r['status'],'observations':observed[(p,n)]})
    counts={}
    for g in SERVICE['groups']:
        c=collections.Counter(t['status'] for t in table if t['service']==g['id'])
        counts[g['id']]={'suites':len(g['files']),'passed':c['passed'],'skipped':c['skipped']}
    skip=[t for t in table if t['status']=='skipped']
    refs=[]
    for s in CFG['sourceStages']:
        for f in s['references']:
            refs.append({'stage':s['id'],**f,'contents':json.loads(P(f['path']).read_text())})
    write(out/'application-test-index.json',table)
    with (out/'application-test-index.csv').open('w',encoding='utf-8-sig',newline='') as stream:
        w=csv.writer(stream);w.writerow(['service','file','fullName','status','observations','canonicalRun','canonicalArtifact'])
        for t in table:
            c=canonical[(t['file'],t['fullName'])]
            w.writerow([t['service'],t['file'],t['fullName'],t['status'],len(t['observations']),c['run'],c['artifact']])
    write(out/'service-counts.json',counts)
    write(out/'vitest-observations.json',rows)
    write(out/'tap-markers.json',tap)
    write(out/'stage-evidence.json',stages)
    write(out/'source-classifications.json',refs)
    write(out/'known-skips.json',skip)
    n=sum(len(s['receipts']) for s in stages)
    j=sum(len(s['jobs']) for s in stages)
    report={'collectionPass':True,'approval':False,'collectorCommit':head,'sourceStages':len(stages),'sourceJobs':j,'archiveReceipts':n,'canonicalApplication':{'suites':321,'identities':4239,'passed':4232,'skipped':7,'failed':0,'threeReportsExactIdentityAndStatusParity':True},'vitestObservationRows':len(rows),'tapMarkerRows':len(tap),'knownAuditRefusals':4,'countsScope':'Only canonical application identities are deduplicated. Other observations and TAP markers are not unique-test totals. Source classifications and original artifacts remain authoritative for non-Vitest tests.','historicalFailedRuns':CFG['historicalFailedRuns'],'open':CFG['open'],'runtime':'NOT RUN','installer':'NOT BUILT'}
    write(out/'unified-gate.json',report)
    lines=['# Baseline4 unified evidence collection','',f"Verified {len(stages)} source stages, {j} jobs, {n} artifact archives.",'','## Canonical application inventory','','| Service | Suites | Passed | Skipped |','|---|---:|---:|---:|']
    for name,c in counts.items(): lines.append(f"| {name} | {c['suites']} | {c['passed']} | {c['skipped']} |")
    lines+=['','321 suites; 4232 passed; 7 skipped; 0 failed. Exact identity and status parity across Service Matrix, M5 and cumulative reference.','','## Evidence sources','','| Stage | Run | Jobs | Archives |','|---|---:|---:|---:|']
    for s in stages: lines.append(f"| {s['stage']} | {s['run']} | {len(s['jobs'])} | {len(s['receipts'])} |")
    lines+=['','## Open observations and exclusions','']+['- '+x for x in CFG['open']]+['','No new application tests executed. No acceptance, runtime, installation or publication.']
    (out/'UNIFIED-EVIDENCE.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
    print(json.dumps(report,ensure_ascii=False))
if __name__=='__main__':
    if sys.argv[1]=='merge': merge()
    else: collect(sys.argv[1])
