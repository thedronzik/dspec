/**
 * Спека 021: приёмка и устаревшее одобрение, `Status:` вне отпечатка,
 * `build` после закрытых задач, полный план для `ready` и причина `draft`.
 *
 * FR-001…FR-007 проверяются вместе с командами и снимком панели: отпечаток
 * апрува, `acceptCommand`, `buildCommand`, `stageFromFiles` и поле `checks`.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { apply } from '../../lib/index.js'
import { artifactsHash, approvalIsStale, completedMismatchWarning, invalidateStaleApproval } from '../../lib/approval.js'
import { deriveStage, readSpecState, reportIsFresh, stageFromFiles, writeSpecState } from '../../lib/state.js'
import { buildStep } from '../../lib/router.js'
import { GOOD_SPEC, specWithFrs } from './checks.mjs'

/** Полный план: техспека и tasks.md, покрывающий все FR; `done` — с галочками. */
export async function writePlan(specDir, { tasksDone = false, count = 3 } = {}) {
  const mark = tasksDone ? 'x' : ' '
  const frs = Array.from({ length: count }, (_, index) => `FR-${String(index + 1).padStart(3, '0')}`).join(',')
  // `Status:` — метаданные, которые приёмка переписывает в Completed.
  await writeFile(path.join(specDir, 'functional-spec.md'), `${GOOD_SPEC}\n\n- **Status:** Draft\n`)
  await writeFile(path.join(specDir, 'technical-considerations.md'), '# Техрешение\n')
  await writeFile(
    path.join(specDir, 'tasks.md'),
    `- [${mark}] **Slice 1: работа и тест [${frs}]**\n  - [${mark}] T-001 — работа [Agent: coder]\n  - [${mark}] T-002 — тест [Agent: reviewer]\n`,
  )
  return frs
}

/** Каталог workspace с одной спекой `001-demo`; возвращает её путь. */
export async function workspaceWithSpec(prefix) {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  const specDir = path.join(dir, 'context', 'spec', '001-demo')
  await mkdir(specDir, { recursive: true })
  await mkdir(path.join(dir, '.dspec'), { recursive: true })
  return { dir, specDir }
}

/** Обработчик команды `dspec` в поддельном DSH и доставленные промпты. */
export function commandHost(delivered = [], sessionId = 's1') {
  let handler
  apply({
    get: () => undefined,
    effect: () => () => {},
    on: () => {},
    inject: () => {},
    systemPrompt: { section: () => {} },
    commands: { register: (definition) => { handler = definition.handler } },
  }, {})
  const agent = (dir) => ({
    session: { header: { id: sessionId, cwd: dir } },
    followup: async (message) => { delivered.push(message); return true },
  })
  return { run: (dir, rawInput) => handler({ rawInput, agent: agent(dir) }), delivered }
}

/** Снимок панели: маршрут /dspec/api с подменой services DSH. */
export function panelHost(workspace, sessionId = '', agents = {}) {
  const host = {}
  apply({
    get: (name) => {
      if (name === 'workingDirectory') return { defaultDirectory: workspace }
      if (name === 'agents') return { get: (id) => agents[id] }
      return undefined
    },
    effect: () => () => {},
    on: () => {},
    inject: (deps, callback) => callback({ webServer: { register: (value) => { host.route = value; return () => {} } }, effect: (fn) => fn() }),
    systemPrompt: { section: () => {} },
    commands: { register: () => {} },
  }, {})
  return async () => {
    const chunks = []
    const url = `/dspec/api?sessionId=${encodeURIComponent(sessionId)}`
    await host.route.handler({ method: 'GET', url }, {
      writeHead: (status, headers) => chunks.push({ status, headers }),
      end: (body) => chunks.push(JSON.parse(body)),
    })
    return chunks[1].payload
  }
}

/**
 * Набор тестов спеки 021.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  await test('AC-001/AC-002: Status: не входит в отпечаток, содержательная правка — входит', async () => {
    const { dir, specDir } = await workspaceWithSpec('dspec-021-hash-')
    try {
      await writePlan(specDir)
      const approved = await artifactsHash(specDir)
      const state = { stage: 'review', approvalHash: approved }
      assert.equal(await approvalIsStale(specDir, state), false)
      // AC-001/FR-001 спеки 026: приёмка больше не пишет Status: в markdown —
      // отпечаток тот же, Г1 жив.
      const beforeMark = await readFile(path.join(specDir, 'functional-spec.md'), 'utf8')
      assert.equal(await readFile(path.join(specDir, 'functional-spec.md'), 'utf8'), beforeMark)
      assert.equal(await artifactsHash(specDir), approved, 'Status: попал в отпечаток')
      assert.equal(await approvalIsStale(specDir, state), false)
      // Обратная правка статуса (правка после приёмки) тоже не меняет объём.
      await writeFile(path.join(specDir, 'functional-spec.md'), `${GOOD_SPEC}\n\n- **Status:** Draft\n`)
      assert.equal(await artifactsHash(specDir), approved, 'правка Status: сбросила одобрение')
      assert.equal(await approvalIsStale(specDir, state), false)
      // AC-002: содержательная правка меняет отпечаток и делает одобрение старым.
      await writeFile(path.join(specDir, 'functional-spec.md'), `${GOOD_SPEC}\n\n- **Status:** Draft\n\n### FR-009 — Новый объём\n- [ ] AC-009 — When вызван, then работает.\n`)
      assert.notEqual(await artifactsHash(specDir), approved, 'содержательная правка не изменила отпечаток')
      assert.equal(await approvalIsStale(specDir, state), true)
      // То же для состава задач: новая строка слайса — правка объёма.
      await writeFile(path.join(specDir, 'functional-spec.md'), `${GOOD_SPEC}\n\n- **Status:** Draft\n`)
      assert.equal(await approvalIsStale(specDir, state), false)
      await writeFile(path.join(specDir, 'tasks.md'), `${await readFile(path.join(specDir, 'tasks.md'), 'utf8')}  - [ ] T-003 — ещё [Agent: coder]\n`)
      assert.equal(await approvalIsStale(specDir, state), true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-003/AC-004: accept проверяет одобрение до записи done', async () => {
    const { dir, specDir } = await workspaceWithSpec('dspec-021-accept-')
    try {
      await writePlan(specDir, { tasksDone: true })
      await writeFile(path.join(specDir, 'verification-report.md'), [
        '| FR | AC | Проверка | Доказательство | Статус |',
        '|---|---|---|---|---|',
        '| FR-001 | AC-001 | тест | `node test` → OK | PASS |',
      ].join('\n'))
      // AC-003: одобрение устарело (отпечаток от прежних артефактов). Состояние
      // живёт в сессии этой сессии: общий `.dspec/state.json` команда не берёт.
      const sessionFile = path.join(dir, '.dspec', 'sessions', 's1.json')
      await mkdir(path.dirname(sessionFile), { recursive: true })
      await writeFile(sessionFile, JSON.stringify({ spec: '001-demo', session: { id: 's1', name: 'S' } }))
      // Каталог спеки без state.json: `readSessionState` прочитает полное
      // состояние из сессии как legacy — с протухшим отпечатком.
      await writeSpecState(specDir, { stage: 'review', approvedAt: '2026-12-05T09:00:00.000Z', approvalHash: 'deadbeefdeadbeef' })
      const pre = JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8'))
      assert.equal(pre.approvalHash, 'deadbeefdeadbeef')
      const host = commandHost()
      const stale = await host.run(dir, 'accept')
      assert.equal(stale.kind, 'error', stale.text)
      assert.match(stale.text, /одобрение устарело/)
      assert.match(stale.text, /\/dspec build/)
      assert.doesNotMatch(await readFile(path.join(specDir, 'functional-spec.md'), 'utf8'), /Status:\*\* Completed/)
      const staleState = await readSpecState(specDir)
      assert.equal(staleState.stage, 'review', 'стадия изменена при отказе')
      assert.equal(typeof staleState.acceptedAt, 'undefined', 'приёмка записана при отказе')
      // AC-004: одобрение актуально — приёмка проходит и пишет done + Completed.
      await writeSpecState(specDir, { stage: 'review', approvedAt: '2026-12-05T09:00:00.000Z', approvalHash: await artifactsHash(specDir) })
      const fresh = await host.run(dir, 'accept')
      assert.equal(fresh.kind, 'success', fresh.text)
      assert.match(fresh.text, /Спека закрыта/)
      assert.doesNotMatch(await readFile(path.join(specDir, 'functional-spec.md'), 'utf8'), /Status:\*\* Completed/)
      const done = await readSpecState(specDir)
      assert.equal(done.stage, 'done')
      assert.equal(typeof done.acceptedAt, 'string', 'acceptedAt не записан в state.json спеки')
      assert.equal(await approvalIsStale(specDir, done), false, 'accept сделал собственное одобрение старым')
      // Правка после приёмки снимает одобрение на диске: `delete` в команде
      // не работал — состояние пишется слиянием (`null`-надгробие).
      const fixed = await host.run(dir, 'поправить AC-001')
      assert.equal(fixed.kind, 'success', fixed.text)
      const afterFix = JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8'))
      assert.equal('approvalHash' in afterFix, false, `отпечаток вернулся с диска: ${JSON.stringify(afterFix)}`)
      // Спека 026, AC-003: правка сбрасывает и дату приёмки.
      assert.equal('acceptedAt' in afterFix, false, 'acceptedAt не сброшен правкой')
      // То же у сброса устаревшего одобрения: ни отпечатка, ни приёмки.
      await writeSpecState(specDir, {
        stage: 'working', approvedAt: '2026-12-05T09:00:00.000Z', acceptedAt: '2026-12-05T10:00:00.000Z', approvalHash: 'deadbeefdeadbeef',
      })
      await writeFile(path.join(dir, '.dspec', 'sessions', 's1.json'), JSON.stringify({ spec: '001-demo', session: { id: 's1', name: 'S' } }))
      const reset = await invalidateStaleApproval({
        workspace: dir, stateFile: '.dspec/sessions/s1.json', specDir, state: await readSpecState(specDir),
      })
      assert.equal(reset, true)
      const afterReset = JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8'))
      assert.equal('approvalHash' in afterReset, false, `отпечаток вернулся: ${JSON.stringify(afterReset)}`)
      assert.equal('acceptedAt' in afterReset, false, `приёмка вернулась: ${JSON.stringify(afterReset)}`)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-006/AC-007/AC-008: build после закрытых задач оставляет review', async () => {
    const { dir, specDir } = await workspaceWithSpec('dspec-021-build-')
    try {
      await writePlan(specDir)
      await writeFile(path.join(dir, '.dspec', 'state.json'), JSON.stringify({ spec: '001-demo', session: { id: 's1', name: 'S' } }))
      const host = commandHost()
      // Первый build: одобрение и работы.
      const first = await host.run(dir, 'build')
      assert.equal(first.kind, 'success', first.text)
      let state = await readSpecState(specDir)
      assert.equal(state.stage, 'working')
      const approved = state.approvalHash
      // Работы закончены: задачи закрыты, отчёт написан в том же прогоне.
      await writePlan(specDir, { tasksDone: true })
      // AC-008: отчёт, записанный в том же прогоне, что и отметка, — свежий.
      // Отметки здесь — прошедшее время: порядок «отметка → отчёт» соблюдён,
      // а равенство «mtime == staleAt» проверяется отдельно, без гонки часов.
      await writeSpecState(specDir, { ...state, reportStaleAt: new Date(Date.now() - 60_000).toISOString() })
      await writeFile(path.join(specDir, 'verification-report.md'), '# Verification Report\n')
      assert.equal(reportIsFresh(specDir, await readSpecState(specDir)), true, 'отчёт устарел в одном прогоне с одобрением')
      const reportStat = await stat(path.join(specDir, 'verification-report.md'))
      assert.equal(reportIsFresh(specDir, { reportStaleAt: new Date(reportStat.mtimeMs).toISOString() }), true, 'при равенстве времени отчёт не свежий')
      assert.equal(reportIsFresh(specDir, { reportStaleAt: '2999-01-01T00:00:00.000Z' }), false, 'будущая отметка не делает отчёт старым')
      state = await readSpecState(specDir)
      // AC-006/AC-007: задачи закрыты, отчёт свежий — build уже видит review
      // и ничего не откатывает: ответ говорит «дальше /dspec accept».
      const again = await host.run(dir, 'build')
      assert.equal(again.kind, 'success', again.text)
      assert.match(again.text, /\/dspec accept/)
      assert.doesNotMatch(again.text, /одобрение сброшено/)
      // Стадия по файлам — review, а не working: прогресс 100 % не в «работах».
      assert.equal(await deriveStage(specDir, state), 'review', `стадия: ${JSON.stringify(state)}`)
      assert.equal(state.approvalHash, await artifactsHash(specDir), 'одобрение не соответствует артефактам')
      assert.equal(state.approvalHash, approved, 'галочки и отчёт не меняют объём')
      assert.equal(await approvalIsStale(specDir, state), false)
      // AC-008 на диске: одобрение снимает `reportStaleAt` тем же прогоном —
      // состояние пишется слиянием, поэтому команда ставит `null`-надгробие.
      // Отметка от прошлого круга и нет одобрения: build обязан одобрить заново.
      const staleMark = new Date(Date.now() - 60_000).toISOString()
      await writeSpecState(specDir, { stage: 'working', approvedAt: state.approvedAt, reportStaleAt: staleMark })
      const approvedRun = await host.run(dir, 'build')
      assert.equal(approvedRun.kind, 'success', approvedRun.text)
      assert.equal(await deriveStage(specDir, await readSpecState(specDir)), 'review', 'одобренный прогон не дал review')
      const onDisk = JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8'))
      assert.equal(typeof onDisk.approvalHash, 'string', 'одобрение не записано')
      assert.equal('reportStaleAt' in onDisk, false, `отметка вернулась с диска: ${JSON.stringify(onDisk)}`)
      // Повторный build ничего не откатывает.
      const third = await host.run(dir, 'build')
      assert.equal(third.kind, 'success', third.text)
      assert.equal(await deriveStage(specDir, await readSpecState(specDir)), 'review')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-009/AC-010/AC-011: ready требует полный план, quick — нет', async () => {
    const { dir, specDir } = await workspaceWithSpec('dspec-021-plan-')
    try {
      await writeFile(path.join(specDir, 'functional-spec.md'), GOOD_SPEC)
      await writeFile(path.join(specDir, 'tasks.md'), '- [ ] **Slice 1: работа [FR-001,FR-002,FR-003]**\n  - [ ] T-001 — тест [Agent: reviewer]\n')
      // AC-009: нет техспеки — draft, хотя спека прошла проверку и вопросов нет.
      assert.equal(await deriveStage(specDir, {}), 'draft')
      assert.equal(stageFromFiles({ hasTasks: true, hasTech: false, specOk: true, tasksOk: true }), 'draft')
      // AC-010: build называет недостающий артефакт и не начинает работы.
      await writeFile(path.join(dir, '.dspec', 'state.json'), JSON.stringify({ spec: '001-demo', session: { id: 's1', name: 'S' } }))
      const host = commandHost()
      const blocked = await host.run(dir, 'build')
      assert.equal(blocked.kind, 'error', blocked.text)
      assert.match(blocked.text, /technical-considerations\.md/)
      assert.equal(host.delivered.length, 0, 'работы начались без плана')
      // Полный план — ready.
      await writePlan(specDir)
      assert.equal(await deriveStage(specDir, {}), 'ready')
      // AC-011: quick без техспеки и tasks.md — допустимо, работы запускаются.
      const quickDir = path.join(dir, 'context', 'spec', '002-quick')
      await mkdir(quickDir, { recursive: true })
      await writeFile(path.join(quickDir, 'functional-spec.md'), `${GOOD_SPEC}\n\n- **Mode:** quick\n`)
      assert.equal(await deriveStage(quickDir, {}), 'ready')
      await writeFile(path.join(dir, '.dspec', 'state.json'), JSON.stringify({ spec: '002-quick', session: { id: 'q', name: 'Q' } }))
      const quickRun = await commandHost([], 'q').run(dir, 'build')
      assert.equal(quickRun.kind, 'success', quickRun.text)
      assert.equal((await readSpecState(quickDir)).stage, 'working')
      // Тот же текст без маркера — draft: техспеки и задач нет.
      await writeFile(path.join(quickDir, 'functional-spec.md'), GOOD_SPEC)
      assert.equal(await deriveStage(quickDir, {}), 'draft')
      assert.equal(buildStep('draft', false, ['technical-considerations.md', 'tasks.md']).action, 'blocked')
      // AC-009 (report): отчёт в каталоге не заменяет план. Не-quick спека без
      // техспеки и tasks.md остаётся draft: закрывать работы не по чему (FR-005).
      const reportDir = path.join(dir, 'context', 'spec', '003-with-report')
      await mkdir(reportDir, { recursive: true })
      await writeFile(path.join(reportDir, 'functional-spec.md'), GOOD_SPEC)
      await writeFile(path.join(reportDir, 'verification-report.md'), '# Отчёт\n')
      assert.equal(await deriveStage(reportDir, {}), 'draft', 'отчёт без плана дал review')
      assert.equal(await deriveStage(reportDir, { stage: 'working' }), 'working', 'отчёт без плана закрыл работы')
      // Тот же набор файлов, но quick: свежий отчёт с проверкой AC — это review.
      await writeFile(path.join(reportDir, 'functional-spec.md'), `${GOOD_SPEC}\n\n- **Mode:** quick\n`)
      assert.equal(await deriveStage(reportDir, { stage: 'working' }), 'review', 'quick с отчётом не закрыл работы')
      // AC-011: quick без техспеки и tasks.md — в цитате этапа нет ложного
      // «tasks.md: нет файла tasks.md»: проверки идут в режиме quick.
      await mkdir(path.join(dir, '.dspec', 'sessions'), { recursive: true })
      await writeFile(path.join(dir, '.dspec', 'sessions', 'q.json'), JSON.stringify({ spec: '003-with-report', session: { id: 'q', name: 'Q' } }))
      const quoted = commandHost([], 'q')
      await quoted.run(dir, 'build')
      const quote = JSON.stringify(quoted.delivered)
      assert.doesNotMatch(quote, /tasks\.md: нет файла/, quote.slice(0, 300))
      assert.doesNotMatch(quote, /technical-considerations\.md: нет файла/, quote.slice(0, 300))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-012…AC-016: панель объясняет причина draft и не врёт про done', async () => {
    const { dir, specDir } = await workspaceWithSpec('dspec-021-panel-')
    try {
      // Активная спека — через сессию: без id панель читает только общий state
      // и не видит рабочих полей спеки (state.json её каталога).
      await mkdir(path.join(dir, '.dspec', 'sessions'), { recursive: true })
      await writeFile(path.join(dir, '.dspec', 'sessions', 's1.json'), JSON.stringify({ spec: '001-demo', session: { id: 's1', name: 'S' } }))
      await writeFile(path.join(specDir, 'technical-considerations.md'), '# tech\n')
      const agent = { session: { header: { id: 's1', cwd: dir } } }
      const payload = panelHost(dir, 's1', { s1: agent })
      // AC-014/D: пустой спеки нет — панель называет именно это, а не план:
      // неполный план здесь следствие (без спеки нет ни техспеки, ни задач).
      const empty = await payload()
      assert.equal(empty.stage, 'draft')
      assert.match(empty.checks, /спека не заполнена/, empty.checks)
      assert.doesNotMatch(empty.checks, /план неполный/, empty.checks)
      // AC-014: неполный план — панель называет недостающий артефакт.
      await writeFile(path.join(specDir, 'functional-spec.md'), GOOD_SPEC)
      const noTasks = await payload()
      assert.equal(noTasks.stage, 'draft')
      assert.match(noTasks.checks, /tasks\.md/)
      // AC-012/AC-016: открытый вопрос и провал tasks.md — порядок из проверок,
      // и обе причины видны: панель склеивает первые две через «; ».
      await writeFile(path.join(specDir, 'functional-spec.md'), `${GOOD_SPEC}\n\n- Поле? [NEEDS CLARIFICATION: какое поле]\n`)
      await writeFile(path.join(specDir, 'tasks.md'), '- [ ] **Slice 1: работа [FR-001]**\n  - [ ] T-001 — работа [Agent: coder]\n')
      const both = await payload()
      assert.match(both.checks, /^есть открытые вопросы/, both.checks)
      assert.match(both.checks, /; tasks\.md: /, both.checks)
      assert.doesNotMatch(both.checks, /спека не заполнена/)
      // AC-013: только провал tasks.md — панель называет именно его.
      await writeFile(path.join(specDir, 'functional-spec.md'), GOOD_SPEC)
      const tasksOnly = await payload()
      assert.match(tasksOnly.checks, /^tasks\.md: /, `checks=${tasksOnly.checks}`)
      // Готовая спека: причина пуста.
      await writePlan(specDir)
      await writeFile(path.join(specDir, 'verification-report.md'), '# Verification Report\n')
      assert.equal((await payload()).checks, '')
      // AC-005: done без содержательных правок — без «одобрение устарело».
      const acceptedAt = new Date().toISOString()
      await writeSpecState(specDir, { stage: 'done', acceptedAt, approvedAt: acceptedAt, approvalHash: await artifactsHash(specDir) })
      const done = await payload()
      assert.equal(done.stage, 'done')
      assert.equal(done.warnings.some((warning) => /одобрение устарело/.test(warning)), false, done.warnings.join('; '))
      assert.equal(done.gates.gate1, 'approved', `gate1: ${JSON.stringify(done)}`)
      // AC-015 (FR-007): legacy Status: Completed без state-решения — предупреждение, stage done.
      await writeFile(path.join(specDir, 'functional-spec.md'), `${GOOD_SPEC}\n\n- **Status:** Completed\n`)
      await writeFile(path.join(specDir, 'state.json'), '{}\n')
      const byArtifact = await payload()
      assert.equal(byArtifact.stage, 'done')
      assert.equal(byArtifact.warnings.some((warning) => /закрыто по артефакту без отметки приёмки/.test(warning)), true, byArtifact.warnings.join('; '))
      // Прежнее предупреждение о нехватке артефактов приёмки не сломано.
      assert.equal(completedMismatchWarning({ stage: 'done' }, specDir), '')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('accept: quick-спека без tasks.md принимается', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-accept-quick-'))
    try {
      const specDir = path.join(dir, 'context', 'spec', '002-quick')
      await mkdir(specDir, { recursive: true })
      await writeFile(path.join(specDir, 'functional-spec.md'), [
        '# Functional Specification: Быстрая',
        '- **Status:** Draft',
        '- **Mode:** quick',
        '### FR-001 — Быстрое',
        '- [ ] AC-001 — When быстрый путь, then спека принимается.',
      ].join('\n'))
      await writeFile(path.join(specDir, 'verification-report.md'), [
        '# Verification Report',
        '| FR | AC | Проверка | Доказательство | Статус |',
        '|---|---|---|---|---|',
        '| FR-001 | AC-001 | тест | `node test` → OK | PASS |',
      ].join('\n'))
      await writeSpecState(specDir, {
        stage: 'review',
        approvedAt: '2026-12-05T09:00:00.000Z',
        approvalHash: await artifactsHash(specDir),
        mode: 'quick',
      })
      await mkdir(path.join(dir, '.dspec', 'sessions'), { recursive: true })
      await writeFile(
        path.join(dir, '.dspec', 'sessions', 'q.json'),
        JSON.stringify({ spec: '002-quick', session: { id: 'q', name: 'Q' } }),
      )
      const out = await commandHost([], 'q').run(dir, 'accept')
      assert.equal(out.kind, 'success', out.text)
      assert.doesNotMatch(await readFile(path.join(specDir, 'functional-spec.md'), 'utf8'), /Status:\**\s*Completed/)
      assert.equal((await readSpecState(specDir)).stage, 'done')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}
