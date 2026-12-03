/**
 * Настройки dspec: описание ключей, разбор `key=value`, таблица и мастер.
 *
 * Здесь только данные и чистые функции — команда в `index.js` их вызывает.
 * Допустимость значений проверяется в одном месте (`parseSettingsArg`), чтобы
 * `settings review=blocking`, мастер и валидация ответов не расходились.
 */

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
]

/** Ключ → правило; по нему валидируется значение. */
export const SETTINGS_KEYS = Object.fromEntries(SETTINGS_SPEC.map((entry) => [entry.key, entry.rule]))

/** Значение по умолчанию для ключа — из текущего конфига. */
export function settingsValue(config, key) {
  if (key === 'orchestrator.reasoningEffort') return config?.orchestrator?.reasoningEffort
  return config?.[key]
}

/** Все допустимые значения ключа как строки (для таблицы и мастера). */
export function settingsOptions(key) {
  const rule = SETTINGS_KEYS[key]
  if (Array.isArray(rule)) return rule
  return rule === 'int1' ? ['число ≥ 1'] : ['число ≥ 0']
}

/**
 * Разобрать аргумент /dspec settings.
 * Чистая функция: `{ mode: 'show' }` | `{ mode: 'edit' }` | `{ mode: 'set', … }` | `{ error }`.
 */
export function parseSettingsArg(text) {
  const input = String(text ?? '').trim()
  if (input === '') return { mode: 'show' }
  const lowered = input.toLowerCase()
  if (['edit', 'change', 'изменить', 'e'].includes(lowered)) return { mode: 'edit' }
  if (['show', 'list'].includes(lowered)) return { mode: 'show' }
  const idx = input.indexOf('=')
  if (idx === -1) return { error: `неизвестная подкоманда: ${input}`, modes: ['show', 'edit', 'key=value'] }
  const key = input.slice(0, idx).trim()
  const raw = input.slice(idx + 1).trim()
  const value = raw.toLowerCase()
  if (!Object.hasOwn(SETTINGS_KEYS, key)) {
    return { error: `неизвестный ключ: ${key}. Допустимые: ${Object.keys(SETTINGS_KEYS).join(', ')}` }
  }
  const rule = SETTINGS_KEYS[key]
  if (Array.isArray(rule)) {
    if (!rule.includes(value)) return { error: `значение ${key} должно быть одно из: ${rule.join(', ')}` }
  } else {
    const number = Number(raw)
    if (!Number.isInteger(number)) return { error: `${key} должно быть целым числом` }
    if (rule === 'int0' && number < 0) return { error: `${key} должно быть >= 0` }
    if (rule === 'int1' && number < 1) return { error: `${key} должно быть >= 1` }
  }

  const patch = {}
  if (key === 'orchestrator.reasoningEffort') patch.orchestrator = { reasoningEffort: value }
  else if (key === 'regressionSlice') patch.regressionSlice = value === 'true'
  else if (Array.isArray(rule)) patch[key] = value
  else patch[key] = Number(raw)
  const shown = key === 'orchestrator.reasoningEffort' ? value : String(patch[key])
  return { mode: 'set', key, value: shown, patch }
}

/** Таблица настроек: настройка | сейчас | варианты | что меняет. */
export function settingsTable(config) {
  const rows = SETTINGS_SPEC.map((entry) => {
    const current = settingsValue(config, entry.key)
    const variants = settingsOptions(entry.key).join(' · ')
    return `| ${entry.key} | ${current} | ${variants} | ${entry.hint} |`
  })
  return [
    '| Настройка | Сейчас | Варианты | Что меняет |',
    '|---|---|---|---|',
    ...rows,
  ].join('\n')
}

/** Короткое меню подкоманд: на неизвестный аргумент и в текстовом фолбэке. */
export function settingsMenu() {
  return [
    'Настройки: /dspec settings — таблица и вопрос об изменении;',
    '  /dspec settings show — только таблица;',
    '  /dspec settings edit — выбрать настройку и значение;',
    '  /dspec settings <ключ>=<значение> — задать напрямую.',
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
  if (Array.isArray(entry.rule)) {
    return entry.rule.map((value) => ({
      label: value === current ? `${value} (текущее)` : value,
      description: value === current ? 'Оставить как есть' : `Сделать ${value}`,
    }))
  }
  return [
    { label: `${current} (текущее)`, description: 'Уже стоит' },
    { label: 'другое число', description: 'Введите число в поле ответа' },
  ]
}

/**
 * Применить ответ мастера к одному ключу.
 * Возвращает `{ patch, key, value }` или `{ error }`; ничего не пишет.
 */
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
