/**
 * Настройки спеки 018 в панели: слои значений и поле `settings` снимка.
 * Приоритет «спека → `.dspec/config.json` → дефолт», `scope` у каждого ключа,
 * снимок без активной спеки и старый ответ без поля `settings`.
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { apply } from '../../lib/index.js'
import { readEffectiveSettings } from '../../lib/settings-scope.js'
import { SETTINGS_GROUP, SETTINGS_SPEC } from '../../lib/settings.js'
import { writeSpecState } from '../../lib/state.js'
import { loadPanel } from './panel-stub.mjs'

const { panel, tRu } = await loadPanel()

/** Подделка DSH: только маршрут панели, снимок по GET. */
function hostOf(workspace) {
  const host = {}
  apply({
    get: (name) => (name === 'workingDirectory' ? { defaultDirectory: workspace } : undefined),
    effect: () => () => {},
    on: () => {},
    inject: (deps, callback) => callback({ webServer: { register: (value) => { host.route = value; return () => {} } }, effect: (fn) => fn() }),
    systemPrompt: { section: () => {} },
    commands: { register: () => {} },
  }, {})
  host.request = async (url = '/dspec/api') => {
    const chunks = []
    await host.route.handler({ method: 'GET', url }, {
      writeHead: (status, headers) => chunks.push({ status, headers }),
      end: (body) => chunks.push(JSON.parse(body)),
    })
    return { status: chunks[0].status, headers: chunks[0].headers, body: chunks[1], payload: chunks[1]?.payload }
  }
  return host
}

/**
 * Набор тестов: слои настроек и снимок панели с полем settings.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  await test('018/T-001: readEffectiveSettings — приоритет слоёв и scope у каждого ключа', () => {
    const rows = readEffectiveSettings({
      defaults: { evidence: 'required', review: 'advisory', opinions: 'off' },
      common: { review: 'blocking', opinions: 'auto', batching: 'all' },
      specState: { settings: { review: 'off', slicesPerRun: 2 } },
    })
    assert.equal(rows.length, SETTINGS_SPEC.length)
    const byKey = Object.fromEntries(rows.map((row) => [row.key, row]))
    // Спека сильнее общего конфига, общий — сильнее дефолта.
    assert.deepEqual([byKey.review.value, byKey.review.scope], ['off', 'spec'])
    assert.deepEqual([byKey.slicesPerRun.value, byKey.slicesPerRun.scope], ['2', 'spec'])
    assert.deepEqual([byKey.opinions.value, byKey.opinions.scope], ['auto', 'common'])
    assert.deepEqual([byKey.evidence.value, byKey.evidence.scope], ['required', 'default'])
    // Спека без поля settings (старый state.json) не ломает расчёт.
    const legacy = readEffectiveSettings({ defaults: { evidence: 'off' }, specState: { stage: 'working' } })
    assert.equal(legacy.find((row) => row.key === 'evidence').scope, 'default')
    assert.equal(readEffectiveSettings({}).length, SETTINGS_SPEC.length)
  })

  await test('018/T-001: settings в снимке — спека → config.json → дефолт, у ключа есть scope', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'dspec-panel-settings-'))
    try {
      const specDir = path.join(workspace, 'context', 'spec', '018-demo')
      await mkdir(path.join(workspace, '.dspec', 'sessions'), { recursive: true })
      await mkdir(specDir, { recursive: true })
      await writeFile(path.join(specDir, 'functional-spec.md'), '# Спека\n- **Topic:** Демо\n- **Status:** Draft\n', 'utf8')
      await writeFile(path.join(workspace, '.dspec', 'sessions', 'abc.json'),
        JSON.stringify({ spec: '018-demo', session: { id: 'abc', name: 'сессия' } }), 'utf8')
      // У спеки своё значение review, у конфига — общие opinions и batching.
      await writeSpecState(specDir, { stage: 'draft', settings: { review: 'blocking' } })
      await writeFile(path.join(workspace, '.dspec', 'config.json'),
        JSON.stringify({ opinions: 'auto', batching: 'all' }), 'utf8')

      const { payload } = await hostOf(workspace).request('/dspec/api?sessionId=abc')
      // AC-001: видны все ключи SETTINGS_SPEC с текущим значением и вариантами.
      assert.equal(payload.settings.length, SETTINGS_SPEC.length)
      for (const entry of SETTINGS_SPEC) {
        const item = payload.settings.find((row) => row.key === entry.key)
        assert.ok(item !== undefined, `в снимке нет ключа ${entry.key}`)
        assert.equal(item.title, entry.title)
        assert.equal(typeof item.value, 'string', `${entry.key}: значение строкой`)
        assert.ok(Array.isArray(item.allowed), `${entry.key}: варианты списком`)
        assert.ok(['spec', 'common', 'default'].includes(item.scope), `${entry.key}: область ${item.scope}`)
      }
      const byKey = Object.fromEntries(payload.settings.map((row) => [row.key, row]))
      // Приоритет: своё значение спеки сильнее общего конфига и дефолта.
      assert.deepEqual([byKey.review.value, byKey.review.scope], ['blocking', 'spec'])
      // Общее значение — из `.dspec/config.json`; остальное — дефолт плагина.
      assert.deepEqual([byKey.opinions.value, byKey.opinions.scope], ['auto', 'common'])
      assert.deepEqual([byKey.batching.value, byKey.batching.scope], ['all', 'common'])
      assert.deepEqual([byKey.evidence.value, byKey.evidence.scope], ['required', 'default'])
      // Перечислимые ключи несут варианты, числовые — поле с шагом.
      assert.ok(byKey.evidence.allowed.includes('off'))
      assert.deepEqual([byKey.slicesPerRun.control, byKey.slicesPerRun.step], ['number', 1])
      assert.equal(byKey.evidence.control, 'toggle')

      // Существующие ключи ответа панели не изменились: settings добавлен.
      for (const key of ['ok', 'spec', 'topic', 'stage', 'next', 'checks', 'progress', 'gates', 'project', 'sessionName', 'source', 'lastCommand', 'report', 'warnings', 'specs']) {
        assert.ok(key in payload, `снимок потерял ключ ${key}`)
      }

      // Снимок без активной спеки не падает: значения общие, области без `spec`.
      const idle = (await hostOf(workspace).request('/dspec/api?sessionId=other')).payload
      assert.equal(idle.ok, true)
      assert.equal(idle.spec, '')
      assert.equal(idle.settings.length, SETTINGS_SPEC.length)
      assert.equal(idle.settings.some((row) => row.scope === 'spec'), false, 'без спеки своих значений нет')
      assert.equal(idle.settings.find((row) => row.key === 'opinions').value, 'auto')
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  // --- Спека 025: модель формы настроек и подсказки «ⓘ» (T-006) ---

  await test('025/T-004/AC-007: у каждого ключа есть group, description, allowed, storage', async () => {
    // Группа есть у всех ключей SETTINGS_SPEC и лежит в четырёх назначениях.
    assert.deepEqual(Object.keys(SETTINGS_GROUP), ['run', 'checks', 'discuss', 'project'])
    for (const entry of SETTINGS_SPEC) {
      assert.ok(Object.hasOwn(SETTINGS_GROUP, entry.group), `${entry.key}: группа ${entry.group}`)
      assert.equal(typeof entry.hint, 'string')
      assert.notEqual(entry.hint.trim(), '', `${entry.key}: нет описания для «ⓘ»`)
    }
    // Двенадцать ключей разложены по группам ровно так, как в техспеке (§2).
    const groupsOf = Object.fromEntries(SETTINGS_SPEC.map((entry) => [entry.key, entry.group]))
    assert.deepEqual(groupsOf, {
      batching: 'run',
      slicesPerRun: 'run',
      maxSubagentsPerRun: 'run',
      regressionSlice: 'run',
      'orchestrator.reasoningEffort': 'run',
      evidence: 'checks',
      review: 'checks',
      reviewMinSlices: 'checks',
      opinions: 'discuss',
      roles: 'discuss',
      projectMaxLines: 'project',
      projectMaxBytes: 'project',
    })
    // Внутри группы порядок прежний: перестановка подсказок не меняла таблицу.
    const order = SETTINGS_SPEC.map((entry) => entry.key)
    assert.deepEqual(order.slice(0, 5), ['batching', 'slicesPerRun', 'maxSubagentsPerRun', 'regressionSlice', 'orchestrator.reasoningEffort'])
    assert.deepEqual(order.slice(5, 8), ['evidence', 'review', 'reviewMinSlices'])
    assert.deepEqual(order.slice(8), ['opinions', 'roles', 'projectMaxLines', 'projectMaxBytes'])

    const rows = readEffectiveSettings({
      defaults: {},
      common: { opinions: 'auto' },
      specState: { settings: { review: 'blocking', slicesPerRun: 2 } },
    })
    for (const row of rows) {
      // Поля формы есть у каждой настройки, а не только у перечислимых.
      assert.ok(Object.hasOwn(SETTINGS_GROUP, row.group), `${row.key}: group`)
      assert.equal(row.description, SETTINGS_SPEC.find((entry) => entry.key === row.key).hint, `${row.key}: description`)
      assert.ok(Array.isArray(row.allowed), `${row.key}: allowed`)
      // Место хранения совпадает с областью: спека → общее → умолчание.
      assert.equal(row.storage, row.scope, `${row.key}: storage`)
      assert.ok(['spec', 'common', 'default'].includes(row.storage), `${row.key}: storage ${row.storage}`)
    }
    const byKey = Object.fromEntries(rows.map((row) => [row.key, row]))
    assert.deepEqual([byKey.review.group, byKey.review.storage], ['checks', 'spec'])
    assert.deepEqual([byKey.opinions.group, byKey.opinions.storage], ['discuss', 'common'])
    assert.deepEqual([byKey.evidence.group, byKey.evidence.storage], ['checks', 'default'])
    // Допустимые значения: перечислимые — вариантами, числовые — диапазоном.
    assert.deepEqual(byKey.review.allowed, ['off', 'advisory', 'blocking'])
    assert.deepEqual(byKey.slicesPerRun.range, { min: 0, max: 99, step: 1 })
    assert.deepEqual(byKey.projectMaxBytes.range, { min: 1, max: 99_999, step: 1 })
    assert.equal(byKey.roles.range, null)
    assert.ok(byKey.review.allowed.length > 0)
    assert.ok(byKey.slicesPerRun.range !== null)
    assert.equal(byKey.roles.range, null)
  })

  await test('025/T-004: settings в снимке /dspec/api несут group, description, allowed, storage', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'dspec-panel-025-'))
    try {
      const specDir = path.join(workspace, 'context', 'spec', '025-demo')
      await mkdir(path.join(workspace, '.dspec', 'sessions'), { recursive: true })
      await mkdir(specDir, { recursive: true })
      await writeFile(path.join(specDir, 'functional-spec.md'), '# Спека\n- **Topic:** Демо\n- **Status:** Draft\n', 'utf8')
      await writeFile(path.join(workspace, '.dspec', 'sessions', 'abc.json'),
        JSON.stringify({ spec: '025-demo', session: { id: 'abc', name: 'сессия' } }), 'utf8')
      await writeSpecState(specDir, { stage: 'draft', settings: { review: 'blocking' } })
      await writeFile(path.join(workspace, '.dspec', 'config.json'), JSON.stringify({ opinions: 'auto' }), 'utf8')

      const { payload } = await hostOf(workspace).request('/dspec/api?sessionId=abc')
      const byKey = Object.fromEntries(payload.settings.map((row) => [row.key, row]))
      for (const row of payload.settings) {
        const entry = SETTINGS_SPEC.find((item) => item.key === row.key)
        assert.ok(Object.hasOwn(SETTINGS_GROUP, row.group), `${row.key}: group`)
        assert.equal(entry.group, row.group, `${row.key}: группа из SETTINGS_SPEC`)
        assert.equal(row.description, entry.hint, `${row.key}: description`)
        assert.ok(Array.isArray(row.allowed), `${row.key}: allowed`)
        assert.equal(row.storage, row.scope, `${row.key}: storage совпадает со scope`)
      }
      assert.deepEqual([byKey.review.group, byKey.review.storage], ['checks', 'spec'])
      assert.deepEqual([byKey.opinions.group, byKey.opinions.storage], ['discuss', 'common'])
      assert.deepEqual(byKey.review.allowed, ['off', 'advisory', 'blocking'])
      // Диапазон числовой настройки — в снимке: «от min до max, шаг step».
      assert.deepEqual(byKey.projectMaxLines.range, { min: 1, max: 999, step: 1 })
      // Порядок ключей в снимке — порядок групп формы.
      assert.deepEqual(payload.settings.map((row) => row.group), SETTINGS_SPEC.map((entry) => entry.group))
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  await test('025/T-006/AC-008…AC-013: карточки, сегменты, шаг, «убрать» и подсказка «ⓘ»', async () => {
    const clientSource = await readFile(new URL('../../client.js', import.meta.url), 'utf8')
    const client = clientSource.replace(/\r\n/g, '\n')
    // Выпадающий список для перечислимых, шаг для чисел, поле для списка ролей.
    assert.match(client, /function SelectControl/)
    assert.match(client, /function StepperControl/)
    assert.match(client, /function TextControl/)
    assert.match(client, /function SettingCard/)
    assert.match(client, /function InfoTip/)
    // Список пишет выбранный вариант, а наследование сбрасывает своё значение.
    const select = client.slice(client.indexOf('function SelectControl'), client.indexOf('function SettingCard'))
    assert.match(select, /run\(item\.line\(next\)\)/)
    assert.match(select, /run\(item\.resetLine\)/)
    assert.match(select, /__inherit__/)
    // Шаг: «−» и «+» с шагом из снимка, применение по Enter.
    const stepper = client.slice(client.indexOf('function StepperControl'), client.indexOf('function TextControl'))
    assert.match(stepper, /t\('settings\.decrease'\)/)
    assert.match(stepper, /t\('settings\.increase'\)/)
    assert.match(stepper, /base \+ delta \* item\.step/)
    assert.match(stepper, /event\.key !== 'Enter'/)
    // «Сохранить глобально» пишет в `.dspec/config.json` командой.
    const card = client.slice(client.indexOf('function SettingCard'), client.indexOf('function SettingsPage'))
    assert.match(card, /run\(item\.commonLine\(item\.value\)\)/)
    assert.match(card, /t\('settings\.makeCommon'\)/)
    // Вторая строка: область действия и вторичные действия.
    assert.match(card, /styles\.cardFoot/)
    assert.match(card, /item\.scopeLabel/)
    // «ⓘ»: aria-describedby на карточку, карточка по фокусу и все закрытия (AC-011…AC-013).
    const tip = client.slice(client.indexOf('function InfoTip'), client.indexOf('function ToggleControl'))
    assert.match(tip, /'aria-describedby': shown \? tipId : undefined/)
    assert.match(tip, /onFocus: \(\) => \{ setFocused\(true\); setOpen\(true\) \}/)
    assert.match(tip, /onMouseEnter: \(\) => \{ cancelLeave\(\); setHovered\(true\); setOpen\(true\) \}/)
    assert.match(tip, /onBlur: \(\) => \{ setFocused\(false\)/)
    assert.match(tip, /onMouseLeave: \(\) => \{ scheduleLeave\(\) \}/)
    assert.match(tip, /event\.key !== 'Escape'/)
    assert.match(tip, /role: 'tooltip'/)
    // Спека 027 (AC-013): карточка в портале, fixed, координаты от кнопки
    // через tipPlacement, не перекрывает кнопку и целиком в пределах окна.
    assert.equal(panel.styles.infoCard.position, 'fixed')
    assert.equal(panel.styles.infoCard.top, undefined, 'top приходит из tipPlacement')
    assert.equal(panel.styles.infoCard.right, undefined, 'right приходит из tipPlacement')
    assert.ok(Number(panel.styles.infoCard.zIndex) > Number(panel.styles.popover.zIndex))
    // FR-019/AC-032 (CR-002): ширина подсказки — 320px (не меньше 280px) в пределах окна, maxWidth не жмёт до 280.
    assert.equal(panel.TIP_WIDTH, 320)
    assert.equal(panel.styles.infoCard.maxWidth, undefined)
    assert.equal(panel.styles.infoCard.width, undefined, 'ширина задаётся в InfoTip.measure, а не в стилях')
    assert.equal(panel.styles.infoButton.width, '24px')
    assert.equal(panel.styles.infoButton.height, '24px')
    assert.match(tip, /createPortal\(card, document\.body\)/)
    const inside = panel.tipPlacement({
      button: { left: 760, top: 40, right: 772, bottom: 56, width: 12, height: 16 },
      viewport: { width: 800, height: 600 }, width: 280, height: 90,
    })
    assert.equal(inside.position, 'fixed')
    assert.ok(inside.left >= 8 && inside.left + inside.width <= 800 - 8, 'подсказка вышла за левую/правую границу окна')
    assert.ok(inside.top >= 8 && inside.top + 90 <= 600 - 8, 'подсказка вышла за верх/низ окна')
    assert.ok(inside.top >= 56 + 6, 'подсказка перекрывает кнопку')
    const flipped = panel.tipPlacement({
      button: { left: 760, top: 560, right: 772, bottom: 576, width: 12, height: 16 },
      viewport: { width: 800, height: 600 }, width: 280, height: 90,
    })
    assert.ok(flipped.top + 90 <= 560 - 6, 'у нижней границы подсказка уходит над кнопку')
    // Закрытие: уход курсора, потеря фокуса, Escape и прокрутка (AC-013).
    assert.match(tip, /const scheduleLeave = \(\) => \{/)
    assert.match(tip, /setTimeout\(\(\) => \{[\s\S]*?setHovered\(false\)[\s\S]*?if \(!focused\) setOpen\(false\)[\s\S]*?\}, 160\)/)
    assert.match(tip, /onBlur: \(\) => \{ setFocused\(false\); if \(!hovered\) setOpen\(false\) \}/)
    assert.match(tip, /window\.addEventListener\('scroll', onScroll, true\)/)
    // Текст подсказки: описание + «Допустимо» + «Хранится» (AC-011).
    const model = panel.popoverModel(panel.normalizePayload({
      spec: '025-demo',
      settings: [{
        key: 'review', title: 'Слепое ревью', value: 'blocking',
        allowed: ['off', 'advisory', 'blocking'], scope: 'spec', storage: 'spec',
        group: 'checks', description: 'off — не запускать, advisory — записать вердикт.',
      }],
    }), tRu)
    const item = model.settings.items[0]
    assert.equal(item.tip.purpose, 'off — не запускать, advisory — записать вердикт.')
    assert.deepEqual([...item.tip.values.map((row) => row.value)], ['off', 'advisory', 'blocking'])
    assert.match(item.tip.storage, /^Хранится: Персональное$/)
    assert.equal(item.group, 'Проверки и приёмка')
    assert.equal(item.control, 'select')
    assert.equal(item.storageLabel, 'Персональное')
    // Группы формы идут в порядке первого ключа (AC-007).
    assert.deepEqual([...model.settings.groups].map((group) => group.label), ['Проверки и приёмка'])
    // «Убрать своё значение» есть только у своего значения (AC-009).
    const idle = panel.popoverModel(panel.normalizePayload({
      settings: [{ key: 'review', title: 'Ревью', value: 'off', allowed: ['off', 'on'], scope: 'common', group: 'checks' }],
    }), tRu)
    assert.equal(idle.settings.items[0].resettable, false)
    assert.equal(model.settings.items[0].resettable, true)
    // Без активной спеки страница говорит, куда уйдёт значение (AC-009):
    // в общий конфиг, а не в спеку.
    assert.equal(idle.settings.hasSpec, false)
    assert.equal(idle.settings.noSpec, tRu('settings.noSpec'))
    assert.equal(model.settings.hasSpec, true)
    assert.equal(model.settings.noSpec, '', 'с активной спекой подсказки про общее нет')
  })
}
