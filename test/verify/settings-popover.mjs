/**
 * Страницы попапа и шестерёнка (спека 025, FR-001, FR-002, T-003).
 *
 * AC-001…AC-006: в списке действий нет раздела настроек, шестерёнка в шапке
 * открывает страницу «Настройки», «назад» и `Escape` возвращают список,
 * значения не меняются; список спек и новая спека — тоже страницы «назад ·
 * заголовок» без блоков спеки и сессии; выбор и создание спеки закрывают
 * попап и отправляют ту же команду, что и раньше.
 *
 * Модель и разметка проверяются без DOM: компоненты попапа грузятся в vm
 * через заглушку React (см. panel-stub.mjs), а поведение — по исходнику и по
 * чистым функциям модели.
 */

import assert from 'node:assert/strict'

import { loadPanel } from './panel-stub.mjs'

const { clientSource, panel, tRu, tEn } = await loadPanel()

/** Исходник без переводов строк: проверки «есть ли вызов» не зависят от CRLF. */
const source = clientSource.replace(/\r\n/g, '\n')

/**
 * Найти участок исходника от `start` до `end` (исключая): так проверяются
 * отдельные компоненты, а не весь клиент целиком.
 * @param {string} start — подстрока начала.
 * @param {string} end — подстрока конца.
 */
function slice(start, end) {
  const from = source.indexOf(start)
  assert.ok(from >= 0, `нет участка «${start}»`)
  const to = source.indexOf(end, from + start.length)
  assert.ok(to > from, `нет конца «${end}» после «${start}»`)
  return source.slice(from, to)
}

/** Тело Popover: от объявления до SpecBar. */
const popover = () => slice('function Popover(', 'function SpecBar(')
/** Тело SpecBar: от объявления до возврата модуля. */
const specBar = () => slice('function SpecBar(', 'return {\n      inject:')
/** Участок с телом страницы: от `const pageBody` до ряда действий. */
const pageBody = () => slice('const pageBody =', 'const actionArea =')
/** Заголовки страниц: модульная функция `pageTitle`. */
const titleFn = () => slice('function pageTitle(', 'function pickControl(')

/** Снимок попапа с активной спекой, карточкой обсуждения и настройками. */
const PAYLOAD = {
  spec: '025-demo',
  topic: 'Страницы попапа',
  stage: 'working',
  sessionName: 'сессия 025',
  progress: { tasksDone: 1, tasksTotal: 3 },
  gates: { gate1: 'approved', gate1At: '2026-12-06', gate2: 'pending' },
  discuss: {},
  opinions: 'auto',
  roles: ['analyst'],
  warnings: ['одобрение устарело: артефакты менялись'],
  report: 'context/spec/025-demo/verification-report.md',
  settings: [
    { key: 'review', title: 'Слепое ревью', value: 'blocking', allowed: ['off', 'advisory', 'blocking'], scope: 'spec', group: 'checks' },
    { key: 'batching', title: 'Батчинг', value: 'all', allowed: ['slice', 'all'], scope: 'common', group: 'run' },
  ],
  specs: [
    { id: '025', topic: 'текущая', stage: 'working', done: false },
    { id: '022', topic: 'закрытая', stage: 'done', done: true },
  ],
}

/**
 * Набор тестов: страницы попапа, шестерёнка, «назад», Escape.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  await test('FR-001/AC-001: в списке действий нет настроек, в шапке — шестерёнка с aria-label', () => {
    // Настройки ушли из списка действий: секции собираются без них.
    assert.equal(source.includes('SettingsSection'), false, 'старый раздел настроек остался в клиенте')
    const pop = popover()
    assert.equal(pop.includes("key: 'settings-section'"), false, 'настройки снова в списке действий')
    assert.equal(pop.includes('h(SettingsPage'), true, 'страницы настроек нет вовсе')
    // Модель списка действий: настройки в нём не появляются.
    const model = panel.popoverModel(panel.normalizePayload(PAYLOAD), tRu)
    assert.equal(model.actions.some((action) => action.key === 'settings'), false, 'настройки в ряду действий')
    assert.equal(model.actions.some((action) => action.kind === 'settings'), false)
    // Шестерёнка — кнопка шапки с aria-label из словаря.
    const head = slice("h('div', { className: 'dspec-popover-head', style: styles.popoverHead }", '// Список действий — его тело')
    assert.match(head, /className: 'dspec-gear'/)
    assert.match(head, /'aria-label': t\('action\.settings'\)/)
    assert.match(head, /onClick: \(\) => setPage\(/)
    // aria-label и подпись есть в обоих словарях, иконка — «⚙».
    assert.equal(tRu('action.settings'), 'Настройки')
    assert.equal(tEn('action.settings'), 'Settings')
    assert.match(head, /\}, '⚙'\)/)
    // Шестерёнка первой в шапке: за ней точка, текст и закрытие.
    const gearAt = head.indexOf("className: 'dspec-gear'")
    assert.ok(gearAt >= 0 && gearAt < head.indexOf('dspec-dot dspec-dot-'), 'шестерёнка не первая')
  })

  await test('FR-001/AC-002: шестерёнка открывает страницу «Настройки» без данных спеки и сессии', () => {
    const pop = popover()
    // Страница выбирается до отрисовки секций: тело действий — отдельный узел.
    assert.match(pop, /const pageBody = page === 'picker'/)
    assert.match(pop, /page === 'settings'\n(\s*)\? h\(SettingsPage, \{ model: model\.settings, t, run \}\)/)
    // У страницы свой заголовок и кнопка «назад» в общей шапке.
    assert.match(pop, /const pageHead = h\('div', \{ key: 'page-head', style: styles\.pageHead \}/)
    assert.match(pop, /pageTitle\(page, t\)/)
    // Данные спеки, сессия, обсуждение и предупреждения — только в actionsBody.
    const body = slice('const sessionRow = h(', 'const element = h(')
    for (const marker of ["key: 'session-row'", 'const actionsBody = h(', '...sections']) {
      assert.ok(body.includes(marker), `в теле списка действий нет ${marker}`)
    }
    // На страницах тело действий не рисуется: у них только шапка и pageBody.
    assert.match(pop, /page === 'actions' \? actionsBody : pageHead/)
    assert.match(pop, /page === 'actions' \? actionArea : pageBody/)
    // Заголовки страниц — в модели и в словаре.
    const model = panel.popoverModel(panel.normalizePayload(PAYLOAD), tRu)
    assert.equal(model.pages.titles.settings, tRu('label.settings'))
    assert.equal(model.settings.title, tRu('label.settings'))
    assert.deepEqual([...model.pages.names], ['actions', 'picker', 'input', 'settings'])
    // Страница настроек — карточки с группами; строки «обсуждение» в ней нет.
    const settingsPage = slice('function SettingsPage(', 'function Popover(')
    assert.equal(settingsPage.includes('discuss'), false, 'страница настроек тянет обсуждение')
    assert.equal(settingsPage.includes('model.session'), false, 'страница настроек тянет сессию')
    assert.equal(settingsPage.includes('warnings'), false, 'страница настроек тянет предупреждения')
  })

  await test('FR-001/AC-003: «назад» и Escape возвращают список действий, значения не меняются', () => {
    const pop = popover()
    // «Назад» — часть общей шапки страницы; onClick только меняет страницу.
    assert.match(pop, /const back = h\('button', \{\n(\s*)ref: backRef,/)
    assert.match(pop, /onClick: \(\) => setPage\('actions'\)/)
    const backBlock = slice('const back = h(', '// Шапка страницы')
    assert.equal(backBlock.includes('run('), false, '«назад» отправляет команду')
    // Фокус попадает на «назад» при открытии страницы.
    assert.match(pop, /backRef\.current\?\.focus\?\.\(\)/)
    // Escape: сначала страница, потом попап — в SpecBar, где живёт open.
    const bar = specBar()
    assert.match(bar, /if \(page !== 'actions'\) \{/)
    assert.match(bar, /setPage\('actions'\)\n(\s*)return/)
    assert.match(bar, /setOpen\(false\)\n(\s*)headRef\.current\?\.focus\(\)/)
    // Спека 027: в InfoTip тоже есть `const onKey = (event) => {`, берём последний — обработчик SpecBar.
    const anchors = [...source.matchAll(/const onKey = \(event\) => \{/g)]
    assert.ok(anchors.length >= 2, 'нет обработчика Escape')
    const onKeyStart = anchors[anchors.length - 1].index
    const onKey = source.slice(onKeyStart, source.indexOf('const onPointer = ', onKeyStart))
    assert.ok(onKey.indexOf("page !== 'actions'") < onKey.indexOf('setOpen(false)'),
      'Escape закрывает попап раньше страницы')
    // Страница — состояние SpecBar, а не Popover: Escape её видит.
    assert.match(bar, /const \[page, setPage\] = React\.useState\('actions'\)/)
    assert.match(bar, /page, setPage \}\) : null/)
    // Подсказка «ⓘ» гасит свой Escape и не закрывает страницу (AC-013).
    // Спека 027: Escape ловится на document в capture раньше обработчика
    // SpecBar, закрывает только подсказку и гасит событие.
    const tip = slice('function InfoTip(', 'function ToggleControl(')
    assert.match(tip, /if \(event\.key !== 'Escape'\) return\s*\n\s*event\.preventDefault\?\.\(\)\s*\n\s*event\.stopPropagation\?\.\(\)\s*\n\s*hide\(\)/)
    assert.match(tip, /document\.addEventListener\('keydown', onKey, true\)/)
    assert.match(tip, /document\.removeEventListener\('keydown', onKey, true\)/)
    // В SpecBar первым идёт обработчик Escape (в InfoTip свой такой же, но он в другом участке).
    const specBarSection = specBar()
    const specOnKeyStart = specBarSection.indexOf('const onKey = (event) => {')
    assert.ok(specOnKeyStart >= 0, 'нет обработчика Escape страницы')
    assert.match(specBarSection.slice(specOnKeyStart, specBarSection.indexOf('const onPointer = ', specOnKeyStart)), /if \(page !== 'actions'\) \{/)
    assert.ok(specOnKeyStart < specBarSection.indexOf("document.addEventListener('keydown', onKey)"), 'Escape страницы слушается не в SpecBar')
    // Возврат к списку действий — без команд: ни `run`, ни `act` в onKey.
    assert.equal(onKey.includes('run('), false, 'Escape отправляет команду')
  })

  await test('FR-002/AC-004: список спек — страница с «назад · заголовок», без блоков спеки', () => {
    const pop = popover()
    const body = pageBody()
    // Заголовок страницы выбирается по её имени (модульная функция).
    assert.match(titleFn(), /if \(page === 'picker'\) return t\('picker\.title'\)/)
    assert.equal(tRu('picker.title'), 'Выбор спеки')
    assert.equal(tEn('picker.title'), 'Choose a spec')
    // На странице только «назад», заголовок и список спек.
    const picker = slice("const pageBody = page === 'picker'", ": page === 'input'")
    assert.match(picker, /model\.picker\.specs\.map/)
    for (const marker of ['progress', 'gates', 'warnings', 'SettingsPage', 'session']) {
      assert.equal(picker.includes(marker), false, `в списке спек рисуется ${marker}`)
    }
    // Ряд действий на страницах не рисуется вовсе.
    assert.match(pop, /const actionArea = page === 'actions'/)
    // Список спек показывает стадию, которую даёт host (FR-005).
    assert.match(picker, /spec\.stage === '' \? t\('label\.empty'\) : spec\.stage/)
    assert.ok(body.includes("page === 'input'"), 'нет страницы новой спеки')
  })

  await test('FR-002/AC-005: новая спека — только «назад», заголовок, поле и кнопка', () => {
    const input = slice(": page === 'input'", ': page === \'settings\'')
    assert.match(input, /id: 'dspec-new-spec'/)
    assert.match(input, /onChange: \(event\) => setDraft\(event\.target\.value\)/)
    assert.match(input, /onClick: \(\) => submitNewSpec\(\)/)
    // Заголовок и подсказка — из словаря.
    assert.equal(tRu('input.title'), 'Новая спека')
    assert.equal(tEn('input.title'), 'New spec')
    assert.match(input, /t\('prompt\.newSpec'\)/)
    // Никаких блоков спеки, сессии, прогресса и настроек на странице нет.
    for (const marker of ['progress', 'gates', 'warnings', 'discuss', 'SettingsPage']) {
      assert.equal(input.includes(marker), false, `на странице создания спеки ${marker}`)
    }
  })

  await test('FR-002/AC-006: выбор и создание спеки закрывают попап и шлют команду', () => {
    const pop = popover()
    // Выбор: та же команда `/dspec switch <id>` и закрытие попапа.
    assert.match(pop, /run\(`\/dspec switch \$\{spec\.id\}`\)\n(\s*)close\(\)/)
    // Создание: тема уходит в `/dspec new`, попап закрывается; пустая — нет.
    assert.match(pop, /const topic = draft\.trim\(\)\n(\s*)if \(topic === ''\) return\n(\s*)run\(`\/dspec new \$\{topic\}`\)\n(\s*)close\(\)/)
    // Кнопка создания ждёт непустую тему: пустой ввод не отправляется.
    assert.match(pop, /disabled: draft\.trim\(\) === ''/)
    // Открытие страницы перезапрашивает снимок: список спек не устаревает.
    assert.match(pop, /if \(action\.kind === 'picker'\) \{\n(\s*)\/\/ Список спек мог устареть[\s\S]*?refresh\?\.\(\)\n(\s*)setPage\('picker'\)/)
    assert.match(pop, /setPage\('input'\)/)
  })

  await test('страницы: словари совпадают, заголовки и подписи на месте', () => {
    const ruKeys = Object.keys(panel.dictionaries.ru).sort()
    const enKeys = Object.keys(panel.dictionaries.en).sort()
    assert.deepEqual(ruKeys, enKeys)
    for (const key of ['action.settings', 'settings.back', 'picker.title', 'input.title', 'label.settings']) {
      assert.ok(ruKeys.includes(key), `нет ключа ${key}`)
    }
    // «Назад» — своя подпись страницы, общая для всех трёх страниц.
    assert.equal(tRu('settings.back'), 'Назад')
    assert.equal(tEn('settings.back'), 'Back')
    // У списка действий заголовка нет: страница — это состояние, не надпись.
    const model = panel.popoverModel(panel.normalizePayload(PAYLOAD), tRu)
    assert.equal(model.pages.titles.actions, undefined)
    // Старая кнопка «назад» набора действий осталась в словаре: ею подписана
    // страница («← назад»), но заголовок списка действий не рисуется.
    assert.ok('action.back' in panel.dictionaries.ru)
    // Экранная стилизация шапки страницы: заголовок усекается, не переносится.
    assert.equal(panel.styles.pageHead.display, 'flex')
    assert.equal(panel.styles.pageTitle.textOverflow, 'ellipsis')
    assert.equal(panel.styles.pageTitle.whiteSpace, 'nowrap')
    assert.equal(panel.styles.gear.background, 'transparent')
  })
}
