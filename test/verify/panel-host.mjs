/**
 * status-ui и маршрут панели в пакете.
 * statusPayload, цитата, объявления пакета и отдача снимка по /dspec/api.
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { apply, buildStageMessage, orderSpecs } from '../../lib/index.js'
import { formatSpecQuote, progressText, specStatusOf, statusPayload, UNKNOWN_STATUS } from '../../lib/status-ui.js'
import { writeSpecState } from '../../lib/state.js'
import { GOOD_SPEC } from './checks.mjs'

/** Подделка DSH: ловит маршрут панели и отдаёт снимок по GET. */
function hostOf(workspace, get = (name) => (name === 'workingDirectory' ? { defaultDirectory: workspace } : undefined)) {
  const host = {}
  apply({
    get,
    effect: () => () => {},
    on: () => {},
    inject: (deps, callback) => callback({ webServer: { register: (value) => { host.route = value; return () => {} } }, effect: (fn) => fn() }),
    systemPrompt: { section: () => {} },
    commands: { register: () => {} },
  }, {})
  host.request = async (url = '/dspec/api') => {
    const chunks = []
    await host.route.handler({ method: 'GET', url }, {
      writeHead: (status, headers) => chunks.push({ status, headers }),
      end: (body) => chunks.push(JSON.parse(body)),
    })
    return { status: chunks[0].status, headers: chunks[0].headers, body: chunks[1], payload: chunks[1]?.payload }
  }
  return host
}

/**
 * Набор тестов: statusPayload, цитата, объявления пакета и отдача снимка по /dspec/api.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({ test }) {
  await test('status-ui: панель и маршрут объявлены в пакете', async () => {
    const root = new URL('../../', import.meta.url)
    const manifest = JSON.parse(await readFile(new URL('package.json', root), 'utf8'))
    assert.equal(manifest.exports['./client'], './client.js')
    assert.ok(manifest.files.includes('client.js'))
    assert.equal(manifest.dsh.client.platform, 'web')
    assert.deepEqual(manifest.dsh.client.inject, ['@deepseek-ai/dsh-client-ui-conversation'])

    const client = await readFile(new URL('client.js', root), 'utf8')
    assert.match(client, /__ModuleLoader__\.load\(\{/)
    assert.match(client, /id: '@thedronzik\/dspec'/)
    assert.match(client, /conversation\.input\.left/)
    assert.match(client, /id: 'dspec-status'/)
    assert.match(client, /\/dspec\/api/)
    // Действия идут через композер, id сессии в панель не попадает.
    assert.match(client, /inputActions\.setDraft/)
    assert.match(client, /inputActions\.submit/)
    assert.ok(!/session\.id|payload\.id\b/.test(client), 'в панели нет id сессии')

    const host = await readFile(new URL('lib/index.js', root), 'utf8')
    assert.match(host, /ctx\.inject\(\['webServer'\]/)
    // Маршрут панели после рефакторинга живёт в lib/panel.js, не в lib/index.js.
    const panel = await readFile(new URL('lib/panel.js', root), 'utf8')
    assert.match(panel, /path: '\/dspec\/api'/)
  })

  await test('status-ui: маршрут отдаёт payload из файлов и журнала', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'dspec-panel-'))
    const specDir = path.join(workspace, 'context', 'spec', '006-demo')
    await mkdir(path.join(workspace, '.dspec', 'sessions'), { recursive: true })
    await mkdir(specDir, { recursive: true })
    await writeFile(path.join(specDir, 'functional-spec.md'), [
      '# Functional Specification: Демо',
      '',
      '- **Topic:** Демо-панель',
      '- **Status:** Draft',
      '',
      '- [ ] AC-001 — тест',
    ].join('\n'), 'utf8')
    await writeFile(path.join(specDir, 'tasks.md'), '- [ ] **Slice 1: работа [FR-001]**\n  - [ ] T-001 — работа\n', 'utf8')
    await writeFile(path.join(workspace, '.dspec', 'sessions', 'abc.json'),
      JSON.stringify({ spec: '006-demo', stage: 'working' }), 'utf8')
    // Рабочее состояние спеки живёт в её каталоге: список спек читает его оттуда,
    // поэтому стадия списка и шапки — одна (AC-003).
    await writeSpecState(specDir, { stage: 'working', approvedAt: '2026-12-06T09:00:00.000Z' })

    // DSH отдаёт события методом snapshotEvents: поля events у Session нет.
    const agent = {
      session: {
        header: { id: 'abc', cwd: workspace },
        snapshotEvents: () => [
          { type: 'session/title', data: { title: 'сессия панели' } },
          { type: 'command/run', data: { name: 'dspec', args: ' build --dry-run' } },
        ],
      },
    }
    const registry = { get: (id) => (id === 'abc' ? agent : undefined) }
    const host = hostOf(workspace, (name) => ({ agents: registry, workingDirectory: { defaultDirectory: workspace } }[name]))
    assert.equal(host.route.path, '/dspec/api')
    assert.equal(host.route.kind, 'exact')
    const request = async (url) => (await host.request(url)).body

    const first = await request('/dspec/api?sessionId=abc')
    assert.equal(first.ok, true)
    const payload = first.payload
    assert.equal(payload.spec, '006-demo')
    assert.equal(payload.topic, 'Демо-панель')
    // AC-003: поля статуса в снимке нет — даже документный `Status: Draft`.
    assert.equal('status' in payload, false, 'в снимке нет поля статуса')
    // FR-001, AC-001: спека показывает стадию working (одобренная работа),
    // стадия списка спек совпадает со снимком (AC-003).
    // Задачи в tasks.md не отмечены выполненными — стадия остаётся working.
    assert.equal(payload.stage, 'working')
    assert.equal('scenario' in payload, false, 'в снимке нет слоя статуса')
    assert.equal(payload.specs[0].stage, 'working')
    assert.equal('status' in payload.specs[0], false, 'в списке спек нет поля статуса')
    assert.equal('scenario' in payload.specs[0], false, 'в списке спек нет слоя статуса')
    assert.equal(payload.sessionName, 'сессия панели')
    assert.equal(payload.lastCommand, '/dspec build --dry-run')
    assert.equal(payload.next, '/dspec build')
    assert.equal(payload.progress.slicesTotal, 1)
    assert.equal(payload.report, '')
    // Г1 одобрен вместе со стадией: дата берётся из approvedAt спеки.
    assert.equal(payload.gates.gate1, 'approved')
    assert.equal(payload.gates.gate1At, '2026-12-06')
    assert.equal(payload.gates.gate2, 'pending')

    // AC-002: state.json этой спеки задаёт и снимок, и список, и статус.
    // review: закрытые задачи + полный план (техспека и задачи) — AC-009, спека 021.
    await writeFile(path.join(specDir, 'technical-considerations.md'), '# tech\n', 'utf8')
    await writeFile(path.join(specDir, 'tasks.md'), '- [x] **Slice 1: работа [FR-001]**\n  - [x] T-001 — работа\n', 'utf8')
    await writeFile(path.join(specDir, 'verification-report.md'), '# Отчёт проверки\n\n| FR | AC | Проверка | Доказательство | Статус |\n|---|---|---|---|---|\n| FR-001 | AC-001 | тест | `node test` → OK | PASS |\n', 'utf8')
    // Стадия — рабочее поле каталога спеки, а не указателя сессии.
    await writeSpecState(specDir, { stage: 'working', approvedAt: '2026-12-06T09:00:00.000Z' })
    const review = await request('/dspec/api?sessionId=abc')
    // AC-003: та же стадия — то же значение в шапке панели и в списке спек.
    assert.equal(review.payload.stage, 'review')
    assert.equal(review.payload.specs[0].stage, review.payload.stage)

    // AC-010: снимок читается на каждый запрос — приёмка видна без перезапуска.
    await writeFile(path.join(specDir, 'functional-spec.md'),
      '# Functional Specification: Демо\n\n- **Status:** Completed\n', 'utf8')
    const second = await request('/dspec/api?sessionId=abc')
    // AC-003: документный `Status: Completed` в снимок не попадает — только stage.
    assert.equal('status' in second.payload, false, 'снимок снова отдаёт Status артефакта')
    // Закрытая спека закрыта и для гейтов: Г1 не остаётся «не одобрен» без approvedAt,
    // Г2 не ждёт отчёт — иначе панель показывает «Г2 готов, Г1 нет» и жёлтый.
    assert.equal(second.payload.stage, 'done')
    assert.equal(second.payload.gates.gate1, 'approved')
    assert.equal(second.payload.gates.gate1At, '2026-12-06')
    assert.equal(second.payload.gates.gate2, 'ready')
    // Отчёт проверки не отменяет готовность закрытой спеки.
    await writeFile(path.join(specDir, 'verification-report.md'), '# Отчёт\n', 'utf8')
    const withReport = await request('/dspec/api?sessionId=abc')
    assert.equal(withReport.payload.gates.gate2, 'ready')

    // Нет активной спеки: панель говорит об этом, а не падает.
    await rm(path.join(workspace, '.dspec', 'sessions', 'abc.json'))
    const third = await request('/dspec/api?sessionId=other')
    assert.equal(third.ok, true)
    assert.equal(third.payload.spec, '')
    assert.equal(third.payload.warnings[0], 'нет активной спеки')

    await rm(workspace, { recursive: true, force: true })
  })

  await test('status-ui: стадия, цитата и payload без слоя статуса', async () => {
    assert.equal(specStatusOf('- **Status:** Draft\n'), 'Draft')
    assert.equal(specStatusOf('- **Status:** Completed\n'), 'Completed')
    assert.equal(specStatusOf(''), UNKNOWN_STATUS)
    assert.equal(specStatusOf('# без строки статуса'), UNKNOWN_STATUS)

    assert.equal(progressText({ slicesDone: 1, slicesTotal: 3, tasksDone: 2, tasksTotal: 7 }), 'слайсы 1/3 · задачи 2/7')
    assert.equal(progressText({}), '')

    // FR-001, AC-002, AC-003: в снимке одна стадия — одно из пяти значений,
    // полей статуса нет вовсе (даже если их передали в статус-пейлоад).
    for (const stage of ['draft', 'ready', 'working', 'review', 'done']) {
      const snapshot = statusPayload({ spec: '015-x', stage, status: 'Draft' })
      assert.equal(snapshot.stage, stage)
      assert.equal('scenario' in snapshot, false, `scenario на стадии ${stage}`)
      assert.equal('status' in snapshot, false, `status на стадии ${stage}`)
      assert.equal(snapshot.status, undefined)
      for (const key of ['ok', 'spec', 'topic', 'stage', 'next', 'checks', 'progress', 'gates', 'project', 'sessionName', 'source', 'lastCommand', 'report', 'reportStatuses', 'warnings']) {
        assert.ok(key in snapshot, `statusPayload: нет ключа ${key}`)
      }
    }
    // Набор ключей ровно такой: лишний словарь статусов в контракт не вернулся.
    assert.deepEqual(Object.keys(statusPayload({})), [
      'ok', 'spec', 'topic', 'stage', 'next', 'checks', 'progress', 'gates',
      'project', 'sessionName', 'source', 'lastCommand', 'report', 'reportStatuses', 'warnings',
    ])
    // Старые значения приводятся к пяти стадиям, неизвестное — draft.
    assert.equal(statusPayload({ stage: 'approved' }).stage, 'working')
    assert.equal(statusPayload({ stage: 'completed' }).stage, 'done')
    assert.equal(statusPayload({ stage: 'нет-такой' }).stage, 'draft')
    assert.equal(statusPayload({}).stage, 'draft')

    // FR-001: без прогресса и отдельной подписи состояния — одна стадия в строке `◆`.
    const quote = formatSpecQuote({
      spec: '006-ui',
      stage: 'ready',
      topic: 'панель статуса',
      next: '/dspec build',
    })
    assert.match(quote, /^> - \*\*◆ 006-ui · ready · панель статуса\*\*$/m)
    assert.match(quote, /^> - ▶ \*\*next:\*\* \/dspec build$/m)
    assert.ok(!quote.includes('<'), 'цитата без HTML')
    assert.doesNotMatch(quote, /\*\*status\*\*|\*\*stage\*\*|\*\*progress\*\*/, 'второго слова состояния и прогресса нет')
    // Порядок строк фиксирован: цитату копируют в конец ответа целиком.
    assert.equal(quote.split('\n').length, 2)
    const full = formatSpecQuote({
      spec: '006-ui',
      stage: 'review',
      topic: 'панель',
      next: '/dspec accept',
      action: 'принять результат и закрыть',
      gates: { gate1: 'approved', gate1At: '2026-12-05', gate2: 'pending' },
      errors: ['tasks.md: слайс «схема» без тест-задачи', 'одобрение устарело'],
      warnings: ['одобрение устарело', 'ещё одна'],
      note: '■ build: blocked — незакрытые задачи T-045',
    })
    assert.match(full, /^> - \*\*◆ 006-ui · review · панель\*\*$/m)
    assert.match(full, /^> - ⛔ \*\*errors:\*\* 2 — tasks\.md: слайс «схема» без тест-задачи \(\+1\)$/m)
    assert.match(full, /^> - 🚦 \*\*gates:\*\* G1 approved 2026-12-05 · G2 not open$/m)
    assert.match(full, /^> - ▶ \*\*next:\*\* \/dspec accept — принять результат и закрыть$/m)
    assert.match(full, /^> - ⚠️ \*\*warnings:\*\* одобрение устарело \(\+1\)$/m)
    assert.match(full, /^> - ■ build: blocked — незакрытые задачи T-045$/m)
    assert.ok(full.trimEnd().endsWith('■ build: blocked — незакрытые задачи T-045'), 'итог — последняя строка цитаты')
    // Без темы строка `◆` не наращивает разделитель: печатаются спека и стадия.
    assert.match(formatSpecQuote({ spec: '001-a', stage: 'draft' }), /^> - \*\*◆ 001-a · draft\*\*$/m)
    assert.match(formatSpecQuote({ spec: '001-a', stage: 'done' }), /^> - \*\*◆ 001-a · done\*\*$/m)
    // Старое имя стадии в цитате печатается уже в новой модели.
    assert.match(formatSpecQuote({ spec: '001-a', stage: 'completed' }), /^> - \*\*◆ 001-a · done\*\*$/m)

    const payload = statusPayload({
      spec: '006-ui',
      stage: 'ready',
      status: 'Draft',
      next: '/dspec build',
      progress: { slicesDone: 1, slicesTotal: 3 },
      gates: { gate1: 'pending', gate1At: '' },
      sessionName: 'две сессии',
      report: 'context/spec/006-ui/verification-report.md',
      warnings: ['нет данных'],
    })
    assert.equal(payload.ok, true)
    assert.equal(payload.stage, 'ready')
    assert.equal(payload.progress.slicesTotal, 3)
    assert.equal(payload.gates.gate1, 'pending')
    assert.equal(payload.gates.gate1At, '')
    assert.equal(payload.gates.gate2, 'pending')
    assert.equal(payload.sessionName, 'две сессии')
    assert.equal(payload.warnings.length, 1)
    // AC-003: документный Status не попадает в снимок панели.
    assert.equal('status' in payload, false, 'снимок панели снова отдаёт Status')
    // Пустой ввод — дефолты, панель ничего не падает.
    const empty = statusPayload({})
    assert.deepEqual(empty.progress, { slicesDone: 0, slicesTotal: 0, tasksDone: 0, tasksTotal: 0, currentTask: '' })
    assert.equal(empty.gates.gate1, 'pending')
    assert.equal(empty.gates.gate1At, '')
    assert.equal(empty.gates.gate2, 'pending')
    // Единственность источника проверяет lib-contract.mjs: здесь — только данные.

    const message = await buildStageMessage({
      stage: 'build',
      specDir: 'context/spec/001-demo',
      topic: 'Демо',
      specsDir: 'context/spec',
      specQuote: quote,
    })
    assert.match(message, /◆ 006-ui · ready · панель статуса/)
    assert.match(message, /\*\*next:\*\* \/dspec build/)
  })

  await test('status-ui: no-store и новый снимок после смены state.json', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'dspec-panel-fresh-'))
    try {
      const writeSpec = async (dir, topic, tasks) => {
        const specDir = path.join(workspace, 'context', 'spec', dir)
        await mkdir(specDir, { recursive: true })
        const head = [`# Functional Specification: ${topic}`, '', `- **Topic:** ${topic}`, '- **Status:** Draft']
        await writeFile(path.join(specDir, 'functional-spec.md'), head.join('\n'), 'utf8')
        await writeFile(path.join(specDir, 'tasks.md'), tasks, 'utf8')
      }
      await writeSpec('009-first', 'Первая', '- [ ] **Slice 1: раз [FR-001]**\n  - [ ] T-001 — раз\n')
      await writeSpec('010-second', 'Вторая', '- [ ] **Slice 1: два [FR-001]**\n  - [ ] T-001 — раз\n  - [ ] T-002 — два\n')
      await mkdir(path.join(workspace, '.dspec'), { recursive: true })
      const stateFile = path.join(workspace, '.dspec', 'state.json')
      await writeFile(stateFile, JSON.stringify({ spec: '009-first', stage: 'ready' }), 'utf8')

      const host = hostOf(workspace)
      const request = () => host.request()

      const first = await request()
      assert.equal(first.status, 200)
      assert.equal(first.headers['cache-control'], 'no-store')
      assert.match(first.headers['content-type'], /application\/json/)
      assert.equal(first.body.payload.spec, '009-first')
      assert.equal(first.body.payload.progress.slicesTotal, 1)

      // Переключение меняет только state.json: следующий запрос читает его заново.
      await writeFile(stateFile, JSON.stringify({ spec: '010-second', stage: 'ready' }), 'utf8')
      const second = await request()
      assert.equal(second.headers['cache-control'], 'no-store')
      assert.equal(second.body.payload.spec, '010-second')
      assert.equal(second.body.payload.topic, 'Вторая')
      assert.equal(second.body.payload.progress.tasksTotal, 2)
      assert.notEqual(second.body.payload.spec, first.body.payload.spec)
      assert.notEqual(second.body.payload.progress.tasksTotal, first.body.payload.progress.tasksTotal)

      // Исходник: JSON панели пишется с no-store.
      const hostSource = await readFile(new URL('../../lib/panel.js', import.meta.url), 'utf8')
      assert.match(hostSource, /'cache-control': 'no-store'/)
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  await test('раскладка: specs в панели — незавершённые и одна завершённая', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'dspec-panel-specs-'))
    try {
      const writeSpec = async (dir, status, topic) => {
        const specDir = path.join(workspace, 'context', 'spec', dir)
        await mkdir(specDir, { recursive: true })
        const text = [`# Functional Specification: ${topic}`, '', `- **Topic:** ${topic}`, `- **Status:** ${status}`]
        await writeFile(path.join(specDir, 'functional-spec.md'), text.join('\n'), 'utf8')
      }
      await writeSpec('001-draft', 'Draft', 'Первый')
      await writeSpec('002-done', 'Completed', 'Закрытый')
      await writeSpec('003-current', 'Draft', 'Текущий')
      // FR-001/T-002: стадию элемента списка даёт state.json этой спеки, а не
      // пустой state: 001 — в работах (Г1 одобрен), 002 — принята.
      await writeSpecState(path.join(workspace, 'context', 'spec', '001-draft'), { stage: 'working', approvedAt: '2026-12-06T09:00:00.000Z' })
      await writeSpecState(path.join(workspace, 'context', 'spec', '002-done'), { stage: 'done', acceptedAt: '2026-12-05T09:00:00.000Z' })
      await writeSpecState(path.join(workspace, 'context', 'spec', '003-current'), { stage: 'working', approvedAt: '2026-12-06T10:00:00.000Z' })
      // review требует закрытых задач, свежего отчёта и полного плана:
      // без техспеки `review` не бывает (AC-009, спека 021).
      await writeFile(path.join(workspace, 'context', 'spec', '003-current', 'technical-considerations.md'), '# tech\n', 'utf8')
      await writeFile(path.join(workspace, 'context', 'spec', '003-current', 'tasks.md'), '- [x] **Slice 1: т [FR-001]**\n  - [x] T-001 — т\n', 'utf8')
      await writeFile(path.join(workspace, 'context', 'spec', '003-current', 'verification-report.md'), '# Отчёт\n\n| FR | AC | Проверка | Доказательство | Статус |\n|---|---|---|---|---|\n| FR-001 | AC-001 | тест | `node test` → OK | PASS |\n', 'utf8')
      const payload = (await hostOf(workspace).request()).payload
      // Незавершённые по убыванию, затем последняя завершённая.
      assert.deepEqual(payload.specs.map((spec) => spec.id), ['003', '001', '002'])
      assert.deepEqual(payload.specs.map((spec) => spec.done), [false, false, true])
      assert.equal(payload.specs[0].topic, 'Текущий')
      assert.equal(payload.specs[2].stage, 'done')
      // AC-003: на одну стадию одно значение — в списке спек та же стадия,
      // полей со словарём статусов нет (ни scenario, ни документного status).
      assert.deepEqual(payload.specs.map((spec) => spec.stage), ['review', 'working', 'done'])
      for (const spec of payload.specs) {
        assert.equal('scenario' in spec, false, spec.id)
        assert.equal('status' in spec, false, `${spec.id}: в списке спек поле статуса`)
      }
      assert.equal(payload.specs[0].stage, 'review')

      // Чистая сортировка: одна завершённая — с наибольшим номером.
      assert.deepEqual(orderSpecs([
        { id: '001', done: true },
        { id: '004', done: false },
        { id: '003', done: true },
        { id: '002', done: false },
      ]).map((spec) => spec.id), ['004', '002', '003'])
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  await test('панель: имя из состояния и правка после done не считается приёмкой', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'dspec-panel-name-'))
    try {
      const specDir = path.join(workspace, 'context', 'spec', '006-demo')
      await mkdir(path.join(workspace, '.dspec', 'sessions'), { recursive: true })
      await mkdir(specDir, { recursive: true })
      // После замечания спека снова в ready: полные артефакты, одобрение снято.
      await writeFile(path.join(specDir, 'functional-spec.md'), GOOD_SPEC, 'utf8')
      await writeFile(path.join(specDir, 'technical-considerations.md'), '# tech', 'utf8')
      await writeFile(path.join(specDir, 'tasks.md'), '- [ ] **Slice 1: работа и тест [FR-001,FR-002,FR-003]**\n  - [ ] T-001 — тест [Agent: reviewer]\n', 'utf8')
      await writeFile(path.join(specDir, 'state.json'), JSON.stringify({ stage: 'ready' }), 'utf8')
      await writeFile(path.join(workspace, '.dspec', 'sessions', 'abc.json'), JSON.stringify({
        spec: '006-demo',
        session: { id: 'abc', name: 'Имя dspec' },
      }), 'utf8')
      const agent = { session: { header: { id: 'abc', cwd: workspace } } }
      const { payload } = await hostOf(workspace, (name) => ({
        agents: { get: (id) => (id === 'abc' ? agent : undefined) },
        workingDirectory: { defaultDirectory: workspace },
      }[name])).request('/dspec/api?sessionId=abc')
      // Заголовок DSH пуст — панель берёт имя из состояния сессии.
      assert.equal(payload.sessionName, 'Имя dspec')
      // AC-003: спека после правки в списке не завершена, стадия шапки и списка
      // совпадает; документный Completed её не подменяет.
      assert.equal(payload.stage, 'ready')
      assert.equal(payload.specs[0].stage, 'ready')
      assert.equal(payload.specs[0].done, false)
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })
}
