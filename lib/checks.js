/**
 * Механические проверки dspec: чистые функции над текстом.
 *
 * Здесь нет fs и состояния: одинаковый результат в роутере, гейтах и тестах.
 * Ни одна функция не бросает исключение — пустой или кривой вход даёт `ok: false`
 * и список проблем, а не падение команды. Разбор задач и таблиц — в `markdown.js`.
 */

import { AC_RE, FR_RE, allMatches, parseSlices, parseTables } from './markdown.js'

// Парсер задач живёт в markdown.js; реэкспорт сохраняет старые импорты.
export { parseSlices } from './markdown.js'

const TEMPLATE_STUB_RE = /_Контекст, зачем|_что пользователь|_что точно входит|_что явно не входит/
const TEMPLATE_VAR_RE = /\{\{[A-Z][A-Z_0-9]*\}\}/gu

/**
 * Плейсхолдеры и заготовки шаблона с номерами строк и кодом блока.
 * Контекст обновляется по заголовкам AC/FR, слайса и задачи.
 */
function placeholdersIn(text) {
  const found = []
  const lines = String(text ?? '').split(/\r?\n/)
  let block = ''
  let task = ''
  let slice = ''
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const ac = /^\s*(?:[-*]\s*\[[ xX]\]\s*)?(AC-\d{3})\b/u.exec(line)
    const fr = /^\s{0,3}#{2,6}\s*(FR-\d{3})\b/u.exec(line) ?? /^\s*(FR-\d{3})\b/u.exec(line)
    const sliceHeader = /^\s*[-*]\s*\[[ xX-]\]\s*\*\*\s*Slice\s+(\d+)/u.exec(line)
    const taskLine = /^\s*[-*]\s*\[[ xX-]\]\s*(T-\d{3})\b/u.exec(line)
    if (ac !== null || fr !== null) { block = (ac ?? fr)[1]; task = ''; slice = '' }
    if (sliceHeader !== null) { slice = `Slice ${sliceHeader[1]}`; task = '' }
    if (taskLine !== null) task = taskLine[1]
    const blockId = task !== '' ? task : (slice !== '' ? slice : block)
    const push = (fragment) => found.push({ line: index + 1, text: fragment, block: blockId })
    // Угловые скобки — обычный текст (примеры кода); заготовка — только
    // двойные фигурные скобки с латинским именем заглавными.
    for (const match of line.matchAll(TEMPLATE_VAR_RE)) push(match[0])
    if (TEMPLATE_STUB_RE.test(line)) push('заготовка шаблона')
  }
  return found
}

/**
 * Открытый вопрос к пользователю: маркер `[NEEDS CLARIFICATION: …]`.
 * Строка-забор fenced code-блока — ``` или ~~~ (закрытие тем же символом).
 */
export const OPEN_QUESTION_RE = /\[NEEDS CLARIFICATION(?::([^\]]*))?\]/gu
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/u

/**
 * Снять код: fenced code-блоки (между заборами) и инлайн-код в обратных
 * кавычках — это не текст спеки, примеры вопросом не считаются. Строки
 * сохраняются, чтобы номер в проблеме совпадал со строкой файла.
 */
function withoutCode(text) {
  const out = []
  let fence = ''
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const match = FENCE_RE.exec(line)
    if (fence !== '') {
      if (match !== null && match[1][0] === fence) fence = ''
      out.push('')
      continue
    }
    if (match !== null) fence = match[1][0]
    out.push(match === null ? line.replace(/(`+)[\s\S]*?\1/gu, '') : '')
  }
  return out.join('\n')
}

/**
 * Открытые вопросы к пользователю: `[NEEDS CLARIFICATION: …]` вне fenced
 * code-блоков и инлайн-кода. Пример в документации — не вопрос; вопрос в прозе
 * делает спеку черновиком (FR-003).
 * @param {string} text
 * @returns {{ line: number, text: string }[]}
 */
export function openQuestions(text) {
  return withoutCode(text).split(/\r?\n/).flatMap((line, index) => Array.from(
    line.matchAll(OPEN_QUESTION_RE),
    (match) => ({ line: index + 1, text: String(match[1] ?? '').trim() }),
  ))
}

/** Одна проблема про открытые вопросы: вопрос не должен теряться в прозе. */
function openQuestionProblem(text, file = '') {
  const found = openQuestions(text)
  if (found.length === 0) return ''
  const where = (item) => (file === '' ? `строка ${item.line}` : `${file}:${item.line}`)
  const sample = [
    ...found.slice(0, 3).map((item) => (item.text === '' ? where(item) : `${where(item)}: ${item.text}`)),
    ...(found.length > 3 ? [`ещё ${found.length - 3}`] : []),
  ]
  return `открытые вопросы к пользователю: ${sample.join('; ')}`
}

/** Одна проблема про заготовки с адресом файла, строки и блока. */
function placeholderProblem(text, file = '') {
  const found = placeholdersIn(text)
  if (found.length === 0) return ''
  const pick = (item) => `${file === '' ? `строка ${item.line}` : `${file}:${item.line}`}${item.block === '' ? '' : ` (${item.block})`}: «${item.text}»`
  const more = found.length > 3 ? [`ещё ${found.length - 3}`] : []
  return `остались незаполненные заготовки: ${[...found.slice(0, 3).map(pick), ...more].join('; ')}`
}

/**
 * Проверить functional-spec.md.
 * AC принадлежит FR, если идёт после заголовка FR до следующего заголовка FR.
 * AC-блок может занимать несколько строк: продолжение склеивается, пока не
 * встретится новый AC, заголовок или пустая строка.
 *
 * @param {string} specText
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function checkSpec(specText, options = {}) {
  const text = String(specText ?? '')
  const problems = []
  const lines = text.split(/\r?\n/)
  const frs = new Map()
  const seen = new Map()
  const FR_HEADING = /^\s{0,3}#{2,6}\s*FR-\d{3}\b/u
  const FR_LINE = /^\s*FR-\d{3}\b/u
  const nextBlock = (from) => {
    let block = ''
    for (let next = from; next < lines.length; next += 1) {
      const candidate = lines[next]
      // Продолжение AC до новой строки с AC, заголовка или пустой строки.
      if (candidate.trim() === '' || /^\s{0,3}#{1,6}\s/u.test(candidate)) break
      if (/^\s*(?:[-*]\s*\[[ xX]\]\s*)?AC-\d{3}\b/u.test(candidate)) break
      if (FR_HEADING.test(candidate) || FR_LINE.test(candidate)) break
      block += ` ${candidate}`
    }
    return block
  }
  let currentFr = null

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (FR_HEADING.test(line) || FR_LINE.test(line)) {
      // Упоминание FR внутри текста AC — не смена требования.
      currentFr = allMatches(line, FR_RE)[0] ?? currentFr
      if (currentFr !== null && !frs.has(currentFr)) frs.set(currentFr, new Set())
    }

    // Определение критерия начинается с AC-NNN (в чек-листе или как строка).
    // Упоминания AC в Change Log и прозе критериями не считаются.
    const definition = /^\s*(?:[-*]\s*\[[ xX]\]\s*)?(AC-\d{3})\b/u.exec(line)
    if (definition === null) continue
    const ac = definition[1]
    const block = line + nextBlock(index + 1)

    if (seen.has(ac)) {
      problems.push(`${ac}: номер повторяется (второй раз после ${seen.get(ac)})`)
      continue
    }
    seen.set(ac, currentFr ?? 'без FR')
    if (currentFr !== null) frs.get(currentFr).add(ac)
    if (!/\bwhen\b/iu.test(block) || !/\bthen\b/iu.test(block)) {
      problems.push(`${ac}: нет формы When …, then …`)
    }
  }

  if (frs.size === 0) problems.push('в спеке нет требований FR-NNN')
  if (seen.size === 0) problems.push('в спеке нет критериев AC-NNN')
  for (const [fr, acs] of frs) {
    if (acs.size === 0) problems.push(`${fr}: нет ни одного критерия AC`)
  }

  // Незаполненные заготовки вида {{…}}; открытый вопрос к пользователю — тоже
  // незакрытая работа: спека без ответов не `ready` (FR-003), а маркер не
  // должен теряться в прозе.
  const file = options.file ?? 'functional-spec.md'
  for (const problem of [placeholderProblem(text, file), openQuestionProblem(text, file)]) {
    if (problem !== '') problems.push(problem)
  }

  return { ok: problems.length === 0, problems }
}

/**
 * Сверить tasks.md со спекой.
 *
 * @param {string} tasksText
 * @param {string} specText
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function checkTasks(tasksText, specText, options = {}) {
  const problems = []
  const placeholder = placeholderProblem(tasksText, options.file ?? 'tasks.md')
  if (placeholder !== '') problems.push(placeholder)
  const { slices } = parseSlices(tasksText)
  const specFrs = allMatches(specText, FR_RE)
  const covered = new Set()

  if (slices.length === 0) problems.push('в tasks.md нет ни одного слайса Slice N')

  for (const slice of slices) {
    const name = slice.title === '' ? '(без названия)' : slice.title
    for (const fr of slice.frs) covered.add(fr)

    if (slice.frs.length === 0) problems.push(`слайс «${name}» без ссылки на FR`)
    if (slice.tasks.length === 0) {
      problems.push(`слайс «${name}» без задач`)
      continue
    }

    const withoutAgent = slice.tasks.filter((task) => task.agent === '').map((task) => task.id)
    if (withoutAgent.length > 0) {
      problems.push(`задачи без [Agent: …]: ${withoutAgent.join(', ')} (слайс «${name}»)`)
    }

    const hasTest = slice.tasks.some(
      (task) => task.agent.toLowerCase() === 'reviewer' || /тест|test/i.test(task.title),
    )
    if (!hasTest) problems.push(`слайс «${name}» без тест-задачи`)
  }

  if (specFrs.length === 0) {
    problems.push('в спеке нет требований FR-NNN — покрытие не проверить')
  } else {
    for (const fr of specFrs) {
      if (!covered.has(fr)) problems.push(`${fr} не покрыт ни одним слайсом`)
    }
  }

  return { ok: problems.length === 0, problems }
}

/** Пустая или шаблонная ячейка: PASS с ней не считается доказанным. */
function isEmptyCell(cell) {
  const value = String(cell ?? '').trim()
  if (value === '') return true
  // Старые отчёты могли держать заготовку в угловых скобках, новые — в фигурных.
  if (/^<.*>$/.test(value)) return true
  if (/^\{\{[A-Z][A-Z_0-9]*\}\}$/u.test(value)) return true
  if (/^(—|–|-|n\/?a|нет|tbd|…|\.\.\.)$/i.test(value)) return true
  return false
}

/**
 * Проверить verification-report.md.
 * Нужна таблица AC-статусов; PASS без доказательства и FAIL без описания — проблемы.
 *
 * @param {string} reportText
 * @param {{ requireEvidence?: boolean }} [options] — requireEvidence: false при evidence=off.
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function checkReport(reportText, { requireEvidence = true } = {}) {
  const text = String(reportText ?? '')
  const problems = []

  // Колонку статуса модели называют по-разному: шаблон даёт «Статус», а в отчётах
  // встречаются «Результат», «Итог» или столбец без заголовка, где просто PASS/FAIL.
  // Поэтому таблица опознаётся по колонке AC, а статус ищется по заголовку, затем
  // по значениям. Иначе гейт Г2 отказывал на валидном отчёте из-за названия колонки.
  const statusColumn = (table, acIndex) => {
    const header = table.header
    const strong = header.findIndex((cell) => /^статус|^status/i.test(cell))
    if (strong !== -1) return strong
    const weak = header.findIndex((cell) => /^результат|^итог|^result/i.test(cell))
    if (weak !== -1) return weak
    return header.findIndex(
      (_, index) =>
        index !== acIndex &&
        table.rows.some((row) => /\b(PASS|FAIL|NOT TESTED|НЕ ПРОВЕРЕН)\b/i.test(String(row[index] ?? ''))),
    )
  }

  const acTables = parseTables(text)
    .filter((table) => table.header.some((cell) => /^AC\b/i.test(cell)))
    // Матрица сверки тоже содержит AC и «Статус», но это не таблица AC-статусов:
    // её доказательства живут в первом разделе, поэтому отсекаем её по колонке техспеки.
    .filter((table) => !table.header.some((cell) => /техспек|tech/i.test(cell)))
    .map((table) => {
      const acIndex = table.header.findIndex((cell) => /^AC\b/i.test(cell))
      return { table, acIndex, statusIndex: statusColumn(table, acIndex) }
    })
    .filter((entry) => entry.statusIndex !== -1)

  if (acTables.length === 0) {
    problems.push(
      'в отчёте нет таблицы AC-статусов — нужна таблица с колонками AC и Статус (PASS/FAIL/NOT TESTED)',
    )
  }
  let acRows = 0
  let evidenceColumn = false

  for (const { table, acIndex, statusIndex } of acTables) {
    const header = table.header
    // Доказательство: сначала явная колонка шаблона, затем «Проверка»/«Чем проверено».
    const strongEvidence = header.findIndex((cell) => /доказательств|^evidence/i.test(cell))
    const weakEvidence = header.findIndex((cell) => /^проверк|^чем проверено|^как проверено|^команд/i.test(cell))
    const evidenceIndex = strongEvidence !== -1 ? strongEvidence : weakEvidence
    if (evidenceIndex !== -1) evidenceColumn = true
    const descriptionIndexes = header
      .map((cell, index) => (/описание|проблем|причин|примечан|комментар/i.test(cell) ? index : -1))
      .filter((index) => index !== -1)

    for (const row of table.rows) {
      const ac = String(row[acIndex] ?? '').trim()
      const status = String(row[statusIndex] ?? '').trim()
      if (ac === '' && status === '') continue
      if (/^AC-\d{3}$/i.test(ac)) acRows += 1
      const label = ac === '' ? 'строка отчёта' : ac
      const cellAt = (index) => (index === -1 ? '' : row[index] ?? '')

      if (requireEvidence && /\bPASS\b/i.test(status) && isEmptyCell(cellAt(evidenceIndex))) {
        problems.push(`${label}: PASS без доказательства`)
      }
      if (/\bFAIL\b/i.test(status)) {
        const description = descriptionIndexes.map(cellAt).find((cell) => !isEmptyCell(cell)) ?? cellAt(evidenceIndex)
        if (isEmptyCell(description)) problems.push(`${label}: FAIL без описания`)
      }
    }
  }

  if (acTables.length > 0 && acRows === 0) {
    problems.push('в таблице AC-статусов нет строк с AC-NNN')
  }
  // Колонки доказательств нет вовсе — одна понятная проблема вместо строки на каждый AC.
  if (acTables.length > 0 && !evidenceColumn) {
    problems.push('в таблице AC-статусов нет колонки Доказательство (или «Чем проверено»)')
  }

  return { ok: problems.length === 0, problems }
}

/**
 * Сверить AC отчёта со спекой: в отчёте не должно быть критериев, которых нет.
 * Иначе PASS на выдуманном AC выглядит как доказанный результат.
 *
 * @param {string} reportText
 * @param {string} specText
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function checkReportCoverage(reportText, specText) {
  const specAcs = new Set(allMatches(specText, AC_RE))
  const problems = []
  // Спеки нет — сверять не с чем; молча пропускаем, отдельная проверка скажет.
  if (specAcs.size === 0) return { ok: true, problems }
  for (const ac of allMatches(reportText, AC_RE)) {
    if (!specAcs.has(ac)) problems.push(`${ac}: в отчёте есть, в спеке нет`)
  }
  return { ok: problems.length === 0, problems }
}

/**
 * Незакрытые AC в отчёте: FAIL и NOT TESTED.
 * Нужны приёмке: такой отчёт закрывает спеку только явным подтверждением.
 *
 * @param {string} reportText
 * @returns {{ fail: string[], notTested: string[] }}
 */
export function reportStatuses(reportText) {
  const fail = []
  const notTested = []
  for (const table of parseTables(String(reportText ?? ''))) {
    const header = table.header
    const acIndex = header.findIndex((cell) => /^AC\b/i.test(cell))
    const statusIndex = header.findIndex((cell) => /^статус|^status/i.test(cell))
    if (acIndex === -1 || statusIndex === -1) continue
    if (header.some((cell) => /техспек|tech/i.test(cell))) continue
    for (const row of table.rows) {
      const ac = String(row[acIndex] ?? '').trim()
      const status = String(row[statusIndex] ?? '').trim()
      if (!/^AC-\d{3}$/i.test(ac)) continue
      if (/\bFAIL\b/i.test(status)) fail.push(ac)
      else if (/NOT\s*TESTED/i.test(status)) notTested.push(ac)
    }
  }
  return { fail, notTested }
}

/**
 * Прогресс по tasks.md.
 * Слайс закрыт, когда закрыты все его задачи.
 *
 * @param {string} tasksText
 * @returns {{ slicesDone: number, slicesTotal: number, tasksDone: number, tasksTotal: number, currentTask: string | null }}
 */
export function progress(tasksText) {
  const { slices } = parseSlices(tasksText)
  let slicesDone = 0
  let tasksDone = 0
  let tasksTotal = 0
  let currentTask = null
  for (const slice of slices) {
    if (slice.tasks.length > 0 && slice.tasks.every((task) => task.done)) slicesDone += 1
    for (const task of slice.tasks) {
      tasksTotal += 1
      if (task.done) tasksDone += 1
      else if (currentTask === null) currentTask = task.id
    }
  }
  return { slicesDone, slicesTotal: slices.length, tasksDone, tasksTotal, currentTask }
}
