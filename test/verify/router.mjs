/**
 * Роутер: стадии, следующий шаг и проверки артефактов.
 * stageOf, nextStep, contextSectionText, buildStep, machineChecks, checksFor.
 */

import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { createSpec, deriveStage } from '../../lib/state.js'
import { STAGE_ASSETS, nextStepFor, stageWithReport } from '../../lib/index.js'
import { buildStep, checksFor, contextSectionText, machineChecks, NEXT_STEPS, nextStep, stageOf, STAGES } from '../../lib/router.js'
import { GOOD_SPEC } from './checks.mjs'

/**
 * Набор тестов: stageOf, nextStep, contextSectionText, buildStep, machineChecks, checksFor.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({ test, tmp }) {
  await test('contextSectionText: активная спека даёт путь и стадию', async () => {
    const workspace = path.join(tmp, 'ws-context')
    await mkdir(path.join(workspace, '.dspec'), { recursive: true })
    const spec = await createSpec(workspace, 'context/spec', 'Активная спека', '# {{TOPIC}}')
    await writeFile(
      path.join(spec.specDir, 'functional-spec.md'),
      '# Functional Specification: Активная спека\n\n- **Status:** Draft\n\nFR-001 — требование.\nAC-001 — When да, then нет.\n',
    )
    // Полный набор артефактов проходит проверки — спека готова (FR-003).
    await writeFile(path.join(spec.specDir, 'technical-considerations.md'), '# tech')
    await writeFile(
      path.join(spec.specDir, 'tasks.md'),
      '- [ ] **Slice 1: работа и тест [FR-001]**\n  - [ ] T-001 — сделать [Agent: coder]\n  - [ ] T-002 — тест [Agent: reviewer]\n',
    )
    await writeFile(path.join(workspace, '.dspec', 'state.json'), JSON.stringify({ spec: spec.dir, stage: 'draft' }))
    const text = contextSectionText({ workspace })
    assert.match(text, /001-aktivnaya-speka/)
    assert.match(text, /стадия `ready`/)
    assert.match(text, /Следующий шаг/)
    // Открытый вопрос к пользователю возвращает спеку в черновик, и шаг его называет.
    await writeFile(path.join(spec.specDir, 'functional-spec.md'),
      '# Functional Specification: Активная спека\n\n- **Status:** Draft\n\nFR-001 — требование.\nAC-001 — When да, then нет.\n\n- Поле X? [NEEDS CLARIFICATION: какое поле X]\n')
    const withQuestion = contextSectionText({ workspace })
    assert.match(withQuestion, /стадия `draft`/)
    assert.match(withQuestion, /Следующий шаг: ответить на открытые вопросы/)
  })

  await test('contextSectionText: читает state.json спеки, а не указатель сессии', async () => {
    const workspace = path.join(tmp, 'ws-context-spec-state')
    await mkdir(path.join(workspace, '.dspec', 'sessions'), { recursive: true })
    const spec = await createSpec(workspace, 'context/spec', 'Состояние', '# {{TOPIC}}')
    await writeFile(path.join(spec.specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n  - [ ] T-001 — тест [Agent: reviewer]\n')
    await writeFile(path.join(spec.specDir, 'state.json'), JSON.stringify({ stage: 'approved' }))
    await writeFile(path.join(workspace, '.dspec', 'sessions', 'sess.json'), JSON.stringify({ spec: spec.dir }))
    const text = contextSectionText({ workspace, stateFile: '.dspec/sessions/sess.json' })
    // Старое approved в state.json спеки читается как working.
    assert.match(text, /стадия `working`/)
    assert.doesNotMatch(text, /`approved`/)
  })

  await test('contextSectionText: без активной спеки — пустая строка', () => {
    assert.equal(contextSectionText({ workspace: path.join(tmp, 'ws-context-empty') }), '')
  })

  await test('machineChecks: шаблон не проходит', async () => {
    const workspace = path.join(tmp, 'ws-checks-template')
    await mkdir(workspace, { recursive: true })
    const template = await readFile(new URL('../../templates/functional-spec.md', import.meta.url), 'utf8')
    const spec = await createSpec(workspace, 'context/spec', 'Шаблонная спека', template)
    const checks = machineChecks(spec.specDir)
    assert.equal(checks.ok, false)
    assert.ok(checks.problems.some((problem) => /незаполненные заготовки/.test(problem)), checks.problems.join('; '))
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

  await test('stageOf: draft → ready по готовности артефактов', async () => {
    const workspace = path.join(tmp, 'ws-stageof')
    await mkdir(workspace, { recursive: true })
    const spec = await createSpec(workspace, 'context/spec', 'Стадии роутера', '# {{TOPIC}}')
    assert.equal(await stageOf(spec.specDir, {}), 'draft')
    // Техрешение без задач — всё ещё draft: план работ не готов.
    await writeFile(path.join(spec.specDir, 'technical-considerations.md'), '# tech')
    assert.equal(await stageOf(spec.specDir, {}), 'draft')
    // Непустого tasks.md мало (FR-003): нужны проходящие проверки спек и задач.
    await writeFile(path.join(spec.specDir, 'functional-spec.md'), GOOD_SPEC)
    await writeFile(
      path.join(spec.specDir, 'tasks.md'),
      '- [ ] **Slice 1: схема и тест [FR-001,FR-002,FR-003]**\n  - [ ] T-001 — схема [Agent: coder]\n  - [ ] T-002 — тест [Agent: reviewer]\n',
    )
    assert.equal(await stageOf(spec.specDir, {}), 'ready')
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

  await test('маршрутизация STAGE_ASSETS и NEXT_STEPS: пять стадий', () => {
    assert.equal(nextStepFor('draft', false).step, 'spec')
    assert.equal(nextStepFor('ready').step, 'gate1')
    assert.equal(nextStepFor('working').step, 'implement')
    assert.equal(nextStepFor('review').step, 'gate2')
    assert.equal(nextStepFor('done').step, 'done')
    // NEXT_STEPS покрывает ровно пять стадий: старых веток нет.
    assert.deepEqual(Object.keys(NEXT_STEPS).sort(), ['done', 'draft', 'ready', 'review', 'working'])
    assert.deepEqual([...STAGES].sort(), ['done', 'draft', 'ready', 'review', 'working'])
    assert.deepEqual(Object.keys(STAGE_ASSETS).sort(), ['build', 'plan', 'verify'])
    assert.equal(STAGE_ASSETS.verify.template, 'verification-report.md')
    assert.equal('template' in STAGE_ASSETS.build, false)
  })

  await test('жизненный цикл: ready → working → review → done', async () => {
    const workspace = path.join(tmp, 'ws-lifecycle')
    await mkdir(workspace, { recursive: true })
    const spec = await createSpec(workspace, 'context/spec', 'Цикл', '# {{TOPIC}}')
    await writeFile(path.join(spec.specDir, 'functional-spec.md'), GOOD_SPEC)
    await writeFile(path.join(spec.specDir, 'technical-considerations.md'), '# tech')
    const tasksFile = path.join(spec.specDir, 'tasks.md')
    await writeFile(tasksFile, '- [ ] **Slice 1: схема и тест [FR-001,FR-002,FR-003]**\n  - [ ] T-001 — миграция [Agent: coder]\n  - [ ] T-002 — тест [Agent: reviewer]\n')
    assert.equal(await deriveStage(spec.specDir, {}), 'ready')
    assert.equal(nextStepFor(await deriveStage(spec.specDir, {})).step, 'gate1')
    // Одобрение объёма: /dspec build пишет working.
    const state = { stage: 'working', approvedAt: '2026-12-06T09:00:00.000Z' }
    assert.equal(await deriveStage(spec.specDir, state), 'working')
    assert.equal(nextStepFor(await deriveStage(spec.specDir, state)).step, 'implement')
    await writeFile(tasksFile, '- [x] **Slice 1: схема и тест [FR-001,FR-002,FR-003]**\n  - [x] T-001 — миграция [Agent: coder]\n  - [x] T-002 — тест [Agent: reviewer]\n')
    // Задачи закрыты, отчёта нет — работы идут.
    assert.equal(await deriveStage(spec.specDir, state), 'working')
    await writeFile(path.join(spec.specDir, 'verification-report.md'), '# Verification Report\n')
    assert.equal(stageWithReport(await deriveStage(spec.specDir, state), true), 'review')
    assert.equal(await deriveStage(spec.specDir, state), 'review')
    assert.equal(nextStepFor('review').step, 'gate2')
    // Приёмка: /dspec accept пишет done.
    assert.equal(await deriveStage(spec.specDir, { ...state, stage: 'done' }), 'done')
    assert.equal(nextStepFor('done').step, 'done')
  })

  await test('stageWithReport: готовый отчёт поднимает до review, done остаётся done', () => {
    assert.equal(stageWithReport('working', false), 'working')
    assert.equal(stageWithReport('working', true), 'review')
    assert.equal(stageWithReport('ready', true), 'review')
    assert.equal(stageWithReport('done', true), 'done')
    assert.equal(stageWithReport('draft', true), 'review')
    // Старые значения приводятся к пяти стадиям, а не проходят как есть.
    assert.equal(stageWithReport('completed', true), 'done')
    assert.equal(stageWithReport('approved', true), 'review')
  })

  await test('v2: стадии plan и build зарегистрированы', () => {
    assert.equal(STAGE_ASSETS.plan.prompt, 'plan.md')
    assert.equal(STAGE_ASSETS.build.prompt, 'build.md')
    assert.equal('template' in STAGE_ASSETS.plan, false, 'plan не создаёт plan.md')
  })

  await test('build идемпотентен: маршрут зависит от стадии', () => {
    // Готовой спеки нет — blocked; quick идёт в approve.
    assert.equal(buildStep('draft').action, 'blocked')
    assert.equal(buildStep('draft', true).action, 'approve')
    // Ждёт Г1 — одобрение и работы.
    assert.equal(buildStep('ready').action, 'approve')
    // Работы идут.
    assert.equal(buildStep('working').action, 'implement')
    // Проверено — дальше приёмка.
    assert.equal(buildStep('review').action, 'done')
    assert.match(buildStep('review').text, /результат проверен — дальше \/dspec accept/)
    assert.equal(buildStep('done').action, 'done')
    // Неизвестное значение не роняет команду.
    assert.equal(buildStep('нет-такой').action, 'blocked')
    // Старые имена стадий не проходят мимо новой модели.
    assert.equal(buildStep('sliced').action, 'approve')
    assert.equal(buildStep('approved').action, 'implement')
    assert.equal(buildStep('completed').action, 'done')
  })
}
