// Runs on the station: prints a repository, the id of its current state and the fingerprint of its branches.
import { branchesOf, checkRelease, readSnapshot, takeSnapshot } from './snapshot.ts'

const [repo, last] = process.argv.slice(2) as [string, string]
checkRelease([repo])
console.info(repo, takeSnapshot(repo, readSnapshot(repo, last)).id, branchesOf(repo))
