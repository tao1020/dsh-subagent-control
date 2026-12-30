import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
async function mount(hostSettings, settings = {}) {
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
    async mutate(ops, revision) {
      assert.equal(revision, this.snapshot.revision)
      writes.push([id, JSON.parse(JSON.stringify(ops))])
      this.snapshot = { ...this.snapshot, revision: this.snapshot.revision + 1,
        value: { ...this.snapshot.value, ...Object.fromEntries(ops.map(op => [op.path[0], op.value])) } }
      return true
    },
  })
  const forms = [
    form('plugin', { backup: '', ...settings }),
    form('host', hostSettings ?? { enabled: true, allowedModels: [primary, { provider: 'other', model: 'one' }], defaultModel: primary }),
  ]
  const [plugin, native] = forms
  const ctx = {
    effect() {},
    locale: { bind: () => (x) => x },
    configForms: { get: () => forms.shift() },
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
  const submit = (privacy = false) =>
    render().props.onSubmit({
      preventDefault() {},
      currentTarget: { elements: { namedItem: () => ({ checked: privacy }) } },
    })
  const button = (key) => render().children.find((n) => n?.tag === 'button' && n.children.includes(key))
  return { render, writes, primary, inject, field, select, submit, button, plugin, native,
    dispose() { for (const fn of cleanup) fn?.() } }
}


const a = '["p","one"]', b = '["other","one"]'
test('only two selectors; swap models without changing grants', async () => {
  const ui = await mount(null, { backup: b })
  assert.equal(ui.render().children.flatMap(n => n?.children ?? []).filter(n => n?.tag === 'select').length, 2)
  assert.equal(ui.field('defaultModel').props.value, a)
  ui.select('defaultModel', b)
  assert.ok(ui.button('save').props.disabled)
  ui.select('backup', a)
  await Promise.all([ui.submit(), ui.submit()])
  assert.deepEqual(ui.writes, [['host', [{ op: 'set', path: ['defaultModel'], value: { provider: 'other', model: 'one' } }]],
    ['plugin', [{ op: 'set', path: ['backup'], value: a }]]])
  assert.match(JSON.stringify(ui.render()), /saved/)
})
test('default alone and clearing backup touch separate settings', async () => {
  const ui = await mount(null, { backup: b })
  ui.select('backup', '')
  await ui.submit()
  ui.select('defaultModel', b)
  await ui.submit()
  assert.deepEqual(ui.writes.map(([k]) => k), ['plugin', 'host'])
})
test('no saving stale, unauthorized, read-only or unmounted changes', async () => {
  for (const mode of ['stale', 'unknown', 'readonly', 'unmount']) {
    const ui = await mount()
    ui.select('backup', mode === 'unknown' ? 'bad' : b)
    if (mode === 'stale') ui.native.snapshot.revision++
    if (mode === 'readonly') ui.plugin.snapshot.writable = false
    if (mode === 'unmount') ui.dispose()
    await ui.submit()
    assert.equal(ui.writes.length, 0)
  }
})
test('partial save explicitly reported', async () => {
  const ui = await mount()
  ui.select('defaultModel', b)
  ui.select('backup', a)
  ui.plugin.mutate = async () => false
  await ui.submit()
  assert.match(JSON.stringify(ui.render()), /partial/)
})

test('inherit can be restored, then backup changed independently', async () => {
  const ui = await mount()
  ui.select('defaultModel', '')
  await ui.submit()
  assert.deepEqual(ui.writes[0], ['host', [{ op: 'unset', path: ['defaultModel'] }]])
  ui.select('backup', b)
  await ui.submit()
  assert.equal(ui.writes[1][0], 'plugin')
})
test('no false stale warning while applying a swap', async () => {
  const ui = await mount()
  ui.select('defaultModel', b)
  ui.select('backup', a)
  const pending = ui.submit()
  assert.doesNotMatch(JSON.stringify(ui.render()), /stale/)
  await pending
  assert.equal(ui.writes.length, 2)
})
