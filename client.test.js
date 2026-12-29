import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
async function mount(catalog, directory, hostSettings, settings = {}) {
  let Settings,
    cursor = 0,
    states = [],
    mounted = false
  const cleanup = []
  const writes = []
  const react = {
    createElement: (tag, props, ...children) => ({ tag, props, children }),
    useEffect: (fn) => { if (!mounted) cleanup.push(fn()) },
    useState: (x) => {
      const i = cursor++
      if (!(i in states)) states[i] = typeof x === 'function' ? x() : x
      return [states[i], (v) => (states[i] = v)]
    },
    useSyncExternalStore: (_, f) => f(),
  }
  const primary = { provider: 'p', model: 'one' }
  const form = (id, value) => ({
    snapshot: { value, status: 'ready', revision: 1, writable: true },
    getSnapshot() { return this.snapshot },
    async mutate(ops) {
      writes.push([id, JSON.parse(JSON.stringify(ops))])
      this.snapshot = { ...this.snapshot, revision: this.snapshot.revision + 1,
        value: { ...this.snapshot.value, ...Object.fromEntries(ops.map(op => [op.path[0], op.value])) } }
      return true
    },
  })
  const forms = [
    form('plugin', {
      enabled: true,
      auto: true,
      route: '["p","one"]',
      backup: '',
      effort: '',
      retries: 0,
      timeout: 30,
      ...settings,
    }),
    form('host', hostSettings ?? { enabled: true, allowedModels: [primary] }),
  ]
  const [plugin, native] = forms
  const groups = ['p', 'other', 'our-free-model', 'our-free-model-region'].map((id) => ({
    id,
    models: [{ id: 'one' }],
  }))
  const ctx = {
    effect() {},
    get: (key) => (key === 'modelDirectories' ? directory : undefined),
    locale: { bind: () => (x) => x },
    configForms: { get: () => forms.shift() },
    remote: { models: { catalog: catalog ?? (async () => ({ ok: true, value: { groups } })) } },
    slots: { inject: (_, fn) => fn(), register: (_, s) => (Settings = s) },
  }
  let inject
  const load = ({ factory }) => {
    const plugin = factory(() => react)
    inject = plugin.inject
    plugin.apply(ctx)
  }
  vm.runInNewContext(readFileSync(new URL('./client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load } },
    AbortController, setTimeout, clearTimeout,
  })
  function render() {
    cursor = 0
    const tree = Settings()
    mounted = true
    return tree
  }
  render()
  await new Promise((resolve) => setImmediate(resolve))
  const field = (name) =>
    render()
      .children.flatMap((n) => n?.children ?? [])
      .find((n) => n?.props?.name === name)
  const select = (name, value) => field(name).props.onChange({ target: { value } })
  const submit = (grant, privacy = false) =>
    render().props.onSubmit({
      preventDefault() {},
      currentTarget: { elements: { namedItem: (name) => ({ checked: name === 'grant' ? grant : privacy }) } },
    })
  const button = (key) => render().children.find((n) => n?.tag === 'button' && n.children.includes(key))
  return { render, writes, primary, inject, field, select, submit, button, plugin, native,
    dispose() { for (const fn of cleanup) fn?.() } }
}

test('declares the native model service dependencies', async () => {
  const { inject } = await mount()
  assert.ok(inject.includes('remote') && inject.includes('remote:models'))
})

test('catalog failure keeps settings visible without writing routes', async () => {
  for (const catalog of [
    () => {
      throw Error('offline')
    },
    async () => ({ ok: false }),
  ]) {
    const { render, writes } = await mount(catalog)
    const tree = render()
    assert.equal(tree.tag, 'form')
    assert.match(JSON.stringify(tree), /catalogError/)
    assert.equal(writes.length, 0)
  }
})

test('unavailable primary and incomplete group do not hide GPT', async () => {
  const groups = [{ id: 'offline' }, { id: 'gpt', models: [{ id: 'live' }] }]
  const { render, writes } = await mount(async () => ({ ok: true, value: { groups } }))
  const tree = render()
  assert.match(JSON.stringify(tree), /gpt · live/)
  assert.match(JSON.stringify(tree), /missing/)
  assert.equal(writes.length, 0)
})

test('grants only selected model on consent', async () => {
  const { select, submit, writes, primary } = await mount()
  select('backup', '["other","one"]')
  await submit(false)
  assert.equal(writes.length, 0)
  await submit(true)
  assert.deepEqual(writes[0][1][0].value, [primary, { provider: 'other', model: 'one' }])
  assert.equal(writes[1][1].find((x) => x.path[0] === 'backup').value, '["other","one"]')
})

test('disabled permissions are neither replaced nor reactivated', async () => {
  const old = { provider: 'dormant', model: 'other' }
  for (const settings of [{ allowedModels: [old] }, { allowedModels: [], allowParentModel: false }]) {
    const { field, render, writes, select, submit } = await mount(undefined, undefined, { enabled: false, ...settings })
    select('backup', '["other","one"]')
    assert.match(JSON.stringify(render()), /inactiveGrant/)
    assert.equal(field('grant'), undefined)
    await submit(true)
    assert.equal(writes.length, 0)
  }
})

test('legacy defaults still require explicit consent and preserve manual grants', async () => {
  const old = { provider: 'other', model: 'one' }
  const { field, writes, primary, submit } = await mount(undefined, undefined, {
    enabled: true, allowedModels: [old], defaultModel: { provider: 'p', model: 'one' },
  })
  field('grant').props.onChange({ target: { checked: true } })
  await submit(false)
  assert.equal(writes.length, 0)
  await submit(true)
  assert.deepEqual(writes[0][1][0].value, [old, primary])
})

test('locked default is not copied to the manual list even when granting a same-id backup', async () => {
  for (const allowParentModel of [true, false]) {
    const { field, writes, select, submit } = await mount(undefined, undefined, {
      enabled: true, allowedModels: [], defaultModel: { provider: 'p', model: 'one' }, allowParentModel,
    })
    assert.equal(field('grant'), undefined)
    select('backup', '["other","one"]')
    await submit(false)
    assert.equal(writes.length, 0)
    await submit(true)
    assert.deepEqual(writes[0], ['host', [
      { op: 'set', path: ['allowedModels'], value: [{ provider: 'other', model: 'one' }] },
      { op: 'set', path: ['enabled'], value: true },
    ]])
    assert.equal(writes[1][0], 'plugin')
  }
})

test('privacy-only confirmation works when a chosen model was already allowlisted', async () => {
  const free = { provider: 'our-free-model', model: 'one' }
  const key = JSON.stringify([free.provider, free.model])
  const { field, writes, submit } = await mount(
    undefined,
    undefined,
    {
      enabled: true,
      allowedModels: [free],
    },
    { route: key },
  )
  assert.equal(field('grant'), undefined)
  field('privacy').props.onChange({ target: { checked: true } })
  await submit(false, true)
  assert.equal(writes.length, 1)
  assert.deepEqual(writes[0][1].find((x) => x.path[0] === 'confirmedFreeRoutes').value, [key])
})

test('both pickers follow the live chat catalog and save exact GPT and Loop routes', async () => {
  const gpt = {
    id: 'openai-codex',
    name: 'Codex',
    models: [
      {
        id: 'gpt-6.3-astra',
        name: 'GPT',
        reasoning: { efforts: [{ id: 'persistent', name: 'Persistent' }] },
      },
    ],
  }
  const loop = { id: 'loop', name: 'Loop', models: [{ id: 'deepseek-v4-flash', name: 'Flash' }] }
  let snapshot = { status: 'ready', value: { groups: [gpt] } }
  let requests = 0
  const { field, select, submit, writes, primary } = await mount(
    () => {
      requests++
    },
    {
      catalogState: { getSnapshot: () => snapshot },
      pickerGroups: (groups) => groups.map((g) => ({ ...g, name: `Chat ${g.name}` })),
    },
  )
  assert.equal(requests, 0)
  assert.match(JSON.stringify(field('route')), /Chat Codex · GPT/)
  snapshot = { status: 'ready', value: { groups: [gpt, loop] } }
  for (const name of ['route', 'backup']) {
    assert.match(JSON.stringify(field(name)), /Chat Loop · Flash/)
    assert.match(JSON.stringify(field(name)), /Chat Codex · GPT/)
  }
  select('route', '["openai-codex","gpt-6.3-astra"]')
  assert.doesNotMatch(JSON.stringify(field('backup')), /Chat Codex/)
  assert.match(JSON.stringify(field('effort')), /Persistent/)
  select('effort', 'persistent')
  select('backup', '["loop","deepseek-v4-flash"]')
  await submit(false)
  assert.equal(writes.length, 0)
  await submit(true)
  assert.deepEqual(writes[0][1][0].value, [
    primary,
    { provider: gpt.id, model: gpt.models[0].id },
    { provider: loop.id, model: loop.models[0].id },
  ])
  assert.equal(writes[1][1].find((x) => x.path[0] === 'effort').value, 'persistent')
})

test('stale efforts and catalog errors block writes; retry never submits the form', async () => {
  const model = { id: 'one', reasoning: { efforts: [{ id: 'medium', name: 'Medium' }] } }
  const directory = { status: 'ready', value: { groups: [{ id: 'p', models: [model] }] } }
  let reloads = 0
  const { field, render, select, submit, writes } = await mount(undefined, {
    catalogState: { getSnapshot: () => directory },
    refreshCatalog: () => {
      reloads++
    },
  })
  select('effort', 'medium')
  directory.status = 'error'
  const retry = render().children.find((n) => n?.props?.type === 'button')
  retry.props.onClick()
  assert.equal(reloads, 1)
  await submit(true)
  assert.equal(writes.length, 0)
  directory.status = 'ready'
  model.reasoning.efforts = []
  assert.match(JSON.stringify(field('effort')), /missing/)
  assert.match(JSON.stringify(render()), /missingEffort/)
  await submit(true)
  assert.equal(writes.length, 0)
  select('effort', '')
  await submit(false)
  assert.equal(writes.length, 1)
})

test('free providers are selectable but require separate consent for the exact route', async () => {
  for (const provider of ['our-free-model', 'our-free-model-region']) {
    const { field, select, submit, writes } = await mount()
    const key = JSON.stringify([provider, 'one'])
    assert.ok(field('backup').children.some((x) => x?.props?.value === key))
    select('backup', key)
    assert.ok(field('privacy').props.required)
    await submit(true, false)
    assert.equal(writes.length, 0)
    await submit(true, true)
    assert.deepEqual(writes[1][1].find((x) => x.path[0] === 'confirmedFreeRoutes').value, [key])
  }
})

test('narrow settings constrain long model names without clipping the form', async () => {
  const { render, field } = await mount()
  const css = render().children.find((n) => n?.tag === 'style').children[0]
  assert.match(css, /minmax\(0,\s*1fr\)/)
  assert.match(css, /min-inline-size:\s*0/)
  assert.match(css, /box-sizing:\s*border-box/)
  assert.match(css, /overflow-wrap:\s*anywhere/)
  assert.doesNotMatch(css, /overflow(?:-x)?:\s*(hidden|clip)/)
  assert.equal(field('route').props.title, 'p · one')
})

test('search matches all terms across ids and labels, pins current selections and never submits on Enter', async () => {
  const { field, select, writes } = await mount(undefined, undefined, undefined, { backup: '["other","one"]' })
  select('search', 'REGION one')
  const primary = field('route').children.filter(Boolean).map(x => x.props.value)
  assert.ok(primary.includes('["p","one"]'))
  assert.ok(primary.includes('["our-free-model-region","one"]'))
  assert.ok(!primary.includes('["our-free-model","one"]'))
  assert.equal(field('backup').props.value, '["other","one"]')
  assert.ok(field('backup').children.some(x => x?.props?.value === '["other","one"]'))
  let stopped = 0
  const press = field('search').props.onKeyDown
  for (const nativeEvent of [{}, { isComposing: true }, { keyCode: 229 }]) {
    press({ key: 'Enter', nativeEvent, preventDefault() { stopped++ } })
  }
  assert.equal(stopped, 1)
  assert.deepEqual(writes, [])
})

test('swap resets effort; discard restores both saved routes without writing', async () => {
  const { field, button, writes } = await mount(undefined, undefined, undefined, { backup: '["other","one"]', effort: 'high' })
  const swap = button('swap')
  assert.equal(swap.props.type, 'button')
  swap.props.onClick()
  assert.equal(field('route').props.value, '["other","one"]')
  assert.equal(field('backup').props.value, '["p","one"]')
  assert.equal(field('effort').props.value, '')
  button('discard').props.onClick()
  assert.equal(field('route').props.value, '["p","one"]')
  assert.equal(field('effort').props.value, 'high')
  assert.deepEqual(writes, [])
})

test('preview distinguishes an explicit host default, parent inheritance and prohibited free defaults', async () => {
  const { native, render, select, writes, submit } = await mount(undefined, undefined, undefined, { route: '' })
  assert.match(JSON.stringify(render()), /inherit/)
  native.snapshot.value.defaultModel = { provider: 'host', model: 'real-id' }
  assert.match(JSON.stringify(render()), /host \/ real-id/)
  native.snapshot.value.defaultModel.provider = 'our-free-model'
  select('backup', '["other","one"]')
  assert.match(JSON.stringify(render()), /blockedDefault/)
  await submit(true, true)
  assert.deepEqual(writes, [])
})

test('stale drafts have an explicit reload path; readonly or missing revisions block writes', async () => {
  for (const name of ['plugin', 'native']) {
    const ui = await mount()
    ui.select('backup', '["other","one"]')
    ui[name].snapshot.revision++
    assert.match(JSON.stringify(ui.render()), /conflict/)
    await ui.submit(true)
    ui.button('discard').props.onClick()
    assert.equal(ui.field('backup').props.value, '')
    ui[name].snapshot.writable = false
    ui.select('backup', '["other","one"]')
    await ui.submit(true)
    assert.match(JSON.stringify(ui.render()), /readOnly/)
    ui[name].snapshot.writable = true
    ui[name].snapshot.revision = undefined
    await ui.submit(true)
    assert.deepEqual(ui.writes, [])
  }
})

test('Codex grace is on for older settings, saves independently and leaves the numeric timeout intact', async () => {
  const { field, plugin, writes, submit } = await mount()
  const grace = field('codexGrace')
  assert.equal(grace.props.type, 'checkbox')
  assert.equal(grace.props.checked, true)
  grace.props.onChange({ target: { checked: false } })
  assert.deepEqual(writes, [])
  await submit(false)
  assert.deepEqual(writes.map(([id]) => id), ['plugin'])
  assert.equal(plugin.snapshot.value.codexGrace, false)
  assert.equal(field('codexGrace').props.checked, false)
  assert.equal(plugin.snapshot.value.timeout, 30)
})

test('rejects invalid number edits and coalesces synchronous duplicate submissions', async () => {
  for (const [name, value] of [['retries', 4], ['retries', -1], ['timeout', 4], ['timeout', 301], ['timeout', 5.5]]) {
    const { field, writes, submit, render } = await mount()
    field(name).props.onChange({ target: { value: String(value), valueAsNumber: value } })
    await submit(true)
    assert.deepEqual(writes, [])
    assert.match(JSON.stringify(render()), /invalidNumbers/)
  }
  const { select, render, writes } = await mount()
  select('backup', '["other","one"]')
  const send = render().props.onSubmit
  const event = { preventDefault() {}, currentTarget: { elements: { namedItem: () => ({ checked: true }) } } }
  await Promise.all([send(event), send(event)])
  assert.deepEqual(writes.map(([key]) => key), ['host', 'plugin'])
})

test('a plugin edit during allowlist mutation leaves an explicit partial result and does not overwrite', async () => {
  const { native, plugin, select, render, writes, submit } = await mount()
  native.mutate = async () => { plugin.snapshot.revision++; return true }
  select('backup', '["other","one"]')
  await submit(true)
  assert.deepEqual(writes, [])
  assert.match(JSON.stringify(render()), /partial/)
})

test('unmount or a readonly change prevents the next transaction even in a stale submit callback', async () => {
  for (const mode of ['closed', 'readonly', 'hostReadonly']) {
    const ui = await mount()
    ui.select('backup', '["other","one"]')
    const save = ui.render().props.onSubmit
    const mutate = ui.native.mutate.bind(ui.native)
    ui.native.mutate = async ops => { const ok = await mutate(ops); ui.dispose(); return ok }
    if (mode === 'readonly') ui.plugin.snapshot.writable = false
    if (mode === 'hostReadonly') ui.native.snapshot.writable = false
    await save({ preventDefault() {}, currentTarget: { elements: { namedItem: () => ({ checked: true }) } } })
    assert.deepEqual(ui.writes.map(([id]) => id), mode === 'closed' ? ['host'] : [])
  }
})

test('loading with old groups blocks saving; exact ids distinguish identical catalog labels', async () => {
  const model = { id: 'one', name: 'Shared' }
  const groups = ['p', 'other'].map(id => ({ id, name: 'Label', models: [model] }))
  const snapshot = { status: 'ready', value: { groups } }
  const ui = await mount(undefined, { catalogState: { getSnapshot: () => snapshot } })
  ui.select('backup', '["other","one"]')
  assert.match(ui.field('backup').props.title, /other \/ one/)
  assert.match(JSON.stringify(ui.render()), /p \/ one/)
  const before = ui.render().props.onSubmit
  snapshot.status = 'loading'
  await before({ preventDefault() {}, currentTarget: { elements: { namedItem: () => ({ checked: true }) } } })
  await ui.submit(true)
  assert.equal(ui.field('route').props.disabled, true)
  assert.deepEqual(ui.writes, [])
})

test('a catalog change between writes is rechecked, including effort availability', async () => {
  for (const missing of ['effort', 'model']) {
    const model = { id: 'one', reasoning: { efforts: [{ id: 'high' }] } }
    const groups = ['p', 'other'].map(id => ({ id, models: [model] }))
    const snapshot = { status: 'ready', value: { groups } }
    const ui = await mount(undefined, { catalogState: { getSnapshot: () => snapshot } })
    ui.select('effort', 'high')
    ui.select('backup', '["other","one"]')
    const mutate = ui.native.mutate.bind(ui.native)
    ui.native.mutate = async ops => {
      if (missing === 'model') groups.pop()
      else model.reasoning.efforts = []
      return mutate(ops)
    }
    await ui.submit(true)
    assert.deepEqual(ui.writes.map(([id]) => id), ['host'])
    assert.match(JSON.stringify(ui.render()), /partial/)
  }
})
