import test from 'node:test'
import assert from 'node:assert/strict'
import { policy } from './policy.js'
test('use only a currently granted exact provider/model pair', () => {
  const b = { provider: 'p', model: 'b' }
  const config = { backup: { get: () => JSON.stringify(['p','b']) } }
  for (const list of [undefined, [], [{ provider: 'other', model: 'b' }], [b]]) {
    assert.equal(policy(config, { allowedRoutes: () => list }), list?.[0] === b ? b : undefined)
  }
})
