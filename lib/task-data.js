/**
 * Идентичность задачи из данных MCP-трекера: запасной путь, когда модель не
 * вызвала `dspec_task` или в ссылке не было ID. Плагин не знает API конкретной
 * ЦРМ, поэтому читает только вызовы/ответы MCP-инструментов текущего хода.
 */

import { httpUrl, normalizeUrl, parseSourceLink } from './links.js'
import { slugify } from './slug.js'

const ID_KEYS = ['taskid', 'issueid', 'issuekey', 'taskkey', 'identifier', 'iid', 'key', 'number', 'id']
const TITLE_KEYS = ['title', 'name', 'subject', 'summary', 'tasktitle', 'taskname', 'название', 'тема']
const URL_KEYS = ['url', 'link', 'weburl', 'weblink', 'webpage', 'htmlurl', 'href']

const normKey = (key) => String(key).toLowerCase().replace(/[^a-zа-яё0-9]/giu, '')

function validId(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return ''
  const id = String(value).trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(id) || id.endsWith('.')) return ''
  return id
}

function validTitle(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/gu, ' ').trim().slice(0, 240)
}

/** Объекты ответа в ширину: верхние поля важнее вложенных автор/проект. */
function objectsOf(root) {
  const queue = [{ value: root, depth: 0 }]
  const objects = []
  while (queue.length > 0) {
    const { value, depth } = queue.shift()
    if (value === null || typeof value !== 'object' || depth > 4) continue
    if (Array.isArray(value)) {
      for (const item of value) queue.push({ value: item, depth: depth + 1 })
      continue
    }
    objects.push(value)
    for (const child of Object.values(value)) {
      if (child !== null && typeof child === 'object') queue.push({ value: child, depth: depth + 1 })
    }
  }
  return objects
}

function pickField(objects, keys, accept) {
  for (const key of keys) {
    for (const object of objects) {
      for (const [raw, value] of Object.entries(object)) {
        if (normKey(raw) !== key) continue
        const picked = accept(value)
        if (picked !== '') return picked
      }
    }
  }
  return ''
}

function pickUrl(objects) {
  for (const key of URL_KEYS) {
    for (const object of objects) {
      for (const [raw, value] of Object.entries(object)) {
        if (normKey(raw) !== key) continue
        const url = httpUrl(value)
        if (url !== '') return url
      }
    }
  }
  return ''
}

function jsonFromText(text) {
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  const attempts = [trimmed]
  for (const match of trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/giu)) attempts.push(match[1].trim())
  for (const [open, close] of [['{', '}'], ['[', ']']]) {
    const start = trimmed.indexOf(open)
    const end = trimmed.lastIndexOf(close)
    if (start >= 0 && end > start) attempts.push(trimmed.slice(start, end + 1))
  }
  for (const attempt of attempts) {
    try {
      return JSON.parse(attempt)
    } catch {
      // не JSON — пробуем следующий фрагмент
    }
  }
  return undefined
}

/**
 * Достать ID, название и ссылку из текста ответа или аргументов MCP-инструмента.
 * Понимает JSON (в том числе в code fence), строки вида `ID: 123` и URL задачи.
 * @param {string} text
 * @returns {{ taskId: string, title: string, url: string }|null}
 */
export function taskDataFromText(text) {
  const raw = String(text ?? '')
  if (raw.trim() === '') return null
  const parsed = jsonFromText(raw)
  const objects = parsed === undefined ? null : objectsOf(parsed)
  const structured = objects === null
    ? { taskId: '', title: '', url: '' }
    : { taskId: pickField(objects, ID_KEYS, validId), title: pickField(objects, TITLE_KEYS, validTitle), url: pickUrl(objects) }
  const link = parseSourceLink(raw)
  const plainId = /(?:^|[\n,;])\s*"?(?:(?:task|issue|ticket|card|deal|lead|case|request|record)[\s_-]*)?(?:id|key|identifier|number|номер|ключ)"?\s*[:=#]\s*"?([A-Za-z0-9][A-Za-z0-9._-]{0,63})"?/iu.exec(raw)
  const plainTitle = /(?:^|[\n,;])\s*"?(?:title|name|subject|summary|название|тема)"?\s*[:=]\s*"([^"\n]{1,240})"/iu.exec(raw)
    ?? /(?:^|[\n,;])\s*(?:title|name|subject|summary|название|тема)\s*[:=]\s*([^\n,;]{1,240})/iu.exec(raw)
  const url = structured.url || (parsed === undefined ? link?.url ?? '' : '')
  // При наличии JSON ссылку из сырого текста не берём: там может быть self/API URL.
  const urlId = url === '' ? '' : parseSourceLink(url)?.id ?? ''
  const taskId = structured.taskId || validId(urlId) || (plainId === null ? '' : validId(plainId[1]))
  const title = structured.title || (plainTitle === null ? '' : validTitle(plainTitle[1]))
  if (taskId === '' && title === '' && url === '') return null
  return { taskId, title, url }
}

function messageText(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => (typeof block === 'string' ? block : typeof block?.text === 'string' ? block.text : ''))
    .filter((text) => text !== '')
    .join('\n')
}

/** Вызовы и результаты только MCP-инструментов указанного хода. */
function toolChunks(events, turn) {
  const list = Array.isArray(events) ? events : []
  const names = new Map()
  const selected = []
  for (const event of list) {
    const data = event?.data ?? {}
    if (Number.isFinite(turn) && data.turn !== turn) continue
    if (event?.type === 'tool/call' && String(data.name ?? '').startsWith('mcp__')) {
      names.set(String(data.callId ?? ''), String(data.name ?? ''))
    }
  }
  for (const event of list) {
    const data = event?.data ?? {}
    if (Number.isFinite(turn) && data.turn !== turn) continue
    if (event?.type === 'tool/call') {
      const name = names.get(String(data.callId ?? ''))
      if (name !== undefined) selected.push({ name, kind: 'call', text: String(data.arguments ?? '') })
      continue
    }
    if (event?.type !== 'tool/result') continue
    const message = data.message ?? {}
    const callId = String(message.toolCallId ?? message.source?.callId ?? data.callId ?? '')
    const name = names.get(callId)
    if (name !== undefined) selected.push({ name, kind: 'result', text: messageText(message) })
  }
  return selected
}

/**
 * Собрать идентичность задачи из MCP-данных хода. Модель могла не вызвать
 * dspec_task: тогда ID и название берём из результата инструмента трекера.
 * @param {Array<object>} events — события сессии.
 * @param {{ turn?: number, fallback?: { taskId?: string, provider?: string, url?: string } }} options
 * @returns {{ taskId: string, title: string, slug: string, provider?: string, url?: string }|null}
 */
export function inferTaskIdentity(events, { turn, fallback = {} } = {}) {
  const fallbackId = validId(fallback.taskId)
  const fallbackUrl = httpUrl(fallback.url)
  const fallbackProvider = String(fallback.provider ?? '').trim()
  let best = null
  for (const chunk of toolChunks(events, Number.isFinite(turn) ? turn : undefined)) {
    const data = taskDataFromText(chunk.text)
    if (data === null) continue
    const taskId = data.taskId || fallbackId
    if (taskId === '' || data.title === '') continue
    const url = httpUrl(data.url) || fallbackUrl
    const sourceMatch = (fallbackId !== '' && data.taskId === fallbackId)
      || (fallbackUrl !== '' && data.url !== '' && normalizeUrl(data.url) === normalizeUrl(fallbackUrl))
    const taskName = /(?:task|issue|ticket|card|deal|lead|case|request|record)/iu.test(chunk.name)
    const noiseName = /(?:comment|user|member|project|board|column|attachment|tag|label|status|priority|sprint|log)/iu.test(chunk.name)
    if (!sourceMatch && (!taskName || noiseName)) continue
    let score = chunk.kind === 'result' ? 2 : 0
    if (data.taskId !== '') score += 2
    if (sourceMatch) score += 3
    if (noiseName) score -= 4
    if (/(?:get|fetch|read|view|detail|show|load)/iu.test(chunk.name)) score += 1
    if (/(?:list|search|query|find)/iu.test(chunk.name)) score -= 1
    if (best === null || score >= best.score) {
      let provider = fallbackProvider
      if (url !== '') {
        try {
          provider = new URL(url).hostname.toLowerCase().replace(/^www\./u, '')
        } catch {
          // url уже проверен httpUrl
        }
      }
      best = {
        score,
        value: {
          taskId,
          title: data.title,
          slug: slugify(data.title, 'task'),
          ...(provider === '' ? {} : { provider }),
          ...(url === '' ? {} : { url }),
        },
      }
    }
  }
  return best === null ? null : best.value
}
