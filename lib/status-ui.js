/**
 * Данные для панели статуса dspec и финальной цитаты.
 * Чистые функции: без fs и сети, чтобы использовать их и в тестах.
 */

/** Значение по умолчанию, когда статус спеки не найден. */
export const UNKNOWN_STATUS = 'не определено'

/** `Status:` из functional-spec.md. */
export function specStatusOf(specText) {
  const match = /^-\s*\*\*Status:\*\*\s*(.+)$/mu.exec(String(specText ?? ''))
  return match === null ? UNKNOWN_STATUS : match[1].trim() || UNKNOWN_STATUS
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

/** Подпись гейта Г1: одобрение и дата или «не одобрен». */
function gate1Text(gates = {}) {
  const approved = gates.gate1 === 'approved'
  const at = typeof gates.gate1At === 'string' ? gates.gate1At.trim() : ''
  if (!approved) return 'Г1 не одобрен'
  return at === '' ? 'Г1 одобрен' : `Г1 одобрен ${at}`
}

/** Подпись гейта Г2: отчёт готов или «не открыт». */
function gate2Text(gates = {}) {
  return gates.gate2 === 'ready' ? 'Г2 отчёт готов' : 'Г2 не открыт'
}

/**
 * Цитата для конца ответа этапа: строка спеки и стадии, ниже — статус
 * артефакта, прогресс, гейты и следующий шаг. Обычный Markdown, без HTML:
 * цитата нужна и там, где панели нет (CLI/TUI).
 *
 * Служебный маркер этапа (`DSPEC_DONE: …` / `DSPEC_BLOCKED: …`) подаётся
 * параметром `note` и печатается последней строкой той же цитаты — отдельным
 * абзацем он теряется и рвёт чтение. Строка «дальше:» несёт и команду, и
 * короткое пояснение (`action`), чтобы не писать «следующий шаг» отдельным
 * абзацем.
 *
 * @param {{ spec?: string, stage?: string, status?: string, next?: string,
 *   action?: string,
 *   progress?: { slicesDone?: number, slicesTotal?: number, tasksDone?: number, tasksTotal?: number },
 *   gates?: { gate1?: 'approved'|'pending', gate1At?: string, gate2?: 'ready'|'pending' },
 *   note?: string }} input
 * @returns {string} многострочная Markdown-цитата.
 */
export function formatSpecQuote({
  spec = '',
  stage = 'draft',
  status = UNKNOWN_STATUS,
  next = '',
  action = '',
  progress = {},
  gates,
  note = '',
} = {}) {
  const head = parts([spec, stage]).join(' · ')
  const lines = [`> ◆ ${head}`]
  lines.push(`> Status: ${status === '' ? UNKNOWN_STATUS : status}${progressText(progress) === '' ? '' : ` · ${progressText(progress)}`}`)
  if (gates !== undefined && gates !== null) lines.push(`> ${gate1Text(gates)} · ${gate2Text(gates)}`)
  const stepText = parts([next, action === '' ? '' : `— ${action}`]).join(' ')
  if (stepText !== '') lines.push(`> дальше: ${stepText}`)
  // Маркер — последней строкой цитаты; переводы строк внутри причины тоже цитируются.
  for (const line of String(note ?? '').split(/\r?\n/)) {
    if (line.trim() !== '') lines.push(`> ${line.trim()}`)
  }
  return lines.join('\n')
}

/**
 * Снимок для клиентской панели. Все поля — простой JSON: панель ничего не
 * считает сама и не знает про файлы.
 *
 * @param {object} input
 * @returns {{ ok: boolean, spec: string, topic: string, stage: string, status: string,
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
  status = UNKNOWN_STATUS,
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
    stage,
    status,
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
