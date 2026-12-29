"""Metadata-only precheck for the particular legacy F2b candidate. Never read accounts or tokens."""
import argparse,hashlib,json,os
from pathlib import Path
def check(storage):
 root=Path(__file__).resolve(strict=True).parents[2];p=Path(storage).absolute()
 if p.parent!=root/'Cache'/'S0-QA' or not p.name.startswith('Frost-B-Fixture-') or p.resolve(strict=True)!=p or any(x.is_symlink() or x.is_junction() for x in (p,*p.parents)):raise ValueError('not an ordinary project-owned synthetic root')
 marker=p/'.frost-b-fixture-source.json';meta=json.loads(marker.read_text(encoding='utf-8-sig'))
 if (p/'.frost-b-synthetic').read_bytes()!=b'FROST_SYNTHETIC_B_V2' or meta.get('kind')!='created-empty-synthetic-s0' or meta.get('noPrivateInput') is not True or meta.get('noExternalEngine') is not True:raise ValueError('not a fresh synthetic binding')
 receipt=p/'.frost-s0-business-qa-links.json';b=receipt.read_bytes();config=next((f for f in [p/'Data/Settings/Web/config.yaml',p/'Data/Settings/Web/config.yml'] if f.exists()),None)
 links=json.loads(b.decode('utf-8-sig'))['links'];contract=json.loads((root/'Source/deployment/Operations/layout-v1.contract.json').read_text(encoding='utf-8-sig'))['directories']
 if len(links)!=18 or len({r['logical'] for r in links})!=18:raise ValueError('incorrect QA business link count')
 for r in links:
  k,v=r['logical'],r['target']
  if contract.get(k)!=v:raise ValueError('different S0 business contract')
  logical,physical=p/k,p/v
  if not logical.is_junction() or logical.resolve(strict=True)!=physical or physical.resolve(strict=True)!=physical:raise ValueError('business junction changed')
 # Check only fixed credential/config locations, using directory metadata; never read their contents.
 blocked=['Data/Accounts','Data/Settings/OneBot','Data/QQ/Store','Data/QQ/Browser','Data/Settings/Bridge'];
 for k in blocked:
  d=p/k
  if d.exists() and (d.resolve(strict=True)!=d or not d.is_dir() or any(d.iterdir())):raise ValueError('fresh-only initial profile: account/bridge/QQ location is not empty')
 # ST account configs are restricted to a known upstream public template and startup files created later by QA.
 for ch in ['Data/Settings/Web/default-user','Data/QQ/Runtime/default-user']:
  d=p/ch
  if d.exists() and any(f.is_file() for f in d.iterdir()):raise ValueError('fresh-only proof: preexisting profile file requires a new empty synthetic root')
 return {'scope':'prelaunch only, not network isolation','sourceFixture':p.name,'freshCredentialConfigRoots':len(blocked),'preexistingAccountOrConfigurationFiles':0,'verifiedPublishedBusinessJunctions':18,'junctionReceiptSha256':hashlib.sha256(b).hexdigest(),'fileContentsOfAccountsRead':0}
if __name__=='__main__':
 a=argparse.ArgumentParser();a.add_argument('storage',type=Path);a.add_argument('--out',type=Path);v=a.parse_args();r=check(v.storage)
 if v.out:
  with v.out.open('x',encoding='utf8') as f:json.dump(r,f,ensure_ascii=False,indent=2)
 print(json.dumps(r,ensure_ascii=False))
