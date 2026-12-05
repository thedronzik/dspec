/**
 * Роутер: стадии, следующий шаг и проверки артефактов.
 * stageOf, nextStep, contextSectionText, buildStep, machineChecks, checksFor.
 */

import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { createSpec, deriveStage } from '../../lib/state.js'
import { STAGE_ASSETS, nextStepFor, stageWithReport } from '../../lib/index.js'
import { buildStep, checksFor, contextSectionText, machineChecks, nextStep, stageOf } from '../../lib/router.js'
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
}
