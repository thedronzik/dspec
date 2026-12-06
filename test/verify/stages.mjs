/**
 * Пять стадий жизненного цикла: переходы stageFromFiles и deriveStage.
 * Миграция значений (normalizeStage) проверяется в state.mjs.
 */

import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { allTasksDone, createSpec, deriveStage, markSpecCompleted, specFiles, STAGES, stageFromFiles, stateForSpec } from '../../lib/state.js'
import { DEFAULTS, nextStepFor, stageWithReport } from '../../lib/index.js'
import { contextSectionText } from '../../lib/router.js'
import { createCommandContext } from '../../lib/commands/context.js'
import { commandHost, workspaceWithSpec } from './accept-stale.mjs'
import { GOOD_SPEC, specWithFrs } from './checks.mjs'

/** Покрытие FR в слайсе: `FR-001,FR-002,…`. */
function frList(count) {
  return Array.from({ length: count }, (_, index) => `FR-${String(index + 1).padStart(3, '0')}`).join(',')
}

/**
 * Чистые артефакты: спека с тремя FR, техспека и слайс, покрывающий их (FR-003).
 * Возвращает покрытие — его же используют задачи, которые переписывают слайс.
 */
async function writeCleanArtifacts(specDir) {
  await writeFile(path.join(specDir, 'functional-spec.md'), specWithFrs(3))
  await writeFile(path.join(specDir, 'technical-considerations.md'), '# tech')
  await writeFile(path.join(specDir, 'tasks.md'), `- [ ] **Slice 1: работа и тест [${frList(3)}]**\n  - [ ] T-001 — тест [Agent: reviewer]\n`)
  return frList(3)
}

/**
 * Набор тестов: переходы стадий, quick-спека и приёмка артефактом.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({ test, tmp }) {
  await test('stageFromFiles: переходы draft → ready → working → review → done', () => {
    const tasks = '- [ ] **Slice 1: x [FR-001]**\n  - [ ] T-001 — y\n'
    const tasksDone = '- [x] **Slice 1: x [FR-001]**\n  - [x] T-001 — y\n'
    // Готовность артефактов (FR-003): проверки прошли, техспека есть, вопросов нет.
    const readyFiles = { hasTasks: true, hasTech: true, tasksText: tasks, specOk: true, tasksOk: true }
    // Нет задач — draft; техрешение без задач стадию не поднимает.
    assert.equal(stageFromFiles({}), 'draft')
    assert.equal(stageFromFiles({ hasTech: true }), 'draft')
    // Задачи есть и проверки прошли, одобрения нет — ready (ждёт Г1).
    assert.equal(stageFromFiles(readyFiles), 'ready')
    for (const stage of ['draft', 'ready', 'sliced', 'reopened']) {
      assert.equal(stageFromFiles({ ...readyFiles, state: { stage } }), 'ready', stage)
    }
    // Одобрено, задачи открыты — working: approved/implemented читаются как working.
    for (const stage of ['working', 'approved', 'implemented']) {
      assert.equal(stageFromFiles({ ...readyFiles, state: { stage } }), 'working', stage)
    }
    // Отчёт при незакрытых задачах работы не закрывает.
    assert.equal(stageFromFiles({ ...readyFiles, state: { stage: 'working' }, hasReport: true }), 'working')
    // Задачи закрыты и отчёт свежий — review; отчёт устарел — работа идёт.
    const doneFiles = { ...readyFiles, tasksText: tasksDone, hasReport: true }
    assert.equal(stageFromFiles({ ...doneFiles, state: { stage: 'working' } }), 'review')
    assert.equal(stageFromFiles({ ...doneFiles, state: { stage: 'working' }, reportFresh: false }), 'working')
    // Принято — done, что бы ни лежало на диске (старое completed читается как done).
    for (const stage of ['done', 'completed']) {
      assert.equal(stageFromFiles({ ...readyFiles, state: { stage } }), 'done', stage)
    }
    assert.equal(stageFromFiles({ ...readyFiles, specStatus: 'Completed' }), 'done')
    // review из состояния не понижается правкой файлов: решение человека сильнее.
    assert.equal(stageFromFiles({ ...readyFiles, state: { stage: 'review' } }), 'review')
    // quick: файла задач нет — свежий отчёт с проверкой AC закрывает работы.
    // Режим задаётся явно (FR-005): молчаливое «нет tasks.md — значит quick»
    // пропускало не-quick спеку без плана в review (AC-009, спека 021).
    assert.equal(stageFromFiles({ quick: true, state: { stage: 'working' }, hasReport: true }), 'review')
    // Та же спека без режима quick — план неполный, работы не закрыты: draft.
    assert.equal(stageFromFiles({ state: { stage: 'working' }, hasReport: true }), 'working')
    // Подготовка ещё не закончена: ни задач, ни отчёта — draft, а не ready.
    assert.equal(stageFromFiles({ state: { stage: 'draft' } }), 'draft')
    // Непустой файл задач без прошедших проверок — тоже draft (FR-003).
    assert.equal(stageFromFiles({ hasTasks: true, tasksText: tasks }), 'draft')
    assert.equal(stageFromFiles({ ...readyFiles, specOk: false }), 'draft')
    assert.equal(stageFromFiles({ ...readyFiles, tasksOk: false }), 'draft')
    assert.equal(stageFromFiles({ ...readyFiles, hasTech: false }), 'draft')
    assert.equal(stageFromFiles({ ...readyFiles, hasOpenQuestions: true }), 'draft')
    // Все стадии — из пяти: другого значения машина не отдаёт.
    for (const raw of ['planned', 'sliced', 'reopened', 'approved', 'implemented', 'verified', 'completed', 'x']) {
      assert.ok(STAGES.includes(stageFromFiles({ ...readyFiles, state: { stage: raw } })), raw)
    }
  })

  await test('deriveStage: Status Completed в артефакте сильнее открытых задач', async () => {
    const workspace = path.join(tmp, 'ws-stages-completed')
    await mkdir(workspace, { recursive: true })
    const spec = await createSpec(workspace, 'context/spec', 'Закрыта', '# {{TOPIC}}')
    await writeFile(path.join(spec.specDir, 'functional-spec.md'), '# Спека\n\n- **Status:** Completed\n')
    await writeFile(path.join(spec.specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n  - [ ] T-001 — открыта\n')
    // Без состояния сессии стадия берётся из артефакта, даже если задача открыта.
    assert.equal(stageFromFiles({ specStatus: 'Completed', hasTasks: true, tasksText: '- [ ] T-001\n' }), 'done')
    assert.equal(await deriveStage(spec.specDir, {}), 'done')
    // Артефакт закрытой спеки сильнее потерянной/устаревшей рабочей стадии.
    assert.equal(stageFromFiles({ specStatus: 'Completed', state: { stage: 'ready' } }), 'done')
    assert.equal(await deriveStage(spec.specDir, { stage: 'completed' }), 'done')
  })

  await test('deriveStage: отчёт при открытых задачах не делает спеку review', async () => {
    const workspace = path.join(tmp, 'ws-stages-report-open')
    await mkdir(workspace, { recursive: true })
    const spec = await createSpec(workspace, 'context/spec', 'Отчёт и задачи', '# {{TOPIC}}')
    const covered = await writeCleanArtifacts(spec.specDir)
    await writeFile(path.join(spec.specDir, 'tasks.md'), `- [ ] **Slice 1: работа и тест [${covered}]**\n  - [x] T-001 — сделано [Agent: coder]\n  - [ ] T-002 — осталось [Agent: reviewer]\n`)
    await writeFile(path.join(spec.specDir, 'verification-report.md'), '# report')
    // Отчёт есть, но задача открыта: панель не должна предлагать приёмку.
    assert.equal(await deriveStage(spec.specDir, {}), 'ready')
    assert.equal(await deriveStage(spec.specDir, { stage: 'working' }), 'working')
    assert.equal(stageWithReport('working', true, allTasksDone('- [x] T-001\n- [ ] T-002\n')), 'working')
    await writeFile(path.join(spec.specDir, 'tasks.md'), `- [x] **Slice 1: работа и тест [${covered}]**\n  - [x] T-001 — сделано [Agent: coder]\n  - [x] T-002 — тест [Agent: reviewer]\n`)
    assert.equal(await deriveStage(spec.specDir, {}), 'review')
    assert.equal(await deriveStage(spec.specDir, { stage: 'working' }), 'review')
    assert.equal(stageWithReport('working', true, allTasksDone('- [x] T-001\n')), 'review')
    // Пустой tasks.md: работ в файле нет — draft, приёмку предлагать нечего.
    await writeFile(path.join(spec.specDir, 'tasks.md'), '')
    assert.equal(await deriveStage(spec.specDir, {}), 'draft')
  })

  await test('задачи [-]: перенесено на приёмку не держит стадию', async () => {
    const workspace = path.join(tmp, 'ws-stages-deferred')
    await mkdir(workspace, { recursive: true })
    const spec = await createSpec(workspace, 'context/spec', 'Перенесено', '# {{TOPIC}}')
    const covered = await writeCleanArtifacts(spec.specDir)
    const tasksText = `- [x] **Slice 1: работа и тест [${covered}]**\n  - [x] T-001 — сделано [Agent: coder]\n  - [-] T-002 — тест [Agent: reviewer]\n`
    await writeFile(path.join(spec.specDir, 'tasks.md'), tasksText)
    assert.equal(allTasksDone(tasksText), true)
    await writeFile(path.join(spec.specDir, 'verification-report.md'), '# report')
    assert.equal(await deriveStage(spec.specDir, {}), 'review')
    assert.equal(stageWithReport('working', true, allTasksDone(tasksText)), 'review')
  })

  await test('done: состояние решения сильнее текста спеки, accept ставит Completed', async () => {
    const workspace = path.join(tmp, 'ws-stages-done')
    await mkdir(workspace, { recursive: true })
    const spec = await createSpec(workspace, 'context/spec', 'Закрытая спека', '# {{TOPIC}}')
    const specFile = path.join(spec.specDir, 'functional-spec.md')
    await writeFile(specFile, '# Спека\n\n- **Status:** Draft\n')
    // done из state.json сильнее текста; старое completed читается как done.
    assert.equal(await deriveStage(spec.specDir, { stage: 'done' }), 'done')
    assert.equal(await deriveStage(spec.specDir, { stage: 'completed' }), 'done')
    assert.equal(await deriveStage(spec.specDir, {}), 'draft')
    assert.equal(nextStepFor('done').step, 'done')
    // Приёмка (accept) ставит Status: Completed в артефакте и отдаёт done.
    assert.equal(await markSpecCompleted(spec.specDir), true)
    assert.match(await readFile(specFile, 'utf8'), /Status:\**\s*Completed/)
    assert.equal(await deriveStage(spec.specDir, {}), 'done')
  })

  await test('ready без плана: draft и подсказка называет недостающий артефакт (FR-001 спеки 023)', async () => {
    const workspace = path.join(tmp, 'ws-stages-missing-plan')
    await mkdir(path.join(workspace, '.dspec'), { recursive: true })
    const spec = await createSpec(workspace, 'context/spec', 'Без плана', '# {{TOPIC}}')
    // Спека проходит механические проверки, плана нет вовсе: ни техспеки, ни tasks.md.
    await writeFile(path.join(spec.specDir, 'functional-spec.md'), GOOD_SPEC)
    // Один createdAt в state.json: стадия считается по файлам, не по истории сессии.
    const state = stateForSpec(spec.dir)
    await writeFile(path.join(spec.specDir, 'state.json'), JSON.stringify(state))
    await writeFile(path.join(workspace, '.dspec', 'state.json'), JSON.stringify(state))

    // Стадия — draft, и specFiles называет оба отсутствующих файла в общем порядке.
    const files = specFiles(spec.specDir, state)
    assert.equal(files.missingPlan.join(','), 'technical-considerations.md,tasks.md')
    assert.equal(await deriveStage(spec.specDir, state), 'draft')

    // Подсказка следующего шага называет недостающие артефакты и команду
    // `/dspec plan` — рычаг стадии draft (FR-003 спеки 024), а не build.
    const next = nextStepFor('draft', files.specOk, files.hasOpenQuestions, files.missingPlan)
    assert.equal(next.step, 'spec')
    assert.equal(next.text, 'добрать план: нет technical-considerations.md, tasks.md — /dspec plan, build на draft работы не начинает')
    // Без списка — общий текст шага: старые вызовы не изменились по смыслу и
    // тоже называют /dspec plan.
    assert.deepEqual(
      nextStepFor('draft', true, false),
      { step: 'spec', text: 'дописать артефакты так, чтобы проверки прошли: /dspec plan, build на draft работы не начинает' },
    )
    assert.equal(nextStepFor('draft', true, false, []).text, nextStepFor('draft', true, false).text)
    // Приоритет прежний: открытый вопрос объясняется раньше неполного плана.
    assert.match(nextStepFor('draft', true, true, files.missingPlan).text, /открытые вопросы/)
    assert.match(nextStepFor('draft', false, false, files.missingPlan).text, /заполнить функциональную спеку/)

    // Секция промпта: причина названа один раз, оба файла в тексте шага.
    const section = contextSectionText({ workspace })
    assert.match(section, /стадия `draft`/)
    assert.match(section, /Следующий шаг: добрать план: нет technical-considerations\.md, tasks\.md/)
    assert.equal((section.match(/technical-considerations\.md/g) ?? []).length, 1, 'причина названа дважды')

    // quick без плана: стадия как раньше, и подсказка — прежний текст.
    const quickWorkspace = path.join(tmp, 'ws-stages-missing-plan-quick')
    await mkdir(path.join(quickWorkspace, '.dspec'), { recursive: true })
    const quick = await createSpec(quickWorkspace, 'context/spec', 'Быстрая правка', '# {{TOPIC}}')
    await writeFile(
      path.join(quick.specDir, 'functional-spec.md'),
      `${GOOD_SPEC}\n- **Mode:** quick\n`,
    )
    const quickState = stateForSpec(quick.dir)
    await writeFile(path.join(quickWorkspace, '.dspec', 'state.json'), JSON.stringify(quickState))
    const quickFiles = specFiles(quick.specDir, quickState)
    assert.deepEqual(quickFiles.missingPlan, [])
    assert.equal(await deriveStage(quick.specDir, quickState), 'ready')
    assert.deepEqual(
      nextStepFor('ready', quickFiles.specOk, quickFiles.hasOpenQuestions, quickFiles.missingPlan),
      nextStepFor('ready'),
    )
    const quickSection = contextSectionText({ workspace: quickWorkspace })
    assert.match(quickSection, /стадия `ready`/)
    assert.match(quickSection, /build/)
    assert.doesNotMatch(quickSection, /technical-considerations\.md|добрать план/)
  })

  await test('подпись стадии: неполный план называет файлы, а не провал проверки задач (T-002)', async () => {
    // Спека проходит механические проверки; плана нет вовсе. У не-quick спеки
    // без `tasks.md` и техспеки `tasksOk` тоже false: подпись обязана назвать
    // отсутствующие файлы, а не «проверки задач не проходят» (FR-001, 023).
    const { dir, specDir } = await workspaceWithSpec('dspec-023-stage-label-')
    await writeFile(path.join(specDir, 'functional-spec.md'), GOOD_SPEC)
    // Один createdAt в state.json — ни стадии, ни истории сессии.
    const state = { spec: '001-demo', createdAt: '2026-12-06T09:00:00.000Z' }
    await writeFile(path.join(specDir, 'state.json'), JSON.stringify(state))
    await writeFile(path.join(dir, '.dspec', 'state.json'), JSON.stringify(state))
    assert.equal(await deriveStage(specDir, state), 'draft')

    const commandContext = createCommandContext({ ctx: { get: () => undefined }, config: { ...DEFAULTS } })
    assert.equal(
      commandContext.stageLabel(specDir, 'draft'),
      'draft (осталось: technical-considerations.md, tasks.md)',
    )
    // Тот же текст виден в ответе /dspec — строкой «Активная: … · стадия …».
    const answer = await commandHost().run(dir, '')
    assert.ok(answer.text.includes('Активная: 001-demo · стадия draft (осталось: technical-considerations.md, tasks.md)'), answer.text)
    assert.ok(answer.text.includes('Дальше: добрать план: нет technical-considerations.md, tasks.md'), answer.text)

    // Полный план, но проверка задач не прошла: прежний текст подписи остаётся,
    // потому что файлы на месте — проблема не в их отсутствии.
    await writeFile(path.join(specDir, 'technical-considerations.md'), '# tech')
    await writeFile(path.join(specDir, 'tasks.md'), '- [ ] T-001 — нет слайса\n')
    const files = specFiles(specDir)
    assert.deepEqual(files.missingPlan, [])
    assert.equal(files.tasksOk, false)
    assert.equal(commandContext.stageLabel(specDir, 'draft'), 'draft (проверки задач не проходят, build недоступен)')
    // Полный и проходящий план у `draft` — прежняя подпись «работы ещё не
    // спланированы»; у `ready` — «build доступен», как и раньше.
    await writeFile(path.join(specDir, 'tasks.md'), '- [ ] **Slice 1: схема и тест [FR-001,FR-002,FR-003]**\n  - [ ] T-001 — схема [Agent: coder]\n  - [ ] T-002 — тест [Agent: reviewer]\n')
    assert.equal(specFiles(specDir).tasksOk, true)
    assert.equal(commandContext.stageLabel(specDir, 'draft'), 'draft (спека заполнена, работы ещё не спланированы)')
    assert.equal(commandContext.stageLabel(specDir, 'ready'), 'ready (build доступен)')
  })
}
