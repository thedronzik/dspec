/**
 * Панель: модель попапа, светофор стадии, гейты и снимок.
 * popoverModel, словари, гейты, стадия и порядок ответов опроса.
 */

import assert from 'node:assert/strict'

import { loadPanel } from './panel-stub.mjs'

const { clientSource, panel, tRu, tEn } = await loadPanel()

/**
 * Набор тестов: popoverModel, словари, гейты, стадия и порядок ответов опроса.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({ test }) {
  await test('панель: модель попапа, гейты и основная кнопка', () => {
    const payload = panel.normalizePayload({
      spec: '007-praki-po-poslednemu-pelizu',
      topic: 'Праки',
      stage: 'sliced',
      status: 'Draft',
      progress: { tasksDone: 2, tasksTotal: 7, currentTask: 'T-003' },
      gates: { gate1: 'approved', gate1At: '2026-12-05', gate2: 'pending' },
      project: 'PROJECT.md',
      sessionName: 'панель 007',
      warnings: ['a', 'b', 'c'],
    })
    const model = panel.popoverModel(payload, tRu)
    assert.equal(model.header.tone, 'warn')
    assert.equal(model.warnings.items.length, 2)
    assert.equal(model.warnings.more, 1)
    assert.equal(model.progress.text, '2/7')
    assert.equal(model.progress.current, 'T-003')
    assert.equal(model.gates[0].text, 'одобрен 2026-12-05')
    assert.equal(model.gates[1].text, 'отчёт не открыт')
    const primary = model.actions.filter((action) => action.primary).map((action) => action.key).join(',')
    assert.equal(primary, 'build')
    // AC-008: «новая сессия» — первое действие ряда, не команда композера.
    assert.equal(model.actions[0].key, 'session')
    assert.equal(model.actions[0].kind, 'session')
    assert.equal(model.actions[0].label, tRu('action.session'))
    assert.equal(model.actions[0].disabled, true, 'без uiWorkspace кнопка disabled')
    assert.equal(model.actions[0].primary, false)
    // Переключение и новая спека раскрываются внутри попапа, команд не шлют.
    assert.equal(model.actions[1].key, 'switch')
    assert.equal(model.actions[1].kind, 'picker')
    assert.equal(model.actions[1].label, tRu('action.switch'))
    assert.equal(model.actions[2].key, 'newSpec')
    assert.equal(model.actions[2].kind, 'input')
    assert.equal(model.actions[2].label, tRu('action.newSpec'))
    for (const action of model.actions.slice(3)) {
      assert.equal(action.kind, 'command', `действие ${action.key}: kind`)
    }
    // Длинной кнопки refresh PROJECT.md больше нет: обновление — в предупреждении.
    assert.equal(model.actions.some((action) => action.key === 'refresh'), false)
    // Сессия — отдельная строка под заголовком, массива context больше нет.
    assert.deepEqual({ ...model.session }, { label: tRu('label.session'), value: 'панель 007' })
    assert.equal(model.context, undefined)
    const enabled = panel.popoverModel(payload, tRu, false, { canStartSession: true })
    assert.equal(enabled.actions[0].disabled, false)
    assert.equal(enabled.actions.filter((action) => action.primary).map((action) => action.key).join(','), 'build')
    assert.equal(panel.popoverModel(payload, tRu, false, {}).actions[0].disabled, true)
    assert.equal(tEn('action.session'), 'session')
    const en = panel.popoverModel(payload, tEn)
    assert.equal(en.gates[0].text, 'approved 2026-12-05')
    assert.equal(en.gates[1].text, 'report not open')
    assert.equal(en.actions[0].label, 'session')
    assert.equal(en.actions[1].label, 'switch')
    assert.equal(en.actions[2].label, 'new')
    // Отчёт добавляет ещё одно действие — тоже команда.
    const withReport = panel.popoverModel(panel.normalizePayload({ spec: '007', stage: 'sliced', report: 'r.md' }), tRu)
    assert.equal(withReport.actions.length, 7)
    assert.equal(withReport.actions[6].key, 'report')
    assert.equal(withReport.actions[6].kind, 'command')
    const verified = panel.popoverModel(panel.normalizePayload({ spec: '007', stage: 'verified' }), tRu)
    assert.equal(verified.actions.filter((action) => action.primary).map((action) => action.key).join(','), 'accept')
  })

  await test('панель: строка сессии второй строкой под заголовком', () => {
    const model = panel.popoverModel(panel.normalizePayload({
      spec: '010',
      sessionName: 'сессия 010',
      warnings: ['предупреждение'],
      topic: 'Тема',
    }), tRu)
    assert.deepEqual({ ...model.session }, { label: tRu('label.session'), value: 'сессия 010' })
    assert.equal(model.context, undefined)
    // Пустое имя сессии — локаль «нет».
    const empty = panel.popoverModel(panel.normalizePayload({ spec: '010' }), tRu)
    assert.deepEqual({ ...empty.session }, { label: tRu('label.session'), value: tRu('label.empty') })
    // Разметка: строка сессии идёт сразу после шапки и выше разделов (sections).
    const elementAt = clientSource.indexOf("const element = h('div'")
    const headAt = clientSource.indexOf("key: 'session-row'")
    const sectionsAt = clientSource.indexOf('...sections,')
    assert.ok(elementAt > 0, 'нет корневого элемента попапа')
    assert.ok(headAt > elementAt, 'нет строки сессии в попапе')
    assert.ok(sectionsAt > headAt, 'строка сессии не выше предупреждений и фактов')
    assert.equal(clientSource.includes("key: 'context'"), false, 'блок context остался в попапе')
  })

  await test('панель: список спек, пустой снимок и иконка refresh', () => {
    // Снимок без массива: пустой список, а не падение.
    assert.equal(panel.normalizePayload({ specs: 'x' }).specs.length, 0)
    const specs = panel.normalizePayload({
      specs: [
        { id: '010', topic: 'текущая', stage: 'sliced', status: 'Draft', done: false },
        { id: '009', topic: 42, stage: 'verified', status: 'Draft', done: false },
        { id: '005', topic: 'завершённая', stage: 'completed', status: 'Completed', done: true },
        { topic: 'без номера', stage: 'draft' },
      ],
    }).specs
    assert.equal(Array.from(specs, (spec) => spec.id).join(','), '010,009,005')
    assert.equal(specs[1].topic, '42', 'поля приводятся к строкам')
    assert.equal(specs[2].done, true)
    assert.equal(specs[0].done, false)
    // Порядок даёт host: незавершённые по убыванию, затем последняя завершённая.
    const model = panel.popoverModel({ specs }, tRu)
    assert.equal(Array.from(model.picker.specs, (spec) => spec.id).join(','), '010,009,005')
    assert.equal(model.picker.empty, false)
    assert.equal(panel.popoverModel({}, tRu).picker.empty, true)
    assert.equal(panel.popoverModel({ specs: [] }, tRu).picker.empty, true)
    // Обновление PROJECT.md — иконка в предупреждении, а не строка действий.
    const warned = panel.popoverModel({
      spec: '010',
      warnings: ['PROJECT.md сверх бюджета'],
    }, tRu)
    assert.equal(warned.actions.some((action) => action.key === 'refresh'), false)
    assert.equal(warned.context, undefined)
    assert.equal(warned.session.value, tRu('label.empty'))
    assert.match(clientSource, /warning\.includes\('PROJECT\.md'\)/)
    assert.match(clientSource, /\/dspec project refresh/)
    assert.match(clientSource, /autoFocus: true/)
    assert.match(clientSource, /\/dspec switch \$\{spec\.id\}/)
    assert.match(clientSource, /\/dspec new \$\{topic\}/)
  })

  await test('панель: ряд действий в одну строку с горизонтальной прокруткой', () => {
    const { actions, actionsRow, button, buttonPrimary } = panel.styles
    assert.equal(actions.display, 'flex')
    assert.equal(actions.marginTop, '8px')
    assert.equal(actions.overflowX, 'auto')
    assert.equal(actions.overflowY, 'hidden')
    assert.equal(actions.scrollbarWidth, 'none')
    // Внутренний ряд прижимается вправо автоотступом: при переполнении отступ
    // становится нулём, и прокрутка начинается с первой кнопки (AC-007).
    assert.equal(actionsRow.display, 'flex')
    assert.equal(actionsRow.gap, '4px')
    assert.equal(actionsRow.marginLeft, 'auto')
    assert.equal(actionsRow.flex, '0 0 auto')
    for (const style of [button, buttonPrimary]) {
      assert.equal(style.padding, '2px 6px')
      assert.equal(style.whiteSpace, 'nowrap')
      assert.equal(style.flex, '0 0 auto')
    }
    // Кнопка disabled: атрибут, без подмены title.
    assert.match(clientSource, /disabled: action\.disabled === true/)
    assert.match(clientSource, /if \(action\.kind === 'session'\)/)
    assert.match(clientSource, /styles\.actionsRow/)
  })

  await test('панель: словари ru и en совпадают по ключам', () => {
    const ruKeys = Object.keys(panel.dictionaries.ru).sort()
    const enKeys = Object.keys(panel.dictionaries.en).sort()
    assert.deepEqual(ruKeys, enKeys)
    for (const key of ['action.switch', 'action.newSpec', 'action.back', 'prompt.newSpec', 'action.refreshShort', 'action.refreshTitle']) {
      assert.ok(ruKeys.includes(key), `нет ключа ${key}`)
    }
    assert.equal(ruKeys.includes('action.refresh'), false, 'длинный action.refresh удалён')
    assert.equal(panel.dictionaries.ru['action.session'], 'сессия')
    assert.equal(panel.dictionaries.en['action.session'], 'session')
    assert.equal(panel.dictionaries.ru['action.newSpec'], 'new')
    assert.equal(panel.dictionaries.en['action.newSpec'], 'new')
    assert.equal(panel.dictionaries.ru['gate.reportMissing'], 'отчёт не открыт')
    assert.equal(panel.dictionaries.en['gate.reportMissing'], 'report not open')
    assert.equal(panel.dictionaries.ru['action.refreshShort'], '↻')
    assert.equal(panel.dictionaries.en['prompt.newSpec'], 'which spec do we start?')
  })

  await test('панель: неполный снимок не роняет попап', () => {
    const empty = panel.normalizePayload({})
    assert.equal(empty.gates.gate1, 'pending')
    assert.equal(empty.warnings.length, 0)
    const model = panel.popoverModel({}, tRu)
    assert.equal(model.hasSpec, false)
    assert.equal(model.progress, null)
    assert.equal(model.session.value, 'нет')
    assert.equal(model.header.tone, 'neutral')
  })

  await test('панель: светофор стадии — тон, форма и подсказка', () => {
    const headerOf = (stage) => panel.popoverModel(panel.normalizePayload({ spec: '011', stage }), tRu).header
    const stages = ['draft', 'planned', 'sliced', 'reopened', 'approved', 'implemented', 'verified', 'completed']
    assert.deepEqual(
      stages.map((stage) => headerOf(stage).tone),
      ['neutral', 'neutral', 'warn', 'warn', 'active', 'active', 'warn', 'ok'],
    )
    const shapes = ['draft', 'sliced', 'approved', 'implemented', 'verified', 'completed']
    assert.deepEqual(
      shapes.map((stage) => headerOf(stage).shape),
      ['dot', 'dot', 'pulse', 'pulse', 'ring-gap', 'ring-solid'],
    )
    // Предупреждения не красят точку: решение принимает стадия (FR-004).
    const warned = panel.popoverModel(panel.normalizePayload({
      spec: '011', stage: 'completed', warnings: ['x'],
    }), tRu)
    assert.equal(warned.header.tone, 'ok')
    // Ошибка опроса важнее стадии.
    const failed = panel.popoverModel(panel.normalizePayload({ spec: '011', stage: 'completed' }), tRu, true)
    assert.equal(failed.header.tone, 'error')
    // Подсказка различает ожидание приёмки, запуска и черновик.
    assert.equal(headerOf('verified').hint, 'стадия: ждёт приёмки')
    assert.equal(headerOf('draft').hint, 'стадия: черновик')
    assert.equal(headerOf('sliced').hint, 'стадия: ждёт запуска')
    assert.equal(headerOf('approved').hint, 'стадия: идут работы')
    assert.equal(headerOf('completed').hint, 'стадия: закрыто')
    assert.equal(panel.popoverModel(panel.normalizePayload({}), tRu, true).header.hint, 'нет данных')
    // Неизвестная стадия не роняет панель.
    assert.equal(headerOf('unknown').tone, 'neutral')
    // Закрытая спека показывает Status Completed (AC-014).
    const completed = panel.popoverModel(panel.normalizePayload({
      spec: '011', stage: 'completed', status: 'Completed',
    }), tRu)
    assert.equal(completed.header.status, 'Completed')
  })

  await test('панель: точка светофора — формы и пульсация с reduce-motion', () => {
    assert.match(panel.panelCss, /\.dspec-dot-pulse\{animation:dspec-dot-pulse/)
    assert.match(panel.panelCss, /@keyframes dspec-dot-pulse\{0%,100%\{opacity:1\}50%\{opacity:\.4\}\}/)
    assert.match(panel.panelCss, /\.dspec-dot-ring-gap\{outline:1\.5px solid currentColor;outline-offset:1px\}/)
    assert.match(panel.panelCss, /\.dspec-dot-ring-solid\{box-shadow:0 0 0 1\.5px currentColor\}/)
    assert.match(panel.panelCss, /prefers-reduced-motion: reduce\)\{\.dspec-dot-pulse\{animation:none\}\}/)
    assert.equal(panel.styles.dot.width, '7px')
    assert.equal(clientSource.includes('className: `dspec-dot dspec-dot-${model.header.shape}`'), true)
    assert.equal(clientSource.includes("'aria-label': model.header.hint"), true)
  })

  await test('панель: гейты — жирные подписи с цветом, без отметок', () => {
    const model = panel.popoverModel(panel.normalizePayload({
      spec: '011',
      stage: 'sliced',
      gates: { gate1: 'approved', gate1At: '2026-12-05', gate2: 'pending' },
    }), tRu)
    // Отметок «✓» и «○» больше нет: только текст, тон и подсказка.
    assert.equal(model.gates[0].mark, undefined)
    assert.equal(model.gates[0].icon, undefined)
    assert.equal(model.gates[0].tone, 'ok')
    assert.equal(model.gates[0].title, 'Г1: одобрен 2026-12-05')
    assert.equal(model.gates[1].tone, 'neutral')
    assert.equal(model.gates[1].text, 'отчёт не открыт')
    assert.equal(model.gates[1].title, 'Г2: отчёт не открыт')
    // Устаревшее одобрение красит Г1, сбой опроса — обе подписи (AC-007).
    const staleApproval = panel.popoverModel(panel.normalizePayload({
      spec: '011',
      stage: 'implemented',
      gates: { gate1: 'approved', gate1At: '2026-12-05', gate2: 'pending' },
      warnings: ['одобрение устарело: артефакты менялись'],
    }), tRu)
    assert.equal(staleApproval.gates[0].tone, 'error')
    assert.equal(staleApproval.gates[1].tone, 'neutral')
    const failedGates = panel.popoverModel(panel.normalizePayload({
      spec: '011', stage: 'sliced', gates: { gate1: 'approved' },
    }), tRu, true)
    assert.equal(failedGates.gates[0].tone, 'error')
    assert.equal(failedGates.gates[1].tone, 'error')
    assert.equal(clientSource.includes("'aria-label': gate.title"), true)
    assert.equal(panel.styles.gateLabel.fontWeight, 600)
    assert.equal(panel.styles.gateLabel.whiteSpace, 'nowrap')
    assert.equal(panel.styles.headerGates.flex, '0 0 auto')
    assert.equal(panel.styles.headerText.minWidth, 0)
    // Блока «Гейты» в разметке попапа больше нет.
    assert.equal(clientSource.includes("key: 'gates'"), false)
    assert.match(clientSource, /model\.gates\.map\(\(gate\) => h\('span'/)
  })

  await test('панель: проверки уходят в предупреждения, порядок блоков', () => {
    const model = panel.popoverModel(panel.normalizePayload({
      spec: '011', stage: 'draft', topic: 'Тема', checks: 'спека не заполнена',
    }), tRu)
    assert.equal(model.warnings.items.includes('проверки: спека не заполнена'), true)
    assert.equal(model.warnings.more, 0)
    // Без предупреждений и проверок блок пуст — разделитель не рисуется (AC-004).
    const clean = panel.popoverModel(panel.normalizePayload({ spec: '011', stage: 'sliced' }), tRu)
    assert.equal(clean.warnings.items.length, 0)
    assert.match(clientSource, /if \(model\.warnings\.items\.length > 0\)/)
    // В разметке факты идут выше предупреждений, разделитель — у блока предупреждений.
    const factsAt = clientSource.indexOf("key: 'facts'")
    const warnAt = clientSource.indexOf("key: 'warn'")
    assert.ok(factsAt > 0 && warnAt > 0 && factsAt < warnAt)
    assert.match(clientSource, /styles\.warn, \.\.\.styles\.divider/)
  })

  await test('панель: сбой опроса сохраняет прежний снимок', () => {
    const payload = panel.normalizePayload({ spec: '007-praki', status: 'Draft' })
    assert.equal(panel.summaryText(payload, tRu, true), '007 · Draft · нет данных')
    const model = panel.popoverModel(payload, tRu, true)
    assert.equal(model.header.tone, 'error')
    assert.equal(model.header.stale, true)
  })


  await test('панель: последний ответ побеждает, действие перезапрашивает снимок', () => {
    assert.equal(typeof panel.pickLatest, 'function')
    // Старый ответ с меньшим номером не перезаписывает более свежий снимок.
    const fresh = { payload: { spec: '010' }, stale: false, error: '', seq: 2 }
    const older = panel.pickLatest(fresh, 1, { payload: { spec: '009' }, stale: false, error: '' })
    assert.equal(older, fresh)
    assert.equal(older.payload.spec, '010')
    assert.equal(older.seq, 2)
    // Новый ответ применяется и запоминает свой номер.
    const next = panel.pickLatest(fresh, 3, { payload: { spec: '011' }, stale: false, error: '' })
    assert.equal(next.payload.spec, '011')
    assert.equal(next.seq, 3)
    // Первый ответ применяется к пустому состоянию.
    const first = panel.pickLatest({ payload: null, stale: false, error: '' }, 1, { payload: { spec: '009' }, stale: false, error: '' })
    assert.equal(first.payload.spec, '009')
    assert.equal(first.seq, 1)
    // Ошибка сохраняет снимок и тоже не откатывает номер назад.
    const failed = panel.pickLatest(next, 4, { payload: next.payload, stale: true, error: 'HTTP 500' })
    assert.equal(failed.payload.spec, '011')
    assert.equal(failed.stale, true)
    assert.equal(failed.seq, 4)
    assert.equal(panel.pickLatest(failed, 3, { payload: { spec: '009' }, stale: false, error: '' }).payload.spec, '011')
    // AC-019: счётчик запроса растёт, а действия вызывают внеочередной перезапрос.
    assert.match(clientSource, /requestSeq\.current \+= 1/)
    assert.match(clientSource, /seq === requestSeq\.current/)
    assert.match(clientSource, /setView\(\(current\) => pickLatest\(current, seq,/)
    const reloads = clientSource.match(/reloadRef\.current\?\.\(\)/g) ?? []
    assert.ok(reloads.length >= 2, `перезапрос после действия не найден: ${reloads.length}`)
  })

}
