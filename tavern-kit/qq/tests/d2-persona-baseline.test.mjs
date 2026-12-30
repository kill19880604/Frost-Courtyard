import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const root=new URL('../../../',import.meta.url);
const read=p=>fs.readFileSync(new URL(p,root),'utf8');
test('daily persona config registers Frost form, authenticated narrow routes, and guarded legacy save',()=>{
    const ui=read('extensions/courtyard-workspace/workspace.js'),routes=read('SillyTavern/src/endpoints/settings.js');
    const host=read('SillyTavern/public/script.js');
    assert.ok(ui.includes('mountPersonaPanel('));
    assert.ok(routes.includes("router.post('/courtyard-persona/write'"));
    assert.ok(routes.includes('guardLegacyPersonaSave('));
    assert.ok(routes.includes('request.user?.directories'));
    assert.ok(host.includes('queuePersonaSettingsWrite'));
    assert.ok(host.includes('X-Courtyard-Persona-Epoch'));
});
