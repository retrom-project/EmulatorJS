import assert from 'node:assert/strict';
import {cp, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {buildFrontend, repositoryRoot, sha256} from '../scripts/retrom-package.mjs';
import {componentFiles, makeReleasePlan, releaseSelection, verifyReleasePlan} from '../scripts/retrom-release.mjs';

const imports = JSON.parse(await readFile(new URL('../retrom-imports.json', import.meta.url), 'utf8'));
const identity = {tag: 'retrom-core-4.2.3-r2', sourceCommit: 'a'.repeat(40)};

test('release selection publishes a changed core independently and initial import is explicit', () => {
    assert.deepEqual(releaseSelection(imports, ' freeintv '), ['freeintv']);
    assert.deepEqual(releaseSelection(imports, 'frontend,frontend'), ['frontend']);
    assert.equal(releaseSelection(imports, 'all').length, 36);
    assert.throws(() => releaseSelection(imports, 'unknown'), /CORE_SELECTION_UNKNOWN/);
    assert.throws(() => releaseSelection(imports, ''), /RELEASE_COMPONENT_SELECTION_REQUIRED/);
    assert.throws(() => releaseSelection(imports, 'all,frontend'), /CORE_SELECTION_UNKNOWN/);
    assert.throws(() => componentFiles('../core-imports'), /RELEASE_COMPONENT_INVALID/);
});

test('frontend release upload allowlist excludes seeds and unrelated stale core packages', async t => {
    const outputRoot = await mkdtemp(join(tmpdir(), 'ejs-release-test-'));
    t.after(() => rm(outputRoot, {recursive: true, force: true}));
    await buildFrontend({outputRoot, cacheRoot: join(outputRoot, 'cache')});
    await cp(join(repositoryRoot, 'LICENSE'), join(outputRoot, 'LICENSE'));
    await writeFile(join(outputRoot, 'core-imports.7z'), 'stale bootstrap');
    await writeFile(join(outputRoot, 'emulatorjs-core-freeintv.7z'), 'stale core');
    const plan = await makeReleasePlan({...identity, components: ['frontend'], outputRoot});
    assert.deepEqual(plan.files.map(file => file.name), ['LICENSE', 'emulatorjs.7z', 'retrom-frontend-release.json']);
    assert.equal(await verifyReleasePlan(plan, outputRoot, imports), plan);
    const injected = structuredClone(plan);
    injected.files.push({name: 'core-imports.7z', sizeBytes: 15, sha256: '0'.repeat(64)});
    await assert.rejects(verifyReleasePlan(injected, outputRoot, imports), /RELEASE_UPLOAD_ALLOWLIST_MISMATCH/);
    await writeFile(join(outputRoot, 'emulatorjs.7z'), 'changed after build');
    await assert.rejects(verifyReleasePlan(plan, outputRoot, imports), /RELEASE_FILE_MISMATCH/);
});

test('release validation binds the component index to the exact archive to be uploaded', async t => {
    const outputRoot = await mkdtemp(join(tmpdir(), 'ejs-release-index-test-'));
    t.after(() => rm(outputRoot, {recursive: true, force: true}));
    await writeFile(join(outputRoot, 'LICENSE'), 'notice');
    const bytes = Buffer.of(1, 2, 3);
    await writeFile(join(outputRoot, 'emulatorjs-core-freeintv.7z'), bytes);
    await writeFile(join(outputRoot, 'retrom-core-freeintv-release.json'), JSON.stringify({schemaVersion: 1, id: 'emulatorjs-core-freeintv', archive: {
        name: 'emulatorjs-core-freeintv.7z', format: '7z', sizeBytes: bytes.length, sha256: sha256(bytes)
    }}));
    const plan = await makeReleasePlan({...identity, components: ['freeintv'], outputRoot});
    assert.equal(await verifyReleasePlan(plan, outputRoot, imports), plan);
    const indexPath = join(outputRoot, 'retrom-core-freeintv-release.json');
    const index = JSON.parse(await readFile(indexPath, 'utf8'));
    index.archive.sha256 = '0'.repeat(64);
    await writeFile(indexPath, JSON.stringify(index));
    const staleIndexPlan = await makeReleasePlan({...identity, components: ['freeintv'], outputRoot});
    await assert.rejects(verifyReleasePlan(staleIndexPlan, outputRoot, imports), /RELEASE_COMPONENT_INDEX_MISMATCH/);
});
