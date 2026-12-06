/**
 * Настройки спеки 018 в попапе: модель раздела и его разметка.
 * Ключ, значение, область и элемент управления; старый ответ без `settings`
 * и «сброс» у своего значения спеки (FR-001, FR-002, FR-004).
 */

import assert from 'node:assert/strict'

import { loadPanel } from './panel-stub.mjs'

const { clientSource, panel, tRu, tEn } = await loadPanel()

/** Снимок со всеми видами ключей: своё, общее и умолчание. */
const SETTINGS = [
  { key: 'review', title: 'Слепое ревью', value: 'blocking', allowed: ['off', 'advisory', 'blocking'], scope: 'spec' },
  { key: 'batching', title: 'Батчинг', value: 'all', allowed: ['slice', 'all'], scope: 'common' },
  { key: 'slicesPerRun', title: 'Слайсов за запуск', value: '2', allowed: [], scope: 'default', control: 'number', step: 1 },
  { key: 'roles', title: 'Роли обсуждения', value: 'auto', allowed: [], scope: 'default', control: 'text', step: 1 },
]

/**
 * Набор тестов: раздел настроек модели попапа и устойчивость к старым снимкам.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  await test('018/T-005: раздел настроек в попапе — ключ, значение, область, элемент управления', () => {
    const payload = panel.normalizePayload({ spec: '018-demo', stage: 'working', settings: SETTINGS })
    assert.equal(payload.settings.length, 4, 'все ключи снимка дошли до модели')
    const model = panel.popoverModel(payload, tRu)
    assert.equal(model.settings.label, tRu('label.settings'))
    assert.equal(model.settings.empty, false)
    const byKey = Object.fromEntries(model.settings.items.map((item) => [item.key, item]))
    // AC-001: ключ, текущее значение и допустимые варианты.
    assert.deepEqual([byKey.review.value, byKey.review.allowed], ['blocking', ['off', 'advisory', 'blocking']])
    // Область действия видна подписью: спека / общее / умолчание.
    assert.deepEqual(
      [byKey.review.scopeLabel, byKey.batching.scopeLabel, byKey.slicesPerRun.scopeLabel],
      [tRu('settings.spec'), tRu('settings.common'), tRu('settings.default')],
    )
    // Перечислимые ключи — переключатель, числовые — поле с шагом, список — поле.
    assert.deepEqual(
      [byKey.review.control, byKey.slicesPerRun.control, byKey.roles.control],
      ['toggle', 'number', 'text'],
    )
    assert.equal(byKey.slicesPerRun.step, 1)
    // Переключатель листает допустимые варианты: blocking → off.
    assert.equal(byKey.review.next, 'off')
    assert.equal(byKey.batching.next, 'slice')
    // Действия — строки команд: той же валидации, что у `key=value` (AC-007).
    assert.equal(byKey.review.line('off'), '/dspec settings spec review=off')
    assert.equal(byKey.review.commonLine('off'), '/dspec settings review=off')
    assert.equal(byKey.review.resetLine, '/dspec settings spec reset review')
    // «Сброс» есть только у своего значения спеки (AC-008).
    assert.deepEqual([byKey.review.resettable, byKey.batching.resettable], [true, false])
    // Разметка: раздел настроек в попапе, действия идут через команду `run`.
    assert.match(clientSource, /function SettingsSection/)
    assert.match(clientSource, /model: model\.settings/)
    assert.match(clientSource, /type: item\.control === 'number' \? 'number' : 'text'/)
    assert.match(clientSource, /run\(item\.line\(item\.next\)\)/)
    assert.match(clientSource, /run\(item\.resetLine\)/)
    // Без активной спеки раздел виден, но запись в спеку недоступна.
    const idle = panel.popoverModel(panel.normalizePayload({ settings: SETTINGS }), tRu)
    assert.equal(idle.hasSpec, false)
    assert.equal(idle.settings.items[0].disabled, true)
    assert.equal(idle.settings.items[0].line('off'), '/dspec settings review=off')
    assert.equal(tEn('label.settings'), 'Settings')
  })

  await test('018/T-001: старый ответ без settings и без активной спеки не ломает попап', () => {
    // Старый host поля не шлёт: раздел настроек пуст, остальная модель жива.
    const old = panel.popoverModel(panel.normalizePayload({ spec: '018-demo', stage: 'ready' }), tRu)
    assert.equal(old.settings.items.length, 0)
    assert.equal(old.settings.empty, true)
    assert.equal(old.header.stage, 'ready')
    // Мусор вместо массива и пустые элементы не роняют модель.
    for (const settings of ['x', 42, null, [null], [{ key: 'x' }], [{ key: 'x' }, { title: 42 }]]) {
      const model = panel.popoverModel(panel.normalizePayload({ spec: '018-demo', settings }), tRu)
      assert.ok(Array.isArray(model.settings.items), `settings=${JSON.stringify(settings)}`)
    }
    // Пустой элемент доходит обезвреженным: ключ, пустое значение, умолчание.
    const blank = panel.normalizePayload({ settings: [{ key: 'x', title: 42 }] }).settings[0]
    assert.deepEqual([blank.key, blank.title, blank.value, blank.scope, blank.allowed.length, blank.step], ['x', '42', '', 'default', 0, 1])
  })
}
