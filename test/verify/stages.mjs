/**
 * Пять стадий жизненного цикла: переходы stageFromFiles и deriveStage.
 * Миграция значений (normalizeStage) проверяется в state.mjs.
 */

import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { allTasksDone, createSpec, deriveStage, markSpecCompleted, STAGES, stageFromFiles } from '../../lib/state.js'
import { nextStepFor, stageWithReport } from '../../lib/index.js'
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
}
