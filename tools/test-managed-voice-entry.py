"""Self-contained Windows CPU/loopback tests, using no real engine, model, account or reference."""
import base64
import hashlib
import http.client
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import wave

ROOT=Path(__file__).resolve().parents[1]
ENTRY=ROOT/'tavern-kit/voice/managed_voice_entry.py'
spec=importlib.util.spec_from_file_location('voice_contract_fixture',ENTRY)
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
TOKEN='a'*64;SHUTDOWN='b'*64
def wav(seconds):
    f=io.BytesIO()
    with wave.open(f,'wb') as w:
        w.setnchannels(1);w.setsampwidth(2);w.setframerate(8000);w.writeframes(b'\0\0'*(seconds*8000))
    return f.getvalue()
def write(f,b):
    f.parent.mkdir(parents=True,exist_ok=True);f.write_bytes(b)

class FakeBackend:
    def __init__(self):
        self.started=threading.Event();self.release=threading.Event();self.block=False;self.unloads=0;self.stops=0;self.calls=[]
    def synthesize(self,text,mode,speed,reference_text,reference_file,cancel):
        self.calls.append((text,mode,speed,reference_text,reference_file.name))
        self.started.set()
        if self.block:self.release.wait(10)
        return wav(1)
    def unload(self):self.unloads+=1
    def stop(self):self.stops+=1;self.release.set()

class ContractTests(unittest.TestCase):
    def setUp(self):
        temp=ROOT.parent/'Cache'/'F8-Pinned-Media-1229'
        temp.mkdir(parents=True,exist_ok=True)
        self.temp=tempfile.TemporaryDirectory(dir=temp,prefix='fixture-managed-voice-')
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        (self.root/'Data/Settings/VoiceFallback').mkdir(parents=True)
        (self.root/'Library/References/Voice/samples').mkdir(parents=True)
        modelroot=self.root/'Models/Voice'
        speaker={'gpt':'Speakers/fixture.ckpt','sovits':'Speakers/fixture.pth'}
        files={}
        for rel in sorted(m.REQUIRED_BASE|set(speaker.values())|{'Base/G2PWModel/g2pW.onnx'}):
            obj=('pure-fixture:'+rel).encode();write(modelroot/rel,obj)
            files[rel]={'bytes':len(obj),'sha256':hashlib.sha256(obj).hexdigest()}
        self.receipt={'schema':1,'kind':'frost-local-voice-model-receipt','loader':'forced-weights-only-v1','version':'v5turbo','backend':'gpt-sovits-v5',
            'speaker':speaker,'files':files,'presets':{'preview':{'steps':4,'cfg':1.0},'quality':{'steps':16,'cfg':2.0}}}
        self.raw=wav(3)
        self.sample=self.root/'Library/References/Voice/samples/fixture.wav';write(self.sample,self.raw)
        book={'profiles':[{'id':'fixture','name':'Synthetic','file':'fixture.wav','text':'合成样本'}]}
        write(self.root/'Library/References/Voice/profiles.json',json.dumps(book,ensure_ascii=False).encode())
        self.assets=m.ModelAssets(self.root,self.receipt);self.refs=m.References(self.root)
        self.fake=FakeBackend();self.factories=0
        def factory(paths):
            self.factories+=1
            self.assertEqual(set(paths),set(files));return self.fake
        self.svc=m.VoiceService(self.assets,self.refs,factory,TOKEN,SHUTDOWN,'fixture-run',True)
        self.server=m.serve(self.svc,0);self.port=self.server.server_port
        self.thread=threading.Thread(target=self.server.serve_forever,daemon=True);self.thread.start()
        self.addCleanup(self.close)
    def close(self):
        self.svc.stop();self.svc.release_idle()
        self.server.shutdown();self.server.server_close();self.thread.join(3)
    def call(self,route,body=None,token=TOKEN,key='X-Tavern-Token',extra=None):
        client=http.client.HTTPConnection('127.0.0.1',self.port,timeout=12)
        headers={key:token}
        if extra:headers.update(extra)
        method='POST' if body is not None else 'GET'
        if body is not None:headers['Content-Type']='application/json'
        try:
            client.request(method,route,body=None if body is None else json.dumps(body).encode(),headers=headers)
            response=client.getresponse();content=response.read()
            return response.status,content if response.getheader('Content-Type')=='audio/wav' else json.loads(content)
        finally:client.close()
    def select(self):
        return self.call('/reference',{'profile_id':'fixture','audio':base64.b64encode(self.raw).decode(),'text':'合成样本'})
    def synth(self,**updates):
        return self.call('/synthesize',{'text':'仅合成测试','mode':'preview','speed':1.0,'gpu_managed':True,**updates})
    def test_exact_local_host_and_token_guard(self):
        self.assertEqual(self.call('/health',token='bad')[0],403)
        self.assertEqual(self.call('/health',extra={'Origin':'http://127.0.0.1:8222'})[0],403)
        self.assertEqual(self.call('/health',extra={'Host':'localhost:'+str(self.port)})[0],403)
        self.assertEqual(self.call('/shutdown',{},token=TOKEN,key='X-Tavern-Shutdown-Token')[0],403)
        status,data=self.call('/health')
        self.assertEqual(status,200);self.assertTrue(data['synthetic']);self.assertFalse(data['reference'])
        self.assertEqual(data['appIdentity'],'frost-native-voice');self.assertEqual(data['runId'],'fixture-run')
        self.assertEqual(self.factories,0)
    def test_exact_reference_no_duplicate_and_synthesis(self):
        self.assertEqual(self.select(),(200,{'ok':True,'applied_profile_id':'fixture'}))
        self.assertEqual(list(self.sample.parent.iterdir()),[self.sample])
        receipt=self.refs.receipt.read_bytes()
        self.assertEqual(self.call('/reference',{'profile_id':'fixture','audio':base64.b64encode(self.raw).decode(),'text':'changed'})[0],409)
        self.assertEqual(self.refs.receipt.read_bytes(),receipt)
        self.assertEqual(self.synth(gpu_managed=False)[0],403)
        self.assertEqual(self.synth(speed=5)[0],400)
        status,data=self.synth(mode='quality',speed=.85)
        self.assertEqual(status,200);self.assertEqual(m.valid_wav(data,False),1)
        self.assertEqual(self.fake.calls, [('仅合成测试','quality',.85,'合成样本','fixture.wav')])
        self.assertEqual(self.factories,1)
        self.assertEqual(self.call('/unload',{})[0],200);self.assertEqual(self.fake.unloads,1)
    def test_verified_health_uses_stable_path_and_handle_stamps(self):
        # Actual Windows path and handle ctime may disagree, while each is stable.
        p=self.root/'Models/Voice/Speakers/fixture.ckpt'
        os.utime(p,ns=(1700000000000000000,1700000000000000000))
        self.assertEqual(self.svc.health()['modelVerification'],'present-awaiting-byte-verification')
        with self.assets.locked():pass
        self.assertEqual(self.svc.health()['modelVerification'],'verified')
        previous=p.read_bytes();p.write_bytes(bytes([previous[0]^1])+previous[1:])
        self.assertEqual(self.svc.health()['modelVerification'],'present-awaiting-byte-verification')
        with self.assertRaises(ValueError):
            with self.assets.locked():pass
        fixed=json.loads(json.dumps(self.receipt));fixed['presets']={'preview':{'steps':4,'cfg':0},'quality':{'steps':16,'cfg':1.3}}
        self.assertEqual(m.parse_models(fixed)['presets']['preview']['cfg'],0)
        for invalid in (-.1,float('nan'),10.1):
            fixed['presets']['preview']['cfg']=invalid
            with self.assertRaises(ValueError):m.parse_models(fixed)
    def test_locked_g2p_uses_actual_modern_json_not_legacy_pickle(self):
        import ast
        from types import SimpleNamespace
        tree=ast.parse((ROOT/'tavern-kit/voice/managed_voice_backend.py').read_text('utf8'))
        rows=[x for x in tree.body if isinstance(x,ast.FunctionDef) and x.name=='_preload_g2p_en']
        self.assertEqual(len(rows),1)
        scope={};exec(compile(ast.Module(body=rows,type_ignores=[]),'first-party G2P compatibility','exec'),scope)
        preload=scope['_preload_g2p_en']; modern='taggers/averaged_perceptron_tagger_eng/'
        approved={modern,*(modern+'averaged_perceptron_tagger_eng.'+x+'.json' for x in ('classes','tagdict','weights'))}
        actual=object();other=object();calls=[];admitted=[]
        def find(name,*args,**kwargs):
            calls.append(name)
            if name in approved:return actual
            if name=='other-real-known':return other
            raise LookupError(name)
        data=SimpleNamespace(find=find);fake=SimpleNamespace(data=data)
        def load(name):
            admitted.append(name)
            self.assertIs(data.find('taggers/averaged_perceptron_tagger.zip'),actual)
            self.assertIs(data.find('other-real-known'),other)
            with self.assertRaises(LookupError):data.find('unknown-real-data')
            with self.assertRaises(LookupError):data.find('taggers/averaged_perceptron_tagger.zip', ['explicit-other-path'])
        preload(fake,load);self.assertIs(data.find,find)
        self.assertEqual(admitted,['g2p_en']);self.assertTrue(approved<=set(calls))
        with self.assertRaises(RuntimeError):preload(fake,lambda _:(_ for _ in ()).throw(RuntimeError('synthetic import failure')))
        self.assertIs(data.find,find)
        approved.remove(modern+'averaged_perceptron_tagger_eng.weights.json')
        with self.assertRaises(LookupError):preload(fake,load)
        self.assertEqual(admitted,['g2p_en']);self.assertIs(data.find,find)
        bad=json.loads(json.dumps(self.receipt));bad['files']['Base/nltk_data/taggers/averaged_perceptron_tagger.zip']={'bytes':9,'sha256':'a'*64}
        with self.assertRaises(ValueError):m.parse_models(bad)
    def test_original_named_speaker_folder_and_flat_paths(self):
        original=json.loads(json.dumps(self.receipt))
        nested=json.loads(json.dumps(self.receipt))
        for kind,rel in original['speaker'].items():
            target='Speakers/Synthetic Voice/'+Path(rel).name
            write(self.root/'Models/Voice'/target,(self.root/'Models/Voice'/rel).read_bytes())
            nested['speaker'][kind]=target
            nested['files'][target]=nested['files'].pop(rel)
        self.assertEqual(m.parse_models(original)['speaker'],original['speaker'])
        assets=m.ModelAssets(self.root,nested)
        with assets.locked() as paths:self.assertTrue(set(nested['speaker'].values())<=set(paths))
        for bad in ('Speakers/../a.ckpt','Speakers/a/../x.ckpt','Speakers/a/b/c.ckpt','Speakers/a\\b.ckpt','Speakers/C:/x.ckpt','Speakers/con/x.ckpt','Speakers/aux.ckpt','Speakers/dir /x.ckpt','Speakers/.ckpt','Speakers/x.pth','Speakers//x.ckpt'):
            self.assertFalse(m.speaker_asset_path(bad,'ckpt'),bad)
        bad=json.loads(json.dumps(nested));bad['files']['Speakers/Third/unused.ckpt']={'bytes':1,'sha256':'f'*64}
        with self.assertRaises(ValueError):m.parse_models(bad)
    def test_model_tamper_and_receipt_reject_code(self):
        self.assertEqual(self.select()[0],200)
        file=self.root/'Models/Voice/Speakers/fixture.pth';v=file.read_bytes();file.write_bytes(bytes([v[0]^1])+v[1:])
        self.assertEqual(self.synth()[0],503);self.assertEqual(self.factories,0)
        bad=json.loads(json.dumps(self.receipt));bad['files']['Base/G2PWModel/config.py']={'bytes':1,'sha256':'a'*64}
        with self.assertRaises(ValueError):m.parse_models(bad)
        bad=json.loads(json.dumps(self.receipt));bad['speaker']['gpt']='Speakers/../escape.ckpt'
        with self.assertRaises(ValueError):m.parse_models(bad)
    def test_reference_path_and_samples_not_modified(self):
        self.assertEqual(self.select()[0],200)
        self.assertEqual(self.synth()[0],200)
        other=self.sample.with_name('other.wav');write(other,wav(4))
        self.sample.write_bytes(wav(4));self.assertEqual(self.synth()[0],503)
        self.assertEqual(other.read_bytes(),wav(4))
        data=self.refs.receipt.read_bytes()
        self.assertEqual(self.call('/reference',{'profile_id':'../x','audio':base64.b64encode(self.raw).decode(),'text':'合成样本'})[0],400)
        self.assertEqual(self.refs.receipt.read_bytes(),data)
    def test_migrated_applied_sample_not_unacknowledged_desired(self):
        catalog=self.root/'Library/References/Voice/profiles.json'
        book=json.loads(catalog.read_text('utf-8'));book.update({'appliedId':'fixture','desiredId':'pending-missing'})
        write(catalog,json.dumps(book,ensure_ascii=False).encode())
        data=self.call('/health')[1]
        self.assertTrue(data['reference']);self.assertEqual(data['reference_profile_id'],'fixture')
        self.assertFalse(self.refs.receipt.exists())
        self.assertEqual(self.synth()[0],200)
        self.refs.receipt.write_text('{}','utf8')
        self.assertFalse(self.call('/health')[1]['reference'])
    def test_cancel_busy_shutdown(self):
        self.select();self.fake.block=True
        outcome=[]
        t=threading.Thread(target=lambda:outcome.append(self.synth()));t.start()
        self.assertTrue(self.fake.started.wait(5))
        self.assertEqual(self.call('/unload',{})[0],409)
        self.assertEqual(self.synth()[0],409)
        self.assertEqual(self.call('/stop',{}),(200,{'ok':True}))
        t.join(8);self.assertEqual(outcome[0][0],409)
        self.assertFalse(self.call('/health')[1]['busy'])
        self.assertEqual(self.call('/shutdown',{},token=SHUTDOWN,key='X-Tavern-Shutdown-Token'),(200,{'ok':True}))
        self.thread.join(5);self.assertFalse(self.thread.is_alive())
    def test_readonly_windows_and_private_source_gate(self):
        p=self.root/'Models/Voice/Speakers/fixture.ckpt'
        with m.frozen_read(p) as fh:
            self.assertTrue(fh.read(1))
            if os.name=='nt':
                with self.assertRaises(PermissionError):p.open('wb')
        env={**os.environ,'FROST_MANAGED_INSTALL':'1','FROST_MANAGED_PROFILE':'synthetic','FROST_MANAGED_STORAGE':str(self.root)}
        proc=subprocess.run([sys.executable,'-I','-B','-S',str(ENTRY)],cwd=ROOT,env=env,capture_output=True,timeout=15)
        self.assertEqual(proc.returncode,3);self.assertNotIn(b'traceback',proc.stderr.lower())

if __name__=='__main__':unittest.main(verbosity=2)

