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
import { allTasksDone, createSpec, deriveStage, listSpecs, markSpecCompleted, matchSpec, readSessionState, safeSessionId, sessionStatePath, sessionStates, stateForSpec, writeSessionState, writeState } from '../lib/state.js'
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
  orderSpecs,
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

await test('deriveStage: отчёт при открытых задачах не делает спеку verified', async () => {
  const workspace = path.join(tmp, 'ws-report-open')
  await mkdir(workspace, { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'Отчёт и задачи', '# {{TOPIC}}')
  await writeFile(path.join(spec.specDir, 'technical-considerations.md'), '# tech')
  await writeFile(
    path.join(spec.specDir, 'tasks.md'),
    '- [ ] **Slice 1: x [FR-001]**\n  - [x] T-001 — сделано\n  - [ ] T-002 — осталось\n',
  )
  await writeFile(path.join(spec.specDir, 'verification-report.md'), '# report')
  // Отчёт есть, но задача открыта: панель не должна предлагать приёмку.
  assert.equal(await deriveStage(spec.specDir, {}), 'implemented')
  assert.equal(stageWithReport('implemented', true, allTasksDone('- [x] T-001\n- [ ] T-002\n')), 'implemented')
  await writeFile(path.join(spec.specDir, 'tasks.md'), '- [x] **Slice 1: x [FR-001]**\n  - [x] T-001 — сделано\n')
  assert.equal(await deriveStage(spec.specDir, {}), 'verified')
  assert.equal(stageWithReport('implemented', true, allTasksDone('- [x] T-001\n')), 'verified')
  // Отчёт без задач вообще: стадия не выше sliced.
  await writeFile(path.join(spec.specDir, 'tasks.md'), '')
  assert.equal(await deriveStage(spec.specDir, {}), 'sliced')
})

await test('задачи [-]: перенесено на приёмку не держит стадию', async () => {
  const workspace = path.join(tmp, 'ws-deferred')
  await mkdir(workspace, { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'Перенесено', '# {{TOPIC}}')
  await writeFile(path.join(spec.specDir, 'technical-considerations.md'), '# tech')
  const tasksFile = path.join(spec.specDir, 'tasks.md')
  await writeFile(tasksFile, '- [x] **Slice 1: x [FR-001]**\n  - [x] T-001 — сделано\n  - [-] T-002 — перенесено\n')
  const tasksText = await readFile(tasksFile, 'utf8')
  const { slices } = parseSlices(tasksText)
  assert.equal(slices[0].tasks[1].done, true)
  assert.equal(slices[0].tasks[1].deferred, true)
  const { tasksDone, tasksTotal, currentTask } = progress(tasksText)
  assert.equal(tasksDone, 2)
  assert.equal(tasksTotal, 2)
  assert.equal(currentTask, null)
  assert.equal(allTasksDone(tasksText), true)
  // Перенесённые задачи без единого `[x]` тоже закрывают работы; маркер `*` допустим.
  assert.equal(allTasksDone('* [-] T-001 — перенесено\n'), true)
  assert.equal(allTasksDone('* [x] T-001 — сделано\n'), true)
  assert.equal(allTasksDone('* [ ] T-001 — открыто\n'), false)
  assert.equal(allTasksDone(''), false)
  await writeFile(path.join(spec.specDir, 'verification-report.md'), '# report')
  assert.equal(await deriveStage(spec.specDir, {}), 'verified')
  assert.equal(stageWithReport('implemented', true, allTasksDone(tasksText)), 'verified')
})

await test('цитата этапа берёт стадию спеки, а не имя команды', async () => {
  const source = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8')
  // Шаг и цитата считаются по стадии спеки: `build`/`verify` — команды, не стадии.
  assert.ok(source.includes('nextFor(specDir, specStage)'), 'шаг считается по стадии спеки')
  assert.ok(source.includes('stage: specStage'), 'цитата строится по стадии спеки')
  assert.equal(nextStepFor('build').step, 'done')
  // Проверка не запускается при открытых задачах: иначе круг build ↔ verify.
  assert.ok(source.includes('if (allTasksDone(tasksText))'), 'verify только при закрытых задачах')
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

await test('одобрение на verified: ручная правка отменяет приёмку и метит отчёт устаревшим', async () => {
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
  // Отчёт остаётся на диске, но помечен устаревшим: стадия его не учитывает,
  // а verify перезапишет файл и вернёт свежесть.
  assert.equal(existsSync(path.join(spec.specDir, 'verification-report.md')), true)
  const saved = JSON.parse(await readFile(path.join(workspace, stateFile), 'utf8'))
  assert.equal(saved.stage, 'sliced')
  assert.equal('approvalHash' in saved, false)
  assert.equal(typeof saved.reportStaleAt, 'string')
  assert.equal(await deriveStage(spec.specDir, saved), 'sliced')
  // Новее отметки — отчёт снова рабочий.
  const fresh = { ...saved, reportStaleAt: new Date(Date.now() - 60_000).toISOString() }
  await writeFile(path.join(spec.specDir, 'tasks.md'), '- [x] **Slice 1: x [FR-001]**\n  - [x] T-001 — тест [Agent: reviewer]\n')
  assert.equal(await deriveStage(spec.specDir, fresh), 'verified')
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
  // Предел — защита от распухания промптов; поднят на правило переноса ручных
  // проверок (`[-]`) и на формат цитаты-сводки (маркер и «дальше» внутри неё).
  assert.ok(total <= 32500, `prompts ${total} > 32500`)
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
    const hostSource = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8')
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
// createPortal в тестах возвращает элемент: DOM для проверки не нужен.
const panelModules = {
  react: reactStub,
  'react-dom': { createPortal: (element) => element },
}
const panel = clientFactory((name) => panelModules[name]).__panel
const tRu = (key) => panel.dictionaries.ru[key] ?? key
const tEn = (key) => panel.dictionaries.en[key] ?? key

await test('панель: короткий номер и свёрнутая строка', () => {
  assert.equal(panel.specShort('007-praki-po-poslednemu-pelizu'), '007')
  assert.equal(panel.specShort('demo'), 'demo')
  assert.equal(panel.specShort(''), '')
  const full = panel.normalizePayload({ spec: '007-praki-po-poslednemu-pelizu', status: 'Draft' })
  assert.equal(panel.summaryText(full, tRu), '007 · Draft')
  assert.equal(panel.summaryText(full, tRu, false, 'full'), '007 · Draft')
  assert.equal(panel.summaryText(full, tRu, false, 'short'), '007')
  assert.equal(panel.summaryText(full, tRu, false, 'mini'), '')
  assert.ok(!panel.summaryText(full, tRu).includes('dspec'))
  assert.equal(panel.summaryText(null, tRu), 'нет активной спеки')
  assert.equal(panel.summaryText(null, tRu, true), 'нет данных')
})

await test('панель: ringModel — видимость, дуга и подпись', () => {
  // Нет прогресса — кольцо не рисуется, подписи нет.
  const empty = panel.ringModel(null)
  assert.equal(empty.visible, false)
  assert.equal(empty.ratio, 0)
  assert.equal(empty.dasharray, 0)
  assert.equal(empty.dashoffset, 0)
  assert.equal(empty.label, '')

  // Ноль выполненных: дуга пустая — смещение равно длине окружности.
  const zero = panel.ringModel({ done: 0, total: 10, ratio: 0 })
  assert.equal(zero.visible, true)
  assert.ok(Math.abs(zero.dasharray - 2 * Math.PI * 6.5) < 0.01, `длина: ${zero.dasharray}`)
  assert.equal(zero.dasharray, 40.84)
  assert.equal(zero.dashoffset, zero.dasharray)

  // Половина: смещение — половина дуги, подпись с числами.
  const half = panel.ringModel({ done: 5, total: 10, ratio: 0.5 })
  assert.ok(Math.abs(half.dashoffset - half.dasharray / 2) < 0.05)
  assert.ok(half.label.includes('5/10'), `подпись: ${half.label}`)
  assert.equal(half.label, 'прогресс 5/10')

  // Всё выполнено: дуга замкнута, смещения нет.
  const full = panel.ringModel({ done: 10, total: 10, ratio: 1 })
  assert.equal(full.ratio, 1)
  assert.equal(full.dashoffset, 0)

  // Доля зажимается в [0, 1].
  const over = panel.ringModel({ done: 12, total: 10, ratio: 2 })
  assert.equal(over.ratio, 1)
  assert.equal(over.dashoffset, 0)
  const under = panel.ringModel({ done: -1, total: 10, ratio: -1 })
  assert.equal(under.ratio, 0)
  assert.equal(under.dashoffset, under.dasharray)
})

await test('панель: без прогресса кольцо не рисуется', () => {
  // Нет активной спеки и нет задач: total = 0 — только точка.
  assert.equal(panel.ringModel({ done: 0, total: 0, ratio: 0 }).visible, false)
  assert.equal(panel.ringModel({ done: 1, total: 0, ratio: 1 }).visible, false)
  // Нечисловая доля — тоже без кольца, панель не падает.
  assert.equal(panel.ringModel({ done: 1, total: 2, ratio: Number.NaN }).visible, false)
})

await test('панель: в чипе нет «dspec», кольцо и точка есть в разметке', () => {
  const payload = panel.normalizePayload({ spec: '009-pravki-po-ui', status: 'Draft' })
  for (const level of ['full', 'short', 'mini']) {
    assert.ok(!panel.summaryText(payload, tRu, false, level).includes('dspec'), `dspec на уровне ${level}`)
  }
  assert.equal(panel.summaryText(payload, tRu, false, 'mini'), '')
  // «dspec» остаётся в title/aria-label чипа и в шапке попапа.
  assert.match(clientSource, /aria-label/)
  assert.match(clientSource, /'aria-label': t\('collapsed\.hint'\)/)
  assert.match(clientSource, /h\('span', \{ style: styles\.name \}, 'dspec'\)/)
  assert.ok(tRu('collapsed.hint').includes('dspec'))

  // SVG-кольцо: 16×16, роли, токены, длина дуги и поворот.
  assert.match(clientSource, /viewBox: '0 0 16 16'/)
  assert.ok(clientSource.includes('viewBox="0 0 16 16"'), 'нет viewBox="0 0 16 16" в исходнике')
  assert.match(clientSource, /role: 'img'/)
  assert.match(clientSource, /--dsw-alias-brand-primary/)
  assert.match(clientSource, /--dsw-alias-border-l1/)
  assert.match(clientSource, /transform: 'rotate\(-90 8 8\)'/)
  // Кольцо используется в разметке чипа, точка — его ребёнок.
  const chipAt = clientSource.indexOf("className: 'dspec-chip'")
  const ringAt = clientSource.indexOf('h(Ring, { model: ringModel(model.progress, t) }')
  assert.ok(chipAt >= 0 && ringAt > chipAt, 'кольца нет в кнопке чипа')
  assert.ok(clientSource.indexOf('styles.ringDot', ringAt) > ringAt, 'точка не внутри кольца')
  assert.equal(typeof panel.ringModel, 'function')

  // Контейнер и точка: 16×16 relative, точка центрирована absolute.
  assert.equal(panel.styles.head.minWidth, '28px')
  assert.equal(panel.styles.head.minHeight, '28px')
  assert.equal(panel.styles.ring.width, '16px')
  assert.equal(panel.styles.ring.height, '16px')
  assert.equal(panel.styles.ring.position, 'relative')
  assert.equal(panel.styles.ringDot.position, 'absolute')
  assert.equal(panel.styles.ringDot.left, '50%')
  assert.equal(panel.styles.ringDot.top, '50%')
})

await test('панель: barLevel на границах порогов', () => {
  assert.equal(panel.WIDTH_THRESHOLDS.full, 720)
  assert.equal(panel.WIDTH_THRESHOLDS.short, 480)
  assert.equal(panel.barLevel(1400), 'full')
  assert.equal(panel.barLevel(720), 'full')
  assert.equal(panel.barLevel(719), 'short')
  assert.equal(panel.barLevel(480), 'short')
  assert.equal(panel.barLevel(479), 'mini')
  assert.equal(panel.barLevel(360), 'mini')
  assert.equal(panel.barLevel(Number.NaN), 'full')
})

await test('панель: попап fixed в портале, а не в потоке', () => {
  assert.equal(panel.styles.popover.position, 'fixed')
  assert.equal(panel.styles.popover.left, undefined)
  assert.equal(panel.styles.popover.right, undefined)
  assert.equal(panel.styles.popover.bottom, undefined)
  assert.equal(panel.styles.popover.minWidth, undefined)
  assert.equal(panel.styles.popover.maxWidth, undefined)
  assert.equal(panel.styles.popover.width, '320px')
  assert.equal(panel.styles.popover.maxHeight, '60vh')
  assert.equal(panel.styles.popover.overflowY, 'auto')
  // Попап рендерится в document.body через createPortal: композер —
  // containing block для fixed-потомков, внутри него попап обрезается.
  assert.match(clientSource, /require\('react-dom'\)/)
  assert.match(clientSource, /createPortal\(element, document\.body\)/)
  assert.match(clientSource, /role: 'dialog'/)
  assert.match(clientSource, /aria-expanded/)
})

await test('панель: popoverPlacement держит попап в окне', () => {
  assert.equal(typeof panel.popoverPlacement, 'function')
  // Узкое окно 360: справа остаётся отступ 12, ширина не больше 336.
  const narrow = panel.popoverPlacement({
    trigger: { top: 600, right: 350, bottom: 628, left: 200 },
    viewport: { width: 360, height: 720 },
    preferredWidth: 320,
  })
  assert.ok(narrow.width <= 336, `ширина на 360 px: ${narrow.width}`)
  assert.ok(narrow.left >= 12, `left на 360 px: ${narrow.left}`)
  assert.equal(narrow.width, 320)
  assert.equal(narrow.left, 28)
  assert.ok(narrow.left + narrow.width <= 360 - 12, 'правый край вышел за окно')
  assert.equal(narrow.bottom, 720 - 600 + 6)
  // Широкое окно 1400: ровно 320, правый край по правому краю чипа.
  const wide = panel.popoverPlacement({
    trigger: { top: 800, right: 1200, bottom: 828, left: 900 },
    viewport: { width: 1400, height: 900 },
    preferredWidth: 320,
  })
  assert.equal(wide.width, 320)
  assert.equal(wide.left, 1200 - 320)
  assert.ok(wide.left + wide.width <= 1400 - 12, 'правый край вышел за окно')
  assert.equal(wide.maxHeight, 540)
  // Защита от неконечных чисел: позиция остаётся числовой и в окне.
  const broken = panel.popoverPlacement({ trigger: {}, viewport: {}, preferredWidth: Number.NaN })
  for (const key of ['left', 'bottom', 'width', 'maxHeight']) {
    assert.ok(Number.isFinite(broken[key]), `${key} не число`)
  }
  assert.ok(broken.left >= 12)
  assert.ok(broken.left + broken.width <= 320 - 12)
})

await test('панель: компактная типографика и табличные строки', () => {
  assert.match(panel.styles.bar.font, /12px/)
  assert.match(panel.styles.popover.font, /11px/)
  assert.equal(panel.styles.key.fontSize, '11px')
  assert.equal(panel.styles.value.fontSize, '11px')
  assert.equal(panel.styles.value.textAlign, 'right')
  assert.equal(panel.styles.value.fontVariantNumeric, 'tabular-nums')
  assert.equal(panel.styles.value.textOverflow, 'ellipsis')
  assert.equal(panel.styles.value.whiteSpace, 'nowrap')
  assert.match(panel.styles.divider.borderTop, /^0\.5px solid/)
  assert.equal(panel.styles.divider.marginTop, '4px')
  assert.equal(panel.styles.divider.paddingTop, '4px')
  assert.equal(panel.styles.popover.padding, '6px 8px')
  assert.equal(panel.styles.group.marginTop, '4px')
  assert.equal(panel.styles.groupTitle.fontSize, '11px')
  assert.equal(panel.styles.groupTitle.fontWeight, 500)
  assert.equal(panel.styles.barOuter.height, '4px')
  assert.equal(panel.styles.row.minHeight, '20px')
  assert.match(clientSource, /title: title \?\? undefined/)
  // Полный текст обрезаемых значений доступен подсказкой.
  // Строки проверок в фактах больше нет: она ушла в предупреждения.
  assert.equal(clientSource.includes("key: 'checks'"), false)
  assert.match(clientSource, /title: fullText/)
})

await test('панель: чип скруглён и без жёсткой рамки, wrapper прижат вправо', () => {
  assert.equal(panel.styles.bar.borderTop, undefined)
  assert.equal(panel.styles.bar.border, 'none')
  assert.equal(panel.styles.bar.background, 'transparent')
  assert.equal(panel.styles.bar.borderRadius, 'var(--dsw-radius-sm)')
  assert.equal(panel.styles.bar.minHeight, '28px')
  assert.equal(panel.styles.bar.display, 'inline-flex')
  assert.equal(panel.styles.bar.alignItems, 'center')
  assert.equal(panel.styles.bar.gap, '4px')
  assert.equal(panel.styles.bar.padding, '3px 8px')
  assert.equal(panel.styles.bar.marginLeft, 'auto')
  assert.match(panel.styles.bar.font, /^12px\/18px/)
  // Объект из vm-песочницы: сверяем поля, а не прототип.
  assert.equal(panel.styles.wrapper.position, 'relative')
  assert.equal(panel.styles.wrapper.display, 'flex')
  assert.equal(panel.styles.wrapper.justifyContent, 'flex-end')
  // Кнопка-чип растягивалась на всю строку и не наследовала скругление.
  assert.equal(panel.styles.head.width, undefined)
  assert.equal(panel.styles.head.padding, 0)
  assert.equal(panel.styles.head.whiteSpace, 'nowrap')
  assert.equal(panel.styles.head.borderRadius, 'inherit')
})

await test('панель: panelCss даёт hover, focus-visible и открытое состояние', () => {
  assert.equal(typeof panel.panelCss, 'string')
  for (const rule of [
    '.dspec-chip:hover',
    '.dspec-chip:active',
    '.dspec-chip:focus-visible',
    ".dspec-chip[aria-expanded='true']",
  ]) {
    assert.ok(panel.panelCss.includes(rule), `нет правила ${rule}`)
  }
  assert.ok(panel.panelCss.includes('--dsw-alias-interactive-bg-hover'), 'нет подсветки наведения')
  assert.ok(panel.panelCss.includes('--dsw-alias-interactive-bg-active'), 'нет подсветки нажатия')
  assert.ok(panel.panelCss.includes('--dsw-radius-sm'), 'нет скругления чипа')
  assert.ok(panel.panelCss.includes('@media (hover:hover)'), 'hover без media не нужен')
  assert.ok(!panel.panelCss.includes('--dsw-elevation-prominent'), 'тень — у попапа, не у чипа')
})

await test('панель: попап — тень и скругление выпадающей панели', () => {
  assert.equal(panel.styles.popover.boxShadow, 'var(--dsw-elevation-prominent)')
  assert.equal(panel.styles.popover.borderRadius, 'var(--dsw-radius-xl)')
  assert.equal(panel.styles.popover.border, '0.5px solid var(--dsw-alias-border-l3)')
})

await test('панель: тег стилей один, кнопка помечена классом чипа', () => {
  assert.match(clientSource, /data-plugin-css/)
  assert.match(clientSource, /style\[data-plugin-css="@thedronzik\/dspec\/panel\.css"\]/)
  assert.match(clientSource, /dataset\.plugin = '@thedronzik\/dspec'/)
  assert.match(clientSource, /dataset\.pluginCss = '@thedronzik\/dspec\/panel\.css'/)
  assert.match(clientSource, /textContent = panelCss/)
  assert.match(clientSource, /className: 'dspec-chip'/)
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
  assert.equal(model.gates[1].text, 'отчёт не открыт')
  const primary = model.actions.filter((action) => action.primary).map((action) => action.key).join(',')
  assert.equal(primary, 'build')
  // AC-008: «новая сессия» — первое действие ряда, не команда композера.
  assert.equal(model.actions[0].key, 'session')
  assert.equal(model.actions[0].kind, 'session')
  assert.equal(model.actions[0].label, tRu('action.session'))
  assert.equal(model.actions[0].disabled, true, 'без uiWorkspace кнопка disabled')
  assert.equal(model.actions[0].primary, false)
  // Переключение и новая спека раскрываются внутри попапа, команд не шлют.
  assert.equal(model.actions[1].key, 'switch')
  assert.equal(model.actions[1].kind, 'picker')
  assert.equal(model.actions[1].label, tRu('action.switch'))
  assert.equal(model.actions[2].key, 'newSpec')
  assert.equal(model.actions[2].kind, 'input')
  assert.equal(model.actions[2].label, tRu('action.newSpec'))
  for (const action of model.actions.slice(3)) {
    assert.equal(action.kind, 'command', `действие ${action.key}: kind`)
  }
  // Длинной кнопки refresh PROJECT.md больше нет: обновление — в предупреждении.
  assert.equal(model.actions.some((action) => action.key === 'refresh'), false)
  // Сессия — отдельная строка под заголовком, массива context больше нет.
  assert.deepEqual({ ...model.session }, { label: tRu('label.session'), value: 'панель 007' })
  assert.equal(model.context, undefined)
  const enabled = panel.popoverModel(payload, tRu, false, { canStartSession: true })
  assert.equal(enabled.actions[0].disabled, false)
  assert.equal(enabled.actions.filter((action) => action.primary).map((action) => action.key).join(','), 'build')
  assert.equal(panel.popoverModel(payload, tRu, false, {}).actions[0].disabled, true)
  assert.equal(tEn('action.session'), 'session')
  const en = panel.popoverModel(payload, tEn)
  assert.equal(en.gates[0].text, 'approved 2026-12-05')
  assert.equal(en.gates[1].text, 'report not open')
  assert.equal(en.actions[0].label, 'session')
  assert.equal(en.actions[1].label, 'switch')
  assert.equal(en.actions[2].label, 'new')
  // Отчёт добавляет ещё одно действие — тоже команда.
  const withReport = panel.popoverModel(panel.normalizePayload({ spec: '007', stage: 'sliced', report: 'r.md' }), tRu)
  assert.equal(withReport.actions.length, 7)
  assert.equal(withReport.actions[6].key, 'report')
  assert.equal(withReport.actions[6].kind, 'command')
  const verified = panel.popoverModel(panel.normalizePayload({ spec: '007', stage: 'verified' }), tRu)
  assert.equal(verified.actions.filter((action) => action.primary).map((action) => action.key).join(','), 'accept')
})

await test('панель: строка сессии второй строкой под заголовком', () => {
  const model = panel.popoverModel(panel.normalizePayload({
    spec: '010',
    sessionName: 'сессия 010',
    warnings: ['предупреждение'],
    topic: 'Тема',
  }), tRu)
  assert.deepEqual({ ...model.session }, { label: tRu('label.session'), value: 'сессия 010' })
  assert.equal(model.context, undefined)
  // Пустое имя сессии — локаль «нет».
  const empty = panel.popoverModel(panel.normalizePayload({ spec: '010' }), tRu)
  assert.deepEqual({ ...empty.session }, { label: tRu('label.session'), value: tRu('label.empty') })
  // Разметка: строка сессии идёт сразу после шапки и выше разделов (sections).
  const elementAt = clientSource.indexOf("const element = h('div'")
  const headAt = clientSource.indexOf("key: 'session-row'")
  const sectionsAt = clientSource.indexOf('...sections,')
  assert.ok(elementAt > 0, 'нет корневого элемента попапа')
  assert.ok(headAt > elementAt, 'нет строки сессии в попапе')
  assert.ok(sectionsAt > headAt, 'строка сессии не выше предупреждений и фактов')
  assert.equal(clientSource.includes("key: 'context'"), false, 'блок context остался в попапе')
})

await test('панель: список спек, пустой снимок и иконка refresh', () => {
  // Снимок без массива: пустой список, а не падение.
  assert.equal(panel.normalizePayload({ specs: 'x' }).specs.length, 0)
  const specs = panel.normalizePayload({
    specs: [
      { id: '010', topic: 'текущая', stage: 'sliced', status: 'Draft', done: false },
      { id: '009', topic: 42, stage: 'verified', status: 'Draft', done: false },
      { id: '005', topic: 'завершённая', stage: 'completed', status: 'Completed', done: true },
      { topic: 'без номера', stage: 'draft' },
    ],
  }).specs
  assert.equal(Array.from(specs, (spec) => spec.id).join(','), '010,009,005')
  assert.equal(specs[1].topic, '42', 'поля приводятся к строкам')
  assert.equal(specs[2].done, true)
  assert.equal(specs[0].done, false)
  // Порядок даёт host: незавершённые по убыванию, затем последняя завершённая.
  const model = panel.popoverModel({ specs }, tRu)
  assert.equal(Array.from(model.picker.specs, (spec) => spec.id).join(','), '010,009,005')
  assert.equal(model.picker.empty, false)
  assert.equal(panel.popoverModel({}, tRu).picker.empty, true)
  assert.equal(panel.popoverModel({ specs: [] }, tRu).picker.empty, true)
  // Обновление PROJECT.md — иконка в предупреждении, а не строка действий.
  const warned = panel.popoverModel({
    spec: '010',
    warnings: ['PROJECT.md сверх бюджета'],
  }, tRu)
  assert.equal(warned.actions.some((action) => action.key === 'refresh'), false)
  assert.equal(warned.context, undefined)
  assert.equal(warned.session.value, tRu('label.empty'))
  assert.match(clientSource, /warning\.includes\('PROJECT\.md'\)/)
  assert.match(clientSource, /\/dspec project refresh/)
  assert.match(clientSource, /autoFocus: true/)
  assert.match(clientSource, /\/dspec switch \$\{spec\.id\}/)
  assert.match(clientSource, /\/dspec new \$\{topic\}/)
})

await test('панель: ряд действий в одну строку с горизонтальной прокруткой', () => {
  const { actions, actionsRow, button, buttonPrimary } = panel.styles
  assert.equal(actions.display, 'flex')
  assert.equal(actions.marginTop, '8px')
  assert.equal(actions.overflowX, 'auto')
  assert.equal(actions.overflowY, 'hidden')
  assert.equal(actions.scrollbarWidth, 'none')
  // Внутренний ряд прижимается вправо автоотступом: при переполнении отступ
  // становится нулём, и прокрутка начинается с первой кнопки (AC-007).
  assert.equal(actionsRow.display, 'flex')
  assert.equal(actionsRow.gap, '4px')
  assert.equal(actionsRow.marginLeft, 'auto')
  assert.equal(actionsRow.flex, '0 0 auto')
  for (const style of [button, buttonPrimary]) {
    assert.equal(style.padding, '2px 6px')
    assert.equal(style.whiteSpace, 'nowrap')
    assert.equal(style.flex, '0 0 auto')
  }
  // Кнопка disabled: атрибут, без подмены title.
  assert.match(clientSource, /disabled: action\.disabled === true/)
  assert.match(clientSource, /if \(action\.kind === 'session'\)/)
  assert.match(clientSource, /styles\.actionsRow/)
})

await test('панель: словари ru и en совпадают по ключам', () => {
  const ruKeys = Object.keys(panel.dictionaries.ru).sort()
  const enKeys = Object.keys(panel.dictionaries.en).sort()
  assert.deepEqual(ruKeys, enKeys)
  for (const key of ['action.switch', 'action.newSpec', 'action.back', 'prompt.newSpec', 'action.refreshShort', 'action.refreshTitle']) {
    assert.ok(ruKeys.includes(key), `нет ключа ${key}`)
  }
  assert.equal(ruKeys.includes('action.refresh'), false, 'длинный action.refresh удалён')
  assert.equal(panel.dictionaries.ru['action.session'], 'сессия')
  assert.equal(panel.dictionaries.en['action.session'], 'session')
  assert.equal(panel.dictionaries.ru['action.newSpec'], 'new')
  assert.equal(panel.dictionaries.en['action.newSpec'], 'new')
  assert.equal(panel.dictionaries.ru['gate.reportMissing'], 'отчёт не открыт')
  assert.equal(panel.dictionaries.en['gate.reportMissing'], 'report not open')
  assert.equal(panel.dictionaries.ru['action.refreshShort'], '↻')
  assert.equal(panel.dictionaries.en['prompt.newSpec'], 'which spec do we start?')
})

await test('панель: неполный снимок не роняет попап', () => {
  const empty = panel.normalizePayload({})
  assert.equal(empty.gates.gate1, 'pending')
  assert.equal(empty.warnings.length, 0)
  const model = panel.popoverModel({}, tRu)
  assert.equal(model.hasSpec, false)
  assert.equal(model.progress, null)
  assert.equal(model.session.value, 'нет')
  assert.equal(model.header.tone, 'neutral')
})

await test('панель: светофор стадии — тон, форма и подсказка', () => {
  const headerOf = (stage) => panel.popoverModel(panel.normalizePayload({ spec: '011', stage }), tRu).header
  const stages = ['draft', 'planned', 'sliced', 'reopened', 'approved', 'implemented', 'verified', 'completed']
  assert.deepEqual(
    stages.map((stage) => headerOf(stage).tone),
    ['neutral', 'neutral', 'warn', 'warn', 'active', 'active', 'warn', 'ok'],
  )
  const shapes = ['draft', 'sliced', 'approved', 'implemented', 'verified', 'completed']
  assert.deepEqual(
    shapes.map((stage) => headerOf(stage).shape),
    ['dot', 'dot', 'pulse', 'pulse', 'ring-gap', 'ring-solid'],
  )
  // Предупреждения не красят точку: решение принимает стадия (FR-004).
  const warned = panel.popoverModel(panel.normalizePayload({
    spec: '011', stage: 'completed', warnings: ['x'],
  }), tRu)
  assert.equal(warned.header.tone, 'ok')
  // Ошибка опроса важнее стадии.
  const failed = panel.popoverModel(panel.normalizePayload({ spec: '011', stage: 'completed' }), tRu, true)
  assert.equal(failed.header.tone, 'error')
  // Подсказка различает ожидание приёмки, запуска и черновик.
  assert.equal(headerOf('verified').hint, 'стадия: ждёт приёмки')
  assert.equal(headerOf('draft').hint, 'стадия: черновик')
  assert.equal(headerOf('sliced').hint, 'стадия: ждёт запуска')
  assert.equal(headerOf('approved').hint, 'стадия: идут работы')
  assert.equal(headerOf('completed').hint, 'стадия: закрыто')
  assert.equal(panel.popoverModel(panel.normalizePayload({}), tRu, true).header.hint, 'нет данных')
  // Неизвестная стадия не роняет панель.
  assert.equal(headerOf('unknown').tone, 'neutral')
  // Закрытая спека показывает Status Completed (AC-014).
  const completed = panel.popoverModel(panel.normalizePayload({
    spec: '011', stage: 'completed', status: 'Completed',
  }), tRu)
  assert.equal(completed.header.status, 'Completed')
})

await test('панель: точка светофора — формы и пульсация с reduce-motion', () => {
  assert.match(panel.panelCss, /\.dspec-dot-pulse\{animation:dspec-dot-pulse/)
  assert.match(panel.panelCss, /@keyframes dspec-dot-pulse\{0%,100%\{opacity:1\}50%\{opacity:\.4\}\}/)
  assert.match(panel.panelCss, /\.dspec-dot-ring-gap\{outline:1\.5px solid currentColor;outline-offset:1px\}/)
  assert.match(panel.panelCss, /\.dspec-dot-ring-solid\{box-shadow:0 0 0 1\.5px currentColor\}/)
  assert.match(panel.panelCss, /prefers-reduced-motion: reduce\)\{\.dspec-dot-pulse\{animation:none\}\}/)
  assert.equal(panel.styles.dot.width, '7px')
  assert.equal(clientSource.includes('className: `dspec-dot dspec-dot-${model.header.shape}`'), true)
  assert.equal(clientSource.includes("'aria-label': model.header.hint"), true)
})

await test('панель: гейты — жирные подписи с цветом, без отметок', () => {
  const model = panel.popoverModel(panel.normalizePayload({
    spec: '011',
    stage: 'sliced',
    gates: { gate1: 'approved', gate1At: '2026-12-05', gate2: 'pending' },
  }), tRu)
  // Отметок «✓» и «○» больше нет: только текст, тон и подсказка.
  assert.equal(model.gates[0].mark, undefined)
  assert.equal(model.gates[0].icon, undefined)
  assert.equal(model.gates[0].tone, 'ok')
  assert.equal(model.gates[0].title, 'Г1: одобрен 2026-12-05')
  assert.equal(model.gates[1].tone, 'neutral')
  assert.equal(model.gates[1].text, 'отчёт не открыт')
  assert.equal(model.gates[1].title, 'Г2: отчёт не открыт')
  // Устаревшее одобрение красит Г1, сбой опроса — обе подписи (AC-007).
  const staleApproval = panel.popoverModel(panel.normalizePayload({
    spec: '011',
    stage: 'implemented',
    gates: { gate1: 'approved', gate1At: '2026-12-05', gate2: 'pending' },
    warnings: ['одобрение устарело: артефакты менялись'],
  }), tRu)
  assert.equal(staleApproval.gates[0].tone, 'error')
  assert.equal(staleApproval.gates[1].tone, 'neutral')
  const failedGates = panel.popoverModel(panel.normalizePayload({
    spec: '011', stage: 'sliced', gates: { gate1: 'approved' },
  }), tRu, true)
  assert.equal(failedGates.gates[0].tone, 'error')
  assert.equal(failedGates.gates[1].tone, 'error')
  assert.equal(clientSource.includes("'aria-label': gate.title"), true)
  assert.equal(panel.styles.gateLabel.fontWeight, 600)
  assert.equal(panel.styles.gateLabel.whiteSpace, 'nowrap')
  assert.equal(panel.styles.headerGates.flex, '0 0 auto')
  assert.equal(panel.styles.headerText.minWidth, 0)
  // Блока «Гейты» в разметке попапа больше нет.
  assert.equal(clientSource.includes("key: 'gates'"), false)
  assert.match(clientSource, /model\.gates\.map\(\(gate\) => h\('span'/)
})

await test('панель: проверки уходят в предупреждения, порядок блоков', () => {
  const model = panel.popoverModel(panel.normalizePayload({
    spec: '011', stage: 'draft', topic: 'Тема', checks: 'спека не заполнена',
  }), tRu)
  assert.equal(model.warnings.items.includes('проверки: спека не заполнена'), true)
  assert.equal(model.warnings.more, 0)
  // Без предупреждений и проверок блок пуст — разделитель не рисуется (AC-004).
  const clean = panel.popoverModel(panel.normalizePayload({ spec: '011', stage: 'sliced' }), tRu)
  assert.equal(clean.warnings.items.length, 0)
  assert.match(clientSource, /if \(model\.warnings\.items\.length > 0\)/)
  // В разметке факты идут выше предупреждений, разделитель — у блока предупреждений.
  const factsAt = clientSource.indexOf("key: 'facts'")
  const warnAt = clientSource.indexOf("key: 'warn'")
  assert.ok(factsAt > 0 && warnAt > 0 && factsAt < warnAt)
  assert.match(clientSource, /styles\.warn, \.\.\.styles\.divider/)
})

await test('панель: сбой опроса сохраняет прежний снимок', () => {
  const payload = panel.normalizePayload({ spec: '007-praki', status: 'Draft' })
  assert.equal(panel.summaryText(payload, tRu, true), '007 · Draft · нет данных')
  const model = panel.popoverModel(payload, tRu, true)
  assert.equal(model.header.tone, 'error')
  assert.equal(model.header.stale, true)
})

await test('панель: последний ответ побеждает, действие перезапрашивает снимок', () => {
  assert.equal(typeof panel.pickLatest, 'function')
  // Старый ответ с меньшим номером не перезаписывает более свежий снимок.
  const fresh = { payload: { spec: '010' }, stale: false, error: '', seq: 2 }
  const older = panel.pickLatest(fresh, 1, { payload: { spec: '009' }, stale: false, error: '' })
  assert.equal(older, fresh)
  assert.equal(older.payload.spec, '010')
  assert.equal(older.seq, 2)
  // Новый ответ применяется и запоминает свой номер.
  const next = panel.pickLatest(fresh, 3, { payload: { spec: '011' }, stale: false, error: '' })
  assert.equal(next.payload.spec, '011')
  assert.equal(next.seq, 3)
  // Первый ответ применяется к пустому состоянию.
  const first = panel.pickLatest({ payload: null, stale: false, error: '' }, 1, { payload: { spec: '009' }, stale: false, error: '' })
  assert.equal(first.payload.spec, '009')
  assert.equal(first.seq, 1)
  // Ошибка сохраняет снимок и тоже не откатывает номер назад.
  const failed = panel.pickLatest(next, 4, { payload: next.payload, stale: true, error: 'HTTP 500' })
  assert.equal(failed.payload.spec, '011')
  assert.equal(failed.stale, true)
  assert.equal(failed.seq, 4)
  assert.equal(panel.pickLatest(failed, 3, { payload: { spec: '009' }, stale: false, error: '' }).payload.spec, '011')
  // AC-019: счётчик запроса растёт, а действия вызывают внеочередной перезапрос.
  assert.match(clientSource, /requestSeq\.current \+= 1/)
  assert.match(clientSource, /seq === requestSeq\.current/)
  assert.match(clientSource, /setView\(\(current\) => pickLatest\(current, seq,/)
  const reloads = clientSource.match(/reloadRef\.current\?\.\(\)/g) ?? []
  assert.ok(reloads.length >= 2, `перезапрос после действия не найден: ${reloads.length}`)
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
