// Runs on the station: adds the turn hook to Claude Code, Codex and Antigravity. Safe to run again.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { antigravityHooks } from './antigravity.ts'

const script = join(dirname(fileURLToPath(import.meta.url)), 'turn-hook.ts')

// Without the script, for example right after a reset, the agent works as if the hook was not there.
function command(agent: string, step: string) {
  return `[ -f '${script}' ] || { echo '{}'; exit 0; }; exec '${process.execPath}' --disable-warning=ExperimentalWarning '${script}' ${agent} ${step}`
}

/** The parts of the settings of the agents that this file changes. */
interface Settings {
  hooks?: Record<string, object[]>
  'altrove-turn'?: object
}

function editJson(path: string, edit: (content: Settings) => void): void {
  const content = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
  edit(content)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(content, null, 2) + '\n')
}

editJson(join(homedir(), '.claude/settings.json'), (settings) => {
  const hooks = (settings.hooks ??= {})

  const add = (event: string, hook: object) => {
    const others = (hooks[event] ?? []).filter((entry) => !JSON.stringify(entry).includes(script))
    hooks[event] = [...others, { hooks: [hook] }]
  }

  add('UserPromptSubmit', {
    type: 'command',
    command: command('claude', 'start'),
    timeout: 40,
    onFailure: 'block',
  })

  add('Stop', { type: 'command', command: command('claude', 'end'), timeout: 10 })
})

editJson(antigravityHooks, (hooks) => {
  // It runs before every call to the model, not once per turn. The calls after the first one return at once.
  hooks['altrove-turn'] = {
    PreInvocation: [{ type: 'command', command: command('antigravity', 'start'), timeout: 40 }],
    Stop: [{ type: 'command', command: command('antigravity', 'end'), timeout: 10 }],
  }
})

// Codex skips a user's hooks until he approves them by hand. The ones in the machine's requirements are trusted.
const requirements = `# Written by altrove.
[features]
hooks = true

[hooks]
managed_dir = ${JSON.stringify(dirname(script))}

[[hooks.UserPromptSubmit]]
[[hooks.UserPromptSubmit.hooks]]
type = "command"
command = ${JSON.stringify(command('codex', 'start'))}
timeout = 40

[[hooks.Stop]]
[[hooks.Stop.hooks]]
type = "command"
command = ${JSON.stringify(command('codex', 'end'))}
timeout = 10
`

const requirementsFile = '/etc/codex/requirements.toml'
const present = existsSync(requirementsFile) ? readFileSync(requirementsFile, 'utf8') : ''
if (!present || present.includes(script)) {
  execFileSync('sudo', ['sh', '-c', `mkdir -p /etc/codex && cat > ${requirementsFile}`], {
    input: requirements,
  })
} else {
  console.error(
    `${requirementsFile} belongs to someone else: Codex will not wait for the user's edits`
  )
}
