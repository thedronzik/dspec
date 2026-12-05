/**
 * Состояние и стадии спеки.
 * сессии, deriveStage, отпечаток артефактов, одобрение и completed.
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  allTasksDone,
  createSpec,
  deriveStage,
  markSpecCompleted,
  readSessionState,
  safeSessionId,
  sessionStatePath,
  sessionStates,
  stateForSpec,
  writeSessionState,
  writeState,
} from '../../lib/state.js'
import {
  approvalIsStale,
  artifactsHash,
  buildStageMessage,
  invalidateStaleApproval,
  nextCrId,
  nextStepFor,
  stageWithReport,
} from '../../lib/index.js'
import { progress } from '../../lib/checks.js'
import { GOOD_SPEC } from './checks.mjs'
import { parseSlices } from '../../lib/markdown.js'

/**
 * Набор тестов: сессии, deriveStage, отпечаток артефактов, одобрение и completed.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({
  test, tmp }) {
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
      // Сборка этапа и запуск build после рефакторинга живут в commands/spec.js и commands/workflow.js.
      const source = [
        await readFile(new URL('../../lib/commands/spec.js', import.meta.url), 'utf8'),
        await readFile(new URL('../../lib/commands/workflow.js', import.meta.url), 'utf8'),
      ].join('\n')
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

  await test('nextCrId: нумерация по числу существующих CR', () => {
      assert.equal(nextCrId({}), 'CR-001')
      assert.equal(nextCrId({ cr: [{ id: 'CR-001' }] }), 'CR-002')
      assert.equal(nextCrId({ cr: Array.from({ length: 9 }, (_, index) => ({ id: `CR-00${index + 1}` })) }), 'CR-010')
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

  await test('completed: состояние решения сильнее текста спеки', async () => {
      const workspace = path.join(tmp, 'ws-completed')
      await mkdir(workspace, { recursive: true })
      const spec = await createSpec(workspace, 'context/spec', 'Закрытая спека', '# {{TOPIC}}')
      await writeFile(path.join(spec.specDir, 'functional-spec.md'), '# Спека\n\n- **Status:** Draft\n')
      assert.equal(await deriveStage(spec.specDir, { stage: 'completed' }), 'completed')
      assert.equal(await deriveStage(spec.specDir, {}), 'draft')
      assert.equal(nextStepFor('completed').step, 'done')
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
}