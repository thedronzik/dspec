/**
 * Слайс 3 спеки 017: `/dspec discuss [off]`, строка режима в `/dspec`,
 * переключатель в попапе и маршрут `POST /dspec/api`.
 *
 * Проверяется то, что легко сломать: режим пишется только в `opinions` активной
 * спеки, `/dspec` печатает его строкой, в снимок панели попадают режим и роли,
 * а неверное тело POST отклоняется с кодом 400.
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { apply, parseArgs } from '../../lib/index.js'
import { buildStageMessage } from '../../lib/stage-message.js'
import { ROLE_IDS } from '../../lib/opinions.js'
import { discussLine, opinionsSnapshot } from '../../lib/discuss.js'
import { loadPanel } from './panel-stub.mjs'
import { GOOD_SPEC } from './checks.mjs'

/** Слайсы и задачи проходят проверки: спека готова к `build`. */
const CLEAN_TASKS = '- [ ] **Slice 1: работа и тест [FR-001,FR-002,FR-003]**\n  - [ ] T-001 — тест [Agent: reviewer]\n'

const { panel, tRu, setFetch } = await loadPanel()

/** Хост DSH: команда dspec и маршрут панели; доставленные сообщения — в host.delivered. */
function hostOf(workspace) {
  const host = { delivered: [] }
  apply({
    get: (name) => ({ workingDirectory: { defaultDirectory: workspace } }[name]),
    effect: () => () => {},
    on: () => {},
    inject: (deps, callback) => callback({
      webServer: { register: (value) => { host.route = value; return () => {} } },
      effect: (fn) => fn(),
    }),
    systemPrompt: { section: () => {} },
    commands: { register: (definition) => { host.definition = definition; host.handler = definition.handler } },
  }, {})
  host.agent = (id = 'sess') => ({
    session: { header: { id, cwd: workspace } },
    followup: async (message) => { host.delivered.push(JSON.stringify(message)); return true },
  })
  // Запрос к маршруту панели: метод, тело и ответ одним объектом.
  host.request = async ({ method = 'GET', url = '/dspec/api', body } = {}) => {
    const chunks = []
    const req = { method, url }
    req.on = (name, handler) => {
      if (name === 'data' && body !== undefined) handler(Buffer.from(body))
      if (name === 'end') handler()
      if (name === 'error') { /* ошибок в тесте не шлём */ }
    }
    await host.route.handler(req, {
      writeHead: (status, headers) => chunks.push({ status, headers }),
      end: (text) => chunks.push(JSON.parse(text)),
    })
    return { status: chunks[0].status, headers: chunks[0].headers, ...chunks[1] }
  }
  return host
}

/**
 * Набор тестов: discuss меняет состояние и ответ, строка режима, снимок и POST панели.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({ test, tmp }) {
  /** Запись в state.json спеки: прочитать, изменить, записать (напрямую). */
  const patchState = async (specDir, patch) => {
    const file = path.join(specDir, 'state.json')
    const state = JSON.parse(await readFile(file, 'utf8'))
    await writeFile(file, JSON.stringify({ ...state, ...patch }))
    return state
  }

  /** Рабочий каталог со спекой 001-demo и указателем сессии 'sess'. */
  const makeSpec = async (name, { state = {}, config } = {}) => {
    const dir = path.join(tmp, name)
    const specDir = path.join(dir, 'context', 'spec', '001-demo')
    await mkdir(specDir, { recursive: true })
    await writeFile(path.join(specDir, 'functional-spec.md'), GOOD_SPEC)
    await writeFile(path.join(specDir, 'technical-considerations.md'), '# tech\n')
    await writeFile(path.join(specDir, 'tasks.md'), CLEAN_TASKS)
    // Рабочее состояние живёт в каталоге спеки: стадия и одобрение — там же.
    await writeFile(path.join(specDir, 'state.json'), JSON.stringify({
      stage: 'working',
      approvedAt: '2026-12-05T09:00:00.000Z',
      approvalHash: 'hash-1',
      cr: [{ id: 'CR-001', text: 'правка', at: '2026-12-05T10:00:00.000Z' }],
      ...state,
    }))
    await mkdir(path.join(dir, '.dspec', 'sessions'), { recursive: true })
    await writeFile(path.join(dir, '.dspec', 'sessions', 'sess.json'), JSON.stringify({
      spec: '001-demo',
      session: { id: 'sess', name: 'Обсуждение' },
    }))
    if (config !== undefined) await writeFile(path.join(dir, '.dspec', 'config.json'), JSON.stringify(config))
    return { dir, specDir }
  }

  /** Сообщение плана по действующему режиму: есть ли в нём директива мнений. */
  const planHasDirective = async (opinions) => {
    const message = await buildStageMessage({
      stage: 'plan', specDir: 'context/spec/001-demo', topic: 'Экспорт', opinions, specText: GOOD_SPEC,
    })
    return message.includes('### Мнения')
  }

  await test('T-008/AC-015: discuss включает и выключает режим, остальные поля состояния целы', async () => {
    const { dir, specDir } = await makeSpec('ws-discuss')
    const host = hostOf(dir)
    const agent = host.agent()
    // AC-016: та же функция названа в строке помощи команды (CLI/TUI без панели).
    assert.match(host.definition.input.hint, /discuss \[off\]/)
    assert.deepEqual(parseArgs('discuss'), { command: 'discuss', rest: '' })
    assert.deepEqual(parseArgs('discuss off'), { command: 'discuss', rest: 'off' })

    const on = await host.handler({ rawInput: 'discuss', agent })
    assert.equal(on.kind, 'success', on.text)
    assert.match(on.text, /Обсуждение включено \(001-demo, роли: /)
    assert.deepEqual(JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8')), {
      stage: 'working',
      approvedAt: '2026-12-05T09:00:00.000Z',
      approvalHash: 'hash-1',
      cr: [{ id: 'CR-001', text: 'правка', at: '2026-12-05T10:00:00.000Z' }],
      opinions: true,
    }, 'перезаписаны остальные поля состояния')
    // AC-002/AC-011: следующее сообщение plan несёт директиву мнений.
    assert.equal(await planHasDirective('on'), true)

    // AC-015: discuss off выключает режим текущей спеки, plan идёт без директивы.
    const off = await host.handler({ rawInput: 'discuss off', agent })
    assert.equal(off.kind, 'success', off.text)
    assert.match(off.text, /Обсуждение выключено \(001-demo\)/)
    const saved = JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8'))
    assert.equal(saved.opinions, false)
    assert.equal(saved.stage, 'working', 'стадия не изменилась')
    assert.equal(saved.approvedAt, '2026-12-05T09:00:00.000Z')
    assert.equal(saved.cr.length, 1)
    assert.equal(await planHasDirective('off'), false)

    // Регистр не мешает: `OFF` — тот же выключатель; неизвестный аргумент — отказ.
    assert.equal((await host.handler({ rawInput: 'discuss OFF', agent })).kind, 'success')
    await patchState(specDir, { opinions: true })
    const bad = await host.handler({ rawInput: 'discuss maybe', agent })
    assert.equal(bad.kind, 'error', bad.text)
    assert.match(bad.text, /\/dspec discuss off/)
    assert.equal(JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8')).opinions, true)
  })

  await test('T-008: /dspec discuss без активной спеки — понятная ошибка, ничего не пишет', async () => {
    const dir = path.join(tmp, 'ws-discuss-none')
    await mkdir(dir, { recursive: true })
    const host = hostOf(dir)
    for (const rawInput of ['discuss', 'discuss off']) {
      const out = await host.handler({ rawInput, agent: host.agent('solo') })
      assert.equal(out.kind, 'error', out.text)
      assert.match(out.text, /Нет активной спеки/)
      assert.match(out.text, /\/dspec switch <id>/)
    }
    assert.equal(existsSync(path.join(dir, '.dspec', 'sessions', 'solo.json')), false)
    assert.equal(existsSync(path.join(dir, '.dspec', 'state.json')), false)
  })

  await test('T-009/AC-013: /dspec печатает «обсуждение: вкл (роли: …)» и «выкл»', async () => {
    const { dir, specDir } = await makeSpec('ws-discuss-status')
    const host = hostOf(dir)
    const agent = host.agent()
    const statusLine = async () => {
      const out = await host.handler({ rawInput: '', agent })
      assert.equal(out.kind, 'success', out.text)
      const line = out.text.split('\n').find((item) => item.startsWith('обсуждение: '))
      assert.ok(line !== undefined, 'в /dspec нет строки обсуждения')
      return line
    }
    // Выключено по умолчанию (AC-001): только «выкл».
    assert.equal(await statusLine(), 'обсуждение: выкл')
    // Включено командой: «вкл (роли: …)» — роли из настройки roles.
    await host.handler({ rawInput: 'discuss', agent })
    assert.equal(await statusLine(), `обсуждение: вкл (роли: ${ROLE_IDS.join(', ')})`)
    // Роли из config.roles через pickRoles: явный список ограничивает строку.
    await writeFile(path.join(dir, '.dspec', 'config.json'), JSON.stringify({ roles: 'analyst,qa' }))
    assert.equal(await statusLine(), 'обсуждение: вкл (роли: analyst, qa)')
    // Настройка opinions=on не перебивает состояние спеки: discuss off — «выкл».
    await writeFile(path.join(dir, '.dspec', 'config.json'), JSON.stringify({ roles: 'analyst,qa', opinions: 'on' }))
    assert.equal(await statusLine(), 'обсуждение: вкл (роли: analyst, qa)')
    await host.handler({ rawInput: 'discuss off', agent })
    assert.equal(await statusLine(), 'обсуждение: выкл')
    // auto называется «авто»: директивы на каждом плане оно не обещает.
    await patchState(specDir, { opinions: 'auto' })
    assert.equal(await statusLine(), 'обсуждение: авто (роли: analyst, qa)')
    // Строка режима стоит рядом с настройками, прежняя строка не пропала.
    const text = (await host.handler({ rawInput: '', agent })).text
    assert.match(text, /Настройки: evidence=/)
    assert.ok(text.indexOf('обсуждение: ') < text.indexOf('Настройки: evidence='), 'строка режима ниже настроек')
    // Чистая функция строки — тот же текст без команд.
    assert.equal(discussLine('off'), 'обсуждение: выкл')
    assert.equal(discussLine('on', ['qa']), 'обсуждение: вкл (роли: qa)')
  })

  await test('T-010/AC-016: снимок панели содержит режим и роли, без спеки — выкл', async () => {
    const { dir } = await makeSpec('ws-panel-opinions', { state: { opinions: true }, config: { roles: 'analyst,qa' } })
    const host = hostOf(dir)
    const first = await host.request({ url: '/dspec/api?sessionId=sess' })
    assert.equal(first.status, 200)
    assert.equal(first.payload.spec, '001-demo')
    assert.equal(first.payload.opinions, 'on', 'режим активной спеки в снимке')
    assert.deepEqual(first.payload.roles, ['analyst', 'qa'], 'роли из настройки roles')
    // Строка состояния по-прежнему не несёт статуса артефакта.
    assert.equal('status' in first.payload, false)
    // Переключатель попапа показывает текущее состояние и меняет его кликом.
    const model = panel.popoverModel(first.payload, tRu)
    assert.equal(model.discuss.label, 'обсуждение')
    assert.equal(model.discuss.mode, 'on')
    assert.equal(model.discuss.text, 'вкл · роли: analyst, qa')
    assert.equal(model.discuss.hint, 'в CLI — /dspec discuss')
    assert.equal(model.discuss.pressed, true)
    assert.equal(model.discuss.next, false, 'включённый режим кликом выключается')
    const offModel = panel.popoverModel({ ...panel.normalizePayload(first.payload), opinions: 'off' }, tRu)
    assert.equal(offModel.discuss.text, 'выкл')
    assert.equal(offModel.discuss.next, true)

    // Без активной спеки режим off и ролей нет: переключать нечего.
    const empty = await host.request({ url: '/dspec/api?sessionId=other' })
    assert.equal(empty.payload.spec, '')
    assert.equal(empty.payload.opinions, 'off')
    assert.deepEqual(empty.payload.roles, [])
    assert.deepEqual(opinionsSnapshot({}, { roles: 'analyst,qa', opinions: 'on' }), { opinions: 'off', roles: [] })
  })

  await test('T-010/AC-011: POST { sessionId, opinions } пишет режим и отдаёт снимок', async () => {
    const { dir, specDir } = await makeSpec('ws-panel-post')
    const host = hostOf(dir)
    const before = await host.request({ url: '/dspec/api?sessionId=sess' })
    assert.equal(before.payload.opinions, 'off')

    const on = await host.request({ method: 'POST', body: JSON.stringify({ sessionId: 'sess', opinions: 'on' }) })
    assert.equal(on.status, 200, JSON.stringify(on))
    assert.equal(on.ok, true)
    // Ответ — новый снимок: режим уже включён, ролей — словарь.
    assert.equal(on.payload.opinions, 'on')
    assert.deepEqual(on.payload.roles, ROLE_IDS)
    assert.equal(on.payload.spec, '001-demo')
    // Значение сохранилось для активной спеки, остальные поля целы (AC-011).
    const saved = JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8'))
    assert.equal(saved.opinions, true)
    assert.equal(saved.stage, 'working')
    assert.equal(saved.approvedAt, '2026-12-05T09:00:00.000Z')
    assert.equal(saved.approvalHash, 'hash-1')
    assert.equal(saved.cr.length, 1)
    // Имя сессии в указателе не перезаписано пустым значением.
    const pointer = JSON.parse(await readFile(path.join(dir, '.dspec', 'sessions', 'sess.json'), 'utf8'))
    assert.equal(pointer.session.name, 'Обсуждение')
    // Следующий GET видит то же: снимок читается из файлов, кеша нет.
    const again = await host.request({ url: '/dspec/api?sessionId=sess' })
    assert.equal(again.payload.opinions, 'on')
    // AC-011: следующее сообщение plan — с директивой.
    assert.equal(await planHasDirective('on'), true)

    // Выключение тем же маршрутом: false — тоже режим.
    const off = await host.request({ method: 'POST', body: JSON.stringify({ sessionId: 'sess', opinions: false }) })
    assert.equal(off.status, 200)
    assert.equal(off.payload.opinions, 'off')
    assert.equal(JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8')).opinions, false)
    // Строковое значение — для совместимости с `/dspec discuss off`.
    const stringOff = await host.request({ method: 'POST', body: JSON.stringify({ sessionId: 'sess', opinions: 'off' }) })
    assert.equal(stringOff.status, 200)
    assert.equal(stringOff.payload.opinions, 'off')
  })

  await test('T-010/AC-016: неверные метод и тело POST — 400, состояние не меняется', async () => {
    const { dir, specDir } = await makeSpec('ws-panel-bad')
    const host = hostOf(dir)
    const saved = async () => JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8')).opinions
    // Неверный метод — 405: маршрут принимает только GET и POST.
    const put = await host.request({ method: 'PUT', body: '{}' })
    assert.equal(put.status, 405)
    assert.equal(put.error, 'method-not-allowed')
    // Неверные тела: битый JSON, не объект, лишнее поле, чужая сессия, пустой opinions.
    const bodies = [
      ['', 'invalid-json'],
      ['{', 'invalid-json'],
      ['[1,2]', 'invalid-body'],
      ['null', 'invalid-body'],
      [JSON.stringify({ opinions: 'on', extra: 1 }), 'unknown-field'],
      [JSON.stringify({ sessionId: 42, opinions: 'on' }), 'invalid-sessionId'],
      [JSON.stringify({ opinions: 'maybe' }), 'invalid-opinions'],
      [JSON.stringify({ sessionId: 'sess' }), 'invalid-opinions'],
      [JSON.stringify({ sessionId: 'sess', opinions: 1 }), 'invalid-opinions'],
    ]
    for (const [body, error] of bodies) {
      const answer = await host.request({ method: 'POST', body })
      assert.equal(answer.status, 400, `тело ${JSON.stringify(body)}: ${answer.status}`)
      assert.equal(answer.ok, false)
      assert.equal(answer.error, error, `тело ${JSON.stringify(body)}`)
    }
    // Неверные тела ничего не записали: режим прежний, поля состояния целы.
    assert.equal(await saved(), undefined)
    // Активной спеки в теле нет — 400 и без записи (AC-015: только своя спека).
    const noSpec = await host.request({ method: 'POST', body: JSON.stringify({ sessionId: 'other', opinions: 'on' }) })
    assert.equal(noSpec.status, 400)
    assert.equal(noSpec.error, 'no-active-spec')
    assert.equal(existsSync(path.join(dir, '.dspec', 'sessions', 'other.json')), false)
    // Ошибки тела называют допустимые значения: подсказка, а не «что-то не так».
    const bad = await host.request({ method: 'POST', body: JSON.stringify({ sessionId: 'sess', opinions: 'x' }) })
    assert.deepEqual(bad.allowed, ['on', 'off', 'auto'])
  })

  await test('AC-019: тело POST из панели содержит sessionId и пишет спеку этой сессии', async () => {
    const { dir, specDir } = await makeSpec('ws-panel-body')
    // Вторая сессия со своей спекой: переключатель не должен её видеть.
    const otherSpec = path.join(dir, 'context', 'spec', '002-other')
    await mkdir(otherSpec, { recursive: true })
    await writeFile(path.join(otherSpec, 'state.json'), JSON.stringify({ stage: 'working' }))
    await writeFile(path.join(dir, '.dspec', 'sessions', 'second.json'), JSON.stringify({ spec: '002-other' }))
    // Общий state — ловушка: без id сессии запись ушла бы сюда.
    await writeFile(path.join(dir, '.dspec', 'state.json'), JSON.stringify({ spec: '001-demo' }))
    const host = hostOf(dir)

    // postOpinions клиента: подменяем fetch песочницы, ловим тело запроса.
    const requests = []
    const answer = { ok: true, status: 200, json: async () => ({ ok: true, payload: { spec: '002-other' } }) }
    setFetch(async (url, init) => { requests.push({ url, init }); return answer })
    let payload
    try {
      payload = await panel.postOpinions('second', true)
    } finally {
      // Возвращаем подмену песочницы к исходному отказу.
      setFetch(payload === null ? () => Promise.reject(new Error('сеть в тестах не нужна')) : () => Promise.reject(new Error('нет сети')))
    }
    assert.deepEqual(payload, { spec: '002-other' })
    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, '/dspec/api')
    assert.equal(requests[0].init.method, 'POST')
    const body = JSON.parse(requests[0].init.body)
    // AC-019: поле sessionId непустое и равно id сессии этой панели.
    assert.equal(body.sessionId, 'second')
    assert.equal(body.opinions, true)

    // Тот же путь до сервера: opinions — в state.json спеки сессии.
    const posted = await host.request({ method: 'POST', body: requests[0].init.body })
    assert.equal(posted.status, 200, JSON.stringify(posted))
    assert.equal(posted.payload.spec, '002-other')
    assert.equal(JSON.parse(await readFile(path.join(otherSpec, 'state.json'), 'utf8')).opinions, true)
    // Спека 001 и общий state не тронуты.
    assert.equal(JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8')).opinions, undefined)
    assert.deepEqual(JSON.parse(await readFile(path.join(dir, '.dspec', 'state.json'), 'utf8')), { spec: '001-demo' })
  })
}
