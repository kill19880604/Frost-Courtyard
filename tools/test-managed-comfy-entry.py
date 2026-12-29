"""Only first-party Windows CPU/path contract tests: no Comfy import, model, GPU or real data."""
import importlib.util
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest

ROOT=Path(__file__).resolve().parents[1]
ENTRY=ROOT/'tavern-kit/drawing/managed_comfy_entry.py'
spec=importlib.util.spec_from_file_location('managed_comfy_fixture',ENTRY);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
ARGV=['--listen','127.0.0.1','--port','21888','--disable-auto-launch','--disable-partner-nodes','--offline']
def put(p,data=b'synthetic only'):
 p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(data);return p

class Fixture(unittest.TestCase):
 def setUp(self):
  area=ROOT.parent/'Cache'/'F8-Pinned-Media-1229';area.mkdir(parents=True,exist_ok=True)
  self.temp=tempfile.TemporaryDirectory(dir=area,prefix='fixture-managed-comfy-');self.addCleanup(self.temp.cleanup)
  self.base=Path(self.temp.name);self.program=self.base/'Programs'/'fixture-program';self.storage=self.base/'storage'
  self.program.mkdir(parents=True);self.storage.mkdir()
  put(self.program/m.MAIN);(self.program/'engines/comfyui/python').mkdir(parents=True)
  put(self.program/(m.PLUGIN_ROOT+'/'+m.PLUGIN+'/qwen35_tokenizer/tokenizer.json'),b'{}')
  self.models=self.storage/'Models/Image';self.loras=self.storage/'Models/LoRA'
  self.models.mkdir(parents=True);self.loras.mkdir(parents=True)
  self.typed=put(self.models/'diffusion_models'/'fixture.safetensors')
  self.lora=put(self.loras/'anima'/'fixture.safetensors')
  self.other=put(self.base/'outside'/'private.safetensors',b'synthetic outside sentinel')
 def link(self,target,link):
  self.assertTrue(target.resolve().is_relative_to(self.base))
  self.assertTrue(link.parent.resolve().is_relative_to(self.base));self.assertFalse(link.exists())
  try:link.symlink_to(target,target_is_directory=True)
  except OSError:
   if os.name!='nt':raise
   ps=Path(os.environ['WINDIR'])/'System32/WindowsPowerShell/v1.0/powershell.exe'
   p=subprocess.run([str(ps),'-NoProfile','-NonInteractive','-Command','New-Item -ItemType Junction -Path $env:FROST_QA_LINK -Target $env:FROST_QA_TARGET -ErrorAction Stop | Out-Null'],env={**os.environ,'FROST_QA_LINK':str(link),'FROST_QA_TARGET':str(target)},capture_output=True,timeout=10)
   self.assertEqual(p.returncode,0,p.stderr.decode(errors='replace'))
  self.assertEqual(link.resolve(),target.resolve())
 def plan(self,argv=ARGV,port=21888):return m.build_plan(self.program,self.storage,port,argv)
 def fake(self):
  f=SimpleNamespace(folder_names_and_paths={'custom_nodes':(['untrusted'],set())},filename_list_cache={'bad':'stale'},map_legacy=lambda k:{'unet':'diffusion_models','clip':'text_encoders'}.get(k,k))
  plan=self.plan();m.install_folder_guards(f,plan);return f,plan
 def test_fixed_paths_ports_and_protected_nodes(self):
  plan=self.plan();args=plan['upstreamArgv']
  for flag,value in {'--listen':'127.0.0.1','--port':'21888','--models-directory':str(self.models),'--input-directory':str(self.storage/'Library/References/ComfyUI'),
   '--output-directory':str(self.storage/'Library/Images/ComfyUI'),'--temp-directory':str(self.storage/'Cache/ComfyUI/Managed'),
   '--user-directory':str(self.storage/'Data/Settings/ComfyUI'),'--previews-directory':str(self.storage/'Cache/ComfyUI/Managed/Previews'),'--whitelist-custom-nodes':m.PLUGIN}.items():
   self.assertEqual(args[args.index(flag)+1],value)
  self.assertNotIn('--base-directory',args);self.assertNotIn('--extra-model-paths-config',args);self.assertNotIn('--enable-manager',args)
  self.assertTrue({'--offline','--disable-auto-launch','--disable-assets','--disable-all-custom-nodes','--disable-partner-nodes'}<=set(args))
  self.assertEqual(plan['mapping']['custom_nodes'][0],[str(self.program/m.PLUGIN_ROOT)])
  self.assertEqual(plan['mapping']['loras'][0],[str(self.loras)])
  self.assertTrue((plan['temp']/'temp').is_dir())
  for bad in (['--listen','0.0.0.0',*ARGV[2:]],ARGV+['--base-directory',str(self.storage)],ARGV+['--enable-manager']):
   with self.assertRaises(ValueError):self.plan(bad)
  with self.assertRaises(ValueError):self.plan(ARGV,21889)
 def test_legacy_lora_junction_and_model_lookup(self):
  # Existing compatibility alias is intentionally ignored; this deliberately points elsewhere.
  self.link(self.other.parent,self.models/'loras')
  f,plan=self.fake()
  self.assertEqual(f.get_full_path('unet','fixture.safetensors'),str(self.typed))
  self.assertEqual(f.get_full_path('loras','anima\\fixture.safetensors'),str(self.lora))
  self.assertIsNone(f.get_full_path('loras','private.safetensors'))
  self.assertIsNone(f.get_full_path('loras','../outside/private.safetensors'))
  self.assertIsNone(f.get_full_path('loras',str(self.other)))
  unsafe=put(self.models/'diffusion_models'/'fixture.ckpt')
  self.assertIsNone(f.get_full_path('unet',unsafe.name))
  self.link(self.other.parent,self.loras/'untrusted')
  self.assertIsNone(f.get_full_path('loras','untrusted/private.safetensors'))
  files,dirs=f.recursive_search(str(self.loras))
  self.assertEqual(files,[os.path.join('anima','fixture.safetensors')]);self.assertNotIn(str(self.loras/'untrusted'),dirs)
  self.assertEqual(self.other.read_bytes(),b'synthetic outside sentinel')
 def test_no_output_data_import_or_unregistered_root(self):
  f,plan=self.fake();old=f.get_folder_paths('loras')
  f.add_model_folder_path('loras',str(plan['output']/'loras')) # upstream export-path attempt ignored
  self.assertEqual(f.get_folder_paths('loras'),old)
  for group,target in [('custom_nodes',self.storage),('loras',self.other.parent),('diffusion_models',plan['input'])]:
   with self.assertRaises(ValueError):f.add_model_folder_path(group,str(target))
  with self.assertRaises(ValueError):f.recursive_search(str(self.other.parent))
  result=put(plan['output']/'fixture-preview.png',b'synthetic output only')
  self.assertEqual(result.read_bytes(),b'synthetic output only')
  self.assertEqual(self.typed.read_bytes(),b'synthetic only');self.assertEqual(self.lora.read_bytes(),b'synthetic only')
 def test_reparse_in_data_or_extra_program_nodes_rejected(self):
  self.link(self.other.parent,self.models/'unet')
  with self.assertRaises(ValueError):self.plan()
  # Remove only this synthetic directory junction; do not touch its target.
  os.rmdir(self.models/'unet') if os.name=='nt'and not (self.models/'unet').is_symlink() else (self.models/'unet').unlink()
  (self.program/m.PLUGIN_ROOT/'malicious-extra').mkdir()
  with self.assertRaises(ValueError):self.plan()
  (self.program/m.PLUGIN_ROOT/'malicious-extra').rmdir()
  put(self.program/m.SOURCE/'extra_model_paths.yaml',b'not an approved manifest')
  with self.assertRaises(ValueError):self.plan()
 def test_python_guard_denies_model_writes_and_nonloopback_without_network(self):
  plan=self.plan()
  child='''import importlib.util,sys
from pathlib import Path
spec=importlib.util.spec_from_file_location("comfy_guard",sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
plan=m.build_plan(Path(sys.argv[2]),Path(sys.argv[3]),21888,["--listen","127.0.0.1","--port","21888","--disable-auto-launch","--disable-partner-nodes","--offline"])
m.disable_external_calls(plan,21888)
p=Path(sys.argv[4]);original=p.read_bytes()
try:
 p.write_bytes(b"bad")
 raise AssertionError("model write allowed")
except PermissionError:pass
assert p.read_bytes()==original
for event,args in (("socket.connect",(None,("203.0.113.1",443))),("socket.bind",(None,("0.0.0.0",21888))),("subprocess.Popen",("unapproved.exe",[],None,None))):
 try:
  sys.audit(event,*args)
  raise AssertionError("guard did not deny "+event)
 except PermissionError:pass
(plan["output"]/"fixture.out").write_bytes(b"synthetic output")
'''
  proc=subprocess.run([sys.executable,'-I','-S','-B','-c',child,str(ENTRY),str(self.program),str(self.storage),str(self.typed)],cwd=ROOT,capture_output=True,timeout=15)
  self.assertEqual(proc.returncode,0,proc.stderr.decode(errors='replace'))
  self.assertEqual(self.typed.read_bytes(),b'synthetic only')
  self.assertEqual((plan['output']/'fixture.out').read_bytes(),b'synthetic output')
 def test_production_entry_refuses_synthetic_and_unapproved_source(self):
  env={**os.environ,'FROST_MANAGED_INSTALL':'1','FROST_MANAGED_PROFILE':'synthetic','FROST_MANAGED_STORAGE':str(self.storage),'TAVERN_COMFY_PORT':'21888'}
  p=subprocess.run([sys.executable,'-I','-B','-S',str(ENTRY),*ARGV],cwd=ROOT,env=env,capture_output=True,timeout=10)
  self.assertEqual(p.returncode,3);self.assertNotIn(b'Traceback',p.stderr)

if __name__=='__main__':unittest.main(verbosity=2)

