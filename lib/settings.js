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

/**
 * Группы формы настроек (спека 025, FR-003, AC-007): параметры сгруппированы
 * по назначению, а не идут одним списком. Порядок групп — порядок в `SETTINGS_SPEC`.
 */
export const SETTINGS_GROUP = {
  run: 'Прогон',
  checks: 'Проверки и приёмка',
  discuss: 'Обсуждение',
  project: 'PROJECT.md',
}

/**
 * Допустимые значения и правило проверки для каждого ключа.
 * `group` — группа формы настроек (спека 025, FR-003): четыре назначения —
 * прогон, проверки и приёмка, обсуждение, PROJECT.md.
 */
export const SETTINGS_SPEC = [
  {
    key: 'batching',
    rule: ['slice', 'all'],
    group: 'run',
    title: 'Батчинг',
    purpose: 'Как запуск build группирует открытые слайсы между субагентами: скорость против изоляции слоёв.',
    valueHints: {
      slice: 'На каждый слайс свой субагент: слои изолированы и проверяются по одному, но запусков и расходов больше',
      all: 'Все открытые слайсы одним запуском: дешевле и быстрее, но контекста больше; до 3 слайсов всё равно all',
    },
    hint: 'slice — субагент на слайс (изоляция), all — все открытые слайсы одним (быстрее); до 3 слайсов всё равно all.',
  },
  {
    key: 'slicesPerRun',
    rule: 'int0',
    group: 'run',
    title: 'Слайсов за запуск',
    purpose: 'Сколько слайсов build берёт в один запуск: меньше — дешевле и предсказуемее каждый запуск, больше — быстрее вся спека.',
    valueHints: {
      '0': 'Ограничения нет: за запуск берутся все открытые слайсы (быстро, но дорого за раз)',
      '1+': 'За один запуск выполняется не больше указанного числа слайсов, остальные — следующими запусками; больше слайсов — дольше и дороже отдельный запуск',
    },
    hint: 'Сколько слайсов делать за один запуск: 1+ — не больше указанного числа, 0 — все открытые.',
  },
  {
    key: 'maxSubagentsPerRun',
    rule: 'int0',
    group: 'run',
    title: 'Субагентов за запуск',
    purpose: 'Потолок субагентов, работающих одновременно в одном запуске build: больше — быстрее, но выше нагрузка и расход; меньше — дешевле, но дольше.',
    valueHints: {
      '0': 'Без явного ограничения: субагентов столько, сколько нужно слайсам (самый быстрый и самый дорогой вариант)',
      '1': 'Ровно один субагент за раз: слайсы идут строго по очереди, предсказуемо и дешевле, но медленнее',
      '2': 'Авто по тяжёлым слайсам — 2 тяжёлых слайса дают 1 субагента, 4 и больше — 2: баланс скорости и расхода',
      '3+': 'Фиксированный потолок: не больше указанного числа субагентов одновременно; выше число — быстрее и дороже',
    },
    hint: 'Потолок на build: 2 — авто по тяжёлым слайсам (2 -> 1, 4 -> 2), 1/3+ — фикс, 0 — без ограничения.',
  },
  {
    key: 'regressionSlice',
    rule: ['true', 'false'],
    group: 'run',
    title: 'Регресс',
    purpose: 'Прогонять ли на verify проверки ранее закрытых AC (регресс): надёжнее, но проверка дольше.',
    valueHints: {
      true: 'На verify заново проверяются ранее закрытые AC вместе с новыми: ловит поломки старого поведения, но занимает больше времени и токенов',
      false: 'На verify проверяются только новые AC: быстрее и дешевле, но регресс в уже закрытых требованиях не всплывёт',
    },
    hint: 'true — на verify прогонять ранее закрытые AC вместе с новыми, false — только новые.',
  },
  {
    key: 'orchestrator.reasoningEffort',
    rule: ['high', 'low', 'off'],
    group: 'run',
    title: 'Effort оркестратора',
    purpose: 'Сколько оркестратор рассуждает перед решениями о запусках и стадиях: качество плана против скорости и расхода.',
    valueHints: {
      high: 'Полный уровень рассуждений: лучше видит связи между слайсами и последствия, но отвечает медленнее и дороже',
      low: 'Краткие рассуждения: дешевле и быстрее, но возможны более простые решения в спорных местах',
      off: 'Без рассуждений: самый дешёвый и быстрый режим, решения принимаются сразу и проще ошибиться',
    },
    hint: 'Уровень рассуждений оркестратора: high — полный, low/off — дешевле и быстрее, но слабее.',
  },
  {
    key: 'evidence',
    rule: ['required', 'off'],
    group: 'checks',
    title: 'Доказательства',
    purpose: 'Обязателен ли вывод команды или файла как доказательство статуса PASS в отчёте проверки.',
    valueHints: {
      required: 'Статус PASS без вывода команды или файла запрещён: отчёт надёжнее, но каждая проверка должна оставить след',
      off: 'Статус PASS можно ставить без доказательства: быстрее и дешевле, но отчёт не подтверждён и ему труднее доверять',
    },
    hint: 'Обязателен ли вывод для PASS: required — без доказательства нельзя, off — можно.',
  },
  {
    key: 'review',
    rule: ['off', 'advisory', 'blocking'],
    group: 'checks',
    title: 'Слепое ревью',
    purpose: 'Когда на verify запускать слепое ревью изменений: без него быстрее, с ним выше уверенность в результате.',
    valueHints: {
      off: 'Ревью не запускается: быстрее и дешевле, но вторую пару глаз изменений никто не видит',
      advisory: 'Ревью запускается, вердикт пишется в отчёт, но при FAIL работы не останавливаются: дополнительный сигнал без задержки',
      blocking: 'Ревью запускается, и при FAIL работы останавливаются до исправления: строже и надёжнее, но медленнее и дороже',
    },
    hint: 'off — не запускать, advisory — записать вердикт без остановки, blocking — остановить при FAIL.',
  },
  {
    key: 'reviewMinSlices',
    rule: 'int0',
    group: 'checks',
    title: 'Порог ревью',
    purpose: 'Порог числа слайсов для слепого ревью: отсекает лишние прогоны в маленьких спеках.',
    valueHints: {
      '0': 'Ревью на verify запускается всегда, сколько бы слайсов ни было (больше проверок, дороже)',
      '1+': 'Ревью запускается, только если в спеке не меньше указанного числа слайсов; меньше — ревью пропускается (дешевле, но без ревью в мелких спеках)',
    },
    hint: 'С какого числа слайсов включать слепое ревью: 1+ — начиная с указанного числа, 0 — всегда.',
  },
  {
    key: 'opinions',
    rule: OPINION_MODES,
    group: 'discuss',
    title: 'Обсуждение',
    purpose: 'Когда на этапе plan подключать мнения специалистов-ролей (включая роли обсуждения): помогает увидеть риски и альтернативы, но добавляет прогонов.',
    valueHints: {
      off: 'Мнения не подключаются: plan дешевле и быстрее, но взгляд ролей не учитывается',
      on: 'Мнения подключаются на каждом plan: больше материалов, но каждый этап дольше и дороже',
      auto: 'Мнения подключаются, только когда в спеке есть открытые вопросы или в ней ещё нет FR: баланс пользы и расхода',
    },
    hint: 'Мнения специалистов на plan: off — не подключать, on — всегда, auto — при открытых вопросах спеки.',
  },
  {
    key: 'roles',
    rule: 'list',
    group: 'discuss',
    title: 'Роли обсуждения',
    purpose: 'Какие роли специалистов участвуют в обсуждении спеки на plan: свой набор замещает выбор модели.',
    valueHints: {
      auto: 'Модель сама выбирает 2–4 роли под тему спеки: подходит по умолчанию, без ручной настройки',
      id: `Список id через запятую; известный id включает роль, неизвестный — команда отклонит; роли: ${ROLE_IDS.map((id) => `${id} — ${ROLES[id].focus}`).join('; ')}`,
    },
    hint: `auto — модель выбирает 2–4 роли; или id через запятую (допустимые: ${ROLE_IDS.join(', ')}).`,
  },
  {
    key: 'projectMaxLines',
    rule: 'int1',
    group: 'project',
    title: 'PROJECT.md: строк',
    purpose: 'Предел числа строк в карте проекта PROJECT.md: чем выше, тем подробнее карта, но тем больше контекста она занимает.',
    valueHints: {
      '1+': 'Не больше указанного числа строк; сверх предела — предупреждение и предложение обновить карту',
    },
    hint: 'Предел строк PROJECT.md: 1+ — не больше указанного числа; сверх предела — предупреждение и предложение refresh.',
  },
  {
    key: 'projectMaxBytes',
    rule: 'int1',
    group: 'project',
    title: 'PROJECT.md: байт',
    purpose: 'Предел размера карты проекта PROJECT.md в байтах: защищает контекст от раздутой карты.',
    valueHints: {
      '1+': 'Не больше указанного числа байт; сверх предела — предупреждение и предложение обновить карту',
    },
    hint: 'Предел размера PROJECT.md в байтах: 1+ — не больше указанного числа; сверх предела — предупреждение и предложение refresh.',
  },
]

/** Значение по умолчанию и варианты ключа `roles`: сам список id задаётся вручную. */
const ROLES_AUTO = 'auto'
/** Подсказка в таблице: список id длинный, поэтому в ячейке он не перечисляется. */
const ROLES_HINT = `Набор id через запятую (${ROLE_IDS.length} шт.)`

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

/*
 * Текстовая половина настроек — таблица, меню, мастер и подсказка — живёт в
 * `settings-ui.js`: здесь данные и валидация, там строки для человека (спека 025).
 * Реэкспорт сохраняет прежние импорты `settingsTable`, `settingsMenu` и других.
 */
export {
  applyAnswer,
  settingsHint,
  settingsMenu,
  settingsTable,
  settingsTableFor,
  wizardKeyOptions,
  wizardValueOptions,
} from './settings-ui.js'
