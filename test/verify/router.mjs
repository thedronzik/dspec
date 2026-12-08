/**
 * Роутер: стадии, следующий шаг и проверки артефактов.
 * stageOf, nextStep, contextSectionText, buildStep, machineChecks, checksFor.
 */

import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { createSpec, deriveStage } from '../../lib/state.js'
import { STAGE_ASSETS, nextStepFor, stageWithReport } from '../../lib/index.js'
import { buildStep, checksFor, commandForStage, commandForStep, contextSectionText, machineChecks, NEXT_STEPS, nextStep, specGaps, STAGE_COMMAND, stageOf, STAGES } from '../../lib/router.js'
import { GOOD_SPEC } from './checks.mjs'

/**
 * Набор тестов: stageOf, nextStep, contextSectionText, buildStep, machineChecks, checksFor.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({ test, tmp }) {
  await test('contextSectionText: активная спека даёт путь и стабильную подсказку', async () => {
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
    // Секция висит в системном промпте каждый ход: держим её короткой.
    assert.ok(text.length <= 400, `contextSectionText: ${text.length} символов, лимит 400`)
    assert.match(text, /001-aktivnaya-speka/)
    assert.match(text, /Стадию и следующий шаг/)
    assert.match(text, /\/dspec status/)
    assert.doesNotMatch(text, /стадия `/)
    // Открытый вопрос не меняет путь спеки в системной секции.
    await writeFile(path.join(spec.specDir, 'functional-spec.md'),
      '# Functional Specification: Активная спека\n\n- **Status:** Draft\n\nFR-001 — требование.\nAC-001 — When да, then нет.\n\n- Поле X? [NEEDS CLARIFICATION: какое поле X]\n')
    const withQuestion = contextSectionText({ workspace })
    assert.equal(withQuestion, text)
    // Смена спеки меняет путь, но не стадию: путь — единственная mutable-часть.
    const second = await createSpec(workspace, 'context/spec', 'Другая спека', '# {{TOPIC}}')
    await writeFile(path.join(workspace, '.dspec', 'state.json'), JSON.stringify({ spec: second.dir }))
    const other = contextSectionText({ workspace })
    assert.match(other, /002-drugaya-speka/)
    assert.doesNotMatch(other, /стадия `/)
  })

  await test('contextSectionText: читает state.json спеки, а не указатель сессии', async () => {
    const workspace = path.join(tmp, 'ws-context-spec-state')
    await mkdir(path.join(workspace, '.dspec', 'sessions'), { recursive: true })
    const spec = await createSpec(workspace, 'context/spec', 'Состояние', '# {{TOPIC}}')
    await writeFile(path.join(spec.specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n  - [ ] T-001 — тест [Agent: reviewer]\n')
    await writeFile(path.join(spec.specDir, 'state.json'), JSON.stringify({ stage: 'approved' }))
    await writeFile(path.join(workspace, '.dspec', 'sessions', 'sess.json'), JSON.stringify({ spec: spec.dir }))
    const text = contextSectionText({ workspace, stateFile: '.dspec/sessions/sess.json' })
    // Путь активной спеки виден, стадия — нет.
    assert.match(text, /001-sostoyanie/)
    assert.doesNotMatch(text, /`approved`|стадия `working`/)
  })

  await test('contextSectionText: закрытая спека (done) не попадает в контекст', async () => {
    const workspace = path.join(tmp, 'ws-context-done')
    await mkdir(path.join(workspace, '.dspec'), { recursive: true })
    const spec = await createSpec(workspace, 'context/spec', 'Закрытая', '# {{TOPIC}}')
    await writeFile(path.join(spec.specDir, 'functional-spec.md'), '# Functional Specification: Закрытая\n\n- **Status:** Completed\n')
    await writeFile(path.join(workspace, '.dspec', 'state.json'), JSON.stringify({ spec: spec.dir, stage: 'done' }))
    assert.equal(contextSectionText({ workspace }), '')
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
    assert.deepEqual(Object.keys(STAGE_ASSETS).sort(), ['build', 'opinion', 'plan', 'verify'])
    assert.equal(STAGE_ASSETS.verify.template, 'verification-report.md')
    assert.equal(STAGE_ASSETS.opinion.prompt, 'opinion.md')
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

  // --- Спека 024: причина и команда называются явно (FR-002, FR-003) ---

  await test('AC-005/FR-003: NEXT_STEPS.draft называет /dspec plan', () => {
    // draft закрывается ровно одной командой — рычагом стадии (FR-003).
    assert.equal(NEXT_STEPS.draft.step, 'spec')
    assert.match(NEXT_STEPS.draft.text, /\/dspec plan/)
    assert.equal(nextStep('draft').text, NEXT_STEPS.draft.text)
    assert.equal(commandForStep(nextStep('draft').step), '/dspec plan')
    // Остальные стадии команду не поменяли: их рычаги прежние.
    assert.match(NEXT_STEPS.ready.text, /\/dspec build/)
    assert.match(NEXT_STEPS.working.text, /\/dspec build/)
    assert.match(NEXT_STEPS.review.text, /\/dspec accept/)
    assert.match(NEXT_STEPS.done.text, /закрыта/)
    // Устаревшей подсказки «правка текстом или /dspec new» больше нет.
    assert.doesNotMatch(NEXT_STEPS.draft.text, /\/dspec new/)
  })

  await test('AC-007: отказ build на draft называет /dspec plan и недостающий артефакт', () => {
    const missing = buildStep('draft', false, ['technical-considerations.md'])
    assert.equal(missing.action, 'blocked')
    assert.match(missing.text, /\/dspec plan/)
    assert.match(missing.text, /technical-considerations\.md/)
    // Оба отсутствующих файла перечислены (спека 023: порядок общий с specFiles).
    const both = buildStep('draft', false, ['technical-considerations.md', 'tasks.md'])
    assert.match(both.text, /нет technical-considerations\.md, tasks\.md/)
    assert.match(both.text, /\/dspec plan/)
    // Нет файлов — проблемы проверок: отказ называет первую конкретную.
    const failed = buildStep('draft', false, [], ['functional-spec.md: AC-001 — не When …, then …'])
    assert.equal(failed.action, 'blocked')
    assert.match(failed.text, /\/dspec plan/)
    assert.match(failed.text, /AC-001/)
    // Ни файлов, ни проблем — общий текст всё равно зовёт в /dspec plan.
    assert.match(buildStep('draft').text, /\/dspec plan/)
    // quick по-прежнему одобряется: у quick плана нет по замыслу.
    assert.equal(buildStep('draft', true, ['tasks.md']).action, 'approve')
  })

  await test('specGaps: отсутствующие файлы и проблемы проверок с именем файла', () => {
    // Проблематные файлы не дублируются именем в problems, но есть в missing.
    const gaps = specGaps({ missingPlan: ['tasks.md'], problems: [], specProblems: [], tasksProblems: [], hasTasks: false })
    assert.deepEqual(gaps.missing, ['tasks.md'])
    // Отсутствующий tasks.md не повторяется проблемой «нет файла tasks.md».
    assert.deepEqual(gaps.problems, [])
    // На месте, но с провалом — проблема с адресом файла.
    const failed = specGaps({
      missingPlan: [],
      specProblems: [],
      tasksProblems: ['FR-004 не покрыт ни одним слайсом'],
      hasTasks: true,
    })
    assert.deepEqual(failed.problems, ['tasks.md: FR-004 не покрыт ни одним слайсом'])
  })

  await test('AC-005/AC-008: /dspec на draft называет причину и /dspec plan', async () => {
    const workspace = path.join(tmp, 'ws-024-draft-call')
    await mkdir(path.join(workspace, '.dspec'), { recursive: true })
    const spec = await createSpec(workspace, 'context/spec', 'Рычаг draft', '# {{TOPIC}}')
    await writeFile(path.join(spec.specDir, 'functional-spec.md'), GOOD_SPEC)
    await writeFile(path.join(workspace, '.dspec', 'state.json'), JSON.stringify({ spec: spec.dir }))
    const section = contextSectionText({ workspace })
    // Причина и команда живут в /dspec status; секция стабильна.
    assert.match(section, /Стадию и следующий шаг/)
    assert.match(section, /\/dspec status/)
    assert.doesNotMatch(section, /стадия `/)
  })

  await test('AC-008: инвариант «стадия → одна команда» для всех пяти стадий', () => {
    // Единственная таблица команд: draft → plan, ready/working → build,
    // review → accept, done → замечание обычным текстом (FR-003 спеки 024).
    assert.deepEqual(STAGE_COMMAND, {
      draft: '/dspec plan',
      ready: '/dspec build',
      working: '/dspec build',
      review: '/dspec accept',
      done: '/dspec <замечание>',
    })
    // Последний шаг статуса называет ту же команду, что и инвариант.
    for (const stage of STAGES) {
      const text = `${nextStepFor(stage).text} ${nextStep(stage).text}`
      if (stage === 'done') continue
      const command = commandForStage(stage)
      assert.ok(text.includes(command) || commandForStep(nextStep(stage).step) === command,
        `стадия ${stage}: подсказка не называет ${command}: ${text}`)
      assert.equal(commandForStep(nextStep(stage).step), command, `стадия ${stage}: шаг и стадия расходятся`)
    }
    // /dspec на draft печатает ровно /dspec plan — и в строке шага, и в списке действий.
    assert.equal(commandForStep(nextStepFor('draft', true, false).step), '/dspec plan')
    assert.equal(commandForStep(nextStepFor('draft', true, false, ['tasks.md']).step), '/dspec plan')
    // Неизвестный шаг не угадывается: общая подсказка статуса.
    assert.equal(commandForStep('нет-такого'), '/dspec')
  })
}
