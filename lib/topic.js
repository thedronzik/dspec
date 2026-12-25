/**
 * Разбор аргумента `/dspec new`: короткая тема, текст запроса и ссылка на задачу.
 *
 * Раньше весь аргумент (иногда многострочное ТЗ) подставлялся в заголовок
 * спеки и в `- **Topic:**` — запрос попадал в спеку целиком и дважды. Здесь
 * запрос отделяется от темы: тема короткая, полный текст уходит в `request.md`
 * и разбирается моделью на FR/AC, а не копируется в шапку.
 */

import { parseSourceLink } from './links.js'

/** Предел длины темы в заголовке спеки. */
export const TITLE_MAX = 80

/** С такой длины первая строка уже описание, а не название: берём задачу. */
const TITLE_HINT_MAX = 40

/**
 * Заголовок, в который скопировали весь запрос. Порог 200 символов: короткие
 * названия задач бывают длинными, а ТЗ — на порядок длиннее; проверка ловит
 * именно копию запроса, а не «некрасивое» название.
 */
const TOPIC_MAX = 200

/** Тема спеки из H1 или `- **Topic:**`; null — темы нет. */
function declaredTopic(text) {
  const h1 = /^#\s+(?:Functional Specification:\s*)?(.+)$/mu.exec(text)
  const meta = /^- \*\*Topic:\*\*\s*(.+)$/mu.exec(text)
  // `specTopic` предпочитает `Topic:`, поэтому проверяем оба поля: иначе
  // короткий H1 скрыл бы длинную тему в метаданных.
  const values = [meta?.[1], h1?.[1]].filter((value) => typeof value === 'string' && value.trim() !== '')
  if (values.length === 0) return null
  return values.map((value) => value.trim()).sort((a, b) => b.length - a.length)[0]
}

/**
 * Проблема проверки спеки «в заголовок попал весь запрос».
 * @param {string} text — functional-spec.md.
 * @returns {string} пусто, если заголовок короткий.
 */
export function longTopicProblem(text) {
  const topic = declaredTopic(text)
  if (topic === null || topic.length <= TOPIC_MAX) return ''
  return `заголовок/тема спеки ${topic.length} символов — это текст запроса, а не тема: разбери его на FR/AC, в шапке оставь короткое название (≤80)`
}

/** Служебная строка-преамбула: «Расшифровка …:», «Постановка задачи:». */
const META_LINE_RE = /^(?:расшифровка|описание|постановка|задача|тз|техзадание|запрос|исходные данные|контекст|request|task|brief)\b/i

/** Убрать markdown-разметку и лишние пробелы из строки. */
function cleanLine(value) {
  return String(value ?? '')
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/u, '')
    .replace(/`([^`]*)`/gu, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/[*_]+/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/[.,;:!?–—-]+$/u, '')
    .trim()
}

/** Строка — преамбула, а не название: пропускаем её при выборе темы. */
function isMetaLine(line) {
  return /:$/u.test(line) && META_LINE_RE.test(line)
}

/** Первая содержательная строка запроса: без ссылок и служебных преамбул. */
function firstMeaningfulLine(body) {
  for (const raw of String(body ?? '').split(/\r?\n/)) {
    const line = cleanLine(raw)
    if (line === '') continue
    if (/^(?:https?:\/\/|www\.)\S*$/iu.test(line)) continue
    if (isMetaLine(raw.trim())) continue
    return line
  }
  return ''
}

/** Обрезать тему по границе слова, не длиннее TITLE_MAX. */
export function trimTitle(value) {
  const text = String(value ?? '').trim()
  if (text.length <= TITLE_MAX) return text
  const cut = text.slice(0, TITLE_MAX - 1)
  const atWord = cut.replace(/\s+\S*$/u, '').trim()
  return `${(atWord === '' ? cut : atWord).replace(/[.,;:!?–—-]+$/u, '')}…`
}

/** Первая буква заглавной: «виджет…» → «Виджет…». */
function sentenceCase(text) {
  if (text === '') return ''
  return text[0].toUpperCase() + text.slice(1)
}

/** Короткая тема из запроса; для ссылки на задачу — запасное «Задача <ЦРМ> <ID>». */
function titleInfo(body, link = null) {
  const line = firstMeaningfulLine(body)
  const fallback = link === null
    ? 'Новая спека'
    : ['Задача', link.provider, link.id].filter((part) => part !== '').join(' ')
  if (line === '') return { title: fallback, fallback: true }
  // Длинная первая строка — это описание, а не название: показываем задачу,
  // а модель заменит её на название из трекера.
  if (link !== null && line.length > TITLE_HINT_MAX) return { title: fallback, fallback: true }
  return { title: sentenceCase(trimTitle(line)), fallback: false }
}

/** Короткая тема из запроса; для ссылки на задачу — запасное «Задача <ЦРМ> <ID>». */
export function titleFromRequest(body, link = null) {
  return titleInfo(body, link).title
}

/**
 * Разобрать аргумент `new` в тему, текст запроса и ссылку.
 *
 * @param {string} raw — как пришло от пользователя: тема, ссылка, ТЗ или их смесь.
 * @returns {{ title: string, request: string, body: string, link: object|null, source: string }}
 *   `body` — весь текст после ссылки: для существующей спеки он сохраняется
 *   даже коротким, а `request` — только длинный (его пишет createSpec).
 */
export function parseSpecInput(raw) {
  const text = String(raw ?? '').trim()
  if (text === '') return { title: '', request: '', body: '', link: null, source: '', titleIsFallback: false }
  const link = parseSourceLink(text)
  // Ссылка — метаданные: в текст запроса она не входит и в шапке не дублируется.
  const body = link === null || link.matched === '' ? text : text.replace(link.matched, '').trim()
  const info = titleInfo(body, link)
  const title = info.title
  // Короткая тема — и есть весь запрос: отдельный файл не нужен. Сравнение
  // нормализованное, иначе точка или markdown в короткой теме создавали бы
  // лишний request.md.
  const compact = sentenceCase(cleanLine(body))
  return {
    title,
    request: compact === title ? '' : body,
    body,
    link,
    source: link?.url ?? '',
    titleIsFallback: info.fallback,
  }
}
