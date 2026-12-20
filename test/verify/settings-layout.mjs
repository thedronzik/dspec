/** Спека 027, Slice 8: вёрстка строк данных, шапки страницы и подсказок (AC-030…AC-032). */
import assert from 'node:assert/strict'
import { loadPanel } from './panel-stub.mjs'

const { clientSource, panel } = await loadPanel()
const source = clientSource.replace(/\r\n/g, '\n')

function slice(start, end) {
  const from = source.indexOf(start)
  assert.ok(from >= 0, `нет участка «${start}»`)
  const to = source.indexOf(end, from + start.length)
  assert.ok(to > from, `нет конца «${end}» после «${start}»`)
  return source.slice(from, to)
}

export async function run({ test }) {
  await test('027/Slice8/T-034/AC-030: строки данных одной высоты и выровнены по центру', () => {
    assert.equal(panel.ROW_HEIGHT, '32px')
    assert.equal(panel.styles.row.height, panel.ROW_HEIGHT)
    assert.equal(panel.styles.row.minHeight, panel.ROW_HEIGHT)
    assert.equal(panel.styles.row.alignItems, 'center')
    assert.equal(panel.styles.row.boxSizing, 'border-box')
    assert.equal(panel.styles.row.lineHeight, '18px')
    assert.equal(panel.styles.row.padding, '0')
    assert.equal(panel.styles.key.lineHeight, '18px')
    assert.equal(panel.styles.value.alignItems, 'center')
    assert.equal(panel.styles.value.display, 'flex')
    assert.equal(panel.styles.value.lineHeight, '18px')
    assert.equal(panel.styles.rowButton.maxHeight, '28px')
    assert.equal(panel.styles.rowButton.minHeight, '0')
    // Все строки данных — Row (тема/прогресс/сессия) и обсуждение — используют styles.row.
    const row = slice('function Row(', 'function InfoTip(')
    assert.match(row, /style: styles\.row/)
    const pop = slice('function Popover(', 'function SpecBar(')
    assert.match(pop, /key: 'discuss', style: styles\.row/)
    assert.match(pop, /key: 'discuss', style: styles\.row/)
    assert.match(pop, /style: styles\.value/)
    assert.match(pop, /\.\.\.styles\.rowButton/)
  })

  await test('027/Slice8/T-035/AC-031: «Назад» отделена от разделителя и контента', () => {
    assert.equal(panel.styles.pageHead.marginTop, '10px')
    assert.equal(panel.styles.pageHead.marginBottom, '10px')
    assert.equal(panel.styles.pageHead.padding, '0 2px')
    assert.equal(panel.styles.pageHead.alignItems, 'center')
    assert.ok(parseFloat(panel.styles.pageHead.marginTop) >= 8)
    assert.ok(parseFloat(panel.styles.pageHead.marginBottom) >= 8)
    assert.equal(panel.panelCss.includes('.dspec-popover-head{margin:0 -18px;padding:0 18px 8px;border-bottom:1px solid var(--dsw-alias-border-l2)}'), true)
  })

  await test('027/Slice8/T-036/AC-032: подсказка — абзац, список опций и «Хранится» отдельно', () => {
    assert.equal(panel.TIP_WIDTH, 320)
    assert.ok(panel.TIP_WIDTH >= 280)
    assert.equal(panel.styles.infoCard.padding, '12px 14px')
    assert.equal(panel.styles.infoCard.fontSize, '12px')
    assert.equal(panel.styles.infoCard.lineHeight, '1.5')
    assert.equal(panel.styles.infoPurpose.margin, '0')
    assert.equal(panel.styles.infoPurpose.wordBreak, 'normal')
    assert.equal(panel.styles.infoList.display, 'flex')
    assert.equal(panel.styles.infoItem.display, 'grid')
    assert.equal(panel.styles.infoItem.gridTemplateColumns, 'max-content minmax(0, 1fr)')
    assert.equal(panel.styles.infoCode.fontWeight, 600)
    assert.equal(panel.styles.infoText.lineHeight, '1.45')
    assert.equal(panel.styles.infoStorage.borderTop, '1px solid var(--dsw-alias-border-l1)')
    assert.equal(panel.styles.infoStorage.paddingTop, '8px')
    const tip = slice('function InfoTip(', 'function ToggleControl(')
    assert.match(tip, /h\('p', \{ style: styles\.infoPurpose \}/)
    assert.match(tip, /style: styles\.infoText/)
    assert.match(tip, /style: styles\.infoStorage/)
  })

  await test('027/Slice8/AC-032: карточка подсказки не перекрывает кнопку на низком окне', () => {
    // Окно 800×300, кнопка в середине, карточка-простыня 900px: выбирается сторона с большим запасом,
    // maxHeight ограничен её запасом, а не всем окном (раньше было 284px и перекрытие кнопки).
    const viewport = { width: 800, height: 300 }
    const button = { left: 400, top: 140, right: 424, bottom: 164, width: 24, height: 24 }
    const placed = panel.tipPlacement({ button, viewport, width: 320, height: 900 })
    assert.equal(placed.position, 'fixed')
    const belowRoom = viewport.height - 8 - (button.bottom + 6)
    const aboveRoom = button.top - 6 - 8
    const sideRoom = Math.max(belowRoom, aboveRoom)
    assert.ok(placed.maxHeight <= sideRoom, `maxHeight ${placed.maxHeight} > запаса стороны ${sideRoom}`)
    assert.ok(placed.top + placed.maxHeight <= button.top - 6 || placed.top >= button.bottom + 6,
      `подсказка перекрывает кнопку: top=${placed.top} maxHeight=${placed.maxHeight}`)
    assert.ok(placed.top >= 8)
    // Карточка ниже кнопки: ограничение не больше запаса под ней.
    const low = panel.tipPlacement({
      button: { left: 100, top: 40, right: 124, bottom: 64, width: 24, height: 24 },
      viewport: { width: 800, height: 300 }, width: 320, height: 200,
    })
    const roomBelow = 300 - 8 - 70
    assert.ok(low.maxHeight <= roomBelow)
    assert.equal(low.top, 70)
    assert.ok(low.top + low.maxHeight <= 300 - 8)
  })
}
