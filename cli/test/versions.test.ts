import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ageOfNode, nodeRevision } from '../revision.ts'

const DEVELOPMENT = '0.0.0-development'

const cases = [
  { node: '0.2.0', here: '0.3.0', state: 'behind', versions: '0.2.0, here 0.3.0' },
  { node: '0.10.0', here: '0.9.0', state: 'newer', versions: '0.10.0, here 0.9.0' },
  { node: '0.3.0', here: '0.3.0', state: 'behind', versions: '' },

  // Nobody can tell which one is newer.
  { node: '', here: '0.3.0', state: 'behind', versions: '' },
  { node: 'unknown', here: '0.3.0', state: 'behind', versions: '' },
  { node: DEVELOPMENT, here: '0.3.0', state: 'behind', versions: '' },
  { node: '0.3.0', here: DEVELOPMENT, state: 'behind', versions: '' },
]

for (const { node, here, state, versions } of cases) {
  test(`a node with other scripts, of version "${node}", is ${state} for ${here}`, () => {
    assert.deepEqual(ageOfNode({ revision: 'other', version: node }, here), { state, versions })
  })
}

test('a node with the same scripts is current, whatever its version', () => {
  const node = { revision: nodeRevision(), version: '0.1.0' }
  assert.equal(ageOfNode(node, '0.3.0').state, 'current')
})
