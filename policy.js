import { excluded } from './recovery.js'
const proactive = `Keep decisions, acceptance and reporting with the lead. Unless the user wants direct work, proactively delegate independent work: reading two or more files or modules, independent searches, extensive logs, alternatives or independent verification. Announce who does what and estimated time before dispatch. Launch independent tasks together; avoid duplicate work. Give each child the objective, scope, constraints and expected output. Require file:line or other verifiable evidence; verify unsupported claims or mark them unverified. Never delegate around permissions, approvals or safety rules.`

export function policy(config, selection) {
  const enabled = config.enabled.get()
  const routes = routePolicy(config, selection)
  // Closing admission must not hide concurrent revocation from running children.
  return enabled ? routes : { ...routes, closed: true, disabled: true, text: 'Native delegation is disabled. Work directly.' }
}

function routePolicy(config, selection) {
  const key = config.route.get()
  const secondary = config.backup?.get()
  let route, backup, defaultRoute
  if (!key) {
    try {
      const inherited = selection.defaultRoute?.()
      if (inherited) defaultRoute = { provider: inherited.provider, model: inherited.model }
      if (inherited && excluded(inherited.provider)) {
        return { closed: true, text: 'The host default needs explicit subagent model consent. Work directly.' }
      }
    } catch {
      return { closed: true, text: 'Invalid default subagent model. Work directly and check settings.' }
    }
  }
  if (key || secondary) {
    try {
      const available = selection.allowedRoutes() ?? []
      const confirmed = new Set(config.confirmedFreeRoutes?.get() ?? [])
      const pick = (id) =>
        available.find(
          (r) => JSON.stringify([r.provider, r.model]) === id && (!excluded(r.provider) || confirmed.has(id)),
        )
      route = pick(key)
      if (key !== secondary) backup = pick(secondary)
      if (key && !route) {
        if (!backup) return { closed: true, text: 'Preferred subagent model unavailable. Work directly.' }
        route = backup
        backup = undefined
      }
    } catch {
      return {
        closed: true,
        text: 'Invalid host subagent allowlist. Work directly and report the configuration issue.',
      }
    }
  }
  const effort =
    key === JSON.stringify([route?.provider, route?.model]) && /^[a-z0-9_-]{1,32}$/i.test(config.effort.get())
      ? config.effort.get()
      : ''
  const retries = config.retries?.get(),
    timeout = config.timeout?.get()
  const target = route
    ? { provider: route.provider, model: route.model, ...(effort && { reasoning_effort: effort }) }
    : {}
  const routing = route
    ? `Supply ${JSON.stringify(target)}. ${effort === 'high' ? 'For deep investigation max is also allowed.' : ''} Model retries are managed by the plugin. Never replay started work.`
    : 'Omit provider, model and reasoning_effort to use the native host default. Never replay started work.'
  return {
    target,
    defaultRoute,
    backup,
    retries: Number.isInteger(retries) && retries >= 0 && retries <= 3 ? retries : 0,
    timeout: Number.isInteger(timeout) && timeout >= 5 && timeout <= 300 ? timeout : 30,
    codexGrace: config.codexGrace?.get() !== false,
    text: `${config.auto.get() ? proactive : 'Delegate only on explicit user request.'} Use subagent, not subagent_fork or workflow. ${routing}`,
  }
}

export function denial(p, name, args) {
  if (p.closed || name !== 'subagent') return 'Native delegation path disabled. Work directly.'
  if (!args || typeof args !== 'object' || Array.isArray(args)) return 'Invalid delegation arguments.'
  // The native alpha.2 tool treats an empty optional string as omission, not null/false/0.
  const optional = (v) => (v === '' ? undefined : v)
  const provider = optional(args.provider), model = optional(args.model), effort = optional(args.reasoning_effort)
  if (provider === undefined && model === undefined && effort === undefined && !p.target.provider) return
  const t = p.target
  if (
    !t.provider ||
    provider !== t.provider ||
    model !== t.model ||
    (effort !== t.reasoning_effort && !(t.reasoning_effort === 'high' && effort === 'max'))
  )
    return `Use the configured native route: ${JSON.stringify(t)}`
}
