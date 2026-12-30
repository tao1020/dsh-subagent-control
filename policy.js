export function policy(config, selection) {
  const key = config.backup.get()
  if (!key) return
  return selection.allowedRoutes()?.find(r => JSON.stringify([r.provider, r.model]) === key)
}
