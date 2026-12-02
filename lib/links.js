/**
 * Разбор ссылок на задачи внешних трекеров.
 *
 * `new` принимает ссылку вместо текста ТЗ: плагин определяет трекер и номер,
 * слаг каталога строится из них, а содержимое задачи модель забирает
 * MCP-инструментами трекера (см. prompts/plan.md).
 */

/** Planfix: <account>.planfix.ru/task/1234 или ...?taskId=1234 */
const PLANFIX_URL_RE = /(?:https?:\/\/)?(?:[a-z0-9-]+\.)*planfix\.(?:ru|com)\/[^\s]*?(?:task\/|taskId=|task_id=)(\d+)/i

/** Короткая форма: planfix:1234, pf-1234 */
const PLANFIX_SHORT_RE = /^(?:planfix|pf)[:\-\s]+(\d{1,9})$/i

/**
 * Разобрать ссылку на задачу.
 * @param {string} text
 * @returns {{ provider: 'planfix', id: string, url: string }|null}
 */
export function parseTaskLink(text) {
  const value = String(text ?? '').trim()
  if (value === '') return null

  const short = PLANFIX_SHORT_RE.exec(value)
  if (short !== null) return { provider: 'planfix', id: short[1], url: '' }

  const url = PLANFIX_URL_RE.exec(value)
  if (url !== null) return { provider: 'planfix', id: url[1], url: value }

  return null
}

/** Слаг каталога для ссылки: `planfix-1234`. */
export function taskLinkSlug(link) {
  return link === null ? '' : `${link.provider}-${link.id}`
}
