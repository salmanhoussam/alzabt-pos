"""Phase 2C admission and cumulative gate; original payload register remains historical."""
import hashlib, importlib.util, json, os, pathlib, subprocess, tempfile, zipfile, sys
P=pathlib.Path
ROOT=P('validation/integration/baseline4')
PARENT='cd307eeb4c94eb584041df0d57202327129fa6e2'
TREE='a2e8a5d9f2873c3d991c103e85a8767ca275cb43'
EXPECTED=[".github/workflows/baseline4-windows-hybrid-phase2c-r1.yml","validation/integration/baseline4/hybrid-phase2c-r1/ADMISSION.md","validation/integration/baseline4/hybrid-phase2c-r1/admission.py"]
REPO='salmanhoussam/alzabt-pos'
BRANCH='refs/heads/experiment/baseline4-windows-hybrid-phase2c-r1-20261216'
RUN=49776871356
ARTIFACT=16986983995
DIGEST='e752a07df8ded23a9982916e45dd9609f79a124c549f3d81d0be0b2fec5c6148'
def git(*args):return subprocess.check_output(['git',*args],text=True).strip()
def bind():
    head=git('rev-parse','HEAD')
    assert head==os.environ['GITHUB_SHA']==os.environ['WORKFLOW_SHA']
    assert os.environ['GITHUB_REPOSITORY']==REPO and os.environ['GITHUB_REF']==BRANCH
    assert os.environ['GITHUB_EVENT_NAME']=='push' and os.environ['RUNNER_ENVIRONMENT']=='github-hosted'
    assert os.environ['RUNNER_OS']=='Windows' and os.environ['RUNNER_ARCH']=='X64'
    assert git('rev-list','--parents','-n','1','HEAD')==head+' '+PARENT
    assert git('rev-parse','HEAD^1^{tree}')==TREE
    assert git('diff','--name-status',PARENT,'HEAD').splitlines()==['A\t'+x for x in EXPECTED]
    for p,h in {'src':'7b64905f5889500a1b2da5827d89ed347aa05f8c','tests':'688fc5a925d19db30c635cb918da10494038152f','tests-privileged':'f0fe9492d7c65a99c66fe722bcebc8d547303c19','package.json':'bcf36d94a5641073f38fdbdc8cb1fad7f77867f6','package-lock.json':'4f9001452ed7e79cda0a1fa2213d83bcb544c660'}.items():assert git('rev-parse','HEAD:'+p)==h,p
    assert hashlib.sha256(P('package-lock.json').read_bytes()).hexdigest()=='03ce0d490009c99ef7b574a528d30153f589b93b47d954badfce1a9b3e4731c5'
    return head
def write(n,v):
    p=P('evidence');p.mkdir(exist_ok=True)
    (p/n).write_text(json.dumps(v,indent=2)+'\n',encoding='utf-8');print(json.dumps(v))
def admission():
    head=bind()
    spec=importlib.util.spec_from_file_location('frozen',ROOT/'collect-unified-evidence.py')
    m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
    r=m.api('/actions/runs/'+str(RUN))
    assert r['head_sha']==PARENT and r['status']=='completed' and r['conclusion']=='success' and r['run_attempt']==1
    j=m.api('/actions/runs/'+str(RUN)+'/attempts/1/jobs?per_page=100')
    assert j['total_count']==len(j['jobs'])==1 and j['jobs'][0]['id']==153349654070 and j['jobs'][0]['conclusion']=='success'
    a=m.api('/actions/artifacts/'+str(ARTIFACT))
    assert a['name']=='hybrid-phase2b2-verdict' and a['digest']=='sha256:'+DIGEST and not a['expired'] and a['workflow_run']['id']==RUN and a['workflow_run']['head_sha']==PARENT
    with tempfile.TemporaryDirectory() as td:
        f=P(td)/'prior.zip';m.archive({'id':ARTIFACT,'sha256':DIGEST,'name':a['name']},f)
        with zipfile.ZipFile(f) as z:
            assert z.testzip() is None and len(z.namelist())==len(set(z.namelist()))
            v=json.loads(z.read('phase2b2-verdict.json'))
            assert v['phase2b2Pass'] is True and v['commit']==PARENT and v['tree']==TREE and v['run']==str(RUN) and v['attempt']=='1'
            assert v['unitControls']==37 and v['cliControls']==10 and v['approval'] is False
            assert v['priorPhase1Pass'] is False and v['priorEnvironmentParity'] is False and v['ownerContinuationApproved'] is True
            assert v['freshApplicationTestsExecuted'] is False and v['strictQualification']=='FAIL-KNOWN-SKIPS'
            assert set(v['historicalReplays'])=={'m5','cumulative'}
            for name,x in v['historicalReplays'].items():
                assert x==json.loads(z.read('replay-'+name+'/summary.json'))
                assert x['comparisonComplete'] is True and x['approval'] is False and x['referenceIdentities']==x['candidateIdentities']==4239
                assert x['classifications']=={'unchanged-pass':4232,'unchanged-skip':7} and x['undeclaredDeltas']==x['adverseDeltas']==0
    write('admission.json',{'commit':head,'priorRun':RUN,'priorArtifact':ARTIFACT,'priorSha256':DIGEST,'priorPass':True,'approval':False,'strictQualification':'FAIL-KNOWN-SKIPS'})
def final():
    head=bind();jobs={k:v['result'] for k,v in json.loads(os.environ['RESULTS']).items()}
    ok=set(jobs)=={'identity','build-gate','payload-gate'} and all(v=='success' for v in jobs.values())
    evidence={}
    if ok:
        for name in ('build','payload'):
            g=json.loads((P('reports')/('b4-'+name+'-gate')/'gate.json').read_text(encoding='utf-8-sig'))
            assert g['collectionPass'] is True and g['approval'] is False and g['runtime']=='NOT RUN' and g['installer']=='NOT BUILT' and g['knownApplicationSkips']==7 and g['expectedAuditRefusals']==4
            evidence[name]=g
        b=evidence['build']['observations'];p=evidence['payload']['observations']
        assert b['compiledFiles']==329 and b['artifactByteParity'] is True
        assert p['freshCompileFiles']==329 and p['freshCompileIdentical']==328 and p['freshCompileChanged']==['dist/build-info.json'] and p['currentCompileCommit']==head
        assert p['outerFiles']==140 and p['asarFiles']==569 and p['findings']==0 and p['freshPackaging'] is False and p['executableReplayExact'] is True
    write('phase2c-verdict.json',{'phase2cPass':ok,'commit':head,'tree':git('rev-parse','HEAD^{tree}'),'run':os.environ['GITHUB_RUN_ID'],'attempt':os.environ['GITHUB_RUN_ATTEMPT'],'jobs':jobs,'evidence':evidence,'priorRun':RUN,'priorPhase1Pass':False,'priorEnvironmentParity':False,'ownerContinuationApproved':True,'approval':False,'strictQualification':'FAIL-KNOWN-SKIPS','completeHybridScope':False,'pendingFresh':['unified cumulative evidence'],'runtime':'NOT RUN','installer':'NOT BUILT'})
    assert ok
if __name__=='__main__':
    assert sys.argv[1] in ('admission','final');globals()[sys.argv[1]]()
