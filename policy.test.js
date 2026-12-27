import test from 'node:test'
import assert from 'node:assert/strict'
import { policy, denial } from './policy.js'
const route = { provider: 'p', model: 'm' }
const cfg = (extra = {}) =>
  Object.fromEntries(
    Object.entries({ enabled: true, auto: true, route: '["p","m"]', effort: 'high', ...extra }).map(
      ([k, v]) => [k, { get: () => v }],
    ),
  )
const selection = { allowedRoutes: () => [route] }
test('require preferred route when configured', () => {
  const p = policy(cfg(), selection)
  assert.match(p.text, /proactively delegate/)
  for (const reasoning_effort of ['high', 'max'])
    assert.equal(denial(p, 'subagent', { ...route, reasoning_effort }), undefined)
  assert.ok(denial(p, 'subagent', { ...route, reasoning_effort: 'low' }))
  assert.ok(denial(p, 'subagent', { ...route, model: 'other' }))
  assert.ok(denial(p, 'subagent', {}))
  assert.ok(denial(p, 'subagent_fork', {}))
  assert.ok(denial(p, 'workflow', {}))
})
test('Astra Medium is used for explicit delegation and rejects inherited or stronger efforts', () => {
  const gpt = { provider: 'openai-codex', model: 'gpt-6.3-astra' }
  const p = policy(cfg({ route: JSON.stringify([gpt.provider, gpt.model]), effort: 'medium' }), {
    allowedRoutes: () => [gpt],
  })
  const expected = { ...gpt, reasoning_effort: 'medium' }
  assert.deepEqual(p.target, expected)
  assert.ok(p.text.includes(JSON.stringify(expected)))
  assert.equal(denial(p, 'subagent', expected), undefined)
  for (const args of [{}, gpt, { ...gpt, reasoning_effort: 'max' }]) assert.ok(denial(p, 'subagent', args))
})

test('Codex grace defaults on for existing settings and respects an explicit opt-out', () => {
  assert.equal(policy(cfg({ timeout: 30 }), selection).codexGrace, true)
  assert.equal(policy(cfg({ codexGrace: false }), selection).codexGrace, false)
})

test('disabled and manual modes', () => {
  assert.ok(denial(policy(cfg({ enabled: false }), selection), 'subagent', {}))
  assert.match(policy(cfg({ auto: false }), selection).text, /only on explicit/)
})
test('disabled admission keeps route checks for running children without allowing new calls', () => {
  const config = cfg({ enabled: false, effort: '' })
  const p = policy(config, selection)
  assert.deepEqual(p.target, route)
  assert.ok(denial(p, 'subagent', route))
  assert.equal(policy(config, { allowedRoutes: () => [] }).target, undefined)
})

test('revocation removes explicit route; invalid settings fail closed', () => {
  for (const routes of [[], undefined])
    assert.ok(denial(policy(cfg(), { allowedRoutes: () => routes }), 'subagent', route))
  assert.ok(
    policy(cfg(), {
      allowedRoutes() {
        throw Error()
      },
    }).closed,
  )
  assert.ok(denial(policy(cfg({ route: '' }), selection), 'subagent', route))
})

test('a blocked host default is not implicit consent; explicit approval still works', () => {
  const free = { provider: 'our-free-model-region', model: 'one' }
  const host = { allowedRoutes: () => [free], defaultRoute: () => free }
  const key = JSON.stringify([free.provider, free.model])
  assert.ok(policy(cfg({ route: '', confirmedFreeRoutes: [key] }), host).closed)
  assert.deepEqual(policy(cfg({ route: key, effort: '', confirmedFreeRoutes: [key] }), host).target, free)
  assert.ok(policy(cfg({ route: '' }), { defaultRoute() { throw Error('invalid') } }).closed)
})

test('only empty optional fields are omitted, matching the native tool contract', () => {
  const p = policy(cfg({ effort: '' }), selection)
  assert.equal(denial(p, 'subagent', { ...route, reasoning_effort: '' }), undefined)
  assert.ok(denial(p, 'subagent', null))
  assert.ok(denial(p, 'subagent', { ...route, reasoning_effort: false }))
  const inherited = policy(cfg({ route: '' }), selection)
  assert.equal(denial(inherited, 'subagent', { provider: '', model: '' }), undefined)
  assert.ok(denial(inherited, 'subagent', { provider: 0 }))
})
