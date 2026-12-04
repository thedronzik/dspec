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

/**
 * Короткая цитата для конца ответа этапа: спека и стадия, ниже — статус
 * артефакта, прогресс и следующий шаг. Обычный Markdown, без HTML: цитата
 * нужна и там, где панели нет (CLI/TUI).
 *
 * @param {{ spec?: string, stage?: string, status?: string, next?: string,
 *   progress?: { slicesDone?: number, slicesTotal?: number, tasksDone?: number, tasksTotal?: number } }} input
 * @returns {string} двухстрочная Markdown-цитата.
 */
export function formatSpecQuote({ spec = '', stage = 'draft', status = UNKNOWN_STATUS, next = '', progress = {} } = {}) {
  const head = parts([spec, stage]).join(' · ')
  const tail = parts([
    `Status: ${status === '' ? UNKNOWN_STATUS : status}`,
    progressText(progress),
    next === '' ? '' : `дальше ${next}`,
  ]).join(' · ')
  return `> ◆ ${head}\n> ${tail}`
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
