/**
 * Состояние dspec: каталоги спек, активная спека, конфиг.
 * Источник истины — файлы в рабочем каталоге; никакого скрытого состояния в памяти.
 */

import { readdir, readFile, writeFile, mkdir, stat } from 'node:fs/promises'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { nextIndex, slugify } from './slug.js'
import { hasOpenCheckbox, parseSlices, parseTasks } from './markdown.js'

export const SPEC_DIR_RE = /^(\d+)-(.+)$/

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

/** Прочитать состояние: { spec, stage, approvedAt, approvalHash, cr }. */
export async function readState(workspace, stateFile) {
  const file = path.resolve(workspace, stateFile)
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    return typeof parsed === 'object' && parsed !== null ? parsed : {}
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
 * Стадия по сохранённому состоянию и признакам файлов — чистые данные без fs.
 * Её используют команды (deriveStage) и синхронная секция системного промпта.
 *
 * draft → planned → sliced → approved → implemented → verified → completed;
 * reopened ставится правкой после одобрения и сбрасывается следующей командой.
 */
export function stageFromFiles({
  state = {},
  hasTasks = false,
  hasTech = false,
  hasReport = false,
  tasksText = '',
  reportFresh = true,
} = {}) {
  // completed — решение человека (accept), оно сильнее особенностей текста.
  if (state.stage === 'completed') return 'completed'
  if (state.stage === 'reopened') return 'reopened'
  const tasksDone = allTasksDone(tasksText)
  const reportUsable = hasReport && reportFresh
  if (state.stage === 'approved') {
    const implemented = hasTasks && /^\s*- \[x\]/m.test(tasksText)
    if (!implemented) return 'approved'
    // Отчёт при незакрытых задачах не поднимает стадию: сначала работы.
    return reportUsable && tasksDone ? 'verified' : 'implemented'
  }
  if (reportUsable) {
    // verified — только когда отчёт свежий И задачи закрыты; иначе работы
    // продолжаются, иначе панель предлагает приёмку при «44/45».
    if (tasksDone) return 'verified'
    return hasTasks && /^\s*- \[x\]/m.test(tasksText) ? 'implemented' : 'sliced'
  }
  if (hasTasks) return 'sliced'
  if (hasTech) return 'planned'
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
  }
}

/** Определить стадию по файлам и сохранённому состоянию. */
export function deriveStage(specDir, state = {}) {
  return stageFromFiles({
    state: state ?? {},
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

/** Безопасное имя файла состояния сессии. */
export function safeSessionId(sessionId) {
  const safe = String(sessionId ?? '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120)
  return safe === '' || safe === '.' || safe === '..' ? 'default' : safe
}

/** Путь файла состояния сессии. */
export function sessionStatePath(workspace, sessionId) {
  return path.resolve(workspace, '.dspec', 'sessions', `${safeSessionId(sessionId)}.json`)
}

/** Все сохранённые состояния сессий: [{ file, state }]. */
export async function sessionStates(workspace) {
  const dir = path.resolve(workspace, '.dspec', 'sessions')
  let names = []
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  const out = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const file = path.join(dir, name)
    try {
      out.push({ file, state: JSON.parse(await readFile(file, 'utf8')) })
    } catch {
      // битый файл пропускаем
    }
  }
  return out
}

/** Прочитать состояние сессии; при отсутствии — общий state. */
export async function readSessionState(workspace, config, sessionId) {
  if (!sessionId) return readState(workspace, config.stateFile)
  const ownRel = path.relative(workspace, sessionStatePath(workspace, sessionId)).split(path.sep).join('/')
  const own = await readState(workspace, ownRel)
  if (Object.keys(own).length > 0) return own
  return readState(workspace, config.stateFile)
}

/** Записать состояние сессии; без id — общий state. */
export async function writeSessionState(workspace, config, sessionId, name, state) {
  if (!sessionId) return writeState(workspace, config.stateFile, state)
  const file = sessionStatePath(workspace, sessionId)
  const next = { ...state, session: { id: sessionId, name: name ?? state.session?.name ?? '' } }
  await mkdir(path.dirname(file), { recursive: true })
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
