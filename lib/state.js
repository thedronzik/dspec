/**
 * Состояние dspec: каталоги спек, активная спека, конфиг.
 * Источник истины — файлы в рабочем каталоге; никакого скрытого состояния в памяти.
 */

import { readdir, readFile, writeFile, mkdir, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'

import { nextIndex, slugify } from './slug.js'

export const SPEC_DIR_RE = /^(\d+)-(.+)$/

export const DEFAULT_CONFIG = {
  evidence: 'required',
  review: 'advisory',
  slicesPerRun: 0,
  regressionSlice: false,
}

async function isDir(target) {
  try {
    return (await stat(target)).isDirectory()
  } catch {
    return false
  }
}

async function pathExists(target) {
  try {
    await stat(target)
    return true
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

/** Прочитать состояние: { spec, stage, approvedAt, approvalHash }. */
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

/** Настройки: значения из конфига плагина + .dspec/config.json. */
export async function readConfig(workspace, configFile, base) {
  const file = path.resolve(workspace, configFile)
  let local = {}
  try {
    local = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    local = {}
  }
  return { ...DEFAULT_CONFIG, ...base, ...local }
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

/**
 * Определить стадию по файлам и сохранённому состоянию.
 * draft → planned → sliced → approved → implemented → verified → completed
 */
export async function deriveStage(specDir, state) {
  const has = async (file) => pathExists(path.join(specDir, file))
  const tasks = await has('tasks.md')
  const tech = await has('technical-considerations.md')
  const report = await has('verification-report.md')

  // Состояние сильнее файлов: пользователь мог одобрить/принять спеку явно.
  if (state.stage === 'completed') {
    const spec = existsSync(path.join(specDir, 'functional-spec.md'))
      ? await readFile(path.join(specDir, 'functional-spec.md'), 'utf8')
      : ''
    if (/^- \*\*Status:\*\*\s*Completed/m.test(spec)) return 'completed'
    return 'verified'
  }
  if (state.stage === 'reopened') return 'reopened'
  if (state.stage === 'approved') {
    const implemented = tasks
      ? /^\s*- \[x\]/m.test(await readFile(path.join(specDir, 'tasks.md'), 'utf8'))
      : false
    return implemented ? 'implemented' : 'approved'
  }
  if (report) return state.stage === 'completed' ? 'completed' : 'verified'
  if (tasks) return 'sliced'
  if (tech) return 'planned'
  return 'draft'
}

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
