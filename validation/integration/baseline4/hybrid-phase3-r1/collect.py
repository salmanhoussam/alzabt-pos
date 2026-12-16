"""Hybrid phase 3: collect all exact archives, reconstruct canonical raw report parity; no product approval."""
import collections,csv,hashlib,importlib.util,json,os,pathlib,re,subprocess,sys,tempfile,zipfile
P=pathlib.Path
ROOT=P('validation/integration/baseline4')
HERE=ROOT/'hybrid-phase3-r1'
CFG=json.loads((HERE/'register.json').read_text(encoding='utf-8'))
EXPECTED=[".github/workflows/baseline4-windows-hybrid-phase3-r1.yml","validation/integration/baseline4/hybrid-phase3-r1/ADMISSION.md","validation/integration/baseline4/hybrid-phase3-r1/collect.py","validation/integration/baseline4/hybrid-phase3-r1/register.json"]
def load(name,path):
    spec=importlib.util.spec_from_file_location(name,path);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
m=load('original_collector',ROOT/'collect-unified-evidence.py')
h=load('original_hybrid_parser',ROOT/'hybrid-r1/compare.py')
def git(*args):return subprocess.check_output(['git',*args],text=True).strip()
def bind():
    head=git('rev-parse','HEAD')
    assert head==os.environ['GITHUB_SHA']==os.environ['WORKFLOW_SHA']
    assert os.environ['GITHUB_REPOSITORY']=='salmanhoussam/alzabt-pos' and os.environ['GITHUB_REF']=='refs/heads/experiment/baseline4-windows-hybrid-phase3-r1-20261216'
    assert os.environ['GITHUB_EVENT_NAME']=='push' and os.environ['RUNNER_ENVIRONMENT']=='github-hosted'
    assert os.environ['RUNNER_OS']=='Windows' and os.environ['RUNNER_ARCH']=='X64'
    assert git('rev-list','--parents','-n','1','HEAD')==head+' '+CFG['parent']
    assert git('rev-parse','HEAD^1^{tree}')==CFG['parentTree']
    assert git('diff','--name-status',CFG['parent'],'HEAD').splitlines()==['A\t'+x for x in EXPECTED]
    for p,s in {'src':'7b64905f5889500a1b2da5827d89ed347aa05f8c','tests':'688fc5a925d19db30c635cb918da10494038152f','tests-privileged':'f0fe9492d7c65a99c66fe722bcebc8d547303c19','package.json':'bcf36d94a5641073f38fdbdc8cb1fad7f77867f6','package-lock.json':'4f9001452ed7e79cda0a1fa2213d83bcb544c660'}.items():assert git('rev-parse','HEAD:'+p)==s,p
    assert hashlib.sha256(P('package-lock.json').read_bytes()).hexdigest()=='03ce0d490009c99ef7b574a528d30153f589b93b47d954badfce1a9b3e4731c5'
    return head
def read(p):return json.loads(p.read_text(encoding='utf-8-sig'))
def write(p,v):p.write_text(json.dumps(v,ensure_ascii=True,indent=2)+'\n',encoding='utf-8')
def zread(z,n):return json.loads(m.read_text(z.read(n)))
def rows(idx):return [{'file':p,'fullName':n,'status':v} for (p,n),v in sorted(idx.items())]
def index(rows):
    i={(r['file'],r['fullName']):r['status'] for r in rows}
    assert len(i)==len(rows)==4239 and len({p for p,n in i})==321
    assert collections.Counter(i.values())=={'passed':4232,'skipped':7}
    return i
groups={g['id']:g['files'] for g in read(ROOT/'service-manifest.json')['groups']}
files=[p for ps in groups.values() for p in ps]
assert len(files)==len(set(files))==321
def check_zip(z):
    assert len(z.namelist())==len(set(z.namelist()))
    assert z.testzip() is None
    for i in z.infolist():
        p=pathlib.PurePosixPath(i.filename)
        assert not p.is_absolute() and '..' not in p.parts and '\\' not in i.filename and ':' not in i.filename
def validate_gate(s,v):
    sid=s['id']
    assert v['commit']==s['commit'] and str(v['run'])==str(s['run']) and str(v['attempt'])=='1' and v['approval'] is False
    assert v['strictQualification']=='FAIL-KNOWN-SKIPS'
    if sid in ('a','b','c'):
        assert v['mode']==sid.upper() and v['tree']==s['tree']
        assert v['freshApplicationParity'] is True and v['canonical']=={'identities':4239,'files':321,'counts':{'passed':4232,'skipped':7}}
        assert v['historicalArchiveReceipts']==92 and v['historicalJobs']==91 and v['historicalTestsReexecuted'] is False
        assert not v['missing'] and not v['added'] and not v['changed']
        assert v['phase1Pass'] is (sid!='c')
        if sid=='c':
            assert v['fullReferenceParity'] is True and v['fullMatrixParity'] is True and v['environmentParity'] is False
            env=v['runnerEnvironments']
            assert len(env)==14 and {k for k,x in env.items() if x['image']=='20261213.394.1'}=={'identity-audit','shared-ui'}
            assert collections.Counter(x['image'] for x in env.values())=={'20261207.389.1':12,'20261213.394.1':2}
            assert {x['node'] for x in env.values()}=={'v22.23.4'} and {x['npm'] for x in env.values()}=={'10.9.9'}
    else:
        assert v['phase'+sid+'Pass'] is True and v['ownerContinuationApproved'] is True and v['priorEnvironmentParity'] is False
        if sid=='2a':
            g=v['gates'];assert g['b4-component-gate']['componentReproofPass'] is True
            assert len(g['b4-component-gate']['groups'])==6 and sum(x['passed'] for x in g['b4-component-gate']['groups'])==127
            assert g['b4-deferred-gate']['collectionPass'] is True and len(g['b4-deferred-gate']['lanes'])==11
            assert g['b4-control-gate']['collectionPass'] is True and len(g['b4-control-gate']['evaluators'])==6
        elif sid=='2b1':
            c=v['evidence']['comparison'];assert c['pass'] is True and len(c['added'])==62 and len(c['unresolved'])==7
            assert not c['missing'] and not c['changed'] and not c['newNonpassing']
            assert v['evidence']['toolchain']['collectionPass'] is True
        elif sid=='2b2':
            assert v['unitControls']==37 and v['cliControls']==10 and v['freshApplicationTestsExecuted'] is False
            assert set(v['historicalReplays'])=={'m5','cumulative'}
            for x in v['historicalReplays'].values():
                assert x['comparisonComplete'] is True and x['classifications']=={'unchanged-pass':4232,'unchanged-skip':7} and x['undeclaredDeltas']==x['adverseDeltas']==0
        elif sid=='2c':
            b=v['evidence']['build']['observations'];p=v['evidence']['payload']['observations']
            assert b['artifactByteParity'] is True and b['compiledFiles']==329
            assert p['freshCompileFiles']==329 and p['freshCompileIdentical']==328 and p['freshCompileChanged']==['dist/build-info.json']
            assert p['currentCompileCommit']==s['commit'] and p['outerFiles']==140 and p['asarFiles']==569 and p['compiledMatched']==281 and p['findings']==0 and p['freshPackaging'] is False and p['executableReplayExact'] is True
    assert v['runtime']=='NOT RUN' and v['installer']=='NOT BUILT'
def collect(sid):
    head=bind();s=next(x for x in CFG['stages'] if x['id']==sid)
    assert git('rev-parse',s['commit']+'^{tree}')==s['tree']
    r=m.api('/actions/runs/'+str(s['run']))
    assert r['head_sha']==s['commit'] and r['run_attempt']==1 and r['status']=='completed' and r['conclusion']==s['conclusion']
    j=m.api('/actions/runs/'+str(s['run'])+'/attempts/1/jobs?per_page=100')
    assert j['total_count']==len(s['jobs'])==len(j['jobs'])
    assert sorted([{k:x[k] for k in ('id','name','conclusion')} for x in j['jobs']],key=lambda x:x['id'])==s['jobs']
    a=m.api('/actions/runs/'+str(s['run'])+'/artifacts?per_page=100')
    assert a['total_count']==len(s['artifacts'])==len(a['artifacts'])
    assert {x['id'] for x in a['artifacts']}=={x['id'] for x in s['artifacts']}
    receipts=[];gate=None;indices={};matrix={};reported={};reports=[];observations=[];tap=[]
    for spec in s['artifacts']:
        meta=next(x for x in a['artifacts'] if x['id']==spec['id'])
        assert meta['name']==spec['name'] and meta['digest']=='sha256:'+spec['sha256'] and meta['size_in_bytes']==spec['bytes'] and not meta['expired']
        name=spec['name']
        with tempfile.TemporaryDirectory() as td:
            p=P(td)/'source.zip';m.archive(spec,p)
            assert p.stat().st_size==spec['bytes']
            with zipfile.ZipFile(p) as z:
                check_zip(z)
                members=[{'path':i.filename,'bytes':i.file_size,'crc32':format(i.CRC,'08x')} for i in z.infolist() if not i.is_dir()]
                receipts.append({'stage':sid,'run':s['run'],'commit':s['commit'],'artifact':spec['id'],'name':name,'sha256':spec['sha256'],'archiveReverified':True,'testsReexecuted':False,'members':members})
                if name==s['gate']:
                    gate=zread(z,s['member'])
                    if sid in ('a','b','c'):
                        for n in ('application-test-index.json','fresh-index.json')+ (('full-index.json',) if sid=='c' else ()):
                            reported[n]=rows(index(zread(z,n)))
                kind=None; service=None
                if sid in ('a','c') and name=='ab-full':kind='full'
                elif sid in ('b','c') and name.startswith('b4-service-') and name[11:] in groups:kind='matrix';service=name[11:]
                elif sid=='2b1' and name=='integration-regression':kind='full'
                if kind:
                    identity=zread(z,'report-identity.json' if sid=='2b1' else 'identity.json')
                    assert identity['commit']==s['commit'] and identity['tree']==s['tree'] and str(identity['runId'])==str(s['run']) and str(identity['attempt'])=='1' and identity['node']=='v22.23.4'
                    assert m.read_text(z.read('full.exit.txt' if sid=='2b1' else 'exit.txt')).strip()=='0'
                    if service:
                        assert identity['service']==service and service not in matrix
                        matrix[service]=rows_for(h.fresh_report(zread(z,'full.json'),groups[service]))
                    else:
                        assert 'full' not in indices
                        indices['full']=rows_for(h.fresh_report(zread(z,'full.json'),files))
                for info in z.infolist():
                    if info.is_dir():continue
                    n=info.filename
                    if n.lower().endswith('.json') and info.file_size<=64*1024*1024:
                        try:v=zread(z,n)
                        except (ValueError,UnicodeError):continue
                        if not isinstance(v,dict) or not isinstance(v.get('testResults'),list):continue
                        reports.append({'stage':sid,'artifact':spec['id'],'member':n,'suites':len(v['testResults']),'total':v.get('numTotalTests'),'passed':v.get('numPassedTests'),'failed':v.get('numFailedTests'),'pending':v.get('numPendingTests')})
                        for suite in v['testResults']:
                            if not isinstance(suite,dict):continue
                            raw=suite.get('name','')
                            if not isinstance(raw,str):continue
                            for t in suite.get('assertionResults',[]):
                                if isinstance(t,dict):observations.append({'stage':sid,'artifact':spec['id'],'member':n,'sourceFile':m.source_path(raw),'rawSuite':raw,'fullName':t.get('fullName'),'status':t.get('status')})
                    elif n.lower().endswith(('.log','.txt','.tap')) and info.file_size<=32*1024*1024:
                        for line_no,line in enumerate(m.read_text(z.read(info)).splitlines(),1):
                            line=m.ANSI.sub('',line)
                            if re.match(r'^\s*(?:# Subtest:|(?:not )?ok \d+(?: -|$)|# (?:tests|pass|fail|skipped|cancelled|todo) \d+\s*$)',line):
                                tap.append({'stage':sid,'artifact':spec['id'],'member':n,'line':line_no,'raw':line.strip()})
    assert gate is not None;validate_gate(s,gate)
    if sid in ('b','c'):
        assert set(matrix)==set(groups)
        indices['matrix']=rows(index([r for part in matrix.values() for r in part]))
    assert set(indices)==({'full'} if sid in ('a','2b1') else {'matrix'} if sid=='b' else {'full','matrix'} if sid=='c' else set())
    if sid in ('a','b','c'):
        assert all(index(v)==index(reported['application-test-index.json']) for v in indices.values())
        assert index(reported['fresh-index.json'])==index(reported['application-test-index.json'])
        if sid=='c':assert index(reported['full-index.json'])==index(indices['full'])
    out=P('evidence');out.mkdir(exist_ok=True)
    write(out/'stage.json',{'stage':sid,'collectorCommit':head,'sourceCommit':s['commit'],'run':s['run'],'jobs':s['jobs'],'gate':gate,'receipts':receipts,'canonicalIndices':indices,'reports':reports})
    write(out/'vitest-observations.json',observations);write(out/'tap-markers.json',tap)
    print(json.dumps({'stage':sid,'archiveReceipts':len(receipts),'jobs':len(s['jobs']),'reports':len(reports),'observationRows':len(observations),'tapRows':len(tap),'gateVerified':True}))
def rows_for(idx):
    return [{'file':p,'fullName':n,'status':v} for (p,n),v in sorted(idx.items())]
def merge():
    head=bind();out=P('evidence');out.mkdir(exist_ok=True)
    stage_records=[];all_receipts=[];all_observations=[];all_tap=[];indices={}
    for s in CFG['stages']:
        p=P('reports')/('hybrid-stage-'+s['id']);v=read(p/'stage.json')
        assert v['stage']==s['id'] and v['collectorCommit']==head and v['sourceCommit']==s['commit'] and v['run']==s['run'] and v['jobs']==s['jobs']
        assert len(v['receipts'])==len(s['artifacts'])
        assert {(x['artifact'],x['name'],x['sha256']) for x in v['receipts']}=={(x['id'],x['name'],x['sha256']) for x in s['artifacts']}
        validate_gate(s,v['gate'])
        for k,r in v['canonicalIndices'].items():indices[s['id']+'-'+k]=index(r)
        stage_records.append(v);all_receipts.extend(v['receipts']);all_observations.extend(read(p/'vitest-observations.json'));all_tap.extend(read(p/'tap-markers.json'))
    assert len(all_receipts)==len({x['artifact'] for x in all_receipts})==160
    assert sum(len(s['jobs']) for s in stage_records)==159
    failed=[j for s in stage_records for j in s['jobs'] if j['conclusion']!='success']
    assert len(failed)==1 and failed[0]['id']==153059132789
    ref=CFG['reference'];r=m.api('/actions/runs/'+str(ref['run']));assert r['head_sha']==ref['commit'] and r['status']=='completed' and r['conclusion']=='success'
    a=m.api('/actions/artifacts/'+str(ref['id']))
    assert a['name']==ref['name'] and a['digest']=='sha256:'+ref['sha256'] and not a['expired'] and a['workflow_run']['id']==ref['run'] and a['workflow_run']['head_sha']==ref['commit']
    with tempfile.TemporaryDirectory() as td:
        f=P(td)/'reference.zip';m.archive(ref,f)
        with zipfile.ZipFile(f) as z:
            check_zip(z);canonical=index(zread(z,'application-test-index.json'));old=zread(z,'unified-gate.json')
            assert old['collectionPass'] is True and old['approval'] is False and old['archiveReceipts']==92 and old['sourceJobs']==91
            historical=zread(z,'stage-evidence.json')
            historical_receipts=[x for s in historical for x in s['receipts']]
            assert len(historical_receipts)==len({x['artifact'] for x in historical_receipts})==92
            assert {(x['artifact'],x['sha256']) for x in historical_receipts}=={(a['id'],a['sha256']) for s in m.CFG['sourceStages'] for a in s['artifacts']}
            for n in ('known-skips.json','source-classifications.json','service-counts.json','stage-evidence.json','unified-gate.json'):
                (out/('historical-'+n)).write_bytes(z.read(n))
    assert set(indices)=={'a-full','b-matrix','c-full','c-matrix','2b1-full'}
    assert all(i==canonical for i in indices.values())
    assert not ({x['artifact'] for x in historical_receipts}&{x['artifact'] for x in all_receipts})
    write(out/'application-test-index.json',rows(canonical))
    write(out/'source-stage-evidence.json',stage_records)
    write(out/'archive-receipts.json',all_receipts)
    write(out/'vitest-observations.json',all_observations);write(out/'tap-markers.json',all_tap)
    with (out/'application-test-index.csv').open('w',newline='',encoding='utf-8') as f:
        w=csv.DictWriter(f,fieldnames=['file','fullName','status']);w.writeheader();w.writerows(rows(canonical))
    result={'phase3Pass':True,'hybridEvidenceScopeComplete':True,'commit':head,'tree':git('rev-parse','HEAD^{tree}'),'run':os.environ['GITHUB_RUN_ID'],'attempt':os.environ['GITHUB_RUN_ATTEMPT'],'newSourceRuns':7,'newSourceJobs':159,'successfulSourceJobs':158,'failedSourceJobs':failed,'newArchivesReverified':160,'historicalArchiveReceiptsRetained':92,'historicalSourceJobs':91,'referenceArchiveReverified':True,'historicalArchivesReDownloadedInPhase3':False,'freshCanonicalReportsCompared':sorted(indices),'canonicalIdentities':4239,'canonicalFiles':321,'passed':4232,'skipped':7,'failed':0,'allCanonicalIdentityAndStatusParity':True,'newVitestObservationRows':len(all_observations),'newTapMarkerRows':len(all_tap),'countsAreNotAdditiveUniqueTests':True,'priorPhase1Pass':False,'priorEnvironmentParity':False,'ownerContinuationApproved':True,'strictQualification':'FAIL-KNOWN-SKIPS','knownAuditRefusals':4,'independentReview':'PENDING','approval':False,'productAcceptance':'HELD','freshProductTestsExecutedByPhase3':False,'runtime':'NOT RUN','installer':'NOT BUILT','open':old['open']+['Independent engineering review','Formal E1 stress qualification held','No current fresh packaging or runtime admission']}
    write(out/'hybrid-unified-verdict.json',result);print(json.dumps(result))
    (out/'SUMMARY.md').write_text('# Hybrid phase 3 evidence only / NOT PRODUCT ACCEPTANCE\n\n'+json.dumps(result,indent=2)+'\n',encoding='utf-8')
if __name__=='__main__':
    if sys.argv[1]=='collect':collect(sys.argv[2])
    elif sys.argv[1]=='merge':merge()
    else:raise SystemExit('bad command')
