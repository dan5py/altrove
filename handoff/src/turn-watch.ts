// Runs on the station while a job is open, started over SSH by the Mac: prints a line every time a turn ends, so that
// the Mac does not have to wait for its next check. Only a hint: the exchange asks T3 as always.
import { existsSync, watch } from 'node:fs'

import { stateFolder } from './gate.ts'

const folder = stateFolder(process.argv[2]!)
const isWorking = () => existsSync(`${folder}/working`)

let wasWorking = isWorking()

watch(folder, () => {
  const isNow = isWorking()
  if (wasWorking && !isNow) console.info('end')
  wasWorking = isNow
})

// The connection is gone.
process.stdin.on('end', () => process.exit()).resume()
