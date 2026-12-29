// Frozen 1.19 getSortedEntries/getStringHash/parseDecorators contract from
// SillyTavern/public/scripts/world-info.js and utils.js (project's AGPL-3.0 fork).
// No ST import, DOM, account lookup, extension hooks or inference.
const known=['@@activate','@@dont_activate'];
function parseDecorators(content){
    const isKnown=data=>{if(data.startsWith('@@@'))data=data.substring(1);return known.some(k=>data.startsWith(k));};
    if(content.startsWith('@@')){
        let newContent=content,decorators=[],fallbacked=false;const lines=content.split('\n');
        for(let i=0;i<lines.length;i++){
            if(lines[i].startsWith('@@')){
                if(lines[i].startsWith('@@@')&&!fallbacked)continue;
                if(isKnown(lines[i])){decorators.push(lines[i].startsWith('@@@')?lines[i].substring(1):lines[i]);fallbacked=false;}
                else fallbacked=true;
            }else{newContent=lines.slice(i).join('\n');break;}
        }
        return [decorators,newContent];
    }
    return [[],content];
}
function getStringHash(str,seed=0){
    if(typeof str!=='string')return 0;
    let h1=0xdeadbeef^seed,h2=0x41c6ce57^seed;
    for(let i=0,ch;i<str.length;i++){ch=str.charCodeAt(i);h1=Math.imul(h1^ch,2654435761);h2=Math.imul(h2^ch,1597334677);}
    h1=Math.imul(h1^(h1>>>16),2246822507)^Math.imul(h2^(h2>>>13),3266489909);
    h2=Math.imul(h2^(h2>>>16),2246822507)^Math.imul(h1^(h1>>>13),3266489909);
    return 4294967296*(2097151&h2)+(h1>>>0);
}
const sortFn=(a,b)=>b.order-a.order;
// Caller supplies verified binding facts from the same authenticated profile and
// selected conversation. No request body is allowed to choose a filesystem root.
export function loadBoundWorldbookEntries(repository,{global=[],primary='',additional=[],chat='',persona='',strategy=1}={}){
    const names=[...new Set([...global,primary,...additional,chat,persona].filter(Boolean))];
    const group=repository.readGroup(names);
    const read=name=>Object.values(group.get(name)?.data.entries??{}).map(({uid,...rest})=>({uid,world:name,...rest}));
    const globalLore=global.flatMap(read);
    const characterLore=[...new Set([primary,...additional].filter(Boolean))].filter(name=>!global.includes(name)&&name!==chat&&name!==persona).flatMap(read);
    const chatLore=chat&&!global.includes(chat)?read(chat):[];
    const personaLore=persona&&persona!==chat&&!global.includes(persona)?read(persona):[];
    let entries;
    if(Number(strategy)===1)entries=[...characterLore.sort(sortFn),...globalLore.sort(sortFn)];
    else if(Number(strategy)===2)entries=[...globalLore.sort(sortFn),...characterLore.sort(sortFn)];
    else entries=[...globalLore,...characterLore].sort(sortFn);
    entries=[...chatLore.sort(sortFn),...personaLore.sort(sortFn),...entries].map(entry=>{
        const [decorators,content]=parseDecorators(entry.content||'');
        return {...entry,decorators,content};
    }).map(entry=>({...entry,hash:getStringHash(JSON.stringify(entry))}));
    return {entries,revisions:Object.fromEntries([...group].map(([name,value])=>[name,value.revision]))};
}
