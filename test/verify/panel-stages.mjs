/**
 * Панель: светофор пяти стадий, основная кнопка — закрепление поведения.
 * Тон, форма и подсказка точки, слово стадии в словарях, основная кнопка стадии
 * и инвариант «стадия → одна команда» (FR-003 спеки 024).
 * Вынесено отдельным набором: `panel-model.mjs` держит лимит 400 строк.
 */

import assert from 'node:assert/strict'

import { loadPanel } from './panel-stub.mjs'
import { gatesFor } from '../../lib/status-ui.js'

const { panel, tRu, tEn } = await loadPanel()

/**
 * Набор тестов: светофор и основная кнопка по пяти стадиям.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  await test('FR-001/AC-001…AC-006: светофор — тон, форма и подсказка пяти стадий', () => {
    const headerOf = (stage) => panel.popoverModel(panel.normalizePayload({ spec: '019', stage }), tRu).header
    const stages = ['draft', 'ready', 'working', 'review', 'done']
    assert.deepEqual(stages.map((stage) => headerOf(stage).tone), ['neutral', 'warn', 'active', 'warn', 'ok'])
    assert.deepEqual(stages.map((stage) => headerOf(stage).shape), ['dot', 'dot', 'pulse', 'ring-gap', 'ring-solid'])
    assert.deepEqual(
      stages.map((stage) => headerOf(stage).hint),
      ['стадия: черновик', 'стадия: ждёт запуска', 'стадия: идут работы', 'стадия: ждёт приёмки', 'стадия: закрыто'],
    )
    // Сбой опроса важнее стадии, предупреждения цвет не меняют.
    assert.equal(panel.popoverModel(panel.normalizePayload({ spec: '019', stage: 'done' }), tRu, true).header.tone, 'error')
    assert.equal(panel.popoverModel(panel.normalizePayload({ spec: '019', stage: 'done' }), tRu, true).header.hint, 'нет данных')
    const warned = panel.popoverModel(panel.normalizePayload({ spec: '019', stage: 'working', warnings: ['x'] }), tRu)
    assert.equal(warned.header.tone, 'active')
  })

  await test('FR-002/AC-006/AC-007: основная кнопка — действие стадии', () => {
    // Спека 024: у стадии draft рычаг — план, а не создание новой спеки.
    const expected = { draft: 'plan', ready: 'build', working: 'build', review: 'accept', done: 'status' }
    for (const [stage, key] of Object.entries(expected)) {
      const model = panel.popoverModel(panel.normalizePayload({ spec: '019', stage }), tRu)
      const primary = model.actions.filter((action) => action.primary)
      assert.equal(primary.length, 1, `стадия ${stage}: основная кнопка должна быть одна`)
      assert.equal(primary[0].key, key, `стадия ${stage}`)
    }
    // Пустой снимок: основная — не команда стадии, а создание спеки.
    const empty = panel.popoverModel(panel.normalizePayload({}), tRu)
    assert.equal(Array.from(empty.actions.filter((action) => action.primary), (action) => action.key).join(','), 'newSpec')
    assert.equal(empty.actions.some((action) => action.kind === 'command'), false)
  })

  await test('AC-006: на draft основная кнопка — план с /dspec plan, а не newSpec', () => {
    const draft = panel.popoverModel(panel.normalizePayload({ spec: '007', stage: 'draft' }), tRu)
    const primary = draft.actions.filter((action) => action.primary)
    assert.equal(primary.length, 1, 'основная кнопка должна быть одна')
    assert.equal(primary[0].key, 'plan')
    assert.equal(primary[0].line, '/dspec plan')
    assert.equal(primary[0].kind, 'command')
    // «Новая спека» на draft не основная: правка идёт в эту спеку.
    assert.equal(draft.actions.find((action) => action.key === 'newSpec').primary, false)
    // Действие «план» — ровно в ряду команд, с подписью из словаря.
    const planAction = draft.actions.find((action) => action.key === 'plan')
    assert.equal(planAction.label, tRu('action.plan'))
    assert.equal(primary[0], planAction)
  })

  await test('AC-008: инвариант «стадия → одна команда» в панели', () => {
    // Панель: у каждой стадии одна основная кнопка, и её строка — команда этапа.
    const expected = { draft: '/dspec plan', ready: '/dspec build', working: '/dspec build', review: '/dspec accept' }
    for (const [stage, line] of Object.entries(expected)) {
      const model = panel.popoverModel(panel.normalizePayload({ spec: '007', stage }), tRu)
      const primary = model.actions.filter((action) => action.primary)
      assert.equal(primary.length, 1, `стадия ${stage}: основных кнопок ${primary.length}`)
      assert.equal(primary[0].line, line, `стадия ${stage}: панель зовёт не ту команду`)
    }
    // done закрыта принятием: командой этапа остаётся замечание обычным текстом.
    const done = panel.popoverModel(panel.normalizePayload({ spec: '007', stage: 'done' }), tRu)
    assert.equal(done.actions.filter((action) => action.primary)[0].key, 'status')
    // Подписи команды плана в обоих словарях.
    assert.equal(tRu('action.plan'), 'план')
    assert.equal(tEn('action.plan'), 'plan')
  })

  await test('FR-001/AC-008: подсказки светофора в двух словарях', () => {
    const keys = ['dot.hint.draft', 'dot.hint.wait', 'dot.hint.gate2', 'dot.hint.active', 'dot.hint.done', 'dot.hint.error']
    for (const key of keys) {
      assert.ok(key in panel.dictionaries.ru, `ru: нет ${key}`)
      assert.ok(key in panel.dictionaries.en, `en: нет ${key}`)
    }
    assert.deepEqual(
      keys.map((key) => panel.dictionaries.ru[key]),
      ['стадия: черновик', 'стадия: ждёт запуска', 'стадия: ждёт приёмки', 'стадия: идут работы', 'стадия: закрыто', 'нет данных'],
    )
    assert.deepEqual(
      keys.map((key) => panel.dictionaries.en[key]),
      ['stage: draft', 'stage: waiting to start', 'stage: waiting for acceptance', 'stage: in progress', 'stage: closed', 'no data'],
    )
    // Английская модель отдаёт английскую подсказку, не русскую.
    const en = panel.popoverModel(panel.normalizePayload({ spec: '019', stage: 'review' }), tEn).header
    assert.equal(en.hint, 'stage: waiting for acceptance')
  })

  await test('gatesFor: гейты — флаги пяти стадий', () => {
    const at = '2026-12-01T10:00:00.000Z'
    const pending = { gate1: 'pending', gate1At: '', gate2: 'pending' }
    const approved = { gate1: 'approved', gate1At: '2026-12-01', gate2: 'pending' }
    const ready = { gate1: 'approved', gate1At: '2026-12-01', gate2: 'ready' }
    // draft и ready: одобрения нет, даже если approvedAt остался от прошлого круга.
    assert.deepEqual(gatesFor({ stage: 'draft', state: {} }), pending)
    assert.deepEqual(gatesFor({ stage: 'ready', state: { approvedAt: at } }), pending)
    // working: Г1 по approvedAt, Г2 не открыт (в том числе без approvedAt).
    assert.deepEqual(gatesFor({ stage: 'working', state: { approvedAt: at } }), approved)
    assert.equal(gatesFor({ stage: 'working', state: {} }).gate1, 'pending')
    // review: Г2 готов только при свежем отчёте.
    assert.deepEqual(gatesFor({ stage: 'review', state: { approvedAt: at }, hasFreshReport: true }), ready)
    assert.equal(gatesFor({ stage: 'review', state: { approvedAt: at } }).gate2, 'pending')
    // done: Г2 готов всегда, Г1 — по approvedAt или по acceptedAt приёмки.
    assert.deepEqual(gatesFor({ stage: 'done', state: { acceptedAt: '2026-12-05T10:00:00.000Z' } }), {
      gate1: 'approved', gate1At: '2026-12-05', gate2: 'ready',
    })
    assert.deepEqual(gatesFor({ stage: 'done', state: { approvedAt: at } }), ready)
    assert.deepEqual(gatesFor({ stage: 'done', state: {} }), { gate1: 'pending', gate1At: '', gate2: 'ready' })
    // Старые имена стадий считаются по новым: reopened нет, completed — done.
    assert.equal(gatesFor({ stage: 'reopened', state: { approvedAt: at } }).gate1, 'pending')
    assert.deepEqual(gatesFor({ stage: 'completed', state: { acceptedAt: '2026-12-05T10:00:00.000Z' } }), {
      gate1: 'approved', gate1At: '2026-12-05', gate2: 'ready',
    })
  })
}
