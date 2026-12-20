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
      stage: 'ready',
      progress: { tasksDone: 2, tasksTotal: 7, currentTask: 'T-003' },
      gates: { gate1: 'pending', gate1At: '', gate2: 'pending' },
      project: 'PROJECT.md',
      sessionName: 'панель 007',
      warnings: ['a', 'b', 'c'],
    })
    const model = panel.popoverModel(payload, tRu)
    assert.equal(model.header.tone, 'warn')
    assert.equal(model.header.stage, 'ready')
    assert.equal(model.warnings.items.length, 2)
    assert.equal(model.warnings.more, 1)
    assert.equal(model.progress.text, '2/7')
    assert.equal(model.progress.current, 'T-003')
    assert.equal(model.gates[0].text, 'Не одобрен')
    assert.equal(model.gates[1].text, 'Отчёт не открыт')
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
    assert.equal(tEn('action.session'), 'Session')
    const en = panel.popoverModel(payload, tEn)
    assert.equal(en.gates[0].text, 'Not approved')
    assert.equal(en.gates[1].text, 'Report not open')
    assert.equal(en.actions[0].label, 'Session')
    assert.equal(en.actions[1].label, 'Switch')
    assert.equal(en.actions[2].label, 'New')
    // Отчёт добавляет ещё одно действие — тоже команда. Ряд команд теперь:
    // plan, build, accept, status плюс report (спека 024: у draft рычаг plan).
    const withReport = panel.popoverModel(panel.normalizePayload({ spec: '007', stage: 'ready', report: 'r.md' }), tRu)
    // Спека 027: добавлен detach, до report теперь 9 действий.
    assert.deepEqual([withReport.actions.length, withReport.actions[7].key, withReport.actions[7].kind, withReport.actions[8].key, withReport.actions[8].kind], [9, 'detach', 'command', 'report', 'command'])
    // Основная кнопка: review — accept, остальные стадии — build (или status).
    const review = panel.popoverModel(panel.normalizePayload({ spec: '007', stage: 'review' }), tRu)
    assert.equal(review.actions.filter((action) => action.primary).map((action) => action.key).join(','), 'accept')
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
    // Спека 025: тело списка действий собрано из строки сессии и секций.
    const elementAt = clientSource.indexOf("const element = h('div'")
    const headAt = clientSource.indexOf('const sessionRow = h(')
    const sectionsAt = clientSource.indexOf('...sections)')
    assert.ok(elementAt > 0, 'нет корневого элемента попапа')
    assert.ok(headAt > 0 && headAt < sectionsAt, 'строка сессии не выше предупреждений и фактов')
    assert.ok(clientSource.indexOf('const actionsBody = h(') > headAt, 'нет тела списка действий')
    assert.ok(elementAt > sectionsAt, 'тело списка действий не в попапе')
    assert.equal(clientSource.includes("key: 'context'"), false, 'блок context остался в попапе')
  })

  await test('панель: список спек, пустой снимок и иконка refresh', () => {
    // Снимок без массива: пустой список, а не падение.
    assert.equal(panel.normalizePayload({ specs: 'x' }).specs.length, 0)
    const specs = panel.normalizePayload({
      specs: [
        { id: '010', topic: 'текущая', stage: 'ready', status: 'Draft', done: false },
        { id: '009', topic: 42, stage: 'review', status: 'Draft', done: false },
        { id: '005', topic: 'завершённая', stage: 'done', status: 'Completed', done: true },
        { topic: 'без номера', stage: 'draft' },
      ],
    }).specs
    assert.equal(Array.from(specs, (spec) => spec.id).join(','), '010,009,005')
    assert.equal(specs[1].topic, '42', 'поля приводятся к строкам')
    assert.equal(specs[2].done, true)
    assert.equal(specs[0].done, false)
    // FR-001, AC-003: стадия проходит в список спек из снимка как есть,
    // поля статуса в элементе списка нет.
    assert.equal(Array.from(specs, (spec) => spec.stage).join(','), 'ready,review,done')
    for (const spec of specs) {
      assert.equal('scenario' in spec, false, `${spec.id}: слой статуса в списке`)
      assert.equal('status' in spec, false, `${spec.id}: поле статуса в списке`)
    }
    // Порядок даёт host: незавершённые по убыванию, затем последняя завершённая.
    const model = panel.popoverModel({ specs }, tRu)
    assert.equal(Array.from(model.picker.specs, (spec) => spec.id).join(','), '010,009,005')
    assert.equal(Array.from(model.picker.specs, (spec) => spec.stage).join(','), 'ready,review,done')
    assert.equal(model.picker.empty, false)
    // В списке спек показывается стадия: строка пикера берёт `spec.stage`
    // и падает на пустом значении в «нет».
    const pickerLine = clientSource.split('\n').find((line) => line.includes('styles.pickerStage }, ` · '))
    assert.ok(pickerLine !== undefined && pickerLine.includes('spec.stage'), 'в списке спек не стадия')
    assert.equal(pickerLine.includes('spec.scenario'), false, 'в списке спек остался сценарный статус')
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
    // Действие из панели перезапрашивает снимок сразу и повторно (AC-019).
    assert.match(clientSource, /reloadRef\.current\?\.\(\)/)
    assert.match(clientSource, /setTimeout\(\(\) => reloadRef\.current\?\.\(\), 900\)/)
    // Строка пикера отправляет команду переключения с id спеки.
    assert.match(clientSource, /\/dspec switch \$\{spec\.id\}/)
    // Поле темы уходит в композер как есть.
    assert.match(clientSource, /\/dspec new \$\{topic\}/)
  })

  await test('панель: действия в два ряда — движение спеки и дополнительные', () => {
    const { actions, actionsRow, actionsSecondary, button, buttonPrimary } = panel.styles
    assert.equal(actions.display, 'flex')
    assert.equal(actions.flexDirection, 'column')
    assert.equal(actions.marginTop, '10px')
    assert.equal(actionsRow.display, 'flex')
    assert.equal(actionsRow.flexWrap, 'wrap')
    assert.equal(actionsRow.gap, '6px')
    assert.equal(actionsSecondary.flexWrap, 'wrap')
    for (const style of [button, buttonPrimary]) {
      assert.equal(style.padding, '4px 10px')
      assert.equal(style.whiteSpace, 'nowrap')
      assert.equal(style.flex, '0 0 auto')
    }
    // Кнопка disabled: атрибут, без подмены title.
    assert.match(clientSource, /disabled: action\.disabled === true/)
    assert.match(clientSource, /if \(action\.kind === 'session'\)/)
    assert.match(clientSource, /const movementKeys = \['plan', 'build', 'accept'\]/)
    assert.match(clientSource, /className: 'dspec-actions-row'/)
  })

  await test('панель: словари ru и en совпадают по ключам', () => {
    const ruKeys = Object.keys(panel.dictionaries.ru).sort()
    const enKeys = Object.keys(panel.dictionaries.en).sort()
    assert.deepEqual(ruKeys, enKeys)
    for (const key of ['action.switch', 'action.newSpec', 'action.back', 'prompt.newSpec', 'action.refreshShort', 'action.refreshTitle', 'action.plan']) {
      assert.ok(ruKeys.includes(key), `нет ключа ${key}`)
    }
    assert.equal(ruKeys.includes('action.refresh'), false, 'длинный action.refresh удалён')
    assert.equal(panel.dictionaries.ru['action.session'], 'Сессия')
    assert.equal(panel.dictionaries.en['action.session'], 'Session')
    assert.equal(panel.dictionaries.ru['action.newSpec'], 'Новая')
    assert.equal(panel.dictionaries.en['action.newSpec'], 'New')
    assert.equal(panel.dictionaries.ru['gate.reportMissing'], 'Отчёт не открыт')
    assert.equal(panel.dictionaries.en['gate.reportMissing'], 'Report not open')
    assert.equal(panel.dictionaries.ru['action.refreshShort'], '↻')
    assert.equal(panel.dictionaries.en['prompt.newSpec'], 'Which spec do we start?')
  })

  await test('панель: неполный снимок не роняет попап', () => {
    const empty = panel.normalizePayload({})
    // Нет ни гейтов, ни предупреждений: пустые дефолты, снимок не падает.
    assert.deepEqual([empty.gates.gate1, empty.warnings.length], ['pending', 0])
    const model = panel.popoverModel({}, tRu)
    assert.equal(model.hasSpec, false)
    assert.equal(model.progress, null)
    assert.equal(model.session.value, 'Нет')
    assert.equal(model.header.tone, 'neutral')
    assert.equal(model.header.stage, '', 'без спеки стадия не выводится')
    // Без спеки — только выбор: переключиться или создать; команд стадии нет.
    assert.equal(Array.from(model.actions, (action) => `${action.key}${action.primary ? '*' : ''}`).join(','), 'switch,newSpec*')
    assert.equal(model.actions.some((action) => action.kind === 'command'), false)
    assert.equal('scenario' in empty, false, 'в снимке нет слоя статуса')
  })

  await test('панель: светофор стадии — тон, форма и подсказка', () => {
    const headerOf = (stage) => panel.popoverModel(panel.normalizePayload({ spec: '011', stage }), tRu).header
    const stages = ['draft', 'ready', 'working', 'review', 'done']
    assert.deepEqual(
      stages.map((stage) => headerOf(stage).tone),
      ['neutral', 'warn', 'active', 'warn', 'ok'],
    )
    assert.deepEqual(
      stages.map((stage) => headerOf(stage).shape),
      ['dot', 'dot', 'pulse', 'ring-gap', 'ring-solid'],
    )
    // Предупреждения не красят точку: решение принимает стадия (FR-004).
    const warned = panel.popoverModel(panel.normalizePayload({
      spec: '011', stage: 'done', warnings: ['x'],
    }), tRu)
    assert.equal(warned.header.tone, 'ok')
    // Ошибка опроса важнее стадии.
    const failed = panel.popoverModel(panel.normalizePayload({ spec: '011', stage: 'done' }), tRu, true)
    assert.equal(failed.header.tone, 'error')
    // Подсказка различает ожидание приёмки, запуска и черновик.
    assert.equal(headerOf('review').hint, 'Стадия: ждёт приёмки')
    assert.equal(headerOf('draft').hint, 'Стадия: черновик')
    assert.equal(headerOf('ready').hint, 'Стадия: ждёт запуска')
    assert.equal(headerOf('working').hint, 'Стадия: идут работы')
    assert.equal(headerOf('done').hint, 'Стадия: закрыто')
    assert.equal(panel.popoverModel(panel.normalizePayload({}), tRu, true).header.hint, 'Нет данных')
    // Неизвестная стадия не роняет панель.
    assert.equal(headerOf('unknown').tone, 'neutral')
    // FR-001, AC-003: шапка показывает только стадию; поля статуса в ней нет,
    // даже если снимок приходит с чужим `status`.
    const done = panel.popoverModel(panel.normalizePayload({
      spec: '011', stage: 'done', status: 'Completed',
    }), tRu)
    assert.equal(done.header.stage, 'done')
    assert.equal('status' in done.header, false, 'в шапке снова поле статуса')
    const workingDraft = panel.popoverModel(panel.normalizePayload({
      spec: '011', stage: 'working', status: 'Draft',
    }), tRu)
    assert.equal(workingDraft.header.stage, 'working', 'AC-001: одобренная спека — working')
    // В шапке нет второго поля со словарём статусов.
    assert.equal('scenario' in headerOf('working'), false)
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
      stage: 'review',
      gates: { gate1: 'approved', gate1At: '2026-12-05', gate2: 'ready' },
    }), tRu)
    // Отметок «✓» и «○» больше нет: только текст, тон и подсказка.
    assert.equal(model.gates[0].mark, undefined)
    assert.equal(model.gates[0].icon, undefined)
    assert.equal(model.gates[0].tone, 'ok')
    assert.equal(model.gates[0].title, 'Г1: Одобрен 2026-12-05')
    assert.equal(model.gates[1].tone, 'ok')
    assert.equal(model.gates[1].text, 'Отчёт готов')
    assert.equal(model.gates[1].title, 'Г2: Отчёт готов')
    // Устаревшее одобрение красит Г1, сбой опроса — обе подписи (AC-007).
    const staleApproval = panel.popoverModel(panel.normalizePayload({
      spec: '011',
      stage: 'working',
      gates: { gate1: 'approved', gate1At: '2026-12-05', gate2: 'pending' },
      warnings: ['одобрение устарело: артефакты менялись'],
    }), tRu)
    assert.equal(staleApproval.gates[0].tone, 'error')
    assert.equal(staleApproval.gates[1].tone, 'neutral')
    const failedGates = panel.popoverModel(panel.normalizePayload({
      spec: '011', stage: 'ready', gates: { gate1: 'pending' },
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
    assert.equal(model.warnings.items.includes('Проверки: спека не заполнена'), true)
    assert.equal(model.warnings.more, 0)
    // Без предупреждений и проверок блок пуст — разделитель не рисуется (AC-004).
    const clean = panel.popoverModel(panel.normalizePayload({ spec: '011', stage: 'ready' }), tRu)
    assert.equal(clean.warnings.items.length, 0)
    assert.match(clientSource, /if \(model\.warnings\.items\.length > 0\)/)
    // В разметке факты идут выше предупреждений, разделитель — у блока предупреждений.
    const factsAt = clientSource.indexOf("key: 'facts'")
    const warnAt = clientSource.indexOf("key: 'warn'")
    assert.ok(factsAt > 0 && warnAt > 0 && factsAt < warnAt)
    assert.match(clientSource, /styles\.warn, \.\.\.styles\.divider/)
  })

  await test('FR-004: переключение спеки меняет стадию и данные панели', () => {
    // AC-003: стадия берётся из снимка и совпадает в чипе и в шапке попапа.
    const payloadOf = (spec, stage) => panel.normalizePayload({ spec, stage })
    const first = panel.popoverModel(payloadOf('011-popap', 'working'), tRu)
    const second = panel.popoverModel(payloadOf('013-vizual', 'ready'), tRu)
    assert.equal(first.header.stage, 'working')
    assert.equal(second.header.stage, 'ready')
    assert.equal(second.header.id, '013')
    assert.equal(panel.summaryText(payloadOf('011-popap', 'working'), tRu), '011 · working')
    assert.equal(panel.summaryText(payloadOf('013-vizual', 'ready'), tRu), '013 · ready')
    // Новый снимок применяется к показанному состоянию.
    const next = panel.pickLatest(
      { payload: { spec: '011-popap', stage: 'working' }, stale: false, error: '', seq: 1 },
      2,
      { payload: { spec: '013-vizual', stage: 'ready' }, stale: false, error: '' },
    )
    assert.equal(panel.popoverModel(next.payload, tRu).header.stage, 'ready')
    // Действие из панели перезапрашивает снимок сразу и повторно.
    assert.equal(clientSource.includes('reloadRef.current?.()'), true)
    assert.equal(clientSource.includes('setTimeout(() => reloadRef.current?.(), 900)'), true)
  })

  await test('панель: сбой опроса сохраняет прежний снимок', () => {
    const payload = panel.normalizePayload({ spec: '007-praki', stage: 'draft' })
    assert.equal(panel.summaryText(payload, tRu, true), '007 · draft · Нет данных')
    // Без стадии в снимке normalizePayload подставляет draft — подпись не выдумывается.
    assert.equal(panel.summaryText(panel.normalizePayload({ spec: '007-praki' }), tRu, true), '007 · draft · Нет данных')
    // Поле статуса в снимке не заводится, даже если оно пришло от старого host.
    assert.equal('status' in panel.normalizePayload({ spec: '007-praki', status: 'Draft' }), false)
    const model = panel.popoverModel(payload, tRu, true)
    assert.equal(model.header.tone, 'error')
    assert.equal(model.header.stale, true)
  })

  await test('панель: последний ответ побеждает, действие перезапрашивает снимок', () => {
    assert.equal(typeof panel.pickLatest, 'function')
    const request = (spec, seq) => ({ payload: { spec }, stale: false, error: '', seq })
    // Старый ответ не перезаписывает свежий, новый — применяется со своим номером.
    assert.equal(panel.pickLatest(request('010', 2), 1, { payload: { spec: '009' }, stale: false, error: '' }).payload.spec, '010')
    assert.equal(panel.pickLatest(request('010', 2), 3, { payload: { spec: '011' }, stale: false, error: '' }).seq, 3)
    // Ошибка сохраняет снимок и не откатывает номер; номер назад не идёт.
    const failed = panel.pickLatest(request('010', 2), 4, { payload: { spec: '010' }, stale: true, error: 'HTTP 500' })
    assert.deepEqual([failed.payload.spec, failed.stale, failed.seq], ['010', true, 4])
    assert.equal(panel.pickLatest(failed, 3, { payload: { spec: '009' }, stale: false, error: '' }).payload.spec, '010')
    // AC-019: внеочередной перезапрос после действия случается минимум дважды.
    assert.match(clientSource, /seq === requestSeq\.current/)
    assert.ok((clientSource.match(/reloadRef\.current\?\.\(\)/g) ?? []).length >= 2, 'перезапрос после действия не найден')
  })

  // gatesFor — гейты пяти стадий — перенесён в panel-stages.mjs (лимит 400 строк).

}
