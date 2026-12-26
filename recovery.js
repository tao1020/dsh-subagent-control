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
function recoveryMode({ code, status, providerRetryAfterMs }) {
  // A specific refusal or cancellation beats a conflicting generic HTTP status.
  if (neverResend.has(code)) return 'stop'
  const http = status ?? Number(/^HTTP_(\d{3})$/.exec(code)?.[1])
  if (switchOnly.has(code) || http === 401 || http === 429) return 'switch'
  if (transient.has(code) || (http >= 500 && http < 600) || http === 408) {
    return providerRetryAfterMs > 0 ? 'switch' : 'retry'
  }
  return 'delegate'
}
const same = (a, b) => !!a && !!b && a.provider === b.provider && a.model === b.model
export const excluded = (provider) => /our[-_ ]?free[-_ ]?model/i.test(provider)

// One request at a time per agent. A resend is a new host attempt, not a new task.
export function recovery(ctx, current, isLoop) {
  const active = new Map()
  // Idle ends the attempt budget, not the model selection stored on a live child.
  const switchedRoutes = new WeakMap()
  const lifetime = new AbortController()
  const mayRetry = (s, live) => !live.closed && same(s.p.target, live.target) &&
    (s.p.defaultRoute === live.defaultRoute || same(s.p.defaultRoute, live.defaultRoute)) &&
    s.p.target.reasoning_effort === live.target.reasoning_effort
  ctx.effect(() => () => {
    lifetime.abort()
    active.clear()
  })
  ctx.on('agent/disposed', ({ agent }) => {
    switchedRoutes.delete(agent)
    active.delete(agent.id)
  })
  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'idle') active.delete(agent.id)
  })
  ctx.on('agent/request', async ({ agent, turn, step }, next) => {
    const config = await next()
    if (agent.session.header.origin !== 'subagent') return config
    const prev = active.get(agent.id)
    const p = current()
    // Turning off new delegations is not a request to cancel an ordinary running child.
    if (p.disabled && !excluded(config.provider) && !prev?.attempt && !prev?.backup) {
      active.delete(agent.id)
      return config
    }
    // An inherited route is not consent. A backup is valid only after a real switch.
    const switched = same(config, switchedRoutes.get(agent)) && !same(config, p.target)
    if (switched && (p.closed || !same(config, p.backup))) throw Error('Subagent backup authorization changed')
    if (excluded(config.provider) && !same(config, p.target) && !switched)
      throw Error('Subagent Control: excluded provider')
    // A persisted selection can outlive the plugin instance that selected it.
    // Do not infer authorization from the child's last model after a restart.
    if (!p.disabled && (p.closed || (p.target.provider && !same(config, p.target) && !switched)))
      throw Error('Subagent primary authorization changed')
    if (prev?.turn === turn && prev.step === step) {
      if (prev.attempt > 0 && !prev.backup && !mayRetry(prev, p)) throw Error('Subagent primary authorization changed')
      return config
    }
    active.delete(agent.id)
    if (!switched) switchedRoutes.delete(agent)
    if (!p.closed && (switched || same(config, p.target) || !p.target.provider)) {
      active.set(agent.id, { turn, step, p: { ...p }, attempt: 0, primary: config, backup: switched ? p.backup : undefined })
    }
    return config
  })
  ctx.on(
    'llm/stream',
    (req, next) => {
      const state = active.get(req.sessionId)
      if (!state || !isLoop(req) || req.purpose) return next()
      const { backup, p } = state
      const live = current()
      if (backup && (live.closed || !same(backup, live.backup))) throw Error('Subagent backup authorization changed')
      if (!backup && (!same(req, state.primary) || !mayRetry(state, live))) throw Error('Subagent primary authorization changed')
      if (!backup && excluded(req.provider) && !same(req, live.target))
        throw Error('Subagent Control: excluded provider')
      const switching = backup && !same(req, backup)
      const route = switching
        ? { ...backup, reasoningEffort: undefined, maxTokens: undefined, temperature: undefined, stop: undefined }
        : {}
      // next() owns the generation-bound prepared call. Only a real switch needs
      // a separate call (without the loop marker) for this frozen host step.
      return bounded(
        switching ? (signal) => ctx.llm.stream({ ...req, ...route, signal }) : () => next(),
        req.signal,
        lifetime.signal,
        p.timeout * 1000,
        switching,
        () => { state.unconfirmedClose = true },
      )
    },
    { prepend: true },
  )
  ctx.on(
    'agent/request-finish',
    async ({ agent, reason, signal, turn, step }, next) => {
      const s = active.get(agent.id)
      if (!s || s.turn !== turn || s.step !== step) return next()
      if (signal.aborted || lifetime.signal.aborted || s.unconfirmedClose) return
      if (reason.kind === 'aborted' && reason.failure.code !== 'TIMEOUT') return
      if (reason.kind !== 'error' && reason.kind !== 'aborted') return next()
      const mode = recoveryMode(reason.failure)
      if (mode === 'delegate') return next()
      if (mode === 'stop' || s.backup) return
      const live = current()
      if (!mayRetry(s, live)) return
      if (mode === 'retry' && s.attempt < Math.min(s.p.retries, live.retries)) {
        s.attempt++
        return { kind: 'retry' }
      }
      const backup = s.p.backup
      if (!backup || same(backup, s.primary) || !same(backup, live.backup)) return
      s.backup = backup
      return {
        kind: 'retry',
        beforeResend: async () => {
          signal.throwIfAborted()
          lifetime.signal.throwIfAborted()
          const now = current()
          if (active.get(agent.id) !== s || !mayRetry(s, now) || !same(backup, now.backup)) {
            throw Error('Subagent backup authorization changed')
          }
          agent.model.select(backup)
          switchedRoutes.set(agent, backup)
          ctx.logger.info('Subagent Control: switching to configured backup')
        },
      }
    },
    { prepend: true },
  )
}

export async function* bounded(start, parent, lifetime, ms, switching = false, onUnconfirmedClose) {
  const idle = new AbortController()
  const signal = AbortSignal.any([parent, lifetime, idle.signal])
  signal.throwIfAborted()
  const it = start(signal)[Symbol.asyncIterator]()
  let timer, stop
  let cleanup
  const close = () => cleanup ??= Promise.resolve().then(() => it.return?.()).then(
    result => result?.done === true,
    () => { console.warn('Subagent stream cleanup failed'); return false },
  )
  try {
    while (true) {
      signal.throwIfAborted()
      const stopped = new Promise((resolve) => {
        stop = () => resolve(null)
        signal.addEventListener('abort', stop, { once: true })
      })
      timer = setTimeout(() => idle.abort(), ms)
      const result = await Promise.race([it.next(), stopped])
      signal.removeEventListener('abort', stop)
      clearTimeout(timer)
      parent.throwIfAborted()
      lifetime.throwIfAborted()
      if (idle.signal.aborted) {
        // The prepared request is frozen and carries only the host's signal.
        // If return() never settles, release the caller but never send in parallel.
        if (onUnconfirmedClose) {
          const grace = new Promise(resolve => { timer = setTimeout(() => resolve(false), 250) })
          if (!await Promise.race([close(), grace])) onUnconfirmedClose()
          clearTimeout(timer)
          parent.throwIfAborted()
          lifetime.throwIfAborted()
        }
        yield {
          type: 'finish',
          reason: { kind: 'error', failure: { code: 'TIMEOUT', message: 'Subagent model idle timeout' } },
        }
        return
      }
      if (result.done) return
      // DSH freezes the current step's header. Never attach backup replay state to that source.
      yield switching && result.value.type === 'finish'
        ? { ...result.value, replayState: undefined }
        : result.value
      if (result.value.type === 'finish') return
    }
  } finally {
    clearTimeout(timer)
    idle.abort()
    // A provider may throw synchronously or ignore return() forever. Preserve the request outcome.
    void close()
  }
}
