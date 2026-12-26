import test from 'node:test'
import assert from 'node:assert/strict'
import { bounded, recovery } from './recovery.js'
import { policy } from './policy.js'
const primary = { provider: 'a', model: 'first' },
  backup = { provider: 'b', model: 'second' }
const hang = () => ({
  async *[Symbol.asyncIterator]() {
    await new Promise(() => {})
  },
})
test('idle timer releases even when provider ignores cancellation', async () => {
  const c = new AbortController()
  const result = await Array.fromAsync(bounded(hang, c.signal, c.signal, 10))
  assert.equal(result[0].reason.failure.code, 'TIMEOUT')
})
test('user cancellation does not cause fallback', async () => {
  const c = new AbortController()
  const result = Array.fromAsync(bounded(hang, c.signal, c.signal, 10000))
  c.abort()
  await assert.rejects(result, { name: 'AbortError' })
})
function setup(retries = 0) {
  const hooks = {},
    cleanup = [],
    seen = [],
    selected = []
  const ctx = {
    on: (k, v) => (hooks[k] = v),
    effect: (fn) => cleanup.push(fn()),
    logger: { info() {} },
    llm: {
      async *stream(req) {
        seen.push(req.provider)
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER' } } }
      },
    },
  }
  const p = { target: primary, backup, retries, timeout: 5 }
  recovery(
    ctx,
    () => p,
    (r) => r.loop,
  )
  const agent = {
    id: 'child',
    session: { header: { origin: 'subagent' } },
    model: { select: (r) => selected.push(r) },
  }
  const event = { agent, turn: 1, step: 1, signal: new AbortController().signal }
  async function attempt() {
    await hooks['agent/request'](event, async () => primary)
    const req = Object.freeze({ ...primary, sessionId: 'child', loop: true, signal: event.signal })
    const [finish] = await Array.fromAsync(hooks['llm/stream'](req, () => ctx.llm.stream(req)))
    const action = await hooks['agent/request-finish']({ ...event, reason: finish.reason }, () =>
      assert.fail(),
    )
    await action?.beforeResend?.()
    return action?.kind
  }
  return { attempt, seen, selected, p, hooks, event, cleanup, ctx }
}
for (const count of [0, 1, 3])
  test(`primary retry budget ${count}, one backup only`, async () => {
    const { attempt, seen, selected } = setup(count)
    for (let i = 0; i <= count; i++) assert.equal(await attempt(), 'retry')
    assert.equal(await attempt(), undefined)
    assert.deepEqual(seen, [...Array(count + 1).fill('a'), 'b'])
    assert.deepEqual(selected, [backup])
  })
test('revocation blocks backup before dispatch; unrelated traffic unaffected', async () => {
  const { attempt, p, hooks, seen } = setup()
  await attempt()
  p.backup = undefined
  await assert.rejects(attempt, /authorization/)
  assert.deepEqual(seen, ['a'])
  assert.equal(
    hooks['llm/stream']({ sessionId: 'main', loop: true }, () => 42),
    42,
  )
})
test('excluded providers rejected even via host default', async () => {
  const { hooks, event } = setup()
  for (const provider of ['our-free-model', 'our-free-model-region']) {
    await assert.rejects(
      hooks['agent/request'](event, async () => ({ provider })),
      /excluded/,
    )
    const r = { provider, model: 'm' }
    assert.ok(
      policy(
        { enabled: { get: () => true }, route: { get: () => JSON.stringify([provider, 'm']) } },
        { allowedRoutes: () => [r] },
      ).closed,
    )
  }
})

test('a free model needs a matching confirmation, allowlist and explicit selection', async () => {
  const free = { provider: 'our-free-model', model: 'one' }
  const key = JSON.stringify([free.provider, free.model])
  const config = {
    enabled: { get: () => true },
    auto: { get: () => false },
    effort: { get: () => '' },
    route: { get: () => key },
    confirmedFreeRoutes: { get: () => [key] },
  }
  const selection = { allowedRoutes: () => [free, { ...free, model: 'two' }] }
  const approved = policy(config, selection)
  assert.deepEqual(approved.target, free)
  assert.ok(policy(config, { allowedRoutes: () => [] }).closed)
  assert.ok(policy({ ...config, route: { get: () => '["our-free-model","two"]' } }, selection).closed)
  const { hooks, event, p } = setup()
  p.backup = free
  await assert.rejects(
    hooks['agent/request'](event, async () => free),
    /excluded/,
  )
  p.target = approved.target
  assert.equal(await hooks['agent/request'](event, async () => free), free)
})

async function failure(failure, options = {}) {
  const fixture = setup(2)
  const { hooks, event, p } = fixture
  await hooks['agent/request'](event, async () => primary)
  options.update?.(p)
  const action = await hooks['agent/request-finish'](
    { ...event, reason: { kind: 'error', failure } }, () => 'next',
  )
  return { ...fixture, action }
}

test('DSH alpha.2 account errors, rate limits and retry-after skip primary retries', async () => {
  for (const f of [
    { code: 'ACCOUNT_QUOTA' }, { code: 'AUTH' }, { code: 'ACCOUNT_TOKEN_INVALID' },
    { code: 'ACCOUNT_SIGN_IN_REQUIRED' }, { code: 'INVALID_CREDENTIAL' }, { code: 'MISSING_CREDENTIAL' },
    { code: 'SERVER', status: 429 }, { code: 'HTTP_429' }, { code: 'TRANSPORT', status: 401 },
    { code: 'SERVER', providerRetryAfterMs: 5000 },
  ]) {
    const { action, selected } = await failure(f)
    assert.equal(action?.kind, 'retry', f.code)
    await action.beforeResend()
    assert.deepEqual(selected, [backup])
  }
  assert.deepEqual((await failure({ code: 'HTTP_503' })).action, { kind: 'retry' })
  assert.deepEqual((await failure({ code: 'INVALID_TOOL_ARGUMENTS' })).action, { kind: 'retry' })
})

test('refusals, user cancellation and invalid input never cause a provider switch', async () => {
  for (const f of [{ code: 'CONTENT_REFUSED', status: 503 }, { code: 'ABORTED', status: 502 },
    { code: 'INVALID_REQUEST', status: 500 }, { code: 'CONTEXT_WINDOW_EXCEEDED' }]) {
    const { action, selected } = await failure(f)
    assert.notEqual(action?.kind, 'retry')
    assert.deepEqual(selected, [])
  }
})

test('a changed primary or a reduced retry budget stops automatic resends', async () => {
  const { action } = await failure({ code: 'SERVER' }, { update(p) { p.target = { ...primary, model: 'new' } } })
  assert.equal(action, undefined)
  const { p, hooks, attempt, seen } = setup(2)
  assert.equal(await attempt(), 'retry')
  p.target = { ...primary, model: 'revoked' }
  await assert.rejects(attempt, /authorization/)
  assert.deepEqual(seen, ['a'])
  assert.equal(hooks['llm/stream']({ sessionId: 'child', loop: true, purpose: 'title' }, () => 'next'), 'next')
  const reduced = await failure({ code: 'TIMEOUT' }, { update(p) { p.retries = 0; p.backup = undefined } })
  assert.equal(reduced.action, undefined)
})

test('a pending switch cannot run after disposal, even when the route is unchanged', async () => {
  const { action, cleanup, selected } = await failure({ code: 'RATE_LIMIT' })
  cleanup[0]()
  await assert.rejects(action.beforeResend(), { name: 'AbortError' })
  assert.deepEqual(selected, [])
})

test('idle keeps the switched route bound to the same child and checks revocation on resume', async () => {
  for (const provider of ['b', 'our-free-model']) {
    const { hooks, event, p, attempt, seen, ctx } = setup()
    const route = { provider, model: 'second' }
    p.backup = route
    await attempt()
    hooks['agent/status']({ ...event, status: 'idle' })
    const resume = () => hooks['agent/request']({ ...event, turn: 2 }, async () => route)
    await resume()
    const req = { ...route, sessionId: 'child', loop: true, signal: event.signal }
    await Array.fromAsync(hooks['llm/stream'](req, () => ctx.llm.stream(req)))
    assert.deepEqual(seen, ['a', provider])
    hooks['agent/status']({ ...event, status: 'idle' })
    p.backup = undefined
    await assert.rejects(resume(), /authorization/)
    hooks['agent/disposed'](event)
    if (provider === 'our-free-model') {
      p.backup = route
      await assert.rejects(resume(), /excluded/)
    }
  }
})

test('cleanup failures never replace a completed stream or an iteration error', async () => {
  for (const fails of [false, true]) {
    const signal = new AbortController().signal
    let closed = 0
    const stream = bounded(() => ({
      [Symbol.asyncIterator]() { return this },
      next() {
        if (fails) throw Error('iteration')
        return { done: false, value: { type: 'finish', reason: { kind: 'stop' } } }
      },
      return() { closed++; throw Error('private cleanup detail') },
    }), signal, signal, 50)
    if (fails) await assert.rejects(Array.fromAsync(stream), /iteration/)
    else assert.equal((await Array.fromAsync(stream))[0].reason.kind, 'stop')
    assert.equal(closed, 1)
  }
})

test('native streams use the prepared endpoint once; a stuck iterator blocks overlapping retries', async () => {
  for (const cooperative of [true, false]) {
    const { hooks, event, p, ctx } = setup(2)
    p.timeout = 0.005
    await hooks['agent/request'](event, async () => primary)
    const req = Object.freeze({ ...primary, sessionId: 'child', loop: true, signal: event.signal })
    ctx.llm.stream = () => assert.fail('should not prepare a second call for the primary')
    let invoked = 0, closed = 0
    const stream = hooks['llm/stream'](req, () => {
      invoked++
      return {
        [Symbol.asyncIterator]() { return this },
        next: () => new Promise(() => {}),
        return() { closed++; return cooperative ? { done: true } : new Promise(() => {}) },
      }
    })
    const [finish] = await Array.fromAsync(stream)
    const action = await hooks['agent/request-finish']({ ...event, reason: finish.reason }, () => assert.fail())
    assert.equal(invoked, 1)
    assert.equal(closed, 1)
    assert.equal(finish.reason.failure.code, 'TIMEOUT')
    assert.equal(action?.kind, cooperative ? 'retry' : undefined)
  }
})

test('recreated children cannot silently reuse an unauthorized persisted model', async () => {
  const { hooks, event, p } = setup()
  await assert.rejects(hooks['agent/request'](event, async () => ({ ...backup, model: 'removed' })), /authorization/)
  p.closed = true
  await assert.rejects(hooks['agent/request'](event, async () => primary), /authorization/)
  p.disabled = true
  assert.equal(await hooks['agent/request'](event, async () => primary), primary)
})

test('the first dispatch rechecks authorization and the actual requested route', async () => {
  for (const cause of ['revoked', 'different', 'inherited']) {
    const { hooks, event, p } = setup()
    if (cause === 'inherited') { p.target = {}; p.defaultRoute = primary }
    await hooks['agent/request'](event, async () => primary)
    if (cause === 'revoked') p.closed = true
    if (cause === 'inherited') p.defaultRoute = backup
    const req = { ...(cause === 'different' ? backup : primary), sessionId: 'child', loop: true, signal: event.signal }
    assert.throws(() => hooks['llm/stream'](req, () => assert.fail()), /authorization/)
  }
})

test('disabling new delegation does not interrupt an established ordinary backup', async () => {
  const { hooks, event, attempt, p } = setup()
  await attempt()
  hooks['agent/status']({ ...event, status: 'idle' })
  p.disabled = p.closed = true
  assert.equal(await hooks['agent/request']({ ...event, turn: 2 }, async () => backup), backup)
})
