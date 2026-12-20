/**
 * Спека 027, второй проход: два ряда действий, общая ширина попапов,
 * внутренний скролл, dropdown настроек, типовая подсказка без title, чип «dspec».
 */
import assert from 'node:assert/strict'
import { loadPanel } from './panel-stub.mjs'

const { clientSource, panel, tRu, tEn } = await loadPanel()
const source = clientSource.replace(/\r\n/g, '\n')

function slice(start, end) {
  const from = source.indexOf(start)
  assert.ok(from >= 0, `нет участка «${start}»`)
  const to = source.indexOf(end, from + start.length)
  assert.ok(to > from, `нет конца «${end}» после «${start}»`)
  return source.slice(from, to)
}

function modelOf(settings, spec = '027-demo') {
  return panel.popoverModel(panel.normalizePayload({ spec, settings }), tRu).settings
}

export async function run({ test }) {
  await test('027-redesign: действия попапа разделены на два ряда', () => {
    const pop = slice('function Popover(', 'function SpecBar(')
    assert.match(pop, /const movementKeys = \['plan', 'build', 'accept'\]/)
    assert.match(pop, /movementActions\.map\(actionButton\)/)
    assert.match(pop, /extraActions\.map\(actionButton\)/)
    assert.match(pop, /className: 'dspec-actions-row'/)
    assert.match(pop, /className: 'dspec-actions-row dspec-actions-secondary'/)
    assert.equal(panel.styles.actions.flexDirection, 'column')
    assert.equal(panel.styles.actionsRow.flexWrap, 'wrap')
    assert.equal(panel.styles.actionsSecondary.flexWrap, 'wrap')
    assert.equal(panel.styles.actionButton.flex, '1 1 auto')
    assert.equal(panel.panelCss.includes('.dspec-actions-row{display:flex;flex-wrap:wrap'), true)
  })

  await test('027-redesign: скролл внутри попапа с отступом на скругление', () => {
    assert.equal(panel.styles.popover.overflow, 'hidden')
    assert.equal(panel.styles.popover.padding, '6px')
    assert.equal(panel.styles.popover.borderRadius, 'var(--dsw-radius-xl)')
    assert.equal(panel.styles.popoverScroll.overflowX, 'hidden')
    assert.equal(panel.styles.popoverScroll.overflowY, 'auto')
    assert.equal(panel.styles.popoverScroll.padding, '10px 12px')
    assert.equal(panel.styles.popoverScroll.borderRadius, 'var(--dsw-radius-lg)')
    assert.match(source, /className: 'dspec-popover-scroll', style: styles\.popoverScroll/)
    assert.equal(source.includes("overflowY: 'auto'"), true)
  })

  await test('027-redesign: все страницы одной ширины 320px, настройки в одну колонку на всю ширину окна', () => {
    assert.equal(panel.POPOVER_WIDTH, 320)
    assert.equal(panel.SETTINGS_POPOVER_WIDTH, panel.POPOVER_WIDTH)
    assert.equal(panel.styles.popover.width, '320px')
    const bar = slice('function SpecBar(', 'return {\n      inject:')
    assert.match(bar, /preferredWidth: POPOVER_WIDTH/)
    assert.equal(bar.includes('page === \'settings\' ? SETTINGS_POPOVER_WIDTH'), false)
    assert.match(panel.panelCss, /\.dspec-settings\{display:grid;grid-template-columns:minmax\(0,1fr\);justify-content:start;/)
    // FR-022: колонка страницы одна, а строка настройки внутри неё — название слева, значение справа.
    assert.equal(panel.styles.settingsRow.gridTemplateColumns, 'minmax(0, 1fr) auto')
    assert.equal(/column-gap|minmax\(0,1fr\) minmax\(0,1fr\)/.test(panel.panelCss), false)
  })

  await test('027-redesign: подсказка без title, с SVG-иконкой и типовой структурой', () => {
    const tip = slice('function InfoTip(', 'function ToggleControl(')
    assert.equal(/\btitle:/.test(tip), false, 'у кнопки подсказки остался title')
    assert.equal(tip.includes("}, 'ⓘ')"), false, 'старый символ (i) остался')
    assert.match(tip, /h\('svg', \{/)
    assert.match(tip, /styles\.infoPurpose/)
    assert.match(tip, /styles\.infoList/)
    assert.match(tip, /styles\.infoCode/)
    assert.match(tip, /styles\.infoStorage/)
    assert.match(tip, /tip\?\.purpose/)
    assert.match(tip, /row\.text/)
    const model = modelOf([{
      key: 'review', title: 'Слепое ревью', value: 'blocking',
      allowed: ['off', 'advisory', 'blocking'], scope: 'spec', storage: 'spec',
      group: 'checks', purpose: 'Когда запускать ревью.', description: 'hint',
      valueHints: { off: 'Не запускать', advisory: 'Записать вердикт', blocking: 'Остановить' },
      fallbackValue: 'advisory', fallbackScope: 'common',
    }])
    const item = model.items[0]
    assert.equal(item.tip.purpose, 'Когда запускать ревью.')
    assert.deepEqual([...item.tip.values.map((row) => [row.value, row.text])], [
      ['off', 'Не запускать'], ['advisory', 'Записать вердикт'], ['blocking', 'Остановить'],
    ])
    assert.match(item.tip.storage, /^Хранится: Персональное$/)
    // Старый снимок без purpose/valueHints не падает и даёт список вариантов.
    const legacy = modelOf([{
      key: 'evidence', title: 'Доказательства', value: 'required',
      allowed: ['required', 'off'], scope: 'default', storage: 'default', group: 'checks',
      description: 'Обязателен ли вывод.',
    }]).items[0]
    assert.equal(legacy.tip.purpose, 'Обязателен ли вывод.')
    assert.deepEqual([...legacy.tip.values.map((row) => row.value)], ['required', 'off'])
  })

  await test('027-redesign: выпадающий список показывает происхождение значения', () => {
    const model = modelOf([
      { key: 'batching', title: 'Батчинг', value: 'all', allowed: ['slice', 'all'], scope: 'common', storage: 'common', group: 'run', fallbackValue: 'all', fallbackScope: 'default' },
      { key: 'review', title: 'Ревью', value: 'blocking', allowed: ['off', 'advisory', 'blocking'], scope: 'spec', storage: 'spec', group: 'checks', fallbackValue: 'advisory', fallbackScope: 'default' },
      { key: 'evidence', title: 'Доказательства', value: 'required', allowed: ['required', 'off'], scope: 'default', storage: 'default', group: 'checks', fallbackValue: 'required', fallbackScope: 'default' },
    ])
    const byKey = Object.fromEntries(model.items.map((item) => [item.key, item]))
    assert.equal(byKey.batching.control, 'select')
    assert.equal(byKey.batching.inheritLabel, 'Глобальное (all)')
    assert.equal(byKey.review.inheritLabel, 'По умолчанию (advisory)')
    assert.equal(byKey.evidence.inheritLabel, 'По умолчанию (required)')
    const select = slice('function SelectControl(', 'function SettingCard(')
    assert.match(select, /const selected = item\.scope === 'spec' \? item\.value : '__inherit__'/)
    assert.match(select, /h\('option', \{ value: '__inherit__' \}, item\.inheritLabel\)/)
    assert.match(select, /run\(item\.resetLine\)/)
    assert.match(select, /run\(item\.line\(next\)\)/)
    assert.match(select, /className: 'dspec-ctl dspec-select'/)
  })

  await test('027-redesign: разделители групп, обычный регистр и «Сохранить глобально»', () => {
    assert.match(panel.styles.settingsGroupSeparator.borderTop, /1px solid var\(--dsw-alias-separator-primary, var\(--dsw-alias-border-l2\)\)/)
    assert.equal(panel.styles.settingsGroupSeparator.paddingTop, '10px')
    const page = slice('function SettingsPage(', 'function Popover(')
    assert.match(page, /groups\.map\(\(group, index\) =>/)
    assert.match(page, /index > 0 \? \{ \.\.\.styles\.settingsGroup, \.\.\.styles\.settingsGroupSeparator \} : styles\.settingsGroup/)
    assert.equal(tRu('settings.group.run'), 'Прогон')
    assert.equal(tRu('settings.group.checks'), 'Проверки и приёмка')
    assert.equal(tRu('settings.group.discuss'), 'Обсуждение')
    assert.equal(tRu('settings.makeCommon'), 'Сохранить глобально')
    assert.equal(tEn('settings.makeCommon'), 'Save globally')
    assert.equal('Сохранить' === tRu('settings.makeCommon').split(' ')[0], true)
  })

  await test('027-redesign: без активной спеки чип показывает dspec', () => {
    const bar = slice('function SpecBar(', 'return {\n      inject:')
    assert.match(bar, /h\('span', \{ style: styles\.summary \}, model\.header\.id === '' \? 'dspec' : model\.header\.id\)/)
  })

  await test('027-redesign: попап оформлен в токенах DSH как родной', () => {
    assert.equal(panel.styles.popover.border, '1px solid var(--dsw-alias-border-l2)')
    // Спека 027, FR-021/AC-036: заливка материала меню DSH (MenuSurface), а не базовый слой.
    assert.equal(panel.styles.popover.background, 'var(--dsw-menu-surface-fill, var(--dsw-specific-menu))')
    // AC-036: размытие меню, обводка тени (l1, в тёмной теме l3) и цвет текста — из токенов темы.
    assert.equal(panel.styles.popover.backdropFilter, 'var(--dsw-menu-backdrop-filter, blur(40px) saturate(150%))')
    // Обводка тени: l1 задаёт класс .dspec-popover (как Menu.module.css:17), а l3 в тёмной
    // теме — нативное правило DSH body[data-ds-dark-theme] [data-menu-material].
    assert.equal(panel.panelCss.includes('.dspec-popover{--dsw-elevation-stroke-color:var(--dsw-alias-border-l1)}'), true)
    assert.equal(panel.styles.popover['--dsw-elevation-stroke-color'], undefined)
    assert.match(source, /className: 'dspec-popover',\n\s*'data-menu-material': 'translucent'/)
    assert.equal(panel.styles.popover.color, 'var(--dsw-alias-label-primary)')
    for (const key of ['background', 'backdropFilter', 'border', 'boxShadow', 'color']) {
      assert.match(panel.styles.popover[key], /var\(--dsw-/, key)
      assert.equal(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/iu.test(panel.styles.popover[key]), false, `${key}: фиксированный цвет`)
    }
    assert.equal(panel.styles.popover.borderRadius, 'var(--dsw-radius-xl)')
    assert.match(panel.styles.popover.font, /^12px\/1\.5 var\(--dsw-font-family/)
    assert.equal(panel.styles.settingsRow.fontSize, '12px')
    assert.match(panel.styles.settingsGroupTitle.color, /--dsw-alias-label-secondary/)
    assert.equal(panel.styles.button.minHeight, '28px')
    assert.equal(panel.styles.buttonPrimary.minHeight, '28px')
  })
}
