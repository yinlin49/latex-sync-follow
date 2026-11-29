// Releases main from this machine: merges origin/main into the release branch and pushes it, then waits for the
// Release workflow, which tags the next version, creates the GitHub Release and publishes to the Marketplace.
// VS Code then offers the update itself. Needs git and gh (signed in) on PATH.
// Usage: npm run release
import { spawnSync } from 'node:child_process'

const POLL_MS = 5000
const RUN_WAIT_MS = 120_000

function run(cmd, args, { capture = false } = {}) {
    const r = spawnSync(cmd, args, { encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit' })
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
    const tag = run('gh', ['release', 'view', '--json', 'tagName', '--jq', '.tagName'], { capture: true })
    console.log(`Released ${tag}. VS Code shows the update in Extensions once the Marketplace has processed it.`)
}

try {
    await waitForRelease(pushRelease())
} catch (err) {
    console.error(err.message)
    process.exitCode = 1
}
