/**
 * Роутер dspec: стадия → следующий шаг, минимальные механические проверки
 * и текст контекстной секции системного промпта.
 *
 * Файл на диске — источник истины. Стадию считает одна чистая функция
 * stageFromFiles (lib/state.js): её используют и команды, и синхронная секция.
 */

import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { checkReport, checkReportCoverage, checkSpec, checkTasks } from './checks.js'
import { deriveStage, draftReasonsFromFiles, normalizeStage, specFiles, STAGES } from './state.js'
import { nextStepFor } from './stage-message.js'

/** Пять стадий жизненного цикла: роутер отдаёт их же, что и состояние спеки. */
export { STAGES }

/** У не-quick спеки работы начинаются только по полному плану (FR-005). */
const PLAN_ARTIFACTS = 'нет technical-considerations.md или tasks.md'

/**
 * Инвариант «одна стадия — одна команда» (FR-003 спеки 024): у каждой из пяти
 * стадий ровно один рычаг, и он называется в `/dspec`, в панели и в текстах
 * отказа. `draft` закрывается планом, `ready`/`working` — build, `review` —
 * accept, `done` — правкой обычным текстом (замечанием).
 */
export const STAGE_COMMAND = {
  draft: '/dspec plan',
  ready: '/dspec build',
  working: '/dspec build',
  review: '/dspec accept',
  done: '/dspec <замечание>',
}

/** Команда стадии; неизвестная стадия — подсказка `/dspec`. */
export function commandForStage(stage) {
  return STAGE_COMMAND[normalizeStage(stage)] ?? '/dspec'
}

/** Команда внутреннего шага: шаг `draft` — план, остальные → команда стадии.
 * `tech` и `tasks` — старые имена шага, они тоже ведут к плану. */
const STEP_STAGE = { plan: 'draft', spec: 'draft', tech: 'draft', tasks: 'draft', gate1: 'ready', implement: 'working', verify: 'working', gate2: 'review', done: 'done' }

/** Команда для шага `nextStep`/`nextStepFor`: одна таблица на все подсказки.
 * Незнакомый шаг не угадывается: normalizeStage свёл бы его к `draft` и выдал
 * бы `/dspec plan` за рычаг чужого шага. */
export function commandForStep(step) {
  const stage = STEP_STAGE[String(step)]
  return stage === undefined ? '/dspec' : commandForStage(stage)
}

export const NEXT_STEPS = {
  // draft закрывается одной командой — `/dspec plan` (FR-003 спеки 024):
  // «правка текстом» рычагом не была, команду приходилось угадывать. Шаг
  // остаётся `spec`: это шаг планирования, команду называет `commandForStep`.
  draft: { step: 'spec', text: 'дописать план — /dspec plan (техрешение и задачи по спеке)' },
  ready: { step: 'gate1', text: 'гейт Г1 и запуск работ: /dspec build' },
  working: { step: 'implement', text: 'реализация и проверка AC: /dspec build' },
  review: { step: 'gate2', text: 'гейт Г2: принять результат через /dspec accept' },
  done: { step: 'done', text: 'спека закрыта; правка — /dspec <замечание>' },
}

/**
 * Чего не хватает для плана и почему: отсутствующие артефакты и проблемы
 * проверок `functional-spec.md` и `tasks.md` с именем файла — один источник
 * для сообщения `plan`, ответа `/dspec plan` и отказа `/dspec build`
 * (AC-005, AC-007 спеки 024).
 *
 * @param {object} files — результат `specFiles`.
 * @returns {{ missing: string[], problems: string[] }}
 */
export function specGaps(files = {}) {
  const info = files ?? {}
  const missing = Array.isArray(info.missingPlan) ? info.missingPlan.filter((file) => typeof file === 'string' && file !== '') : []
  const specProblems = Array.isArray(info.specProblems) ? info.specProblems : []
  const tasksProblems = Array.isArray(info.tasksProblems) ? info.tasksProblems : []
  // Проблема отсутствующего файла уже названа списком отсутствующих: второй
  // раз она сказала бы то же самое другими словами.
  const fails = [
    ...(info.hasSpec === false ? [] : specProblems.map((problem) => `functional-spec.md: ${problem}`)),
    ...(info.hasTasks === false ? [] : tasksProblems.map((problem) => `tasks.md: ${problem}`)),
  ]
  return { missing, problems: fails }
}

/**
 * Обёртка над deriveStage: стадия по файлам и сохранённому состоянию.
 * Синхронная — файлы читаются с диска без ожидания.
 */
export function stageOf(specDir, state = {}) {
  return deriveStage(specDir, state ?? {})
}

/**
 * Следующий внутренний шаг для стадии.
 * @param {string} stage — стадия из deriveStage.
 * @returns {{ step: string, text: string }}
 */
export function nextStep(stage) {
  return NEXT_STEPS[normalizeStage(stage)] ?? { step: 'done', text: `неизвестная стадия ${String(stage)}` }
}

/**
 * Что делает `/dspec build` на текущей стадии.
 * Команда идемпотентна: продолжает с того места, где остановились,
 * поэтому отдельные команды implement/verify/approve не нужны.
 *
 * @param {string} stage — стадия из deriveStage.
 * @returns {{ action: 'blocked'|'approve'|'implement'|'done', text: string }}
 */
export function buildStep(stage, quick = false, missing = [], problems = []) {
  switch (normalizeStage(stage)) {
    case 'draft': {
      // quick: техспеки и слайсов нет по замыслу — запускаем работы по AC.
      if (quick) return { action: 'approve', text: 'quick: проверка спеки, работы и проверка по AC' }
      // Отказ называет конкретную причину и команду (AC-007 спеки 024): общее
      // «артефакты не сходятся» не говорило, что чинить и чем.
      const gaps = Array.isArray(missing) ? missing.filter((file) => typeof file === 'string' && file !== '') : []
      const fails = Array.isArray(problems) ? problems.filter((problem) => typeof problem === 'string' && problem !== '') : []
      const reason = gaps.length > 0
        ? `нет ${gaps.join(', ')}`
        : (fails.length > 0 ? fails[0] : `нужен ${PLAN_ARTIFACTS}`)
      return { action: 'blocked', text: `артефакты неполные: ${reason} — сначала /dspec plan, работы не начинаются` }
    }
    case 'ready':
      return { action: 'approve', text: 'проверки артефактов, одобрение объёма, реализация и проверка' }
    case 'working':
      return { action: 'implement', text: 'реализация по слайсам и проверка' }
    case 'review':
      return { action: 'done', text: 'результат проверен — дальше /dspec accept' }
    case 'done':
      return { action: 'done', text: 'спека закрыта — правка текстом откроет её заново' }
    default:
      return { action: 'blocked', text: `неизвестная стадия ${String(stage)}` }
  }
}

/**
 * Стадия с приоритетом готового отчёта: если verification-report.md есть И все
 * задачи в tasks.md закрыты, стадия — review (кроме done, который задан явно).
 * Пока задачи открыты, отчёт не повышает стадию: иначе панель предлагает
 * приёмку при незакрытых задачах.
 * Чистая функция: одна логика в командах и в контекстной секции.
 *
 * @param {string} stage — стадия из deriveStage.
 * @param {boolean} hasReport — существует ли verification-report.md.
 * @param {boolean} [tasksDone] — все ли задачи/слайсы отмечены `[x]`.
 * @returns {string}
 */
export function stageWithReport(stage, hasReport, tasksDone = true) {
  const current = normalizeStage(stage)
  if (!hasReport || tasksDone !== true || current === 'done') return current
  return 'review'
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

/**
 * Проверка по замыслу пропущенного файла (quick): проверять нечего.
 * У пустого элемента `skipped: true` — содержимое тоже проверено.
 */
function skippedCheck() {
  return { ok: true, problems: [], skipped: true }
}

/**
 * Проверка отсутствующего артефакта, который план требует (FR-005).
 * Молчаливый пропуск здесь и был багом: без `tasks.md` и техспеки работы
 * одобрялись. quick-спека живёт без них по замыслу — там проверка пропускается.
 */
function missingCheck(file) {
  return { ok: false, problems: [`нет файла ${file}`], missing: true }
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
 * Отсутствующий файл — проблема, а не тишина: `ready` и `/dspec build` без
 * техспеки и `tasks.md` невозможны (FR-005, AC-010). Исключение — quick-спека
 * (`options.quick`): у неё этих файлов нет по замыслу, проверка пропускается
 * (`skipped: true`). Покрытие отчёта без спеки или отчёта проверять не на чем.
 *
 * @param {string} specDir — каталог спеки.
 * @param {{ requireEvidence?: boolean, quick?: boolean }} [options] — requireEvidence: false при evidence=off.
 * @returns {Promise<{ spec: object, tasks: object, report: object, coverage: object }>}
 */
export async function checksFor(specDir, options = {}) {
  const [specText, tasksText, reportText] = await Promise.all([
    readIfExists(path.join(specDir, 'functional-spec.md')),
    readIfExists(path.join(specDir, 'tasks.md')),
    readIfExists(path.join(specDir, 'verification-report.md')),
  ])
  // Отсутствующий tasks.md у quick-спеки — по замыслу: проверять нечего.
  const taskCheck = tasksText !== null
    ? checkTasks(tasksText, specText ?? '')
    : (options.quick === true ? skippedCheck() : missingCheck('tasks.md'))

  return {
    spec: specText === null ? missingCheck('functional-spec.md') : checkSpec(specText),
    // Покрытие FR проверяется по тексту спеки; если её нет, checkTasks скажет об этом.
    tasks: taskCheck,
    report: reportText === null ? skippedCheck() : checkReport(reportText, options),
    coverage:
      specText === null || reportText === null
        ? skippedCheck()
        : checkReportCoverage(reportText, specText),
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
  let state = readStateSync(workspace, stateFile)
  if (typeof state.spec !== 'string' || state.spec === '') return ''

  const specDir = path.resolve(workspace, specsDir, state.spec)
  if (!existsSync(specDir)) return ''
  // Рабочие поля теперь в каталоге спеки; файл сессии хранит только указатель.
  try {
    const saved = JSON.parse(readFileSync(path.join(specDir, 'state.json'), 'utf8'))
    if (saved !== null && typeof saved === 'object') state = { ...state, ...saved }
  } catch {
    // нет файла или битый — работаем с указателем
  }

  // deriveStage синхронный, стадия уже с приоритетом готового отчёта:
  // одна машина стадий в командах и в секции промпта.
  const stage = deriveStage(specDir, state)
  // Причину черновика называем точно: незаполненный шаблон спеки, открытый
  // вопрос к пользователю, провалившаяся проверка задач или неполный план —
  // этап spec. Порядок причин общий с панелью (`draftReasonsFromFiles`).
  const files = stage === 'draft' ? specFiles(specDir, state) : undefined
  const reason = files === undefined ? '' : draftReasonsFromFiles(files)[0] ?? ''
  const missingPlan = files === undefined ? [] : specGaps(files).missing
  const next = files === undefined
    ? nextStep(stage)
    : nextStepFor(stage, files.specOk, files.hasOpenQuestions, missingPlan)
  // Неполный план шаг уже назвал сам (FR-001 спеки 023): вторая копия причины
  // сказала бы одно и то же дважды. Прочие причины остаются в скобках.
  const planOnly = missingPlan.length > 0 && (files.hasOpenQuestions !== true || reason.startsWith('план неполный'))
  const nextText = reason === '' || planOnly ? next.text : `${next.text} (причина: ${reason})`
  const relative = path.relative(workspace, specDir).split(path.sep).join('/')
  const warning = modelWarning(input.model, input.recommended)

  return [
    '## dspec: активная спека',
    '',
    `- Спека: \`${relative}\` · стадия \`${stage}\`.`,
    `- Следующий шаг: ${nextText}.`,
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
