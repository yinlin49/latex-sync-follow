// Releases main from this machine and installs the result in the local VS Code: merges origin/main into
// the release branch and pushes it, waits for the Release workflow, then downloads the .vsix it published,
// checks it against its .sha256 and installs it. Needs git, gh (signed in) and code on PATH.
// Usage: npm run release            (release, then install)
//        npm run install:release    (install the latest release only)
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const POLL_MS = 5000
const RUN_WAIT_MS = 120_000

function run(cmd, args, { capture = false } = {}) {
    // code is a .cmd on Windows, which spawn only runs through a shell
    const shell = process.platform === 'win32' && cmd === 'code'
    const quoted = shell ? args.map(a => `"${a}"`) : args
    const r = spawnSync(cmd, quoted, { encoding: 'utf8', shell, stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit' })
    if (r.error) throw new Error(`${cmd}: ${r.error.message}`)
    if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} exited with ${r.status}`)
    return capture ? r.stdout.trim() : ''
}

function pushRelease() {
    const back = run('git', ['branch', '--show-current'], { capture: true })
    run('git', ['fetch', 'origin', 'main', 'release'])
    run('git', ['switch', 'release'])
    try {
        run('git', ['merge', '--ff-only', 'origin/release'])
        run('git', ['merge', '--no-edit', 'origin/main'])
        if (run('git', ['rev-list', '--count', 'origin/release..HEAD'], { capture: true }) === '0') {
            throw new Error('release is already up to date with main: nothing to release')
        }
        run('git', ['push', 'origin', 'release'])
        return run('git', ['rev-parse', 'HEAD'], { capture: true })
    } finally {
        if (back && back !== 'release') run('git', ['switch', back])
    }
}

async function waitForRelease(sha) {
    const deadline = Date.now() + RUN_WAIT_MS
    let id
    while (!id) {
        if (Date.now() > deadline) throw new Error(`no Release run started for ${sha}`)
        await new Promise(resolve => setTimeout(resolve, POLL_MS))
        const runs = JSON.parse(
            run('gh', ['run', 'list', '--workflow', 'release.yml', '--branch', 'release', '--json', 'databaseId,headSha'], {
                capture: true,
            }),
        )
        id = runs.find(r => r.headSha === sha)?.databaseId
    }
    console.log(`Waiting for Release run ${id}...`)
    run('gh', ['run', 'watch', String(id), '--exit-status', '--interval', '30'])
}

function installLatest() {
    const tag = run('gh', ['release', 'view', '--json', 'tagName', '--jq', '.tagName'], { capture: true })
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'latex-sync-follow-'))
    run('gh', ['release', 'download', tag, '--pattern', '*.vsix*', '--dir', dir])
    const vsix = path.join(dir, `latex-sync-follow-${tag.slice(1)}.vsix`)
    const expected = fs.readFileSync(`${vsix}.sha256`, 'utf8').split(/\s+/)[0]
    const actual = crypto.createHash('sha256').update(fs.readFileSync(vsix)).digest('hex')
    if (actual !== expected) throw new Error(`${path.basename(vsix)}: sha256 ${actual} does not match ${expected}`)
    // --install-extension alone only reaches the default profile; a profile with the extension keeps its old copy
    const profiles = profilesWithExtension()
    run('code', ['--install-extension', vsix, '--force'])
    const installed = ['default profile']
    for (const profile of profiles) {
        try {
            run('code', ['--install-extension', vsix, '--force', '--profile', profile])
            installed.push(profile)
        } catch (err) {
            console.error(`profile ${profile}: ${err.message}`)
            process.exitCode = 1
        }
    }
    console.log(`Installed ${tag} (${installed.join(', ')}).`)
    console.log('Run "Developer: Reload Window" in open VS Code windows to load it.')
}

/**
 * Names of the VS Code profiles that have this extension installed.
 * shortcut: reads VS Code's internal profile files (User/globalStorage/storage.json, User/profiles/<id>/extensions.json);
 * if that layout changes it finds none and only the default profile is updated.
 */
function profilesWithExtension() {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    const id = `${pkg.publisher}.${pkg.name}`.toLowerCase()
    const config =
        process.env.APPDATA ??
        (process.platform === 'darwin'
            ? path.join(os.homedir(), 'Library', 'Application Support')
            : (process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config')))
    const user = path.join(config, 'Code', 'User')
    const readJson = file => {
        try {
            return JSON.parse(fs.readFileSync(file, 'utf8'))
        } catch {
            return undefined
        }
    }
    const profiles = readJson(path.join(user, 'globalStorage', 'storage.json'))?.userDataProfiles ?? []
    return profiles
        .filter(p =>
            (readJson(path.join(user, 'profiles', p.location, 'extensions.json')) ?? []).some(e => e.identifier?.id?.toLowerCase() === id),
        )
        .map(p => p.name)
        .filter(name => {
            // the Windows `code` call goes through cmd.exe: a name with shell characters could break out of its quotes
            const safe = !/["%^&|<>\r\n]/.test(name)
            if (!safe) console.error(`skipping profile ${JSON.stringify(name)}: update it from VS Code instead`)
            return safe
        })
}

try {
    if (!process.argv.includes('--install-only')) await waitForRelease(pushRelease())
    installLatest()
} catch (err) {
    console.error(err.message)
    process.exitCode = 1
}
