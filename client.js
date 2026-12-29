window.__ModuleLoader__.load({
  id: 'dsh-subagent-control',
  factory(require) {
    const { createElement: h, useState, useEffect, useSyncExternalStore } = require('react')
    const id = 'dsh-subagent-control'
    const zh = {
      title: '原生派活控制',
      enabled: '允许原生子代理',
      auto: '主动派活',
      route: '首选模型',
      effort: '推理强度',
      host: '跟随 DSH 默认设置',
      save: '保存',
      saving: '正在保存…',
      draft: '有未保存的修改',
      discard: '撤销修改',
      search: '搜索模型',
      searchHint: '供应商、模型名或 ID',
      matches: '匹配数（保留当前选择）：',
      swap: '互换首选和次选',
      preview: '保存后使用：',
      inherit: '继承主会话模型',
      blockedDefault: 'DSH 默认模型需要单独授权。请在首选中明确选择该模型并确认。',
      conflict: '其他窗口已修改设置。请先核对草稿，点“撤销修改”读取最新配置。',
      readOnly: '设置或所需的白名单当前只读，无法保存。',
      invalidNumbers: '重试次数须为 0 至 3 的整数，超时须为 5 至 300 秒的整数。',
      partialCatalog: '部分供应商未能返回模型，已保留当前选择。',
      saved: '已保存',
      error: '未保存，请重新打开设置重试',
      unavailable: '设置服务暂时不可用，请重新打开设置。',
      loading: '正在读取设置…',
      hint: '适用于所有会话。关闭子代理不会中断已有任务。关闭主动派活后，仅在你明确要求时派活。',
      backup: '次选模型',
      none: '不切换',
      retries: '首选重试次数',
      timeout: '无响应超时（秒）',
      codexGrace: 'Codex 无响应时至少等待 180 秒',
      codexHint: 'Codex 排队或推理时可能暂时没有输出。开启后，超过 180 秒的设置仍然有效，其他模型不受影响。',
      catalogError: '加载模型列表失败。',
      retry: '重新加载',
      missing: '模型不可用，请重选',
      missingEffort: '当前模型不再提供这个推理档位，请重新选择推理强度。',
      grant: '同意将以下模型加入 DSH 子代理白名单，允许接收任务上下文：',
      inactiveGrant: '模型选择已停用。请先在 DSH 原生设置中检查并启用已有授权。',
      privacy: '我确认允许以下 Our Free Model 模型接收子任务上下文：',
      partial: '白名单已更新，但插件设置未保存。请重新打开核对。',
      unverified: '写入后配置又发生变化。请重新核对授权和插件设置。',
      info: '超时只计算连续无输出的时间。重试用尽后，次选模型会收到任务上下文，以默认强度尝试一次。',
    }
    const en = {
      title: 'Subagent Control',
      enabled: 'Allow native subagents',
      auto: 'Proactive delegation',
      route: 'Preferred model',
      effort: 'Reasoning effort',
      host: 'DSH default',
      save: 'Save',
      saving: 'Saving…',
      draft: 'Unsaved changes',
      discard: 'Discard changes',
      search: 'Search models',
      searchHint: 'Provider, model name or ID',
      matches: 'Matches (current selection retained): ',
      swap: 'Swap preferred and backup',
      preview: 'After saving: ',
      inherit: 'Inherit the parent model',
      blockedDefault: 'The DSH default needs separate consent. Choose it explicitly as the preferred model and confirm.',
      conflict: 'Settings changed elsewhere. Review your draft, then discard it to load the latest settings.',
      readOnly: 'The settings or required allowlist are read-only. Changes cannot be saved.',
      invalidNumbers: 'Use whole numbers: 0–3 retries and 5–300 seconds for the timeout.',
      partialCatalog: 'Some providers did not return models. Current selections are retained.',
      saved: 'Saved',
      error: 'Not saved. Reopen settings and retry.',
      unavailable: 'Settings unavailable. Reopen settings to retry.',
      loading: 'Loading settings…',
      hint: 'Applies across sessions. Turning off blocks new tasks without cancelling running ones. With proactive mode off, the model is instructed to delegate only on request.',
      backup: 'Backup model',
      none: 'No fallback',
      retries: 'Primary retries',
      timeout: 'Idle timeout (seconds)',
      codexGrace: 'Wait at least 180 seconds for Codex',
      codexHint: 'Codex can be silent while queued or reasoning. Longer timeouts still apply. Other providers are unaffected.',
      catalogError: 'Could not load models.',
      retry: 'Reload models',
      missing: 'Unavailable — select again',
      missingEffort: 'This reasoning level is no longer available. Select another effort.',
      grant: 'Authorize these subagent models to receive task context: ',
      inactiveGrant: 'Model selection is off. Review and enable existing permissions in DSH settings first.',
      privacy: 'I allow these Our Free Model routes to receive subtask context: ',
      partial: 'Allowlist updated but settings not saved. Reopen to verify.',
      unverified: 'Settings changed after the write. Check the allowlist and plugin settings again.',
      info: 'Only inactivity counts. After retries, the backup receives task context and runs once at its default effort.',
    }
    const styles = `
      .sac-settings {
        box-sizing: border-box; inline-size: 100%; max-inline-size: 42rem; min-inline-size: 0;
        container: sac / inline-size; display: grid; grid-template-columns: minmax(0, 1fr);
        gap: 14px; padding-block: 8px 20px; overflow-wrap: anywhere; color: var(--dsw-alias-label-primary);
      }
      .sac-settings :where(*) { box-sizing: border-box; min-inline-size: 0; max-inline-size: 100%; }
      .sac-settings h2 { margin: 0 0 6px; font-size: 1.25rem; }
      .sac-settings p { margin: 0; line-height: 1.55; color: var(--dsw-alias-label-secondary); }
      .sac-settings [role=alert] { color: var(--dsw-alias-state-error-primary); }
      .sac-settings label { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 8px; }
      .sac-settings .sac-model { grid-template-columns: minmax(0, 1fr); }
      @container sac (min-width: 28rem) {
        .sac-settings .sac-model { grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); }
      }
      .sac-settings .sac-consent { grid-template-columns: auto minmax(0, 1fr); align-items: start; line-height: 1.5; }
      .sac-settings :is(select,button,input[type=number],input[type=search]) {
        font: inherit; color: inherit; background: var(--dsw-alias-bg-layer-1);
        border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; padding: 8px 10px;
      }
      .sac-settings :is(select,input[type=search]) { inline-size: 100%; text-overflow: ellipsis; }
      .sac-settings label { min-block-size: 28px; }
      .sac-settings .sac-preview { border-inline-start: 3px solid var(--dsw-alias-brand-primary); padding-inline-start: 12px; }
      .sac-settings input:user-invalid { border-color: var(--dsw-alias-state-error-primary); }
      .sac-settings input[type=number] { inline-size: 7rem; }
      .sac-settings input[type=checkbox] { inline-size: 18px; block-size: 18px; margin: 2px; accent-color: var(--dsw-alias-brand-primary); }
      .sac-settings button { justify-self: start; }
      .sac-settings button:enabled { color: var(--dsw-alias-brand-primary); border-color: currentColor; cursor: pointer; }
      .sac-settings :disabled { opacity: .55; }
      .sac-settings :focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 3px; }
    `
    function snapshotArgs(store) {
      return [(notify) => store.subscribe(notify), () => store.getSnapshot()]
    }
    const freeProvider = (id) => /our[-_ ]?free[-_ ]?model/i.test(id)
    const routeKey = (r) => JSON.stringify([r.provider, r.model])
    // Mirror allowedRoutes() without a parent: a session-only grant cannot authorize a global backup.
    const allows = (settings, key) => settings?.enabled && (
      settings.allowedModels?.some(r => routeKey(r) === key) ||
      (typeof settings.allowParentModel === 'boolean' && settings.defaultModel && routeKey(settings.defaultModel) === key)
    )
    const writable = (snapshot) => snapshot.status === 'ready' && snapshot.writable && Number.isSafeInteger(snapshot.revision)
    const validNumber = (x, min, max) => Number.isInteger(x) && x >= min && x <= max
    function supports(snapshot, selected, draft) {
      const groups = snapshot?.value?.groups
      return snapshot?.status === 'ready' && Array.isArray(groups) && selected.every(key => {
        const [provider, id] = JSON.parse(key)
        return groups.some(g => g?.id === provider && Array.isArray(g.models) && g.models.some(m =>
          m?.id === id && (key !== draft.route || !draft.effort || m.reasoning?.efforts?.some(e => e?.id === draft.effort))))
      })
    }
    function filteredChoices(choices, query) {
      const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
      if (!terms.length) return choices
      return new Map([...choices].filter(([key, label]) => {
        if (!key) return true
        const haystack = `${key} ${label}`.toLowerCase()
        return terms.every(term => haystack.includes(term))
      }))
    }
    return {
      inject: ['slots', 'locale', 'configForms', 'remote', 'remote:models'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(id, { zh, en }))
        const t = ctx.locale.bind(id)
        const form = ctx.configForms.get(id)
        const native = ctx.configForms.get('subagent-model-selection-settings')
        const sourceArgs = snapshotArgs(form)
        const routeArgs = snapshotArgs(native)
        function Settings() {
          // The chat directory may start after this plugin. Resolve it when the panel opens.
          const [directory] = useState(() => ctx.get('modelDirectories'))
          const [catalogArgs] = useState(() =>
            directory?.catalogState ? snapshotArgs(directory.catalogState) : [() => () => {}, () => null],
          )
          const source = useSyncExternalStore(...sourceArgs),
            routes = useSyncExternalStore(...routeArgs),
            catalog = useSyncExternalStore(...catalogArgs)
          const [edit, setEdit] = useState(null),
            [notice, setNotice] = useState(''),
            [busy, setBusy] = useState(false)
          const [fallback, setFallback] = useState(null)
          const [reload, setReload] = useState(0)
          const [query, setQuery] = useState('')
          const [gate] = useState(() => ({ saving: false, reset: 0 }))
          useEffect(() => {
            const lifetime = new AbortController()
            gate.lifetime = lifetime
            return () => lifetime.abort()
          }, [gate])
          useEffect(() => {
            // Older clients may not expose the shared conversation catalog.
            if (directory?.catalogState) {
              if (directory.catalogState.getSnapshot().status === 'idle') void directory.readCatalog?.().catch(() => {})
              return
            }
            let alive = true
            setFallback(null)
            const timer = setTimeout(() => {
              alive = false
              setFallback(false)
            }, 15000)
            Promise.resolve()
              .then(() => ctx.remote.models.catalog())
              .then((r) => {
                if (alive) setFallback(r.ok && Array.isArray(r.value?.groups) ? r.value : false)
              })
              .catch(() => {
                if (alive) setFallback(false)
              })
              .finally(() => clearTimeout(timer))
            return () => {
              alive = false
              clearTimeout(timer)
            }
          }, [reload])
          if ([source, routes].some((x) => x.status === 'error' || x.status === 'unavailable'))
            return h('p', { role: 'alert' }, t('unavailable'))
          if (!source.value || !routes.value) return h('p', { role: 'status' }, t('loading'))
          const value = { codexGrace: true, ...(edit?.value ?? source.value) }
          const catalogValue = catalog ? catalog.value : fallback
          const groups = catalogValue?.groups
          const failed = catalog
            ? catalog.status === 'error' || (catalog.status === 'ready' && !Array.isArray(groups))
            : fallback === false
          const loading = !failed && (catalog ? catalog.status !== 'ready' : !Array.isArray(groups))
          const valid = Array.isArray(groups) ? groups.filter((g) => typeof g?.id === 'string' && g.id && Array.isArray(g.models)) : []
          const partialCatalog = catalogValue?.partial || (Array.isArray(groups) && valid.length < groups.length)
          const choices = new Map([['', t('host')]])
          const efforts = new Map()
          const free = new Set()
          for (const g of directory?.pickerGroups ? directory.pickerGroups(valid) : valid)
            for (const m of g.models) {
              if (typeof m?.id !== 'string' || !m.id) continue
              const key = JSON.stringify([g.id, m.id])
              if (choices.has(key)) continue
              const alias = (g.name && g.name !== g.id) || (m.name && m.name !== m.id)
              choices.set(key, `${g.name || g.id} · ${m.name || m.id}${alias ? ` (${g.id} / ${m.id})` : ''}`)
              if (freeProvider(g.id)) free.add(key)
              efforts.set(
                key,
                Array.isArray(m.reasoning?.efforts) ? m.reasoning.efforts.filter((x) => x?.id) : [],
              )
            }
          const selected = [value.route, value.backup].filter(Boolean)
          const levels = new Map([
            ['', t('host')],
            ...(efforts.get(value.route) ?? []).map((x) => [x.id, x.name || x.id]),
          ])
          const missing = selected.some((k) => !choices.has(k)) || new Set(selected).size !== selected.length
          const missingEffort = value.route && value.effort && !levels.has(value.effort)
          const hostDefault = routes.value.defaultModel
          const blockedDefault = value.enabled && !value.route && hostDefault && freeProvider(hostDefault.provider)
          const preview = value.route ? choices.get(value.route) : hostDefault ? `${hostDefault.provider} / ${hostDefault.model}` : t('inherit')
          const invalidNumbers = value.enabled && (!validNumber(value.retries, 0, 3) || !validNumber(value.timeout, 5, 300))
          const allowed = routes.value.allowedModels ?? []
          const inactiveGrant = value.enabled && selected.length > 0 && !routes.value.enabled &&
            (allowed.length > 0 || routes.value.allowParentModel !== undefined)
          const blocked = value.enabled && (loading || failed || missing || missingEffort || blockedDefault || invalidNumbers || inactiveGrant)
          const need = selected.filter(k => !allows(routes.value, k))
          const grant = value.enabled && !blocked && need.length > 0
          const confirmed = source.value.confirmedFreeRoutes ?? []
          const freeRoutes = selected.filter((k) => free.has(k))
          const privacy = value.enabled && !blocked && freeRoutes.some((k) => !confirmed.includes(k))
          const matches = filteredChoices(choices, query)
          const preferred = new Map(matches), backups = new Map(matches)
          if (choices.has(value.route)) preferred.set(value.route, choices.get(value.route))
          if (choices.has(value.backup)) backups.set(value.backup, choices.get(value.backup))
          if (value.route) backups.delete(value.route)
          backups.set('', t('none'))
          const conflict = edit && (edit.revision !== source.revision || edit.nativeRevision !== routes.revision)
          const readOnly = !writable(source) || (grant && !writable(routes))
          const locked = busy || !writable(source)
          const canSave = edit && !busy && !blocked && !readOnly && !conflict
          const catalogReady = () => !value.enabled || !catalog || supports(directory.catalogState.getSnapshot(), selected, value)
          const authorized = () => {
            const actual = native.getSnapshot()
            return !value.enabled || !selected.length || (actual.status === 'ready' && selected.every(k => allows(actual.value, k)))
          }
          function discard() {
            if (gate.saving) return
            gate.reset++
            setEdit(null)
            setNotice('')
          }
          function markEdited(draft) {
            setNotice('')
            setEdit({
              revision: edit?.revision ?? source.revision,
              nativeRevision: edit?.nativeRevision ?? routes.revision,
              value: draft,
            })
          }
          function change(k, v) {
            const draft = { ...value, [k]: v }
            if (k === 'route') {
              draft.effort = ''
              if (draft.backup === v) draft.backup = ''
            }
            markEdited(draft)
          }
          async function save(e) {
            e.preventDefault()
            const signal = gate.lifetime?.signal
            if (!signal || signal.aborted || gate.saving || !canSave || !catalogReady()) return
            if (privacy && !e.currentTarget.elements.namedItem('privacy')?.checked) return
            if (grant && (!routes.writable || !e.currentTarget.elements.namedItem('grant')?.checked)) return
            gate.saving = true
            setBusy(true)
            setNotice('')
            let updated = false, written = false
            try {
              const pluginSnapshot = form.getSnapshot(), hostSnapshot = native.getSnapshot()
              if (!writable(pluginSnapshot) || (grant && !writable(hostSnapshot)) ||
                  edit.revision !== pluginSnapshot.revision || edit.nativeRevision !== hostSnapshot.revision)
                throw Error('stale')
              if (grant) {
                const list = [...allowed]
                for (const k of need) {
                  const [provider, model] = JSON.parse(k)
                  if (!list.some((r) => r.provider === provider && r.model === model))
                    list.push({ provider, model })
                }
                if (
                  !(await native.mutate(
                    [
                      { op: 'set', path: ['allowedModels'], value: list },
                      { op: 'set', path: ['enabled'], value: true },
                    ],
                    routes.revision,
                  ))
                )
                  throw Error('authorization')
                updated = true
                if (signal.aborted) return
                // The two namespaces are separate transactions; never report a partial grant as saved.
                if (catalog && directory.catalogState.getSnapshot().status === 'loading' && directory.readCatalog) {
                  let timer, stop
                  try {
                    await Promise.race([directory.readCatalog(), new Promise((_, reject) => {
                      stop = () => reject(signal.reason)
                      signal.addEventListener('abort', stop, { once: true })
                      timer = setTimeout(() => reject(Error('catalog timeout')), 15000)
                    })])
                  } finally {
                    clearTimeout(timer)
                    signal.removeEventListener('abort', stop)
                  }
                }
              }
              if (signal.aborted) return
              if (!authorized() || !catalogReady()) throw Error('authorization changed')
              const latest = form.getSnapshot()
              if (!writable(latest) || latest.revision !== edit.revision) throw Error('stale')
              const fields = value.enabled
                ? ['enabled', 'auto', 'route', 'backup', 'effort', 'retries', 'timeout', 'codexGrace']
                : ['enabled']
              const ops = fields.map((k) => ({ op: 'set', path: [k], value: value[k] }))
              if (value.enabled && (freeRoutes.length || confirmed.length))
                ops.push({ op: 'set', path: ['confirmedFreeRoutes'], value: freeRoutes })
              if (!(await form.mutate(ops, edit.revision))) throw Error('refused')
              if (signal.aborted) return
              written = true
              const landed = form.getSnapshot().value
              if (!authorized() || !ops.every(op => JSON.stringify(landed?.[op.path[0]]) === JSON.stringify(op.value))) throw Error('changed')
              setEdit(null)
              setNotice('saved')
            } catch {
              if (!signal.aborted) setNotice(written ? 'unverified' : updated ? 'partial' : 'error')
            } finally {
              gate.saving = false
              if (!signal.aborted) setBusy(false)
            }
          }
          const toggle = (k) =>
            h(
              'label',
              null,
              t(k),
              h('input', {
                type: 'checkbox',
                name: k,
                'aria-describedby': k === 'codexGrace' ? `${id}-codex-hint` : undefined,
                checked: !!value[k],
                disabled: locked || (k !== 'enabled' && !value.enabled),
                onChange: (e) => change(k, e.target.checked),
              }),
            )
          const select = (k, options, disabled) =>
            h(
              'label',
              { className: 'sac-model' },
              t(k),
              h(
                'select',
                {
                  name: k,
                  value: value[k],
                  title: options.get(value[k]) ?? value[k],
                  disabled: locked || !value.enabled || loading || failed || disabled,
                  onChange: (e) => change(k, e.target.value),
                },
                value[k] &&
                  !options.has(value[k]) &&
                  h('option', { value: value[k], disabled: true }, t('missing')),
                ...Array.from(options, ([key, label]) => h('option', { key, value: key }, label)),
              ),
            )
          const numeric = (k, min, max) =>
            h(
              'label',
              null,
              t(k),
              h('input', {
                type: 'number',
                name: k,
                min,
                max,
                step: 1,
                required: true,
                value: value[k],
                disabled: locked || !value.enabled,
                onChange: (e) => change(k, e.target.value === '' ? '' : e.target.valueAsNumber),
              }),
            )
          const consent = (name, keys, label = name) =>
            h(
              'label',
              { className: 'sac-consent', key: gate.reset + label + JSON.stringify(keys) },
              h('input', {
                type: 'checkbox',
                name,
                required: true,
                disabled: busy || readOnly,
                onChange: () => markEdited(value),
              }),
              h('span', null, t(label) + keys.map((k) => choices.get(k)).join(', ')),
            )
          return h(
            'form',
            { className: 'sac-settings', onSubmit: save },
            h('style', null, styles),
            h('h2', null, t('title')),
            toggle('enabled'),
            toggle('auto'),
            h('p', null, t('hint')),
            readOnly && h('p', { role: 'alert' }, t('readOnly')),
            !busy && conflict && h('p', { role: 'alert' }, t('conflict')),
            loading && h('p', { role: 'status' }, t('loading')),
            failed && h('p', { role: 'alert' }, t('catalogError')),
            !failed && partialCatalog && h('p', { role: 'status' }, t('partialCatalog')),
            (failed || partialCatalog) &&
              h(
                'button',
                {
                  type: 'button',
                  onClick: () => (catalog ? directory.refreshCatalog() : setReload(reload + 1)),
                },
                t('retry'),
              ),
            h('label', { className: 'sac-model' }, t('search'), h('input', {
              name: 'search', type: 'search', value: query, placeholder: t('searchHint'), maxLength: 160,
              onChange: (e) => setQuery(e.target.value),
              onKeyDown: (e) => {
                if (e.key === 'Enter' && !e.nativeEvent?.isComposing && e.nativeEvent?.keyCode !== 229) e.preventDefault()
              },
            })),
            query.trim() && h('p', { role: 'status' }, t('matches'), matches.size - 1),
            select('route', preferred, false),
            select('effort', levels, !value.route),
            !failed && !loading && !missing && missingEffort && h('p', { role: 'alert' }, t('missingEffort')),
            select('backup', backups),
            value.route && value.backup && h('button', {
              type: 'button', disabled: locked || !value.enabled || missing || loading || failed,
              onClick: () => markEdited({ ...value, route: value.backup, backup: value.route, effort: '' }),
            }, t('swap')),
            blockedDefault && h('p', { role: 'alert' }, t('blockedDefault')),
            value.enabled && !blockedDefault && !missing && !failed && !loading &&
              h('p', { className: 'sac-preview' }, t('preview'), preview, value.backup && ` → ${choices.get(value.backup)}`),
            numeric('retries', 0, 3),
            numeric('timeout', 5, 300),
            invalidNumbers && h('p', { role: 'alert' }, t('invalidNumbers')),
            h('p', { id: `${id}-codex-hint` }, t('codexHint')),
            toggle('codexGrace'),
            h('p', null, t('info')),
            !failed && !loading && missing && h('p', { role: 'alert' }, t('missing')),
            inactiveGrant && h('p', { role: 'alert' }, t('inactiveGrant')),
            grant && consent('grant', need, 'grant'),
            privacy && consent('privacy', freeRoutes),
            h(
              'button',
              { type: 'submit', disabled: !canSave },
              t('save'),
            ),
            edit && h('button', { type: 'button', disabled: busy, onClick: discard }, t('discard')),
            h('span', { role: 'status' }, busy ? t('saving') : notice ? t(notice) : edit && t('draft')),
          )
        }
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register({ name: 'settings.section', id, label: t('title'), order: 22 }, Settings),
        )
      },
    }
  },
})
