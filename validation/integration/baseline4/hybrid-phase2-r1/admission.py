"""Phase 2A read-only admission; owner continuation is not a green rewrite."""
import collections, hashlib, importlib.util, json, os, pathlib, subprocess, tempfile, zipfile
P=pathlib.Path
PARENT='af746babf5d54a776b357fada4d1b2acdef06ef2'
TREE='b9731ddd32b786a55eea33e50cdbc402db336faa'
EXPECTED=[".github/workflows/baseline4-windows-hybrid-phase2-r1.yml","validation/integration/baseline4/hybrid-phase2-r1/ADMISSION.md","validation/integration/baseline4/hybrid-phase2-r1/admission.py"]
ROOT=P('validation/integration/baseline4')
REPO='salmanhoussam/alzabt-pos'
BRANCH='refs/heads/experiment/baseline4-windows-hybrid-phase2-r1-20261216'
PRIOR_RUN=49684272388
PRIOR_ARTIFACT=16950091168
DIGEST='2975a3182d8d4a75972df90f4befd019063cc2159d7dc814e2936293575be226'
def git(*args):
    return subprocess.check_output(['git',*args],text=True).strip()
def bind():
    head=git('rev-parse','HEAD')
    assert head==os.environ['GITHUB_SHA']==os.environ['WORKFLOW_SHA']
    assert os.environ['GITHUB_REPOSITORY']==REPO and os.environ['GITHUB_REF']==BRANCH
    assert os.environ['GITHUB_EVENT_NAME']=='push' and os.environ['RUNNER_ENVIRONMENT']=='github-hosted'
    assert os.environ['RUNNER_OS']=='Windows' and os.environ['RUNNER_ARCH']=='X64'
    assert git('rev-list','--parents','-n','1','HEAD')==head+' '+PARENT
    assert git('rev-parse','HEAD^1^{tree}')==TREE
    assert git('diff','--name-status',PARENT,'HEAD').splitlines()==['A\t'+x for x in EXPECTED]
    for path,sha in {'src':'7b64905f5889500a1b2da5827d89ed347aa05f8c','tests':'688fc5a925d19db30c635cb918da10494038152f','tests-privileged':'f0fe9492d7c65a99c66fe722bcebc8d547303c19','package.json':'bcf36d94a5641073f38fdbdc8cb1fad7f77867f6','package-lock.json':'4f9001452ed7e79cda0a1fa2213d83bcb544c660'}.items():
        assert git('rev-parse','HEAD:'+path)==sha,path
    assert hashlib.sha256(P('package-lock.json').read_bytes()).hexdigest()=='03ce0d490009c99ef7b574a528d30153f589b93b47d954badfce1a9b3e4731c5'
    return head
def write(name,data):
    out=P('evidence');out.mkdir(exist_ok=True)
    (out/name).write_text(json.dumps(data,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(data))
def admission():
    head=bind()
    spec=importlib.util.spec_from_file_location('frozen_collector',ROOT/'collect-unified-evidence.py')
    m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
    r=m.api('/actions/runs/'+str(PRIOR_RUN))
    assert r['head_sha']==PARENT and r['run_attempt']==1 and r['status']=='completed' and r['conclusion']=='failure'
    jobs=m.api('/actions/runs/'+str(PRIOR_RUN)+'/attempts/1/jobs?per_page=100')
    assert jobs['total_count']==len(jobs['jobs'])==43
    failed=[j for j in jobs['jobs'] if j['conclusion']!='success']
    assert len(failed)==1 and failed[0]['id']==153059132789 and failed[0]['conclusion']=='failure'
    a=m.api('/actions/artifacts/'+str(PRIOR_ARTIFACT))
    assert a['digest']=='sha256:'+DIGEST and a['name']=='hybrid-phase1-verdict' and not a['expired']
    assert a['workflow_run']['id']==PRIOR_RUN and a['workflow_run']['head_sha']==PARENT
    with tempfile.TemporaryDirectory() as td:
        p=P(td)/'prior.zip';m.archive({'id':PRIOR_ARTIFACT,'sha256':DIGEST,'name':a['name']},p)
        with zipfile.ZipFile(p) as z:
            assert z.testzip() is None and len(z.namelist())==len(set(z.namelist()))
            v=json.loads(z.read('ab-verdict.json'))
            assert v['commit']==PARENT and v['tree']==TREE and v['run']==str(PRIOR_RUN) and v['attempt']=='1'
            assert all(v[k] is True for k in ('freshApplicationParity','fullReferenceParity','fullMatrixParity'))
            assert all(v[k] is False for k in ('environmentParity','phase1Pass','completeABScope','approval'))
            assert v['strictQualification']=='FAIL-KNOWN-SKIPS' and v['historicalArchiveReceipts']==92 and v['historicalJobs']==91
            assert all(x=='success' for x in v['jobs'].values())
            assert all(v[k]==[] for k in ('missing','added','changed','fullMatrixMissing','fullMatrixAdded','fullMatrixChanged'))
            assert v['canonical']=={'identities':4239,'files':321,'counts':{'passed':4232,'skipped':7}}
            env=v['runnerEnvironments']
            assert len(env)==14 and {k for k,x in env.items() if x['image']=='20261213.394.1'}=={'identity-audit','shared-ui'}
            assert collections.Counter(x['image'] for x in env.values())=={'20261207.389.1':12,'20261213.394.1':2}
            assert {x['node'] for x in env.values()}=={'v22.23.4'} and {x['npm'] for x in env.values()}=={'10.9.9'}
            def index(name):
                rows=json.loads(z.read(name));i={(x['file'],x['fullName']):x['status'] for x in rows};assert len(rows)==len(i)==4239;return i
            assert index('application-test-index.json')==index('full-index.json')==index('fresh-index.json')
    write('admission.json',{'commit':head,'priorCommit':PARENT,'priorRun':PRIOR_RUN,'priorArtifact':PRIOR_ARTIFACT,'priorSha256':DIGEST,'priorConclusion':'failure','priorPhase1Pass':False,'functionalParity':True,'environmentParity':False,'ownerContinuationApproved':True,'scope':'Phase 2A only','approval':False,'strictQualification':'FAIL-KNOWN-SKIPS','runtime':'NOT RUN','installer':'NOT BUILT'})
def final():
    head=bind();results={k:v['result'] for k,v in json.loads(os.environ['RESULTS']).items()}
    ok=set(results)=={'identity','component-gate','deferred-gate','evaluator-gate'} and all(v=='success' for v in results.values())
    gates={}
    if ok:
        for name,key in [('b4-component-gate','componentReproofPass'),('b4-deferred-gate','collectionPass'),('b4-control-gate','collectionPass')]:
            g=json.loads((P('reports')/name/'gate.json').read_text(encoding='utf-8-sig'))
            assert g[key] is True and g['approval'] is False and g['knownApplicationSkips']==7 and g['expectedAuditRefusals']==4
            gates[name]=g
    write('phase2a-verdict.json',{'phase2aPass':ok,'commit':head,'run':os.environ['GITHUB_RUN_ID'],'attempt':os.environ['GITHUB_RUN_ATTEMPT'],'jobs':results,'gates':gates,'priorRun':PRIOR_RUN,'priorPhase1Pass':False,'priorFunctionalParity':True,'priorEnvironmentParity':False,'ownerContinuationApproved':True,'approval':False,'strictQualification':'FAIL-KNOWN-SKIPS','completeHybridScope':False,'pendingFresh':['M5 paired baseline and comparator','toolchain C1-C4','application build','offline payload reproof','Windows offline regression engine controls'],'runtime':'NOT RUN','installer':'NOT BUILT'})
    assert ok
if __name__=='__main__':
    import sys
    assert sys.argv[1] in ('admission','final')
    globals()[sys.argv[1]]()
