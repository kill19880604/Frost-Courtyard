// This approval is *in addition* to, not instead of, the installed application's byte ledger.
// It is deliberately not a general OS-command capability or a user-supplied path.
export function validModelSystemTool(r){
  const fields=['state','kind','knownFolder','name','version','bytes','sha256','signerThumbprint','reviewSha256'];
  return !!r&&Object.keys(r).every(k=>fields.includes(k))&&r.state==='enabled'
    &&r.kind==='windows-inbox-curl-v1'&&r.knownFolder==='System'&&r.name==='curl.exe'
    &&typeof r.version==='string'&&/^[0-9]+(?:\.[0-9]+){1,3}$/.test(r.version)
    &&Number.isSafeInteger(r.bytes)&&r.bytes>0&&r.bytes<32*1024**2
    &&/^[a-f0-9]{64}$/i.test(r.sha256)&&/^[a-f0-9]{40}$/i.test(r.signerThumbprint)&&/^[a-f0-9]{64}$/i.test(r.reviewSha256);
}

