import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {test} from 'node:test';
import {buildCores, buildFrontend, importComponents, parseCoreArguments, sha256} from '../scripts/retrom-package.mjs';

async function fixture(t) {
    const root = await mkdtemp(join(tmpdir(), 'ejs-package-test-'));
    t.after(() => rm(root, {recursive: true, force: true}));
    return root;
}

function sevenZip(args, cwd) {
    const result = spawnSync('7z', args, {cwd, encoding: null});
    assert.equal(result.status, 0, result.stderr?.toString());
    return result.stdout;
}

async function put(root, path, bytes) {
    await mkdir(dirname(join(root, path)), {recursive: true});
    await writeFile(join(root, path), bytes);
}

async function importsFixture(root, cores = ['freeintv', 'gambatte'], license = true) {
    const files = [];
    for (const core of cores) {
        const nested = join(root, `nested-${core}`);
        await put(nested, 'build.json', '{"minimumEJSVersion":"4.2.3"}\n');
        await put(nested, 'core.json', JSON.stringify({name: core, repo: `https://github.com/example/${core}`, license: 'COPYING'}));
        if (license) await put(nested, 'license.txt', `Original ${core} notice\n`);
        await put(nested, `${core}_libretro.wasm`, Buffer.of(0, 97, 115, 109));
        const archivePath = `data/cores/${core}-wasm.data`;
        await mkdir(dirname(join(root, archivePath)), {recursive: true});
        sevenZip(['a', '-t7z', '-mtm=off', '-mtc=off', '-mta=off', join(root, archivePath), '.'], nested);
        await put(root, `data/cores/reports/${core}.json`, JSON.stringify({core, buildStart: '2025-01-01'}));
        files.push(archivePath, `data/cores/reports/${core}.json`);
    }
    await put(root, 'data/cores/cores.json', JSON.stringify(cores.map(name => ({name}))));
    files.push('data/cores/cores.json');
    return {schemaVersion: 1, sourceProvider: {repository: 'https://github.com/example/runtime', tag: 'v1.0.0', providerBundleSha256: 'a'.repeat(64)},
        files: await Promise.all(files.sort().map(async path => {
            const bytes = await readFile(join(root, path));
            return {path, sizeBytes: bytes.length, sha256: sha256(bytes), origin: {repository: 'https://github.com/EmulatorJS/EmulatorJS', tag: 'v4.2.3', member: path}};
        }))};
}

test('frontend builds with an empty cache and no core manifest or network access', async t => {
    const root = await fixture(t);
    for (const [path, text] of [['data/src/emulator.js', 'window.EmulatorJS = class EmulatorJS {};'], ['data/compression/decompress.js', 'window.unpack = x => x;'],
        ['data/localization/en.json', '{}'], ['data/loader.js', 'window.start = true;'], ['data/emulator.css', 'canvas { display: block; }'], ['LICENSE', 'frontend license']]) await put(root, path, text);
    const previous = globalThis.fetch;
    globalThis.fetch = () => assert.fail('frontend must not fetch core artifacts');
    t.after(() => { globalThis.fetch = previous; });
    const first = await buildFrontend({sourceRoot: root});
    assert.equal(first.id, 'emulatorjs-frontend');
    assert.ok(first.files.some(file => file.path === 'data/emulator.min.js'));
    assert.ok(first.files.every(file => !file.path.startsWith('data/cores/') && !file.path.startsWith('licenses/cores/')));
    const bytes = await readFile(join(root, 'dist', first.archive.name));
    assert.equal(sha256(bytes), first.archive.sha256);
    assert.equal(first.archive.sizeBytes, bytes.length);
    const second = await buildFrontend({sourceRoot: root});
    assert.deepEqual(second, first);
    assert.deepEqual(await readFile(join(root, 'dist', first.archive.name)), bytes);
});

test('one selected core produces only its own immutable bytes, report and original metadata', async t => {
    const root = await fixture(t);
    const imports = await importsFixture(root);
    // Unselected inputs need not be present or valid when republishing one component.
    await rm(join(root, 'data/cores/gambatte-wasm.data'));
    const outputRoot = join(root, 'output');
    const options = {sourceRoot: root, importRoot: root, imports, components: ['freeintv'], outputRoot};
    const [index] = await buildCores(options);
    assert.equal(index.id, 'emulatorjs-core-freeintv');
    assert.deepEqual((await readdir(outputRoot)).sort(), ['emulatorjs-core-freeintv.7z', 'retrom-core-freeintv-release.json']);
    assert.ok(index.files.some(file => file.path === 'data/cores/reports/freeintv.json'));
    assert.ok(index.files.some(file => file.path === 'licenses/cores/freeintv/license.txt'));
    assert.equal(index.provenance.sourceCommit, null);
    assert.equal(index.provenance.licenseStatus, 'preserved-from-core-archive');
    const archive = join(outputRoot, index.archive.name);
    assert.deepEqual(sevenZip(['e', '-so', archive, 'data/cores/freeintv-wasm.data']), await readFile(join(root, 'data/cores/freeintv-wasm.data')));
    const unpack = join(root, 'unpacked');
    sevenZip(['x', '-y', `-o${unpack}`, archive]);
    for (const file of index.files) {
        const bytes = await readFile(join(unpack, file.path));
        assert.equal(bytes.length, file.sizeBytes, file.path);
        assert.equal(sha256(bytes), file.sha256, file.path);
    }
    const original = await readFile(archive);
    const second = await buildCores(options);
    assert.deepEqual(second, [index]);
    assert.deepEqual(await readFile(archive), original);
});

test('a historical core with no embedded license records that fact without inventing one', async t => {
    const root = await fixture(t);
    const imports = await importsFixture(root, ['desmume'], false);
    const [index] = await buildCores({sourceRoot: root, importRoot: root, imports, components: ['desmume']});
    assert.equal(index.provenance.licenseStatus, 'not-in-historical-core-archive');
    assert.ok(index.files.every(file => !file.path.endsWith('/license.txt')));
    assert.equal(index.provenance.coreRepository, 'https://github.com/example/desmume');
});

test('a changed selected input fails before an archive can be published', async t => {
    const root = await fixture(t);
    const imports = await importsFixture(root);
    await writeFile(join(root, 'data/cores/reports/freeintv.json'), '{}');
    await assert.rejects(buildCores({sourceRoot: root, importRoot: root, imports, components: ['freeintv']}), /CORE_IMPORT_FILE_MISMATCH/);
    assert.deepEqual(await readdir(join(root, 'dist')), []);
});

test('the bootstrap seed must match both the locked size and digest before extraction', async t => {
    const root = await fixture(t);
    const imports = await importsFixture(root);
    imports.archive = {url: 'https://example.invalid/core-imports.7z', sizeBytes: 3, sha256: '0'.repeat(64)};
    await assert.rejects(buildCores({sourceRoot: root, imports, components: ['freeintv'], fetchArchive: async () => new Response(Buffer.of(1, 2, 3))}), /CORE_IMPORT_ARCHIVE_MISMATCH/);
    assert.deepEqual(await readdir(join(root, 'dist')), []);
});

test('core import manifests reject duplicate paths and escaping paths, and selection is explicit', async t => {
    const root = await fixture(t);
    const imports = await importsFixture(root);
    const duplicate = structuredClone(imports);
    duplicate.files.push(duplicate.files[0]);
    assert.throws(() => importComponents(duplicate), /CORE_IMPORT_MANIFEST_INVALID/);
    const escaping = structuredClone(imports);
    escaping.files[0].path = '../escape';
    assert.throws(() => importComponents(escaping), /CORE_IMPORT_PATH_INVALID/);
    await assert.rejects(buildCores({sourceRoot: root, importRoot: root, imports, components: []}), /CORE_SELECTION_REQUIRED/);
    await assert.rejects(buildCores({sourceRoot: root, importRoot: root, imports, components: ['unknown']}), /CORE_SELECTION_UNKNOWN/);
    assert.throws(() => parseCoreArguments(['--all', '--core', 'freeintv']), /PACKAGE_SELECTION_CONFLICT/);
});
