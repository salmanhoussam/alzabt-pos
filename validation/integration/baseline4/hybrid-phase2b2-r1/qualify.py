"""Windows execution evidence for the exact archived R1 tool; not product admission."""
import collections, hashlib, importlib.util, json, os, pathlib, platform, re, subprocess, sys, zipfile
P=pathlib.Path
ROOT=P('validation/integration/baseline4')
HERE=ROOT/'hybrid-phase2b2-r1'
PARENT='e29cddf039a6ebe3a9b3074fc5f87671806514ad'
TREE='a45b9633abf66012d73cafe19b99380b2d2ba979'
EXPECTED=[".github/workflows/baseline4-windows-hybrid-phase2b2-r1.yml","validation/integration/baseline4/hybrid-phase2b2-r1/ADMISSION.md","validation/integration/baseline4/hybrid-phase2b2-r1/engine-source.zip","validation/integration/baseline4/hybrid-phase2b2-r1/qualify.py"]
SOURCE_SHA='dac77aae9b1e0eb0322e9a5649ddff6bcdf6d6c6f867344d96c96bd7dcea9a0a'
FILES={
 'regression_compare.py':'89349c3e042c973ac30a889dd8aa951ad9c175a8314d6b70696b7e3f11850e9d',
 'tests/test_regression_compare.py':'d546aa51fd8725a4a78db8e9e9284bc102ddad59ff5d29d347da9c039dbbe044',
 'tests/replay_controls.py':'325b28272631ad6517067f94605ca8f93e0c8fe1e3fd50f4c6ac6fab975a2715',
 'replays/m5/manifest.json':'2311161d40d96be12c3fa49836852955b0f3668c09d7ae75b340d2dd428d55b3',
 'replays/cumulative/manifest.json':'7da9648d58a8ab2b58fcf19d92c676722230f505da70e54c61f57f942c71babc'
}
SOURCES=[
 ('prior',49697703809,PARENT,16953863390,'hybrid-phase2b1-verdict','e4937bcb7d6408edc6bf376289e7f9aa0afc84eceacc711e33e2b563e41cff3a'),
 ('reference',49656643703,'44c35c7fa77452ff55cf3c69071064f6a894a9df',16933553806,'b4-unified-final','56ae9a910f56388c3f8e9dffbed84ce8c25f2c516aa35875707bc454eccad912'),
 ('m5',49632182989,'902c209cf54e545968f0bd998359ce08395f2c8c',16924112609,'integration-regression','580ea90365abbfcfe54a9f36f6a1507e8ad6305a8defa9a4eafeafa99e6f2092'),
 ('cumulative',49608748766,'933efccb5090e89652be8a8fb30324941bb0a756',16914141957,'baseline4-current-regression-r1','6e19cfd9ee991f241762353079cb6fc85ce633b06be63b01497be31954290b21')
]
def sha(b): return hashlib.sha256(b).hexdigest()
def git(*a): return subprocess.check_output(['git',*a],text=True).strip()
def read(p): return json.loads(p.read_text(encoding='utf-8-sig'))
def write(p,v): p.write_text(json.dumps(v,indent=2,ensure_ascii=True)+'\n',encoding='utf-8')
def run(args,log,cwd=None):
    r=subprocess.run([sys.executable,'-B',*map(str,args)],cwd=cwd,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,encoding='utf-8',errors='strict',timeout=600)
    log.write_text(r.stdout,encoding='utf-8')
    print(r.stdout)
    assert r.returncode==0,(log.name,r.returncode)
    return r.stdout
def bind():
    head=git('rev-parse','HEAD')
    assert head==os.environ['GITHUB_SHA']==os.environ['WORKFLOW_SHA']
    assert os.environ['GITHUB_REPOSITORY']=='salmanhoussam/alzabt-pos' and os.environ['GITHUB_REF']=='refs/heads/experiment/baseline4-windows-hybrid-phase2b2-r1-20261216'
    assert os.environ['GITHUB_EVENT_NAME']=='push' and os.environ['RUNNER_ENVIRONMENT']=='github-hosted'
    assert os.environ['RUNNER_OS']=='Windows' and os.environ['RUNNER_ARCH']=='X64' and sys.platform=='win32'
    assert sys.version_info>=(3,11) and platform.machine().upper() in ('AMD64','X86_64')
    assert git('rev-list','--parents','-n','1','HEAD')==head+' '+PARENT
    assert git('rev-parse','HEAD^1^{tree}')==TREE
    assert git('diff','--name-status',PARENT,'HEAD').splitlines()==['A\t'+x for x in EXPECTED]
    for p,s in {'src':'7b64905f5889500a1b2da5827d89ed347aa05f8c','tests':'688fc5a925d19db30c635cb918da10494038152f','tests-privileged':'f0fe9492d7c65a99c66fe722bcebc8d547303c19','package.json':'bcf36d94a5641073f38fdbdc8cb1fad7f77867f6','package-lock.json':'4f9001452ed7e79cda0a1fa2213d83bcb544c660'}.items():
        assert git('rev-parse','HEAD:'+p)==s,p
    return head
def main():
    ev=P('evidence').resolve();ev.mkdir()
    head=bind()
    write(ev/'identity.json',{'commit':head,'tree':git('rev-parse','HEAD^{tree}'),'runId':os.environ['GITHUB_RUN_ID'],'attempt':os.environ['GITHUB_RUN_ATTEMPT'],'python':sys.version,'platform':platform.platform(),'machine':platform.machine(),'image':os.environ.get('ImageVersion'),'sourceTransportSha256':SOURCE_SHA})
    work=P(os.environ['RUNNER_TEMP'])/'b4-engine-r1';work.mkdir()
    eng=work/'engine';eng.mkdir()
    source=HERE/'engine-source.zip'
    assert sha(source.read_bytes())==SOURCE_SHA
    with zipfile.ZipFile(source) as z:
        assert len(z.namelist())==len(FILES) and set(z.namelist())==set(FILES) and z.testzip() is None
        for n,h in FILES.items():
            data=z.read(n);assert sha(data)==h,n
            dest=eng/n;dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(data)
    write(ev/'tool-source-receipt.json',{'sourcePackageSha256':'b8b1e0a908a50875464eac9a2dd2edfac099533e2fc93419a4ac488cf2ebd52e','transportSha256':SOURCE_SHA,'members':FILES,'scope':'exact selected executable sources and replay manifests, not full original ZIP'})
    spec=importlib.util.spec_from_file_location('frozen_collector',ROOT/'collect-unified-evidence.py')
    m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
    receipts=[]
    for label,rid,commit,aid,name,digest in SOURCES:
        r=m.api('/actions/runs/'+str(rid))
        assert r['head_sha']==commit and r['status']=='completed' and r['conclusion']=='success' and r['run_attempt']==1
        a=m.api('/actions/artifacts/'+str(aid))
        assert a['name']==name and a['digest']=='sha256:'+digest and not a['expired']
        assert a['workflow_run']['id']==rid and a['workflow_run']['head_sha']==commit
        target=work/(label+'.zip')
        m.archive({'id':aid,'name':name,'sha256':digest},target)
        assert sha(target.read_bytes())==digest
        with zipfile.ZipFile(target) as z:
            assert z.testzip() is None and len(z.namelist())==len(set(z.namelist()))
        receipts.append({'label':label,'run':rid,'commit':commit,'artifact':aid,'name':name,'sha256':digest,'reexecuted':False})
        write(ev/'input-receipts.json',receipts)
    with zipfile.ZipFile(work/'prior.zip') as z:
        v=json.loads(z.read('phase2b1-verdict.json'))
        assert v['phase2b1Pass'] is True and v['approval'] is False and v['commit']==PARENT and v['run']=='49697703809'
        c=v['evidence']['comparison']
        assert c['pass'] is True and not c['missing'] and not c['changed'] and not c['newNonpassing'] and len(c['added'])==62 and len(c['unresolved'])==7
        assert v['evidence']['toolchain']['collectionPass'] is True and v['priorEnvironmentParity'] is False and v['ownerContinuationApproved'] is True
    unit=run(['-m','unittest','discover','-s','tests','-v'],ev/'unit-controls.log',eng)
    assert re.search(r'^Ran 37 tests? in ',unit,re.M) and re.search(r'^OK$',unit,re.M)
    run([eng/'tests/replay_controls.py','--reference',work/'reference.zip','--m5',work/'m5.zip','--output',ev/'cli-controls.json'],ev/'cli-controls.log',eng)
    ctl=read(ev/'cli-controls.json')
    cases={'exact':0,'equal-count-rename':2,'declared-failure':2,'resolved-skip':0,'duplicate-identity':3,'missing-suite':3,'wrong-commit':3,'tampered-archive':3,'report-level-failure':2,'unused-declaration':2}
    assert ctl['passed']==len(ctl['controls'])==10
    assert {x['case']:x['actualExit'] for x in ctl['controls']}==cases and all(x['passControl'] is True and x['expectedExit']==x['actualExit'] for x in ctl['controls'])
    replays={}
    for label in ('m5','cumulative'):
        manifest=eng/'replays'/label/'manifest.json';cfg=read(manifest)
        with zipfile.ZipFile(work/(label+'.zip')) as z:
            inv=z.read(cfg['inventoryMember'])
        assert sha(inv)==cfg['inventorySha256']=='251eab9e732375bd70f0e7d03f06b9bc1f0b7825d3fb970d899c72847bd77167'
        inventory=work/(label+'-expected-files.txt');inventory.write_bytes(inv)
        out=ev/('replay-'+label)
        run([eng/'regression_compare.py','--reference',work/'reference.zip','--candidate',work/(label+'.zip'),'--manifest',manifest,'--inventory',inventory,'--output',out],ev/('replay-'+label+'.log'),eng)
        s=read(out/'summary.json')
        assert s['comparisonComplete'] is True and s['approval'] is False and s['reviewRequired'] is True and s['deltaBlocked'] is False
        assert s['referenceIdentities']==s['candidateIdentities']==4239 and s['candidateStatusCounts']=={'passed':4232,'skipped':7}
        assert s['classifications']=={'unchanged-pass':4232,'unchanged-skip':7} and s['undeclaredDeltas']==s['adverseDeltas']==0 and s['unusedDeclarations']==[]
        assert s['candidate']['evidenceMode']=='historical-replay' and s['nonpassingCandidateIdentities']==7
        replays[label]=s
    assert (ev/'replay-m5/delta.json').read_bytes()==(ev/'replay-cumulative/delta.json').read_bytes()
    assert git('diff','--name-only','HEAD')==''
    verdict={'phase2b2Pass':True,'commit':head,'tree':git('rev-parse','HEAD^{tree}'),'run':os.environ['GITHUB_RUN_ID'],'attempt':os.environ['GITHUB_RUN_ATTEMPT'],'unitControls':37,'cliControls':10,'historicalReplays':replays,'sourceTransportSha256':SOURCE_SHA,'freshApplicationTestsExecuted':False,'approval':False,'independentEngineeringReview':'PENDING','priorPhase1Pass':False,'priorEnvironmentParity':False,'ownerContinuationApproved':True,'strictQualification':'FAIL-KNOWN-SKIPS','pendingFresh':['application build','offline payload reproof','unified cumulative evidence'],'runtime':'NOT RUN','installer':'NOT BUILT'}
    write(ev/'phase2b2-verdict.json',verdict);print(json.dumps(verdict))
if __name__=='__main__': main()
