import { recovery } from './recovery.js'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { policy, denial } from './policy.js'
const host = createRequire(
  process.env.DSH_INSTALL_DIR
    ? join(process.env.DSH_INSTALL_DIR, 'package.json')
    : process.argv[1] || import.meta.url,
)
const z = host('@deepseek-ai/schemastery')
export const Config = z.object({
  enabled: z.boolean().default(true).volatile(),
  auto: z.boolean().default(true).volatile(),
  route: z.string().default('["dsh-opencode-go","deepseek-v4.1-flash"]').volatile(),
  backup: z.string().default('').volatile(),
  confirmedFreeRoutes: z.array(z.string()).default([]).volatile(),
  retries: z.number().default(0).volatile(),
  timeout: z.number().default(30).volatile(),
  codexGrace: z.boolean().default(true).volatile(),
  effort: z.string().default('high').volatile(),
})
export const inject = ['llm', 'systemPrompt', 'tools', 'settings', 'subagentModelSelection']
export function apply(ctx, config) {
  ctx.effect(() => ctx.settings.configure({ auto: false }))
  const current = () => policy(config, ctx.subagentModelSelection)
  recovery(ctx, current, host('@deepseek-ai/dsh-llm').isAgentLoopRequest)
  ctx.systemPrompt.context({
    name: 'dsh-subagent-control',
    interpolate: false,
    order: ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION'),
    text: ({ agent }) => {
      const h = agent?.session?.header
      if (!h || h.origin === 'subagent' || h.delegationDepth || agent.options?.subagentDepth) return ''
      return current().text
    },
  })
  ctx.on('settings/document-updated', () => ctx.emit('system-prompt/change'))
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (!['subagent', 'subagent_fork', 'workflow'].includes(exec.name)) return next()
    const reason = denial(current(), exec.name, exec.arguments)
    return reason ? { kind: 'deny', reason } : next()
  })
}
