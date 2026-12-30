import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';

const conflict = (code, message) => Object.assign(Error(message), {code, status:409, statusCode:409});
export const revisionOf = bytes => createHash('sha256').update(bytes).digest('hex');

// File bytes, not integrity (identity) or mtime, identify the snapshot.
export function snapshot(file) {
    let bytes;
    try { bytes = fs.readFileSync(file); }
    catch (e) {
        if (e.code === 'ENOENT') return { revision:'missing', rows:[] };
        throw e;
    }
    return parseSnapshotBytes(bytes);
}
export function parseSnapshotBytes(bytes) {
    if (!bytes.length) return { revision:revisionOf(bytes), rows:[] };
    const text = bytes.toString('utf8');
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
    while (lines.at(-1) === '') lines.pop();
    if (!lines.length || !Buffer.from(text).equals(bytes)) throw Object.assign(conflict('CHAT_CORRUPT','聊天文件编码无效或只含空白。'),{lineNumber:1});
    const rows = lines.map((line, i) => {
        try {
            const obj = JSON.parse(line);
            if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
        } catch {}
        throw Object.assign(conflict('CHAT_CORRUPT', `聊天记录第 ${i + 1} 行无法读取，已停止写入。`),{lineNumber:i+1});
    });
    return { revision:revisionOf(bytes), rows };
}

// All mutations below are synchronous. One directory lock also covers sibling
// files during branch creation, guarded deletion and rename.
export function withSessionLock(file, fn) {
    const dir = path.dirname(file);
    fs.mkdirSync(dir, {recursive:true});
    const lock = path.join(dir,'.frost-write.lock');
    // Publish an already populated owner directory in one rename. An unknown
    // predecessor (including a legacy empty lock) is never removed by age.
    const owner = 'owner-' + randomUUID() + '.json';
    // Node's Windows mkdtemp requires a namespaced prefix for long paths.
    // Keep one exclusive ticket directory and the same atomic publication.
    const pending = fs.mkdtempSync(path.toNamespacedPath(path.join(dir,'.frost-ticket-')));
    const ticket = path.join(pending,owner);
    const busy = () => conflict('CHAT_BUSY','会话正在写入，或旧写锁尚未核实；请稍后重试。');
    let acquired = false;
    try {
        fs.writeFileSync(ticket, JSON.stringify({v:1,host:os.hostname(),pid:process.pid}), {flag:'wx'});
        for (let i=0; i<4; i++) {
            // POSIX rename could replace an *empty* legacy directory, so check
            // it before attempting publication. Cooperative owners are nonempty.
            if (fs.existsSync(lock)) {
                let entries;
                try { entries = fs.readdirSync(lock); } catch (e) { if(e.code==='ENOENT') continue; throw busy(); }
                if(entries.length!==1)throw busy();
                const recovery=/^reclaim-([1-9][0-9]{0,11})-[0-9a-f-]{36}\.json$/.exec(entries[0]);
                if(!recovery && !/^owner-[0-9a-f-]{36}\.json$/.test(entries[0]))throw busy();
                const observed = path.join(lock,entries[0]);
                let prior;
                try { prior=JSON.parse(fs.readFileSync(observed,'utf8')); }
                catch(e) { if(e.code==='ENOENT') continue; throw busy(); }
                if(prior.v!==1 || prior.host!==os.hostname() || !Number.isSafeInteger(prior.pid) || prior.pid<=0) throw busy();
                let dead=false;
                try { process.kill(recovery ? Number(recovery[1]) : prior.pid,0); }
                catch(e) { dead=e.code==='ESRCH'; }
                if (!dead) throw busy(); // PID reuse / access denied both fail closed
                // Claim this *specific* dead owner's marker before retiring the
                // directory. A racing reaper cannot rename a newer owner's lock.
                // A crash at any boundary leaves a nonempty, identifiable lock.
                const marker='reclaim-'+process.pid+'-'+randomUUID()+'.json';
                try {fs.renameSync(observed,path.join(lock,marker));} catch(e){if(e.code==='ENOENT')continue;throw busy();}
                const retired=path.join(dir,'.frost-retired-'+randomUUID());
                fs.renameSync(lock,retired);
                fs.unlinkSync(path.join(retired,marker));fs.rmdirSync(retired);
                continue;
            }
            try { fs.renameSync(pending,lock); acquired=true; break; }
            catch(e) { if(fs.existsSync(lock)) continue; throw e; }
        }
        if(!acquired) throw busy();
        return fn();
    } finally {
        if (acquired) {
            const retired=path.join(dir,'.frost-retired-'+randomUUID());
            fs.renameSync(lock,retired); // new writers can enter; no shared empty-lock interval
            fs.unlinkSync(path.join(retired,owner));fs.rmdirSync(retired);
        } else {
            if (fs.existsSync(ticket)) fs.unlinkSync(ticket);
            if (fs.existsSync(pending)) fs.rmdirSync(pending);
        }
    }
}

export function expectSnapshot(file, revision) {
    const current = snapshot(file);
    if (current.revision !== revision)
        throw conflict('CHAT_CHANGED','会话已更新，请先重载或另存当前编辑。');
    return current;
}
