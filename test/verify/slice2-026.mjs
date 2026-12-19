/**
 * Спека 026, Slice 2 (FR-002): FAIL/NOT TESTED в отчёте — красный тон чипа,
 * приёмка не предлагается, панель показывает возврат в работу.
 */
import assert from 'node:assert/strict'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { loadPanel } from './panel-stub.mjs'
import { panelHost, workspaceWithSpec } from './accept-stale.mjs'
import { writeSpecState } from '../../lib/state.js'
import { artifactsHash } from '../../lib/approval.js'
import { GOOD_SPEC } from './checks.mjs'

const { panel, tRu, tEn } = await loadPanel()

async function writeReview(dir, specDir, reportRows) {
  await writeFile(path.join(specDir, 'functional-spec.md'), GOOD_SPEC)
  await writeFile(path.join(specDir, 'technical-considerations.md'), '# tech\n')
  await writeFile(path.join(specDir, 'tasks.md'), '- [x] **Slice 1: работа и тест [FR-001,FR-002,FR-003]**\n  - [x] T-001 — тест [Agent: reviewer]\n')
  await writeFile(path.join(specDir, 'verification-report.md'), [
    '# Verification Report',
    '| FR | AC | Проверка | Доказательство | Статус |',
    '|---|---|---|---|---|',
    ...reportRows,
  ].join('\n'))
  await mkdir(path.join(dir, '.dspec', 'sessions'), { recursive: true })
  await writeFile(path.join(dir, '.dspec', 'sessions', 's1.json'), JSON.stringify({ spec: path.basename(specDir), session: { id: 's1', name: 'S' } }))
  await writeSpecState(specDir, { stage: 'working', approvedAt: '2026-12-05T09:00:00.000Z' })
}

export async function run({ test }) {
  await test('FR-002: FAIL в отчёте — чип красный, accept не предлагается', () => {
    const payload = panel.normalizePayload({
      spec: '026-fail',
      stage: 'review',
      report: 'context/spec/026-fail/verification-report.md',
      reportStatuses: { fail: ['AC-008'], notTested: [] },
      warnings: ['⚠️ незакрытые AC: AC-008 — вернуть в работу: /dspec <замечание>'],
    })
    const model = panel.popoverModel(payload, tRu)
    assert.equal(model.header.tone, 'error')
    assert.match(model.header.hint, /AC-008/)
    const accept = model.actions.find((action) => action.key === 'accept')
    assert.equal(accept.disabled, true)
    assert.equal(accept.primary, false)
    assert.equal(model.actions.filter((action) => action.primary).map((action) => action.key).join(','), 'report')
    assert.match(model.warnings.items.join(' '), /\/dspec <замечание>/)
    const en = panel.popoverModel(payload, tEn)
    assert.equal(en.header.tone, 'error')
  })

  await test('FR-002: NOT TESTED — accept не предлагается, но чип не красный', () => {
    const model = panel.popoverModel(panel.normalizePayload({
      spec: '026-nt',
      stage: 'review',
      report: 'r.md',
      reportStatuses: { fail: [], notTested: ['AC-002'] },
    }), tRu)
    assert.notEqual(model.header.tone, 'error')
    const accept = model.actions.find((action) => action.key === 'accept')
    assert.equal(accept.disabled, true)
    assert.equal(accept.primary, false)
    assert.equal(model.actions.filter((action) => action.primary).map((action) => action.key).join(','), 'report')
  })

  await test('FR-002: все PASS — поведение review прежнее', () => {
    const model = panel.popoverModel(panel.normalizePayload({
      spec: '026-ok',
      stage: 'review',
      report: 'r.md',
      reportStatuses: { fail: [], notTested: [] },
    }), tRu)
    assert.equal(model.header.tone, 'warn')
    const accept = model.actions.find((action) => action.key === 'accept')
    assert.equal(accept.primary, true)
    assert.notEqual(accept.disabled, true)
  })

  await test('FR-002: done с acceptanceDebt не краснеет и не зовёт в работу', () => {
    const model = panel.popoverModel(panel.normalizePayload({
      spec: '026-done', stage: 'done',
      reportStatuses: { fail: ['AC-002'], notTested: [] },
    }), tRu)
    assert.equal(model.header.tone, 'ok')
    assert.equal(model.actions.find((action) => action.key === 'accept').primary, false)
  })

  await test('FR-002: панель читает FAIL/NOT TESTED из verification-report.md', async () => {
    const { dir, specDir } = await workspaceWithSpec('dspec-026-slice2-')
    try {
      await writeReview(dir, specDir, [
        '| FR-001 | AC-001 | тест | `node test` → OK | PASS |',
        '| FR-001 | AC-008 | тест | ожидали OK / получили FAIL | FAIL |',
        '| FR-001 | AC-002 | глазами | — | NOT TESTED |',
      ])
      const agent = { session: { header: { id: 's1', cwd: dir } } }
      const payload = await panelHost(dir, 's1', { s1: agent })()
      assert.equal(payload.stage, 'review')
      assert.deepEqual(payload.reportStatuses.fail, ['AC-008'])
      assert.deepEqual(payload.reportStatuses.notTested, ['AC-002'])
      assert.equal(payload.next, '/dspec <замечание>')
      assert.match(payload.warnings[0], /⚠️.*AC-008.*\/dspec <замечание>/)
      const model = panel.popoverModel(panel.normalizePayload(payload), tRu)
      assert.equal(model.header.tone, 'error')

      // Чистый отчёт — прежнее предложение приёмки.
      await writeFile(path.join(specDir, 'verification-report.md'), [
        '# Verification Report',
        '| FR | AC | Проверка | Доказательство | Статус |',
        '|---|---|---|---|---|',
        '| FR-001 | AC-001 | тест | `node test` → OK | PASS |',
      ].join('\n'))
      const clean = await panelHost(dir, 's1', { s1: agent })()
      assert.equal(clean.stage, 'review')
      assert.deepEqual(clean.reportStatuses, { fail: [], notTested: [] })
      assert.equal(clean.next, '/dspec accept')
      assert.doesNotMatch(clean.warnings.join(' '), /\/dspec <замечание>/)

      // Принято с замечаниями: done остаётся зелёным, FAIL в отчёте не зовёт в работу.
      await writeFile(path.join(specDir, 'verification-report.md'), [
        '# Verification Report',
        '| FR | AC | Проверка | Доказательство | Статус |',
        '|---|---|---|---|---|',
        '| FR-001 | AC-001 | тест | ожидали OK / получили FAIL | FAIL |',
      ].join('\n'))
      await writeSpecState(specDir, {
        stage: 'done', approvedAt: '2026-12-05T09:00:00.000Z', acceptedAt: '2026-12-05T10:00:00.000Z',
        approvalHash: await artifactsHash(specDir), acceptanceDebt: ['AC-001: FAIL'],
      })
      const accepted = await panelHost(dir, 's1', { s1: agent })()
      assert.equal(accepted.stage, 'done')
      assert.deepEqual(accepted.reportStatuses, { fail: [], notTested: [] })
      assert.doesNotMatch(accepted.warnings.join(' '), /\/dspec <замечание>/)
      assert.equal(panel.popoverModel(panel.normalizePayload(accepted), tRu).header.tone, 'ok')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}
