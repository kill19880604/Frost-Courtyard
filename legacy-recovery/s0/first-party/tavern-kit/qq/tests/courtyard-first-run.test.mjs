import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { commitFirstRun, FirstRunError } from '../../../SillyTavern/src/courtyard-first-run.js';
import { firstRunName } from '../../../extensions/courtyard-workspace/first-run.js';

const base = () => ({
    firstRun: true, username: 'User', user_avatar: 'sample.png',
    power_user: { personas: {}, persona_descriptions: {}, untouched: { sample: 1 } },
    futureOption: { kept: true },
});
function fixture(t, profile = base()) {
    const dir = mkdtempSync(join(tmpdir(), 'frost-first-run-unit-'));
    const file = join(dir, 'settings.json');
    writeFileSync(file, JSON.stringify(profile, null, 4), 'utf8');
    t.after(() => { unlinkSync(file); rmdirSync(dir); });
    const call = (overrides = {}, write) => commitFirstRun({ file, account: 'test-account', write,
        input: { version: 1, account: 'test-account', avatarId: 'sample.png', name: ' 测试旅人 ', ...overrides } });
    return { call, file, bytes: () => readFileSync(file, 'utf8'), read: () => JSON.parse(readFileSync(file, 'utf8')) };
}

test('desktop first run: durable name, avatar binding, and firstRun advance together with unknowns intact', t => {
    const f = fixture(t);
    const ack = f.call();
    assert.deepEqual(ack, { version: 1, state: 'saved', avatarId: 'sample.png', username: '测试旅人', personaName: '测试旅人', descriptionCreated: true });
    const expected = base();
    expected.firstRun = false; expected.username = '测试旅人';
    expected.power_user.personas['sample.png'] = '测试旅人';
    expected.power_user.persona_descriptions['sample.png'] = { description: '', position: 0 };
    assert.deepEqual(f.read(), expected);
    assert.equal(firstRunName(' 测试旅人 '), '测试旅人');
});

test('desktop first run: migrated/forced setup preserves an already-bound persona and its separate active name', t => {
    const initial = base();
    initial.username = '已有显示名';
    initial.power_user.personas = { 'sample.png': '已有名字', 'other.png': '别的身份' };
    initial.power_user.persona_descriptions = { 'sample.png': { description: '合成描述', position: 4, lorebook: 'sample', futureProperty: [2] }, 'other.png': { description: 'other' } };
    const f = fixture(t, initial);
    assert.deepEqual(f.call(), { version: 1, state: 'saved', avatarId: 'sample.png', username: '已有显示名', personaName: '已有名字', descriptionCreated: false });
    assert.deepEqual(f.read(), { ...initial, firstRun: false });
});

test('desktop first run: a previously unbound avatar retains existing description and unknown fields', t => {
    const initial = base();
    initial.power_user.persona_descriptions['sample.png'] = { description: 'keep', position: 2, futureField: true };
    const f = fixture(t, initial);
    assert.equal(f.call().descriptionCreated, false);
    assert.deepEqual(f.read().power_user.persona_descriptions, initial.power_user.persona_descriptions);
});

test('desktop first run: already initialized and lost-receipt repeat return canonical reload without writing again', t => {
    const f = fixture(t);
    f.call();
    const bytes = f.bytes();
    assert.deepEqual(f.call({ name: '新表单不能覆盖' }, () => assert.fail('second write')), { version: 1, state: 'already-complete' });
    assert.equal(f.bytes(), bytes);
});

test('desktop first run: profiles and expected avatar are checked before writing', t => {
    const f = fixture(t);
    const bytes = f.bytes();
    for (const patch of [{ account: 'other-synthetic' }, { avatarId: 'other.png' }, { version: 0 }]) {
        assert.throws(() => f.call(patch), e => e instanceof FirstRunError && [400, 409].includes(e.status));
        assert.equal(f.bytes(), bytes);
    }
});

test('desktop first run: validate blank, internal control and Unicode count consistently before any write', t => {
    const f = fixture(t), before = f.bytes();
    for (const name of ['', '   ', '甲\n乙', '甲\t乙', '甲\u2028乙', '龙'.repeat(65), '😀'.repeat(65)]) {
        assert.equal(firstRunName(name), null);
        assert.throws(() => f.call({ name }), e => e instanceof FirstRunError && e.message === 'invalid-name');
        assert.equal(f.bytes(), before);
    }
    const limit = '😀'.repeat(64);
    assert.equal(firstRunName(limit), limit);
    assert.equal(f.call({ name: limit }).personaName, limit);
});

test('desktop first run: an atomic write failure leaves firstRun, name, and prior bytes unchanged, and can retry', t => {
    const f = fixture(t), before = f.bytes();
    assert.throws(() => f.call({}, () => { throw new Error('synthetic-disk-full'); }), /synthetic-disk-full/);
    assert.equal(f.bytes(), before);
    assert.equal(f.call().state, 'saved');
    assert.equal(f.read().firstRun, false);
});

test('desktop first run: unreadable legacy personas do not get reset into empty collections', t => {
    const initial = base(); initial.power_user.personas = ['legacy-unknown'];
    const f = fixture(t, initial), before = f.bytes();
    assert.throws(() => f.call(), e => e instanceof FirstRunError && e.message === 'unreadable-profile');
    assert.equal(f.bytes(), before);
});

test('registered ST settings route: synthetic current profile on loopback, clear acknowledgements/retry/failure, real disk contents', async t => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(tmpdir(), 'frost-first-run-http-'));
    t.after(() => {
        const root = fs.realpathSync.native(dir), baseDir = fs.realpathSync.native(tmpdir());
        assert.equal(path.dirname(root), baseDir); assert.ok(path.basename(root).startsWith('frost-first-run-http-'));
        fs.rmSync(root, { recursive: true, force: true });
    });
    const cfg = path.join(dir, 'fixture.yaml');
    fs.writeFileSync(cfg, '{}');
    // The real snapshot throttle arms a ten-minute maintenance timer. Preserve its
    // real behavior, but don't keep an otherwise-finished isolated Node test alive.
    const schedule = globalThis.setTimeout;
    t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
        const timer = schedule(fn, ms, ...args);
        if (ms === 10 * 60 * 1000) timer.unref();
        return timer;
    });
    const { setConfigFilePath } = await import('../../../SillyTavern/src/util.js');
    setConfigFilePath(cfg);
    globalThis.DATA_ROOT = dir; globalThis.COMMAND_LINE_ARGS = {};
    const profile = path.join(dir, 'synthetic-account');
    fs.mkdirSync(path.join(profile, 'backups'), { recursive: true });
    const settings = path.join(profile, 'settings.json');
    fs.writeFileSync(settings, JSON.stringify(base()));
    const { default: express } = await import('../../../SillyTavern/node_modules/express/index.js');
    const { router } = await import('../../../SillyTavern/src/endpoints/settings.js');
    const app = express(); app.use(express.json());
    // The fixture supplies the already authenticated user that ST normally derives.
    // It checks the actual route/storage, not production authentication middleware.
    app.use((req, _res, next) => {
        req.user = { profile: { handle: 'synthetic-account' }, directories: { root: profile } };
        next();
    });
    app.use('/api/settings', router);
    const server = await new Promise((resolve, reject) => {
        const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); listener.once('error', reject);
    });
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    const url = 'http://127.0.0.1:' + server.address().port + '/api/settings/courtyard-first-run';
    const send = overrides => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ account: 'synthetic-account', version: 1, avatarId: 'sample.png', name: '集成样例', ...overrides }) });
    const invalid = await send({ name: '   ' });
    assert.equal(invalid.status, 400); assert.equal((await invalid.json()).error, 'invalid-name');
    const swapped = await send({ account: 'alternate-fixture' });
    assert.equal(swapped.status, 409); assert.equal((await swapped.json()).error, 'profile-changed');
    assert.equal(JSON.parse(fs.readFileSync(settings)).firstRun, true);
    const response = await send({});
    assert.equal(response.status, 200); assert.equal((await response.json()).state, 'saved');
    const bytes = fs.readFileSync(settings, 'utf8'); assert.equal(JSON.parse(bytes).firstRun, false);
    assert.equal(JSON.parse(bytes).power_user.personas['sample.png'], '集成样例');
    const repeat = await send({ name: '不能覆盖' });
    assert.equal(repeat.status, 200); assert.equal((await repeat.json()).state, 'already-complete');
    assert.equal(fs.readFileSync(settings, 'utf8'), bytes);
    fs.renameSync(settings, path.join(profile, 'saved-fixture.json'));
    const missing = await send({});
    assert.equal(missing.status, 500); assert.equal((await missing.json()).error, 'save-failed');
});

test('first-run release overlay is hash-listed, and tracked/untracked ST assembly plans include it exactly once', async t => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { createHash } = await import('node:crypto');
    const { execFileSync } = await import('node:child_process');
    const { analyzeProjectDependencies, buildReleaseManifest, trackedStSourcesToStage } =
        await import('../../release-manifest.mjs');
    const root = fs.mkdtempSync(path.join(tmpdir(), 'frost-first-run-stage-'));
    t.after(() => {
        const resolved = fs.realpathSync.native(root);
        assert.equal(path.dirname(resolved), fs.realpathSync.native(tmpdir()));
        assert.ok(path.basename(resolved).startsWith('frost-first-run-stage-'));
        fs.rmSync(resolved, { recursive: true, force: true });
    });
    const helper = 'SillyTavern/src/courtyard-first-run.js';
    const st = path.join(root, 'SillyTavern');
    fs.mkdirSync(path.join(st, 'src'), { recursive: true });
    assert.ok(analyzeProjectDependencies(root).missingDependencies.some(dep => dep.resolved === helper));
    const bytes = Buffer.from('export const syntheticFixture = 1;\n');
    fs.writeFileSync(path.join(root, helper), bytes);
    fs.writeFileSync(path.join(st, 'src', 'unlisted-local.js'), 'synthetic unknown');
    const git = fs.existsSync('C:/Program Files/Git/cmd/git.exe') ? 'C:/Program Files/Git/cmd/git.exe' : 'git';
    execFileSync(git, ['init', '-q'], { cwd: st, windowsHide: true });
    const inventory = () => buildReleaseManifest(root);
    const expectedHash = createHash('sha256').update(bytes).digest('hex');
    const untracked = inventory();
    assert.deepEqual(untracked.runtimeRequired.filter(item => item.path.startsWith('SillyTavern/')).map(item => item.path), [helper]);
    assert.equal(untracked.runtimeRequired.find(item => item.path === helper).sha256, expectedHash);
    assert.ok(untracked.untrackedRequiredRuntimeFiles.includes(helper));
    // Model the exact assembly code: hashes are copied first, then remaining tracked ST paths.
    const oldTracked = ['public/script.js', 'src/endpoints/settings.js', 'data/default-user/settings.json', 'Start.bat'];
    const staged = untracked.runtimeRequired.map(item => item.path);
    assert.equal([...staged, ...trackedStSourcesToStage(oldTracked, staged)].filter(rel => rel === helper).length, 1);
    // Only the isolated synthetic checkout is ever indexed. The production tree is untouched.
    execFileSync(git, ['add', '--', 'src/courtyard-first-run.js'], { cwd: st, windowsHide: true });
    const tracked = inventory();
    assert.equal(tracked.runtimeRequired.find(item => item.path === helper).gitTracked, true);
    assert.ok(!tracked.untrackedRequiredRuntimeFiles.includes(helper));
    const liveTracked = execFileSync(git, ['ls-files', '-z'], { cwd: st, encoding: 'utf8', windowsHide: true }).split('\0').filter(Boolean);
    const preCopied = tracked.runtimeRequired.map(item => item.path);
    const remaining = trackedStSourcesToStage([...oldTracked, ...liveTracked], preCopied);
    assert.deepEqual(remaining, ['SillyTavern/public/script.js', 'SillyTavern/src/endpoints/settings.js']);
    assert.equal([...preCopied, ...remaining].filter(rel => rel === helper).length, 1);
    // Confirm actual runtime graph and content, without querying any real profile.
    const actual = new URL('../../../', import.meta.url);
    assert.ok(analyzeProjectDependencies((await import('node:url')).fileURLToPath(actual)).runtimeEntries.some(item => item.path === helper));
});
