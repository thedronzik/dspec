/**
 * Панель: чип, кольцо, попап и раскладка.
 * сводка, ringModel, barLevel, размещение попапа, стили и panelCss.
 */

import assert from 'node:assert/strict'

import { loadPanel } from './panel-stub.mjs'

const { clientSource, panel, tRu } = await loadPanel()

/**
 * Набор тестов: сводка, ringModel, barLevel, размещение попапа, стили и panelCss.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({ test }) {
  await test('панель: короткий номер и свёрнутая строка', () => {
    assert.equal(panel.specShort('007-praki-po-poslednemu-pelizu'), '007')
    assert.equal(panel.specShort('demo'), 'demo')
    assert.equal(panel.specShort(''), '')
    const full = panel.normalizePayload({ spec: '007-praki-po-poslednemu-pelizu', stage: 'draft' })
    assert.equal(panel.summaryText(full, tRu), '007 · draft')
    assert.equal(panel.summaryText(full, tRu, false, 'full'), '007 · draft')
    // FR-001, AC-003: строка чипа показывает стадию снимка; отдельного статуса
    // (и документного `Status`) в данных клиента нет, стадию он не пересчитывает.
    const working = panel.normalizePayload({ spec: '007-praki', stage: 'working', status: 'Draft' })
    assert.equal(panel.summaryText(working, tRu), '007 · working')
    assert.ok(!panel.summaryText(working, tRu).includes('Draft'), 'документный Draft в чипе не показывается')
    assert.equal('status' in working, false, 'в снимке клиента нет поля статуса')
    // Пустой стадии клиент не придумывает: подставляет draft из normalizePayload.
    assert.equal(panel.summaryText(panel.normalizePayload({ spec: '007' }), tRu), '007 · draft')
    // AC-002, AC-003: на одну стадию одна подпись — в чипе и в шапке попапа,
    // словаря статусов в данных нет: только стадия.
    for (const stage of ['draft', 'ready', 'working', 'review', 'done']) {
      const payload = panel.normalizePayload({ spec: '007', stage })
      assert.equal(panel.summaryText(payload, tRu), `007 · ${stage}`, stage)
      assert.equal('scenario' in payload, false, `scenario на стадии ${stage}`)
      assert.equal('status' in payload, false, `status на стадии ${stage}`)
      assert.equal(panel.popoverModel(payload, tRu).header.stage, stage, stage)
      assert.equal(panel.popoverModel(payload, tRu).header.scenario, undefined, stage)
    }
    assert.equal(panel.summaryText(full, tRu, false, 'short'), '007')
    assert.equal(panel.summaryText(full, tRu, false, 'mini'), '')
    assert.ok(!panel.summaryText(full, tRu).includes('dspec'))
    // Без спеки чип короткий: прочерк, а не длинная подпись; смысл — в попапе.
    assert.equal(panel.summaryText(null, tRu), '—')
    assert.equal(panel.summaryText(null, tRu, true), 'Нет данных')
  })

  await test('панель: ringModel — видимость, дуга и подпись', () => {
    // Нет прогресса — кольцо не рисуется, подписи нет.
    const empty = panel.ringModel(null)
    assert.equal(empty.visible, false)
    assert.equal(empty.ratio, 0)
    assert.equal(empty.dasharray, 0)
    assert.equal(empty.dashoffset, 0)
    assert.equal(empty.label, '')

    // Ноль выполненных: дуга пустая — смещение равно длине окружности.
    const zero = panel.ringModel({ done: 0, total: 10, ratio: 0 })
    assert.equal(zero.visible, true)
    assert.ok(Math.abs(zero.dasharray - 2 * Math.PI * 6.5) < 0.01, `длина: ${zero.dasharray}`)
    assert.equal(zero.dasharray, 40.84)
    assert.equal(zero.dashoffset, zero.dasharray)

    // Половина: смещение — половина дуги, подпись с числами.
    const half = panel.ringModel({ done: 5, total: 10, ratio: 0.5 })
    assert.ok(Math.abs(half.dashoffset - half.dasharray / 2) < 0.05)
    assert.ok(half.label.includes('5/10'), `подпись: ${half.label}`)
    // без t — русская подпись из словаря (FR-016/AC-029).
    assert.equal(half.label, 'Прогресс 5/10')
    // FR-016 (AC-029): подпись кольца в чипе — «Прогресс 5/10» с заглавной первой буквы.
    assert.equal(panel.ringModel({ done: 5, total: 10, ratio: 0.5 }, tRu).label, 'Прогресс 5/10')
    assert.equal(panel.ringModel({ done: 5, total: 10, ratio: 0.5 }, (k) => panel.dictionaries.en[k]).label, 'Progress 5/10')

    // Всё выполнено: дуга замкнута, смещения нет.
    const full = panel.ringModel({ done: 10, total: 10, ratio: 1 })
    assert.equal(full.ratio, 1)
    assert.equal(full.dashoffset, 0)

    // Доля зажимается в [0, 1].
    const over = panel.ringModel({ done: 12, total: 10, ratio: 2 })
    assert.equal(over.ratio, 1)
    assert.equal(over.dashoffset, 0)
    const under = panel.ringModel({ done: -1, total: 10, ratio: -1 })
    assert.equal(under.ratio, 0)
    assert.equal(under.dashoffset, under.dasharray)
  })

  await test('панель: без прогресса кольцо не рисуется', () => {
    // Нет активной спеки и нет задач: total = 0 — только точка.
    assert.equal(panel.ringModel({ done: 0, total: 0, ratio: 0 }).visible, false)
    assert.equal(panel.ringModel({ done: 1, total: 0, ratio: 1 }).visible, false)
    // Нечисловая доля — тоже без кольца, панель не падает.
    assert.equal(panel.ringModel({ done: 1, total: 2, ratio: Number.NaN }).visible, false)
  })

  await test('панель: в чипе нет «dspec», кольцо и точка есть в разметке', () => {
    const payload = panel.normalizePayload({ spec: '009-pravki-po-ui' })
    for (const level of ['full', 'short', 'mini']) {
      assert.ok(!panel.summaryText(payload, tRu, false, level).includes('dspec'), `dspec на уровне ${level}`)
    }
    assert.equal(panel.summaryText(payload, tRu, false, 'mini'), '')
    // «dspec» остаётся в title/aria-label чипа и в шапке попапа.
    assert.match(clientSource, /aria-label/)
    assert.match(clientSource, /'aria-label': chipHint/)
    assert.match(clientSource, /h\('span', \{ style: styles\.name \}, 'dspec'\)/)
    assert.ok(tRu('collapsed.hint').includes('dspec'))

    // SVG-кольцо: 16×16, роли, токены, длина дуги и поворот.
    assert.match(clientSource, /viewBox: '0 0 16 16'/)
    assert.ok(clientSource.includes('viewBox="0 0 16 16"'), 'нет viewBox="0 0 16 16" в исходнике')
    assert.match(clientSource, /role: 'img'/)
    assert.match(clientSource, /--dsw-alias-brand-primary/)
    assert.match(clientSource, /--dsw-alias-border-l1/)
    assert.match(clientSource, /transform: 'rotate\(-90 8 8\)'/)
    // Кольцо используется в разметке чипа, точка — его ребёнок.
    const chipAt = clientSource.indexOf("className: 'dspec-chip'")
    const ringAt = clientSource.indexOf('h(Ring, { model: ringModel(model.progress, t) }')
    assert.ok(chipAt >= 0 && ringAt > chipAt, 'кольца нет в кнопке чипа')
    assert.ok(clientSource.indexOf('styles.ringDot', ringAt) > ringAt, 'точка не внутри кольца')
    assert.equal(typeof panel.ringModel, 'function')

    // Контейнер и точка: 16×16 relative, точка центрирована absolute.
    assert.equal(panel.styles.head.minWidth, '28px')
    assert.equal(panel.styles.head.minHeight, '28px')
    assert.equal(panel.styles.ring.width, '16px')
    assert.equal(panel.styles.ring.height, '16px')
    assert.equal(panel.styles.ring.position, 'relative')
    assert.equal(panel.styles.ringDot.position, 'absolute')
    assert.equal(panel.styles.ringDot.left, '50%')
    assert.equal(panel.styles.ringDot.top, '50%')
  })

  await test('панель: barLevel на границах порогов', () => {
    assert.equal(panel.WIDTH_THRESHOLDS.full, 720)
    assert.equal(panel.WIDTH_THRESHOLDS.short, 480)
    assert.equal(panel.barLevel(1400), 'full')
    assert.equal(panel.barLevel(720), 'full')
    assert.equal(panel.barLevel(719), 'short')
    assert.equal(panel.barLevel(480), 'short')
    assert.equal(panel.barLevel(479), 'mini')
    assert.equal(panel.barLevel(360), 'mini')
    assert.equal(panel.barLevel(Number.NaN), 'full')
  })

  await test('панель: попап fixed в портале, а не в потоке', () => {
    assert.equal(panel.styles.popover.position, 'fixed')
    assert.equal(panel.styles.popover.left, undefined)
    assert.equal(panel.styles.popover.right, undefined)
    assert.equal(panel.styles.popover.bottom, undefined)
    assert.equal(panel.styles.popover.minWidth, undefined)
    assert.equal(panel.styles.popover.maxWidth, undefined)
    assert.equal(panel.styles.popover.width, '320px')
    assert.equal(panel.styles.popover.maxHeight, '64vh')
    assert.equal(panel.styles.popover.overflow, 'hidden')
    assert.equal(panel.styles.popoverScroll.overflowY, 'auto')
    // Попап рендерится в document.body через createPortal: композер —
    // containing block для fixed-потомков, внутри него попап обрезается.
    assert.match(clientSource, /require\('react-dom'\)/)
    assert.match(clientSource, /createPortal\(element, document\.body\)/)
    assert.match(clientSource, /role: 'dialog'/)
    assert.match(clientSource, /aria-expanded/)
  })

  await test('панель: popoverPlacement держит попап в окне', () => {
    assert.equal(typeof panel.popoverPlacement, 'function')
    // Узкое окно 360: справа остаётся отступ 12, ширина не больше 336.
    const narrow = panel.popoverPlacement({
      trigger: { top: 600, right: 350, bottom: 628, left: 200 },
      viewport: { width: 360, height: 720 },
      preferredWidth: 320,
    })
    assert.ok(narrow.width <= 336, `ширина на 360 px: ${narrow.width}`)
    assert.ok(narrow.left >= 12, `left на 360 px: ${narrow.left}`)
    assert.equal(narrow.width, 320)
    assert.equal(narrow.left, 28)
    assert.ok(narrow.left + narrow.width <= 360 - 12, 'правый край вышел за окно')
    assert.equal(narrow.bottom, 720 - 600 + 6)
    // Широкое окно 1400: ровно 320, левый край по левому краю кнопки (AC-035).
    const wide = panel.popoverPlacement({
      trigger: { top: 800, right: 1200, bottom: 828, left: 900 },
      viewport: { width: 1400, height: 900 },
      preferredWidth: 320,
    })
    assert.equal(wide.width, 320)
    assert.equal(wide.left, 900)
    assert.ok(wide.left + wide.width <= 1400 - 12, 'правый край вышел за окно')
    assert.equal(wide.maxHeight, 540)
    // Кнопка у правой границы: левый край зажат в окно минус ширина минус 12.
    const rightEdge = panel.popoverPlacement({
      trigger: { top: 800, right: 1390, bottom: 828, left: 1300 },
      viewport: { width: 1400, height: 900 },
      preferredWidth: 320,
    })
    assert.equal(rightEdge.width, 320)
    assert.equal(rightEdge.left, 1400 - 320 - 12)
    // Без left — прежний фолбэк: правый край кнопки минус ширина.
    const noLeft = panel.popoverPlacement({
      trigger: { top: 800, right: 1200 },
      viewport: { width: 1400, height: 900 },
      preferredWidth: 320,
    })
    assert.equal(noLeft.left, 1200 - 320)
    // Защита от неконечных чисел: позиция остаётся числовой и в окне.
    const broken = panel.popoverPlacement({ trigger: {}, viewport: {}, preferredWidth: Number.NaN })
    for (const key of ['left', 'bottom', 'width', 'maxHeight']) {
      assert.ok(Number.isFinite(broken[key]), `${key} не число`)
    }
    assert.ok(broken.left >= 12)
    assert.ok(broken.left + broken.width <= 320 - 12)
  })

  await test('панель: компактная типографика и табличные строки', () => {
    assert.match(panel.styles.bar.font, /12px/)
    assert.match(panel.styles.popover.font, /12px/)
    assert.equal(panel.styles.key.fontSize, '11px')
    assert.equal(panel.styles.value.fontSize, '11px')
    assert.equal(panel.styles.value.textAlign, 'right')
    assert.equal(panel.styles.value.fontVariantNumeric, 'tabular-nums')
    assert.equal(panel.styles.value.textOverflow, 'ellipsis')
    assert.equal(panel.styles.value.whiteSpace, 'nowrap')
    assert.match(panel.styles.divider.borderTop, /^0\.5px solid/)
    assert.equal(panel.styles.divider.marginTop, '4px')
    assert.equal(panel.styles.divider.paddingTop, '4px')
    assert.equal(panel.styles.popover.padding, '6px')
    assert.equal(panel.styles.group.marginTop, '4px')
    assert.equal(panel.styles.groupTitle.fontSize, '11px')
    assert.equal(panel.styles.groupTitle.fontWeight, 500)
    assert.equal(panel.styles.barOuter.height, '4px')
    assert.equal(panel.styles.row.minHeight, panel.ROW_HEIGHT)
    assert.match(clientSource, /title: title \?\? undefined/)
    // Полный текст обрезаемых значений доступен подсказкой.
    // Строки проверок в фактах больше нет: она ушла в предупреждения.
    assert.equal(clientSource.includes("key: 'checks'"), false)
    assert.match(clientSource, /title: fullText/)
  })

  await test('панель: чип скруглён и без жёсткой рамки, в строке модели компактен', () => {
    assert.equal(panel.styles.bar.borderTop, undefined)
    assert.equal(panel.styles.bar.border, 'none')
    assert.equal(panel.styles.bar.background, 'transparent')
    assert.equal(panel.styles.bar.borderRadius, 'var(--dsw-radius-sm)')
    assert.equal(panel.styles.bar.minHeight, '28px')
    assert.equal(panel.styles.bar.display, 'inline-flex')
    assert.equal(panel.styles.bar.alignItems, 'center')
    assert.equal(panel.styles.bar.gap, '4px')
    assert.equal(panel.styles.bar.padding, '3px 8px')
    assert.equal(panel.styles.bar.marginLeft, undefined)
    assert.match(panel.styles.bar.font, /^12px\/18px/)
    // Объект из vm-песочницы: сверяем поля, а не прототип.
    assert.equal(panel.styles.wrapper.position, 'relative')
    assert.equal(panel.styles.wrapper.display, 'inline-flex')
    assert.equal(panel.styles.wrapper.alignItems, 'center')
    // Кнопка-чип растягивалась на всю строку и не наследовала скругление.
    assert.equal(panel.styles.head.width, undefined)
    assert.equal(panel.styles.head.padding, 0)
    assert.equal(panel.styles.head.whiteSpace, 'nowrap')
    assert.equal(panel.styles.head.borderRadius, 'inherit')
  })

  await test('панель: panelCss даёт hover, focus-visible и открытое состояние', () => {
    assert.equal(typeof panel.panelCss, 'string')
    for (const rule of [
      '.dspec-chip:hover',
      '.dspec-chip:active',
      '.dspec-chip:focus-visible',
      ".dspec-chip[aria-expanded='true']",
    ]) {
      assert.ok(panel.panelCss.includes(rule), `нет правила ${rule}`)
    }
    assert.ok(panel.panelCss.includes('--dsw-alias-interactive-bg-hover'), 'нет подсветки наведения')
    assert.ok(panel.panelCss.includes('--dsw-alias-interactive-bg-active'), 'нет подсветки нажатия')
    assert.ok(panel.panelCss.includes('--dsw-radius-sm'), 'нет скругления чипа')
    assert.ok(panel.panelCss.includes('@media (hover:hover)'), 'hover без media не нужен')
    assert.ok(!panel.panelCss.includes('--dsw-elevation-prominent'), 'тень — у попапа, не у чипа')
  })

  await test('панель: попап — тень и скругление выпадающей панели', () => {
    assert.equal(panel.styles.popover.boxShadow, 'var(--dsw-elevation-prominent)')
    assert.equal(panel.styles.popover.borderRadius, 'var(--dsw-radius-xl)')
    assert.equal(panel.styles.popover.border, '1px solid var(--dsw-alias-border-l2)')
  })

  await test('панель: тег стилей один, кнопка помечена классом чипа', () => {
    assert.match(clientSource, /data-plugin-css/)
    assert.match(clientSource, /style\[data-plugin-css="@thedronzik\/dspec\/panel\.css"\]/)
    assert.match(clientSource, /dataset\.plugin = '@thedronzik\/dspec'/)
    assert.match(clientSource, /dataset\.pluginCss = '@thedronzik\/dspec\/panel\.css'/)
    assert.match(clientSource, /textContent = panelCss/)
    assert.match(clientSource, /className: 'dspec-chip'/)
  })
}
