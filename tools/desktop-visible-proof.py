"""Proof from the actual initialized WebView2 test profile, never the user's active session."""
import argparse, base64, hashlib, json, os
from pathlib import Path
from urllib.parse import unquote, urlparse
from playwright.sync_api import sync_playwright

def main():
    a=argparse.ArgumentParser()
    a.add_argument('--cdp', required=True); a.add_argument('--origin', required=True)
    a.add_argument('--profile', type=Path, required=True); a.add_argument('--program',type=Path,required=True)
    a.add_argument('--out',type=Path,required=True); a.add_argument('--mode',choices=['write','reopen'],required=True)
    a.add_argument('--receipt-tag',choices=['after-interactions'],default=None)
    opts=a.parse_args()
    profile=opts.profile.resolve(strict=True); program=opts.program.resolve(strict=True)
    web=profile/'web/default-user'
    if (program/'frost-install-v2.json').is_file():
        from qa_managed_fixture import checked
        web=checked(program,profile,opts.out)['web']
    else:
        if not (profile/'synthetic-s0.marker').is_file() or program.parent.parent.name!='S0-QA' or not (program.parent/'qa-candidate.json').is_file():
            raise RuntimeError('Expected a verified isolated candidate and a synthetic profile')
        if profile.parent!=program.parent.parent or opts.out.resolve().parent!=profile: raise RuntimeError('Output outside QA profile')
    for u in [opts.cdp,opts.origin]:
        uri=urlparse(u)
        if uri.scheme!='http' or uri.hostname!='127.0.0.1' or not (18000<uri.port<48000) or uri.username or uri.password:
            raise RuntimeError('Only QA loopback ports are allowed')
    opts.out.mkdir(exist_ok=True)
    with sync_playwright() as pw:
        browser=pw.chromium.connect_over_cdp(opts.cdp,timeout=15000)
        pages=[p for ctx in browser.contexts for p in ctx.pages if p.url.startswith(opts.origin+'/')]
        if len(pages)!=1: raise RuntimeError('Expected exactly one matching isolated WebView: '+str(len(pages)))
        page=pages[0]
        page.wait_for_load_state('domcontentloaded')
        page.wait_for_function("document.querySelector('#cw-app,#courtyard-workspace,.cw-app,.cw-workspace') || document.querySelector('[id^=cw-]')",timeout=25000)
        ctx=page.context.new_cdp_session(page)
        parsed={}
        ctx.on('Debugger.scriptParsed', lambda event: parsed.update({event['url']:event['scriptId']}) if event.get('url','').startswith(opts.origin+'/') else None)
        ctx.send('Debugger.enable'); page.wait_for_timeout(200)
        hashes={}
        extension_paths={n:('/scripts/extensions/third-party/courtyard-workspace/'+n,program/'extensions'/'courtyard-workspace'/n) for n in ['index.js','app.js','conversation-commands.js']}
        changed={'frost-revisions.js':('/scripts/frost-revisions.js',program/'SillyTavern'/'public'/'scripts'/'frost-revisions.js'),'st-main-script.js':('/script.js',program/'SillyTavern'/'public'/'script.js')}
        for name,(urlpath,sourcefile) in {**extension_paths,**changed}.items():
            keys=[k for k in parsed if unquote(urlparse(k).path)==urlpath]
            if len(keys)!=1: raise RuntimeError('Loaded module missing or ambiguous: '+name)
            code=ctx.send('Debugger.getScriptSource',{'scriptId':parsed[keys[0]]})['scriptSource']
            loader_hash=hashlib.sha256(code.encode('utf8')).hexdigest()
            canonical_hash=hashlib.sha256(sourcefile.read_text(encoding='utf-8-sig').encode('utf8')).hexdigest()
            # Browser scripts preserve CRLF; normalize text only if necessary, explicitly reported.
            normalized=hashlib.sha256(code.replace('\r\n','\n').encode('utf8')).hexdigest()
            if normalized!=canonical_hash: raise RuntimeError('Runtime code mismatch: '+name)
            hashes[name]={'compiledTextSha256':loader_hash,'normalizedMatched':True,'sourceTextSha256':canonical_hash}
        ctx.send('Debugger.disable')
        settings=json.loads((web/'settings.json').read_text(encoding='utf-8-sig'))
        if settings.get('firstRun') is not False or settings.get('username')!='Storage QA':
            raise RuntimeError('Not the initialized synthetic identity')
        tag=('-'+opts.receipt_tag) if opts.receipt_tag else ''
        if not opts.receipt_tag: page.screenshot(path=str(opts.out/('initialized-'+opts.mode+'.png')))
        result={'profile':'already-initialized synthetic Storage QA','mode':opts.mode,'origin':opts.origin,'loadedModules':hashes,'viewport':page.evaluate('({width:innerWidth,height:innerHeight,dpr:devicePixelRatio})'),'actualDesktopWebView':True}
        (opts.out/('loaded-'+opts.mode+tag+'.json')).write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf8')
        print('Loaded UI matches frozen candidate: '+', '.join(hashes))
        ctx.detach()
if __name__=='__main__': main()
