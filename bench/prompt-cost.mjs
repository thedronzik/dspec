/**
 * Стоимость промптов: сколько символов и оценка токенов в текущей версии
 * против тега v1.5.0.
 *
 * Измеряются все `prompts/*.md` и `templates/*.md`; нумерация символов —
 * по содержимому файла (`String#length`, UTF-16), оценка токенов —
 * `Math.ceil(символы / 2.5)` (кириллица ≈ 2,5 симв./токен; это оценка, не замер).
 * Базовая линия v1.5.0 заморожена в `bench/prompt-baseline.json`: скрипт не
 * ходит в git, чтобы вывод не зависел от доступности истории.
 *
 * Использование:
 *   node bench/prompt-cost.mjs                      # таблица, код 0
 *   node bench/prompt-cost.mjs --write bench/prompt-cost.md
 *   node bench/prompt-cost.mjs --baseline <файл> --dir <каталог репозитория>
 *
 * Код возврата: 0 — таблица напечатана, 1 — в базовой линии есть файл,
 * которого в репозитории нет (или базовая линия не читается).
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')

/** Где лежат промпты и шаблоны (относительно корня репозитория). */
export const DIRS = ['prompts', 'templates']

/** Символов на один токен для оценки (см. техспеку, §4). */
export const SYMBOLS_PER_TOKEN = 2.5

/** Оценка токенов по числу символов: ceil(символы / 2.5). */
export function estimateTokens(symbols) {
  return Math.ceil(symbols / SYMBOLS_PER_TOKEN)
}

/**
 * Измеряет `prompts/*.md` и `templates/*.md` в каталоге `dir`.
 * Возвращает `Map` «prompts/plan.md» → символы. Порядок не важен: сортировка — в `compare`.
 */
export function measurePrompts(dir = ROOT) {
  const sizes = new Map()
  for (const sub of DIRS) {
    const folder = join(dir, sub)
    if (!existsSync(folder)) continue
    for (const name of readdirSync(folder)) {
      if (!name.endsWith('.md')) continue
      sizes.set(`${sub}/${name}`, readFileSync(join(folder, name), 'utf8').length)
    }
  }
  return sizes
}

/**
 * Сравнивает замороженную базу `v150` с текущими размерами.
 *
 * `v150` — `{ "plan.md": 3786, … }` (имена только `prompts/`, как в JSON).
 * Результат:
 *   rows      — по строке на файл базы: `{ file, name, v150, now, delta, deltaPct }`;
 *   missing   — файлы базы, которых нет сейчас (для кода 1);
 *   added     — файлы, которых не было в базе: `{ file, now, tokens }`;
 *   addedNew  — из них новые промпты (`prompts/*`): они входят в счёт модели;
 *   addedTemplates — шаблоны (`templates/*`): заготовки артефактов, в промпт
 *               не входят, но лежат в том же бюджете.
 */
export function compare(v150, current) {
  const rows = []
  const missing = []
  for (const name of Object.keys(v150).sort()) {
    const file = `prompts/${name}`
    const base = v150[name]
    const now = current.get(file)
    if (now === undefined || now === null) {
      missing.push(file)
      rows.push({ file, name, v150: base, now: null, delta: null, deltaPct: null })
      continue
    }
    const delta = now - base
    rows.push({
      file,
      name,
      v150: base,
      now,
      delta,
      deltaPct: base === 0 ? null : (delta / base) * 100,
    })
  }
  const added = [...current.keys()]
    .filter((file) => !file.startsWith('prompts/') || !Object.hasOwn(v150, file.slice('prompts/'.length)))
    .filter((file) => !rows.some((row) => row.file === file))
    .sort()
    .map((file) => ({ file, now: current.get(file), tokens: estimateTokens(current.get(file)) }))
  const total = {
    files: rows.length,
    v150: rows.reduce((sum, row) => sum + (row.v150 ?? 0), 0),
    now: rows.reduce((sum, row) => sum + (row.now ?? 0), 0),
  }
  total.delta = total.now - total.v150
  total.deltaPct = total.v150 === 0 ? null : (total.delta / total.v150) * 100
  const addedNew = added.filter((row) => row.file.startsWith('prompts/'))
  const addedTemplates = added.filter((row) => row.file.startsWith('templates/'))
  const sumOf = (list) => list.reduce((acc, row) => acc + row.now, 0)
  return { rows, added, addedNew, addedTemplates, missing, total, addedNow: sumOf(addedNew) }
}

/**
 * Сверка текущих размеров с бюджетом из `bench/prompt-baseline.json`.
 * `budget` — `{ "prompts/plan.md": 3998, … }`; превышение или пропажа файла —
 * проблема с именем файла и превышением. Возвращает `{ ok, problems }`.
 */
export function checkBudget(budget, current) {
  const problems = []
  for (const file of Object.keys(budget ?? {}).sort()) {
    const limit = budget[file]
    const now = current.get(file)
    if (now === undefined) {
      problems.push(`${file}: нет файла (бюджет ${limit})`)
      continue
    }
    if (now > limit) problems.push(`${file}: ${now} символов, бюджет ${limit} (+${now - limit})`)
  }
  return { ok: problems.length === 0, problems }
}

/** Число с неразрывным тонким пробелом в тысячах: 16481 → «16 481». */
export function thousands(value) {
  const text = String(Math.abs(value))
  const grouped = text.replace(/\B(?=(\d{3})+(?!\d))/g, '\u2009')
  return value < 0 ? `-${grouped}` : grouped
}

/** «+724 (+4,4 %)»; null для пустой дельты. */
export function formatDelta(delta, deltaPct) {
  if (delta === null) return '—'
  const sign = delta > 0 ? '+' : ''
  if (deltaPct === null) return `${sign}${thousands(delta)}`
  const pct = (Math.round(deltaPct * 10) / 10).toFixed(1).replace('.', ',')
  const pctSign = deltaPct > 0 ? '+' : ''
  return `${sign}${thousands(delta)} (${pctSign}${pct} %)`
}

/** Заголовок таблицы: символы и оценка токенов. */
export const TABLE_HEAD = [
  '| файл | 1.5.0, симв. | сейчас, симв. | дельта, симв. | 1.5.0, ток. | сейчас, ток. | дельта, ток. |',
  '|---|---:|---:|---:|---:|---:|---:|',
].join('\n')

const cell = (value) => (value === null ? '—' : thousands(value))

/** Строка таблицы для одного файла. */
function rowLine(row) {
  const baseTokens = row.v150 === null ? null : estimateTokens(row.v150)
  const nowTokens = row.now === null ? null : estimateTokens(row.now)
  const deltaTokens = baseTokens === null || nowTokens === null ? null : nowTokens - baseTokens
  return `| \`${row.file}\` | ${cell(row.v150)} | ${row.now === null ? 'нет файла' : thousands(row.now)} | ${formatDelta(row.delta, row.deltaPct)} | ${cell(baseTokens)} | ${cell(nowTokens)} | ${formatDelta(deltaTokens, null)} |`
}

/** Таблица «файл — 1.5.0 — сейчас — дельта» в символах и оценке токенов. */
export function formatTable(rows) {
  return [TABLE_HEAD, ...rows.map(rowLine)].join('\n')
}

/** Строка суммы по файлам базы. */
export function formatTotal(total) {
  const baseTokens = estimateTokens(total.v150)
  const nowTokens = estimateTokens(total.now)
  return `| **итого, ${total.files ?? 5} файлов v1.5.0** | **${thousands(total.v150)}** | **${thousands(total.now)}** | **${formatDelta(total.delta, total.deltaPct)}** | **${thousands(baseTokens)}** | **${thousands(nowTokens)}** | **${formatDelta(nowTokens - baseTokens, null)}** |`
}

/** Блок новых промптов: в 1.5.0 их не было. */
export function formatAdded(added, title = 'Новые промпты') {
  if (added.length === 0) return `${title}: нет — набор файлов совпадает с базовой линией.`
  const lines = added.map(
    (row) => `| \`${row.file}\` | ${thousands(row.now)} | ${thousands(row.tokens)} |`,
  )
  const sum = added.reduce((acc, row) => acc + row.now, 0)
  return [
    '| файл | симв. | ток. (оценка) |',
    '|---|---:|---:|',
    ...lines,
    `| **итого, ${added.length} новых** | **${thousands(sum)}** | **${thousands(estimateTokens(sum))}** |`,
  ].join('\n')
}

/** Полный отчёт в markdown (его же печатает CLI). */
export function formatReport(result, { baseline }) {
  const reference = baseline?.reference ?? 'v1.5.0'
  const source = baseline?.source ?? 'bench/prompt-baseline.json'
  const lines = []
  lines.push(`Источник чисел: тег \`${reference}\`, базовая линия \`bench/prompt-baseline.json\` (${source}).`)
  lines.push('')
  lines.push(formatTable(result.rows))
  lines.push(formatTotal(result.total))
  lines.push('')
  lines.push('## Новые промпты, в 1.5.0 их не было')
  lines.push('')
  lines.push(formatAdded(result.addedNew))
  lines.push('')
  lines.push('### Шаблоны артефактов (в 1.5.0 их не было; в промпт не входят)')
  lines.push('')
  lines.push(formatAdded(result.addedTemplates))
  lines.push('')
  lines.push(`Оценка токенов: \`Math.ceil(символы / ${SYMBOLS_PER_TOKEN})\` — кириллица ≈ 2,5 симв./токен; это оценка, а не замер.`)
  lines.push(`Новые промпты: +${thousands(result.addedNow)} симв. поверх итога по 1.5.0.`)
  if (result.missing.length > 0) {
    lines.push('')
    lines.push(`ВНИМАНИЕ: файлов из базовой линии нет (${result.missing.join(', ')}) — код возврата 1.`)
  }
  return lines.join('\n')
}

/** Читает базу JSON. */
export function readBaseline(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

/**
 * CLI. Возвращает код возврата (0 — таблица напечатана, 1 — файл базы
 * отсутствует или база не читается).
 */
export function main(argv = [], io = {}) {
  const out = io.out ?? ((text) => process.stdout.write(`${text}\n`))
  const err = io.err ?? ((text) => process.stderr.write(`${text}\n`))
  const args = parseArgv(argv)
  if (args.help) {
    out(USAGE)
    return 0
  }
  const baselineFile = resolve(args.baseline ?? join(HERE, 'prompt-baseline.json'))
  const dir = resolve(args.dir ?? ROOT)
  let baseline
  try {
    baseline = readBaseline(baselineFile)
  } catch (error) {
    err(`не прочитать базовую линию ${baselineFile}: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
  const v150 = baseline?.v150 ?? {}
  const current = measurePrompts(dir)
  const result = compare(v150, current)
  const report = formatReport(result, { baseline })
  if (args.write) {
    writeFileSync(resolve(args.write), `${report}\n`, 'utf8')
    out(`записано: ${resolve(args.write)}`)
  } else {
    out(report)
  }
  if (result.missing.length > 0) {
    err(`файлов из базовой линии нет: ${result.missing.join(', ')}`)
    return 1
  }
  return 0
}

/** Разбор аргументов CLI. */
export function parseArgv(argv) {
  const parsed = { help: false, write: null, baseline: null, dir: null }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') parsed.help = true
    else if (arg === '--write') parsed.write = argv[++index] ?? null
    else if (arg === '--baseline') parsed.baseline = argv[++index] ?? null
    else if (arg === '--dir') parsed.dir = argv[++index] ?? null
    else throw new Error(`неизвестный аргумент: ${arg}`)
  }
  return parsed
}

const USAGE = [
  'Использование: node bench/prompt-cost.mjs [--write <файл>] [--baseline <json>] [--dir <каталог>]',
  '',
  '  --write     записать отчёт в файл вместо печати в stdout',
  '  --baseline  базовая линия (по умолчанию bench/prompt-baseline.json)',
  '  --dir       каталог репозитория с prompts/ и templates/ (по умолчанию корень)',
].join('\n')

function isDirectRun() {
  if (!process.argv[1]) return false
  try {
    return resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
}

if (isDirectRun()) {
  let code = 1
  try {
    code = main(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  }
  process.exitCode = code
}
