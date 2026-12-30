import { resolve } from 'node:path'
import { execa } from 'execa'

const CLI = resolve(import.meta.dirname, '../main.ts')

interface Options {
  cwd: string
  env: Record<string, string>
}

/** Runs `cli/main.ts` asynchronously with an isolated environment and the shared compile cache. */
export async function runCli(args: string[], { cwd, env }: Options) {
  const cache = process.env.NODE_COMPILE_CACHE

  const { exitCode, stdout, stderr } = await execa(process.execPath, [CLI, ...args], {
    cwd,
    env: cache ? { ...env, NODE_COMPILE_CACHE: cache } : env,
    extendEnv: false,
    reject: false,
    // Only for a command that hangs: the macOS runners of GitHub can take 10 s.
    timeout: 30_000,
  })

  return { status: exitCode ?? 1, stdout, stderr }
}
