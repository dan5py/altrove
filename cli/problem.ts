import { GitError } from '../handoff/src/git.ts'
import { LocalConfiguration, NotReady } from '../handoff/src/snapshot.ts'

/** An error that says what the caller can do about it. */
export class Problem extends Error {
  /** For programs: it stays the same when the message changes. */
  readonly code: string

  /** Commands that can solve it, without `altrove`. One that throws work away does not belong here. */
  readonly next: string[]

  constructor(code: string, message: string, next: string[] = [], options?: ErrorOptions) {
    super(message, options)
    this.code = code
    this.next = next
  }
}

export function asProblem(error: unknown): Problem {
  if (error instanceof Problem) return error

  const { message } = error as Error
  if (error instanceof LocalConfiguration) return new Problem('LOCAL_CONFIGURATION', message)
  if (error instanceof NotReady) return new Problem('NOT_READY', message)
  if (error instanceof GitError) return new Problem('GIT_FAILED', message)

  return new Problem('UNKNOWN', message)
}
