window.__ModuleLoader__.load({
  id: 'dsh-subagent-control',
  factory(require) {
    const { createElement: h, useState, useEffect, useSyncExternalStore } = require('react')
    const id = 'dsh-subagent-control'
    const zh = { title: '原生派活控制', defaultModel: '默认模型', backup: '备用模型', none: '不切换', inherit: '跟随主会话',
      hint: '默认模型直接保存到 DSH，供未指定模型的新子任务使用。发生服务或网络故障时，备用模型会收到子任务上下文并接手本次请求一次。',
      inactive: '请先在 DSH 子代理设置中开启模型选择并授权模型。', missing: '模型已不可用，请重新选择。', duplicate: '备用模型不能与默认模型相同。',
      stale: '设置已变化，请放弃修改后重新选择。', partial: '默认模型已保存，备用模型未确认。请重新打开设置核对。', error: '未能确认保存，请重新打开设置核对。',
      loading: '加载中…', unavailable: '设置不可用', readOnly: '设置为只读', save: '保存', saved: '已保存', discard: '放弃修改', saving: '保存中…' }
    const en = { title: 'Subagent Control', defaultModel: 'Default model', backup: 'Backup model', none: 'No fallback', inherit: 'Inherit parent',
      hint: 'The DSH default applies to new tasks without an explicit model. On a service or network failure the backup receives the task context for one attempt.',
      inactive: 'Enable model selection and authorize models in DSH subagent settings.', missing: 'Model unavailable. Select again.', duplicate: 'Choose a different backup.',
      stale: 'Settings changed. Discard changes first.', partial: 'Default saved. Backup unconfirmed. Reopen settings to check.', error: 'Save unconfirmed. Reopen settings to check.',
      loading: 'Loading…', unavailable: 'Settings unavailable', readOnly: 'Read only', save: 'Save', saved: 'Saved', discard: 'Discard changes', saving: 'Saving…' }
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
      .sac-settings :is(select,button) {
        font: inherit; color: inherit; background: var(--dsw-alias-bg-layer-1);
        border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; padding: 8px 10px;
      }
      .sac-settings select { inline-size: 100%; text-overflow: ellipsis; }
      .sac-settings label { min-block-size: 28px; }
      .sac-settings button { justify-self: start; }
      .sac-settings button:enabled { color: var(--dsw-alias-brand-primary); border-color: currentColor; cursor: pointer; }
      .sac-settings :disabled { opacity: .55; }
      .sac-settings :focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 3px; }
    `
    function snapshotArgs(store) {
      return [(notify) => store.subscribe(notify), () => store.getSnapshot()]
    }
    const label = r => `${r.provider} / ${r.model}`
    const ready = s => s.status === 'ready' && Number.isSafeInteger(s.revision)
    function options(settings) {
      const choices = new Map()
      if (!settings.enabled) return choices
      const add = r => {
        if (r?.provider && r.model) choices.set(JSON.stringify([r.provider, r.model]), r)
      }
      for (const route of settings.allowedModels ?? []) add(route)
      if (typeof settings.allowParentModel === 'boolean') add(settings.defaultModel)
      return choices
    }
    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(id, { zh, en }))
        const t = ctx.locale.bind(id)
        const form = ctx.configForms.get(id)
        const native = ctx.configForms.get('subagent-model-selection-settings')
        const sourceArgs = snapshotArgs(form), routeArgs = snapshotArgs(native)
        function Settings() {
          const source = useSyncExternalStore(...sourceArgs), routes = useSyncExternalStore(...routeArgs)
          const [edit, setEdit] = useState(null), [notice, setNotice] = useState('')
          const [busy, setBusy] = useState(false), [gate] = useState(() => ({ saving: false }))
          useEffect(() => {
            const lifetime = new AbortController()
            gate.lifetime = lifetime
            return () => lifetime.abort()
          }, [gate])
          if ([source, routes].some(s => s.status === 'error' || s.status === 'unavailable'))
            return h('p', { role: 'alert' }, t('unavailable'))
          if (!source.value || !routes.value) return h('p', { role: 'status' }, t('loading'))
          const key = r => r?.provider && r.model ? JSON.stringify([r.provider, r.model]) : ''
          const defaults = options(routes.value)
          const value = edit?.value ?? { defaultModel: key(routes.value.defaultModel), backup: source.value.backup || '' }
          const backups = options({ ...routes.value, defaultModel: defaults.get(value.defaultModel) })
          const conflict = edit && (edit.host !== routes.revision || edit.plugin !== source.revision)
          const inactive = !routes.value.enabled || !defaults.size
          const readOnly = !ready(source) || !ready(routes) || !source.writable || !routes.writable
          const locked = busy || inactive || readOnly || !!conflict
          const missing = (value.defaultModel && !defaults.has(value.defaultModel)) || (value.backup && !backups.has(value.backup))
          const warning = inactive ? 'inactive' : readOnly ? 'readOnly' : conflict ? 'stale' :
            value.defaultModel && value.defaultModel === value.backup ? 'duplicate' : edit && missing ? 'missing' : ''
          const changeDefault = key(routes.value.defaultModel) !== value.defaultModel
          const changeBackup = (source.value.backup || '') !== value.backup
          const canSave = edit && !locked && !warning && (changeDefault || changeBackup)
          function picker(name, choices) {
            const selected = value[name]
            return h('label', { className: 'sac-model' }, t(name),
              h('select', { name, disabled: locked, value: selected, onChange: e => {
                setNotice('')
                setEdit({ host: routes.revision, plugin: source.revision, value: { ...value, [name]: e.target.value } })
              } },
              name === 'backup' ? h('option', { value: '' }, t('none')) :
                h('option', { value: '' }, t('inherit')),
              selected && !choices.has(selected) && h('option', { disabled: true, value: selected }, t('missing'), ' ', selected),
              ...Array.from(choices, ([k, r]) => h('option', { key: k, value: k }, label(r)))),
              choices.has(selected) && h('small', null, label(choices.get(selected))))
          }
          async function save(e) {
            e.preventDefault()
            const signal = gate.lifetime?.signal
            if (!canSave || gate.saving || !signal || signal.aborted) return
            const valid = (s, rev) => ready(s) && s.writable && s.revision === rev
            const host = native.getSnapshot()
            if (!valid(host, edit.host) || !valid(form.getSnapshot(), edit.plugin)) return setNotice('stale')
            gate.saving = true
            setBusy(true)
            let savedDefault = false
            const set = (store, k, v, revision) => store.mutate([v === undefined ? { op: 'unset', path: [k] } : { op: 'set', path: [k], value: v }], revision)
            try {
              if (changeDefault && !await set(native, 'defaultModel', defaults.get(value.defaultModel), edit.host)) throw Error('default')
              if (signal.aborted) return
              const after = native.getSnapshot()
              if (!ready(after) || key(after.value.defaultModel) !== value.defaultModel) throw Error('default changed')
              savedDefault = changeDefault
              if (changeBackup && (!valid(form.getSnapshot(), edit.plugin) || !after.writable ||
                  (value.backup && !options(after.value).has(value.backup)) ||
                  !await set(form, 'backup', value.backup, edit.plugin))) throw Error('backup')
              if (signal.aborted) return
              const latest = native.getSnapshot(), result = form.getSnapshot()
              if (!ready(latest) || !ready(result) || key(latest.value.defaultModel) !== value.defaultModel ||
                  (value.backup && !options(latest.value).has(value.backup)) ||
                  (result.value.backup || '') !== value.backup) throw Error('conflict')
              setEdit(null)
              setNotice('saved')
            } catch {
              if (!signal.aborted) setNotice(savedDefault ? 'partial' : 'error')
            } finally {
              gate.saving = false
              if (!signal.aborted) setBusy(false)
            }
          }
          return h('form', { className: 'sac-settings', onSubmit: save, 'aria-labelledby': `${id}-title` },
            h('style', null, styles), h('h2', { id: `${id}-title` }, t('title')),
            picker('defaultModel', defaults), picker('backup', backups), h('p', null, t('hint')),
            !busy && warning && h('p', { role: 'alert' }, t(warning)),
            h('button', { type: 'submit', disabled: !canSave }, t('save')),
            edit && h('button', { type: 'button', disabled: busy, onClick: () => { setEdit(null); setNotice('') } }, t('discard')),
            h('span', { role: 'status' }, busy ? t('saving') : notice && t(notice)))
        }
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register({ name: 'settings.section', id, label: t('title'), order: 22 }, Settings),
        )
      },
    }
  },
})
