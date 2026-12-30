const transient = new Set([
  'EMPTY_RESPONSE',
  'INVALID_TOOL_ARGUMENTS',
  'MALFORMED_RESPONSE',
  'SERVER',
  'STREAM_CLOSED',
  'TIMEOUT',
  'TRANSPORT',
])
const switchOnly = new Set([
  'RATE_LIMIT', 'QUOTA', 'ACCOUNT_QUOTA', 'NO_ADAPTER', 'AUTH', 'AUTHENTICATION',
  'ACCOUNT_SIGN_IN_REQUIRED', 'ACCOUNT_TOKEN_INVALID', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL',
])
const neverResend = new Set(['ABORTED', 'CONTENT_REFUSED', 'INVALID_REQUEST', 'CONTEXT_WINDOW_EXCEEDED'])
const same = (a, b) => !!a && !!b && a.provider === b.provider && a.model === b.model
function eligible({ code, status }) {
  if (neverResend.has(code)) return false
  const http = status ?? Number(/^HTTP_(\d{3})$/.exec(code)?.[1])
  return transient.has(code) || switchOnly.has(code) || [401, 408, 429].includes(http) || (http >= 500 && http < 600)
}

// DSH freezes the current step's request. Override only its single fallback stream.
async function* fallback(ctx, req, route) {
  const stream = ctx.llm.stream({ ...req, provider: route.provider, model: route.model,
    reasoningEffort: undefined, maxTokens: undefined, temperature: undefined, stop: undefined })
  for await (const chunk of stream) {
    yield chunk.type === 'finish' ? { ...chunk, replayState: undefined } : chunk
  }
}

export function recovery(ctx, current, isLoop) {
  const active = new Map()
  ctx.effect(() => () => active.clear())
  ctx.on('agent/disposed', ({ agent }) => { active.delete(agent.id) })
  ctx.on('agent/status', ({ agent, status }) => { if (status === 'idle') active.delete(agent.id) })
  ctx.on('agent/request', async ({ agent, turn, step }, next) => {
    const primary = await next()
    if (agent.session.header.origin !== 'subagent') return primary
    const old = active.get(agent.id)
    if (old?.turn !== turn || old?.step !== step) {
      active.set(agent.id, { turn, step, primary, backup: current(), switched: false })
    }
    return primary
  })
  function check(s) {
    if (!same(s.backup, current())) throw Error('Subagent backup authorization changed')
  }
  ctx.on('llm/stream', (req, next) => {
    const s = active.get(req.sessionId)
    if (!s?.switched || s.sent || !isLoop(req) || req.purpose) return next()
    if (!same(req, s.primary)) throw Error('Subagent primary changed')
    check(s)
    s.sent = true
    return fallback(ctx, req, s.backup)
  }, { prepend: true })
  ctx.on('agent/request-finish', ({ agent, turn, step, reason, signal }, next) => {
    const s = active.get(agent.id)
    if (!s || s.turn !== turn || s.step !== step || (reason.kind !== 'error' && reason.kind !== 'aborted')) return next()
    if (s.switched) return
    if (signal.aborted || reason.kind === 'aborted') return next()
    if (!reason.failure || !eligible(reason.failure) || !s.backup || same(s.primary, s.backup)) return next()
    if (!same(s.backup, current())) return next()
    s.switched = true
    return { kind: 'retry', beforeResend: async () => {
      signal.throwIfAborted()
      if (active.get(agent.id) !== s) throw Error('Subagent request ended')
      check(s)
    } }
  }, { prepend: true })
}
