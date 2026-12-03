import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import vm from 'node:vm';

async function frontend() {
    const context = vm.createContext({window: {}, console, Uint8Array});
    for (const name of ['emulator', 'GameManager']) {
        vm.runInContext(await readFile(new URL(`../data/src/${name}.js`, import.meta.url), 'utf8'), context);
    }
    return context;
}

test('the 4.2.3 frontend registers the migrated core families', async () => {
    const context = await frontend();
    const cores = vm.runInContext('EmulatorJS.prototype.getCores.call({})', context);
    assert.ok(cores.snes.includes('bsnes'));
    assert.ok(cores.segaMD.includes('genesis_plus_gx_wide'));
    assert.ok(cores.intv.includes('freeintv'));
    assert.ok(cores['3ds'].includes('azahar'));
    assert.ok(cores.model3.includes('supermodel'));
});

test('native callback snapshots keep the bytes supplied by the core', async () => {
    const context = await frontend();
    context.manager = {Module: {EmulatorJSGetState: () => Uint8Array.of(4, 2, 3)}};
    const state = vm.runInContext('EJS_GameManager.prototype.getState.call(manager)', context);
    assert.deepEqual(state, Uint8Array.of(4, 2, 3));
});

test('pointer snapshots continue to read the native state range', async () => {
    const context = await frontend();
    context.manager = {Module: {HEAPU8: Uint8Array.of(0, 4, 2, 3)}, functions: {saveStateInfo: () => '3|1|1'}};
    assert.deepEqual(vm.runInContext('EJS_GameManager.prototype.getState.call(manager)', context), Uint8Array.of(4, 2, 3));
});

test('unsupported future core interfaces fail the version check', async () => {
    const context = await frontend();
    assert.throws(() => vm.runInContext(`EmulatorJS.prototype.checkCoreCompatibility.call({
        ejs_version: '4.2.3', getCore: () => 'fceumm',
        versionAsInt: EmulatorJS.prototype.versionAsInt,
        localization: value => value, startGameError() {}
    }, {minimumEJSVersion: '9.0.0'})`, context), /Core requires/);
});
