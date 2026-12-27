#!/usr/bin/env node
import { homedir } from 'node:os'
import { Cli, Errors } from 'incur'

import * as exchange from './commands/exchange.ts'
import { CONFLICT } from './commands/exit-codes.ts'
import * as jobs from './commands/jobs.ts'
import * as setup from './commands/setup.ts'
import * as stations from './commands/stations.ts'
import { next as following, plain } from './layout.ts'
import { asProblem } from './problem.ts'
import { runThere } from './run-there.ts'
import { VERSION } from './versions.ts'

// `altrove done` removes the job's worktree, leaving a terminal there in a deleted folder.
try {
  process.cwd()
} catch {
  process.chdir(homedir())
}

// A reader such as `head` can close the pipe before the end of the result, when the command has already done its work.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EPIPE') throw error
})

/** `altrove run <command>...`, unless what follows is an option such as --help. */
const isRun = process.argv[2] === 'run' && /^[^-]/.test(process.argv[3] ?? '')

const cli = Cli.create('altrove', {
  version: VERSION,
  description:
    'Run coding agents on your own machines. A job links a free station to a local folder',

  // The updater of incur takes some installs of pnpm and Yarn for one of npm, and would add a second copy. The other
  // option writes a skill for the agents: the instructions of the user or of the project say when to use the command.
  update: false,
  sync: false,
})

cli.use(async (_, next) => {
  try {
    // Here and not in the command, because incur would read the options of the other program as its own.
    if (isRun) process.exit(await runThere(process.argv.slice(3)))

    await next()
  } catch (error) {
    // incur explains its own errors, such as a missing argument.
    if (error instanceof Errors.BaseError) throw error

    const { code, message, next: commands } = asProblem(error)
    throw new Errors.IncurError({
      code,
      message: plain(message),
      ...following(commands.map((command) => ({ command }))),
      ...(code === 'CONFLICT' ? { exitCode: CONFLICT } : {}),
    })
  }
})

cli
  .command('list', jobs.list)
  .command('job', jobs.job)
  .command('projects', jobs.projects)
  .command('branches', jobs.branches)
  .command('wait', jobs.wait)
  .command('run', jobs.run)
  .command('forward', jobs.forward)
  .command('done', jobs.done)
  .command('sync', exchange.sync)
  .command('resolve', exchange.resolve)
  .command('sign', exchange.sign)
  .command('log', exchange.log)
  .command('create', stations.create)
  .command('resize', stations.resize)
  .command('link', stations.link)
  .command('hold', stations.hold)
  .command('start', stations.start)
  .command('stop', stations.stop)
  .command('remove', stations.remove)
  .command(setup.node)
  .command(setup.service)
  .command('login', setup.login)
  .command('update', setup.update)
  .command('doctor', setup.doctor)
  .serve(isRun ? ['run', 'command'] : process.argv.slice(2))
