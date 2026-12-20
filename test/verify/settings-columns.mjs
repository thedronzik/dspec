/** Спека 027, Slice 11 (FR-020, AC-033/AC-034): общее окно 320px и настройки на всю внутреннюю ширину. */
import assert from 'node:assert/strict'

import { loadPanel } from './panel-stub.mjs'

const { clientSource, panel, tRu } = await loadPanel()
const source = clientSource.replace(/\r\n/g, '\n')

function slice(start, end) {
  const from = source.indexOf(start)
  assert.ok(from >= 0, `нет участка «${start}»`)
  const to = source.indexOf(end, from + start.length)
  assert.ok(to > from, `нет участка «${end}» после «${start}»`)
  return source.slice(from, to)
}

export async function run({ test }) {
  await test('027/Slice11/T-050/AC-033: все страницы попапа 320px, общие width и left в popoverPlacement', () => {
    assert.equal(panel.POPOVER_WIDTH, 320)
    assert.equal(panel.SETTINGS_POPOVER_WIDTH, panel.POPOVER_WIDTH)
    assert.equal(panel.SETTINGS_POPOVER_WIDTH, 320)
    assert.equal(panel.styles.popover.width, '320px')
    assert.equal(panel.styles.popover.boxSizing, 'border-box')
    const bar = slice('function SpecBar(', 'return {\n      inject:')
    const pop = slice('function Popover(', 'function SpecBar(')
    // SpecBar может не содержать пустого места перед `{`; ищем границу со скобкой.
    assert.match(bar, /setPlacement\(popoverPlacement\(\{\n\s*trigger: \{ top: rect\.top, right: rect\.right, bottom: rect\.bottom, left: rect\.left \},\n\s*viewport: \{ width: windowWidth, height: windowHeight \},\n\s*preferredWidth: POPOVER_WIDTH,/)
    const measure = bar.slice(bar.indexOf('const measure ='), bar.indexOf('React.useEffect(() => {\n        const controller'))
    assert.equal(measure.includes('popoverPlacement({'), true)
    assert.equal(measure.includes('SETTINGS_POPOVER_WIDTH'), false)
    assert.equal(/\bpage\b/.test(measure), false)
    assert.equal(bar.includes('SETTINGS_POPOVER_WIDTH'), false, 'общая ширина не зависит от page')
    assert.equal(pop.split("ref: popoverRef, className: 'dspec-popover-scroll', style: styles.popoverScroll },").length - 1, 1, 'прокрутка — одна обёртка')
    assert.equal(pop.indexOf("className: 'dspec-popover-scroll'") < pop.indexOf("className: 'dspec-popover-head'"), true, 'прокрутка оборачивает шапку')
    assert.equal(/SETTINGS_POPOVER_WIDTH|preferredWidth|POPOVER_WIDTH/.test(pop), false)
    assert.match(pop, /placement === null \|\| placement === undefined\s*\? styles\.popover\s*: \{ \.\.\.styles\.popover, \.\.\.placement \},/)
    assert.equal(source.includes('width: SETTINGS_POPOVER_WIDTH'), false)
    // Все страницы одной модели проходят общий dialog с одной и той же шапкой и прокруткой.
    assert.deepEqual([...panel.popoverModel(panel.normalizePayload({ spec: '027' }), tRu).pages.names], ['actions', 'picker', 'input', 'settings'])
    for (const [width, expected] of [[1440, 320], [800, 320], [600, 320], [584, 320], [583, 320], [480, 320], [360, 320], [344, 320], [343, 319], [320, 296], [300, 276]]) {
      const viewport = { width, height: 800 }
      for (const trigger of [{ left: 20, right: 120, top: 620, bottom: 648 }, { left: 1300, right: 1420, top: 620, bottom: 648 }, { left: 200, right: 420, top: 720, bottom: 748 }]) {
        const actions = panel.popoverPlacement({ trigger, viewport, preferredWidth: panel.POPOVER_WIDTH })
        assert.equal(actions.width, expected, `viewport=${width}`)
        for (const page of ['actions', 'picker', 'input', 'settings']) {
          const placed = panel.popoverPlacement({ trigger, viewport, preferredWidth: panel.POPOVER_WIDTH })
          assert.equal(placed.width, actions.width, `${page}: ширина на ${width}`)
          assert.equal(placed.left, actions.left, `${page}: левый край на ${width}`)
          assert.ok(placed.left >= 12 && placed.left + placed.width <= width - 12, `${page}: выход за окно ${width}`)
          assert.ok(placed.width <= Math.min(panel.POPOVER_WIDTH, width - 24))
        }
      }
    }
  })

  await test('027/Slice9/T-040/AC-033: ряды кнопок, поля и тултипы остаются в окне', () => {
    assert.equal(panel.styles.actionsRow.flexWrap, 'wrap')
    assert.equal(panel.styles.actionsSecondary.flexWrap, 'wrap')
    assert.equal(panel.styles.actionsRow.width, '100%')
    assert.equal(panel.styles.actionButton.flex, '1 1 auto')
    assert.equal(panel.styles.actionButton.minWidth, 0)
    assert.equal(panel.styles.button.whiteSpace, 'nowrap')
    assert.equal(panel.styles.buttonPrimary.whiteSpace, 'nowrap')
    assert.equal(panel.styles.popoverScroll.overflowX, 'hidden')
    assert.equal(panel.styles.popoverScroll.overflowY, 'auto')
    assert.equal(panel.styles.input.boxSizing, 'border-box')
    assert.equal(panel.styles.input.width, '100%')
    // Шапка: длинный id усекается, гейты и закрытие не сжимаются.
    assert.equal(panel.styles.headerText.minWidth, 0)
    assert.equal(panel.styles.headerText.flex, '1 1 0')
    assert.equal(panel.styles.headerId.minWidth, 0)
    assert.equal(panel.styles.headerId.overflow, 'hidden')
    assert.equal(panel.styles.headerId.textOverflow, 'ellipsis')
    assert.equal(panel.styles.headerGates.flex, '0 0 auto')
    const head = slice("h('div', { className: 'dspec-popover-head'", '// Список действий — его тело')
    assert.match(head, /style: styles\.headerText[\s\S]*?style: styles\.headerId/)
    assert.equal(panel.styles.infoCard.position, 'fixed')
    assert.ok(Number(panel.styles.infoCard.zIndex) > Number(panel.styles.popover.zIndex))
    for (const [x, y] of [[593, 160], [593, 740], [57, 740]]) {
      const button = { left: x, right: x + 24, top: y, bottom: y + 24, width: 24, height: 24 }
      for (const [vw, vh] of [[1440, 900], [600, 480], [360, 300]]) {
        const box = panel.tipPlacement({ button, viewport: { width: vw, height: vh }, width: 320, height: 460 })
        assert.ok(box.left >= 8 && box.left + box.width <= vw - 8, `подсказка за окном ${vw}x${vh}`)
        assert.ok(box.top >= 8 && box.top + Math.min(460, box.maxHeight) <= vh - 8, `подсказка за окном ${vw}x${vh}: ${JSON.stringify(box)}`)
        // На низком окне tipPlacement прижимает top к 8px: карточка заканчивается на top + maxHeight.
      }
    }
    // Ряд действий переносится внутри 320 − 36px контентной ширины, не за пределы окна.
    const contentWidth = 320 - 2 * 6 - 2 * 12 - 1
    assert.equal(contentWidth, 283)
    assert.equal(panel.styles.actionsRow.flexWrap, 'wrap')
    assert.match(source, /style: styles\.actionsRow \}/)
  })

  await test('027/Slice11/T-051/AC-034: .dspec-settings — одна колонка на всю внутреннюю ширину попапа', () => {
    const css = panel.panelCss.match(/\.dspec-settings\{([^}]+)\}/)?.[1] ?? ''
    assert.deepEqual(css.split(';'), ['display:grid', 'grid-template-columns:minmax(0,1fr)', 'justify-content:start', 'align-items:start', 'box-sizing:border-box', 'min-width:0', 'max-width:100%'])
    assert.equal(panel.panelCss.includes('.dspec-settings{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr)'), false)
    assert.equal(/column-gap/.test(panel.panelCss), false)
    assert.equal(/column-gap|minmax\(0,1fr\) minmax\(0,1fr\)/.test(JSON.stringify(panel.styles.settingsPage)), false)
    assert.equal(css.includes('column-gap') || css.includes('grid-area'), false)
    assert.equal(panel.styles.settingsColumn.display, 'grid')
    assert.equal(panel.styles.settingsColumn.gridTemplateColumns, 'minmax(0, 1fr)')
    assert.equal(panel.styles.settingsColumn.width, '100%')
    assert.equal(panel.styles.settingsColumn.gap, '4px')
    // FR-022: строка настроек — название с «ⓘ» слева и выбранное значение справа, в одной колонке настроек.
    assert.equal(panel.styles.settingsRow.gridTemplateColumns, 'minmax(0, 1fr) auto')
    assert.equal(panel.styles.settingsRow.gap, '4px 8px')
    assert.equal(panel.styles.settingsRow.alignItems, 'center')
    assert.equal(panel.styles.settingsRow.padding, '5px 0')
    assert.equal(panel.styles.settingsRow.minWidth, 0)
    assert.equal(panel.styles.settingsRow.boxSizing, 'border-box')
    assert.equal(panel.styles.settingsRow.width, '100%')
    assert.equal(panel.styles.settingsRow.overflowWrap, 'anywhere')
    assert.equal(panel.styles.settingsGroup.flexDirection, 'column')
    assert.equal(panel.styles.settingsPage.width, '100%')
    assert.equal(panel.styles.settingsPage.boxSizing, 'border-box')
    assert.equal(panel.styles.settingsPage.display, 'grid')
  })

  await test('027/Slice11/T-051/AC-034: SettingsPage без расчёта половины, без эффектов и рефов', () => {
    assert.equal('settingsColumnGeometry' in panel, false, 'экспорт геометрии половины убран')
    const page = slice('function SettingsPage(', 'function Popover(')
    assert.match(page, /function SettingsPage\(\{ model, t, run \}\) \{/)
    for (const old of ['useEffect', 'useRef', 'ResizeObserver', 'window.resize', 'addEventListener', 'removeEventListener', 'settingsColumnGeometry', 'gridRef', 'cardsRef', 'scrollRef', 'innerWidth', '/ 2', '50%']) {
      assert.equal(page.includes(old), false, `SettingsPage содержит остаток геометрии: ${old}`)
    }
    assert.equal(/\.style\.(width|alignSelf)\s*=|style:\s*\{[^}]*\b(width|alignSelf)\s*:/.test(page.replace(/\bwidth: '100%'/g, '')), false, 'нельзя задавать ширину/выравнивание через JS')
    assert.equal(panel.styles.settingsPage.alignSelf, undefined)
    assert.equal(panel.styles.settingsColumn.alignSelf, undefined)
    // Половина для раскладки убрана из всего клиента.
    assert.equal(source.includes('settingsColumnGeometry'), false)
    assert.equal(source.includes('grid.style.alignSelf'), false)
    assert.equal(source.includes('grid.style.width'), false)
  })

  await test('027/Slice11/T-051/AC-034: SettingsPage — общий столбец для карточек, пустого списка и noSpec', () => {
    const page = slice('function SettingsPage(', 'function Popover(')
    assert.equal(page.split("className: 'dspec-settings'").length - 1, 1, 'сетка .dspec-settings одна')
    assert.match(page, /h\('div', \{ className: 'dspec-settings', style: styles\.settingsPage \}, content,\n\s*model\.hasSpec \? null : h\('div', \{ style: \{ \.\.\.styles\.cardFoot, padding: '0', width: '100%' \} \}, model\.noSpec\)\)/)
    assert.match(page, /return h\('div', \{ key: 'settings-page', style: styles\.page \}, column\)/)
    const column = page.slice(page.indexOf('const body'), page.indexOf('const column'))
    for (const part of ["model.empty", "key: 'settings-empty'", "key: 'settings-cards'", 'style: styles.settingsColumn', '...body', "item.key, item, t, run", 'styles.settingsGroupSeparator']) {
      assert.ok(column.includes(part), `в колонке нет ${part}`)
    }
    // Ширина страницы и noSpec не подменяют размер .dspec-settings.
    assert.equal(panel.styles.page.width, undefined)
    assert.equal(panel.styles.page.maxWidth, undefined)
    assert.equal(panel.styles.settingsPage.maxWidth, '100%')
    assert.equal(panel.styles.cardFoot.maxWidth, undefined)
    assert.equal(panel.styles.cardFoot.flexWrap, 'wrap')
    assert.equal(panel.styles.settingsGroup.minWidth, 0)
    // Прокрутка остаётся одной обёрткой, но в SettingsPage её ref не передаётся.
    const pop = slice('function Popover(', 'function SpecBar(')
    assert.match(pop, /ref: popoverRef, className: 'dspec-popover-scroll', style: styles\.popoverScroll/)
    assert.match(pop, /h\(SettingsPage, \{ model: model\.settings, t, run \}\)/)
    assert.equal(pop.includes('scrollRef'), false)
  })

  await test('027/Slice11/T-052/AC-034: контролы читаемы и с maxWidth 100%, подписи ограничены колонкой на 320px', () => {
    assert.equal(panel.styles.controlCell.maxWidth, '100%')
    assert.equal(panel.styles.controlCell.minWidth, 0)
    assert.equal(panel.styles.controlCell.alignItems, 'center')
    assert.equal(panel.styles.controlCell.display, 'flex')
    assert.equal(panel.styles.controlCell.justifyContent, 'flex-end')
    assert.equal(panel.styles.controlCell.width, 'auto')
    assert.equal(panel.styles.cardTitle.overflowWrap, 'anywhere')
    assert.equal(panel.styles.cardTitle.whiteSpace, 'normal')
    assert.equal(panel.styles.cardTitle.minWidth, 0)
    assert.equal(panel.styles.cardTitle.flex, '0 1 auto', '«ⓘ» примыкает к названию, а не уезжает к контролу')
    assert.equal(panel.styles.cardHead.minWidth, 0)
    assert.equal(panel.styles.cardHead.display, 'flex')
    assert.equal(panel.styles.cardHead.gap, '4px')
    // Селектор ограничен min(120px, 100%) и box-sizing border-box: длинное значение не выдавливает название.
    assert.equal(panel.styles.select.maxWidth, 'min(120px, 100%)')
    assert.equal(panel.styles.select.boxSizing, 'border-box')
    assert.equal(panel.styles.select.width, '100%')
    assert.equal(panel.styles.stepper.maxWidth, '100%')
    for (const key of ['stepButton', 'stepInput', 'select', 'input']) {
      assert.equal(panel.styles[key].boxSizing, 'border-box', `${key}: рамка входит в ширину`)
    }
    assert.equal(panel.styles.input.maxWidth, '100%')
    assert.equal(panel.styles.infoButton.flexShrink, 0)
    assert.equal(panel.styles.input.width, '100%')
    assert.equal(panel.styles.input.boxSizing, 'border-box')
    assert.equal(panel.POPOVER_WIDTH - 24, 296, 'внутренняя ширина окна в viewport 320px с полями 12px')
    assert.equal(panel.POPOVER_WIDTH, 296 + 24, 'на 320px окно не шире 296px')
    assert.equal(2 * 24 + 4 + parseInt(panel.styles.stepInput.width, 10) <= 296, true, 'шаг − поле + помещается в 296px на 320px окне')
    assert.equal(2 * 24 + 4 + parseInt(panel.styles.stepInput.width, 10) <= 148, true, 'шаг − поле + помещается в 148px на 320px окне')
    assert.match(slice('function SettingCard(', 'function SettingsPage('), /className: 'dspec-link dspec-ctl',\s*style: styles\.linkButton,/)
    assert.equal(panel.styles.cardFoot.alignItems, 'center')
    for (const key of ['button', 'buttonPrimary', 'input', 'select', 'stepButton', 'stepInput', 'linkButton']) {
      assert.equal(typeof panel.styles[key].font, 'string')
      assert.equal(panel.styles[key].font, 'inherit')
      assert.ok(parseFloat(panel.styles[key].minHeight) >= 24, `${key}: элемент ниже 24px`)
    }
    assert.equal(panel.styles.infoButton.font, undefined)
    assert.equal(panel.styles.popover.font.startsWith('12px/1.5 '), true, 'подпись кнопок — 12px от попапа')
    for (const key of ['segment', 'segmentActive']) {
      assert.equal(panel.styles[key].font, 'inherit')
      assert.ok(parseFloat(panel.styles[key].minHeight) >= 24, `${key}: сегмент ниже 24px`)
    }
    // Подписи подвала и шапки в 11–12px; отсутствие сжатия живой раскладки — в UI-ревью.
    assert.equal(panel.styles.cardFoot.fontSize, '11px')
    assert.equal(panel.styles.scope.fontSize, '11px')
    assert.equal(panel.styles.linkButton.padding, '0 2px')
    // Шапка настроек по-прежнему доступна через общую разметку страниц.
    const pop = slice('function Popover(', 'function SpecBar(')
    assert.match(pop, /const pageHead = h\('div', \{ key: 'page-head', style: styles\.pageHead \}/)
    assert.match(pop, /t\('settings\.back'\)/)
    assert.equal(panel.styles.pageHead.justifyContent, undefined)
    assert.equal(panel.styles.pageTitle.textOverflow, 'ellipsis')
  })
}
