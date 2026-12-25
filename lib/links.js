/**
 * Разбор ссылок на задачи внешних ЦРМ.
 *
 * `new` принимает ссылку вместо текста ТЗ: провайдер определяется по домену,
 * ID извлекается из типовых мест URL, а содержимое задачи модель забирает
 * MCP-инструментами трекера (см. prompts/plan.md). Плагин не привязан к
 * конкретной ЦРМ и не знает её API.
 */

/** Проверенный http(s)-URL или пустая строка. */
export function httpUrl(value) {
  const text = String(value ?? '').trim()
  if (!/^https?:\/\//i.test(text)) return ''
  try {
    const parsed = new URL(text)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : ''
  } catch {
    return ''
  }
}

/** Нормализованный URL для поиска уже созданной спеки по той же задаче. */
export function normalizeUrl(value) {
  const url = httpUrl(value)
  if (url === '') return ''
  try {
    const parsed = new URL(url)
    parsed.hash = ''
    return `${parsed.protocol}//${parsed.host.toLowerCase()}${parsed.pathname.replace(/\/+$/u, '')}${parsed.search}`
  } catch {
    return url
  }
}

/** Ключи query, в которых ЦРМ обычно передаёт ID задачи. */
const TASK_QUERY_ID = /^(?:(?:task|issue|ticket|card|deal|lead|case|request|record)(?:_?id)?|id)$/iu

/** Похож ли URL на карточку задачи: типовой сегмент или ID в query. */
function taskLike(raw) {
  return /(?:task|issue|browse|ticket|card|deal|lead|case|request|record|задач)/iu.test(raw)
    || /[?&](?:[a-z_]*id)=/iu.test(raw)
}

/**
 * Ссылка на задачу из произвольной ЦРМ. Сначала ищем URL с признаками задачи,
 * затем берём первый http(s)-URL в постановке.
 *
 * @param {string} text
 * @returns {{ provider: string, id: string, url: string, matched: string }|null}
 */
export function parseSourceLink(text) {
  const value = String(text ?? '').trim()
  if (value === '') return null
  const found = [...value.matchAll(/https?:\/\/[^\s<>"'`]+/giu)].map((match) => {
    const raw = match[0].replace(/[).,;:!?]+$/u, '')
    return { raw, index: match.index ?? 0 }
  }).filter((item) => httpUrl(item.raw) !== '')
  if (found.length === 0) return null
  const picked = found.find((item) => taskLike(item.raw)) ?? found[0]
  const url = httpUrl(picked.raw)
  let provider = 'task'
  try {
    provider = new URL(url).hostname.toLowerCase().replace(/^www\./u, '') || 'task'
  } catch {
    // url уже проверен httpUrl
  }
  return { provider, id: taskIdFromUrl(url), url, matched: picked.raw }
}

/** ID задачи из типовых URL ЦРМ; пусто, если шаблон неизвестен. */
function taskIdFromUrl(url) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return ''
  }
  for (const [key, value] of parsed.searchParams) {
    if (TASK_QUERY_ID.test(key) && /^[A-Za-z0-9._-]+$/u.test(value)) return value
  }
  const patterns = [
    /\/browse\/([A-Za-z][A-Za-z0-9_-]*-\d+)/u,
    /\/view\/(\d+)/u,
    /\/(?:task|tasks|issue|issues|ticket|tickets|card|cards|deal|deals|lead|leads|case|cases|request|requests|record|records)\/([A-Za-z0-9._-]+)/iu,
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(url)
    if (match !== null && !/^(?:task|tasks|issue|issues|view|edit|list|new|add|create|details)$/iu.test(match[1])) return match[1]
  }
  const last = parsed.pathname.split('/').filter(Boolean).at(-1) ?? ''
  if (/^\d+$/u.test(last) || /^[A-Za-z][A-Za-z0-9]*-\d+$/u.test(last) || /^[0-9a-f]{24,}$/iu.test(last)) return last
  return ''
}
