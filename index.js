import { recovery } from './recovery.js'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { policy } from './policy.js'
const host = createRequire(
  process.env.DSH_INSTALL_DIR
    ? join(process.env.DSH_INSTALL_DIR, 'package.json')
    : process.argv[1] || import.meta.url,
)
const z = host('@deepseek-ai/schemastery')
export const Config = z.object({
  backup: z.string().default('').volatile(),
})
export const inject = ['llm', 'settings', 'subagentModelSelection']
export function apply(ctx, config) {
  ctx.effect(() => ctx.settings.configure({ auto: false }))
  const current = () => policy(config, ctx.subagentModelSelection)
  recovery(ctx, current, host('@deepseek-ai/dsh-llm').isAgentLoopRequest)
}
