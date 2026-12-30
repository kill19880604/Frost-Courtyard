"""Pure new temporary data tests: no vendor import, model/GUI/audio generation or network."""
import importlib.util,hashlib,io,json,os,sys,tempfile,unittest,wave,asyncio,types
from pathlib import Path
source=Path(__file__).resolve().parents[1]
def load(name,leaf):
 spec=importlib.util.spec_from_file_location(name,source/leaf);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
comfy=load('comfy_pure','tavern-kit/drawing/managed_comfy_entry.py');voice=load('voice_pure','tavern-kit/voice/managed_voice_entry.py')
def sha(b):return hashlib.sha256(b).hexdigest()
class LocalQualificationTest(unittest.TestCase):
 def test_three_exact_weights_and_change(self):
  with tempfile.TemporaryDirectory(prefix='qualification-weights-') as d:
   top=Path(d).resolve();owner=top/'owner';storage=top/'fixture';storage.mkdir();image=owner/'Models'/'Image';rows=[]
   for kind,category in [('model','diffusion_models'),('encoder','text_encoders'),('vae','vae')]:
    folder=image/category;folder.mkdir(parents=True);b=kind.encode();name=kind+'.safetensors';(folder/name).write_bytes(b);rows.append({'kind':kind,'name':name,'bytes':len(b),'sha256':sha(b)});(folder/'unselected.safetensors').write_bytes(b'not read')
   q={'ownerStorageRoot':str(owner),'image':{'assets':rows}};root,members=comfy.exact_qualification_image(q,storage);self.assertEqual(root,image);self.assertEqual(len(members),3);self.assertFalse(any('unselected' in x for x in members));
   with comfy.lock_qualification_assets(q,{'qualificationAssets':members}):pass
   (image/'vae'/'vae.safetensors').write_bytes(b'bad')
   with self.assertRaises(ValueError):
    with comfy.lock_qualification_assets(q,{'qualificationAssets':members}):pass
 def test_one_dispatch_file_per_kind(self):
  with tempfile.TemporaryDirectory(prefix='qualification-dispatch-') as d:
   root=Path(d).resolve();q={'reviewSha256':'a'*64};comfy.qualification_dispatch(root,q,'image');self.assertRaises(FileExistsError,comfy.qualification_dispatch,root,q,'image');voice.qualification_dispatch(root,q,'voice');self.assertRaises(FileExistsError,voice.qualification_dispatch,root,q,'voice');self.assertEqual(len(list(root.iterdir())),2)
 def test_fixed_comfy_prompt_owner_only_once_even_if_engine_reopens(self):
  with tempfile.TemporaryDirectory(prefix='qualification-comfy-owner-') as d:
   top=Path(d).resolve();root=top/'Programs'/'Frost Courtyard QA'/'versions'/'local-qa';state=top/'Frost Courtyard QA'/'ManagedState'/'local-qa';root.mkdir(parents=True);state.mkdir(parents=True);q={'reviewSha256':'a'*64};token='b'*64
   (state/'.frost-managed-state-v2.json').write_text(json.dumps({'schema':2,'purpose':'fresh-program-browser-state','profile':'synthetic','stateId':'local-qa'}))
   (state/'.local-media-qualification-image.json').write_text(json.dumps({'schema':1,'kind':'image','reviewSha256':q['reviewSha256'],'consumed':True}))
   class PromptServer:
    def __init__(self):self.app=types.SimpleNamespace(middlewares=[])
   previous={k:sys.modules.get(k) for k in ('server','aiohttp')}
   sys.modules['server']=types.SimpleNamespace(PromptServer=PromptServer);sys.modules['aiohttp']=types.SimpleNamespace(web=types.SimpleNamespace(middleware=lambda f:f,Response=lambda **x:x))
   try:
    comfy.install_qualification_prompt_guard(root,q,55001,token);m=PromptServer().app.middlewares[0];calls=[]
    async def downstream(req):calls.append(req.path);return {'status':200}
    def request(path,owner=True,method='POST'):
     h={'X-Frost-Qualification-Comfy':token}if owner else {};return asyncio.run(m(types.SimpleNamespace(method=method,path=path,remote='127.0.0.1',host='127.0.0.1:55001',headers=h),downstream))['status']
    self.assertEqual(request('/prompt',False),403);self.assertEqual(request('/api/prompt'),403);self.assertEqual(request('/upload/image'),403);self.assertEqual(request('/prompt'),200);self.assertEqual(request('/prompt'),409);self.assertEqual(request('/free'),200);self.assertEqual(calls,['/prompt','/free']);self.assertTrue((state/'.local-media-qualification-image-dispatched.json').is_file())
   finally:
    for k,v in previous.items():
     if v is None:sys.modules.pop(k,None)
     else:sys.modules[k]=v
 def test_old_preview_zero_cfg_allowed_without_disabling_other_validation(self):
  refs=voice.REQUIRED_BASE|{'Speakers/gpt.ckpt','Speakers/sovits.pth','Base/G2PWModel/g2pW.onnx'}
  receipt={'schema':1,'kind':'frost-local-voice-model-receipt','loader':'forced-weights-only-v1','version':'v5turbo','backend':'gpt-sovits-v5','speaker':{'gpt':'Speakers/gpt.ckpt','sovits':'Speakers/sovits.pth'},'files':{n:{'bytes':1,'sha256':'a'*64}for n in refs},'presets':{'preview':{'steps':4,'cfg':0},'quality':{'steps':16,'cfg':1.3}}}
  self.assertEqual(voice.parse_models(receipt),receipt)
  for bad in (-.1,10.1,True,'0'):
   receipt['presets']['preview']['cfg']=bad;self.assertRaises(ValueError,voice.parse_models,receipt)
  receipt['presets']['preview']['cfg']=0;receipt['files'].pop('Speakers/gpt.ckpt');self.assertRaises(ValueError,voice.parse_models,receipt)
 def test_fixed_original_reference_readonly_and_no_other_reference(self):
  with tempfile.TemporaryDirectory(prefix='qualification-reference-') as d:
   top=Path(d).resolve();owner=top/'owner';storage=top/'fixture';storage.mkdir();samples=owner/'Library'/'References'/'Voice'/'samples';samples.mkdir(parents=True);out=io.BytesIO()
   with wave.open(out,'wb') as w:w.setnchannels(1);w.setsampwidth(2);w.setframerate(16000);w.writeframes(b'\0\0'*48000)
   data=out.getvalue();p=samples/'fixed.wav';p.write_bytes(data);(samples/'other.wav').write_bytes(b'not selected')
   q={'ownerStorageRoot':str(owner),'voice':{'reference':{'id':'fixture-ref','file':'fixed.wav','sha256':sha(data),'bytes':len(data),'text':'synthetic only'}}};r=voice.QualificationReference(storage,q);self.assertEqual(r.active()[1],p);self.assertRaises(voice.Rejected,r.select,'other');self.assertEqual(p.read_bytes(),data);q['voice']['reference']['sha256']='f'*64;self.assertIsNone(r.active())
if __name__=='__main__':unittest.main()