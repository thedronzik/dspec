/**
 * Состояние dspec: каталоги спек, активная спека, конфиг.
 * Источник истины — файлы в рабочем каталоге; никакого скрытого состояния в памяти.
 */

import { readdir, readFile, writeFile, mkdir, stat, rename } from 'node:fs/promises'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { nextIndex, slugify } from './slug.js'
import { specStatusOf } from './status-ui.js'
import { hasOpenCheckbox, parseSlices, parseTasks } from './markdown.js'
import { checkSpec, checkTasks, openQuestions } from './checks.js'

export const SPEC_DIR_RE = /^(\d+)-(.+)$/

/** Пять стадий жизненного цикла спеки: одна сущность вместо «стадия + статус». */
export const STAGES = ['draft', 'ready', 'working', 'review', 'done']

/**
 * Старые значения стадий и их место в пяти стадиях.
 * `reopened` отдельной стадии больше не имеет: правка возвращает в `ready`.
 */
export const STAGE_MIGRATION = {
  draft: 'draft',
  planned: 'draft',
  sliced: 'ready',
  reopened: 'ready',
  approved: 'working',
  implemented: 'working',
  verified: 'review',
  completed: 'done',
}

/** Каноническая стадия: неизвестное и пустое значение — `draft`. */
export function normalizeStage(stage) {
  const value = String(stage ?? '').trim()
  if (STAGES.includes(value)) return value
  return Object.hasOwn(STAGE_MIGRATION, value) ? STAGE_MIGRATION[value] : 'draft'
}

async function isDir(target) {
  try {
    return (await stat(target)).isDirectory()
  } catch {
    return false
  }
}
/** Спеки в каталоге: служебные (_archive, .git) пропускаются. */
export async function listSpecs(root) {
  if (!(await isDir(root))) return []
  const entries = await readdir(root, { withFileTypes: true })
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_') && !entry.name.startsWith('.'))
    .map((entry) => ({ entry, match: SPEC_DIR_RE.exec(entry.name) }))
    .filter(({ match }) => match !== null)
    .map(({ match }) => ({ id: match[1], slug: match[2], dir: match[0] }))
    .sort((a, b) => Number(a.id) - Number(b.id) || a.dir.localeCompare(b.dir))
}
/**
 * Состояние с канонической стадией: старое значение заменяется на своё место
 * в пяти стадиях при каждом чтении (общий state, сессия, спека).
 */
export function normalizeState(state) {
  if (state === null || typeof state !== 'object') return {}
  if (!('stage' in state)) return state
  return { ...state, stage: normalizeStage(state.stage) }
}

/** Прочитать состояние: { spec, stage, approvedAt, approvalHash, cr }. */
export async function readState(workspace, stateFile) {
  const file = path.resolve(workspace, stateFile)
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    return typeof parsed === 'object' && parsed !== null ? normalizeState(parsed) : {}
  } catch {
    return {}
  }
}
export async function writeState(workspace, stateFile, state) {
  const file = path.resolve(workspace, stateFile)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
}
/** Настройки: дефолты плагина (base) + .dspec/config.json. */
export async function readConfig(workspace, configFile, base) {
  const file = path.resolve(workspace, configFile)
  let local = {}
  try {
    local = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    local = {}
  }
  return { ...(base ?? {}), ...local }
}
export async function writeConfig(workspace, configFile, patch) {
  const file = path.resolve(workspace, configFile)
  const current = existsSync(file) ? JSON.parse(await readFile(file, 'utf8')) : {}
  const next = { ...current, ...patch }
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return next
}

/**
 * Создать каталог спеки и записать скелет functional-spec.md из шаблона.
 * @param {string} [slugOverride] — готовый слаг (ссылка на задачу трекера), минуя slugify.
 * Возвращает { id, dir, specDir, created }.
 */
export async function createSpec(workspace, specsDir, topic, template, slugOverride = '') {
  const root = path.resolve(workspace, specsDir)
  await mkdir(root, { recursive: true })
  const specs = await listSpecs(root)
  const id = nextIndex(specs.map((spec) => spec.id))
  const slug = slugOverride === '' ? slugify(topic, `spec-${id}`) : slugOverride
  const dir = `${id}-${slug}`
  const specDir = path.join(root, dir)
  await mkdir(specDir, { recursive: true })
  const now = new Date().toISOString().slice(0, 10)
  const body = template
    .replaceAll('{{ID}}', id)
    .replaceAll('{{SLUG}}', slug)
    .replaceAll('{{TOPIC}}', topic)
    .replaceAll('{{DATE}}', now)
  await writeFile(path.join(specDir, 'functional-spec.md'), body, 'utf8')
  return { id, dir, specDir, created: true }
}

/** Чистое состояние при переключении: без чужих стадий и одобрений. */
export function stateForSpec(spec) {
  return { spec, createdAt: new Date().toISOString() }
}
/**
 * Все задачи и слайсы отмечены `[x]`/`[-]`: пустой файл или хотя бы один `[ ]` — нет.
 * Разбор задач общий с `parseSlices` (`markdown.js`), поэтому quick-файл из
 * `- [ ] T-001 …` без заголовка `Slice N` считается так же, как со слайсами.
 * Нужен стадиям: отчёт без закрытых задач не делает спеку проверенной.
 */
export function allTasksDone(tasksText) {
  const { slices } = parseSlices(tasksText)
  // Нужен хотя бы один пункт задач/слайсов: пустой файл — не «готово»; открытый
  // чекбокс в любом месте (включая заголовок слайса) держит гейт.
  if (slices.length === 0 && parseTasks(tasksText).length === 0) return false
  if (hasOpenCheckbox(tasksText)) return false
  return /^\s*[-*]\s*\[[xX-]\]/m.test(String(tasksText ?? ''))
}

/**
 * Отчёт проверки свежий: файл есть и он не старше отметки `reportStaleAt`.
 * Сброс одобрения больше не удаляет отчёт (иначе после правки артефактов
 * пропадает готовое доказательство и спека не может дойти до приёмки):
 * он помечает отчёт устаревшим, а стадия опирается только на свежий файл.
 *
 * Сравнение нестрогое (`mtimeMs >= staleAt`, AC-008): отчёт, записанный в том
 * же прогоне, что и отметка, — может быть, в ту же миллисекунду, — от него не
 * устаревает. Иначе build на закрытых задачах оставлял бы спеку в `working`.
 */
export function reportIsFresh(specDir, state = {}) {
  const file = path.join(specDir, 'verification-report.md')
  if (!existsSync(file)) return false
  const staleAt = Date.parse(String(state?.reportStaleAt ?? ''))
  if (!Number.isFinite(staleAt)) return true
  try {
    return statSync(file).mtimeMs >= staleAt
  } catch {
    return false
  }
}
/**
 * Остались ли в задачах незакрытые работы (хоть один `[ ]` не в заголовке).
 * Нет `tasks.md` — работ в файле нет: quick-спека живёт без задач.
 */
function hasOpenWork(tasksText) {
  return String(tasksText ?? '').split(/\r?\n/).some((line) => /^\s*[-*]\s*\[\s\]\s+\S/u.test(line))
}

/**
 * Готовность артефактов (FR-003, FR-005, спека 021): спека, план и проверки.
 * quick-спека живёт без техспеки и `tasks.md` — ей нужна только прошедшая
 * проверку спека без открытых вопросов. У обычной спеки `ready` требует всё:
 * техрешение, задачи и прошедшие проверки задач; без любого из них — `draft`,
 * и `/dspec build` работы не начинает.
 */
function artifactsReady({ quick = false, hasTasks = false, hasTech = false, specOk = false, tasksOk = false, hasOpenQuestions = false } = {}) {
  if (!specOk || hasOpenQuestions) return false
  if (quick) return true
  return hasTech && hasTasks && tasksOk
}

/**
 * Стадия по сохранённому состоянию и признакам файлов — чистые данные без fs.
 * Её используют команды (deriveStage) и синхронная секция системного промпта.
 *
 * `draft` и `ready` различает готовность артефактов, а не имя файла: `ready` —
 * functional-spec.md проходит `checkSpec`, техспека на месте, tasks.md проходит
 * `checkTasks` и нет открытых `[NEEDS CLARIFICATION: …]`; у quick техспеки и
 * задач нет по замыслу. Иначе `draft`, и `/dspec build` работы не начинает.
 * Дальше ready (ждёт Г1) → working (объём одобрен) → review (задачи закрыты,
 * отчёт свежий) → done. Отдельной стадии `reopened` нет: правка возвращает в
 * пересчёт по файлам.
 *
 * @param {{ state?: object, quick?: boolean, hasTasks?: boolean, hasTech?: boolean,
 *   hasReport?: boolean, tasksText?: string, reportFresh?: boolean, specStatus?: string,
 *   specOk?: boolean, tasksOk?: boolean, hasOpenQuestions?: boolean }} input
 * @returns {'draft'|'ready'|'working'|'review'|'done'}
 */
export function stageFromFiles({
  state = {}, quick = false, hasTasks = false, hasTech = false, hasReport = false, tasksText = '',
  reportFresh = true, specStatus = '', specOk = false, tasksOk = false, hasOpenQuestions = false,
} = {}) {
  const stage = normalizeStage(state?.stage)
  // done — решение человека (accept), оно сильнее особенностей текста; закрытая
  // спека хранит признак в артефакте — состояние сессии можно потерять.
  if (stage === 'done' || specStatus === 'Completed') return 'done'
  if (stage === 'review') return 'review'
  const tasksDone = allTasksDone(tasksText)
  // review — только когда отчёт свежий И работы закрыты; иначе работы идут.
  // quick живёт без задач: свежий отчёт с проверкой AC и есть его закрытие.
  // Не-quick закрывает работы только по своему плану: нужны и техспека, и
  // задачи, и все они закрыты. Без любого из них сравнивать не с чем —
  // свежий отчёт не даёт review (AC-009, спека 021).
  const reviewed = hasReport && reportFresh
    && (quick ? (tasksDone || !hasTasks) : (hasTech && hasTasks && tasksDone))
  if (stage === 'working') return reviewed ? 'review' : 'working'
  const ready = artifactsReady({ quick, hasTasks, hasTech, specOk, tasksOk, hasOpenQuestions })
  if (ready) return reviewed && tasksDone ? 'review' : 'ready'
  // Свежий отчёт закрывает работы только там, где им нечего подтверждать:
  // у quick — по AC, у обычной спеки — по закрытым задачам плана. Неполный
  // план держит `draft`, даже если в каталоге лежит отчёт (AC-009).
  return reviewed ? 'review' : 'draft'
}

/**
 * Чего не хватает для `ready` и для запуска работ: у quick — ничего,
 * у обычной спеки — техспека и `tasks.md`. Порядок фиксирован: по нему же
 * объясняются причина `draft` в панели и отказ `/dspec build` (AC-010, AC-014).
 * @param {{ quick?: boolean, hasTasks?: boolean, hasTech?: boolean }} files
 * @returns {string[]} имена отсутствующих артефактов; пусто — план полный.
 */
export function missingPlanArtifacts({ quick = false, hasTasks = false, hasTech = false } = {}) {
  if (quick) return []
  return [
    ...(hasTech ? [] : ['technical-considerations.md']),
    ...(hasTasks ? [] : ['tasks.md']),
  ]
}

/** Строка для провалившейся проверки: файла нет — это и есть проблема. */
function missingFileProblem(file) {
  return { ok: false, problems: [`нет файла ${file}`] }
}

/** Проверка, которую пропускаем: файла нет, и по замыслу он не нужен (quick). */
function skippedCheck() {
  return { ok: true, problems: [], skipped: true }
}

/** Маркер quick-спеки в functional-spec.md: его пишет plan для мелких правок. */
const QUICK_MARKER_RE = /^[ \t]*[-*][ \t]*\*\*Mode:\*\*[ \t]*quick\b/mi

/** Прочитать текст файла синхронно или пустую строку: стадия не может ждать. */
function readTextSync(file) {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

/**
 * Признаки файлов спеки для stageFromFiles: наличие, тексты и готовность.
 * Тексты читаются здесь же один раз: по ним считаются и стадия, и проверки
 * (FR-003), иначе пришлось бы перечитывать файлы синхронно второй раз.
 *
 * Режим quick берётся из маркера `- **Mode:** quick` в спеке (его пишет plan)
 * либо из `state.mode` записи: у quick-спеки техспеки и `tasks.md` нет по
 * замыслу, и их отсутствие — не провал плана (FR-005).
 *
 * @param {string} specDir — каталог спеки.
 * @param {{ mode?: string }} [specState] — рабочее состояние спеки (её state.json).
 */
export function specFiles(specDir, specState = {}) {
  const has = (file) => existsSync(path.join(specDir, file))
  const hasSpec = has('functional-spec.md')
  const hasTasks = has('tasks.md')
  const hasTech = has('technical-considerations.md')
  // Отсутствующий файл — пустой текст: проверка скажет, чего не хватает.
  const specText = readTextSync(path.join(specDir, 'functional-spec.md'))
  const tasksText = readTextSync(path.join(specDir, 'tasks.md'))
  const quick = String(specState?.mode ?? '') === 'quick' || QUICK_MARKER_RE.test(specText)
  const missing = missingPlanArtifacts({ quick, hasTasks, hasTech })
  // Проблемы нужны панели и секции промпта: ими объясняется причина `draft`
  // в фиксированном порядке (AC-016), а не общим «спека не заполнена».
  const specCheck = hasSpec ? checkSpec(specText, { file: 'functional-spec.md' }) : missingFileProblem('functional-spec.md')
  const tasksCheck = !hasTasks ? (quick ? skippedCheck() : missingFileProblem('tasks.md')) : checkTasks(tasksText, specText, { file: 'tasks.md' })
  return {
    quick,
    // Файла спеки может не быть вовсе: это отдельная причина `draft`,
    // которую панель называет раньше неполного плана.
    hasSpec,
    hasTasks,
    hasTech,
    hasReport: has('verification-report.md'),
    tasksText,
    // Признак завершения живёт в артефакте, а не только в состоянии сессии.
    specStatus: hasSpec ? specStatusOf(specText) : '',
    // Готовность: та же проверка, что у Г1, плюс открытые вопросы к пользователю.
    specOk: hasSpec && specCheck.ok,
    // Отсутствующий `tasks.md` у не-quick спеки — проблема, а не пропуск проверки.
    tasksOk: tasksCheck.ok,
    hasOpenQuestions: openQuestions(specText).length > 0,
    // Чего не хватает для плана: имена файлов, пусто у полного плана и у quick.
    missingPlan: missing,
    specProblems: Array.isArray(specCheck.problems) ? [...specCheck.problems] : [],
    tasksProblems: Array.isArray(tasksCheck.problems) ? [...tasksCheck.problems] : [],
  }
}

/**
 * Причины `draft` в фиксированном порядке (AC-016): открытые вопросы, затем
 * первая проблема `tasks.md`, затем спека. Неполный план — это тоже спека:
 * без техспеки или `tasks.md` `ready` не бывает (FR-005).
 * @param {object} files — результат specFiles.
 * @returns {string[]} причины; у готовой спеки пусто.
 */
export function draftReasonsFromFiles(files = {}) {
  const info = files ?? {}
  const reasons = []
  if (info.hasOpenQuestions === true) reasons.push('есть открытые вопросы к пользователю')
  // Проблема `tasks.md` — только у существующего файла: отсутствующий называет
  // неполный план ниже, иначе одна причина звучала бы дважды.
  if (info.quick !== true && info.hasTasks === true && info.tasksOk === false) {
    const problems = Array.isArray(info.tasksProblems) ? info.tasksProblems : []
    reasons.push(problems.length > 0 ? `tasks.md: ${problems[0]}` : 'tasks.md не проходит проверку')
  }
  const missing = Array.isArray(info.missingPlan) ? info.missingPlan : []
  const specProblems = Array.isArray(info.specProblems) ? info.specProblems : []
  if (missing.length > 0) {
    reasons.push(`план неполный: нет ${missing.join(', ')}`)
  } else if (info.specOk === false) {
    const problem = specProblems[0] ?? 'спека не проходит проверку'
    reasons.push(problem.startsWith('functional-spec.md:') ? problem : `functional-spec.md: ${problem}`)
  }
  return reasons
}

/** Определить стадию по файлам и сохранённому состоянию. */
export function deriveStage(specDir, state = {}) {
  const saved = normalizeState(state ?? {})
  return stageFromFiles({
    state: saved,
    ...specFiles(specDir, saved),
    reportFresh: reportIsFresh(specDir, saved),
  })
}
/**
 * Отметить спеку закрытой в самом артефакте: `Status: Completed`.
 * Вызывается только приёмкой (accept); false — если файла нет.
 */
export async function markSpecCompleted(specDir) {
  const file = path.join(specDir, 'functional-spec.md')
  try {
    const text = await readFile(file, 'utf8')
    if (!/^- \*\*Status:\*\*/m.test(text)) return false
    const next = text.replace(/^- \*\*Status:\*\*.*$/m, '- **Status:** Completed')
    if (next !== text) await writeFile(file, next, 'utf8')
    return true
  } catch {
    return false
  }
}
/*
 * Файлы состояния спеки и сессии живут в `spec-state.js`: он читает стадии и
 * запись общего state отсюда, поэтому обратный импорт. Реэкспорт сохраняет
 * прежние импорты (`readSessionState`, `writeSessionState` и другие).
 */
export * from './spec-state.js'

/** Найти спеку по номеру, слагу или фрагменту. */
export function matchSpec(specs, query) {
  const needle = String(query ?? '').trim().toLowerCase()
  if (needle === '') return undefined
  return (
    specs.find((spec) => spec.dir.toLowerCase() === needle) ??
    specs.find((spec) => spec.id === needle) ??
    specs.find((spec) => spec.slug.toLowerCase() === needle) ??
    specs.find((spec) => spec.slug.toLowerCase().startsWith(needle)) ??
    specs.find((spec) => spec.dir.toLowerCase().includes(needle))
  )
}
