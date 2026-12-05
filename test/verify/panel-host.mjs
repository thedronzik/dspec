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
    assert.match(client, /conversation\.composer\.dock/)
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
      JSON.stringify({ spec: '006-demo', stage: 'approved' }), 'utf8')

    let route
    let handler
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
    const ctx = {
      get: (name) => ({ agents: registry, workingDirectory: { defaultDirectory: workspace } }[name]),
      effect: () => () => {},
      on: () => {},
      inject: (deps, callback) => {
        callback({ webServer: { register: (value) => { route = value; return () => {} } }, effect: (fn) => fn() })
      },
      systemPrompt: { section: () => {} },
      commands: { register: (definition) => { handler = definition.handler } },
    }
    apply(ctx, {})
    assert.equal(route.path, '/dspec/api')
    assert.equal(route.kind, 'exact')

    const request = async (url) => {
      const chunks = []
      const res = {
        writeHead: (status, headers) => chunks.push({ status, headers }),
        end: (body) => chunks.push(JSON.parse(body)),
      }
      await route.handler({ method: 'GET', url }, res)
      return chunks[1]
    }

    const first = await request('/dspec/api?sessionId=abc')
    assert.equal(first.ok, true)
    const payload = first.payload
    assert.equal(payload.spec, '006-demo')
    assert.equal(payload.topic, 'Демо-панель')
    assert.equal(payload.status, 'Draft')
    assert.equal(payload.sessionName, 'сессия панели')
    assert.equal(payload.lastCommand, '/dspec build --dry-run')
    assert.equal(payload.next, '/dspec build')
    assert.equal(payload.progress.slicesTotal, 1)
    assert.equal(payload.report, '')
    assert.equal(payload.gates.gate1, 'pending')
    assert.equal(payload.gates.gate1At, '')
    assert.equal(payload.gates.gate2, 'pending')

    // AC-010: статус читается на каждый запрос — приёмка видна без перезапуска.
    await writeFile(path.join(specDir, 'functional-spec.md'),
      '# Functional Specification: Демо\n\n- **Status:** Completed\n', 'utf8')
    const second = await request('/dspec/api?sessionId=abc')
    assert.equal(second.payload.status, 'Completed')
    // Гейт 1 ждёт приёмки: в состоянии сессии нет approvedAt.
    assert.equal(second.payload.gates.gate1, 'pending')
    assert.equal(second.payload.gates.gate1At, '')
    // Отчёт проверки открывает гейт 2.
    await writeFile(path.join(specDir, 'verification-report.md'), '# Отчёт\n', 'utf8')
    const withReport = await request('/dspec/api?sessionId=abc')
    assert.equal(second.payload.gates.gate2, 'pending')
    assert.equal(withReport.payload.gates.gate2, 'ready')

    // Нет активной спеки: панель говорит об этом, а не падает.
    await rm(path.join(workspace, '.dspec', 'sessions', 'abc.json'))
    const third = await request('/dspec/api?sessionId=other')
    assert.equal(third.ok, true)
    assert.equal(third.payload.spec, '')
    assert.equal(third.payload.warnings[0], 'нет активной спеки')

    await rm(workspace, { recursive: true, force: true })
  })

  await test('status-ui: статус, цитата и payload', async () => {
    assert.equal(specStatusOf('- **Status:** Draft\n'), 'Draft')
    assert.equal(specStatusOf('- **Status:** Completed\n'), 'Completed')
    assert.equal(specStatusOf(''), UNKNOWN_STATUS)
    assert.equal(specStatusOf('# без строки статуса'), UNKNOWN_STATUS)

    assert.equal(progressText({ slicesDone: 1, slicesTotal: 3, tasksDone: 2, tasksTotal: 7 }), 'слайсы 1/3 · задачи 2/7')
    assert.equal(progressText({}), '')

    const quote = formatSpecQuote({
      spec: '006-ui',
      stage: 'sliced',
      status: 'Draft',
      next: '/dspec build',
      progress: { slicesDone: 1, slicesTotal: 3 },
    })
    assert.match(quote, /^> ◆ 006-ui · sliced$/m)
    assert.match(quote, /^> Status: Draft · слайсы 1\/3$/m)
    assert.match(quote, /^> дальше: \/dspec build$/m)
    assert.ok(!quote.includes('<'), 'цитата без HTML')
    // Порядок строк фиксирован: цитату копируют в конец ответа целиком.
    assert.equal(quote.split('\n').length, 3)
    const full = formatSpecQuote({
      spec: '006-ui',
      stage: 'verify',
      status: 'Draft',
      next: '/dspec accept',
      action: 'принять результат и закрыть',
      progress: { slicesDone: 9, slicesTotal: 10, tasksDone: 47, tasksTotal: 48 },
      gates: { gate1: 'approved', gate1At: '2026-12-05', gate2: 'pending' },
      note: 'DSPEC_BLOCKED: незакрытые задачи T-045',
    })
    assert.match(full, /^> Status: Draft · слайсы 9\/10 · задачи 47\/48$/m)
    assert.match(full, /^> Г1 одобрен 2026-12-05 · Г2 не открыт$/m)
    assert.match(full, /^> дальше: \/dspec accept — принять результат и закрыть$/m)
    assert.match(full, /^> DSPEC_BLOCKED: незакрытые задачи T-045$/m)
    assert.ok(full.trimEnd().endsWith('DSPEC_BLOCKED: незакрытые задачи T-045'), 'маркер — последняя строка цитаты')
    assert.match(formatSpecQuote({ spec: '001-a', stage: 'draft', status: '', next: '', progress: {} }), /Status: не определено/)

    const payload = statusPayload({
      spec: '006-ui',
      stage: 'sliced',
      status: 'Draft',
      next: '/dspec build',
      progress: { slicesDone: 1, slicesTotal: 3 },
      gates: { gate1: 'approved', gate1At: '2026-12-04' },
      sessionName: 'две сессии',
      report: 'context/spec/006-ui/verification-report.md',
      warnings: ['нет данных'],
    })
    assert.equal(payload.ok, true)
    assert.equal(payload.progress.slicesTotal, 3)
    assert.equal(payload.gates.gate1, 'approved')
    assert.equal(payload.gates.gate1At, '2026-12-04')
    assert.equal(payload.gates.gate2, 'pending')
    assert.equal(payload.sessionName, 'две сессии')
    assert.equal(payload.warnings.length, 1)
    // Пустой ввод — дефолты, панель ничего не падает.
    const empty = statusPayload({})
    assert.deepEqual(empty.progress, { slicesDone: 0, slicesTotal: 0, tasksDone: 0, tasksTotal: 0, currentTask: '' })
    assert.equal(empty.gates.gate1, 'pending')
    assert.equal(empty.gates.gate1At, '')
    assert.equal(empty.gates.gate2, 'pending')

    const message = await buildStageMessage({
      stage: 'build',
      specDir: 'context/spec/001-demo',
      topic: 'Демо',
      specsDir: 'context/spec',
      specQuote: quote,
    })
    assert.match(message, /◆ 006-ui · sliced/)
    assert.match(message, /Status: Draft/)
  })

  await test('status-ui: no-store и новый снимок после смены state.json', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'dspec-panel-fresh-'))
    try {
      const writeSpec = async (dir, topic, tasks) => {
        const specDir = path.join(workspace, 'context', 'spec', dir)
        await mkdir(specDir, { recursive: true })
        await writeFile(path.join(specDir, 'functional-spec.md'), [
          `# Functional Specification: ${topic}`,
          '',
          `- **Topic:** ${topic}`,
          '- **Status:** Draft',
        ].join('\n'), 'utf8')
        await writeFile(path.join(specDir, 'tasks.md'), tasks, 'utf8')
      }
      await writeSpec('009-first', 'Первая', '- [ ] **Slice 1: раз [FR-001]**\n  - [ ] T-001 — раз\n')
      await writeSpec('010-second', 'Вторая', '- [ ] **Slice 1: два [FR-001]**\n  - [ ] T-001 — раз\n  - [ ] T-002 — два\n')
      await mkdir(path.join(workspace, '.dspec'), { recursive: true })
      const stateFile = path.join(workspace, '.dspec', 'state.json')
      await writeFile(stateFile, JSON.stringify({ spec: '009-first', stage: 'sliced' }), 'utf8')

      let route
      const ctx = {
        get: (name) => (name === 'workingDirectory' ? { defaultDirectory: workspace } : undefined),
        effect: () => () => {},
        on: () => {},
        inject: (deps, callback) => {
          callback({ webServer: { register: (value) => { route = value; return () => {} } }, effect: (fn) => fn() })
        },
        systemPrompt: { section: () => {} },
        commands: { register: () => {} },
      }
      apply(ctx, {})

      const request = async () => {
        const chunks = []
        const res = {
          writeHead: (status, headers) => chunks.push({ status, headers }),
          end: (body) => chunks.push(JSON.parse(body)),
        }
        await route.handler({ method: 'GET', url: '/dspec/api' }, res)
        return { status: chunks[0].status, headers: chunks[0].headers, body: chunks[1] }
      }

      const first = await request()
      assert.equal(first.status, 200)
      assert.equal(first.headers['cache-control'], 'no-store')
      assert.match(first.headers['content-type'], /application\/json/)
      assert.equal(first.body.payload.spec, '009-first')
      assert.equal(first.body.payload.topic, 'Первая')
      assert.equal(first.body.payload.progress.tasksTotal, 1)
      assert.equal(first.body.payload.progress.slicesTotal, 1)

      // Переключение меняет только state.json: следующий запрос читает его заново.
      await writeFile(stateFile, JSON.stringify({ spec: '010-second', stage: 'sliced' }), 'utf8')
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
        await writeFile(path.join(specDir, 'functional-spec.md'), [
          `# Functional Specification: ${topic}`,
          '',
          `- **Topic:** ${topic}`,
          `- **Status:** ${status}`,
        ].join('\n'), 'utf8')
      }
      await writeSpec('001-draft', 'Draft', 'Первый')
      await writeSpec('002-done', 'Completed', 'Закрытый')
      await writeSpec('003-current', 'Draft', 'Текущий')

      let route
      const ctx = {
        get: (name) => (name === 'workingDirectory' ? { defaultDirectory: workspace } : undefined),
        effect: () => () => {},
        on: () => {},
        inject: (deps, callback) => {
          callback({ webServer: { register: (value) => { route = value; return () => {} } }, effect: (fn) => fn() })
        },
        systemPrompt: { section: () => {} },
        commands: { register: () => {} },
      }
      apply(ctx, {})
      const chunks = []
      const res = {
        writeHead: (status, headers) => chunks.push({ status, headers }),
        end: (body) => chunks.push(JSON.parse(body)),
      }
      await route.handler({ method: 'GET', url: '/dspec/api' }, res)
      const payload = chunks[1].payload
      // Незавершённые по убыванию, затем последняя завершённая.
      assert.deepEqual(payload.specs.map((spec) => spec.id), ['003', '001', '002'])
      assert.deepEqual(payload.specs.map((spec) => spec.done), [false, false, true])
      assert.equal(payload.specs[0].topic, 'Текущий')
      assert.equal(payload.specs[2].status, 'Completed')
      assert.equal(payload.specs[2].stage, 'completed')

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
}
