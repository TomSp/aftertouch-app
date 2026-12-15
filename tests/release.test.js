/** @jest-environment node */

const {execFileSync} = require('node:child_process');
const {copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {delimiter, join} = require('node:path');

const initialVersion = '1.2.3';

function verifyRelease(args, releaseVersion, nextVersion) {
    const workspace = mkdtempSync(join(tmpdir(), 'aftertouch-release-test-'));
    try {
        const repo = join(workspace, 'repo');
        const remote = join(workspace, 'remote.git');
        const bin = join(workspace, 'bin');
        mkdirSync(join(repo, 'scripts'), {recursive: true});
        mkdirSync(bin);

        const env = {
            HOME: workspace,
            PATH: [bin, process.env.PATH].join(delimiter),
            TMPDIR: workspace,
            GIT_CONFIG_NOSYSTEM: '1',
            RELEASE_EDITOR: 'true'
        };
        const run = (command, args) => execFileSync(command, args, {cwd: repo, env, encoding: 'utf8', stdio: 'pipe'});
        const git = (...args) => run('git', args).trim();
        const write = (file, contents, mode) => writeFileSync(join(workspace, file), contents, {mode});

        copyFileSync(join(__dirname, '../scripts/release.sh'), join(repo, 'scripts/release.sh'));
        write('repo/.gitignore', '/build/\n');
        write('repo/package.json', JSON.stringify({version: initialVersion}));
        write('repo/app.json', JSON.stringify({expo: {version: initialVersion}}));
        write('repo/package-lock.json', JSON.stringify({
            version: initialVersion,
            packages: {'': {version: initialVersion}}
        }));

        write('repo/scripts/build-release.sh', `#!/bin/sh
set -eu
mkdir -p build/artifacts
node -p "require('./package.json').version" > build/artifacts/aftertouch-release.apk
cp build/artifacts/aftertouch-release.apk build/artifacts/aftertouch-release.aab
`, 0o755);
        write('repo/scripts/upload-play-store.sh', `#!/bin/sh
set -eu
if [ "$1" != "--check" ]; then
    test -f "$1"
    printf 'Google Play draft: %s\\n' "$(basename "$1")"
fi
`, 0o755);
        write('bin/gh', `#!/bin/sh
set -eu
case "$1 $2" in
    'release view') exit 1 ;;
    'release create') printf 'GitHub release: %s %s %s\\n' "$3" "$(basename "$4")" "$(basename "$5")" ;;
    *) exit 2 ;;
esac
`, 0o755);

        git('init', '--quiet', '--initial-branch=main');
        git('init', '--quiet', '--bare', remote);
        git('config', 'user.name', 'Release Test');
        git('config', 'user.email', 'release-test@example.invalid');
        git('remote', 'add', 'origin', remote);
        git('add', '.');
        git('commit', '--quiet', '-m', 'Initial version');
        const initialCommit = git('rev-parse', 'HEAD');
        git('tag', 'v1.2.2');

        const output = run('./scripts/release.sh', args);
        const tag = `v${releaseVersion}`;
        const versionsAt = (ref) => {
            const read = (file) => JSON.parse(git('show', `${ref}:${file}`));
            const lock = read('package-lock.json');
            return [read('package.json').version, read('app.json').expo.version, lock.version, lock.packages[''].version];
        };

        expect(git('tag', '--list')).toBe(`v1.2.2\n${tag}`);
        expect(versionsAt(tag)).toEqual(Array(4).fill(releaseVersion));
        expect(versionsAt('HEAD')).toEqual(Array(4).fill(nextVersion));
        expect(git('rev-parse', 'HEAD^')).toBe(git('rev-parse', `${tag}^{commit}`));
        expect(git('rev-list', '--count', `${initialCommit}..HEAD`)).toBe(releaseVersion === initialVersion ? '1' : '2');
        expect(git('--git-dir', remote, 'rev-parse', tag)).toBe(git('rev-parse', tag));
        expect(git('--git-dir', remote, 'rev-parse', 'refs/heads/main')).toBe(git('rev-parse', 'HEAD'));
        expect(git('status', '--porcelain')).toBe('');
        expect(readFileSync(join(repo, 'build/artifacts/aftertouch-release.apk'), 'utf8').trim()).toBe(releaseVersion);
        expect(output).toContain(`GitHub release: ${tag} aftertouch-release.apk aftertouch-release.aab`);
        expect(output).toContain('Google Play draft: aftertouch-release.aab');
    } finally {
        rmSync(workspace, {recursive: true, force: true});
    }
}

test('--patch releases the current version and pushes the next patch', () => {
    verifyRelease(['--patch'], '1.2.3', '1.2.4');
});

test('--minor bumps the minor version before release and pushes the next patch', () => {
    verifyRelease(['--minor'], '1.3.0', '1.3.1');
});

test.each([
    [['--major']],
    [['major']],
    [['--bump', 'major']],
    [['--bump=major']]
])('%j bumps the major version before release and pushes the next patch', (args) => {
    verifyRelease(args, '2.0.0', '2.0.1');
});
