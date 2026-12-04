import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {transform} from 'esbuild';

export const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const frontendPaths = ['data/src', 'data/compression', 'data/localization', 'data/loader.js', 'data/emulator.css', 'LICENSE'];

function fail(message) { throw new Error(message); }
function safePath(path) {
    if (typeof path !== 'string' || path.includes('\\') || !path.split('/').every(part => part && part !== '.' && part !== '..')) {
        fail('CORE_IMPORT_PATH_INVALID');
    }
    return path;
}

function sevenZip(args, options = {}) {
    const result = spawnSync('7z', args, {encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, ...options});
    if (result.error || result.status !== 0) fail(`PACKAGE_7Z_FAILED: ${result.error?.message || result.stderr}`);
    return result.stdout;
}

async function filesIn(directory, prefix = '') {
    const files = [];
    for (const entry of (await readdir(directory, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
        const path = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) files.push(...await filesIn(join(directory, entry.name), path));
        else if (entry.isFile()) {
            const bytes = await readFile(join(directory, entry.name));
            files.push({path, sha256: sha256(bytes), sizeBytes: bytes.byteLength});
        } else fail(`PACKAGE_NON_REGULAR_FILE: ${path}`);
    }
    return files;
}

async function pack({id, name, indexName, payload, staging, outputRoot, provenance}) {
    const files = await filesIn(payload);
    const pending = join(staging, name);
    sevenZip(['a', '-t7z', '-mx=1', '-mmt=1', '-mtm=off', '-mtc=off', '-mta=off', pending, '.'], {cwd: payload});
    const bytes = await readFile(pending);
    const index = {schemaVersion: 1, id, archive: {name, format: '7z', sizeBytes: bytes.byteLength, sha256: sha256(bytes)}, files, provenance};
    await rename(pending, join(outputRoot, name));
    await writeFile(join(outputRoot, indexName), JSON.stringify(index, null, 2) + '\n');
    return index;
}

async function withStaging({outputRoot, cacheRoot}, build) {
    await mkdir(outputRoot, {recursive: true});
    await mkdir(cacheRoot, {recursive: true});
    const staging = await mkdtemp(join(cacheRoot, 'retrom-package-'));
    try { return await build(staging); }
    finally { await rm(staging, {recursive: true, force: true}); }
}

// The frontend path deliberately does not read the import manifest or seed.
export async function buildFrontend({sourceRoot = repositoryRoot, outputRoot = join(sourceRoot, 'dist'), cacheRoot = join(sourceRoot, '.cache')} = {}) {
    return withStaging({outputRoot, cacheRoot}, async staging => {
        const payload = join(staging, 'payload');
        await mkdir(payload);
        for (const path of frontendPaths) await cp(join(sourceRoot, path), join(payload, path), {recursive: true});
        const scripts = (await readdir(join(sourceRoot, 'data/src'))).filter(path => path.endsWith('.js')).sort();
        const javascript = (await Promise.all(scripts.map(path => readFile(join(sourceRoot, 'data/src', path), 'utf8')))).join('\n');
        const js = await transform(javascript, {minify: true, target: 'es2020', legalComments: 'eof'});
        const css = await transform(await readFile(join(sourceRoot, 'data/emulator.css'), 'utf8'), {loader: 'css', minify: true});
        await writeFile(join(payload, 'data/emulator.min.js'), js.code);
        await writeFile(join(payload, 'data/emulator.min.css'), css.code);
        return pack({id: 'emulatorjs-frontend', name: 'emulatorjs.7z', indexName: 'retrom-frontend-release.json', payload, staging, outputRoot,
            provenance: {kind: 'frontend-source', upstreamBaseline: {repository: 'https://github.com/EmulatorJS/EmulatorJS', tag: 'v4.2.3', commit: 'e150dc0491ae747028919fb82d6598954976ede6'}}});
    });
}

export function importComponents(imports) {
    if (imports.schemaVersion !== 1 || !Array.isArray(imports.files)) fail('CORE_IMPORT_MANIFEST_INVALID');
    const paths = new Set();
    const groups = new Map([['shared-metadata', []]]);
    for (const file of imports.files) {
        const path = safePath(file.path);
        if (paths.has(path) || !/^[a-f0-9]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 1) fail('CORE_IMPORT_MANIFEST_INVALID');
        paths.add(path);
        const data = path.match(/^data\/cores\/([a-z0-9_]+)-(?:thread-)?wasm\.data$/);
        const report = path.match(/^data\/cores\/reports\/([a-z0-9_]+)\.json$/);
        const component = data?.[1] || report?.[1] || (path === 'data/cores/ppsspp-assets.zip' ? 'ppsspp' : path === 'data/cores/cores.json' ? 'shared-metadata' : null);
        if (!component) fail(`CORE_IMPORT_MEMBER_UNKNOWN: ${path}`);
        if (!groups.has(component)) groups.set(component, []);
        groups.get(component).push(file);
    }
    for (const [core, files] of groups) {
        if (core === 'shared-metadata') {
            if (files.length !== 1) fail('CORE_IMPORT_SHARED_METADATA_MISSING');
        } else if (files.filter(file => file.path.endsWith('.data')).length !== 1 || !paths.has(`data/cores/reports/${core}.json`)) {
            fail(`CORE_IMPORT_COMPONENT_INCOMPLETE: ${core}`);
        }
    }
    return groups;
}

export function selectComponents(groups, names) {
    if (!Array.isArray(names) || !names.length) fail('CORE_SELECTION_REQUIRED: use --all or --core <id>');
    const selected = [...new Set(names)].sort();
    for (const name of selected) if (!groups.has(name)) fail(`CORE_SELECTION_UNKNOWN: ${name}`);
    return selected;
}

async function verifiedImport(root, file) {
    const path = safePath(file.path);
    // Reject symlinks in every path component, not just the final file.
    let current = root;
    for (const part of path.split('/')) {
        current = join(current, part);
        if ((await lstat(current)).isSymbolicLink()) fail(`CORE_IMPORT_SYMLINK: ${path}`);
    }
    const info = await lstat(current);
    const bytes = await readFile(current);
    if (!info.isFile() || bytes.byteLength !== file.sizeBytes || sha256(bytes) !== file.sha256) fail(`CORE_IMPORT_FILE_MISMATCH: ${path}`);
    return bytes;
}

async function readSeed(imports, cacheRoot, fetchArchive) {
    const archive = join(cacheRoot, 'core-imports.7z');
    let bytes = await readFile(archive).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
    if (!bytes) {
        const response = await fetchArchive(imports.archive.url);
        if (!response.ok || !response.body) fail('CORE_IMPORT_DOWNLOAD_FAILED');
        const chunks = [];
        let size = 0;
        for await (const chunk of response.body) {
            size += chunk.byteLength;
            if (size > imports.archive.sizeBytes) fail('CORE_IMPORT_SIZE_MISMATCH');
            chunks.push(chunk);
        }
        bytes = Buffer.concat(chunks);
    }
    if (bytes.byteLength !== imports.archive.sizeBytes || sha256(bytes) !== imports.archive.sha256) fail('CORE_IMPORT_ARCHIVE_MISMATCH');
    await writeFile(archive, bytes);
    return archive;
}

async function writePayloadFile(payload, path, bytes) {
    const destination = join(payload, safePath(path));
    await mkdir(dirname(destination), {recursive: true});
    await writeFile(destination, bytes);
}

function nestedMetadata(dataPath) {
    const listing = sevenZip(['l', '-slt', dataPath]);
    const members = new Set([...listing.matchAll(/^Path = (.+)$/gm)].map(match => match[1]));
    const metadata = new Map();
    for (const name of ['build.json', 'core.json', 'license.txt']) {
        if (members.has(name)) metadata.set(name, sevenZip(['e', '-so', dataPath, name], {encoding: null}));
    }
    if (!metadata.has('build.json') || !metadata.has('core.json')) fail('CORE_IMPORT_BUILD_METADATA_MISSING');
    return metadata;
}

export async function buildCores({sourceRoot = repositoryRoot, outputRoot = join(sourceRoot, 'dist'), cacheRoot = join(sourceRoot, '.cache'),
    importRoot = process.env.RETROM_EMULATORJS_IMPORT_ROOT, imports, components, all = false, fetchArchive = globalThis.fetch} = {}) {
    imports ??= JSON.parse(await readFile(join(sourceRoot, 'retrom-imports.json'), 'utf8'));
    const groups = importComponents(imports);
    const selected = selectComponents(groups, all ? [...groups.keys()] : components);
    return withStaging({outputRoot, cacheRoot}, async staging => {
        if (importRoot) importRoot = resolve(importRoot);
        else {
            const archive = await readSeed(imports, cacheRoot, fetchArchive);
            importRoot = join(staging, 'imports');
            sevenZip(['x', '-y', `-o${importRoot}`, archive]);
        }
        const indexes = [];
        for (const core of selected) {
            const payload = join(staging, core);
            await mkdir(payload);
            const files = groups.get(core);
            for (const file of files) await writePayloadFile(payload, file.path, await verifiedImport(importRoot, file));
            const provenance = {kind: 'historical-import', sourceProvider: imports.sourceProvider,
                imports: files.map(file => ({...file})), sourceCommit: null,
                sourceCommitStatus: 'not-recorded-in-historical-release', buildRepository: 'https://github.com/EmulatorJS/build'};
            if (core !== 'shared-metadata') {
                const data = files.find(file => file.path.endsWith('.data'));
                const metadata = nestedMetadata(join(payload, data.path));
                const coreInfo = JSON.parse(metadata.get('core.json').toString('utf8'));
                provenance.coreRepository = coreInfo.repo;
                provenance.licenseStatus = metadata.has('license.txt') ? 'preserved-from-core-archive' : 'not-in-historical-core-archive';
                for (const [name, bytes] of metadata) await writePayloadFile(payload, `licenses/cores/${core}/${name}`, bytes);
            }
            await writePayloadFile(payload, `licenses/cores/${core}/PROVENANCE.json`, JSON.stringify(provenance, null, 2) + '\n');
            const name = core === 'shared-metadata' ? 'emulatorjs-shared-metadata.7z' : `emulatorjs-core-${core}.7z`;
            const indexName = core === 'shared-metadata' ? 'retrom-shared-metadata-release.json' : `retrom-core-${core}-release.json`;
            indexes.push(await pack({id: core === 'shared-metadata' ? 'emulatorjs-shared-metadata' : `emulatorjs-core-${core}`, name, indexName, payload, staging, outputRoot, provenance}));
        }
        return indexes;
    });
}

export function parseCoreArguments(args) {
    let all = false;
    const components = [];
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--all') all = true;
        else if (args[i] === '--core' && args[i + 1]) components.push(args[++i]);
        else fail(`PACKAGE_ARGUMENT_INVALID: ${args[i]}`);
    }
    if (all && components.length) fail('PACKAGE_SELECTION_CONFLICT');
    return {all, components};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const command = process.argv[2] || 'frontend';
    const result = command === 'frontend' && process.argv.length <= 3 ? await buildFrontend()
        : command === 'cores' ? await buildCores(parseCoreArguments(process.argv.slice(3))) : fail(`PACKAGE_COMMAND_INVALID: ${command}`);
    const summary = index => ({id: index.id, archive: index.archive, fileCount: index.files.length});
    console.log(JSON.stringify(Array.isArray(result) ? result.map(summary) : summary(result)));
}
