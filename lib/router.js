/**
 * Роутер dspec: стадия → следующий шаг, минимальные механические проверки
 * и текст контекстной секции системного промпта.
 *
 * Файл на диске — источник истины. Секция промпта собирается синхронно,
 * поэтому здесь есть синхронное зеркало deriveStage (см. lib/state.js).
 */

import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { checkReport, checkSpec, checkTasks } from './checks.js'
import { deriveStage } from './state.js'

/** Стадии, которые умеет различать роутер. */
export const STAGES = ['draft', 'planned', 'sliced', 'approved', 'implemented', 'verified', 'completed', 'reopened']

export const NEXT_STEPS = {
  draft: { step: 'spec', text: 'дописать спеку, техрешение и задачи (правка текстом или /dspec new)' },
  planned: { step: 'tasks', text: 'разбить работу на слайсы и задачи (правка текстом)' },
  sliced: { step: 'gate1', text: 'гейт Г1 и запуск работ: /dspec build' },
  approved: { step: 'implement', text: 'реализация по слайсам: /dspec build' },
  implemented: { step: 'verify', text: 'проверка AC и отчёт: /dspec build продолжит проверкой' },
  verified: { step: 'gate2', text: 'гейт Г2: принять результат через /dspec accept' },
  completed: { step: 'done', text: 'спека закрыта; новых действий не требуется' },
  reopened: { step: 'spec', text: 'правка по CR, затем снова /dspec build' },
}

/** Обёртка над deriveStage: стадия по файлам и сохранённому состоянию. */
export async function stageOf(specDir, state = {}) {
  return deriveStage(specDir, state ?? {})
}

/**
 * Следующий внутренний шаг для стадии.
 * @param {string} stage — стадия из deriveStage.
 * @returns {{ step: string, text: string }}
 */
export function nextStep(stage) {
  return NEXT_STEPS[stage] ?? { step: 'done', text: `неизвестная стадия ${String(stage)}` }
}

/**
 * Что делает `/dspec build` на текущей стадии.
 * Команда идемпотентна: продолжает с того места, где остановились,
 * поэтому отдельные команды implement/verify/approve не нужны.
 *
 * @param {string} stage — стадия из deriveStage.
 * @returns {{ action: 'blocked'|'approve'|'implement'|'verify'|'done', text: string }}
 */
export function buildStep(stage) {
  switch (stage) {
    case 'draft':
    case 'planned':
      return { action: 'blocked', text: 'артефакты неполные: нужен /dspec new или правка текстом' }
    case 'sliced':
    case 'reopened':
      return { action: 'approve', text: 'проверки артефактов, одобрение объёма, реализация и проверка' }
    case 'approved':
      return { action: 'implement', text: 'реализация по слайсам и проверка' }
    case 'implemented':
      return { action: 'verify', text: 'проверка AC и отчёт с доказательствами' }
    case 'verified':
      return { action: 'done', text: 'результат уже проверен — дальше /dspec accept' }
    case 'completed':
      return { action: 'done', text: 'спека закрыта — правка текстом откроет её заново' }
    default:
      return { action: 'blocked', text: `неизвестная стадия ${String(stage)}` }
  }
}

/**
 * Стадия с приоритетом готового отчёта: если verification-report.md есть,
 * стадия — verified (кроме completed/reopened, которые заданы явно).
 * Чистая функция: одна логика в командах и в контекстной секции.
 *
 * @param {string} stage — стадия из deriveStage.
 * @param {boolean} hasReport — существует ли verification-report.md.
 * @returns {string}
 */
export function stageWithReport(stage, hasReport) {
  if (!hasReport) return stage
  if (stage === 'completed' || stage === 'reopened') return stage
  return 'verified'
}

/**
 * Механические проверки функциональной спеки.
 * Тонкая обёртка над чистой checkSpec: читает файл и проверяет его текст.
 * @param {string} specDir — каталог спеки.
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function machineChecks(specDir) {
  const file = path.join(specDir, 'functional-spec.md')
  let text = ''
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return { ok: false, problems: ['нет файла functional-spec.md'] }
  }
  return checkSpec(text)
}

/** Проверка, которую пропускаем: файла нет — проверять нечего. */
function skippedCheck() {
  return { ok: true, problems: [], skipped: true }
}

/** Прочитать текст файла или null, если файла нет. */
async function readIfExists(file) {
  try {
    return await readFile(file, 'utf8')
  } catch {
    return null
  }
}

/**
 * Механические проверки всех артефактов спеки.
 * Отсутствующий файл — соответствующая проверка пропускается (`skipped: true`).
 *
 * @param {string} specDir — каталог спеки.
 * @returns {Promise<{ spec: object, tasks: object, report: object }>}
 */
export async function checksFor(specDir) {
  const [specText, tasksText, reportText] = await Promise.all([
    readIfExists(path.join(specDir, 'functional-spec.md')),
    readIfExists(path.join(specDir, 'tasks.md')),
    readIfExists(path.join(specDir, 'verification-report.md')),
  ])

  return {
    spec: specText === null ? skippedCheck() : checkSpec(specText),
    // Покрытие FR проверяется по тексту спеки; если её нет, checkTasks скажет об этом.
    tasks: tasksText === null ? skippedCheck() : checkTasks(tasksText, specText ?? ''),
    report: reportText === null ? skippedCheck() : checkReport(reportText),
  }
}

/** Прочитать state.json синхронно: секция промпта не может ждать. */
function readStateSync(workspace, stateFile) {
  try {
    const parsed = JSON.parse(readFileSync(path.resolve(workspace, stateFile), 'utf8'))
    return typeof parsed === 'object' && parsed !== null ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * Синхронное зеркало deriveStage из lib/state.js.
 * Нужно только для сборки секции промпта; источник истины — асинхронный deriveStage.
 */
function deriveStageSync(specDir, state) {
  const has = (file) => existsSync(path.join(specDir, file))
  const tasks = has('tasks.md')
  const tech = has('technical-considerations.md')
  const report = has('verification-report.md')

  if (state.stage === 'completed') {
    const spec = has('functional-spec.md') ? readFileSync(path.join(specDir, 'functional-spec.md'), 'utf8') : ''
    if (/^- \*\*Status:\*\*\s*Completed/m.test(spec)) return 'completed'
    return 'verified'
  }
  if (state.stage === 'reopened') return 'reopened'
  if (state.stage === 'approved') {
    const implemented = tasks ? /^\s*- \[x\]/m.test(readFileSync(path.join(specDir, 'tasks.md'), 'utf8')) : false
    return implemented ? 'implemented' : 'approved'
  }
  if (report) return state.stage === 'completed' ? 'completed' : 'verified'
  if (tasks) return 'sliced'
  if (tech) return 'planned'
  return 'draft'
}

/**
 * Предупреждение о неоптимальной модели оркестратора.
 * Чистая функция: отдаёт текст, который модель должна показать и обсудить.
 * @param {{ model?: string, provider?: string, reasoningEffort?: string }|undefined} current
 * @param {{ model?: string, provider?: string, reasoningEffort?: string }|undefined} recommended
 * @returns {string} пустая строка, если модель оптимальна
 */
export function modelWarning(current, recommended) {
  if (current === undefined || recommended === undefined) return ''
  const model = String(current.model ?? '').toLowerCase()
  const want = String(recommended.model ?? '').toLowerCase()
  const provider = String(current.provider ?? '').toLowerCase()
  const wantProvider = String(recommended.provider ?? '').toLowerCase()
  if ((want !== '' && model !== '' && model !== want) || (wantProvider !== '' && provider !== '' && provider !== wantProvider)) {
    const effort = current.reasoningEffort ?? '?'
    return [
      '',
      '- ⚠ Модель оркестратора неоптимальна:',
      `  текущая ${current.provider ?? '?'}/${current.model ?? '?'} (effort ${effort});`,
      `  рекомендуемая ${recommended.provider ?? '?'}/${recommended.model ?? '?'} (effort ${recommended.reasoningEffort ?? 'low'} — high только для reconcile и сложных решений).`,
      '  Прежде чем выполнять дорогой этап (spec/tech/implement), покажи это предупреждение',
      '  пользователю и спроси через ask_user_question: «сменить модель на рекомендованную»,',
      '  «продолжить на текущей», «остановиться». Не начинай работу молча.',
    ].join('\n')
  }
  return ''
}

/**
 * Текст контекстной секции системного промпта.
 * Без активной спеки возвращает пустую строку — секция не занимает токены.
 * @param {{ workspace?: string, specsDir?: string, stateFile?: string, model?: object, recommended?: object }} input
 * @returns {string}
 */
export function contextSectionText(input = {}) {
  const workspace = input.workspace ?? process.cwd()
  const specsDir = input.specsDir ?? 'context/spec'
  const stateFile = input.stateFile ?? '.dspec/state.json'
  const state = readStateSync(workspace, stateFile)
  if (typeof state.spec !== 'string' || state.spec === '') return ''

  const specDir = path.resolve(workspace, specsDir, state.spec)
  if (!existsSync(specDir)) return ''

  const stage = stageWithReport(
    deriveStageSync(specDir, state),
    existsSync(path.join(specDir, 'verification-report.md')),
  )
  // Незаполненный шаблон: следующий шаг — spec, а не tech.
  const next = stage === 'draft' && !machineChecks(specDir).ok
    ? { step: 'spec', text: 'заполнить функциональную спеку (этап spec)' }
    : nextStep(stage)
  const relative = path.relative(workspace, specDir).split(path.sep).join('/')
  const warning = modelWarning(input.model, input.recommended)

  return [
    '## dspec: активная спека',
    '',
    `- Спека: \`${relative}\` · стадия \`${stage}\`.`,
    `- Следующий шаг: ${next.text}.`,
    '- Правила:',
    '  1. Работай только с этой спекой; артефакты — в её каталоге.',
    '  2. Реализация начинается только через `/dspec build`: он проводит проверки артефактов,',
    '     фиксирует одобрение объёма и запускает работы. Без этого код не пишется.',
    '  3. Каждое утверждение о результате подкрепляй доказательством: файл, команда, вывод.',
    '  4. Уточнение спеки по просьбе пользователя — только текстовые правки в её каталоге:',
    '     без `glob`/`grep` по репозиторию и без прогонов проверок. Доказательство — изменённая строка.',
    warning,
  ].join('\n')
}
