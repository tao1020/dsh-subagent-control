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
    session: { header: { origin: 'subagent' }, firstLifecycleSeq: 0, inheritedEventCount: 0 },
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

const codex = { provider: 'openai-codex', model: 'slow' }

test('Codex can wait past 30s before and between chunks, including the step after a tool', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { hooks, event, p } = setup(3)
  p.target = codex
  p.timeout = 30
  for (const step of [1, 2]) {
    await hooks['agent/request']({ ...event, step }, async () => codex)
    const req = Object.freeze({ ...codex, sessionId: 'child', loop: true, signal: event.signal })
    const stream = hooks['llm/stream'](req, async function* () {
      await new Promise(resolve => setTimeout(resolve, 31000))
      yield { type: 'text-delta', text: 'ok' }
      await new Promise(resolve => setTimeout(resolve, 160000))
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    const first = stream.next()
    t.mock.timers.tick(31000)
    assert.equal((await first).value.type, 'text-delta')
    const last = stream.next()
    t.mock.timers.tick(160000)
    assert.equal((await last).value.reason.kind, 'stop')
    await stream.return()
  }
})

test('a silent continuation reports the gap, but user cancellation still stops the wait immediately', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const cancel of [true, false]) {
    const user = new AbortController()
    const stream = bounded(async function* () {
      yield { type: 'text-delta', text: 'start' }
      await new Promise(() => {})
    }, user.signal, new AbortController().signal, 180000)
    assert.equal((await stream.next()).value.text, 'start')
    const pending = stream.next()
    if (cancel) {
      user.abort()
      await assert.rejects(pending, { name: 'AbortError' })
    } else {
      t.mock.timers.tick(180000)
      const { failure } = (await pending).value.reason
      assert.equal(failure.code, 'TIMEOUT')
      assert.match(failure.message, /180s between chunks/)
    }
    await stream.return()
  }
})

test('idle limit follows the actual provider, including a switch with a frozen primary header', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const [source, fallback, timeout, codexGrace, expected] of [
    [codex, null, 30, true, 180], [codex, null, 240, true, 240], [codex, null, 5, false, 5],
    [primary, null, 30, true, 30], [primary, codex, 30, true, 180], [codex, backup, 30, true, 30],
  ]) {
    const { hooks, event, p, ctx } = setup()
    Object.assign(p, { target: source, backup: fallback, timeout, codexGrace })
    await hooks['agent/request'](event, async () => source)
    if (fallback) {
      const action = await hooks['agent/request-finish']({ ...event, reason: { kind: 'error', failure: { code: 'SERVER' } } })
      await action.beforeResend()
      await hooks['agent/request'](event, async () => source)
    }
    let closed = 0
    const stalled = () => ({
      [Symbol.asyncIterator]() { return this },
      next: () => new Promise(() => {}),
      return() { closed++; return { done: true } },
    })
    ctx.llm.stream = stalled
    const req = Object.freeze({ ...source, sessionId: 'child', loop: true, signal: event.signal })
    const finish = Array.fromAsync(hooks['llm/stream'](req, stalled))
    t.mock.timers.tick(expected * 1000 - 1)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(closed, 0)
    t.mock.timers.tick(1)
    const [chunk] = await finish
    assert.equal(closed, 1)
    assert.equal(chunk.reason.failure.code, 'TIMEOUT')
    assert.match(chunk.reason.failure.message, new RegExp(`${expected}s before first chunk`))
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
    assert.equal(finish.reason.failure.message.includes('retry suppressed'), !cooperative)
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

const descriptor = { type: 'subagent/descriptor', data: { version: 3, mode: 'continuable', provider: 'native', label: 'child' } }
const selected = (data) => ({ type: 'model/selection', data })
const inherited = { type: 'session/end-seed', data: { inherited: true } }

test('fresh forks skip history; restored forks only read their creation prefix once', async () => {
  const { hooks, event, p } = setup()
  p.target = {}
  const session = event.agent.session
  session.header.isSeeded = true
  session.inheritedEventCount = session.firstLifecycleSeq = 5000
  session.firstLiveSeq = 5002
  const reads = []
  const own = [inherited, { type: 'turn/end', data: { reason: { kind: 'forked' } } },
    ...['next-step', 'next-turn'].map(target => ({ type: 'agent/inbox/spliced', data: { target, start: 0, removedCount: 1, inserted: [] } })),
    { type: 'agent-preset/selected', data: { agentPreset: 'test' } }, descriptor, selected(primary), selected(backup)]
  session.readEvents = async (from, to) => {
    reads.push([from, to])
    return own.slice(from - 5000, to - 5000)
  }
  const request = (route) => hooks['agent/request'](event, async () => route)
  assert.equal(await request(backup), backup)
  assert.deepEqual(reads, [])
  event.agent.session = { ...session, firstLifecycleSeq: 1005000, firstLiveSeq: 1005000 }
  assert.equal(await request(primary), primary)
  await assert.rejects(request(backup), /authorization/)
  assert.deepEqual(reads, [[5000, 5007]])
})

test('restores reject late descriptors, partial historical routes and malformed creation evidence', async () => {
  for (const log of [[{ type: 'request/header' }, descriptor, selected(backup)],
    [selected(primary), descriptor, selected(backup)],
    ...[{ agentProvider: 'a' }, { mode: 'one-shot' }, { label: undefined }, { version: 4 }].map(fields =>
      [{ ...descriptor, data: { ...descriptor.data, ...fields } }, selected(backup)])]) {
    const { hooks, event, p } = setup()
    p.target = {}
    Object.assign(event.agent.session, { firstLifecycleSeq: log.length, readEvents: async (from, to) => log.slice(from, to) })
    await assert.rejects(hooks['agent/request'](event, async () => backup), /authorization/)
  }
})

test('a complete historical descriptor establishes the original route without reading past restore', async () => {
  const { hooks, event, p } = setup()
  p.target = {}
  Object.assign(event.agent.session, { firstLifecycleSeq: 1, readEvents: async (from, to) => {
    assert.deepEqual([from, to], [0, 1])
    return [{ ...descriptor, data: { ...descriptor.data, agentProvider: primary.provider, agentModel: primary.model } }]
  } })
  assert.equal(await hooks['agent/request'](event, async () => primary), primary)
})

test('follow mode checks the child creation route, never the latest saved selection or parent prefix', async () => {
  for (const initial of [primary, backup, undefined]) {
    const { hooks, event, p } = setup()
    p.target = {}
    p.defaultRoute = primary
    event.agent.session.header.isSeeded = true
    const log = [descriptor, selected(backup), inherited, descriptor,
      initial ? selected(initial) : { type: 'request/header' }, selected(backup)]
    Object.assign(event.agent.session, {
      inheritedEventCount: 2, firstLifecycleSeq: log.length,
      readEvents: async (from, to) => log.slice(from, to),
    })
    const request = () => hooks['agent/request'](event, async () => backup)
    if (initial === backup) assert.equal(await request(), backup)
    else await assert.rejects(request, /authorization/)
  }
})

test('follow mode preserves fresh provider defaults and parent inheritance but rejects unprovable restores', async () => {
  for (const defaultRoute of [primary, undefined]) {
    const { hooks, event, p } = setup()
    p.target = {}
    p.defaultRoute = defaultRoute
    const request = () => hooks['agent/request'](event, async () => backup)
    assert.equal(await request(), backup)
    event.agent.session.firstLifecycleSeq = 3
    await assert.rejects(request, /authorization/)
    delete event.agent.session.firstLifecycleSeq
    delete event.agent.session.inheritedEventCount
    await assert.rejects(request, /authorization/)
  }
})

test('disabling between hooks allows only the established ordinary first dispatch', async () => {
  for (const cause of ['ordinary', 'different', 'free', 'retry', 'switch', 'revoked']) {
    const { hooks, event, p, ctx, seen } = setup(1)
    const route = cause === 'free' ? { ...primary, provider: 'our-free-model' } : primary
    p.target = route
    await hooks['agent/request'](event, async () => route)
    const finish = (code) => hooks['agent/request-finish']({ ...event, reason: { kind: 'error', failure: { code } } }, () => assert.fail())
    if (cause === 'retry' || cause === 'switch') {
      const action = await finish(cause === 'retry' ? 'SERVER' : 'QUOTA')
      await action.beforeResend?.()
      await hooks['agent/request'](event, async () => route)
    }
    p.closed = p.disabled = true
    if (cause === 'revoked') p.target = undefined
    const req = { ...(cause === 'different' ? backup : route), sessionId: 'child', loop: true, signal: event.signal }
    const dispatch = () => hooks['llm/stream'](req, () => ctx.llm.stream(req))
    if (cause === 'ordinary') {
      await Array.fromAsync(dispatch())
      assert.deepEqual(seen, ['a'])
      assert.equal(await finish('SERVER'), undefined)
    } else {
      assert.throws(dispatch, /authorization|excluded/, cause)
      assert.deepEqual(seen, [])
    }
  }
})

test('disabling new delegation does not interrupt an established ordinary backup', async () => {
  const { hooks, event, attempt, p } = setup()
  await attempt()
  hooks['agent/status']({ ...event, status: 'idle' })
  p.disabled = p.closed = true
  assert.equal(await hooks['agent/request']({ ...event, turn: 2 }, async () => backup), backup)
  p.backup = undefined
  const req = { ...backup, sessionId: 'child', loop: true, signal: event.signal }
  assert.throws(() => hooks['llm/stream'](req, () => assert.fail()), /backup authorization/)
})
