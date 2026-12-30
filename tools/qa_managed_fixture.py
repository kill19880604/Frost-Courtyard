"""Exclusive QA binding for a normal Windows per-user Programs B slot with a known empty synthetic fixture."""
import os, re, json, hashlib
from pathlib import Path
def j(p):return json.loads(p.read_text(encoding='utf-8-sig'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def checked(program, profile, out):
    if os.name!='nt': raise RuntimeError('Windows QA only')
    program=Path(program).absolute();profile=Path(profile).absolute();out=Path(out).absolute()
    app=Path(os.environ['LOCALAPPDATA'])/'Programs'/'Frost Courtyard QA'/'versions'
    project=Path(__file__).resolve(strict=True).parents[2]
    if program.parent!=app or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,78}',program.name) or '..' in program.name:raise RuntimeError('Not an actual per-user QA version')
    if profile.parent!=project/'Cache'/'S0-QA' or not profile.name.startswith('Frost-B-Fixture-'):raise RuntimeError('Not a created B fixture')
    for p in (program,profile):
        if p.resolve(strict=True)!=p or any(x.is_junction() or x.is_symlink() for x in [p,*p.parents]):raise RuntimeError('Aliased fixture or program')
    if not out.is_relative_to(profile/'qa-evidence') or out.resolve()!=out:raise RuntimeError('QA output outside authorized fixture')
    if (profile/'.frost-b-synthetic').read_bytes()!=b'FROST_SYNTHETIC_B_V2':raise RuntimeError('Wrong synthetic binding')
    fixture=j(profile/'.frost-b-fixture-source.json')
    kind=fixture.get('kind')
    if kind not in ('created-empty-synthetic-s0','created-native-synthetic-s0') or fixture.get('noPrivateInput') is not True or fixture.get('noExternalEngine') is not True:raise RuntimeError('Not clean-created fixture')
    if kind=='created-native-synthetic-s0' and (fixture.get('initializedWithoutST') is not True or fixture.get('mappingCount')!=18 or fixture.get('initialSeedSha256')!='855e665c0ec66b6ee2baec11e4cff4dba37967dd33d6a0e967bed7a0e641da01'):raise RuntimeError('Native synthetic source does not match the reviewed genesis')
    mpath=program/'frost-install-v2.json';mp=j(mpath); ledger=j(program/'.frost-program-v2.json');host=program/'Frost Courtyard.exe'
    if mp.get('profile')!='synthetic' or mp.get('releaseId')!=program.name or mp.get('schema')!=2 or mp.get('mode')!='managed' or Path(mp.get('storageRoot',''))!=profile:raise RuntimeError('Program does not bind the synthetic storage')
    if ledger.get('schema')!=2 or ledger.get('profile')!='synthetic' or ledger.get('releaseId')!=program.name or ledger.get('installSha256')!=sha(mpath) or ledger.get('distributionDigest')!=mp.get('distributionDigest') or ledger.get('distributionLedgerFileSha256')!=sha(program/'.frost-distribution.json') or ledger.get('executionSha256')!=sha(program/'frost-execution-v2.json'):raise RuntimeError('Not the approved installed version')
    topology=mp.get('desktopTopology','st-compat')
    if topology not in ('native-no-st','st-compat') or mp.get('desktopTopology')!=ledger.get('desktopTopology'):raise RuntimeError('Inconsistent managed topology')
    if topology=='native-no-st':
        if kind!='created-native-synthetic-s0' or any((program/s).exists() for s in ('SillyTavern','ST')):raise RuntimeError('Native QA cannot borrow a legacy ST package or an unverified fixture')
        stateFile=program.parent.parent/'managed-state-v2.json';known=j(stateFile).get('known',{}).get(program.name,{})
        if stateFile.resolve()!=stateFile or known.get('bookSha256')!=sha(program/'.frost-program-v2.json') or known.get('contentDigest')!=ledger.get('contentDigest') or Path(known.get('storageRoot',''))!=profile:raise RuntimeError('Native QA must be the actual registered program version')
        engines=j(program/'frost-execution-v2.json').get('engines',{})
        if any(engines.get(k,{}).get('state')!='disabled' for k in ('qq-worker-server','qq-worker-browser')):raise RuntimeError('ST workers are not native QA')
    row=ledger.get('files',{}).get('Frost Courtyard.exe',{})
    if row.get('sha256')!=sha(host) or row.get('bytes')!=host.stat().st_size:raise RuntimeError('Host differs from installed receipt')
    return {'program':program,'desktopTopology':topology,'web':profile/'Data/Settings/Web/default-user','storage':profile,'output':out,'project':project,'hostSha256':row['sha256']}
