// Native login delegates to the user's existing OneBot component. QQ v11 does not
// define an account QR/restore RPC, and the former bundled local adapter is retired.
// The bridge never calls the external control page nor exposes its credentials.
const fail=(status,message)=>Object.assign(Error(message),{statusCode:status});
const isQQ=s=>typeof s==='string'&&/^[1-9]\d{4,12}$/.test(s);
function standardControl(backend,provider){
 const configured=backend?.launcher?.webuiUrl;
 if(typeof configured!=='string')return '';
 // Only the documented loopback control surface, not a configured arbitrary URL.
 // Do not accept user info, a query, fragment, redirect, wildcard or alternate port.
 if(provider==='llbot'&&/^http:\/\/(127\.0\.0\.1|localhost):3080\/?$/.test(configured))return 'http://127.0.0.1:3080/';
 if(provider==='napcat'&&/^http:\/\/(127\.0\.0\.1|localhost):6099\/webui\/?$/.test(configured))return 'http://127.0.0.1:6099/webui';
 return '';
}
export function nativeQQLogin({backend,bot,preference,synthetic,request,open=false}){
 const account=preference?.account||'',revision=preference?.revision;
 if((account!==''&&!isQQ(account))||!Number.isSafeInteger(revision)||revision<0||
    request?.account!==account||request?.revision!==revision||bot?.online===true&&bot.account!==account)
  throw fail(409,'QQ 当前账号或设置已变化，请刷新。');
 const external=backend?.mode==='external'||backend?.mode==='napcat',
  provider=backend?.mode==='napcat'||backend?.provider==='napcat'?'napcat':backend?.provider==='llbot'||backend?.mode==='external'&&!backend?.provider?'llbot':'custom';
 const disabled=synthetic===true||backend?.synthetic===true||backend?.transportEnabled===false;
 const control=external&&!disabled?standardControl(backend,provider):'';
 if(open&&(!control||request?.action!=='open-control'||request?.confirmed!==true))
  throw fail(control?400:503,'当前没有已支持的外部 QQ 登录控制页。');
 return {account,revision,provider,mode:disabled?'synthetic-disabled':external?'external-control':'unavailable',
  connected:bot?.online===true,controlUrl:open?control:'',canOpenControl:Boolean(control),canQr:false,canRestore:false};
}
