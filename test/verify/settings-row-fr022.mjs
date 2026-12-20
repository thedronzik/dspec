/** Спека 027, Slice 12 (FR-022, AC-037): строка настройки — «ⓘ» у названия, значение справа в той же строке. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

// client.js грузится в vm со стабом React: createElement строит дерево в памяти, хуки — пустые состояния.
const reactStub = {
  createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children: children.filter((c) => c != null && c !== false) } }),
  useState: (value) => [value, () => {}],
  useEffect: () => {},
  useRef: (value) => ({ current: value ?? null }),
}
const clientSource = await readFile(new URL('../../client.js', import.meta.url), 'utf8')
let factory
vm.runInNewContext(clientSource, {
  window: { __ModuleLoader__: { load: (definition) => { factory = definition.factory } } },
  fetch: () => Promise.reject(new Error('сеть в тестах не нужна')),
  setInterval: () => 0, clearInterval: () => {},
  document: { addEventListener: () => {}, removeEventListener: () => {} },
  console,
})
const panel = factory((name) => (name === 'react' ? reactStub : name === 'react-dom' ? { createPortal: (element) => element } : undefined)).__panel
const tRu = (key) => panel.dictionaries.ru[key] ?? key
const source = clientSource.replace(/\r\n/g, '\n')

const base = {
  key: 'review', title: 'Слепое ревью', label: 'Слепое ревью', value: 'blocking', allowed: ['off', 'advisory', 'blocking'],
  scope: 'spec', scopeLabel: 'Спека', hint: 'х', control: 'select', inheritLabel: 'По умолчанию (advisory)',
  disabled: false, resettable: true, resetLine: '/r', line: (v) => `/l ${v}`, commonLine: (v) => `/c ${v}`,
  tip: { purpose: 'p', values: [], storage: 's' }, tips: { select: 's', saveCommon: 'sc' }, step: 1,
}

/** Дети корневой div SettingCard: [cardHead, controlCell, cardFoot]. */
const cardKids = (item, run = () => {}) => panel.SettingCard({ item, t: tRu, run }).props.children

export async function run({ test }) {
  await test('027/Slice12/T-054/FR-022: название и «ⓘ» слева, контрол справа в одной строке, подвал на всю ширину', () => {
    const { settingsRow, cardHead, cardTitle, controlCell, cardFoot, infoButton, select, stepper } = panel.styles
    // Вся строка — grid 1fr auto, выравнивание по центру, прежние отступы.
    assert.deepEqual(
      { display: settingsRow.display, gridTemplateColumns: settingsRow.gridTemplateColumns, alignItems: settingsRow.alignItems, gap: settingsRow.gap, padding: settingsRow.padding, minWidth: settingsRow.minWidth, overflowWrap: settingsRow.overflowWrap, width: settingsRow.width, boxSizing: settingsRow.boxSizing },
      { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', alignItems: 'center', gap: '4px 8px', padding: '5px 0', minWidth: 0, overflowWrap: 'anywhere', width: '100%', boxSizing: 'border-box' },
    )
    // Шапка: flex-строка, «ⓘ» сразу за названием с зазором 4px; название переносится, но не растягивается.
    assert.equal(cardHead.display, 'flex')
    assert.equal(cardHead.alignItems, 'center')
    assert.equal(cardHead.gap, '4px')
    assert.equal(cardHead.minWidth, 0)
    assert.equal(cardTitle.flex, '0 1 auto')
    assert.equal(cardTitle.minWidth, 0)
    assert.equal(cardTitle.overflowWrap, 'anywhere')
    assert.equal(cardTitle.whiteSpace, 'normal')
    assert.equal(infoButton.flexShrink, 0)
    // Значение целиком в правом столбце, не шире своей ячейки и не шире 120px.
    assert.equal(controlCell.display, 'flex')
    assert.equal(controlCell.alignItems, 'center')
    assert.equal(controlCell.justifyContent, 'flex-end')
    assert.equal(controlCell.minWidth, 0)
    assert.equal(controlCell.maxWidth, '100%')
    assert.equal(controlCell.width, 'auto')
    assert.equal(select.maxWidth, 'min(120px, 100%)')
    assert.equal(select.width, '100%')
    assert.equal(select.boxSizing, 'border-box')
    assert.equal(stepper.maxWidth, '100%')
    // Подвал — отдельная строка под обоими столбцами.
    assert.equal(cardFoot.gridColumn, '1 / -1')
    assert.equal(cardFoot.display, 'flex')
    assert.equal(cardFoot.flexWrap, 'wrap')
    assert.equal(cardFoot.minWidth, 0)
  })

  await test('027/Slice12/T-054/AC-037: SettingCard — cardHead (название + InfoTip) → controlCell → cardFoot', () => {
    for (const item of [base, { ...base, key: 'batching', scope: 'common', scopeLabel: 'Глобальное' }, { ...base, key: 'roles', control: 'text', value: 'a' }, { ...base, key: 'slicesPerRun', control: 'number', value: '2', allowed: [] }]) {
      const [head, cell, foot] = cardKids(item)
      assert.equal(head.props.style, panel.styles.cardHead)
      assert.equal(cell.props.style, panel.styles.controlCell)
      assert.equal(foot.props.style, panel.styles.cardFoot)
      // Название — первый ребёнок cardHead, InfoTip — второй, сразу после него.
      const [label, tip] = head.props.children
      assert.equal(label.type, 'span')
      assert.equal([].concat(label.props.children).join(''), item.label)
      assert.deepEqual([...head.props.children].map((c) => c.type), ['span', tip.type], 'название и «ⓘ» — единственные дети cardHead')
      assert.equal(tip.type.name, 'InfoTip')
      assert.equal(tip.props.id, `dspec-set-${item.key}`)
      assert.equal(tip.props.tip, item.tip)
      assert.equal(tip.props.label, `Что это за параметр: ${item.label}`)
      // В controlCell — единственный контрол, не текст и не кнопка подвала.
      const control = cell.props.children[0]
      assert.ok(['SelectControl', 'StepperControl', 'TextControl'].includes(control.type.name), control.type.name)
      assert.equal(cell.props.children.length, 1)
      // Подвал: область действия, затем «Сохранить глобально» только для не-common.
      const [scope, button] = foot.props.children
      assert.equal(scope.type, 'span')
      assert.equal(scope.props.style, panel.styles.scope)
      assert.equal([].concat(scope.props.children).join(''), item.scopeLabel)
      assert.equal(button != null, item.scope !== 'common')
      if (button != null) {
        assert.equal(button.type, 'button')
        assert.equal([].concat(button.props.children).join(''), 'Сохранить глобально')
        assert.equal(button.props.className, 'dspec-link dspec-ctl')
        assert.equal(button.props.style, panel.styles.linkButton)
        assert.equal(button.props['aria-label'], `Сохранить глобально: ${item.title}`)
      }
      assert.equal(foot.props.children.length, item.scope === 'common' ? 1 : 2)
    }
    // Клик по кнопке шлёт commonLine(value), а не line контрола.
    const runs = []
    const [, , foot] = cardKids(base, (line) => runs.push(line))
    foot.props.children[1].props.onClick()
    assert.deepEqual(runs, ['/c blocking'])
    // Исходник: title → InfoTip → controlCell → scope → кнопка.
    const from = source.indexOf('function SettingCard(')
    const card = source.slice(from, source.indexOf('function SettingsPage(', from))
    const positions = ['item.label)', 'h(InfoTip', 'styles.controlCell', 'styles.scope', "h('button'"].map((part) => card.indexOf(part))
    assert.ok(positions.every((p) => p > 0), 'все части карточки на месте')
    assert.deepEqual([...positions].sort((a, b) => a - b), positions, 'порядок узлов карточки')
  })

  await test('027/Slice12/T-054/AC-037: InfoTip без нативного title, обёртка не раздвигает название и «ⓘ»', () => {
    const from = source.indexOf('function InfoTip(')
    const tip = source.slice(from, source.indexOf('function ToggleControl('))
    assert.equal(/\btitle:/.test(tip), false, 'у InfoTip нет нативного title')
    const [head] = cardKids(base)
    const info = head.props.children[1]
    // Обёртка InfoTip примыкает к названию: inline-flex без растяжения; карточка закрыта (shown=false).
    const drawn = info.type({ ...info.props })
    assert.equal(drawn.type, 'span')
    assert.equal(drawn.props.style.display, 'inline-flex')
    assert.equal(drawn.props.style.flex, '0 0 auto')
    const button = drawn.props.children[0]
    assert.equal(button.type, 'button')
    assert.equal('title' in button.props, false)
    assert.equal(button.props['aria-label'], 'Что это за параметр: Слепое ревью')
    assert.equal(button.props['aria-describedby'], undefined)
    assert.equal(drawn.props.children.length, 1, 'в обёртке только кнопка, видимого «ⓘ» текстом нет')
    const kids = [].concat(button.props.children).filter((c) => c != null)
    assert.equal(kids.length, 1)
    assert.equal(kids[0].type, 'svg')
    assert.equal(kids[0].props.width, 14)
    assert.equal(kids[0].props['aria-hidden'], true)
    assert.equal(JSON.stringify(button.props).includes('ⓘ'), false, 'старого символа (i) нет')
  })

  await test('027/Slice12/T-054: ширина строки на 320px не выходит за колонку (модель grid 1fr auto)', () => {
    // Внутренняя колонка попапа 296px; gap 8px, название+«ⓘ» в 1fr, контрол в auto.
    for (const width of [296, 290, 181]) {
      const selectW = Math.min(120, width)
      const labelW = width - selectW - 8
      assert.ok(labelW >= 0)
      assert.ok(24 + 4 <= labelW, `«ⓘ» с зазором помещается в ${labelW}px при строке ${width}px`)
      // Степпер: 2×24 + 44 + 2×2 = 96 ≤ 100% трека.
      const stepperW = 2 * 24 + 44 + 2 * 2
      assert.ok(stepperW + 8 <= width, `строке ${width}px хватает места на шаг`)
      assert.equal(panel.styles.input.boxSizing, 'border-box')
      assert.equal(panel.styles.stepInput.boxSizing, 'border-box')
    }
    assert.equal(panel.styles.select.boxSizing, 'border-box')
  })
}
