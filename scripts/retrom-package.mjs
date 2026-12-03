import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {transform} from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const imports = JSON.parse(await readFile(join(root, 'retrom-imports.json'), 'utf8'));
const cache = join(root, '.cache');
const output = join(root, 'dist');
await mkdir(cache, {recursive: true});
await mkdir(output, {recursive: true});
const staging = await mkdtemp(join(cache, 'retrom-package-'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function unpack(archive, destination) {
    const result = spawnSync('7z', ['x', '-y', `-o${destination}`, archive], {encoding: 'utf8'});
    if (result.status !== 0) throw new Error(`CORE_IMPORT_EXTRACTION_FAILED: ${result.stderr}`);
}

try {
    let importRoot = process.env.RETROM_EMULATORJS_IMPORT_ROOT;
    if (importRoot) {
        importRoot = resolve(importRoot);
    } else {
        const archive = join(cache, 'core-imports.7z');
        let bytes = await readFile(archive).catch(error => {
            if (error.code !== 'ENOENT') throw error;
            return null;
        });
        if (!bytes) {
            const response = await fetch(imports.archive.url);
            if (!response.ok || !response.body) throw new Error('CORE_IMPORT_DOWNLOAD_FAILED');
            const chunks = [];
            let size = 0;
            for await (const chunk of response.body) {
                size += chunk.byteLength;
                if (size > imports.archive.sizeBytes) throw new Error('CORE_IMPORT_SIZE_MISMATCH');
                chunks.push(chunk);
            }
            bytes = Buffer.concat(chunks);
        }
        if (bytes.byteLength !== imports.archive.sizeBytes || hash(bytes) !== imports.archive.sha256) {
            throw new Error('CORE_IMPORT_ARCHIVE_MISMATCH');
        }
        await writeFile(archive, bytes);
        importRoot = join(staging, 'imports');
        unpack(archive, importRoot);
    }
    const payload = join(staging, 'payload');
    await mkdir(payload);
    for (const file of imports.files) {
        if (!file.path.split('/').every(part => part && part !== '.' && part !== '..') || file.path.includes('\\')) {
            throw new Error('CORE_IMPORT_PATH_INVALID');
        }
        const source = join(importRoot, file.path);
        const info = await lstat(source);
        const bytes = await readFile(source);
        if (!info.isFile() || info.isSymbolicLink() || bytes.byteLength !== file.sizeBytes || hash(bytes) !== file.sha256) {
            throw new Error(`CORE_IMPORT_FILE_MISMATCH: ${file.path}`);
        }
        const destination = join(payload, file.path);
        await mkdir(dirname(destination), {recursive: true});
        await writeFile(destination, bytes);
    }
    for (const path of ['data/src', 'data/compression', 'data/localization', 'data/loader.js', 'data/emulator.css', 'LICENSE']) {
        await cp(join(root, path), join(payload, path), {recursive: true});
    }
    const scripts = (await readdir(join(root, 'data/src'))).filter(path => path.endsWith('.js')).sort();
    const javascript = (await Promise.all(scripts.map(path => readFile(join(root, 'data/src', path), 'utf8')))).join('\n');
    const js = await transform(javascript, {minify: true, target: 'es2020', legalComments: 'eof'});
    const css = await transform(await readFile(join(root, 'data/emulator.css'), 'utf8'), {loader: 'css', minify: true});
    await writeFile(join(payload, 'data/emulator.min.js'), js.code);
    await writeFile(join(payload, 'data/emulator.min.css'), css.code);
    const pending = join(staging, 'emulatorjs.7z');
    const packed = spawnSync('7z', ['a', '-t7z', '-mx=1', '-mmt=1', '-mtm=off', '-mtc=off', '-mta=off', pending, '.'], {cwd: payload, encoding: 'utf8'});
    if (packed.status !== 0) throw new Error(`FRONTEND_PACKAGE_FAILED: ${packed.stderr}`);
    const bytes = await readFile(pending);
    await rename(pending, join(output, 'emulatorjs.7z'));
    const identity = {schemaVersion: 1, upstreamBaseline: 'v4.2.3', archive: {filename: 'emulatorjs.7z', sha256: hash(bytes), sizeBytes: bytes.byteLength}};
    await writeFile(join(output, 'retrom-frontend-release.json'), JSON.stringify(identity, null, 2) + '\n');
    console.log(JSON.stringify(identity));
} finally {
    await rm(staging, {recursive: true, force: true});
}
