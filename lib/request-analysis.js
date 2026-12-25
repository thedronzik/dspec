/**
 * Кросс-анализ текста пользователя к задаче (`request.md`).
 *
 * Плагин не читает ЦРМ и не понимает семантику комментария — это делает
 * модель. Но два действия можно проверить механически:
 *   1. найти в тексте явные маркеры перекрытия («вместо», «отменяет», …);
 *   2. потребовать след в `## Change Log` спеки: `request.md: R-00N …`.
 *
 * Так конфликт не теряется в прозе: модель получает список R-* и обязана
 * ответить на каждый, а проверка спеки не пропускает `ready` без следа.
 */

/** Маркеры перекрытия: «вместо», «отменяет», «не нужно», «перекрывает» и т. п. */
const OVERRIDE_RE = /(?:^|[^\p{L}\p{N}_])(вместо|отменя\p{L}*|не\s+нужн\p{L}*|не\s+надо|уже\s+неактуальн\p{L}*|перекрыва\p{L}*|заменя\p{L}*)(?=$|[^\p{L}\p{N}_])/giu

/** Сколько маркеров попадает в сообщение: остальные видны в request.md. */
export const SIGNALS_MAX = 8

/** Сколько символов маркера цитируется в сообщении и проверке. */
export const SIGNAL_TEXT_MAX = 240

/** Строка без list/quote-разметки: «- вместо …» → «вместо …». */
function cleanLine(line) {
  return String(line ?? '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/u, '')
    .replace(/^\s*>\s?/u, '')
    .replace(/\s+/gu, ' ')
    .trim()
}

/**
 * Явные маркеры перекрытия в тексте к задаче.
 *
 * @param {string} requestText — содержимое request.md целиком.
 * @returns {{ signals: { id: string, text: string }[], total: number }}
 *   `signals` — первые `SIGNALS_MAX` уникальных строк, `total` — сколько всего.
 */
export function requestSignals(requestText) {
  const found = []
  const seen = new Set()
  for (const line of String(requestText ?? '').split(/\r?\n/)) {
    const text = cleanLine(line)
    if (text === '' || !OVERRIDE_RE.test(text)) continue
    // RegExp с /g хранит lastIndex: перед каждым вызовом сбрасываем его.
    OVERRIDE_RE.lastIndex = 0
    if (seen.has(text)) continue
    seen.add(text)
    found.push(text.length > SIGNAL_TEXT_MAX ? `${text.slice(0, SIGNAL_TEXT_MAX - 1)}…` : text)
  }
  const signals = found.slice(0, SIGNALS_MAX).map((text, index) => ({ id: `R-${String(index + 1).padStart(3, '0')}`, text }))
  return { signals, total: found.length }
}

/**
 * Блок сообщения plan: список R-* и требование отразить каждый в Change Log.
 * Нет маркеров — нет блока: обычный текст не получает лишних инструкций.
 *
 * @param {{ signals: { id: string, text: string }[], total: number }} analysis
 * @returns {string}
 */
export function requestSignalsBlock(analysis) {
  const signals = Array.isArray(analysis?.signals) ? analysis.signals : []
  if (signals.length === 0) return ''
  const lines = [
    '## Маркеры перекрытия в тексте к задаче',
    'Каждый пункт разбери с исходной задачей ЦРМ и отрази в `## Change Log` строкой `request.md: R-00N …`:',
    ...signals.map((signal) => `- ${signal.id}: «${signal.text}»`),
  ]
  const total = Number(analysis?.total ?? signals.length)
  if (Number.isFinite(total) && total > signals.length) {
    lines.push(`- ещё ${total - signals.length}: см. request.md`)
  }
  return lines.join('\n')
}

/** Содержимое `## Change Log` или пустая строка, если раздела нет. */
function changeLogOf(specText) {
  const lines = String(specText ?? '').split(/\r?\n/)
  const start = lines.findIndex((line) => /^##\s+Change Log\s*$/i.test(line))
  if (start === -1) return ''
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => /^##\s+\S/.test(line))
  return (end === -1 ? rest : rest.slice(0, end)).join('\n')
}

/**
 * Механическая проверка: маркеры перекрытия должны оставить след в Change Log.
 *
 * Модель обязана записать `request.md: R-001 …` — одной строки достаточно,
 * чтобы конфликт был виден человеку и следующему агенту. Проверка не судит
 * качество разбора, но не даёт молча потерять комментарий.
 *
 * @param {string} requestText — request.md целиком.
 * @param {string} specText — functional-spec.md целиком.
 * @returns {string} проблема или пустая строка.
 */
export function requestTraceProblem(requestText, specText) {
  const analysis = requestSignals(requestText)
  if (analysis.signals.length === 0) return ''
  const log = changeLogOf(specText)
  const ids = analysis.signals.map((signal) => signal.id)
  const hasTrace = /\brequest\.md\b/iu.test(log) && ids.some((id) => new RegExp(`\\b${id}\\b`, 'u').test(log))
  if (hasTrace) return ''
  const sample = ids.slice(0, 3).join(', ')
  return `маркеры перекрытия из request.md не отражены в Change Log: нужна строка request.md: ${sample} …`
}
