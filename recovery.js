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

async function creationRoute(session) {
  const { inheritedEventCount: start, firstLifecycleSeq: end } = session
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end) return
  // rc.1 forks cut before the active step. At most a marker, forked turn
  // closer and two inbox clears precede the optional preset and creation pair.
  const fork = session.header.isSeeded
  if (!fork && start !== 0) return
  const events = await session.readEvents?.(start, Math.min(end, start + (fork ? 7 : 3))) ?? []
  let i = 0
  if (fork) {
    if (events[i]?.type !== 'session/end-seed' || events[i].data?.inherited !== true) return
    i++
    if (events[i]?.type === 'turn/end' && events[i].data?.reason?.kind === 'forked') i++
    for (const target of ['next-step', 'next-turn']) {
      const e = events[i]
      if (e?.type === 'agent/inbox/spliced' && e.data?.target === target && e.data.start === 0 && e.data.inserted?.length === 0) i++
    }
  }
  if (events[i]?.type === 'agent-preset/selected') i++
  const descriptor = events[i]?.type === 'subagent/descriptor' && events[i].data
  if (descriptor?.version !== 3 || descriptor.mode !== 'continuable' ||
    typeof descriptor.provider !== 'string' || typeof descriptor.label !== 'string') return
  // Historical descriptors can carry their own route. Never fill a partial
  // historical route from a later selection, or search beyond the adjacent event.
  const { agentProvider, agentModel } = descriptor
  const selection = events[i + 1]
  const route = agentProvider !== undefined || agentModel !== undefined
    ? { provider: agentProvider, model: agentModel }
    : selection?.type === 'model/selection' && selection.data
  if (typeof route?.provider === 'string' && route.provider && typeof route.model === 'string' && route.model) return route
}

// One request at a time per agent. A resend is a new host attempt, not a new task.
export function recovery(ctx, current, isLoop) {
  const active = new Map()
  // Idle ends the attempt budget, not the model selection stored on a live child.
  const switchedRoutes = new WeakMap()
  const lifetime = new AbortController()
  const initialRoutes = new WeakMap()
  const unchanged = (s, live) => same(s.p.target, live.target) &&
    (s.p.defaultRoute === live.defaultRoute || same(s.p.defaultRoute, live.defaultRoute)) &&
    s.p.target.reasoning_effort === live.target.reasoning_effort
  const mayRetry = (s, live) => !s.p.closed && !live.closed && unchanged(s, live)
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
    const { session } = agent
    const cut = session.inheritedEventCount
    const restored = !Number.isSafeInteger(cut) || cut < 0 || session.firstLifecycleSeq !== cut ||
      (cut > 0 && !session.header.isSeeded)
    if (restored && !current().target?.provider && !initialRoutes.has(session)) {
      initialRoutes.set(session, await creationRoute(session))
    }
    const prev = active.get(agent.id)
    const p = current()
    const sameStep = prev?.turn === turn && prev.step === step
    // Admission can close without revoking an ordinary child's established route.
    const continuing = p.disabled && p.target && !excluded(config.provider) && !sameStep
    const switched = same(config, switchedRoutes.get(agent)) && !same(config, p.target)
    if (switched && ((p.closed && !continuing) || !same(config, p.backup))) throw Error('Subagent backup authorization changed')
    if (excluded(config.provider) && !same(config, p.target) && !switched)
      throw Error('Subagent Control: excluded provider')
    // A persisted selection can outlive the plugin instance that selected it.
    // Do not infer authorization from the child's last model after a restart.
    const expected = p.target?.provider ? p.target : initialRoutes.get(session)
    if ((p.closed && !continuing) || (!switched && (p.target.provider || restored) && !same(config, expected)))
      throw Error('Subagent primary authorization changed')
    if (sameStep) {
      if (prev.attempt > 0 && !prev.backup && !mayRetry(prev, p)) throw Error('Subagent primary authorization changed')
      return config
    }
    if (!switched) switchedRoutes.delete(agent)
    active.set(agent.id, { turn, step, p: { ...p }, attempt: 0, primary: config, backup: switched ? p.backup : undefined })
    return config
  })
  ctx.on(
    'llm/stream',
    (req, next) => {
      const state = active.get(req.sessionId)
      if (!state || !isLoop(req) || req.purpose) return next()
      const { backup, p } = state
      const live = current()
      const continuing = live.disabled && !state.attempt && !excluded(req.provider) && same(req, state.primary)
      if (backup && (!same(backup, live.backup) || (live.closed && !(continuing && p.disabled && same(req, backup)))))
        throw Error('Subagent backup authorization changed')
      if (!backup && (!same(req, state.primary) || !unchanged(state, live) || (live.closed && !continuing)))
        throw Error('Subagent primary authorization changed')
      if (!backup && excluded(req.provider) && !same(req, live.target))
        throw Error('Subagent Control: excluded provider')
      const switching = backup && !same(req, backup)
      const route = switching
        ? { ...backup, reasoningEffort: undefined, maxTokens: undefined, temperature: undefined, stop: undefined }
        : {}
      // Codex may queue or reason silently. Transport heartbeats are not DSH chunks.
      // On a switch the frozen request still names the original provider.
      const codex = (backup ?? req).provider === 'openai-codex'
      const idleSeconds = codex && p.codexGrace !== false ? Math.max(p.timeout, 180) : p.timeout
      // next() owns the generation-bound prepared call. Only a real switch needs
      // a separate call (without the loop marker) for this frozen host step.
      return bounded(
        switching ? (signal) => ctx.llm.stream({ ...req, ...route, signal }) : () => next(),
        req.signal,
        lifetime.signal,
        idleSeconds * 1000,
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
  let received = false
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
        const phase = received ? 'between chunks' : 'before first chunk'
        let message = `Subagent model idle timeout (${ms / 1000}s ${phase})`
        if (onUnconfirmedClose) {
          const grace = new Promise(resolve => { timer = setTimeout(() => resolve(false), 250) })
          if (!await Promise.race([close(), grace])) {
            onUnconfirmedClose()
            message += '; stream closure unconfirmed, retry suppressed'
          }
          clearTimeout(timer)
          parent.throwIfAborted()
          lifetime.throwIfAborted()
        }
        yield {
          type: 'finish',
          reason: { kind: 'error', failure: { code: 'TIMEOUT', message } },
        }
        return
      }
      if (result.done) return
      received = true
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
