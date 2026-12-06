/**
 * Спека 021, контрольная правка: блокеры и важные пункты слепого ревью.
 *
 * A — приёмка не обходится сохранённой стадией `ready`; B — `review` невозможен
 * без техспеки; C — quick из `state.mode` виден проверкам цитаты; E — в отпечатке
 * снимается только первая `Status:`-строка; F — сброс одобрения у `done`
 * возвращает артефакт в `Draft`.
 *
 * Хелперы общие с набором `accept-stale.mjs`: он экспортирует их.
 */

import assert from 'node:assert/strict'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { artifactsHash, invalidateStaleApproval } from '../../lib/approval.js'
import { deriveStage, markSpecCompleted, readSpecState, stageFromFiles, writeSpecState } from '../../lib/state.js'
import { GOOD_SPEC } from './checks.mjs'
import { commandHost, panelHost, workspaceWithSpec, writePlan } from './accept-stale.mjs'

/**
 * Набор тестов A, B, C, E, F.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  await test('A: accept не обходится сохранённой стадией ready', async () => {
    const { dir, specDir } = await workspaceWithSpec('dspec-021-accept-saved-')
    try {
      // Свежий отчёт и закрытые задачи: stageFor даёт review, а в state.json
      // лежит устаревшее `ready`. `approvalIsStale` смотрит `state.stage`, и с
      // сохранённым ready проверка отпечатка прошла бы мимо (блокер A).
      await writePlan(specDir, { tasksDone: true })
      await writeFile(path.join(specDir, 'verification-report.md'), [
        '| FR | AC | Проверка | Доказательство | Статус |',
        '|---|---|---|---|---|',
        '| FR-001 | AC-001 | тест | `node test` → OK | PASS |',
      ].join('\n'))
      await writeSpecState(specDir, { stage: 'ready', approvedAt: '2026-12-05T09:00:00.000Z' })
      await writeFile(path.join(dir, '.dspec', 'state.json'), JSON.stringify({ spec: '001-demo', session: { id: 's1', name: 'S' } }))
      const out = await commandHost().run(dir, 'accept')
      assert.equal(out.kind, 'error', out.text)
      assert.match(out.text, /одобрение устарело/)
      assert.doesNotMatch(await readFile(path.join(specDir, 'functional-spec.md'), 'utf8'), /Status:\*\* Completed/, 'Status записан без одобрения')
      assert.equal((await readSpecState(specDir)).stage, 'ready', 'стадия сдвинута отказом')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('B: reviewed требует техспеку — без неё нет review', async () => {
    const { dir, specDir } = await workspaceWithSpec('dspec-021-notech-')
    try {
      // Задачи закрыты, отчёт свежий, но техспеки нет: план неполный (AC-009).
      await writeFile(path.join(specDir, 'functional-spec.md'), GOOD_SPEC)
      await writeFile(path.join(specDir, 'tasks.md'), '- [x] **Slice 1: работа и тест [FR-001,FR-002,FR-003]**\n  - [x] T-001 — тест [Agent: reviewer]\n')
      await writeFile(path.join(specDir, 'verification-report.md'), '# Отчёт\n')
      const tasksDone = '- [x] **Slice 1: работа [FR-001]**\n  - [x] T-001 — тест [Agent: reviewer]\n'
      for (const state of [{ stage: 'working' }, {}]) {
        const stage = stageFromFiles({ state, hasTasks: true, hasTech: false, hasReport: true, tasksText: tasksDone })
        assert.notEqual(stage, 'review', `без техспеки получен review: ${JSON.stringify(state)}`)
      }
      assert.equal(await deriveStage(specDir, { stage: 'working' }), 'working')
      // И приёмка такую спеку не закрывает: она не на review.
      await writeFile(path.join(dir, '.dspec', 'state.json'), JSON.stringify({ spec: '001-demo', session: { id: 's1', name: 'S' } }))
      const out = await commandHost().run(dir, 'accept')
      assert.equal(out.kind, 'error', out.text)
      assert.doesNotMatch(await readFile(path.join(specDir, 'functional-spec.md'), 'utf8'), /Status:\*\* Completed/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('C: quick только в state.mode — в цитате нет tasks.md', async () => {
    const { dir, specDir } = await workspaceWithSpec('dspec-021-quote-mode-')
    try {
      // Маркера `- **Mode:** quick` в спеке нет: режим знает только state.mode.
      await writeFile(path.join(specDir, 'functional-spec.md'), GOOD_SPEC)
      await mkdir(path.join(dir, '.dspec', 'sessions'), { recursive: true })
      await writeFile(path.join(dir, '.dspec', 'sessions', 's1.json'), JSON.stringify({
        spec: '001-demo', session: { id: 's1', name: 'S' },
      }))
      await writeSpecState(specDir, { stage: 'ready', mode: 'quick' })
      const host = commandHost()
      await host.run(dir, 'build')
      const quote = JSON.stringify(host.delivered)
      assert.equal(quote.length > 10, true, 'промпт не доставлен')
      assert.doesNotMatch(quote, /tasks\.md: нет файла/, quote.slice(0, 300))
      assert.doesNotMatch(quote, /technical-considerations\.md: нет файла/, quote.slice(0, 300))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('E: снимается только первая Status-строка, вторая остаётся содержанием', async () => {
    const { dir, specDir } = await workspaceWithSpec('dspec-021-status-')
    try {
      // Шапка + пример с такой же строкой ниже: метаданные — только первая.
      const body = (status, example) => `${GOOD_SPEC}\n\n- **Status:** ${status}\n\nПример:\n\n- **Status:** ${example}\n`
      await writePlan(specDir)
      await writeFile(path.join(specDir, 'functional-spec.md'), body('Draft', 'Draft'))
      const approved = await artifactsHash(specDir)
      // Первая строка — метаданные: её правка отпечаток не меняет.
      await writeFile(path.join(specDir, 'functional-spec.md'), body('Completed', 'Draft'))
      assert.equal(await artifactsHash(specDir), approved, 'первая Status-строка попала в отпечаток')
      // Вторая такая строка — содержание: её правка отпечаток меняет.
      await writeFile(path.join(specDir, 'functional-spec.md'), body('Completed', 'Done'))
      assert.notEqual(await artifactsHash(specDir), approved, 'правка второй Status-строки не видна')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('F: сброс одобрения у done возвращает Status: Draft', async () => {
    const { dir, specDir } = await workspaceWithSpec('dspec-021-done-reset-')
    try {
      await writePlan(specDir, { tasksDone: true })
      await writeFile(path.join(specDir, 'verification-report.md'), '# Отчёт\n')
      await markSpecCompleted(specDir)
      await writeSpecState(specDir, {
        stage: 'done', approvedAt: '2026-12-05T09:00:00.000Z', acceptedAt: '2026-12-05T10:00:00.000Z', approvalHash: await artifactsHash(specDir),
      })
      // Правка артефакта после приёмки: одобрение устарело.
      await writeFile(path.join(specDir, 'tasks.md'), `${await readFile(path.join(specDir, 'tasks.md'), 'utf8')}  - [ ] T-003 — ещё [Agent: coder]\n`)
      const reset = await invalidateStaleApproval({
        workspace: dir, stateFile: '.dspec/state.json', specDir, state: await readSpecState(specDir),
      })
      assert.equal(reset, true)
      // Артефакт не держит done: иначе панель предупредила бы про закрытие без приёмки.
      const text = await readFile(path.join(specDir, 'functional-spec.md'), 'utf8')
      assert.match(text, /Status:\*\* Draft/, text.slice(-80))
      assert.doesNotMatch(text, /Status:\*\* Completed/)
      assert.notEqual(await deriveStage(specDir, await readSpecState(specDir)), 'done')
      // Тот же снимок панели: предупреждения нет.
      await mkdir(path.join(dir, '.dspec', 'sessions'), { recursive: true })
      await writeFile(path.join(dir, '.dspec', 'sessions', 's1.json'), JSON.stringify({ spec: '001-demo', session: { id: 's1', name: 'S' } }))
      const payload = await panelHost(dir, 's1', { s1: { session: { header: { id: 's1', cwd: dir } } } })()
      assert.equal(payload.stage, 'ready', `стадия после сброса: ${JSON.stringify(payload.stage)}`)
      assert.equal(payload.warnings.some((warning) => /закрыто по артефакту/.test(warning)), false, payload.warnings.join('; '))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}
