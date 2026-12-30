import test from 'node:test'
import assert from 'node:assert/strict'
import { recovery } from './recovery.js'
const primary = { provider: 'a', model: 'first' }, backup = { provider: 'b', model: 'second' }
function setup() {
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
  const p = { backup }
  recovery(
    ctx,
    () => p.backup,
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
      undefined,
    )
    await action?.beforeResend?.()
    return action?.kind
  }
  return { attempt, seen, selected, p, hooks, event, cleanup, ctx }
}

test('one fallback only, no sticky route, next step uses original', async () => {
  const { attempt, seen, event, selected } = setup()
  assert.equal(await attempt(), 'retry')
  assert.equal(await attempt(), undefined)
  event.step++
  await attempt()
  assert.deepEqual(seen, ['a','b','a'])
  assert.deepEqual(selected, [])
})
test('revocation stops a pending handoff', async () => {
  const { attempt, p, seen } = setup()
  await attempt()
  p.backup = undefined
  await assert.rejects(attempt, /authorization/)
  assert.deepEqual(seen, ['a'])
})
test('no fallback for parent, matching route or disabled backup', async () => {
  for (const mode of ['parent','same','off']) {
    const { event, p, attempt } = setup()
    if (mode === 'parent') event.agent.session.header.origin = 'root'
    else p.backup = mode === 'same' ? primary : undefined
    assert.equal(await attempt(), undefined)
  }
})
for (const code of ['RATE_LIMIT','TRANSPORT','CONTENT_REFUSED','ABORTED','INVALID_REQUEST','CONTEXT_WINDOW_EXCEEDED']) {
  test(code, async () => {
    const { event, hooks } = setup()
    await hooks['agent/request'](event, async () => primary)
    const reason = { kind: 'error', failure: { code } }
    const action = await hooks['agent/request-finish']({ ...event, reason }, () => undefined)
    assert.equal(action?.kind === 'retry', ['RATE_LIMIT','TRANSPORT'].includes(code))
  })
}

test('a repeated host request cannot trigger two backup streams', async () => {
  const { attempt, seen } = setup()
  await attempt(); await attempt(); await attempt()
  assert.deepEqual(seen, ['a', 'b', 'a'])
})
