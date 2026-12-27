// Runs on the station, started over SSH by the Mac: one JSON request on stdin, one JSON answer on stdout.
import { readFileSync } from 'node:fs'

import { linkAntigravity } from './antigravity.ts'
import { answer } from './station.ts'
import { t3Activity } from './t3.ts'

linkAntigravity()
console.info(JSON.stringify(answer(JSON.parse(readFileSync(0, 'utf8')), t3Activity)))
