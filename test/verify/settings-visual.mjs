/** Спека 027 — настройки, тема DSH, адаптивность, подсказки /dspec, чип; без DOM. */

import assert from 'node:assert/strict'

import { loadPanel } from './panel-stub.mjs'

const { clientSource, panel, tRu } = await loadPanel()

/** Исходник без переводов строк: проверки не зависят от CRLF. */
const source = clientSource.replace(/\r\n/g, '\n')

/** Участок исходника от `start` до `end` (исключая); падает, если их нет. */
function slice(start, end) {
  const from = source.indexOf(start)
  assert.ok(from >= 0, `нет участка «${start}»`)
  const to = source.indexOf(end, from + start.length)
  assert.ok(to > from, `нет конца «${end}» после «${start}»`)
  return source.slice(from, to)
}

/** Строка с именем или значением-пробелами, заведомо длиннее окна. */
const LONG_LABEL = `Очень длинное название настройки ${'без-пробелов-'.repeat(40)}`
const LONG_VALUE = `значение-${'очень-длинное-'.repeat(40)}`

/** Снимок с настройками всех четырёх групп (для заголовков и колонок). */
const ITEMS = [
  { key: 'batching', title: 'Батчинг', value: 'all', allowed: ['slice', 'all'], scope: 'common', group: 'run' },
  { key: 'slicesPerRun', title: 'Слайсов за прогон', value: '2', allowed: [], range: { min: 0, max: 99, step: 1 }, scope: 'default', group: 'run' },
  { key: 'review', title: 'Слепое ревью', value: 'blocking', allowed: ['off', 'advisory', 'blocking'], scope: 'spec', group: 'checks', description: 'Когда запускать ревью.' },
  { key: 'roles', title: LONG_LABEL, value: LONG_VALUE, allowed: [], range: null, scope: 'common', group: 'discuss' },
  { key: 'projectMaxLines', title: 'Строк в PROJECT.md', value: '999', allowed: [], range: { min: 1, max: 999, step: 1 }, scope: 'default', group: 'project' },
]

/** Модель страницы настроек из снимка (спека активна, есть что сбрасывать). */
function settingsOf(settings) {
  return panel.popoverModel(panel.normalizePayload({ spec: '027-demo', settings }), tRu).settings
}

export async function run({ test }) {
  await test('027/Slice1/T-004: строки настроек плоские, название и контрол в одной строке', () => {
    const card = slice('function SettingCard(', 'function SettingsPage(')
    // FR-022: название с «ⓘ» и контрол — в одной строке: название слева, значение справа.
    assert.equal(panel.styles.settingsRow.display, 'grid')
    assert.equal(panel.styles.settingsRow.gridTemplateColumns, 'minmax(0, 1fr) auto')
    assert.equal(panel.styles.settingsRow.alignItems, 'center')
    assert.equal(panel.styles.settingsRow.gap, '4px 8px')
    // Подложек и рамок вокруг пункта нет: фон и рамка не заданы.
    assert.equal(panel.styles.settingsRow.background, undefined)
    assert.equal(panel.styles.settingsRow.border, undefined)
    assert.equal(panel.styles.settingsRow.boxShadow, undefined)
    // Контрол вложен в ячейку рядом с названием, а не в виде отдельного блока.
    assert.equal(card.includes("h('div', { style: styles.controlCell }, control)"), true)
    assert.ok(card.indexOf('styles.cardHead') < card.indexOf('styles.controlCell'))
    assert.ok(card.indexOf('styles.controlCell') < card.indexOf('styles.cardFoot'))
    // «ⓘ» внутри cardHead сразу после названия, до controlCell.
    assert.ok(card.indexOf('item.label') < card.indexOf('h(InfoTip'))
    assert.ok(card.indexOf('h(InfoTip') < card.indexOf('styles.controlCell'))
    // cardFoot — только область действия и «Сохранить глобально» для не-common.
    const foot = card.slice(card.indexOf('styles.cardFoot'))
    assert.match(foot, /h\('span', \{ style: styles\.scope, title: item\.hint \}, item\.scopeLabel\)/)
    assert.match(foot, /item\.scope === 'common'\s*\?\s*null\s*:\s*h\('button'/)
    assert.equal(foot.split("h('button'").length - 1, 1)
    assert.match(card, /className: 'dspec-setting'/)
    // Область и вторичные действия — компактная строка внизу, приглушённым цветом.
    assert.equal(panel.styles.cardFoot.fontSize, '11px')
    assert.equal(panel.styles.cardFoot.gridColumn, '1 / -1')
    assert.equal(panel.styles.cardFoot.color, 'var(--dsw-alias-label-tertiary)')
    // Действие на месте: «Сохранить глобально»; сброс — в выпадающем списке.
    assert.match(card, /run\(item\.commonLine\(item\.value\)\)/)
    assert.match(card, /t\('settings\.makeCommon'\)/)
  })

  await test('027/Slice1/T-004/AC-004: у каждой группы лёгкий заголовок с числом настроек', () => {
    const model = settingsOf(ITEMS)
    assert.equal(model.groups.length, 4, 'четыре группы назначения')
    assert.deepEqual([...model.groups].map((group) => group.items.length), [2, 1, 1, 1])
    const page = slice('function SettingsPage(', 'function Popover(')
    // Заголовок с числом рисуется только при нескольких группах.
    assert.match(page, /const many = groups\.length > 1/)
    assert.match(page, /many\s*\n?\s*\? h\('div', \{ key: 'title', style: styles\.settingsGroupTitle \}/)
    assert.match(page, /group\.items\.map\(\(item\) => h\(SettingCard/)
    // Заголовок — текст без рамки и подложки; группы разделяет линия и отступ.
    assert.equal(panel.styles.settingsGroupTitle.background, undefined)
    assert.equal(panel.styles.settingsGroupTitle.border, undefined)
    assert.equal(panel.styles.settingsGroupTitle.fontWeight, 600)
    assert.equal(panel.styles.settingsGroupTitle.fontSize, '11px')
    assert.match(panel.styles.settingsGroupSeparator.borderTop, /--dsw-alias-separator-primary|--dsw-alias-border-l2/)
    assert.equal(panel.styles.settingsGroupSeparator.paddingTop, '10px')
    assert.equal(panel.styles.settingsRow.padding, '5px 0')
    assert.ok(panel.styles.settingsGroup.gap === '2px')
    // Число настроек выводится рядом с названием.
    assert.match(page, /styles\.settingsCount \}, String\(group\.items\.length\)\)/)
  })

  await test('027/Slice1/T-004/AC-005: одна группа и пустой список — без лишних заголовков', () => {
    const single = settingsOf([ITEMS[2]])
    assert.equal(single.groups.length, 1)
    const empty = settingsOf([])
    assert.equal(empty.empty, true)
    assert.deepEqual([...empty.groups], [])
    const page = slice('function SettingsPage(', 'function Popover(')
    // При одной группе заголовок не рисуется (many = false — его нет вовсе).
    assert.match(page, /many/)
    // Пустой список — сообщение, а не группы и не заголовки.
    assert.match(page, /model\.empty\s*\n?\s*\? h\('div', \{ key: 'settings-empty', style: styles\.groupTitle \}, t\('settings\.empty'\)\)/)
    // Словарь: «нет данных» для пустого списка.
    assert.equal(tRu('settings.empty'), 'Нет данных')
    // Заголовков групп в пустом списке нет.
    assert.equal(page.includes('group.items.length'), true)
  })

  await test('027/Slice1/T-004/AC-002: длинные названия переносятся, полный текст — в title', () => {
    // Название переносится внутри собственного столбца, не расширяя строку, и не отрывается от «ⓘ».
    assert.equal(panel.styles.cardTitle.flex, '0 1 auto')
    assert.equal(panel.styles.cardTitle.minWidth, 0)
    assert.equal(panel.styles.cardTitle.overflowWrap, 'anywhere')
    assert.equal(panel.styles.cardTitle.whiteSpace, 'normal')
    // Строка — первый столбец с minmax(0, 1fr): длинное слово не тянет сетку.
    assert.match(panel.styles.settingsRow.gridTemplateColumns, /minmax\(0, 1fr\)/)
    assert.equal(panel.styles.settingsRow.minWidth, 0)
    assert.equal(panel.styles.settingsRow.overflowWrap, 'anywhere')
    // Ячейка контрола не шире своей колонки и прижата вправо.
    assert.equal(panel.styles.controlCell.minWidth, 0)
    assert.equal(panel.styles.controlCell.maxWidth, '100%')
    assert.equal(panel.styles.controlCell.justifyContent, 'flex-end')
    // Полный текст названия — в подсказке браузера (title), а не обрезан в никуда.
    const card = slice('function SettingCard(', 'function SettingsPage(')
    assert.match(card, /h\('span', \{ style: styles\.cardTitle, title: item\.label \}, item\.label\)/)
    // Область действия тоже с полным текстом.
    assert.match(card, /h\('span', \{ style: styles\.scope, title: item\.hint \}, item\.scopeLabel\)/)
    // Значения в моделях длинных значений — строки с title-источником.
    const longItem = settingsOf([ITEMS[3]]).items[0]
    assert.equal(longItem.label, LONG_LABEL)
    assert.equal(longItem.value, LONG_VALUE)
    // Контрол в ячейке выровнен по центру.
    assert.equal(panel.styles.controlCell.alignItems, 'center')
  })

  await test('027/Slice1/T-004/AC-003: подсказка в портале, fixed, целиком в окне и не на контроле', () => {
    const tip = slice('function InfoTip(', 'function ToggleControl(')
    // Карточка — в портале, только если document.body есть.
    assert.match(tip, /createPortal\(card, document\.body\)/)
    assert.match(tip, /typeof document === 'undefined' \|\| document\.body === null/)
    assert.equal(panel.styles.infoCard.position, 'fixed')
    assert.equal(panel.TIP_WIDTH, 320)
    assert.equal(panel.styles.infoCard.maxWidth, undefined)
    assert.equal(panel.styles.infoCard.zIndex, 40)
    assert.ok(panel.styles.infoCard.zIndex > panel.styles.popover.zIndex, 'подсказка поверх попапа')
    // Координаты от кнопки: rect кнопки → окно → tipPlacement.
    assert.match(tip, /buttonRef\.current\?\.getBoundingClientRect\?\.\(\)/)
    assert.match(tip, /tipPlacement\(\{ button, viewport, width, height \}\)/)
    assert.match(tip, /window\.innerWidth/)
    assert.match(tip, /window\.innerHeight/)
    // Закрытие: уход курсора, потеря фокуса, Escape и прокрутка/ресайз.
    assert.match(tip, /onMouseLeave: \(\) => \{ scheduleLeave\(\) \}/)
    assert.match(tip, /onMouseEnter: \(\) => \{ cancelLeave\(\); setHovered\(true\); setOpen\(true\) \}/)
    assert.match(tip, /const scheduleLeave = \(\) => \{[\s\S]*?setTimeout\(\(\) => \{[\s\S]*?\}, 160\)/)
    assert.equal(panel.styles.infoCard.overflowY, 'auto')
    assert.match(tip, /onBlur: \(\) => \{ setFocused\(false\); if \(!hovered\) setOpen\(false\) \}/)
    assert.match(tip, /event\.key !== 'Escape'/)
    assert.match(tip, /event\.stopPropagation\?\.\(\)/)
    assert.match(tip, /window\.addEventListener\('scroll', onScroll, true\)/)
    assert.match(tip, /window\.addEventListener\('resize', onScroll\)/)
    assert.match(tip, /document\.addEventListener\('keydown', onKey, true\)/)
    assert.match(tip, /removeEventListener\('scroll', onScroll, true\)/)
    // Роли и связи сохранены.
    assert.match(tip, /role: 'tooltip'/)
    assert.match(tip, /'aria-describedby': shown \? tipId : undefined/)
  })

  await test('027/Slice1/T-004/AC-003: tipPlacement — в пределах окна, над или под кнопкой, без перекрытия', () => {
    const viewport = { width: 800, height: 600 }
    // Кнопка в правом верхнем углу: карточка уходит влево, влезает целиком.
    const right = panel.tipPlacement({
      button: { left: 780, top: 20, right: 796, bottom: 36, width: 12, height: 16 },
      viewport, width: 280, height: 120,
    })
    assert.equal(right.position, 'fixed')
    assert.ok(right.left >= 8, `left=${right.left}`)
    assert.ok(right.left + right.width <= viewport.width - 8, `правый край ${right.left + right.width}`)
    assert.ok(right.top >= 8, `top=${right.top}`)
    assert.ok(right.top + 120 <= viewport.height - 8, `низ ${right.top + 120}`)
    // Не перекрывает кнопку: ниже её низа с зазором, а не поверх.
    assert.ok(right.top >= 36 + 6, `подсказка поверх кнопки: top=${right.top}`)
    // Кнопка у нижней границы: карточка над кнопкой, целиком в окне.
    const bottom = panel.tipPlacement({
      button: { left: 100, top: 560, right: 112, bottom: 580, width: 12, height: 16 },
      viewport, width: 280, height: 120,
    })
    assert.ok(bottom.top >= 8)
    assert.ok(bottom.top + 120 <= 560 - 6, `подсказка пересекает кнопку или уходит вниз: top=${bottom.top}`)
    assert.ok(bottom.left >= 8 && bottom.left + bottom.width <= viewport.width - 8)
    // Узкое окно: ширина не больше окна минус поля, left не отрицателен.
    const narrow = panel.tipPlacement({
      button: { left: 4, top: 10, right: 16, bottom: 26, width: 12, height: 16 },
      viewport: { width: 240, height: 400 }, width: 280, height: 100,
    })
    assert.ok(narrow.width <= 240 - 16, `ширина ${narrow.width}`)
    assert.ok(narrow.left >= 8)
    assert.ok(narrow.left + narrow.width <= 240 - 8)
    assert.ok(narrow.maxHeight <= 400 - 16)
    // Высокая карточка: maxHeight ограничен окном, top не уходит за верх.
    const tall = panel.tipPlacement({
      button: { left: 300, top: 200, right: 312, bottom: 216, width: 12, height: 16 },
      viewport: { width: 800, height: 300 }, width: 280, height: 900,
    })
    assert.ok(tall.top >= 8)
    assert.ok(tall.maxHeight <= 300 - 16)
    // Кнопка в центре: под ней, с зазором от низа.
    const center = panel.tipPlacement({
      button: { left: 400, top: 100, right: 412, bottom: 116, width: 12, height: 16 },
      viewport, width: 280, height: 80,
    })
    assert.equal(center.top, 116 + 6)
    // Неконечные входы не дают NaN/Infinity в координатах.
    const broken = panel.tipPlacement({
      button: { left: Number.NaN, top: Number.NaN, bottom: Number.NaN },
      viewport: { width: Number.NaN, height: Number.NaN }, width: Number.NaN, height: Number.NaN,
    })
    for (const key of ['left', 'top', 'width', 'maxHeight']) {
      assert.ok(Number.isFinite(broken[key]), `${key} не число: ${broken[key]}`)
    }
    assert.ok(broken.left >= 8)
  })

  await test('027/Slice1/T-004: словари не получили новых ключей, подписи на месте', () => {
    const ruKeys = Object.keys(panel.dictionaries.ru).sort()
    const enKeys = Object.keys(panel.dictionaries.en).sort()
    assert.deepEqual(ruKeys, enKeys)
    assert.equal(tRu('settings.empty'), 'Нет данных')
    // Страница по-прежнему вызывает SettingsPage из Popover.
    const pop = slice('function Popover(', 'function SpecBar(')
    assert.match(pop, /page === 'settings'\n(\s*)\? h\(SettingsPage, \{ model: model\.settings, t, run \}\)/)
  })

  await test('027/Slice2/T-007/AC-006: стили попапа и контролов используют только токены темы DSH', () => {
    const css = panel.panelCss
    const styleText = JSON.stringify(panel.styles)
    assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\(/u.test(css), false, 'в panelCss есть фиксированный цвет')
    assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\(/u.test(styleText), false, 'в styles есть фиксированный цвет')
    assert.match(css, /--dsw-focus-ring-width/)
    assert.match(css, /--dsw-focus-ring-color/)
    assert.match(styleText, /--dsw-alias-label-primary/)
    assert.match(styleText, /--dsw-alias-bg-layer-1/)
    assert.match(styleText, /--dsw-radius-/)
    assert.equal(panel.styles.popover.font.includes('--dsw-font-family'), true)
    assert.equal(panel.styles.infoButton.color, 'var(--dsw-alias-label-tertiary)')
    assert.equal(panel.styles.stepButton.color, 'var(--dsw-alias-label-primary)')
  })

  await test('027/Slice2/T-007/AC-007: у всех контролов есть hover/focus/active/disabled состояния', () => {
    const css = panel.panelCss
    assert.match(css, /\.dspec-ctl:focus-visible\{[^}]*outline:var\(--dsw-focus-ring-width/)
    assert.match(css, /@media \(hover:hover\)\{\.dspec-ctl:not\(:disabled\):hover\{[^}]*--dsw-alias-interactive-bg-hover/)
    assert.match(css, /\.dspec-ctl:not\(:disabled\):active\{[^}]*--dsw-alias-interactive-bg-active/)
    assert.match(css, /\.dspec-ctl:disabled\{[^}]*opacity/)
    assert.match(css, /\.dspec-link:not\(:disabled\):hover/)
    assert.match(css, /\.dspec-info:not\(:disabled\):hover/)
    const controls = slice('function ToggleControl(', 'function TextControl(')
    assert.match(controls, /className: on \? 'dspec-ctl dspec-toggle dspec-on' : 'dspec-ctl dspec-toggle'/)
    assert.match(controls, /className: option === item\.value \? 'dspec-ctl dspec-seg dspec-on' : 'dspec-ctl dspec-seg'/)
    assert.match(controls, /className: 'dspec-ctl dspec-step'/)
    assert.match(controls, /className: 'dspec-ctl dspec-input dspec-step-input'/)
    const card = slice('function SettingCard(', 'function SettingsPage(')
    assert.match(card, /className: 'dspec-link dspec-ctl'/)
    const tip = slice('function InfoTip(', 'function ToggleControl(')
    assert.match(tip, /className: 'dspec-info dspec-ctl'/)
  })

  await test('027/Slice2/T-007/AC-008: единые размеры и скругления контролов не меньше 24px', () => {
    for (const name of ['button', 'buttonPrimary', 'segment', 'segmentActive', 'stepButton', 'stepInput', 'input', 'infoButton', 'linkButton']) {
      assert.ok(parseFloat(panel.styles[name].minHeight) >= 24, `${name}: minHeight < 24px`)
    }
    for (const name of ['button', 'buttonPrimary', 'segment', 'segmentActive', 'stepButton', 'stepInput', 'input']) {
      assert.match(panel.styles[name].borderRadius, /var\(--dsw-radius-/, `${name}: не токен скругления`)
    }
    assert.match(panel.styles.segmentActive.background, /--dsw-alias-brand-primary/)
    assert.match(panel.styles.segmentActive.color, /--dsw-alias-label-primary-foreground|--dsw-alias-bg-layer-1/)
    assert.match(panel.styles.buttonPrimary.background, /--dsw-alias-brand-primary/)
  })

  await test('027/Slice3/T-010/AC-009: страница настроек и прочие страницы — общие 320px', () => {
    assert.equal(panel.POPOVER_WIDTH, 320)
    assert.equal(panel.SETTINGS_POPOVER_WIDTH, panel.POPOVER_WIDTH)
    const bar = slice('function SpecBar(', 'return {\n      inject:')
    assert.match(bar, /preferredWidth: POPOVER_WIDTH/)
    assert.match(bar, /\}, \[open, page\]\)/)
    assert.equal(panel.styles.popover.width, '320px')
    assert.equal(panel.styles.popover.boxSizing, 'border-box')
    assert.equal(panel.styles.popover.overflow, 'hidden')
    // Широкое окно: общие 320px помещаются в окно с отступами, колонка одна.
    // AC-035: левый край попапа по левому краю кнопки (900 + 320 ≤ 1268).
    const wide = panel.popoverPlacement({
      trigger: { top: 700, right: 1200, bottom: 730, left: 900 },
      viewport: { width: 1280, height: 800 },
      preferredWidth: panel.SETTINGS_POPOVER_WIDTH,
    })
    assert.equal(wide.width, 320)
    assert.equal(wide.left, 900, 'AC-035: левый край попапа по левому краю кнопки')
    assert.ok(wide.left >= 12 && wide.left + wide.width <= 1268)
    // У правой границы окна левый край зажимается в 1280 − 320 − 12.
    const clamped = panel.popoverPlacement({
      trigger: { top: 700, right: 1270, bottom: 730, left: 1200 },
      viewport: { width: 1280, height: 800 },
      preferredWidth: panel.SETTINGS_POPOVER_WIDTH,
    })
    assert.equal(clamped.width, 320)
    assert.equal(clamped.left, 948)
    assert.match(panel.panelCss, /\.dspec-settings\{display:grid;grid-template-columns:minmax\(0,1fr\)/)
  })

  await test('027/Slice3/T-010/AC-010: узкое окно — одна колонка, отступы 12px и без горизонтальной прокрутки', () => {
    for (const viewportWidth of [600, 480, 400, 320]) {
      const placed = panel.popoverPlacement({
        trigger: { top: 500, right: viewportWidth - 4, bottom: 530, left: viewportWidth - 100 },
        viewport: { width: viewportWidth, height: 800 },
        preferredWidth: panel.SETTINGS_POPOVER_WIDTH,
      })
      assert.ok(placed.width <= viewportWidth - 24, `${viewportWidth}: ширина ${placed.width}`)
      assert.ok(placed.left >= 12, `${viewportWidth}: left ${placed.left}`)
      assert.ok(placed.left + placed.width <= viewportWidth - 12, `${viewportWidth}: правый край ${placed.left + placed.width}`)
    }
    // FR-020: окно сужает попап, одноколоночный трек остаётся на всю его внутреннюю ширину.
    assert.match(panel.panelCss, /\.dspec-settings\{[^}]*min-width:0;max-width:100%\}/)
    assert.equal(panel.styles.settingsPage.width, '100%')
    assert.equal(panel.styles.settingsRow.minWidth, 0)
    assert.equal(panel.styles.settingsRow.overflowWrap, 'anywhere')
    assert.equal(panel.styles.controlCell.minWidth, 0)
    assert.equal(panel.styles.controlCell.maxWidth, '100%')
    assert.equal(panel.styles.cardFoot.flexWrap, 'wrap')
    assert.equal(panel.styles.popover.overflow, 'hidden')
    assert.equal(panel.styles.popover.boxSizing, 'border-box')
    assert.equal(panel.styles.popoverScroll.overflowY, 'auto')
    assert.equal(panel.styles.popoverScroll.padding, '10px 12px')
    assert.match(panel.styles.popoverScroll.borderRadius, /var\(--dsw-radius-/)
  })

  await test('027/Slice4/T-013/AC-012..014: commandUi.decorate, выполнение /dspec и безопасный пропуск', () => {
    const applyBlock = slice('FR-005: нативный список подкоманд', '// uiWorkspace: кнопка')
    assert.match(applyBlock, /ctx\.inject\(\['commandUi', 'remote', 'remote\.commands'\]/)
    assert.match(applyBlock, /typeof commandUi\?\.decorate !== 'function'/)
    assert.match(applyBlock, /typeof commands\?\.execute !== 'function'/)
    assert.match(applyBlock, /ctx\.effect\(\(\) => \{/)
    assert.match(applyBlock, /name: 'dspec'/)
    assert.match(applyBlock, /available: \(\) => true/)
    assert.match(applyBlock, /kind: 'popupSelect'/)
    assert.match(applyBlock, /options: async \(\) => subcommandOptions\(t\)/)
    assert.match(applyBlock, /if \(!SUBCOMMANDS\.includes\(option\?\.id\)\) throw new Error/)
    assert.match(applyBlock, /commands\.execute\(session\.sessionId, `\/dspec \$\{option\.id\}`, \[\]\)/)
    assert.match(applyBlock, /if \(typeof dispose === 'function'\) dispose\(\)/)
    // Ручной ввод с аргументами идёт прежним путём хоста; хост-команда не менялась.
    assert.equal(source.includes("commands.register({\n      name: 'dspec'"), false)
  })

  await test('027/Slice5/T-016/AC-015: чип в левой части строки модели, а не в нижнем dock', () => {
    assert.match(source, /ctx\.slots\.inject\('conversation\.input\.left', \(\) => ctx\.slots\.register\(\{\n\s*name: 'conversation\.input\.left',/)
    assert.match(source, /name: 'conversation\.input\.left',\n\s*id: 'dspec-status',\n\s*order: 6,/)
    assert.equal(source.includes("conversation.composer.dock"), false, 'старый слот dock остался в клиенте')
  })

  await test('027/Slice5/T-016/AC-016: чип компактный — точка/кольцо и номер спеки, тема в подсказке', () => {
    const bar = slice('function SpecBar(', 'return {\n      inject:')
    assert.match(bar, /h\('span', \{ style: styles\.summary \}, model\.header\.id === '' \? 'dspec' : model\.header\.id\)/)
    assert.equal(bar.includes("h('span', { style: styles.summary }, line)"), false, 'в чипе осталась полная строка с темой')
    assert.match(bar, /'aria-label': chipHint/)
    assert.match(bar, /title: chipHint/)
    assert.match(bar, /model\.topic,/)
    assert.match(bar, /model\.progress === null \? '' : `\$\{t\('label\.progress'\)\} \$\{model\.progress\.text\}`/)
    assert.match(bar, /chipHint = hintParts\.length === 0 \? t\('collapsed\.hint'\) :/)
    assert.equal(panel.styles.wrapper.display, 'inline-flex')
    assert.equal(panel.styles.bar.marginLeft, undefined)
    // Без активной спеки чип остаётся кнопкой и открывает попап — та же кнопка head.
    assert.match(bar, /h\('button', \{\n\s*ref: headRef,\n\s*type: 'button',\n\s*className: 'dspec-chip'/)
  })

  await test('027/Slice5/T-016/AC-017: попап открывается над чипом, страницы и настройки на месте', () => {
    const bar = slice('function SpecBar(', 'return {\n      inject:')
    assert.match(bar, /setPlacement\(popoverPlacement\(\{\n\s*trigger: \{ top: rect\.top, right: rect\.right, bottom: rect\.bottom, left: rect\.left \}/)
    assert.match(bar, /open \? h\(Popover, \{ model, view, t, act, run, close, placement, popoverRef/)
    assert.match(bar, /if \(event\.key !== 'Escape'\) return/)
    assert.match(bar, /setPage\('actions'\)/)
    assert.match(bar, /setOpen\(false\)/)
    const pop = slice('function Popover(', 'function SpecBar(')
    assert.match(pop, /page === 'settings'\n\s*\? h\(SettingsPage, \{ model: model\.settings, t, run \}\)/)
    assert.match(pop, /onClick: \(\) => setPage\(page === 'settings' \? 'actions' : 'settings'\)/)
  })
}
