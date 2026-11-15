/**
 * Роутер dspec: стадия → следующий шаг, минимальные механические проверки
 * и текст контекстной секции системного промпта.
 *
 * Файл на диске — источник истины. Секция промпта собирается синхронно,
 * поэтому здесь есть синхронное зеркало deriveStage (см. lib/state.js).
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { deriveStage } from './state.js'

/** Стадии, которые умеет различать роутер. */
export const STAGES = ['draft', 'planned', 'sliced', 'approved', 'implemented', 'verified', 'completed', 'reopened']

export const NEXT_STEPS = {
  draft: { step: 'tech', text: 'записать технические соображения (technical-considerations.md)' },
  planned: { step: 'tasks', text: 'разбить работу на слайсы и задачи (tasks.md)' },
  sliced: { step: 'gate1', text: 'гейт Г1: проверить артефакты и одобрить объём через /dspec approve' },
  approved: { step: 'implement', text: 'реализация по слайсам (этап implement)' },
  implemented: { step: 'verify', text: 'проверка критериев и отчёт с доказательствами (этап verify)' },
  verified: { step: 'gate2', text: 'гейт Г2: принять результат через /dspec approve' },
  completed: { step: 'done', text: 'спека закрыта; новых действий не требуется' },
  reopened: { step: 'spec', text: 'правка спеки по CR, затем снова /dspec' },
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
 * Минимальные механические проверки M1: файл спеки, FR- и AC- в нём,
 * отсутствие заготовок шаблона и хотя бы один проверяемый AC.
 * Полный набор проверок (AC у каждого FR, трассировка, тест-задача) — в M2.
 * @param {string} specDir — каталог спеки.
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function machineChecks(specDir) {
  const problems = []
  const file = path.join(specDir, 'functional-spec.md')
  let text = ''
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return { ok: false, problems: ['нет файла functional-spec.md'] }
  }

  const lines = text.split(/\r?\n/)
  const frLines = lines.filter((line) => /\bFR-\d{3}\b/.test(line))
  const acLines = lines.filter((line) => /\bAC-\d{3}\b/.test(line))
  const placeholder = /<\S[^>\n]*>/

  if (frLines.length === 0) problems.push('в functional-spec.md нет требований FR-NNN')
  if (acLines.length === 0) problems.push('в functional-spec.md нет критериев AC-NNN')

  // Шаблонные заготовки: <…> в строках FR/AC и текстовые заготовки из templates/.
  const templateLeft = frLines.some((line) => placeholder.test(line))
    || acLines.some((line) => placeholder.test(line))
    || /_что пользователь|_Проблема/.test(text)
  if (templateLeft) problems.push('заполнен шаблон: остались плейсхолдеры <…> или заготовки из templates/')

  // Проверяемый AC: минимум один «When …, then …» без угловых плейсхолдеров.
  const validAc = acLines.some((line) => /when/i.test(line) && /then/i.test(line) && !placeholder.test(line))
  if (!validAc) problems.push('в functional-spec.md нет ни одного заполненного AC с When …, then …')

  return { ok: problems.length === 0, problems }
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
 * Текст контекстной секции системного промпта.
 * Без активной спеки возвращает пустую строку — секция не занимает токены.
 * @param {{ workspace?: string, specsDir?: string, stateFile?: string }} input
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

  const stage = deriveStageSync(specDir, state)
  // Незаполненный шаблон: следующий шаг — spec, а не tech.
  const next = stage === 'draft' && !machineChecks(specDir).ok
    ? { step: 'spec', text: 'заполнить функциональную спеку (этап spec)' }
    : nextStep(stage)
  const relative = path.relative(workspace, specDir).split(path.sep).join('/')

  return [
    '## dspec: активная спека',
    '',
    `- Спека: \`${relative}\` · стадия \`${stage}\`.`,
    `- Следующий шаг: ${next.text}.`,
    '- Правила:',
    '  1. Работай только с этой спекой; артефакты — в её каталоге.',
    '  2. Не начинай реализацию до гейта Г1 (`sliced → approved`): без `/dspec approve` код не пишется.',
    '  3. Каждое утверждение о результате подкрепляй доказательством: файл, команда, вывод.',
  ].join('\n')
}
