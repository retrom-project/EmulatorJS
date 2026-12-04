import {spawnSync} from 'node:child_process';
import {cp, readFile, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {buildCores, buildFrontend, importComponents, repositoryRoot, selectComponents, sha256} from './retrom-package.mjs';

const tagPattern = /^retrom-core-4\.2\.3-r[1-9][0-9]*(?:-rc\.[1-9][0-9]*)?$/;
function fail(message) { throw new Error(message); }

export function releaseSelection(imports, value) {
    const groups = importComponents(imports);
    const names = value.split(',').map(value => value.trim()).filter(Boolean);
    if (names.length === 1 && names[0] === 'all') return ['frontend', ...groups.keys()].sort();
    const selected = [...new Set(names)].sort();
    if (!selected.length) fail('RELEASE_COMPONENT_SELECTION_REQUIRED');
    const cores = selected.filter(name => name !== 'frontend');
    if (cores.length) selectComponents(groups, cores);
    return selected;
}

export function componentFiles(component) {
    if (component === 'frontend') return ['emulatorjs.7z', 'retrom-frontend-release.json'];
    if (component === 'shared-metadata') return ['emulatorjs-shared-metadata.7z', 'retrom-shared-metadata-release.json'];
    if (!/^[a-z0-9_]+$/.test(component)) fail('RELEASE_COMPONENT_INVALID');
    return [`emulatorjs-core-${component}.7z`, `retrom-core-${component}-release.json`];
}

function git(args, sourceRoot) {
    const result = spawnSync('git', args, {cwd: sourceRoot, encoding: 'utf8'});
    if (result.error || result.status !== 0) fail(`RELEASE_GIT_FAILED: ${result.stderr || result.error?.message}`);
    return result.stdout.trim();
}

function releaseCommit(tag, sourceRoot) {
    if (!tagPattern.test(tag)) fail('RELEASE_TAG_INVALID');
    if (git(['cat-file', '-t', `refs/tags/${tag}`], sourceRoot) !== 'tag') fail('RELEASE_ANNOTATED_TAG_REQUIRED');
    const commit = git(['rev-parse', `refs/tags/${tag}^{commit}`], sourceRoot);
    if (git(['rev-parse', 'HEAD'], sourceRoot) !== commit) fail('RELEASE_TAG_HEAD_MISMATCH');
    if (git(['status', '--porcelain', '--untracked-files=normal'], sourceRoot)) fail('RELEASE_DIRTY_SOURCE');
    return commit;
}

export async function makeReleasePlan({tag, sourceCommit, components, outputRoot}) {
    if (!tagPattern.test(tag) || !/^[a-f0-9]{40}$/.test(sourceCommit)) fail('RELEASE_IDENTITY_INVALID');
    const names = [...components.flatMap(componentFiles), 'LICENSE'].sort();
    const files = await Promise.all(names.map(async name => {
        const bytes = await readFile(join(outputRoot, name));
        return {name, sha256: sha256(bytes), sizeBytes: bytes.byteLength};
    }));
    const plan = {schemaVersion: 1, repository: 'https://github.com/retrom-project/EmulatorJS', tag, sourceCommit, components, files};
    await writeFile(join(outputRoot, 'retrom-release-plan.json'), JSON.stringify(plan, null, 2) + '\n');
    const notes = `EmulatorJS 4.2.3 components from ${sourceCommit}.\n\nPublished components:\n${components.map(id => `- ${id}`).join('\n')}\n\nUnchanged components retain their previous immutable tags. The bootstrap seed is not a release asset.\n`;
    await writeFile(join(outputRoot, 'retrom-release-notes.md'), notes);
    return plan;
}

export async function verifyReleasePlan(plan, outputRoot, imports) {
    if (plan.schemaVersion !== 1 || plan.repository !== 'https://github.com/retrom-project/EmulatorJS' || !tagPattern.test(plan.tag) || !/^[a-f0-9]{40}$/.test(plan.sourceCommit)) fail('RELEASE_PLAN_INVALID');
    const components = releaseSelection(imports, plan.components.join(','));
    if (JSON.stringify(components) !== JSON.stringify(plan.components)) fail('RELEASE_PLAN_COMPONENTS_INVALID');
    const expected = [...components.flatMap(componentFiles), 'LICENSE'].sort();
    if (JSON.stringify(plan.files.map(file => file.name)) !== JSON.stringify(expected)) fail('RELEASE_UPLOAD_ALLOWLIST_MISMATCH');
    for (const file of plan.files) {
        const bytes = await readFile(join(outputRoot, file.name));
        if (sha256(bytes) !== file.sha256 || bytes.byteLength !== file.sizeBytes) fail(`RELEASE_FILE_MISMATCH: ${file.name}`);
    }
    for (const component of components) {
        const [archiveName, indexName] = componentFiles(component);
        const index = JSON.parse(await readFile(join(outputRoot, indexName), 'utf8'));
        const archive = plan.files.find(file => file.name === archiveName);
        const id = component === 'frontend' ? 'emulatorjs-frontend' : component === 'shared-metadata' ? 'emulatorjs-shared-metadata' : `emulatorjs-core-${component}`;
        if (index.schemaVersion !== 1 || index.id !== id || index.archive.name !== archiveName || index.archive.format !== '7z' || index.archive.sha256 !== archive.sha256 || index.archive.sizeBytes !== archive.sizeBytes) fail('RELEASE_COMPONENT_INDEX_MISMATCH');
    }
    return plan;
}

async function main(command) {
    const sourceRoot = repositoryRoot;
    const outputRoot = join(sourceRoot, 'dist');
    const imports = JSON.parse(await readFile(join(sourceRoot, 'retrom-imports.json'), 'utf8'));
    if (command === 'build') {
        const tag = process.env.RETROM_RELEASE_TAG || '';
        const sourceCommit = releaseCommit(tag, sourceRoot);
        const components = releaseSelection(imports, process.env.RETROM_RELEASE_COMPONENTS || 'frontend');
        if (components.includes('frontend')) await buildFrontend({sourceRoot, outputRoot});
        const cores = components.filter(name => name !== 'frontend');
        if (cores.length) await buildCores({sourceRoot, outputRoot, imports, components: cores});
        await cp(join(sourceRoot, 'LICENSE'), join(outputRoot, 'LICENSE'));
        const plan = await makeReleasePlan({tag, sourceCommit, components, outputRoot});
        console.log(JSON.stringify({tag, sourceCommit, components, files: plan.files.map(file => file.name)}));
    } else if (command === 'publish') {
        const plan = await verifyReleasePlan(JSON.parse(await readFile(join(outputRoot, 'retrom-release-plan.json'), 'utf8')), outputRoot, imports);
        if (releaseCommit(plan.tag, sourceRoot) !== plan.sourceCommit) fail('RELEASE_SOURCE_CHANGED');
        const remote = git(['ls-remote', 'origin', `refs/tags/${plan.tag}`, `refs/tags/${plan.tag}^{}`], sourceRoot);
        const object = git(['rev-parse', `refs/tags/${plan.tag}`], sourceRoot);
        if (!remote.split('\n').includes(`${object}\trefs/tags/${plan.tag}`) || !remote.split('\n').includes(`${plan.sourceCommit}\trefs/tags/${plan.tag}^{}`)) fail('RELEASE_REMOTE_TAG_CHANGED');
        // No wildcard and no clobber: an existing release is immutable to this workflow.
        const result = spawnSync('gh', ['release', 'create', plan.tag, '--repo', 'retrom-project/EmulatorJS', '--verify-tag',
            '--title', plan.tag, '--notes-file', join(outputRoot, 'retrom-release-notes.md'),
            ...(plan.tag.includes('-rc.') ? ['--prerelease'] : []), ...plan.files.map(file => join(outputRoot, file.name))], {stdio: 'inherit'});
        if (result.error || result.status !== 0) fail('RELEASE_PUBLISH_FAILED');
    } else fail('RELEASE_COMMAND_INVALID');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main(process.argv[2]);
