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
  const tasks = parseTasks(tasksText)
  // Нужен хотя бы один пункт задач/слайсов: пустой файл — не «готово».
  if (slices.length === 0 && tasks.length === 0) return false
  // Открытый чекбокс в любом месте (включая заголовок слайса) держит гейт,
  // как в прежней регулярке: задачи T-NNN — не единственные пункты файла.
  if (hasOpenCheckbox(tasksText)) return false
  return /^\s*[-*]\s*\[[xX-]\]/m.test(String(tasksText ?? ''))
}

/**
 * Отчёт проверки свежий: файл есть и он новее отметки `reportStaleAt`.
 * Сброс одобрения больше не удаляет отчёт (иначе после правки артефактов
 * пропадает готовое доказательство и спека не может дойти до приёмки):
 * он помечает отчёт устаревшим, а стадия опирается только на свежий файл.
 */
export function reportIsFresh(specDir, state = {}) {
  const file = path.join(specDir, 'verification-report.md')
  if (!existsSync(file)) return false
  const staleAt = Date.parse(String(state?.reportStaleAt ?? ''))
  if (!Number.isFinite(staleAt)) return true
  try {
    return statSync(file).mtimeMs > staleAt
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
 * Стадия по сохранённому состоянию и признакам файлов — чистые данные без fs.
 * Её используют команды (deriveStage) и синхронная секция системного промпта.
 *
 * draft (нет задач) → ready (есть tasks.md, ждёт Г1) → working (объём одобрен,
 * работы идут) → review (задачи закрыты, отчёт свежий) → done (принято).
 * Отдельной стадии `reopened` нет: правка возвращает в ready.
 */
export function stageFromFiles({
  state = {},
  hasTasks = false,
  hasTech = false,
  hasReport = false,
  tasksText = '',
  reportFresh = true,
  specStatus = '',
} = {}) {
  const stage = normalizeStage(state?.stage)
  // done — решение человека (accept), оно сильнее особенностей текста.
  if (stage === 'done') return 'done'
  // Закрытая спека хранит признак в артефакте: состояние сессии можно потерять.
  if (specStatus === 'Completed') return 'done'
  if (stage === 'review') return 'review'
  const tasksDone = allTasksDone(tasksText)
  // review — только когда отчёт свежий И задачи закрыты; иначе работы идут.
  // Спека без tasks.md (quick) закрывает работы, как только отчёт свежий.
  const reviewed = hasReport && reportFresh && (tasksDone || !hasTasks)
  if (stage === 'working') {
    // Одобрено, задачи закрыты (свежий отчёт нужен) — приёмка; иначе работы идут.
    return reviewed ? 'review' : 'working'
  }
  if (hasTasks) {
    // Не пустой файл — работы запланированы: ready без отчёта, review с ним.
    if (tasksText.trim() === '') return 'draft'
    // Работы шли по закрытым задачам, но решение собрали заново: свежий отчёт
    // и закрытые задачи возвращают спеку к приёмке без повторного Г1.
    return reviewed && tasksDone ? 'review' : 'ready'
  }
  // quick: задач нет, но свежий отчёт с проверкой AC закрывает работы.
  if (reviewed) return 'review'
  // Задач нет (quick или пустой файл): работы не начаты — draft.
  return 'draft'
}

/** Признаки файлов спеки для stageFromFiles. */
export function specFiles(specDir) {
  const has = (file) => existsSync(path.join(specDir, file))
  return {
    hasTasks: has('tasks.md'),
    hasTech: has('technical-considerations.md'),
    hasReport: has('verification-report.md'),
    tasksText: has('tasks.md') ? readFileSync(path.join(specDir, 'tasks.md'), 'utf8') : '',
    // Признак завершения живёт в артефакте, а не только в состоянии сессии.
    specStatus: has('functional-spec.md') ? specStatusOf(readFileSync(path.join(specDir, 'functional-spec.md'), 'utf8')) : '',
  }
}

/** Определить стадию по файлам и сохранённому состоянию. */
export function deriveStage(specDir, state = {}) {
  return stageFromFiles({
    state: normalizeState(state ?? {}),
    ...specFiles(specDir),
    reportFresh: reportIsFresh(specDir, state),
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
/**
 * Файлы состояния спеки и сессии живут в `spec-state.js` (читают `state.js`,
 * поэтому обратный импорт). Реэкспорт сохраняет прежние импорты.
 */
export * from './spec-state.js'
import {
  readSpecState,
  safeSessionId,
  sessionStatePath,
  sessionStates,
  writeSpecState,
} from './spec-state.js'

/** Каталог спеки из состояния: undefined, если каталога нет. */
function specDirOfState(workspace, config, spec) {
  if (typeof spec !== 'string' || spec === '') return undefined
  const dir = path.resolve(workspace, config.specsDir ?? 'context/spec', spec)
  return existsSync(dir) ? dir : undefined
}
/** Рабочие поля состояния спеки: по ним legacy отличается от одного указателя. */
const WORKING_STATE_FIELDS = ['stage', 'approvedAt', 'acceptedAt']

/**
 * Состояние хранит работу по спеке, а не только указатель `{ spec, session }`.
 * Проверяется для пяти стадий, поэтому `stage: 'draft'` — тоже рабочие данные:
 * иначе явное «черновик» терялось бы как пустой указатель (`'draft'` истинен).
 */
export function hasWorkingState(state) {
  if (state === null || typeof state !== 'object') return false
  return WORKING_STATE_FIELDS.some((field) => state[field] !== undefined && state[field] !== '' && state[field] !== null)
}
/** Рабочие поля состояния (без `spec`/`session`): только их и можно переносить. */
function workingFieldsOf(state) {
  const patch = { ...(state ?? {}) }
  delete patch.spec
  delete patch.session
  return patch
}
/** Поля общего `.dspec/state.json`, присваиваемые спеке со связанной сессией. */
const SHARED_STATE_FIELDS = ['cr', 'mode', 'createdAt', 'source']
/**
 * Миграция legacy-состояния целевой спеки в `<specDir>/state.json`: источники —
 * своя сессия, прочие `.dspec/sessions/*.json` и общий `.dspec/state.json`.
 * Берём записи с тем же `spec` и рабочими полями; общий state идёт последним.
 * Пишем при пустом `state.json` спеки и атомарно: непустое не перезаписываем.
 */
export async function migrateSpecState(workspace, config, spec, sessionId = '') {
  const specDir = specDirOfState(workspace, config, spec)
  if (specDir === undefined) return {}
  const saved = await readSpecState(specDir)
  if (hasWorkingState(saved)) return saved
  const own = sessionId === '' ? undefined : sessionStatePath(workspace, sessionId)
  const ownRel = own === undefined ? '' : path.relative(workspace, own).split(path.sep).join('/')
  const others = (await sessionStates(workspace))
    .filter((item) => own === undefined || path.resolve(item.file) !== own)
    .map((item) => item.state)
  const shared = config.stateFile === undefined || config.stateFile === '' ? {} : await readState(workspace, config.stateFile)
  const candidates = [...(ownRel === '' ? [] : [await readState(workspace, ownRel)]), ...others, shared]
  const legacy = candidates.find((state) => state?.spec === spec && hasWorkingState(state))
  if (legacy === undefined) return saved
  const patch = { ...saved, ...workingFieldsOf(legacy) }
  if (legacy !== shared) for (const field of SHARED_STATE_FIELDS) {
    // Общий state принадлежит другой спеке — её режим и CR чужим не переносим.
    if (shared.spec === spec && field in shared && !(field in patch)) patch[field] = shared[field]
  }
  await writeSpecState(specDir, patch)
  return patch
}
/** Прочитать состояние сессии; при отсутствии — общий state. */
export async function readSessionState(workspace, config, sessionId) {
  if (!sessionId) return readState(workspace, config.stateFile)
  const ownRel = path.relative(workspace, sessionStatePath(workspace, sessionId)).split(path.sep).join('/')
  const own = await readState(workspace, ownRel)
  if (Object.keys(own).length === 0) return readState(workspace, config.stateFile)
  const specDir = specDirOfState(workspace, config, own.spec)
  if (specDir === undefined) return own
  let saved = await readSpecState(specDir)
  if (!hasWorkingState(saved)) {
    // Миграция: старое состояние жило в файле сессии (полное, а не указатель),
    // в другой сессии или в общем state — переносим в каталог спеки.
    const migrated = await migrateSpecState(workspace, config, own.spec, sessionId)
    saved = hasWorkingState(migrated)
      ? { ...saved, ...migrated }
      : (hasWorkingState(own) ? { ...saved, ...workingFieldsOf(own) } : saved)
    if (hasWorkingState(saved)) await writeSpecState(specDir, saved)
  } else if (hasWorkingState(own)) {
    // Битый state.json спеки: полный файл сессии восстанавливает рабочие поля.
    await writeSpecState(specDir, { ...workingFieldsOf(own), ...saved })
  }
  // Слияние: рабочие поля спеки не теряют approvedAt/acceptedAt/cr/mode.
  return normalizeState({ ...own, ...saved })
}

/** Записать состояние сессии; без id — общий state. */
export async function writeSessionState(workspace, config, sessionId, name, state) {
  if (!sessionId) return writeState(workspace, config.stateFile, state)
  // Перед переключением мигрируем старое состояние из файла сессии в каталог спеки.
  const ownRel = path.relative(workspace, sessionStatePath(workspace, sessionId)).split(path.sep).join('/')
  const legacy = await readState(workspace, ownRel)
  const legacyDir = specDirOfState(workspace, config, legacy.spec)
  if (legacyDir !== undefined && Object.keys(legacy).length > 0) {
    if (Object.keys(await readSpecState(legacyDir)).length === 0) await writeSpecState(legacyDir, legacy)
  }
  const specDir = specDirOfState(workspace, config, state.spec)
  const file = sessionStatePath(workspace, sessionId)
  await mkdir(path.dirname(file), { recursive: true })
  // Пустое имя не затирает уже сохранённое: сессия без заголовка не теряет имя dspec.
  const storedName = String(state?.session?.name ?? legacy?.session?.name ?? '')
  const finalName = typeof name === 'string' && name.trim() !== '' ? name : storedName
  if (specDir !== undefined) {
    // Рабочие поля — в каталог спеки, в сессии остаётся указатель.
    // Слияние, чтобы переключение не затирало уже сохранённые отметки.
    const existing = await readSpecState(specDir)
    await writeSpecState(specDir, { ...existing, ...state })
    const pointer = {
      spec: state.spec,
      session: { id: sessionId, name: finalName },
    }
    await writeFile(file, `${JSON.stringify(pointer, null, 2)}\n`, 'utf8')
    return
  }
  const next = { ...state, session: { id: sessionId, name: finalName } }
  await writeFile(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
}

/** Найти спеку по номеру, слагу или фрагменту. */
export function matchSpec(specs, query) {  const needle = String(query ?? '').trim().toLowerCase()
  if (needle === '') return undefined
  return (
    specs.find((spec) => spec.dir.toLowerCase() === needle) ??
    specs.find((spec) => spec.id === needle) ??
    specs.find((spec) => spec.slug.toLowerCase() === needle) ??
    specs.find((spec) => spec.slug.toLowerCase().startsWith(needle)) ??
    specs.find((spec) => spec.dir.toLowerCase().includes(needle))
  )
}
