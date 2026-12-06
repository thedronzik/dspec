/**
 * Настройки dspec: описание ключей, разбор `key=value`, таблица и мастер.
 *
 * Здесь только данные и чистые функции — команда в `index.js` их вызывает.
 * Допустимость значений проверяется в одном месте (`parseSettingsArg`), чтобы
 * `settings review=blocking`, мастер и валидация ответов не расходились.
 *
 * Ключи обсуждения (спека 017): `opinions` — `off|on|auto`, `roles` — правило
 * `list`: `auto` или id ролей через запятую; словарь и проверка — в `opinions.js`.
 *
 * Область действия (спека 018, FR-002): собственное значение спеки живёт в её
 * `state.json` (поле `settings`), общее — в `.dspec/config.json`. Приоритет:
 * спека → `.dspec/config.json` → дефолт плагина. Пишет значение команда, поэтому
 * валидация одна — `parseSettingsArg`; поп ап только отправляет команду.
 */

import { OPINION_MODES, ROLES, ROLE_IDS, unknownRoles } from './opinions.js'
import { patchForKey, readEffectiveSettings, scopeLabel } from './settings-scope.js'

/** Допустимые значения и правило проверки для каждого ключа. */
export const SETTINGS_SPEC = [
  {
    key: 'evidence',
    rule: ['required', 'off'],
    title: 'Доказательства',
    hint: 'Обязателен ли вывод для PASS: required — без доказательства нельзя, off — можно.',
  },
  {
    key: 'review',
    rule: ['off', 'advisory', 'blocking'],
    title: 'Слепое ревью',
    hint: 'off — не запускать, advisory — записать вердикт, blocking — остановить при FAIL.',
  },
  {
    key: 'reviewMinSlices',
    rule: 'int0',
    title: 'Порог ревью',
    hint: 'С какого числа слайсов включать слепое ревью; 0 — всегда.',
  },
  {
    key: 'batching',
    rule: ['slice', 'all'],
    title: 'Батчинг',
    hint: 'slice — субагент на слайс, all — все открытые слайсы одним; до 3 слайсов всё равно all.',
  },
  {
    key: 'slicesPerRun',
    rule: 'int0',
    title: 'Слайсов за запуск',
    hint: 'Сколько слайсов делать за один запуск; 0 — все открытые.',
  },
  {
    key: 'regressionSlice',
    rule: ['true', 'false'],
    title: 'Регресс',
    hint: 'true — на verify прогонять проверки ранее закрытых AC, а не только новых.',
  },
  {
    key: 'projectMaxLines',
    rule: 'int1',
    title: 'PROJECT.md: строк',
    hint: 'Предел строк PROJECT.md; сверх — предупреждение и предложение refresh.',
  },
  {
    key: 'projectMaxBytes',
    rule: 'int1',
    title: 'PROJECT.md: байт',
    hint: 'Предел байт PROJECT.md; сверх — предупреждение и предложение refresh.',
  },
  {
    key: 'orchestrator.reasoningEffort',
    rule: ['high', 'low', 'off'],
    title: 'Effort оркестратора',
    hint: 'Уровень рассуждений оркестратора: high — текущий, low/off — дешевле и слабее.',
  },
  {
    key: 'opinions',
    rule: OPINION_MODES,
    title: 'Обсуждение',
    hint: 'Мнения специалистов на plan: off — не подключать, on — всегда, auto — при открытых вопросах.',
  },
  {
    key: 'roles',
    rule: 'list',
    title: 'Роли обсуждения',
    hint: `auto — модель выбирает 2–4 роли; или id через запятую (допустимые: ${ROLE_IDS.join(', ')}).`,
  },
]

/** Значение по умолчанию и варианты ключа `roles`: сам список id задаётся вручную. */
const ROLES_AUTO = 'auto'
/** Подсказка в таблице: список id длинный, поэтому в ячейке он не перечисляется. */
const ROLES_HINT = `набор id через запятую (${ROLE_IDS.length} шт.)`

/** Ключ → правило; по нему валидируется значение. */
export const SETTINGS_KEYS = Object.fromEntries(SETTINGS_SPEC.map((entry) => [entry.key, entry.rule]))

/** Значение по умолчанию для ключа — из текущего конфига. */
export function settingsValue(config, key) {
  if (key === 'orchestrator.reasoningEffort') return config?.orchestrator?.reasoningEffort
  // `opinions` и `roles` — режим и роли обсуждения (спека 017); не заданы — умолчания.
  if (key === 'opinions') return config?.opinions ?? 'off'
  if (key === 'roles') {
    const value = config?.roles
    if (Array.isArray(value)) return value.join(',')
    return value === undefined || value === null || value === '' ? ROLES_AUTO : value
  }
  return config?.[key]
}

/**
 * Сохранённое значение ключа из конфига в том виде, в каком его пишет команда:
 * `true/false` — строкой, как в словаре перечислимых ключей (спека 018).
 */
function pickValue(picked, key) {
  if (picked === undefined) return undefined
  return key === 'regressionSlice' && typeof picked === 'boolean' ? String(picked) : picked
}

/**
 * Патч значения в форме, которую понимает конфиг: `regressionSlice` пишется
 * логическим, `orchestrator.reasoningEffort` — вложенным объектом (FR-002).
 */
function patchFor(key, value, rule) {
  const patch = {}
  if (key === 'orchestrator.reasoningEffort') patch.orchestrator = { reasoningEffort: value }
  else if (key === 'regressionSlice') patch.regressionSlice = value === 'true' || value === true
  else if (rule === 'list') patch.roles = value
  else if (Array.isArray(rule)) patch[key] = String(value)
  else patch[key] = Number(value)
  return patch
}

/** Все допустимые значения ключа как строки (для таблицы и мастера). */
export function settingsOptions(key) {
  const rule = SETTINGS_KEYS[key]
  if (Array.isArray(rule)) return rule
  if (rule === 'list') return [ROLES_AUTO, ROLES_HINT]
  return rule === 'int1' ? ['число ≥ 1'] : ['число ≥ 0']
}

/** Тип элемента управления попапа: переключатель для перечислимых, поле с шагом. */
export function settingsKinds(key) {
  const rule = SETTINGS_KEYS[key]
  if (Array.isArray(rule)) return { control: 'toggle', step: 0 }
  if (rule === 'list') return { control: 'text', step: 0 }
  return { control: 'number', step: 1 }
}

/** Список id ключа `roles`: без повторов, в порядке ввода, строчными. */
function normalizeRoleList(raw) {
  const seen = new Set()
  for (const item of String(raw).split(',')) {
    const id = item.trim().toLowerCase()
    if (id !== '') seen.add(id)
  }
  return [...seen]
}

/** Слова области: «значение спеки» и «значение для всех спек». */
const SPEC_WORDS = ['spec', 'спека']
/** Слово области «сохранить как общее» перед `key=value`: `default review=off`. */
const DEFAULT_WORDS = ['default', 'common', 'global', 'общее', 'общий']
/** Слово сброса собственного значения спеки: `reset <key>`. */
const RESET_WORDS = ['reset', 'сброс']

/** Общая часть проверки значения ключа (спека 016: одно место валидации). */
function settingsProblem(key, value) {
  const rule = SETTINGS_KEYS[key]
  if (Array.isArray(rule)) {
    if (!rule.includes(value)) return `значение ${key} должно быть одно из: ${rule.join(', ')}`
    return undefined
  }
  if (rule === 'list') {
    // AC-007: неизвестный идентификатор отклоняется, допустимые роли перечислены.
    const unknown = value === ROLES_AUTO ? [] : unknownRoles(value)
    if (unknown.length === 0) return undefined
    const titles = ROLE_IDS.map((id) => `${id} (${ROLES[id].title})`).join(', ')
    return `неизвестная роль: ${unknown.join(', ')}. Допустимые: ${titles}; или ${ROLES_AUTO}`
  }
  const number = Number(value)
  if (!Number.isInteger(number)) return `${key} должно быть целым числом`
  if (rule === 'int0' && number < 0) return `${key} должно быть >= 0`
  if (rule === 'int1' && number < 1) return `${key} должно быть >= 1`
  return undefined
}

/**
 * Проверить значение ключа тем же правилом, что и `key=value`: `{ ok, error }`.
 * Нужна сбросу настройки (удалить поле и увидеть умолчание) и мастеру.
 */
export function settingsCheck(key, value) {
  if (!Object.hasOwn(SETTINGS_KEYS, key)) {
    return { ok: false, error: `неизвестный ключ: ${key}. Допустимые: ${Object.keys(SETTINGS_KEYS).join(', ')}` }
  }
  // Значение — строчными: `off`/`on`/`auto` и идентификаторы ролей такие по словарю.
  const error = settingsProblem(key, String(value ?? '').trim().toLowerCase())
  return error === undefined ? { ok: true } : { ok: false, error }
}

/** Общая часть записи значения: `key=value` без слова области и знака `=`. */
function parseValue(input) {
  const idx = input.indexOf('=')
  if (idx === -1) return { error: `неизвестная подкоманда: ${input}`, modes: ['show', 'edit', 'key=value'] }
  const key = input.slice(0, idx).trim()
  // Значение — строчными: `off`/`on`/`auto` и идентификаторы ролей такие по словарю.
  const raw = input.slice(idx + 1).trim().toLowerCase()
  if (!Object.hasOwn(SETTINGS_KEYS, key)) {
    return { error: `неизвестный ключ: ${key}. Допустимые: ${Object.keys(SETTINGS_KEYS).join(', ')}` }
  }
  return { key, raw, problem: settingsProblem(key, raw) }
}

/** Патч ключа `roles`: тот же вид, в каком список читается — через запятую. */
function settingsPatch(key, raw) {
  const patch = patchForKey(key, raw)
  if (SETTINGS_KEYS[key] === 'list') patch.roles = raw === ROLES_AUTO ? ROLES_AUTO : normalizeRoleList(raw).join(',')
  return patch
}

/** Разбор `reset <ключ>`: сброс собственного значения спеки.
 * Пустой ключ — таблица с подсказкой, что сбрасывать (FR-004, AC-008). */
function parseReset(head, tail) {
  const key = tail.join(' ').trim()
  if (key === '') return { mode: 'reset', key: '', label: head }
  if (!Object.hasOwn(SETTINGS_KEYS, key)) {
    return { error: `неизвестный ключ: ${key}. Допустимые: ${Object.keys(SETTINGS_KEYS).join(', ')}` }
  }
  return { mode: 'reset', key, label: head }
}

/**
 * Разобрать аргумент /dspec settings.
 * Чистая функция: `{ mode: 'show' }` | `{ mode: 'edit' }` | `{ mode: 'set', … }` |
 * `{ mode: 'reset', key, label }` | `{ error }`. Форма `spec <key>=<value>` —
 * значение активной спеки, `default <key>=<value>` — общее, `key=value` — общее
 * (прежняя форма команды); значение проверяется одинаково во всех формах.
 */
export function parseSettingsArg(text, { scope = 'common' } = {}) {
  const input = String(text ?? '').trim()
  if (input === '') return { mode: 'show' }
  const lowered = input.toLowerCase()
  if (['edit', 'change', 'изменить', 'e'].includes(lowered)) return { mode: 'edit' }
  if (['show', 'list'].includes(lowered)) return { mode: 'show' }
  // Первое слово может задать область: `spec`/`спека` — спека, `default` — общее.
  const words = input.split(/\s+/u)
  const head = words.length > 1 ? words[0].toLowerCase() : ''
  if (RESET_WORDS.includes(head)) return parseReset(head, words.slice(1))
  if (head !== '' && (SPEC_WORDS.includes(head) || DEFAULT_WORDS.includes(head))) {
    const rest = words.slice(1).join(' ')
    if (SPEC_WORDS.includes(head) && RESET_WORDS.includes(words[1].toLowerCase())) {
      return parseReset(words[1].toLowerCase(), words.slice(2))
    }
    const parsed = parseSettingsArg(rest, { scope: SPEC_WORDS.includes(head) ? 'spec' : 'common' })
    if (parsed.error !== undefined) return parsed
    return { ...parsed, label: head }
  }
  const value = parseValue(input)
  if (value.error !== undefined) return { ...value }
  if (value.problem !== undefined) return { error: value.problem }
  const patch = settingsPatch(value.key, value.raw)
  const shown = value.key === 'orchestrator.reasoningEffort' ? value.raw : String(patch[value.key])
  return { mode: 'set', key: value.key, value: shown, patch, scope }
}

/**
 * Действующие настройки спеки и области: расчёт и подписи — `settings-scope.js`.
 */
/** Действующие настройки (спека → конфиг → дефолт) и подписи области — в `settings-scope.js`. */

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
/** Записать действующее значение `key` в собственные настройки спеки. */
export function withSpecSetting(specState, key, value) {
  const own = specState?.settings !== null && typeof specState?.settings === 'object' ? specState.settings : {}
  return { ...specState, settings: { ...own, ...patchForKey(key, value) } }
}

/** Убрать собственное значение ключа у спеки: действует общее или дефолт. */
export function withoutSpecSetting(specState, key) {
  const own = specState?.settings !== null && typeof specState?.settings === 'object' ? { ...specState.settings } : {}
  // `orchestrator.reasoningEffort` живёт вложенным объектом — снимается целиком.
  delete own[key.startsWith('orchestrator.') ? 'orchestrator' : key]
  return { ...specState, settings: own }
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
