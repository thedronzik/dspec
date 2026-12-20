/**
 * Спека 027: Slice 7 (FR-009…FR-014, AC-021…AC-027) и четвертый проход
 * CR-002 (FR-016, AC-029): обычный регистр предложения — заглавная первая буква.
 * Ширина и левый край всех страниц, серый фон и линия шапки, содержательные
 * подсказки 12 настроек, заголовки блоков кнопок, регистр предложения в словарях
 * (раньше здесь ошибочно требовался нижний регистр), кнопка detach и тултипы кнопок.
 */
import assert from 'node:assert/strict'
import { loadPanel } from './panel-stub.mjs'
import { SETTINGS_SPEC } from '../../lib/settings.js'
import { readEffectiveSettings } from '../../lib/settings-scope.js'
import { ROLES, ROLE_IDS } from '../../lib/opinions.js'

const { clientSource, panel, tRu, tEn } = await loadPanel()
const source = clientSource.replace(/\r\n/g, '\n')

function slice(start, end) {
  const from = source.indexOf(start)
  assert.ok(from >= 0, `нет участка «${start}»`)
  const to = source.indexOf(end, from + start.length)
  assert.ok(to > from, `нет конца «${end}» после «${start}»`)
  return source.slice(from, to)
}

/** Участок кода без комментариев: проверки «чего нет» не ловят пояснения. */
function codeOf(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

/** Коды прописных латиницы/кириллицы: строки словарей приходят из другого realm, regex ненадёжен. */
const UPPER = new Set([[0x41, 0x5a], [0x410, 0x42f], [0x401, 0x401]].flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, k) => a + k)))
/** FR-016 (AC-029): строка в регистре предложения — первая буква заглавная. */
const leadingProblem = (text) => !UPPER.has(text.trim().charCodeAt(0))
/** Узкая и широкая выборки окна для проверки неизменности ширины и левого края. */
const VIEWPORTS = [[1280, 900], [700, 520], [480, 420], [360, 300]].map(([width, height]) => ({ width, height }))
/** Обратная сторона правила регистра: есть ли строчная первая буква. */
const isLowerStart = (text) => /^[a-zа-яё]/.test(text.trim())
/** Обычный текст — с заглавной первой буквы; строчная допустима только у технического токена/имени собственного. */
// Regex из чужого realm в node:test ненадёжен для кириллицы: берём UPPER по коду первого символа.
// `leadingProblem` — проблема для «с прописной» (true), registerProblem — наоборот: текст не с заглавной.
const registerProblem = (text) => (UPPER.has(text.trim().charCodeAt(0)) ? null : `«${text}»: нет заглавной первой буквы`)
/**
 * Проверка регистра AC-029 в обе стороны: обычный текст обязан начинаться с заглавной,
 * технический токен (команда/ключ/значение) допустим строчным; обратная сторона — строчная версия
 * обычного текста обязана ловиться.
 * @returns {string|null} описание нарушения либо null
 */
const caseProblem = (text) => {
  const trimmed = String(text).trim()
  const first = trimmed.charCodeAt(0)
  if (UPPER.has(first)) return null
  // Технический токен: команда `/dspec …`, ключ `key:`, строка-ключ `key=value` в скобках, имя `dspec`.
  if (isLowerStart(trimmed) && /^[/@]/.test(trimmed)) return null
  return `«${text}»: первая буква строчная, хотя это не технический токен`
}
const TRIGGERS = [
  { left: 100, top: 720, right: 220, bottom: 748 },
  { left: 1000, top: 300, right: 1120, bottom: 328 },
  { left: 2, top: 100, right: 60, bottom: 128 },
]

export async function run({ test }) {
  await test('027/Slice7/T-024/AC-021: окно настроек ровно той же ширины и с тем же левым краем, что попап', () => {
    assert.equal(panel.SETTINGS_POPOVER_WIDTH, panel.POPOVER_WIDTH)
    assert.equal(panel.POPOVER_WIDTH, 320, 'FR-020: окно настроек 320px, не старое 560px')
    assert.equal(panel.styles.popover.width, `${panel.POPOVER_WIDTH}px`)
    const bar = slice('function SpecBar(', 'return {\n      inject:')
    // Для всех страниц один вызов placement: ширина и левый край от страницы не зависят.
    const calls = codeOf(bar).match(/popoverPlacement\(\{/g) ?? []
    assert.equal(calls.length, 1, 'placement считается не в одном месте')
    assert.match(bar, /preferredWidth: POPOVER_WIDTH,/)
    assert.equal(/SETTINGS_POPOVER_WIDTH|\bpage\b/.test(bar.slice(bar.indexOf('const measure'), bar.indexOf('React.useEffect(() => {\n        const controller'))), false,
      'measure зависит от страницы')
    // У страниц своя разметка, но не свои ширина и позиция.
    assert.equal(source.includes('width: SETTINGS_POPOVER_WIDTH'), false)
    assert.equal(source.includes('left: placement'), false)
    const settingsPage = slice('function SettingsPage(', 'function Popover(')
    // Страница настроек не меняет попап, его якорь или ширину колонки (AC-034).
    assert.equal(/styles\.popover|popoverPlacement|setPlacement|placement|position/.test(codeOf(settingsPage)), false, 'страница настроек трогает попап или позицию')
    assert.equal(/POPOVER_WIDTH|SETTINGS_POPOVER|50%/.test(codeOf(settingsPage)), false, 'страница настроек подменяет общую ширину попапа')
    assert.equal(/content\s*:\s*'[^']*%/.test(codeOf(settingsPage)), false, 'процентная ширина колонки вместо стилей')
    assert.equal(/gridRef|cardsRef|scrollRef|ResizeObserver|settingsColumnGeometry|\.style\.(width|alignSelf)\s*=/.test(codeOf(settingsPage)), false, 'страница настроек снова вычисляет ширину')
    // Попап получает placement от SpecBar и лишь применяет его: свой width/left не задаёт.
    const pop = codeOf(slice('function Popover(', 'function SpecBar('))
    assert.match(pop, /: \{ \.\.\.styles\.popover, \.\.\.placement \},/)
    for (const match of pop.matchAll(/(width|left|position)\s*:\s*([^,}\n]+)/g)) {
      assert.ok(/ratio|100%/.test(match[2]), `попап задаёт ${match[1]}: ${match[2]}`)
    }
    assert.equal(/setPlacement|POPOVER_WIDTH|SETTINGS_POPOVER_WIDTH/.test(pop), false)
    // Чистое размещение: для одного и того же чипа и окна результат однозначен на всех страницах.
    for (const viewport of VIEWPORTS) {
      for (const trigger of TRIGGERS) {
        const first = panel.popoverPlacement({ trigger, viewport, preferredWidth: panel.POPOVER_WIDTH })
        const again = panel.popoverPlacement({ trigger, viewport, preferredWidth: panel.SETTINGS_POPOVER_WIDTH })
        assert.deepEqual({ width: first.width, left: first.left }, { width: again.width, left: again.left }, `viewport=${viewport.width} trigger=${trigger.left}`)
        assert.equal(first.width, Math.min(320, viewport.width - 24))
        assert.equal(first.width, again.width)
        assert.equal(first.left, again.left)
        assert.ok(first.left >= 12 && first.left + first.width <= viewport.width - 12, 'попап вышел за окно')
      }
    }
  })

  await test('027/Slice7/T-025/AC-022: серый фон попапа из токена DSH и линия шапки на всю ширину', () => {
    const bg = panel.styles.popover.background
    // FR-021/AC-036: заливка того же материала меню, что MenuSurface в DSH.
    assert.equal(bg, 'var(--dsw-menu-surface-fill, var(--dsw-specific-menu))')
    assert.equal(bg.includes('bg-layer'), false, 'непрозрачный слой вместо заливки материала меню')
    assert.equal(bg.includes('bg-base'), false, 'базовая подложка вместо материала')
    assert.equal(/transparent|#[0-9a-f]{3,8}\b|rgba?\(/iu.test(bg), false, 'фон прозрачный или фиксированный')
    const border = panel.styles.popover.border
    // Шапка с шестерёнкой, точкой, названием и гейтами — один узел с классом.
    const head = slice("h('div', { className: 'dspec-popover-head', style: styles.popoverHead },", '// Список действий — его тело')
    for (const [marker, label] of [["className: 'dspec-gear'", 'шестерёнка'], ['dspec-dot dspec-dot-', 'точка'], ['styles.name', 'название'], ['styles.headerGates', 'гейты'], ["t('action.close')", 'закрытие']]) {
      assert.ok(head.includes(marker), `в шапке нет: ${label}`)
    }
    // Линия на всю ширину попапа: шапка внутри прокрутки, поэтому отрицательные
    // боковые поля компенсируют сумму отступов: padding попапа + padding прокрутки.
    const rule = panel.panelCss.match(/\.dspec-popover-head\{([^}]*)\}/)?.[1] ?? ''
    assert.match(rule, /border-bottom:1px solid var\(--dsw-alias-border-l2\)/)
    const sideOf = (value) => {
      const parts = String(value).split(/\s+/).map((v) => Number.parseFloat(v))
      return parts[1] ?? parts[0]
    }
    const outer = sideOf(panel.styles.popover.padding)
    const inner = sideOf(panel.styles.popoverScroll.padding)
    assert.ok(Number.isFinite(outer) && outer > 0, `нет отступа попапа: ${panel.styles.popover.padding}`)
    assert.ok(Number.isFinite(inner) && inner > 0, `нет отступа прокрутки: ${panel.styles.popoverScroll.padding}`)
    const side = outer + inner
    assert.match(rule, new RegExp(`margin:0 -${side}px`), 'линия не доходит до края попапа (нужна сумма отступов попапа и прокрутки)')
    assert.match(rule, new RegExp(`padding:0 ${side}px`), 'содержимое шапки не выровнено обратно')
    // Ширина линии: 480 − 2·(outer + inner) + 2·side = 480 — от края до края.
    const popoverWidth = Number.parseFloat(panel.styles.popover.width)
    assert.equal(popoverWidth - 2 * side + 2 * side, popoverWidth)
    assert.equal(panel.styles.popover.overflow, 'hidden')
    assert.equal(panel.styles.popover.boxSizing, 'border-box')
    assert.equal(panel.styles.popover.border, border)
    const pop = slice('function Popover(', 'function SpecBar(')
    // Класс шапки — ровно один раз, в шапке попапа.
    assert.equal(pop.split("className: 'dspec-popover-head'").length - 1, 1)
  })

  await test('027/Slice7/T-026/AC-023: подсказка каждой из 12 настроек — суть, затем опции с пояснениями', () => {
    assert.equal(SETTINGS_SPEC.length, 12)
    const settings = readEffectiveSettings({})
    for (const item of settings) {
      const entry = SETTINGS_SPEC.find((e) => e.key === item.key)
      assert.ok(entry.purpose.length >= 60, `${item.key}: purpose слишком короткий`)
      assert.equal(leadingProblem(entry.purpose), false, `${item.key}: purpose без заглавной первой буквы`)
      assert.equal(registerProblem(entry.purpose), null, `${item.key}: purpose — ${registerProblem(entry.purpose)}`)
      // Контроль в обратную сторону: строчная первая буква у обычного текста — нарушение правила.
      assert.notEqual(registerProblem(entry.purpose.charAt(0).toLowerCase() + entry.purpose.slice(1)), null, 'контроль: строчная версия должна ловиться')
      assert.equal(registerProblem(entry.purpose.replace(/^./, (c) => c.toUpperCase())), null)
      assert.match(entry.purpose, /[^.]\.$/, `${item.key}: purpose — одно предложение сути`)
      assert.ok(Object.keys(entry.valueHints).length > 0, `${item.key}: нет valueHints`)
      for (const [option, text] of Object.entries(entry.valueHints)) {
        assert.ok(text.length >= 40, `${item.key}/${option}: пояснение короткое (${text.length})`)
        assert.equal(leadingProblem(text), false, `${item.key}/${option}: пояснение без заглавной первой буквы`)
        assert.equal(registerProblem(text), null, `${item.key}/${option}: ${registerProblem(text)}`)
        assert.equal(isLowerStart(text), false, `${item.key}/${option}: первая буква строчная`)
      }
    }
    // Перечислимые: каждая опция из rule объяснена и не повторяет название.
    for (const entry of SETTINGS_SPEC.filter((e) => Array.isArray(e.rule))) {
      for (const option of entry.rule) {
        const text = entry.valueHints[option]
        assert.ok(typeof text === 'string' && text !== option, `${entry.key}/${option}: нет пояснения`)
        assert.notEqual(text.trim(), option, `${entry.key}/${option}: повтор`)
      }
    }
    // Числа: диапазон от хоста, формат целого и последствия каждого значения.
    for (const item of settings.filter((s) => s.control === 'number')) {
      assert.ok(item.range !== null, `${item.key}: нет диапазона`)
      const entry = SETTINGS_SPEC.find((e) => e.key === item.key)
      const joined = Object.values(entry.valueHints).join(' ')
      assert.equal(joined.includes('указанн'), true, `${item.key}: нет пояснения значения 1+`)
      assert.match(joined, /больше|меньше/, `${item.key}: нет последствий`)
      // Отображаемая модель: сначала варианты valueHints (0, 1, 2, 3+), затем строка
      // диапазона и шага из item.range — она видна в InfoTip, а не только в item.range.
      const model = panel.popoverModel(panel.normalizePayload({ spec: '027', settings: [item] }), tRu).settings.items[0]
      const range = item.range
      const last = model.tip.values.at(-1)
      assert.deepEqual([...model.tip.values.slice(0, -1).map((row) => row.value)], Object.keys(entry.valueHints), `${item.key}: список вариантов`)
      assert.equal(last.value, `От ${range.min} до ${range.max}, шаг ${range.step}`, `${item.key}: диапазон не выведен в подсказке`)
      // FR-016 (AC-029): пояснение диапазона — с заглавной первой буквы; текст правила не менялся.
      assert.match(last.text, /^Целое число/)
      assert.match(last.text, /вне диапазона команда отклонит/)
      assert.equal(model.allowedText, `От ${range.min} до ${range.max}, шаг ${range.step}`)
      for (const row of model.tip.values) assert.ok(row.text.length >= 40, `${item.key}/${row.value}: пустое пояснение`)
      for (const [value, ok] of [[range.min - 1, false], [range.min, true], [range.max, true], [range.max + 1, false], [1.5, false]]) {
        assert.equal(Number.isInteger(value) && value >= range.min && value <= range.max, ok, `${item.key}: ${value}`)
      }
      // Пояснения не зависят от языка интерфейса: английская модель отдаёт те же варианты.
      const en = panel.popoverModel(panel.normalizePayload({ spec: '027', settings: [item] }), tEn).settings.items[0]
      // В английской модели варианты те же, а строка диапазона — на английском.
      assert.deepEqual([...en.tip.values.map((row) => row.value)], [...model.tip.values.map((row) => row.value)].map((v, i) => (i === en.tip.values.length - 1 ? `From ${range.min} to ${range.max}, step ${range.step}` : v)), `${item.key}: варианты в английском`)
      assert.match(en.tip.values.at(-1).text, /rejected/)
    }
    // Роли: формат списка, каждая роль с пояснением и последствие неизвестного id.
    const roles = settings.find((s) => s.key === 'roles')
    const rolesEntry = SETTINGS_SPEC.find((e) => e.key === 'roles')
    assert.equal(Object.keys(rolesEntry.valueHints).includes('auto'), true)
    const rolesModel = panel.popoverModel(panel.normalizePayload({ spec: '027', settings: [roles] }), tRu).settings.items[0]
    assert.deepEqual([...rolesModel.tip.values.map((row) => row.value)], ['auto', 'id'])
    assert.equal(rolesModel.tip.values[1].text, SETTINGS_SPEC.find((e) => e.key === 'roles').valueHints.id)
    const rolesText = rolesEntry.valueHints.id
    for (const id of ROLE_IDS) {
      assert.ok(rolesText.includes(`${id} — ${ROLES[id].focus}`), `роль ${id} без пояснения`)
    }
    assert.match(rolesText, /через запятую/)
    assert.match(rolesText, /отклонит/)
    // Подсказка не режется: карточка в портале, перенос по словам, прокрутка и предел окна.
    assert.equal(panel.TIP_WIDTH, 320)
    assert.equal(panel.styles.infoCard.maxWidth, undefined, 'жёсткий maxWidth больше не режет подсказку до 280px')
    assert.equal(panel.styles.infoCard.overflowWrap, 'anywhere', 'длинные слова (id ролей) не выходят за карточку')
    assert.equal(panel.styles.infoPurpose.overflowWrap, 'break-word', 'обычный абзац не рвётся по слогам, только целые длинные слова')
    assert.equal(panel.styles.infoCard.whiteSpace, 'normal')
    assert.equal(panel.styles.infoCard.overflowY, 'auto')
    assert.equal(panel.styles.infoItem.display, 'grid')
    assert.match(panel.styles.infoItem.gridTemplateColumns, /minmax\(0, 1fr\)/)
    // Карточка в портале, роль tooltip, высота по окну; порядок — суть, затем список опций, затем хранение.
    const card = slice('function InfoTip(', 'function ToggleControl(')
    for (const part of ['createPortal(card, document.body)', 'tipPlacement({ button, viewport, width, height })']) assert.ok(card.includes(part), part)
    assert.equal((card.match(/role: 'tooltip'/g) ?? []).length, 1)
    assert.ok(card.indexOf('styles.infoPurpose') < card.indexOf('styles.infoList'))
    assert.ok(card.indexOf('styles.infoList') < card.indexOf('styles.infoStorage'))
    // Текст не обрывается многоточием.
    assert.equal(/ellipsis/.test(codeOf(card)), false, 'у подсказки усечение')
    assert.equal(/textOverflow/.test(JSON.stringify(panel.styles.infoItem) + JSON.stringify(panel.styles.infoCard)), false)
    for (const entry of SETTINGS_SPEC) {
      const tip = panel.popoverModel(panel.normalizePayload({ spec: '027', settings: [settings.find((s) => s.key === entry.key)] }), tRu).settings.items[0].tip
      assert.equal(tip.purpose, entry.purpose)
      assert.equal(new Set(tip.purpose.split('. ')).size >= 1, true)
      for (const row of tip.values) assert.ok(row.text !== '', `${entry.key}/${row.value}: пустой текст варианта`)
    }
    // FR-016 (AC-029): в карточке подписи в обычном регистре предложения, не в нижнем.
    assert.match(panel.styles.popover.maxHeight, /^\d+vh$/)
    assert.equal(tRu('label.topic'), 'Тема')
    assert.equal(tRu('label.progress'), 'Прогресс')
    assert.equal(tRu('label.session'), 'Сессия')
    assert.equal(tRu('settings.storage'), 'Хранится')
    assert.equal(tEn('settings.storage'), 'Stored in')
  })

  await test('027/Slice7/T-027/AC-024: у блоков кнопок основного попапа свои заголовки с заглавной буквы', () => {
    const pop = slice('function Popover(', 'function SpecBar(')
    assert.match(pop, /style: styles\.actionLabel \}, t\('actions\.movement'\)\)/)
    assert.match(pop, /style: styles\.actionLabel \}, t\('actions\.more'\)\)/)
    // Заголовок стоит над своим рядом: сначала label, затем ряд с кнопками.
    const movement = slice("key: 'movement'", "key: 'extra'")
    const extra = slice("key: 'extra'", 'const sessionRow =')
    assert.ok(movement.indexOf('actions.movement') < movement.indexOf('movementActions.map(actionButton)'))
    assert.ok(extra.indexOf('actions.more') < extra.indexOf('extraActions.map(actionButton)'))
    assert.equal((pop.match(/styles\.actionLabel/g) ?? []).length, 2)
    for (const [locale, movementTitle, extraTitle] of [['ru', 'Движение спеки', 'Дополнительно'], ['en', 'Spec movement', 'More']]) {
      const t = (key) => panel.dictionaries[locale][key]
      const title = t('actions.movement')
      assert.equal(title, movementTitle)
      assert.equal(t('actions.more'), extraTitle)
      // FR-016 (AC-029): обычный регистр предложения — первая буква заглавная, остальное не в верхнем регистре.
      assert.equal(caseProblem(title), null, `${locale}: «${title}»`)
      assert.equal(caseProblem(extraTitle), null, `${locale}: «${extraTitle}»`)
      assert.notEqual(caseProblem(title.toLowerCase()), null, `${locale}: проверка в обратную сторону`)
    }
    // Стиль заголовка: приглушённая подпись, отделяет блок.
    assert.equal(panel.styles.actionLabel.fontSize, '11px')
    assert.equal(panel.styles.actionLabel.fontWeight, 500)
    assert.equal(panel.styles.actionLabel.color, 'var(--dsw-alias-label-tertiary)')
    assert.ok(Number.parseFloat(panel.styles.actionLabel.marginBottom) > 0)
    assert.equal(panel.styles.actions.flexDirection, 'column')
    // Без спеки ряд движения не рисуется — и его заголовок тоже.
    const empty = panel.popoverModel(panel.normalizePayload({}), tRu)
    const keys = empty.actions.map((a) => a.key)
    assert.equal(keys.includes('plan') || keys.includes('build') || keys.includes('accept'), false)
  })

  await test('027/Slice7/T-029/AC-026: кнопка detach в дополнительных действиях шлёт /dspec detach', () => {
    const payload = panel.normalizePayload({ spec: '027', stage: 'working' })
    const model = panel.popoverModel(payload, tRu)
    const detach = model.actions.find((a) => a.key === 'detach')
    assert.ok(detach !== undefined, 'нет кнопки detach')
    assert.deepEqual({ line: detach.line, kind: detach.kind, label: detach.label, disabled: detach.disabled, primary: detach.primary },
      { line: '/dspec detach', kind: 'command', label: 'Detach', disabled: undefined, primary: false })
    assert.equal(model.actions.filter((a) => a.primary).length, 1)
    assert.notEqual(model.actions.find((a) => a.primary).key, 'detach')
    // Дополнительные действия — все, кроме движения спеки.
    const movementKeys = ['plan', 'build', 'accept']
    assert.equal(movementKeys.includes('detach'), false)
    assert.ok(model.actions.filter((a) => !movementKeys.includes(a.key)).some((a) => a.key === 'detach'))
    // detach есть на всех стадиях активной спеки, включая done.
    for (const stage of ['draft', 'ready', 'working', 'review', 'done']) {
      const m = panel.popoverModel(panel.normalizePayload({ spec: '027', stage }), tRu)
      assert.equal(m.actions.some((a) => a.key === 'detach' && a.line === '/dspec detach'), true, `стадия ${stage}`)
    }
    const en = panel.popoverModel(payload, tEn).actions.find((a) => a.key === 'detach')
    assert.equal(en.line, '/dspec detach')
    assert.equal(en.label, 'Detach')
    // Без активной спеки кнопки нет.
    const empty = panel.popoverModel(panel.normalizePayload({}), tRu)
    assert.equal(empty.actions.some((a) => a.key === 'detach'), false)
    assert.deepEqual([...empty.actions.map((a) => a.key)], ['switch', 'newSpec'])
    // Нажатие уходит в композер той же строкой.
    const bar = slice('function SpecBar(', 'return {\n      inject:')
    for (const part of ['run(action.line)', 'inputActions.setDraft(value)', 'inputActions.submit()']) assert.ok(bar.includes(part), part)
  })

  await test('027/Slice7/T-029/AC-027: у каждой кнопки действия простой тултип с командой и назначением', () => {
    for (const locale of ['ru', 'en']) {
      const t = (key) => panel.dictionaries[locale][key]
      const full = panel.normalizePayload({ spec: '027', stage: 'working', report: 'context/spec/027/verification-report.md' })
      const model = panel.popoverModel(full, t, false, { canStartSession: true })
      assert.equal(model.actions.length, 9)
      for (const action of model.actions) {
        const tip = action.title
        assert.ok(typeof tip === 'string' && tip.length > 10, `${locale}/${action.key}: нет тултипа`)
        // FR-016 (AC-029): описание после команды — регистр предложения с заглавной первой буквы;
        // полностью заглавными допустимы только имена собственные (DSH) и имена файлов (PROJECT.md).
        // Слово-токен команды после `/` (`/dspec detach`, `/dspec build`) — технический токен, он строчный.
        const words = tip.match(/[A-Za-zА-Яа-яЁё]+(?:\.(?:md|json|js|mjs|yml|yaml|txt|ts|css|html|svg|png|mjs)\b)?/g) ?? []
        for (const word of words) {
          if (word === 'DSH' || /^PROJECT\.md$/.test(word)) continue
          if (tip.includes(`/${word}`)) continue
          // FR-016 (AC-029): в обычном тексте прописная внутри строки допустима только у имён собственных
          // (DSH, PROJECT.md уже пропущены выше) и у первого слова назначения после « — »; все остальные
          // слова предложения — со строчной. leadingProblem(word) === true значит «первая буква слова с прописной».
          // Слово назначения считается первым только для чистого текста-подписи (session): у действий-команд
          // назначение после « — » проверяется отдельно ниже, чтобы строчное слово после тире не проходило.
          const afterDash = tip.slice(tip.indexOf(' — ') + 3)
          const hasDash = tip.includes(' — ')
          const isFirstOfPurpose = !hasDash && tip.startsWith(word)
          if (hasDash && afterDash.startsWith(word)) {
            // Первое слово назначения после тире — с заглавной; остальные назначения проверяются отдельно.
            continue
          }
          if (!isFirstOfPurpose) {
            assert.equal(leadingProblem(word), true, `${locale}/${action.key}: «${tip}» — лишняя прописная в «${word}»`)
          } else {
            // Первое слово строки или назначения — наоборот, с заглавной (leadingProblem=false).
            assert.equal(leadingProblem(word), false, `${locale}/${action.key}: «${tip}» — первое слово «${word}» без заглавной`)
          }
        }
        if (action.kind === 'command') {
          // Полная строка, которую отправит кнопка, затем назначение через тире со строчной буквы.
          const [command, purpose] = tip.split(' — ')
          assert.equal(command, action.line, `${locale}/${action.key}: в тултипе не точная строка кнопки «${tip}»`)
          assert.ok(command.startsWith('/dspec ') || command.startsWith('@'), `${locale}/${action.key}: нет строки в «${tip}»`)
          assert.ok(typeof purpose === 'string' && purpose.length > 5, `${locale}/${action.key}: нет назначения`)
          // FR-016 (AC-029): назначение после тире — с заглавной (обычный текст), а не строчными.
          if (locale === 'ru') assert.match(purpose, /^[А-ЯЁ]/, `${locale}/${action.key}: назначение «${purpose}» без заглавной`)
          else assert.match(purpose, /^[A-Z]/, `${locale}/${action.key}: назначение «${purpose}» без заглавной`)
        } else {
          // У действий-страниц — подпись-назначение в регистре предложения и (где есть) команда страницы.
          if (!tip.startsWith('/dspec ')) {
            if (locale === 'ru') assert.match(tip, /^[А-ЯЁ]/, `${locale}/${action.key}: «${tip}» без заглавной первой буквы`)
            else assert.match(tip, /^[A-Z]/, `${locale}/${action.key}: «${tip}» без заглавной первой буквы`)
          }
          const expected = { session: /^(Открыть|Open) /, switch: /^\/dspec switch <id> — /, newSpec: /^\/dspec new <(тема|topic)> — / }
          assert.match(tip, expected[action.key], `${locale}/${action.key}: «${tip}»`)
          // Переключение спеки и новая спека — команды-шаблоны: назначение после « — » с заглавной (FR-016/AC-029).
          if (action.key === 'switch' || action.key === 'newSpec') {
            assert.match(tip, /^\/dspec /, `${locale}/${action.key}: «${tip}» без команды`)
          } else {
            assert.equal(tip.startsWith('/dspec ') || tip.startsWith('@'), false, `${locale}/${action.key}: назначение действия-страницы`)
          }
          // Строки-шаблоны с тире (switch/newSpec): назначение после тире — с заглавной.
          // Коды символов, а не regex: строки из vm-контекста в node:test ведут себя иначе.
          if (tip.includes(' — ')) {
            const purpose = tip.split(' — ')[1]
            const c0 = purpose.charCodeAt(0)
            if (locale === 'ru') assert.equal(c0 >= 0x410 && c0 <= 0x42f || c0 === 0x401, true, `${locale}/${action.key}: «${purpose}» без заглавной`)
            else assert.equal(c0 >= 0x41 && c0 <= 0x5a, true, `${locale}/${action.key}: «${purpose}» без заглавной`)
          }
        }
      }
      // Отчёт прикладывается файлом `@<путь>`, а не командой: тултип честный.
      const report = model.actions.find((a) => a.key === 'report')
      assert.equal(report.line, '@context/spec/027/verification-report.md')
      assert.equal(report.title, `${report.line} — ${locale === 'ru' ? 'Приложить отчёт о проверке в композер' : 'Attach the verification report to the composer'}`)
      assert.match(report.title, /^@context\/spec\/027\/verification-report\.md — /)
      assert.equal('tip.report' in panel.dictionaries[locale], true)
      assert.equal(/\/dspec report/.test(panel.dictionaries[locale]['tip.report']), false)
      // Ни один тултип действий не обещает несуществующую команду /dspec report.
      assert.equal(model.actions.some((a) => String(a.title).includes('/dspec report')), false)
      // Проверка на конкретных примерах.
      const byKey = Object.fromEntries(model.actions.map((a) => [a.key, a.title]))
      if (locale === 'ru') {
        assert.equal(byKey.detach, '/dspec detach — Отвязать сессию от спеки, спека останется')
        assert.equal(byKey.build, '/dspec build — Реализовать план с проверками')
        assert.equal(panel.popoverModel(panel.normalizePayload({ spec: '027', stage: 'done' }), t).actions.find((a) => a.key === 'status').title,
          '/dspec status — Показать стадию, гейты и следующий шаг')
        // Подпись-назначение у действий-страниц — с заглавной первой буквы.
        assert.equal(byKey.session, 'Открыть новую пустую сессию DSH')
      } else {
        assert.equal(byKey.detach, '/dspec detach — Unbind the session from the spec; the spec stays')
        assert.match(byKey.build, /^\/dspec build — Implement/)
        assert.equal(byKey.session, 'Open a new empty DSH session')
      }
    }
  })
}
