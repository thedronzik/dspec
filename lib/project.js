/**
 * `context/spec/PROJECT.md`: бюджет, свежесть и проверка «правды» по путям.
 *
 * Чистые функции плюс тонкий слой fs; никакого состояния. Проверки — сигналы,
 * а не гейты: этапы plan/build/verify из-за них не останавливаются.
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

/** Ориентир и пределы для PROJECT.md: он читается на каждом этапе. */
export const PROJECT_BUDGET = {
  targetLines: 40,
  targetBytes: 3072,
  staleDays: 30,
}

/** Манифесты стека: по их mtime ловим устаревание PROJECT.md. */
const MANIFESTS = ['package.json', 'pyproject.toml', 'go.mod', 'Cargo.toml', 'composer.json']

/** Итоговый бюджет: пределы из настроек поверх ориентира. */
export function projectBudget(config = {}) {
  const maxLines = Number(config.projectMaxLines ?? 60)
  const maxBytes = Number(config.projectMaxBytes ?? 6144)
  return {
    ...PROJECT_BUDGET,
    maxLines: Number.isInteger(maxLines) && maxLines > 0 ? maxLines : 60,
    maxBytes: Number.isInteger(maxBytes) && maxBytes > 0 ? maxBytes : 6144,
  }
}

/** Путь PROJECT.md по настройке projectFile (по умолчанию — корень workspace). */
export function projectFile(workspace, config = {}) {
  const rel = typeof config === 'string' ? config : (config.projectFile ?? 'PROJECT.md')
  return path.resolve(workspace, rel)
}

/** Старое расположение PROJECT.md рядом с каталогом спек. */
export function legacyProjectFile(workspace, specsDir = 'context/spec') {
  return path.resolve(workspace, specsDir, 'PROJECT.md')
}

/** Относительный путь фактического PROJECT.md: новый, иначе старый, иначе новый. */
export function projectFileRel(workspace, config = {}) {
  const primary = projectFile(workspace, config)
  const legacy = legacyProjectFile(workspace, config.specsDir ?? 'context/spec')
  const actual = existsSync(primary) || !existsSync(legacy) ? primary : legacy
  return path.relative(workspace, actual).split(path.sep).join('/')
}

/**
 * Состояние PROJECT.md.
 * @returns {{ exists: boolean, path: string, lines: number, bytes: number, modifiedAt: number,
 *   ageDays: number, level: 'ok'|'over'|'stale'|'behind'|'missing' }}
 */
export function projectState(workspace, specsDir = 'context/spec', config = {}) {
  const budget = projectBudget(config)
  const primary = projectFile(workspace, config)
  const legacy = legacyProjectFile(workspace, specsDir)
  const file = existsSync(primary) || !existsSync(legacy) ? primary : legacy
  if (!existsSync(file)) {
    return { exists: false, path: file, lines: 0, bytes: 0, modifiedAt: 0, ageDays: 0, level: 'missing', legacy: file === legacy }
  }
  let text = ''
  let modifiedAt = 0
  try {
    text = readFileSync(file, 'utf8')
    modifiedAt = statSync(file).mtimeMs
  } catch {
    // Файл есть, но не читается: считаем состояние неизвестным, а не «в порядке».
    return { exists: true, path: file, lines: 0, bytes: 0, modifiedAt: 0, ageDays: 0, level: 'unknown' }
  }
  const lines = text === '' ? 0 : text.split(/\r?\n/).length - (text.endsWith('\n') ? 1 : 0)
  const bytes = Buffer.byteLength(text, 'utf8')
  const ageDays = Math.floor((Date.now() - modifiedAt) / 86_400_000)
  const behind = projectBehindManifest(workspace, modifiedAt)

  let level = 'ok'
  if (lines > budget.maxLines || bytes > budget.maxBytes) level = 'over'
  else if (ageDays > budget.staleDays) level = 'stale'
  else if (behind) level = 'behind'

  return { exists: true, path: file, lines, bytes, modifiedAt, ageDays, level, legacy: file === legacy }
}

/**
 * Манифест стека новее PROJECT.md — файл мог отстать.
 * @returns {boolean}
 */
export function projectBehindManifest(workspace, modifiedAt) {
  if (!Number.isFinite(modifiedAt) || modifiedAt === 0) return false
  for (const name of MANIFESTS) {
    const file = path.resolve(workspace, name)
    try {
      if (statSync(file).mtimeMs > modifiedAt + 1_000) return true
    } catch {
      // Манифеста нет — это не повод считать файл устаревшим.
    }
  }
  return false
}

/** Одна строка для статуса: молчит, когда всё в порядке. */
export function projectReport(state) {
  if (state.level === 'ok') return ''
  if (state.level === 'missing') {
    return 'PROJECT.md нет — контекст проекта создастся на plan или по /dspec project refresh.'
  }
  if (state.level === 'over') {
    return `PROJECT.md ${state.lines} строк / ${state.bytes} Б — сверх бюджета, стоит обновить: /dspec project refresh.`
  }
  if (state.level === 'stale') {
    return `PROJECT.md не обновлялся ${state.ageDays} дн. — возможно, отстал: /dspec project refresh.`
  }
  if (state.level === 'behind') {
    return 'Манифест стека новее PROJECT.md — возможно, стек изменился: /dspec project refresh.'
  }
  return 'PROJECT.md не читается — проверка пропущена.'
}

/** Полный отчёт для `/dspec project`. */
export function projectDetails(state, budget = projectBudget()) {
  if (state.level === 'missing') {
    return [
      'PROJECT.md отсутствует: контекст проекта ещё не создан.',
      'Создать: /dspec project refresh.',
    ].join('\n')
  }
  const lines = [
    `PROJECT.md: ${state.lines} строк, ${state.bytes} Б (бюджет ${budget.targetLines} / ${budget.targetBytes}, предел ${budget.maxLines} / ${budget.maxBytes}).`,
    `Изменён: ${state.modifiedAt === 0 ? '—' : new Date(state.modifiedAt).toISOString().slice(0, 10)}, ${state.ageDays} дн. назад.`,
  ]
  if (state.level === 'ok') lines.push('Состояние: в бюджете и свежий.')
  else lines.push(`Состояние: ${state.level}. ${projectReport(state)}`)
  return lines.join('\n')
}

/** Обязательные разделы шаблона PROJECT.md. */
export const PROJECT_SECTIONS = ['Стек', 'Проверка', 'Структура', 'Конвенции', 'Не делать']

/**
 * Механические проблемы PROJECT.md: плейсхолдеры, разделы, бюджет.
 * @returns {string[]}
 */
export function checkProjectText(text, budget = projectBudget()) {
  const body = String(text ?? '')
  const problems = []
  for (const section of PROJECT_SECTIONS) {
    if (!new RegExp(`\\*\\*${section}:\\*\\*`, 'u').test(body)) problems.push(`нет раздела «${section}»`)
  }
  if (/<[^<>\n]+>/u.test(body) || /\{\{[A-Z_]+\}\}/u.test(body)) {
    problems.push('остались плейсхолдеры вида <…> или {{…}}')
  }
  const lines = body === '' ? 0 : body.split(/\r?\n/).length - (body.endsWith('\n') ? 1 : 0)
  const bytes = Buffer.byteLength(body, 'utf8')
  if (lines > budget.maxLines || bytes > budget.maxBytes) {
    problems.push(`файл больше предела: ${lines} строк / ${bytes} Б (предел ${budget.maxLines} / ${budget.maxBytes})`)
  }
  return problems
}

/** Пути из обратных кавычек: то, что можно проверить на существование. */
export function projectPaths(text) {
  const found = new Set()
  for (const match of String(text ?? '').matchAll(/`([^`\n]+)`/gu)) {
    const candidate = match[1].trim()
    if (candidate === '') continue
    if (/^(https?:|mailto:)/iu.test(candidate)) continue
    if (candidate.startsWith('/') || candidate.startsWith('..')) continue
    if (/[*?$]/u.test(candidate)) continue
    // Путь без слэша и с пробелами — это команда или фраза, а не путь.
    if (!candidate.includes('/') && !/\.[A-Za-z0-9]{1,6}$/u.test(candidate)) continue
    if (/\s/u.test(candidate)) continue
    found.add(candidate)
  }
  return [...found]
}

/**
 * Пути, которых нет в проекте.
 * @returns {{ missing: string[], checked: number, unknown: boolean }}
 */
export function missingProjectPaths(text, workspace) {
  const paths = projectPaths(text)
  const missing = []
  for (const relative of paths) {
    const file = path.resolve(workspace, relative)
    try {
      statSync(file)
    } catch (error) {
      const code = error?.code
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        missing.push(relative)
        continue
      }
      // EACCES и прочее: доступ проверить нельзя, честно сообщаем «неизвестно».
      return { missing, checked: 0, unknown: true }
    }
  }
  return { missing, checked: paths.length, unknown: false }
}
