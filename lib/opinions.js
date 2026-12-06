/**
 * Режим обсуждения: словарь ролей, действующий режим и условие включения.
 *
 * Директива `prompts/opinions.md` подключается к сообщению этапа только по
 * `shouldDiscuss`: стадия `plan`, режим не `off`, а `auto` — только при
 * открытых вопросах или спеке без единого `FR`. Список ролей передаётся
 * модели прямо в сообщении (`rolesLine`), чтобы файл директивы не раздувал
 * бюджет промптов (спека 017, FR-002).
 */

import { openQuestions } from './checks.js'

/** Допустимые значения режима: настройка `opinions` и состояние спеки. */
export const OPINION_MODES = ['off', 'on', 'auto']

/** Вид стадии, на которой обсуждение возможно: `build`/`verify` — никогда. */
const DISCUSSION_STAGE = 'plan'

/**
 * Словарь ролей: id, название и фокус проверки. Явный список `roles=analyst,qa`
 * отменяет выбор модели, поэтому неизвестный id отклоняется (`unknownRoles`).
 */
export const ROLES = {
  analyst: { title: 'Аналитик', focus: 'требования, критерии приёмки, полнота сценариев' },
  techlead: { title: 'Техлид', focus: 'архитектура, связность, цена поддержки' },
  tester: { title: 'Тестировщик', focus: 'проверяемость AC, тесты, граничные случаи' },
  // `qa` — отдельная роль приёмки: образец `roles=analyst,qa` из спеки 017.
  qa: { title: 'QA', focus: 'тесты, приёмка, граничные случаи' },
  devops: { title: 'Девопс', focus: 'окружение, запуск, зависимости, откаты' },
  designer: { title: 'Дизайнер', focus: 'сценарии пользователя, состояния интерфейса' },
  frontend: { title: 'Фронтенд', focus: 'клиент, состояние, отклик интерфейса' },
  backend: { title: 'Бэкенд', focus: 'контракты, данные, ошибки и отказы' },
  data: { title: 'Дата-инженер', focus: 'хранение, объёмы, согласованность данных' },
}

/** Идентификаторы ролей в порядке словаря. */
export const ROLE_IDS = Object.keys(ROLES)

/**
 * Действующий режим: состояние спеки (`state.opinions`) сильнее настройки
 * (`config.opinions`); незнакомое значение — как `off` (FR-001).
 * @param {{ opinions?: unknown } | null | undefined} state — состояние спеки.
 * @param {{ opinions?: unknown } | null | undefined} config — настройки.
 * @returns {'off'|'on'|'auto'}
 */
export function effectiveOpinions(state, config) {
  // `/dspec discuss` ставит в состояние true/false; настройка — off/on/auto.
  const fromState = state?.opinions
  if (fromState === true) return 'on'
  if (fromState === false) return 'off'
  if (typeof fromState === 'string' && OPINION_MODES.includes(fromState)) return fromState
  const fromConfig = config?.opinions
  if (typeof fromConfig === 'string' && OPINION_MODES.includes(fromConfig)) return fromConfig
  return 'off'
}

/** Есть ли в спеке хоть один `FR-`: пустая спека обсуждается по `auto`. */
function hasFr(specText) {
  return /^\s*#{2,4}\s*FR-\d+/mu.test(String(specText ?? '')) || /\bFR-\d+\b/u.test(String(specText ?? ''))
}

/** Нужен ли блок мнений для этого сообщения: только `plan` и только по режиму. */
export function shouldDiscuss({ stage, specText, opinions } = {}) {
  if (stage !== DISCUSSION_STAGE) return false
  if (opinions !== 'on' && opinions !== 'auto') return false
  if (opinions === 'on') return true
  // auto: открытые маркеры или спека без FR — иначе обсуждение не подключается.
  return openQuestions(specText).length > 0 || !hasFr(specText)
}

/** Строка «id — название: фокус» для директивы: 2–4 роли выбирает модель. */
export function rolesLine(ids = ROLE_IDS) {
  const list = typeof ids === 'string' ? roleList(ids) : ids
  const known = list.filter((id) => Object.hasOwn(ROLES, id))
  return known.map((id) => `\`${id}\` — ${ROLES[id].title}: ${ROLES[id].focus}`).join('; ')
}

/** Список id из строки через запятую: строчными, без пустых и повторов. */
function roleList(value) {
  const list = (Array.isArray(value) ? value : String(value).split(','))
    .map((item) => String(item).trim().toLowerCase())
    .filter((item) => item !== '')
  return [...new Set(list)]
}

/** Прочитать список ролей из настройки: `auto`/пусто — весь словарь. */
export function pickRoles(value, ids = ROLE_IDS) {
  if (value === undefined || value === null || value === '' || value === 'auto') return [...ids]
  const known = roleList(value).filter((id) => Object.hasOwn(ROLES, id))
  return known.length === 0 ? [...ids] : known
}

/** Неизвестные идентификаторы списка ролей: для отклонения ввода (FR-002). */
export function unknownRoles(value) {
  if (value === undefined || value === null || value === '' || value === 'auto') return []
  return roleList(value).filter((id) => !Object.hasOwn(ROLES, id))
}
