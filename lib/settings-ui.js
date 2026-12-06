/**
 * Текстовая половина настроек: таблица для `/dspec settings`, меню подкоманд,
 * мастер «ключ → значение» и подсказка без диалога.
 *
 * Отдельный модуль, как `status-ui.js` у стадий: `settings.js` держит данные и
 * валидацию (`SETTINGS_SPEC`, `parseSettingsArg`), а текст интерфейса — здесь.
 * Пишет настройки одно место — команда (`commands/settings.js`); этот модуль
 * только собирает строки и варианты из уже проверенного значения.
 */

import { ROLES, ROLE_IDS } from './opinions.js'
import { readEffectiveSettings, scopeLabel } from './settings-scope.js'
import { parseSettingsArg, SETTINGS_SPEC, settingsOptions, settingsValue } from './settings.js'

/** Значение по умолчанию и варианты ключа `roles`: сам список id задаётся вручную. */
const ROLES_AUTO = 'auto'

/** Варианты значения ключа для строки таблицы: значение в типе слоя. */
function tableValue(entry) {
  // Число — числом, перечислимое — строкой: тип берётся у слоя, как в конфиге.
  return entry.raw === undefined || entry.raw === null ? entry.value : entry.raw
}

/** Строки таблицы по конфигу: значение как есть и подсказка из описания ключа. */
function configRows(config) {
  const source = config !== null && typeof config === 'object' ? config : {}
  return SETTINGS_SPEC.map((entry) => {
    const value = settingsValue(source, entry.key)
    return { key: entry.key, value, raw: value, hint: entry.hint, scope: 'default' }
  })
}

/** Варианты значения с пометкой «(текущее)»: общая часть таблицы и мастера. */
function variantLabels(values, current) {
  return values.map((value) => ({
    label: value === current ? `${value} (текущее)` : value,
    description: value === current ? 'Оставить как есть' : `Сделать ${value}`,
  }))
}

/**
 * Таблица действующих настроек: настройка | сейчас | [область] | варианты | что меняет.
 * `rows` — конфиг или результат `readEffectiveSettings`; без области — прежний
 * вид таблицы с четырьмя колонками (значение в типе конфига).
 */
export function settingsTable(rows, { scope = false } = {}) {
  const entries = Array.isArray(rows) && rows.every((entry) => entry !== null && typeof entry === 'object' && 'scope' in entry)
    ? rows
    : configRows(rows)
  const body = entries.map((entry) => {
    const variants = settingsOptions(entry.key).join(' · ')
    const value = tableValue(entry)
    if (!scope) return `| ${entry.key} | ${value} | ${variants} | ${entry.hint ?? ''} |`
    return `| ${entry.key} | ${value} | ${variants} | ${entry.hint ?? ''} | ${scopeLabel(entry.scope)} |`
  })
  const head = scope
    ? '| Настройка | Сейчас | Варианты | Что меняет | Область |'
    : '| Настройка | Сейчас | Варианты | Что меняет |'
  const rule = scope ? '|---|---|---|---|---|' : '|---|---|---|---|'
  return [head, rule, ...body].join('\n')
}

/**
 * Таблица для текста команды: действующие значения и их область. `hint` берётся
 * из описания ключа. `common` — `.dspec/config.json`, уже собранный с дефолтами.
 */
export function settingsTableFor({ defaults = {}, common = {}, specState = {}, scope = true } = {}) {
  const rows = readEffectiveSettings({ defaults, common, specState }).map((entry) => ({
    ...entry,
    hint: SETTINGS_SPEC.find((item) => item.key === entry.key)?.hint ?? '',
  }))
  return settingsTable(rows, { scope })
}

/** Короткое меню подкоманд: на неизвестный аргумент и в текстовом фолбэке. */
export function settingsMenu() {
  return [
    'Настройки: /dspec settings — таблица и вопрос об изменении;',
    '  /dspec settings show — только таблица;',
    '  /dspec settings edit — выбрать настройку и значение;',
    '  /dspec settings <ключ>=<значение> — общее значение;',
    '  /dspec settings spec <ключ>=<значение> — только активной спеке;',
    '  /dspec settings spec reset <ключ> — вернуть значение по умолчанию.',
  ].join('\n')
}

/** Варианты первого шага мастера: ключи + «ничего не менять». */
export function wizardKeyOptions(config) {
  return [
    ...SETTINGS_SPEC.map((entry) => ({
      label: entry.key,
      description: `${entry.title}: сейчас ${settingsValue(config, entry.key)}`,
    })),
    { label: 'ничего не менять', description: 'Выйти без правок' },
  ]
}

/** Варианты второго шага: значения выбранного ключа, текущее помечено. */
export function wizardValueOptions(config, key) {
  const entry = SETTINGS_SPEC.find((item) => item.key === key)
  if (entry === undefined) return []
  const current = String(settingsValue(config, key))
  if (Array.isArray(entry.rule)) return variantLabels(entry.rule, current)
  // `roles`: auto и каждую роль словаря — набор можно собрать в поле ответа.
  if (entry.rule === 'list') {
    const values = ROLES_AUTO === current ? [ROLES_AUTO] : [current, ROLES_AUTO]
    return [
      ...variantLabels(values, current),
      ...ROLE_IDS.filter((id) => !values.includes(id)).map((id) => ({
        label: id,
        description: ROLES[id].title,
      })),
      { label: 'другой список', description: 'Введите id через запятую в поле ответа' },
    ]
  }
  return [
    { label: `${current} (текущее)`, description: 'Уже стоит' },
    { label: 'другое число', description: 'Введите число в поле ответа' },
  ]
}

/** Применить ответ мастера к одному ключу: `{ patch, key, before, after }` или `{ error }`. */
export function applyAnswer(config, key, value) {
  const parsed = parseSettingsArg(`${key}=${String(value).replace(/ \(текущее\)$/, '')}`)
  if (parsed.error !== undefined) return { error: parsed.error }
  const before = String(settingsValue(config, key))
  return { key, before, after: parsed.value, patch: parsed.patch }
}

/** Текстовая подсказка, когда диалог недоступен. */
export function settingsHint() {
  return 'Диалог недоступен — задайте настройку напрямую: /dspec settings review=blocking'
}
