/**
 * Данные для панели статуса dspec и финальной цитаты.
 * Чистые функции: без fs и сети, чтобы использовать их и в тестах.
 */

import { normalizeStage } from './state.js'

/** Значение по умолчанию, когда статус спеки не найден. */
export const UNKNOWN_STATUS = 'не определено'

/** `Status:` из functional-spec.md. */
export function specStatusOf(specText) {
  const match = /^-\s*\*\*Status:\*\*\s*(.+)$/mu.exec(String(specText ?? ''))
  return match === null ? UNKNOWN_STATUS : match[1].trim() || UNKNOWN_STATUS
}

/**
 * Гейты Г1/Г2 одним расчётом для панели и цитаты — флаги, а не отдельная сущность.
 * Г1 одобрен на `working`/`review`/`done`, когда записан `approvedAt` (или
 * `acceptedAt`); в `ready` одобрения нет. Г2 готов при свежем отчёте на
 * `review`/`done`; закрытая спека не показывает «Г2 готов, Г1 нет».
 *
 * @param {{ stage?: string, state?: object, hasFreshReport?: boolean }} input
 * @returns {{ gate1: 'approved'|'pending', gate1At: string, gate2: 'ready'|'pending' }}
 */
export function gatesFor({ stage = 'draft', state = {}, hasFreshReport = false } = {}) {
  const current = normalizeStage(stage)
  const working = current === 'working' || current === 'review' || current === 'done'
  const done = current === 'done'
  const approvedAt = typeof state?.approvedAt === 'string' ? state.approvedAt : ''
  const acceptedAt = typeof state?.acceptedAt === 'string' ? state.acceptedAt : ''
  const approved = working && (approvedAt !== '' || acceptedAt !== '')
  const at = approvedAt !== '' ? approvedAt : (done ? acceptedAt : '')
  return {
    gate1: approved ? 'approved' : 'pending',
    gate1At: approved && at !== '' ? at.slice(0, 10) : '',
    gate2: done || (current === 'review' && hasFreshReport === true) ? 'ready' : 'pending',
  }
}

/** Непустые части строки через разделитель — без двойных « · ». */
function parts(list) {
  return list.filter((part) => typeof part === 'string' && part !== '')
}

/** Строка прогресса: `слайсы 1/3 · задачи 2/7`, пусто без данных. */
export function progressText(progress = {}) {
  const slicesDone = Number(progress.slicesDone ?? 0)
  const slicesTotal = Number(progress.slicesTotal ?? 0)
  const tasksDone = Number(progress.tasksDone ?? 0)
  const tasksTotal = Number(progress.tasksTotal ?? 0)
  const out = []
  if (slicesTotal > 0) out.push(`слайсы ${slicesDone}/${slicesTotal}`)
  if (tasksTotal > 0) out.push(`задачи ${tasksDone}/${tasksTotal}`)
  return out.join(' · ')
}

/** Подпись гейта Г1: одобрение и дата или not approved. */
function gate1Text(gates = {}) {
  const approved = gates.gate1 === 'approved'
  const at = typeof gates.gate1At === 'string' ? gates.gate1At.trim().slice(0, 10) : ''
  if (!approved) return 'G1 not approved'
  return at === '' ? 'G1 approved' : `G1 approved ${at}`
}

/** Подпись гейта Г2: report ready или not open. */
function gate2Text(gates = {}) {
  return gates.gate2 === 'ready' ? 'G2 report ready' : 'G2 not open'
}

/** Тема в строке цитаты: не длиннее 60 символов вместе с многоточием. */
function topicText(topic) {
  const value = String(topic ?? '').trim()
  return value.length > 60 ? `${value.slice(0, 59)}…` : value
}

/** Текст одной причины в цитате: одна строка, без переводов строк и лишних пробелов. */
function oneLine(value) {
  return String(value ?? '').replace(/\s+/gu, ' ').trim()
}

/** Непустые причины в одну строку каждая: цитата не рвётся многострочной проблемой. */
function errorList(list) {
  if (!Array.isArray(list)) return []
  const out = []
  for (const item of list) {
    const text = oneLine(item)
    if (text !== '') out.push(text)
  }
  return out
}

/**
 * Цитата для конца ответа этапа — отчёт отдельными строками: спека, стадия и тема
 * в строке `◆`, ошибки, гейты, следующий шаг, предупреждения. Отдельного `status`
 * нет: стадия и есть ответ на «что сейчас со спекой», а печатается она ровно
 * один раз — в первой строке. Строки прогресса в цитате нет: после задачи он
 * почти всегда 0 или 100 %, а прогресс остался в панели и `/dspec`.
 * Обычный Markdown, без HTML: цитата нужна и там, где панели нет (CLI/TUI).
 *
 * `errors` — проблемы проверок артефактов и предупреждения состояния: число,
 * первая причина и `(+K)` для остальных; при пустом списке строки нет вовсе,
 * чтобы не печатать пугающее «ошибок 0».
 *
 * Последняя строка — итог этапа (`✓ plan: done` или `■ build: blocked — причина`);
 * её пишет модель по правилу промпта, а `note` оставлен для совместимости.
 *
 * @param {{ spec?: string, stage?: string, topic?: string,
 *   next?: string, action?: string,
 *   gates?: { gate1?: 'approved'|'pending', gate1At?: string, gate2?: 'ready'|'pending' },
 *   errors?: string[], warnings?: string[], note?: string }} input
 * @returns {string} многострочная Markdown-цитата.
 */
export function formatSpecQuote({
  spec = '',
  stage = 'draft',
  topic = '',
  next = '',
  action = '',
  gates,
  errors = [],
  warnings = [],
  note = '',
} = {}) {
  const current = normalizeStage(stage)
  // Стадия — ровно один раз, в первой строке вместе со спекой и темой.
  const lines = [`> ◆ ${parts([spec, current, topicText(topic)]).join(' · ')}`]

  const problems = errorList(errors)
  if (problems.length > 0) {
    lines.push(`> **errors** ${problems.length} — ${problems[0]}${problems.length > 1 ? ` (+${problems.length - 1})` : ''}`)
  }

  if (gates !== undefined && gates !== null) lines.push(`> **gates** ${gate1Text(gates)} · ${gate2Text(gates)}`)

  const stepText = parts([next, action === '' ? '' : `— ${action}`]).join(' ')
  if (stepText !== '') lines.push(`> **next** ${stepText}`)

  const list = Array.isArray(warnings) ? warnings.map(oneLine).filter((warning) => warning !== '') : []
  if (list.length > 0) lines.push(`> **warnings** ${list[0]}${list.length > 1 ? ` (+${list.length - 1})` : ''}`)

  for (const line of String(note ?? '').split(/\r?\n/)) {
    if (line.trim() !== '') lines.push(`> ${line.trim()}`)
  }
  return lines.join('\n')
}

/**
 * Снимок для клиентской панели. Все поля — простой JSON: панель ничего не
 * считает сама и не знает про файлы. Стадия одна — одно из пяти значений;
 * отдельного поля статуса в снимке нет (AC-003): документный `Status:`
 * артефакта читается только внутри стадий и гейта релиза.
 *
 * @param {object} input
 * @returns {{ ok: boolean, spec: string, topic: string, stage: string,
 *   next: string, checks: string, progress: { slicesDone: number, slicesTotal: number,
 *   tasksDone: number, tasksTotal: number, currentTask: string },
 *   gates: { gate1: 'approved'|'pending', gate1At: string, gate2: 'ready'|'pending' },
 *   project: string, sessionName: string,
 *   lastCommand: string, report: string, warnings: string[] }}
 */
export function statusPayload({
  ok = true,
  spec = '',
  topic = '',
  stage = 'draft',
  next = '',
  checks = '',
  progress = {},
  gates = {},
  project = '',
  sessionName = '',
  lastCommand = '',
  report = '',
  warnings = [],
} = {}) {
  return {
    ok,
    spec,
    topic,
    stage: normalizeStage(stage),
    next,
    checks,
    progress: {
      slicesDone: Number(progress.slicesDone ?? 0),
      slicesTotal: Number(progress.slicesTotal ?? 0),
      tasksDone: Number(progress.tasksDone ?? 0),
      tasksTotal: Number(progress.tasksTotal ?? 0),
      currentTask: String(progress.currentTask ?? ''),
    },
    gates: {
      gate1: gates.gate1 === 'approved' ? 'approved' : 'pending',
      gate1At: typeof gates.gate1At === 'string' ? gates.gate1At : '',
      gate2: gates.gate2 === 'ready' ? 'ready' : 'pending',
    },
    project,
    sessionName,
    lastCommand,
    report,
    warnings: Array.isArray(warnings) ? warnings : [],
  }
}
