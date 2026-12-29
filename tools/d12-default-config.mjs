// Mint a *new* standalone configuration from public upstream defaults, never user config.
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
export function writeDefaultConfig(st){
 const dir=path.resolve(st),file=path.join(dir,'config.yaml');
 if(fs.existsSync(file))throw Error('Refuse to overwrite an existing ST configuration');
 const pub=path.join(dir,'default/config.yaml');const yaml=fs.readFileSync(pub,'utf8');
 const rule=/^browserLaunch:[^\r\n]*\r?\n(?:[ \t]+#[^\r\n]*\r?\n|[ \t]*\r?\n)*[ \t]+enabled:\s*(?:true|false)\s*$/m;
 if(!rule.test(yaml)||!/^listen:\s*false\s*$/m.test(yaml))throw Error('Review changed upstream public configuration');
 fs.writeFileSync(file,yaml.replace(rule,'browserLaunch:\n  enabled: false'),{flag:'wx'});
}
if(import.meta.main){if(!process.argv[2])throw Error('Provide a fresh public ST checkout/stage');writeDefaultConfig(process.argv[2]);}
