/**
 * Тесты dspec M0–M3: без DSH и без модели.
 * Проверяем то, что легко сломать: транслит, нумерацию, создание каталога,
 * разбор аргументов, стадии, роутер, механические проверки, контекст промпта
 * и сборку промптов implement/verify.
 */

import assert from 'node:assert/strict'
import { existsSync, utimesSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'

import { nextIndex, slugify, transliterate } from '../lib/slug.js'
import { parseTaskLink, taskLinkSlug } from '../lib/links.js'
import { createSpec, deriveStage, listSpecs, markSpecCompleted, matchSpec, readSessionState, safeSessionId, sessionStatePath, sessionStates, stateForSpec, writeSessionState, writeState } from '../lib/state.js'
import {
  STAGE_ASSETS,
  approvalIsStale,
  artifactsHash,
  buildStageMessage,
  estimateRun,
  invalidateStaleApproval,
  nextCrId,
  nextStepFor,
  parseArgs,
  parseSettingsArg,
  pickBatching,
  settingsText,
  apply,
  stageWithReport,
  completedMismatchWarning,
  missingAcceptArtifacts,
} from '../lib/index.js'
import { buildStep, checksFor, contextSectionText, machineChecks, modelWarning, nextStep, stageOf } from '../lib/router.js'
import { checkReport, checkReportCoverage, checkSpec, checkTasks, parseSlices, progress, reportStatuses } from '../lib/checks.js'
import {
  PROJECT_SECTIONS,
  checkProjectText,
  legacyProjectFile,
  missingProjectPaths,
  projectFile,
  projectReport,
  projectState,
} from '../lib/project.js'
import { acceptanceNote, gateChoice, gateQuestions, manualTestsPrompt, repairChoice, repairPrompt, repairQuestions, repairText } from '../lib/repair.js'
import { applyAnswer, settingsTable, wizardKeyOptions, wizardValueOptions } from '../lib/settings.js'
import { formatSpecQuote, progressText, specStatusOf, statusPayload, UNKNOWN_STATUS } from '../lib/status-ui.js'

let passed = 0
const failures = []

async function test(label, fn) {
  try {
    await fn()
    passed += 1
  } catch (error) {
    failures.push(`${label}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

const tmp = await mkdtemp(path.join(os.tmpdir(), 'dspec-test-'))

await test('transliterate кириллицы', () => {
  assert.equal(transliterate('Экспорт отчёта'), 'eksport otcheta')
  assert.equal(transliterate('Ёжик'), 'ezhik')
})

await test('slugify: русская тема даёт латинский слаг', () => {
  assert.equal(slugify('Экспорт отчёта в XLSX'), 'eksport-otcheta-v-xlsx')
})

await test('slugify: пустая тема даёт fallback', () => {
  assert.equal(slugify('!!!', 'spec-003'), 'spec-003')
})

await test('nextIndex: ширина по существующим', () => {
  assert.equal(nextIndex([]), '001')
  assert.equal(nextIndex(['001', '002']), '003')
  assert.equal(nextIndex(['189793']), '189794')
  assert.equal(nextIndex(['001', '189793']), '189794')
})

await test('parseArgs: свободный текст → topic, явные команды', () => {
  assert.deepEqual(parseArgs(''), { command: 'status', rest: '' })
  assert.deepEqual(parseArgs('экспорт отчёта'), { command: 'topic', rest: 'экспорт отчёта' })
  assert.deepEqual(parseArgs('new экспорт отчёта'), { command: 'new', rest: 'экспорт отчёта' })
  // Бывшие команды — обычный текст: отдельных обработчиков у них нет.
  assert.deepEqual(parseArgs('approve'), { command: 'topic', rest: 'approve' })
  assert.deepEqual(parseArgs('tech'), { command: 'topic', rest: 'tech' })
  assert.deepEqual(parseArgs('accept'), { command: 'accept', rest: '' })
  assert.deepEqual(parseArgs('build'), { command: 'build', rest: '' })
  assert.deepEqual(parseArgs('switch 003'), { command: 'switch', rest: '003' })
})

await test('createSpec: каталог, номер, шаблон', async () => {
  const workspace = path.join(tmp, 'ws1')
  await mkdir(workspace, { recursive: true })
  const template = '# {{ID}} {{SLUG}} {{TOPIC}} {{DATE}}'
  const first = await createSpec(workspace, 'context/spec', 'Экспорт отчёта в XLSX', template)
  assert.equal(first.dir, '001-eksport-otcheta-v-xlsx')
  const body = await readFile(path.join(first.specDir, 'functional-spec.md'), 'utf8')
  assert.match(body, /^# 001 eksport-otcheta-v-xlsx/)
  const second = await createSpec(workspace, 'context/spec', 'Вторая фича', template)
  assert.equal(second.dir, '002-vtoraya-ficha')
  const specs = await listSpecs(path.join(workspace, 'context/spec'))
  assert.equal(specs.length, 2)
})

await test('createSpec: в каталоге спеки только functional-spec.md', async () => {
  const workspace = path.join(tmp, 'ws-files')
  await mkdir(workspace, { recursive: true })
  const template = await readFile(new URL('../templates/functional-spec.md', import.meta.url), 'utf8')
  const spec = await createSpec(workspace, 'context/spec', 'Инвентарь файлов', template)
  const files = await readdir(path.join(workspace, 'context/spec', spec.dir))
  assert.deepEqual(files, ['functional-spec.md'])
})

await test('plan: сообщение требует прочитать PROJECT.md', async () => {
  const message = await buildStageMessage({
    stage: 'plan',
    specDir: 'context/spec/001-demo',
    topic: 'Демо',
    specsDir: 'context/spec',
  })
  assert.match(message, /PROJECT\.md/)
  assert.match(message, /прочитай/iu)
})

await test('сессии: два id — два независимых файла состояния', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-sessions-'))
  try {
    const config = { stateFile: '.dspec/state.json' }
    await writeSessionState(dir, config, 'session-a', 'A', { spec: '001-a', stage: 'draft' })
    await writeSessionState(dir, config, 'session-b', 'B', { spec: '002-b', stage: 'sliced' })
    const a = await readSessionState(dir, config, 'session-a')
    const b = await readSessionState(dir, config, 'session-b')
    assert.equal(a.spec, '001-a')
    assert.equal(b.spec, '002-b')
    assert.equal(a.session.name, 'A')
    assert.notEqual(sessionStatePath(dir, 'session-a'), sessionStatePath(dir, 'session-b'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('сессии: fallback на общий state и безопасный id', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-sessions-fallback-'))
  try {
    const config = { stateFile: '.dspec/state.json' }
    await writeState(dir, config.stateFile, { spec: '001-legacy', stage: 'draft' })
    const state = await readSessionState(dir, config, 'session-new')
    assert.equal(state.spec, '001-legacy')
    assert.equal((await readSessionState(dir, config, '')).spec, '001-legacy')
    assert.equal(safeSessionId('a/b c'), 'a_b_c')
    assert.ok(sessionStatePath(dir, '../x').startsWith(path.join(dir, '.dspec', 'sessions')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('сессии: sessionStates видит сохранённые файлы', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-sessions-list-'))
  try {
    const config = { stateFile: '.dspec/state.json' }
    await writeSessionState(dir, config, 'session-a', 'Alpha', { spec: '001-a', stage: 'draft' })
    await writeSessionState(dir, config, 'session-b', 'Beta', { spec: '002-b', stage: 'draft' })
    const states = await sessionStates(dir)
    assert.deepEqual(states.map((item) => item.state.session.name).sort(), ['Alpha', 'Beta'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('deriveStage: draft → planned → sliced', async () => {
  const workspace = path.join(tmp, 'ws2')
  await mkdir(workspace, { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'Тест стадий', '# {{TOPIC}}')
  assert.equal(await deriveStage(spec.specDir, {}), 'draft')
  await writeFile(path.join(spec.specDir, 'technical-considerations.md'), '# tech')
  assert.equal(await deriveStage(spec.specDir, {}), 'planned')
  await writeFile(path.join(spec.specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n  - [ ] T-001 — y\n')
  assert.equal(await deriveStage(spec.specDir, {}), 'sliced')
})

await test('deriveStage: approved сильнее файлов', async () => {
  const workspace = path.join(tmp, 'ws3')
  await mkdir(workspace, { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'Одобренная', '# {{TOPIC}}')
  await writeFile(path.join(spec.specDir, 'technical-considerations.md'), '# tech')
  await writeFile(path.join(spec.specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n')
  assert.equal(await deriveStage(spec.specDir, { stage: 'approved' }), 'approved')
})

await test('artifactsHash: правка меняет отпечаток', async () => {
  const workspace = path.join(tmp, 'ws4')
  await mkdir(workspace, { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'Отпечаток', '# {{TOPIC}}')
  const before = await artifactsHash(spec.specDir)
  await writeFile(path.join(spec.specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n')
  const after = await artifactsHash(spec.specDir)
  assert.notEqual(before, after)
})

await test('matchSpec: номер, слаг, фрагмент', async () => {
  const specs = [
    { id: '001', slug: 'alpha', dir: '001-alpha' },
    { id: '002', slug: 'beta', dir: '002-beta' },
  ]
  assert.equal(matchSpec(specs, '002')?.dir, '002-beta')
  assert.equal(matchSpec(specs, 'alpha')?.dir, '001-alpha')
  assert.equal(matchSpec(specs, 'bet')?.dir, '002-beta')
  assert.equal(matchSpec(specs, 'нет'), undefined)
})

await test('nextStep: шаг и текст для каждой стадии', () => {
  const expected = {
    draft: 'spec',
    planned: 'tasks',
    sliced: 'gate1',
    approved: 'implement',
    implemented: 'verify',
    verified: 'gate2',
    completed: 'done',
    reopened: 'spec',
  }
  for (const [stage, step] of Object.entries(expected)) {
    const next = nextStep(stage)
    assert.equal(next.step, step, `стадия ${stage}`)
    assert.equal(typeof next.text, 'string')
    assert.ok(next.text.length > 0, `стадия ${stage}: пустой текст шага`)
  }
})

await test('contextSectionText: активная спека даёт путь и стадию', async () => {
  const workspace = path.join(tmp, 'ws-context')
  await mkdir(path.join(workspace, '.dspec'), { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'Активная спека', '# {{TOPIC}}')
  await writeFile(
    path.join(spec.specDir, 'functional-spec.md'),
    '# Functional Specification: Активная спека\n\n- **Status:** Draft\n\nFR-001 — требование.\nAC-001 — When да, then нет.\n',
  )
  await writeFile(path.join(workspace, '.dspec', 'state.json'), JSON.stringify({ spec: spec.dir, stage: 'draft' }))
  const text = contextSectionText({ workspace })
  assert.match(text, /001-aktivnaya-speka/)
  assert.match(text, /стадия `draft`/)
  assert.match(text, /Следующий шаг/)
})

await test('contextSectionText: без активной спеки — пустая строка', () => {
  assert.equal(contextSectionText({ workspace: path.join(tmp, 'ws-context-empty') }), '')
})

await test('machineChecks: шаблон не проходит', async () => {
  const workspace = path.join(tmp, 'ws-checks-template')
  await mkdir(workspace, { recursive: true })
  const template = await readFile(new URL('../templates/functional-spec.md', import.meta.url), 'utf8')
  const spec = await createSpec(workspace, 'context/spec', 'Шаблонная спека', template)
  const checks = machineChecks(spec.specDir)
  assert.equal(checks.ok, false)
  assert.ok(checks.problems.some((problem) => /заполнен шаблон/.test(problem)), checks.problems.join('; '))
})

await test('machineChecks: спека без AC не проходит', async () => {
  const workspace = path.join(tmp, 'ws-checks-bad')
  await mkdir(workspace, { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'Без критериев', '# {{TOPIC}}')
  await writeFile(path.join(spec.specDir, 'functional-spec.md'), '# Без критериев\n\nFR-001 — требование.\n')
  const checks = machineChecks(spec.specDir)
  assert.equal(checks.ok, false)
  assert.ok(checks.problems.some((problem) => /AC-/.test(problem)), checks.problems.join('; '))
})

await test('machineChecks: FR и AC проходят', async () => {
  const workspace = path.join(tmp, 'ws-checks-ok')
  await mkdir(workspace, { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'С критериями', '# {{TOPIC}}')
  await writeFile(
    path.join(spec.specDir, 'functional-spec.md'),
    '# С критериями\n\nFR-001 — требование.\nAC-001 — When да, then нет.\n',
  )
  assert.deepEqual(machineChecks(spec.specDir), { ok: true, problems: [] })
})

await test('stageOf: tech → planned, tasks → sliced', async () => {
  const workspace = path.join(tmp, 'ws-stageof')
  await mkdir(workspace, { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'Стадии роутера', '# {{TOPIC}}')
  assert.equal(await stageOf(spec.specDir, {}), 'draft')
  await writeFile(path.join(spec.specDir, 'technical-considerations.md'), '# tech')
  assert.equal(await stageOf(spec.specDir, {}), 'planned')
  await writeFile(path.join(spec.specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n')
  assert.equal(await stageOf(spec.specDir, {}), 'sliced')
})

// --- M2: механические проверки, прогресс, CR и сброс одобрения ---

const GOOD_TASKS = [
  '- [x] **Slice 1: схема и миграция [FR-001,FR-002]**',
  '  - [x] T-001 — миграция таблицы [Agent: coder]',
  '  - [x] T-002 — тест чтения [Agent: reviewer]',
  '- [ ] **Slice 2: экспорт CSV [FR-003]**',
  '  - [ ] T-003 — генератор CSV [Agent: coder]',
  '  - [ ] T-004 — тест экспорта [Agent: reviewer]',
].join('\n')

const GOOD_SPEC = [
  '# Functional Specification: Экспорт',
  '',
  '### FR-001 — Миграция',
  '- [ ] AC-001 — When запущена миграция, then таблица создана.',
  '',
  '### FR-002 — Чтение',
  '- [ ] AC-002 — When открыт список, then строки видны.',
  '',
  '### FR-003 — Экспорт',
  '- [ ] AC-003 — When нажата кнопка, then файл сохранён.',
].join('\n')

await test('parseSlices: слайсы, FR, задачи и [x]', () => {
  const { slices } = parseSlices(GOOD_TASKS)
  assert.equal(slices.length, 2)
  assert.equal(slices[0].title, 'схема и миграция')
  assert.deepEqual(slices[0].frs, ['FR-001', 'FR-002'])
  assert.deepEqual(slices[0].tasks[0], {
    id: 'T-001',
    title: 'миграция таблицы',
    agent: 'coder',
    done: true,
  })
  assert.equal(slices[1].tasks[0].done, false)
  assert.equal(slices[1].tasks[1].agent, 'reviewer')
})

await test('parseSlices: пустой и кривой вход не бросает', () => {
  assert.deepEqual(parseSlices(''), { slices: [] })
  assert.deepEqual(parseSlices(undefined), { slices: [] })
  assert.deepEqual(parseSlices('- задач нет'), { slices: [] })
})

await test('checkSpec: шаблон не проходит', async () => {
  const template = await readFile(new URL('../templates/functional-spec.md', import.meta.url), 'utf8')
  const checks = checkSpec(template)
  assert.equal(checks.ok, false)
  assert.ok(checks.problems.some((problem) => /заполнен шаблон/.test(problem)), checks.problems.join('; '))
})

await test('checkSpec: реальная спека проходит', async () => {
  const real = await readFile(
    new URL('../examples/cases/01-new-spec/expected/functional-spec.md', import.meta.url),
    'utf8',
  )
  assert.deepEqual(checkSpec(real), { ok: true, problems: [] })
})

await test('checkSpec: FR без AC и AC без When/then', () => {
  const checks = checkSpec([
    '# Спека',
    '### FR-001 — Есть критерий',
    'AC-001 — When да, then нет.',
    '### FR-002 — Без критерия',
    '### FR-003 — Кривой критерий',
    'AC-003 — без формы.',
  ].join('\n'))
  assert.equal(checks.ok, false)
  assert.ok(checks.problems.some((problem) => /FR-002/.test(problem)), checks.problems.join('; '))
  assert.ok(checks.problems.some((problem) => /AC-003/.test(problem)), checks.problems.join('; '))
})

await test('checkSpec: пустой вход — проблемы, не исключение', () => {
  const checks = checkSpec('')
  assert.equal(checks.ok, false)
  assert.ok(checks.problems.length > 0)
})

await test('checkSpec: плейсхолдер называет строку и фрагмент', () => {
  const spec = [
    '# Спека',
    '### FR-001 — Схема',
    '- [ ] AC-001 — When файл лежит в `.dspec/sessions/<id>.json`, then он читается.',
  ].join('\n')
  const text = checkSpec(spec).problems.join('; ')
  assert.match(text, /заполнен шаблон/)
  assert.match(text, /строка 3/)
  assert.match(text, /<id>/)
  assert.match(text, /AC-001/)
})

await test('checkTasks: плейсхолдер называет задачу', () => {
  const tasks = [
    '- [ ] **Slice 1: схема [FR-001]**',
    '  - [ ] T-010 — сделать <что-то> [Agent: coder]',
    '  - [ ] T-011 — тест схемы [Agent: reviewer]',
  ].join('\n')
  const spec = '### FR-001 — Схема\n- [ ] AC-001 — When a, then b.'
  const text = checkTasks(tasks, spec).problems.join('; ')
  assert.match(text, /T-010/)
  assert.match(text, /<что-то>/)
})

await test('checkTasks: согласованные задачи проходят', () => {
  assert.deepEqual(checkTasks(GOOD_TASKS, GOOD_SPEC), { ok: true, problems: [] })
})

await test('checkTasks: FR не покрыт слайсом', () => {
  const spec = `${GOOD_SPEC}\n### FR-004 — Лимит\nAC-004 — When много, then предупреждение.`
  const checks = checkTasks(GOOD_TASKS, spec)
  assert.equal(checks.ok, false)
  assert.ok(checks.problems.some((problem) => /FR-004/.test(problem)), checks.problems.join('; '))
})

await test('checkTasks: нет тест-задачи и нет Agent', () => {
  const tasks = [
    '- [ ] **Slice 1: схема [FR-001]**',
    '  - [ ] T-001 — миграция',
    '- [ ] **Slice 2: экспорт [FR-002]**',
    '  - [ ] T-002 — генератор [Agent: coder]',
    '  - [ ] T-003 — тест экспорта [Agent: reviewer]',
  ].join('\n')
  const spec = [
    '### FR-001 — Схема',
    'AC-001 — When да, then нет.',
    '### FR-002 — Экспорт',
    'AC-002 — When да, then нет.',
  ].join('\n')
  const checks = checkTasks(tasks, spec)
  assert.equal(checks.ok, false)
  assert.ok(checks.problems.some((problem) => /T-001/.test(problem) && /Agent/.test(problem)), checks.problems.join('; '))
  assert.ok(checks.problems.some((problem) => /без тест-задачи/.test(problem)), checks.problems.join('; '))
})

await test('checkTasks: слайс без задач', () => {
  const tasks = `${GOOD_TASKS}\n- [ ] **Slice 3: пусто [FR-003]**`
  const checks = checkTasks(tasks, GOOD_SPEC)
  assert.equal(checks.ok, false)
  assert.ok(checks.problems.some((problem) => /без задач/.test(problem)), checks.problems.join('; '))
})

await test('checkReport: PASS с доказательством и FAIL с описанием проходят', () => {
  const report = [
    '# Verification Report',
    '| FR | AC | Проверка | Доказательство | Статус |',
    '|----|----|----------|----------------|--------|',
    '| FR-001 | AC-001 | тест | `pnpm test`, вывод OK | PASS |',
    '| FR-002 | AC-002 | тест | падает: ожидали 2, получили 3 | FAIL |',
  ].join('\n')
  assert.deepEqual(checkReport(report), { ok: true, problems: [] })
})

await test('checkReport: PASS без доказательства и FAIL без описания', () => {
  const report = [
    '| FR | AC | Проверка | Доказательство | Статус |',
    '|----|----|----------|----------------|--------|',
    '| FR-001 | AC-001 | тест | | PASS |',
    '| FR-002 | AC-002 | тест | | FAIL |',
  ].join('\n')
  const checks = checkReport(report)
  assert.equal(checks.ok, false)
  assert.ok(checks.problems.some((problem) => /AC-001: PASS без доказательства/.test(problem)), checks.problems.join('; '))
  assert.ok(checks.problems.some((problem) => /AC-002: FAIL без описания/.test(problem)), checks.problems.join('; '))
})

await test('checkReport: нет таблицы AC-статусов', () => {
  const checks = checkReport('# Отчёт\n\nВсё хорошо, PASS.')
  assert.equal(checks.ok, false)
  assert.ok(checks.problems.some((problem) => /таблицы AC-статусов/.test(problem)), checks.problems.join('; '))
})

await test('checkReport: колонка «Результат» вместо «Статус» — это таблица AC-статусов', () => {
  const report = [
    '| AC | Чем проверено | Результат |',
    '|----|---------------|-----------|',
    '| AC-001 | `node --test`, 77/77 | PASS |',
    '| AC-002 | тест `limit 0`, вывод OK | PASS |',
  ].join('\n')
  assert.deepEqual(checkReport(report), { ok: true, problems: [] })
})

await test('checkReport: статус без заголовка колонки распознаётся по значениям', () => {
  const report = [
    '| AC | Пункт |',
    '|----|-------|',
    '| AC-001 | PASS — вывод `node --test` |',
  ].join('\n')
  // Доказательства в такой таблице тоже нет — остаётся одна проблема, не две.
  const checks = checkReport(report)
  assert.equal(checks.ok, false)
  assert.ok(checks.problems.some((problem) => /нет колонки Доказательство/.test(problem)), checks.problems.join('; '))
})

await test('checkReport: таблица с AC, но без статуса — не AC-статусы', () => {
  const report = ['| AC | Пункт |', '|----|-------|', '| AC-001 | сделать |'].join('\n')
  const checks = checkReport(report)
  assert.ok(checks.problems.some((problem) => /таблицы AC-статусов/.test(problem)), checks.problems.join('; '))
})

await test('progress: слайсы, задачи и текущая задача', () => {
  assert.deepEqual(progress(GOOD_TASKS), {
    slicesDone: 1,
    slicesTotal: 2,
    tasksDone: 2,
    tasksTotal: 4,
    currentTask: 'T-003',
  })
  assert.deepEqual(progress(''), {
    slicesDone: 0,
    slicesTotal: 0,
    tasksDone: 0,
    tasksTotal: 0,
    currentTask: null,
  })
})

await test('nextCrId: нумерация по числу существующих CR', () => {
  assert.equal(nextCrId({}), 'CR-001')
  assert.equal(nextCrId({ cr: [{ id: 'CR-001' }] }), 'CR-002')
  assert.equal(nextCrId({ cr: Array.from({ length: 9 }, (_, index) => ({ id: `CR-00${index + 1}` })) }), 'CR-010')
})

await test('checksFor: нет отчёта — проверка пропускается', async () => {
  const workspace = path.join(tmp, 'ws-checksfor')
  await mkdir(workspace, { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'Проверки артефактов', '# {{TOPIC}}')
  await writeFile(path.join(spec.specDir, 'functional-spec.md'), GOOD_SPEC)
  await writeFile(
    path.join(spec.specDir, 'tasks.md'),
    '- [ ] **Slice 1: схема [FR-001]**\n  - [ ] T-001 — миграция\n',
  )
  const checks = await checksFor(spec.specDir)
  assert.equal(checks.spec.ok, true)
  assert.equal(checks.tasks.ok, false)
  assert.equal(checks.report.ok, true)
  assert.equal(checks.report.skipped, true)
})

await test('одобрение: правка артефактов сбрасывает отпечаток', async () => {
  const workspace = path.join(tmp, 'ws-stale')
  await mkdir(workspace, { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'Устаревшее одобрение', '# {{TOPIC}}')
  await writeFile(path.join(spec.specDir, 'functional-spec.md'), GOOD_SPEC)
  await writeFile(path.join(spec.specDir, 'technical-considerations.md'), '# tech')
  const tasksFile = path.join(spec.specDir, 'tasks.md')
  await writeFile(
    tasksFile,
    '- [ ] **Slice 1: схема [FR-001]**\n  - [ ] T-001 — тест [Agent: reviewer]\n',
  )

  const hash = await artifactsHash(spec.specDir)
  const state = { spec: spec.dir, stage: 'approved', approvalHash: hash }
  assert.equal(await approvalIsStale(spec.specDir, state), false)
  // Стадия approved без отпечатка — тоже устаревшее одобрение.
  assert.equal(await approvalIsStale(spec.specDir, { stage: 'approved' }), true)

  await writeFile(
    tasksFile,
    '- [ ] **Slice 1: схема [FR-001]**\n  - [ ] T-001 — тест [Agent: reviewer]\n  - [ ] T-002 — ещё [Agent: coder]\n',
  )
  assert.equal(await approvalIsStale(spec.specDir, state), true)

  const stateFile = '.dspec/state.json'
  assert.equal(
    await invalidateStaleApproval({ workspace, stateFile, specDir: spec.specDir, state }),
    true,
  )
  const saved = JSON.parse(await readFile(path.join(workspace, stateFile), 'utf8'))
  assert.equal(saved.stage, 'sliced')
  assert.equal('approvalHash' in saved, false)
  assert.equal(await approvalIsStale(spec.specDir, saved), false)
})

// --- M3: implement и verify ---

await test('buildStageMessage: build без шаблона и с настройками прогона', async () => {
  const message = await buildStageMessage({
    stage: 'build',
    specDir: 'context/spec/001-demo',
    topic: 'Демо',
    specsDir: 'context/spec',
    slicesPerRun: 2,
    regressionSlice: true,
    review: 'blocking',
  })
  assert.equal(typeof message, 'string')
  assert.match(message, /subagent/)
  assert.match(message, /DSPEC_DONE: build/)
  assert.match(message, /не больше 2 слайсов/)
  assert.match(message, /прогони проверки ранее закрытых AC/)
  assert.match(message, /blocking/)
  // Порог делегирования однозначен: иначе модель решает «на глаз» и оставляет
  // работу в основном потоке даже на слайсе из 9 задач.
  assert.match(message, /задач больше 4 \*\*или\*\* файлов больше 3/)
  assert.doesNotMatch(message, /\{\{[A-Z_]+\}\}/)
  assert.match(message, /001-demo/)
})

await test('buildStageMessage: verify встраивает шаблон verification-report', async () => {
  const message = await buildStageMessage({
    stage: 'verify',
    specDir: 'context/spec/001-demo',
    topic: 'Демо',
    specsDir: 'context/spec',
  })
  assert.equal(typeof message, 'string')
  assert.match(message, /verification-report/)
  assert.match(message, /DSPEC_DONE: verify/)
  assert.doesNotMatch(message, /\{\{TEMPLATE\}\}/)
  assert.doesNotMatch(message, /\{\{ID\}\}|\{\{SLUG\}\}|\{\{DATE\}\}/)
  assert.doesNotMatch(message, /\{\{[A-Z_]+\}\}/)
  assert.match(message, /нет \(первичная проверка\)/)
})

await test('buildStageMessage: повторная проверка после CR получает список правок', async () => {
  const message = await buildStageMessage({
    stage: 'verify',
    specDir: 'context/spec/001-demo',
    topic: 'Демо',
    specsDir: 'context/spec',
    crs: [{ id: 'CR-001', text: 'сумма без НДС' }],
  })
  assert.match(message, /CR-001: сумма без НДС/)
  assert.doesNotMatch(message, /\{\{[A-Z_]+\}\}/)
})

await test('pickBatching: до трёх слайсов — одним субагентом', () => {
  assert.equal(pickBatching('slice', 1), 'all')
  assert.equal(pickBatching('slice', 3), 'all')
  assert.equal(pickBatching('slice', 4), 'slice')
  assert.equal(pickBatching('all', 10), 'all')
  assert.equal(pickBatching('slice', 0), 'slice')
})

await test('quick: служебное слово и маршрут draft → approve', () => {
  assert.deepEqual(parseArgs('quick поправь имя файла'), { command: 'quick', rest: 'поправь имя файла' })
  assert.equal(buildStep('draft').action, 'blocked')
  assert.equal(buildStep('draft', true).action, 'approve')
  assert.equal(buildStep('planned', true).action, 'approve')
  assert.equal(buildStep('approved', true).action, 'implement')
})

await test('estimateRun: ориентир по слайсам и AC', () => {
  assert.deepEqual(estimateRun({ slices: 0, acs: 0 }), { base: 20000, lowK: 14, highK: 26 })
  const three = estimateRun({ slices: 3, acs: 4 })
  assert.equal(three.base, 77000)
  assert.equal(three.lowK, 54)
  assert.equal(three.highK, 100)
})

await test('buildStageMessage: quick даёт блок без слайсов', async () => {
  const message = await buildStageMessage({
    stage: 'build',
    specDir: 'context/spec/001-demo',
    topic: 'Демо',
    specsDir: 'context/spec',
    quick: true,
  })
  assert.match(message, /Режим quick/)
  assert.match(message, /по AC из `functional-spec.md`/)
  assert.doesNotMatch(message, /\{\{[A-Z_]+\}\}/)
})

await test('buildStageMessage: оверрайд промпта из .dspec/prompts', async () => {
  const workspace = path.join(tmp, 'ws-override')
  await mkdir(path.join(workspace, '.dspec', 'prompts'), { recursive: true })
  await writeFile(path.join(workspace, '.dspec', 'prompts', 'build.md'), '# Свой этап\n\nОВЕРРАЙД-ТЕКСТ')
  const custom = await buildStageMessage({
    stage: 'build',
    specDir: 'context/spec/001-demo',
    topic: 'Демо',
    specsDir: 'context/spec',
    workspace,
  })
  assert.match(custom, /ОВЕРРАЙД-ТЕКСТ/)
  assert.doesNotMatch(custom, /Этап build: реализация по плану/)

  const packaged = await buildStageMessage({
    stage: 'build',
    specDir: 'context/spec/001-demo',
    topic: 'Демо',
    specsDir: 'context/spec',
    workspace: path.join(tmp, 'ws-no-override'),
  })
  assert.match(packaged, /Этап build: реализация по плану/)
})

await test('маршрутизация STAGE_ASSETS: только работающие шаги', () => {
  assert.equal(nextStepFor('sliced').step, 'gate1')
  assert.equal(nextStepFor('approved').step, 'implement')
  assert.equal(nextStepFor('implemented').step, 'verify')
  assert.equal(nextStepFor('draft', false).step, 'spec')
  assert.deepEqual(Object.keys(STAGE_ASSETS).sort(), ['build', 'plan', 'verify'])
  assert.equal(STAGE_ASSETS.verify.template, 'verification-report.md')
  assert.equal('template' in STAGE_ASSETS.build, false)
})

await test('жизненный цикл M3: approved → [x] → implemented → отчёт → verified', async () => {
  const workspace = path.join(tmp, 'ws-lifecycle')
  await mkdir(workspace, { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'Цикл M3', '# {{TOPIC}}')
  await writeFile(path.join(spec.specDir, 'technical-considerations.md'), '# tech')
  const tasksFile = path.join(spec.specDir, 'tasks.md')
  await writeFile(tasksFile, '- [ ] **Slice 1: схема [FR-001]**\n  - [ ] T-001 — миграция [Agent: coder]\n')
  const state = { stage: 'approved' }
  assert.equal(await deriveStage(spec.specDir, state), 'approved')
  await writeFile(tasksFile, '- [x] **Slice 1: схема [FR-001]**\n  - [x] T-001 — миграция [Agent: coder]\n')
  assert.equal(await deriveStage(spec.specDir, state), 'implemented')
  assert.equal(nextStepFor(await deriveStage(spec.specDir, state)).step, 'verify')
  await writeFile(path.join(spec.specDir, 'verification-report.md'), '# Verification Report\n')
  assert.equal(stageWithReport(await deriveStage(spec.specDir, state), true), 'verified')
  assert.equal(nextStepFor('verified').step, 'gate2')
})

await test('stageWithReport: готовый отчёт переводит implemented → verified', () => {
  assert.equal(stageWithReport('implemented', false), 'implemented')
  assert.equal(stageWithReport('implemented', true), 'verified')
  assert.equal(stageWithReport('approved', true), 'verified')
  assert.equal(stageWithReport('completed', true), 'completed')
  assert.equal(stageWithReport('reopened', true), 'reopened')
})

await test('artifactsHash: галочки [x] не сбрасывают Г1, правка состава — сбрасывает', async () => {
  const workspace = path.join(tmp, 'ws-hash-progress')
  await mkdir(workspace, { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'Прогресс и одобрение', '# {{TOPIC}}')
  const tasksFile = path.join(spec.specDir, 'tasks.md')
  const specFile = path.join(spec.specDir, 'functional-spec.md')
  const open = '- [ ] **Slice 1: схема [FR-001]**\n  - [ ] T-001 — миграция [Agent: coder]\n'
  const done = '- [x] **Slice 1: схема [FR-001]**\n  - [x] T-001 — миграция [Agent: coder]\n'
  await writeFile(specFile, '### FR-001 — Схема\n- [ ] AC-001 — When a, then b.\n')
  await writeFile(tasksFile, open)
  const approved = await artifactsHash(spec.specDir)
  await writeFile(tasksFile, done)
  assert.equal(await artifactsHash(spec.specDir), approved, 'прогресс реализации не должен сбрасывать одобрение')
  // Галочки AC отмечает проверка — это тоже прогресс, а не объём.
  await writeFile(specFile, '### FR-001 — Схема\n- [x] AC-001 — When a, then b.\n')
  assert.equal(await artifactsHash(spec.specDir), approved, 'галочки AC не должны сбрасывать одобрение')
  await writeFile(tasksFile, `${done}  - [ ] T-002 — тест [Agent: reviewer]\n`)
  assert.notEqual(await artifactsHash(spec.specDir), approved, 'правка состава задач должна сбрасывать одобрение')
})

await test('v2: стадии plan и build зарегистрированы', () => {
  assert.equal(STAGE_ASSETS.plan.prompt, 'plan.md')
  assert.equal(STAGE_ASSETS.build.prompt, 'build.md')
  assert.equal('template' in STAGE_ASSETS.plan, false, 'plan не создаёт plan.md')
})

await test('build идемпотентен: маршрут зависит от стадии', () => {
  assert.equal(buildStep('draft').action, 'blocked')
  assert.equal(buildStep('planned').action, 'blocked')
  assert.equal(buildStep('sliced').action, 'approve')
  assert.equal(buildStep('reopened').action, 'approve')
  assert.equal(buildStep('approved').action, 'implement')
  assert.equal(buildStep('implemented').action, 'verify')
  assert.equal(buildStep('verified').action, 'done')
  assert.equal(buildStep('completed').action, 'done')
  assert.equal(buildStep('нет-такой').action, 'blocked')
})

await test('ссылка на задачу Planfix разбирается', () => {
  const url = parseTaskLink('https://acme.planfix.ru/task/1234')
  assert.deepEqual(url, { provider: 'planfix', id: '1234', url: 'https://acme.planfix.ru/task/1234' })
  assert.equal(taskLinkSlug(url), 'planfix-1234')

  assert.equal(parseTaskLink('acme.planfix.ru/task/77')?.id, '77')
  assert.equal(parseTaskLink('https://acme.planfix.ru/task/list?taskId=512')?.id, '512')
  assert.equal(parseTaskLink('planfix:42')?.id, '42')
  assert.equal(parseTaskLink('pf-9')?.id, '9')
  assert.equal(parseTaskLink('planfix:42')?.url, '')

  assert.equal(parseTaskLink('прочитай TZ.md'), null)
  assert.equal(parseTaskLink(''), null)
  assert.equal(parseTaskLink('https://github.com/o/r/issues/5'), null)
  assert.equal(taskLinkSlug(null), '')
})

await test('рабочие команды не потерялись при сужении интерфейса', () => {
  for (const name of ['new', 'build', 'accept', 'switch', 'settings']) {
    assert.equal(parseArgs(name).command, name)
  }
  assert.equal(parseArgs('добавь лимит 10 000').command, 'topic')
})

await test('M4: parseSettingsArg', () => {  assert.equal(parseSettingsArg('').mode, 'show')
  assert.equal(parseSettingsArg('review=blocking').patch.review, 'blocking')
  assert.equal(parseSettingsArg('slicesPerRun=1').patch.slicesPerRun, 1)
  assert.equal(parseSettingsArg('batching=all').patch.batching, 'all')
  assert.equal(parseSettingsArg('reviewMinSlices=3').patch.reviewMinSlices, 3)
  assert.ok(parseSettingsArg('batching=parallel').error !== undefined)
  assert.ok(parseSettingsArg('reviewMinSlices=-1').error !== undefined)
  assert.ok(parseSettingsArg('autopilot.maxStages=7').error !== undefined, 'автопилот удалён — ключ должен отвергаться')
  assert.equal(parseSettingsArg('regressionSlice=true').patch.regressionSlice, true)
  assert.ok(parseSettingsArg('review=bad').error !== undefined)
  assert.ok(parseSettingsArg('unknown=1').error !== undefined)
  assert.ok(parseSettingsArg('slicesPerRun=-1').error !== undefined)
})

await test('M4: settingsText печатает таблицу настроек', () => {
  const text = settingsText({
    evidence: 'required',
    review: 'advisory',
    reviewMinSlices: 5,
    slicesPerRun: 0,
    regressionSlice: false,
    batching: 'slice',
    projectMaxLines: 60,
    projectMaxBytes: 6144,
    orchestrator: { reasoningEffort: 'high' },
  })
  assert.match(text, /Настройка \| Сейчас \| Варианты \| Что меняет/)
  assert.match(text, /\| review \| advisory \| off · advisory · blocking \|/)
  assert.match(text, /\| batching \| slice \|/)
  assert.ok(text.split('\n').length <= 30, 'таблица должна быть короткой')
})

await test('M4: modelWarning', () => {
  const rec = { provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'high' }
  assert.equal(modelWarning(undefined, rec), '')
  assert.equal(modelWarning({ provider: 'deepseek-official', model: 'deepseek-v4-pro' }, rec), '')
  const warn = modelWarning({ provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' }, rec)
  assert.match(warn, /неоптимальна/)
  assert.match(warn, /deepseek-flash/)
  assert.match(warn, /deepseek-v4-pro/)
  assert.match(warn, /ask_user_question/)
})

// --- v0.5: фиксы ревизии (completed, покрытие AC, матрица сверки, evidence, отпечаток) ---

await test('checkReport: матрица сверки не считается таблицей AC-статусов', () => {
  const report = [
    '| FR | AC | Проверка | Доказательство | Статус |',
    '|----|----|----------|----------------|--------|',
    '| FR-001 | AC-001 | тест | вывод OK | PASS |',
    '',
    '| FR | AC | Раздел техспеки | Задачи | Доказательство | Статус |',
    '|----|----|-----------------|--------|----------------|--------|',
    '| FR-001 | AC-001 | §2.1 | T-001 | | PASS |',
  ].join('\n')
  assert.deepEqual(checkReport(report), { ok: true, problems: [] })
})

await test('checkReport: evidence=off пропускает PASS без доказательства', () => {
  const report = [
    '| FR | AC | Проверка | Доказательство | Статус |',
    '|----|----|----------|----------------|--------|',
    '| FR-001 | AC-001 | вручную | | PASS |',
  ].join('\n')
  assert.equal(checkReport(report).ok, false)
  assert.deepEqual(checkReport(report, { requireEvidence: false }), { ok: true, problems: [] })
})

await test('checkReportCoverage: AC отчёта должны быть в спеке', () => {
  const spec = '### FR-001 — Тест\nAC-001 — When да, then нет.'
  const report = [
    '| FR | AC | Проверка | Доказательство | Статус |',
    '|----|----|----------|----------------|--------|',
    '| FR-001 | AC-001 | тест | вывод | PASS |',
    '| FR-001 | AC-099 | тест | вывод | PASS |',
  ].join('\n')
  const checks = checkReportCoverage(report, spec)
  assert.equal(checks.ok, false)
  assert.ok(checks.problems.some((problem) => /AC-099/.test(problem)), checks.problems.join('; '))
  assert.deepEqual(checkReportCoverage('| AC-001 | PASS |', spec), { ok: true, problems: [] })
  assert.deepEqual(checkReportCoverage(report, ''), { ok: true, problems: [] })
})

await test('completed: состояние решения сильнее текста спеки', async () => {
  const workspace = path.join(tmp, 'ws-completed')
  await mkdir(workspace, { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'Закрытая спека', '# {{TOPIC}}')
  await writeFile(path.join(spec.specDir, 'functional-spec.md'), '# Спека\n\n- **Status:** Draft\n')
  assert.equal(await deriveStage(spec.specDir, { stage: 'completed' }), 'completed')
  assert.equal(await deriveStage(spec.specDir, {}), 'draft')
  assert.equal(nextStepFor('completed').step, 'done')
})

await test('markSpecCompleted: Status в спеке становится Completed', async () => {
  const workspace = path.join(tmp, 'ws-mark')
  await mkdir(workspace, { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'Приёмка', '# {{TOPIC}}')
  const file = path.join(spec.specDir, 'functional-spec.md')
  await writeFile(file, '# Спека\n\n- **Status:** Draft\n\nAC-001 — When a, then b.')
  assert.equal(await markSpecCompleted(spec.specDir), true)
  assert.match(await readFile(file, 'utf8'), /- \*\*Status:\*\* Completed/)
})

await test('одобрение на verified: ручная правка отменяет приёмку и удаляет отчёт', async () => {
  const workspace = path.join(tmp, 'ws-stale-verified')
  await mkdir(workspace, { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'Поздняя правка', '# {{TOPIC}}')
  await writeFile(path.join(spec.specDir, 'functional-spec.md'), GOOD_SPEC)
  await writeFile(path.join(spec.specDir, 'technical-considerations.md'), '# tech')
  await writeFile(path.join(spec.specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n  - [ ] T-001 — тест [Agent: reviewer]\n')
  await writeFile(path.join(spec.specDir, 'verification-report.md'), '# Verification Report\n')

  const hash = await artifactsHash(spec.specDir)
  const state = { spec: spec.dir, stage: 'verified', approvalHash: hash }
  assert.equal(await approvalIsStale(spec.specDir, state), false)

  await writeFile(path.join(spec.specDir, 'functional-spec.md'), `${GOOD_SPEC}\n\nFR-009 — новый объём.\n`)
  assert.equal(await approvalIsStale(spec.specDir, state), true)

  const stateFile = '.dspec/state.json'
  await writeState(workspace, stateFile, state)
  await invalidateStaleApproval({ workspace, stateFile, specDir: spec.specDir, state })
  assert.equal(existsSync(path.join(spec.specDir, 'verification-report.md')), false)
  const saved = JSON.parse(await readFile(path.join(workspace, stateFile), 'utf8'))
  assert.equal(saved.stage, 'sliced')
  assert.equal('approvalHash' in saved, false)
})

await test('reportStatuses: FAIL и NOT TESTED попадают в незакрытые', () => {
  const report = [
    '| FR | AC | Проверка | Доказательство | Статус |',
    '|----|----|----------|----------------|--------|',
    '| FR-001 | AC-001 | тест | вывод | PASS |',
    '| FR-001 | AC-002 | тест | ожидали 2, получили 3 | FAIL |',
    '| FR-001 | AC-003 | — | нет окружения | NOT TESTED |',
  ].join('\n')
  assert.deepEqual(reportStatuses(report), { fail: ['AC-002'], notTested: ['AC-003'] })
  assert.deepEqual(reportStatuses(''), { fail: [], notTested: [] })
})

await test('PROJECT.md: этапы ссылаются на кэш контекста проекта', async () => {
  for (const stage of ['plan', 'build', 'verify']) {
    const message = await buildStageMessage({
      stage,
      specDir: 'context/spec/001-demo',
      topic: 'Демо',
      specsDir: 'context/spec',
    })
    assert.match(message, /PROJECT\.md/, `этап ${stage} должен знать про PROJECT.md`)
  }
})

await test('метаданные плагина: значок и локали объявлены и на месте', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(manifest.exports['./icon'], './icon-ui.png')
  assert.equal(manifest.exports['./icon.png'], './icon.png')
  assert.equal(manifest.exports['./locale/*.json'], './locale/*.json')
  assert.ok(manifest.files.includes('icon.png'), 'icon.png не попадёт в пакет')
  assert.ok(manifest.files.includes('icon-ui.png'), 'icon-ui.png не попадёт в пакет')
  assert.ok(manifest.files.includes('assets'), 'assets не попадут в пакет')
  assert.ok(manifest.files.includes('locale'), 'locale не попадёт в пакет')

  const icon = await readFile(new URL('../icon.png', import.meta.url))
  assert.equal(icon.subarray(1, 4).toString('latin1'), 'PNG', 'значок не PNG')
  assert.ok(icon.length <= 256 * 1024, `значок больше 256 КиБ: ${icon.length}`)

  for (const lang of ['en', 'ru']) {
    const locale = JSON.parse(await readFile(new URL(`../locale/${lang}.json`, import.meta.url), 'utf8'))
    assert.equal(locale.meta.title, 'dspec', `${lang}: нет meta.title`)
    assert.ok(locale.meta.description.length > 40, `${lang}: описание слишком короткое`)
  }
})

await test('checkSpec: перенос строки и упоминание чужого FR не ломают разбор', () => {
  const spec = [
    '# Спека',
    '### FR-001 — Первое',
    '- [ ] AC-001 — When пользователь открыл список,',
    '  then строки видны, как в FR-002.',
    '',
    '### FR-002 — Второе',
    '- [ ] AC-002 — When нажата кнопка, then файл сохранён.',
  ].join('\n')
  assert.deepEqual(checkSpec(spec), { ok: true, problems: [] })
})

await test('checkSpec: дубль номера AC назван дублем', () => {
  const spec = [
    '# Спека',
    '### FR-001 — Первое',
    '- [ ] AC-001 — When нажата кнопка, then файл сохранён.',
    '### FR-002 — Второе',
    '- [ ] AC-001 — When нажата вторая кнопка, then файл закрыт.',
  ].join('\n')
  const checks = checkSpec(spec)
  assert.equal(checks.ok, false)
  assert.ok(checks.problems.some((problem) => /AC-001: номер повторяется/.test(problem)), checks.problems.join('; '))
})

await test('projectState: отсутствует, в бюджете и сверх предела', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-project-'))
  try {
    await mkdir(path.join(dir, 'context', 'spec'), { recursive: true })
    assert.equal(projectState(dir, 'context/spec', {}).level, 'missing')

    const file = projectFile(dir)
    await writeFile(file, [
      '# Проект',
      '- **Стек:** Node 22',
      '- **Проверка:** `node test/verify.mjs`',
      '- **Структура:** `lib/`, `test/`',
      '- **Конвенции:** ES-модули',
      '- **Не делать:** не трогать `node_modules`',
    ].join('\n'))
    const ok = projectState(dir, 'context/spec', {})
    assert.equal(ok.exists, true)
    assert.notEqual(ok.level, 'missing')
    assert.equal(projectReport({ ...ok, level: 'ok' }), '')

    const over = projectState(dir, 'context/spec', { projectMaxLines: 2, projectMaxBytes: 2 })
    assert.equal(over.level, 'over')
    assert.match(projectReport(over), /сверх бюджета/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('checkProjectText и missingProjectPaths: плейсхолдеры и битые пути', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-paths-'))
  try {
    await mkdir(path.join(dir, 'context', 'spec'), { recursive: true })
    await mkdir(path.join(dir, 'lib'), { recursive: true })
    await writeFile(path.join(dir, 'lib', 'index.js'), '// код')
    const text = [
      '# Проект',
      '- **Стек:** <язык>',
      '- **Проверка:** `lib/index.js`',
      '- **Структура:** `lib/index.js`, `lib/nope.js`',
      '- **Конвенции:** —',
      '- **Не делать:** —',
    ].join('\n')
    const problems = checkProjectText(text)
    assert.ok(problems.some((problem) => /плейсхолдеры/.test(problem)), problems.join('; '))
    // Корректный раздел «Стек» не должен считаться отсутствующим.
    assert.ok(!problems.some((problem) => /нет раздела/.test(problem)), problems.join('; '))
    const missing = missingProjectPaths(text, dir)
    assert.deepEqual(missing.missing, ['lib/nope.js'])
    assert.equal(missing.checked, 2)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('plan-сообщение требует пять разделов PROJECT.md', async () => {
  const message = await buildStageMessage({
    stage: 'plan',
    specDir: 'context/spec/001-demo',
    topic: 'Демо',
    specsDir: 'context/spec',
  })
  for (const section of PROJECT_SECTIONS) {
    assert.match(message, new RegExp(`\\*\\*${section}:\\*\\*`), `нет раздела ${section}`)
  }
  assert.match(message, /не определено/)
})

await test('PROJECT.md с «не определено» проходит проверку', () => {
  const text = [
    '# Проект',
    '',
    '- **Стек:** JavaScript, Node.js >=22',
    '- **Проверка:** `npm test`',
    '- **Структура:** `lib/`, `test/`',
    '- **Конвенции:** не определено',
    '- **Не делать:** не определено',
  ].join('\n')
  assert.deepEqual(checkProjectText(text), [])
})

await test('build-сообщение: порог делегирования считается на слайс', async () => {
  const message = await buildStageMessage({
    stage: 'build',
    specDir: 'context/spec/001-demo',
    topic: 'Демо',
    specsDir: 'context/spec',
  })
  assert.match(message, /на слайс/)
  assert.match(message, /суммарное/)
  assert.match(message, /7 задач в трёх слайсах/)
})

await test('projectFile: корень по умолчанию и свой путь', () => {
  assert.equal(projectFile('/ws'), path.resolve('/ws', 'PROJECT.md'))
  assert.equal(projectFile('/ws', { projectFile: 'docs/PROJECT.md' }), path.resolve('/ws', 'docs/PROJECT.md'))
})

await test('projectState: старый PROJECT.md как fallback', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-legacy-'))
  try {
    await mkdir(path.join(dir, 'context', 'spec'), { recursive: true })
    await writeFile(legacyProjectFile(dir, 'context/spec'), '# Проект\n- **Стек:** x\n')
    const state = projectState(dir, 'context/spec', {})
    assert.equal(state.exists, true)
    assert.equal(state.legacy, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('plan: PROJECT.md из корня, а не из specsDir', async () => {
  const message = await buildStageMessage({
    stage: 'plan',
    specDir: 'context/spec/001-demo',
    topic: 'Демо',
    specsDir: 'docs/specs',
  })
  assert.match(message, /PROJECT\.md/)
  assert.doesNotMatch(message, /docs\/specs\/PROJECT\.md/)
})

await test('stateForSpec: только spec и createdAt', () => {
  const state = stateForSpec('004-demo')
  assert.deepEqual(Object.keys(state).sort(), ['createdAt', 'spec'])
  assert.equal(state.spec, '004-demo')
})

await test('приёмка: нет артефактов — блок и предупреждение', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-accept-'))
  try {
    assert.deepEqual(missingAcceptArtifacts(dir), ['tasks.md', 'verification-report.md'])
    assert.match(completedMismatchWarning({ stage: 'completed' }, dir), /унаследован/)
    await writeFile(path.join(dir, 'tasks.md'), '- [x] x\n')
    await writeFile(path.join(dir, 'verification-report.md'), '# r\n')
    assert.deepEqual(missingAcceptArtifacts(dir), [])
    assert.equal(completedMismatchWarning({ stage: 'completed' }, dir), '')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('промпты: ключевые маркеры и бюджет', async () => {
  const plan = await buildStageMessage({ stage: 'plan', specDir: 'context/spec/001-demo', topic: 'Демо', specsDir: 'context/spec' })
  const build = await buildStageMessage({ stage: 'build', specDir: 'context/spec/001-demo', topic: 'Демо', specsDir: 'context/spec' })
  const verify = await buildStageMessage({ stage: 'verify', specDir: 'context/spec/001-demo', topic: 'Демо', specsDir: 'context/spec' })
  for (const message of [plan, build, verify]) assert.match(message, /PROJECT\.md/)
  assert.match(plan, /When/iu)
  assert.match(build, /на слайс/)
  assert.match(build, /deepseek-flash/)
  assert.match(verify, /deepseek-flash/)
  const dir = new URL('../prompts/', import.meta.url)
  let total = 0
  for (const name of await readdir(dir)) total += (await readFile(new URL(name, dir))).length
  assert.ok(total <= 31203, `prompts ${total} > 31203`)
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
  assert.match(quote, /^> Status: Draft · слайсы 1\/3 · дальше \/dspec build$/m)
  assert.ok(!quote.includes('<'), 'цитата без HTML')
  // Порядок строк фиксирован: вторую строку копируют в конец ответа целиком.
  assert.equal(quote.split('\n').length, 2)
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

await test('status-ui: панель и маршрут объявлены в пакете', async () => {
  const root = new URL('../', import.meta.url)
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
  assert.match(host, /path: '\/dspec\/api'/)
  assert.match(host, /ctx\.inject\(\['webServer'\]/)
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

// Панель: client.js грузится в vm с заглушкой React — проверяем чистые функции,
// без DSH, без сети и без рендеринга.
const clientSource = await readFile(new URL('../client.js', import.meta.url), 'utf8')
let clientFactory
const panelSandbox = {
  window: { __ModuleLoader__: { load: (definition) => { clientFactory = definition.factory } } },
  fetch: () => Promise.reject(new Error('сеть в тестах не нужна')),
  setInterval: () => 0,
  clearInterval: () => {},
  document: { addEventListener: () => {}, removeEventListener: () => {} },
  console,
}
vm.runInNewContext(clientSource, panelSandbox)
const reactStub = {
  createElement: () => null,
  useState: () => [null, () => {}],
  useEffect: () => {},
  useRef: () => ({ current: null }),
}
const panel = clientFactory(() => reactStub).__panel
const tRu = (key) => panel.dictionaries.ru[key] ?? key
const tEn = (key) => panel.dictionaries.en[key] ?? key

await test('панель: короткий номер и свёрнутая строка', () => {
  assert.equal(panel.specShort('007-praki-po-poslednemu-pelizu'), '007')
  assert.equal(panel.specShort('demo'), 'demo')
  assert.equal(panel.specShort(''), '')
  const full = panel.normalizePayload({ spec: '007-praki-po-poslednemu-pelizu', status: 'Draft' })
  assert.equal(panel.summaryText(full, tRu), 'dspec · 007 · Draft')
  assert.ok(!panel.summaryText(full, tRu).includes('/dspec'))
  assert.equal(panel.summaryText(null, tRu), 'dspec · нет активной спеки')
  assert.equal(panel.summaryText(null, tRu, true), 'dspec · нет данных')
})

await test('панель: попап над блоком, а не в потоке', () => {
  assert.equal(panel.styles.popover.position, 'absolute')
  assert.equal(panel.styles.popover.bottom, '100%')
  assert.equal(panel.styles.popover.maxHeight, '60vh')
  assert.equal(panel.styles.popover.overflowY, 'auto')
  assert.equal(panel.styles.popover.width, '360px')
  assert.equal(panel.styles.popover.minWidth, '320px')
  assert.equal(panel.styles.popover.maxWidth, '92vw')
  assert.equal(panel.styles.popover.right, 'auto')
  assert.match(clientSource, /aria-expanded/)
  assert.match(clientSource, /role: 'dialog'/)
})

await test('панель: компактная типографика и табличные строки', () => {
  assert.match(panel.styles.bar.font, /11px/)
  assert.match(panel.styles.popover.font, /11px/)
  assert.equal(panel.styles.key.fontSize, '11px')
  assert.equal(panel.styles.value.fontSize, '11px')
  assert.equal(panel.styles.value.textAlign, 'right')
  assert.equal(panel.styles.value.fontVariantNumeric, 'tabular-nums')
  assert.equal(panel.styles.value.textOverflow, 'ellipsis')
  assert.equal(panel.styles.value.whiteSpace, 'nowrap')
  assert.match(panel.styles.divider.borderTop, /^0\.5px solid/)
  assert.equal(panel.styles.groupTitle.fontSize, '11px')
  assert.equal(panel.styles.groupTitle.fontWeight, 500)
  assert.equal(panel.styles.barOuter.height, '4px')
  assert.equal(panel.styles.row.minHeight, '22px')
  assert.match(clientSource, /title: title \?\? undefined/)
})

await test('панель: модель попапа, гейты и основная кнопка', () => {
  const payload = panel.normalizePayload({
    spec: '007-praki-po-poslednemu-pelizu',
    topic: 'Праки',
    stage: 'sliced',
    status: 'Draft',
    progress: { tasksDone: 2, tasksTotal: 7, currentTask: 'T-003' },
    gates: { gate1: 'approved', gate1At: '2026-12-05', gate2: 'pending' },
    project: 'PROJECT.md',
    sessionName: 'панель 007',
    warnings: ['a', 'b', 'c'],
  })
  const model = panel.popoverModel(payload, tRu)
  assert.equal(model.header.tone, 'warn')
  assert.equal(model.warnings.items.length, 2)
  assert.equal(model.warnings.more, 1)
  assert.equal(model.progress.text, '2/7')
  assert.equal(model.progress.current, 'T-003')
  assert.equal(model.gates[0].text, 'одобрен 2026-12-05')
  assert.equal(model.gates[1].text, 'не открыт')
  const primary = model.actions.filter((action) => action.primary).map((action) => action.key).join(',')
  assert.equal(primary, 'build')
  const en = panel.popoverModel(payload, tEn)
  assert.equal(en.gates[0].text, 'approved 2026-12-05')
  assert.equal(en.gates[1].text, 'not open')
  const verified = panel.popoverModel(panel.normalizePayload({ spec: '007', stage: 'verified' }), tRu)
  assert.equal(verified.actions.filter((action) => action.primary).map((action) => action.key).join(','), 'accept')
})

await test('панель: неполный снимок не роняет попап', () => {
  const empty = panel.normalizePayload({})
  assert.equal(empty.gates.gate1, 'pending')
  assert.equal(empty.warnings.length, 0)
  const model = panel.popoverModel({}, tRu)
  assert.equal(model.hasSpec, false)
  assert.equal(model.progress, null)
  assert.equal(model.context[0].value, 'нет')
  assert.equal(model.header.tone, 'ok')
})

await test('панель: сбой опроса сохраняет прежний снимок', () => {
  const payload = panel.normalizePayload({ spec: '007-praki', status: 'Draft' })
  assert.equal(panel.summaryText(payload, tRu, true), 'dspec · 007 · Draft · нет данных')
  const model = panel.popoverModel(payload, tRu, true)
  assert.equal(model.header.tone, 'error')
  assert.equal(model.header.stale, true)
})

await test('repair: вопросы и текст починки', () => {
  const questions = repairQuestions()
  assert.equal(questions[0].id, 'repair')
  assert.deepEqual(questions[0].options.map((option) => option.label), [
    'исправить сейчас',
    'показать, что править',
    'отмена',
  ])
  const text = repairText({ problems: ['AC-001: нет формы'], specDir: 'context/spec/001-demo', command: '/dspec build' })
  assert.match(text, /AC-001: нет формы/)
  assert.match(text, /\/dspec build/)
  const prompt = repairPrompt({ specDir: 'context/spec/001-demo', problems: ['x'], files: 'verification-report.md' })
  assert.match(prompt, /verification-report\.md/)
  assert.match(prompt, /DSPEC_DONE: repair/)
})

await test('settingsTable: 9 строк с вариантами и смыслом', () => {
  const table = settingsTable({
    evidence: 'required',
    review: 'advisory',
    reviewMinSlices: 5,
    slicesPerRun: 0,
    regressionSlice: false,
    batching: 'slice',
    projectMaxLines: 60,
    projectMaxBytes: 6144,
    orchestrator: { reasoningEffort: 'high' },
  })
  const rows = table.split('\n').filter((line) => line.startsWith('| ') && !line.includes('---'))
  assert.equal(rows.length, 10, 'заголовок и 9 настроек')
  assert.ok(table.split('\n').length <= 30)
})

await test('мастер настроек: варианты ключа и значения, применение', () => {
  const config = { review: 'advisory', projectMaxLines: 60 }
  const keys = wizardKeyOptions(config)
  assert.equal(keys.length, 10, '9 ключей и «ничего не менять»')
  assert.ok(keys.some((option) => option.label === 'ничего не менять'))
  assert.ok(keys.find((option) => option.label === 'review').description.includes('advisory'))

  const values = wizardValueOptions(config, 'review')
  assert.ok(values.some((option) => option.label === 'advisory (текущее)'))
  assert.ok(values.some((option) => option.label === 'blocking'))

  const applied = applyAnswer(config, 'review', 'blocking')
  assert.equal(applied.key, 'review')
  assert.equal(applied.before, 'advisory')
  assert.equal(applied.after, 'blocking')
  assert.equal(applied.patch.review, 'blocking')
  assert.ok(applyAnswer(config, 'review', 'bad').error !== undefined)
})

await test('repairChoice: исправить / показать / отмена', () => {
  const answer = (label) => ({ answers: [{ id: 'repair', selected: [label] }] })
  assert.equal(repairChoice(answer('исправить сейчас')), 'fix')
  assert.equal(repairChoice(answer('показать, что править')), 'show')
  assert.equal(repairChoice(answer('отмена')), undefined)
  assert.equal(repairChoice(undefined), undefined)
})

await test('projectState: устаревание и отставание от манифеста', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-stale-'))
  try {
    await mkdir(path.join(dir, 'context', 'spec'), { recursive: true })
    const file = projectFile(dir)
    await writeFile(file, '# Проект\n- **Стек:** Node\n- **Проверка:** `x`\n- **Структура:** `src`\n- **Конвенции:** —\n- **Не делать:** —\n')
    const old = new Date(Date.now() - 40 * 86_400_000)
    utimesSync(file, old, old)
    assert.equal(projectState(dir, 'context/spec', {}).level, 'stale')

    const fresh = new Date()
    utimesSync(file, fresh, fresh)
    await writeFile(path.join(dir, 'package.json'), '{"name":"x"}')
    const future = new Date(Date.now() + 5 * 60_000)
    utimesSync(path.join(dir, 'package.json'), future, future)
    assert.equal(projectState(dir, 'context/spec', {}).level, 'behind')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('PROJECT.md вне отпечатка объёма: artifactsHash не меняется', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-hash-'))
  try {
    const specDir = path.join(dir, 'context', 'spec', '001-demo')
    await mkdir(specDir, { recursive: true })
    await writeFile(path.join(specDir, 'functional-spec.md'), '# Спека\n### FR-001 — x\n- [ ] AC-001 — When a, then b.\n')
    await writeFile(path.join(specDir, 'technical-considerations.md'), '# Tech\n')
    await writeFile(path.join(specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n  - [ ] T-001 — y [Agent: coder]\n')
    const before = await artifactsHash(specDir)
    await writeFile(path.join(dir, 'context', 'spec', 'PROJECT.md'), '# Проект\n- **Стек:** Node\n')
    const after = await artifactsHash(specDir)
    assert.equal(before, after)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('build на битой спеке: проблемы и предложение починки', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-build-'))
  try {
    const specDir = path.join(dir, 'context', 'spec', '001-demo')
    await mkdir(specDir, { recursive: true })
    await writeFile(path.join(specDir, 'functional-spec.md'), [
      '# Спека',
      '### FR-001 — Первое',
      '- [ ] AC-001 — без формы критерия.',
    ].join('\n'))
    await writeFile(path.join(specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n  - [ ] T-001 — y [Agent: coder]\n')
    await mkdir(path.join(dir, '.dspec'), { recursive: true })
    await writeFile(path.join(dir, '.dspec', 'state.json'), JSON.stringify({ spec: '001-demo', stage: 'sliced' }))

    let handler
    let delivered = ''
    const ctx = {
      get: (name) => (name === 'userQuestions'
        ? { ask: async () => ({ answers: [{ id: 'repair', selected: ['исправить сейчас'] }] }) }
        : undefined),
      effect: () => () => {},
      on: () => {},
      inject: () => {},
      systemPrompt: { section: () => {} },
      commands: { register: (definition) => { handler = definition.handler } },
    }
    apply(ctx, {})

    const out = await handler({
      rawInput: 'build',
      agent: {
        session: { header: { cwd: dir } },
        followup: async (message) => {
          delivered = JSON.stringify(message)
          return true
        },
      },
    })
    assert.equal(out.kind, 'success', out.text)
    assert.match(out.text, /AC-001: нет формы When/)
    assert.match(out.text, /снова \/dspec build/)
    assert.match(delivered, /Починка артефактов/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('gateQuestions/gateChoice/manualTestsPrompt: варианты приёмки', () => {
  const questions = gateQuestions()
  assert.equal(questions[0].id, 'gate')
  assert.deepEqual(questions[0].options.map((option) => option.label), [
    'провести ручные проверки',
    'принять с замечаниями',
    'вернуться к работам',
    'отмена',
  ])
  const answer = (label) => ({ answers: [{ id: 'gate', selected: [label] }] })
  assert.equal(gateChoice(answer('провести ручные проверки')), 'manual')
  assert.equal(gateChoice(answer('принять с замечаниями')), 'accept')
  assert.equal(gateChoice(answer('вернуться к работам')), 'build')
  assert.equal(gateChoice(answer('отмена')), undefined)
  assert.equal(gateChoice(undefined), undefined)

  const prompt = manualTestsPrompt({ specDir: 'context/spec/001-demo', open: ['AC-019: NOT TESTED'] })
  assert.match(prompt, /AC-019/)
  assert.match(prompt, /ask_user_question/)
  assert.match(prompt, /DSPEC_DONE: manual-tests/)

  assert.match(acceptanceNote(['AC-019: NOT TESTED'], new Date('2026-12-03T10:00:00Z')), /Принято с замечаниями: AC-019: NOT TESTED, 2026-12-03/)
})

await test('accept с NOT TESTED: диалог и «принять с замечаниями»', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-accept-'))
  try {
    const specDir = path.join(dir, 'context', 'spec', '001-demo')
    await mkdir(specDir, { recursive: true })
    await writeFile(path.join(specDir, 'functional-spec.md'), [
      '# Спека',
      '- **Status:** Draft',
      '### FR-001 — Первое',
      '- [ ] AC-001 — When a, then b.',
      '- [ ] AC-002 — When c, then d.',
    ].join('\n'))
    await writeFile(path.join(specDir, 'tasks.md'), '- [x] **Slice 1: x [FR-001]**\n  - [x] T-001 — y [Agent: coder]\n')
    await writeFile(path.join(specDir, 'verification-report.md'), [
      '# Verification Report',
      '| FR | AC | Проверка | Доказательство | Статус |',
      '|---|---|---|---|---|',
      '| FR-001 | AC-001 | тест | `node test` → OK | PASS |',
      '| FR-001 | AC-002 | глазами | — | NOT TESTED |',
    ].join('\n'))
    await mkdir(path.join(dir, '.dspec'), { recursive: true })
    await writeFile(path.join(dir, '.dspec', 'state.json'), JSON.stringify({ spec: '001-demo', stage: 'verified' }))

    let handler
    const ctx = {
      get: (name) => (name === 'userQuestions'
        ? { ask: async () => ({ answers: [{ id: 'gate', selected: ['принять с замечаниями'] }] }) }
        : undefined),
      effect: () => () => {},
      on: () => {},
      inject: () => {},
      systemPrompt: { section: () => {} },
      commands: { register: (definition) => { handler = definition.handler } },
    }
    apply(ctx, {})
    const out = await handler({
      rawInput: 'accept',
      agent: { session: { header: { cwd: dir } }, followup: async () => true },
    })
    assert.equal(out.kind, 'success', out.text)
    assert.match(out.text, /Спека закрыта/)
    const spec = await readFile(path.join(specDir, 'functional-spec.md'), 'utf8')
    assert.match(spec, /Status:\**\s*Completed/)
    const report = await readFile(path.join(specDir, 'verification-report.md'), 'utf8')
    assert.match(report, /Принято с замечаниями.*AC-002/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('settings show не спрашивает, пустой settings спрашивает; таблица с дефолтами', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-settings-'))
  try {
    let asks = 0
    let handler
    const ctx = {
      get: (name) => (name === 'userQuestions'
        ? { ask: async () => { asks += 1; return { answers: [{ id: 'change', selected: ['только посмотреть'] }] } } }
        : undefined),
      effect: () => () => {},
      on: () => {},
      inject: () => {},
      systemPrompt: { section: () => {} },
      commands: { register: (definition) => { handler = definition.handler } },
    }
    apply(ctx, {})
    const agent = { session: { header: { cwd: dir } }, followup: async () => true }

    const shown = await handler({ rawInput: 'settings show', agent })
    assert.equal(shown.kind, 'success')
    assert.equal(asks, 0, 'show не должен спрашивать')

    const asked = await handler({ rawInput: 'settings', agent })
    assert.equal(asked.kind, 'success')
    assert.equal(asks, 1, 'пустой settings должен спросить')

    const saved = await handler({ rawInput: 'settings review=blocking', agent })
    assert.match(saved.text, /\| evidence \| required \|/, 'таблица должна показывать дефолты')
    assert.match(saved.text, /review: advisory → blocking/)
    assert.ok(parseSettingsArg('constructor=5').error !== undefined, 'наследуемые ключи запрещены')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await rm(tmp, { recursive: true, force: true })

if (failures.length > 0) {
  console.error(`FAILED ${failures.length}, passed ${passed}`)
  for (const failure of failures) console.error(` - ${failure}`)
  process.exit(1)
}
console.log(`OK: ${passed} тестов`)
