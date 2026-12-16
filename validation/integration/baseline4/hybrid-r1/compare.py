"""Hybrid R1 draft: exact three-way fresh/full/matrix parity; historical evidence distinct."""
import collections,hashlib,importlib.util,json,os,pathlib,re,subprocess,sys
P=pathlib.Path
PARENT='44c35c7fa77452ff55cf3c69071064f6a894a9df'
TREE='a28029b7ad6387d4aafbe6140aa9eae95c0f1bc0'
BRANCH='refs/heads/experiment/baseline4-windows-hybrid-r1-20261216'
ROOT=P('validation/integration/baseline4')
EXPECTED=[".github/workflows/baseline4-windows-hybrid-r1.yml","validation/integration/baseline4/hybrid-r1/SCOPE.md","validation/integration/baseline4/hybrid-r1/compare.py"]
STAGES=['cumulative-reference','services','m5','w4','components','deferred','evaluators','toolchain','build','payload']
def git(*args):
    return subprocess.check_output(['git',*args],text=True).strip()
def read(p):
    return json.loads(p.read_text(encoding='utf-8-sig'))
def write(p,v):
    p.write_text(json.dumps(v,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
def bind():
    head=git('rev-parse','HEAD')
    assert head==os.environ['GITHUB_SHA']==os.environ['WORKFLOW_SHA']
    assert os.environ['GITHUB_REPOSITORY']=='salmanhoussam/alzabt-pos'
    assert os.environ['GITHUB_REF']==BRANCH and os.environ['GITHUB_EVENT_NAME']=='push'
    assert os.environ['RUNNER_ENVIRONMENT']=='github-hosted'
    assert os.environ['RUNNER_OS']=='Windows' and os.environ['RUNNER_ARCH']=='X64'
    assert git('rev-list','--parents','-n','1','HEAD')==head+' '+PARENT
    assert git('rev-parse','HEAD^1^{tree}')==TREE
    assert git('diff','--name-status',PARENT,'HEAD').splitlines()==['A\t'+x for x in EXPECTED]
    for p,sha in {'src':'7b64905f5889500a1b2da5827d89ed347aa05f8c','tests':'688fc5a925d19db30c635cb918da10494038152f','tests-privileged':'f0fe9492d7c65a99c66fe722bcebc8d547303c19','package.json':'bcf36d94a5641073f38fdbdc8cb1fad7f77867f6','package-lock.json':'4f9001452ed7e79cda0a1fa2213d83bcb544c660'}.items():
        assert git('rev-parse','HEAD:'+p)==sha,p
    assert hashlib.sha256(P('package-lock.json').read_bytes()).hexdigest()=='03ce0d490009c99ef7b574a528d30153f589b93b47d954badfce1a9b3e4731c5'
    return head
def collector():
    # Original collector remains byte-identical; only its new experiment admission is supplied here.
    spec=importlib.util.spec_from_file_location('frozen_collector',ROOT/'collect-unified-evidence.py')
    m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
    def admission():
        head=bind()
        for s in m.CFG['sourceStages']:
            for f in s['references']:
                assert git('rev-parse','HEAD:'+f['path'])==f['blob'],f['path']
        return head
    m.bind=admission
    return m
def fresh_report(report,files):
    assert report['success'] is True
    assert report['numFailedTests']==report['numTodoTests']==0
    index={}; seen=set()
    for suite in report['testResults']:
        name=suite['name'].replace('\\','/')
        matches=[p for p in files if name==p or name.endswith('/'+p)]
        assert len(matches)==1,(name,matches)
        p=matches[0]; assert p not in seen,p;seen.add(p)
        for t in suite['assertionResults']:
            key=(p,t['fullName'])
            assert isinstance(key[1],str) and key[1].strip() and key not in index,key
            assert t['status'] in ('passed','skipped'),key
            index[key]=t['status']
    assert seen==set(files)
    c=collections.Counter(index.values())
    assert len(index)==report['numTotalTests']
    assert c['passed']==report['numPassedTests'] and c['skipped']==report['numPendingTests']
    return index
def current_identity(p,service=None):
    d=read(p); assert d['commit']==bind() and d['tree']==git('rev-parse','HEAD^{tree}')
    assert str(d['runId'])==os.environ['GITHUB_RUN_ID'] and str(d['attempt'])==os.environ['GITHUB_RUN_ATTEMPT']
    assert d['node']=='v22.23.4'
    if service is not None: assert d['service']==service
def compare(mode):
    head=bind()
    m=collector();m.merge()
    out=P('evidence')
    historical=read(out/'unified-gate.json')
    assert historical['archiveReceipts']==92 and historical['sourceJobs']==91
    canonical=read(out/'application-test-index.json')
    ref={(r['file'],r['fullName']):r['status'] for r in canonical}
    assert len(ref)==len(canonical)==4239
    manifest=read(ROOT/'service-manifest.json')
    groups={g['id']:g['files'] for g in manifest['groups']}
    all_files=[p for f in groups.values() for p in f]
    assert len(all_files)==len(set(all_files))==321
    assert set(all_files)=={p for p,_ in ref}
    assert mode=='C'
    full_path=P('fresh/full')
    current_identity(full_path/'identity.json')
    assert (full_path/'exit.txt').read_text(encoding='utf-8-sig').strip()=='0'
    full=fresh_report(read(full_path/'full.json'),all_files)
    fresh={}
    p=P('fresh/services')
    assert {d.name for d in p.iterdir() if d.is_dir()}=={'b4-service-'+g for g in groups}
    environments={'full':read(full_path/'identity.json')}
    for g,files in groups.items():
        d=p/('b4-service-'+g)
        current_identity(d/'identity.json',g)
        assert (d/'exit.txt').read_text(encoding='utf-8-sig').strip()=='0'
        environments[g]=read(d/'identity.json')
        part=fresh_report(read(d/'full.json'),files)
        assert not fresh.keys() & part.keys()
        fresh.update(part)
    direct_missing=sorted(full.keys()-fresh.keys())
    direct_added=sorted(fresh.keys()-full.keys())
    direct_changed=sorted((p,n,full[p,n],fresh[p,n]) for p,n in full.keys()&fresh.keys() if full[p,n]!=fresh[p,n])
    direct_parity=not direct_missing and not direct_added and not direct_changed
    full_reference_parity=full==ref
    image_values={d.get('image') for d in environments.values()}
    npm_values={d.get('npm') for d in environments.values()}
    environment_parity=len(image_values)==len(npm_values)==1 and None not in image_values and None not in npm_values and '' not in image_values and '' not in npm_values
    missing=sorted(ref.keys()-fresh.keys());added=sorted(fresh.keys()-ref.keys())
    changed=sorted((p,n,ref[p,n],fresh[p,n]) for p,n in ref.keys()&fresh.keys() if ref[p,n]!=fresh[p,n])
    counts=dict(collections.Counter(fresh.values()))
    results=json.loads(os.environ['RESULTS'])
    fresh_pass=not missing and not added and not changed and counts=={'passed':4232,'skipped':7}
    jobs_pass=all(x['result']=='success' for x in results.values())
    result={'schema':1,'mode':mode,'commit':head,'tree':git('rev-parse','HEAD^{tree}'),'run':os.environ['GITHUB_RUN_ID'],'attempt':os.environ['GITHUB_RUN_ATTEMPT'],'freshApplicationParity':fresh_pass,'fullReferenceParity':full_reference_parity,'fullMatrixParity':direct_parity,'fullMatrixMissing':direct_missing,'fullMatrixAdded':direct_added,'fullMatrixChanged':direct_changed,'environmentParity':environment_parity,'runnerEnvironments':environments,'phase1Pass':fresh_pass and jobs_pass and direct_parity and full_reference_parity and environment_parity,'completeABScope':False,'approval':False,'strictQualification':'FAIL-KNOWN-SKIPS','canonical':{'identities':len(fresh),'files':len({p for p,_ in fresh}),'counts':counts},'missing':missing,'added':added,'changed':changed,'historicalArchiveReceipts':92,'historicalJobs':91,'historicalTestsReexecuted':False,'jobs':{k:v['result'] for k,v in results.items()},'pendingFresh':['M5 paired baseline and comparator','components','deferred components','evaluator recovery and controls','toolchain C1-C4','application build','offline payload reproof','Windows offline regression engine controls'],'runtime':'NOT RUN','installer':'NOT BUILT'}
    write(out/'ab-verdict.json',result)
    write(out/'fresh-index.json',[{'file':p,'fullName':n,'status':v} for (p,n),v in sorted(fresh.items())])
    write(out/'full-index.json',[{'file':p,'fullName':n,'status':v} for (p,n),v in sorted(full.items())])
    print(json.dumps(result,ensure_ascii=True))
    with open(os.environ['GITHUB_STEP_SUMMARY'],'a',encoding='utf-8') as f:
        f.write('## B4 Windows Hybrid R1 — phase 1 only / NOT ACCEPTED\n\n'+json.dumps(result,ensure_ascii=True,indent=2)+'\n')
    assert result['phase1Pass']
if __name__=='__main__':
    command=sys.argv[1]
    if command=='identity': print(bind())
    elif command=='history':
        m=collector()
        for stage in ([sys.argv[2]] if len(sys.argv)>2 else STAGES):
            assert stage in STAGES
            m.collect(stage)
            dest=P('reports')/('b4-unified-'+stage);dest.parent.mkdir(exist_ok=True)
            P('evidence').rename(dest)
    elif command=='compare': compare(sys.argv[2])
    else: raise SystemExit('unknown command')
