"""Scoped admission of phase 2A and phase 2B-1 evidence."""
import hashlib,importlib.util,json,os,pathlib,subprocess,tempfile,zipfile
P=pathlib.Path
PARENT='2584bd51123c12b7df66bc3e747bd2ecd8c0f6d1'
TREE='5a4043f01b4d870848dbec91f14f4f4026de5589'
ROOT=P('validation/integration/baseline4')
EXPECTED=[".github/workflows/baseline4-windows-hybrid-phase2b-r1.yml","validation/integration/baseline4/hybrid-phase2b-r1/ADMISSION.md","validation/integration/baseline4/hybrid-phase2b-r1/admission.py"]
def git(*args):
    return subprocess.check_output(['git',*args],text=True).strip()
def bind():
    head=git('rev-parse','HEAD')
    assert head==os.environ['GITHUB_SHA']==os.environ['WORKFLOW_SHA']
    assert os.environ['GITHUB_REPOSITORY']=='salmanhoussam/alzabt-pos' and os.environ['GITHUB_REF']=='refs/heads/experiment/baseline4-windows-hybrid-phase2b-r1-20261216'
    assert os.environ['GITHUB_EVENT_NAME']=='push' and os.environ['RUNNER_ENVIRONMENT']=='github-hosted'
    assert os.environ['RUNNER_OS']=='Windows' and os.environ['RUNNER_ARCH']=='X64'
    assert git('rev-list','--parents','-n','1','HEAD')==head+' '+PARENT
    assert git('rev-parse','HEAD^1^{tree}')==TREE
    assert git('diff','--name-status',PARENT,'HEAD').splitlines()==['A\t'+x for x in EXPECTED]
    for path,sha in {'src':'7b64905f5889500a1b2da5827d89ed347aa05f8c','tests':'688fc5a925d19db30c635cb918da10494038152f','tests-privileged':'f0fe9492d7c65a99c66fe722bcebc8d547303c19','package.json':'bcf36d94a5641073f38fdbdc8cb1fad7f77867f6','package-lock.json':'4f9001452ed7e79cda0a1fa2213d83bcb544c660'}.items():
        assert git('rev-parse','HEAD:'+path)==sha,path
    assert hashlib.sha256(P('package-lock.json').read_bytes()).hexdigest()=='03ce0d490009c99ef7b574a528d30153f589b93b47d954badfce1a9b3e4731c5'
    return head
def write(name,v):
    P('evidence').mkdir(exist_ok=True)
    (P('evidence')/name).write_text(json.dumps(v,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(v))
def admission():
    head=bind()
    spec=importlib.util.spec_from_file_location('frozen_collector',ROOT/'collect-unified-evidence.py')
    m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
    run=49691115372;aid=16950523871;sha='5300c1b22f3b0b08a4a2eaca25228a7b026c05450574a316e7c1a0f4d94dd54a'
    r=m.api('/actions/runs/'+str(run))
    assert r['head_sha']==PARENT and r['run_attempt']==1 and r['status']=='completed' and r['conclusion']=='success'
    j=m.api('/actions/runs/'+str(run)+'/attempts/1/jobs?per_page=100')
    assert j['total_count']==len(j['jobs'])==33 and all(x['conclusion']=='success' for x in j['jobs'])
    a=m.api('/actions/artifacts/'+str(aid))
    assert a['name']=='hybrid-phase2a-verdict' and a['digest']=='sha256:'+sha and not a['expired']
    assert a['workflow_run']['id']==run and a['workflow_run']['head_sha']==PARENT
    with tempfile.TemporaryDirectory() as td:
        p=P(td)/'prior.zip';m.archive({'id':aid,'sha256':sha,'name':a['name']},p)
        with zipfile.ZipFile(p) as z:
            assert z.testzip() is None and z.namelist()==['phase2a-verdict.json']
            v=json.loads(z.read('phase2a-verdict.json'))
    assert v['commit']==PARENT and v['run']==str(run) and v['attempt']=='1'
    assert v['phase2aPass'] is True and v['ownerContinuationApproved'] is True and v['approval'] is False
    assert v['priorPhase1Pass'] is False and v['priorEnvironmentParity'] is False
    assert v['gates']['b4-component-gate']['componentReproofPass'] is True
    assert all(v['gates'][k]['collectionPass'] is True for k in ('b4-deferred-gate','b4-control-gate'))
    write('admission.json',{'commit':head,'priorRun':run,'priorArtifact':aid,'sha256':sha,'phase2aPass':True,'priorEnvironmentParity':False,'ownerContinuationApproved':True,'approval':False})
def read(p):
    return json.loads(P(p).read_text(encoding='utf-8-sig'))
def final():
    head=bind();results={k:v['result'] for k,v in json.loads(os.environ['RESULTS']).items()}
    ok=set(results)=={'identity','m5-integrity','application-regression','m5-regression-comparison','evidence-gate'} and all(v=='success' for v in results.values())
    evidence={}
    if ok:
        t=read('reports/toolchain/gate.json')
        assert t['collectionPass'] is True and t['approval'] is False
        assert t['knownApplicationSkips']==7 and t['expectedAuditRefusals']==4
        c=read('reports/m5/comparison.json')
        assert c['pass'] is True
        i=read('reports/m5/paired-identities.json')
        assert i['candidate']['commit']==head and i['candidate']['tree']==git('rev-parse','HEAD^{tree}')
        assert str(i['candidate']['runId'])==os.environ['GITHUB_RUN_ID'] and str(i['baseline']['runId'])==os.environ['GITHUB_RUN_ID']
        evidence={'toolchain':t,'comparison':c,'pairedIdentities':i}
    write('phase2b1-verdict.json',{'phase2b1Pass':ok,'commit':head,'run':os.environ['GITHUB_RUN_ID'],'attempt':os.environ['GITHUB_RUN_ATTEMPT'],'jobs':results,'evidence':evidence,'approval':False,'strictQualification':'FAIL-KNOWN-SKIPS','priorEnvironmentParity':False,'ownerContinuationApproved':True,'completeHybridScope':False,'pendingFresh':['Windows offline regression engine controls','application build','offline payload reproof'],'runtime':'NOT RUN','installer':'NOT BUILT'})
    assert ok
if __name__=='__main__':
    import sys
    assert sys.argv[1] in ('admission','final')
    globals()[sys.argv[1]]()
