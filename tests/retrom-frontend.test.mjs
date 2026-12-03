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


test('cartridge archives for the wide Mega Drive core are not converted to CD cues', async () => {
    const context = await frontend();
    context.File = class File {};
    context.emulator = {
        config: {gameUrl: 'sample.zip'}, debug: true, extensions: ['smd', 'cue', 'm3u'],
        getCore: family => family ? 'segaMD' : 'genesis_plus_gx_wide',
        localization: value => value, textElem: {}, getBaseFileName: () => 'sample.zip',
        downloadFile: async () => ({data: new Uint8Array(), headers: {}}), toData: () => false,
        checkCompression: async (bytes, message, file) => file('sample.smd', Uint8Array.of(1)),
        gameManager: {FS: {writeFile() {}}, createCueFile: () => 'incorrect.cue'},
        saveInBrowserSupported: () => false
    };
    await vm.runInContext('EmulatorJS.prototype.downloadRom.call(emulator)', context);
    assert.equal(context.emulator.fileName, 'sample.smd');
});


test('a deferred range core keeps its complete archive at the native content path', async () => {
    const context = await frontend();
    context.File = class File {};
    let extracted = false;
    const files = new Map();
    context.emulator = {
        config: {gameUrl: 'game.zip'}, debug: true, extensions: ['zip'],
        downloadType: {rom: {dontExtractIfCore: ['supermodel']}},
        getCore: family => family ? 'model3' : 'supermodel',
        localization: value => value, textElem: {}, getBaseFileName: () => 'game.zip',
        downloadFile: async () => ({data: Uint8Array.of(1, 2, 3), headers: {}}), toData: () => false,
        checkCompression: async (bytes, message, file) => {extracted = true; file('rom.bin', bytes);},
        gameManager: {FS: {writeFile: (path, bytes) => files.set(path, Array.from(bytes))}},
        saveInBrowserSupported: () => false
    };
    await vm.runInContext('EmulatorJS.prototype.downloadRom.call(emulator)', context);
    assert.equal(extracted, false);
    assert.equal(context.emulator.fileName, 'game.zip');
    assert.deepEqual(files.get('game.zip'), [1, 2, 3]);
});


test('migrated controller port settings reach the core while legacy cores need no port API', async () => {
    const context = await frontend();
    const selected = [];
    const makeModule = supported => ({FS: {}, callbacks: {},
        _ejs_set_controller_port_device: supported ? () => {} : undefined,
        _ejs_get_controller_port_info: supported ? () => {} : undefined,
        cwrap: name => name === 'ejs_set_controller_port_device' ? (...args) => selected.push(args)
            : name === 'ejs_get_controller_port_info' ? () => '0:1:Joypad Auto' : () => {}});
    context.native = makeModule(true);
    context.emulator = {on() {}};
    vm.runInContext(`for (const name of ['writeFile', 'writeConfigFile', 'initShaders']) {
        EJS_GameManager.prototype[name] = () => {};
    }`, context);
    const manager = vm.runInContext('new EJS_GameManager(native, emulator)', context);
    assert.equal(manager.getControllerPortInfo(), '0:1:Joypad Auto');
    context.settings = {gameManager: manager, allSettings: {}};
    vm.runInContext("EmulatorJS.prototype.handleSpecialOptions.call(settings, 'controller-port-device-p2', '513')", context);
    assert.deepEqual(selected, [[1, 513]]);
    context.native = makeModule(false);
    assert.equal(vm.runInContext('new EJS_GameManager(native, emulator).getControllerPortInfo()', context), '');
});
