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
    run('code', ['--install-extension', vsix, '--force'])
    console.log(`Installed ${tag}. Run "Developer: Reload Window" in open VS Code windows to load it.`)
}

try {
    if (!process.argv.includes('--install-only')) await waitForRelease(pushRelease())
    installLatest()
} catch (err) {
    console.error(err.message)
    process.exitCode = 1
}
