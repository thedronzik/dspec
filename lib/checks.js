/**
 * Механические проверки dspec: чистые функции над текстом.
 *
 * Здесь нет fs и состояния: одинаковый результат в роутере, гейтах и тестах.
 * Ни одна функция не бросает исключение — пустой или кривой вход даёт `ok: false`
 * и список проблем, а не падение команды.
 */

const FR_RE = /\bFR-\d{3}\b/g
const AC_RE = /\bAC-\d{3}\b/g
const SLICE_RE = /^\s*[-*]\s*\[([ xX-])\]\s*\*\*\s*Slice\s+(\d+)\s*:\s*(.*?)\*\*\s*$/
const TASK_RE = /^\s*[-*]\s*\[([ xX-])\]\s*(T-\d{3})\s*[—–-]\s*(.*)$/
const PLACEHOLDER_RE = /<\S[^<>\n]*>/
const TEMPLATE_STUB_RE = /_Контекст, зачем|_что пользователь|_что точно входит|_что явно не входит/
const TEMPLATE_VAR_RE = /\{\{[A-Z_]+\}\}/

/** Все уникальные совпадения регулярки в тексте (регулярка должна быть с флагом g). */
function allMatches(text, re) {
  const found = []
  for (const match of String(text ?? '').matchAll(re)) {
    if (!found.includes(match[0])) found.push(match[0])
  }
  return found
}

/** Плейсхолдеры и заготовки шаблона с номерами строк и кодом блока. */
function placeholdersIn(text) {
  const found = []
  const lines = String(text ?? '').split(/\r?\n/)
  let block = ''
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const ac = /^\s*(?:[-*]\s*\[[ xX]\]\s*)?(AC-\d{3})\b/u.exec(line)
    if (ac !== null) block = ac[1]
    const fr = /^\s{0,3}#{2,6}\s*(FR-\d{3})\b/u.exec(line) ?? /^\s*(FR-\d{3})\b/u.exec(line)
    if (fr !== null) block = fr[1]
    const task = /^\s*[-*]\s*\[[ xX]\]\s*(T-\d{3})\b/u.exec(line)
    if (task !== null) block = task[1]
    const push = (fragment) => found.push({ line: index + 1, text: fragment, block })
    for (const match of line.matchAll(/<\S[^<>\n]*>/gu)) push(match[0])
    for (const match of line.matchAll(/\{\{[A-Z_]+\}\}/gu)) push(match[0])
    if (TEMPLATE_STUB_RE.test(line)) push('заготовка шаблона')
  }
  return found
}

/** Одна проблема про плейсхолдеры с примерами «строка + блок». */
function placeholderProblem(text) {
  const found = placeholdersIn(text)
  if (found.length === 0) return ''
  const sample = found
    .slice(0, 3)
    .map((item) => `строка ${item.line}${item.block === '' ? '' : ` (${item.block})`}: «${item.text}»`)
    .join('; ')
  const more = found.length > 3 ? `; ещё ${found.length - 3}` : ''
  return `заполнен шаблон: остались плейсхолдеры или заготовки — ${sample}${more}`
}

/**
 * Разобрать tasks.md на слайсы и задачи.
 *
 * Формат:
 *   - [ ] **Slice 1: название [FR-001,FR-002]**
 *     - [ ] T-001 — что сделать [Agent: coder]
 * Поддерживаются и `[x]`.
 *
 * @param {string} tasksText
 * @returns {{ slices: Array<{ title: string, frs: string[], tasks: Array<{ id: string, title: string, agent: string, done: boolean }> }> }}
 */
export function parseSlices(tasksText) {
  const slices = []
  let current = null

  for (const line of String(tasksText ?? '').split(/\r?\n/)) {
    const sliceMatch = SLICE_RE.exec(line)
    if (sliceMatch !== null) {
      const rawTitle = sliceMatch[3].trim()
      const frs = allMatches(rawTitle, FR_RE)
      // Убираем хвост [FR-…], чтобы в заголовке осталось человеческое название.
      const title = rawTitle.replace(/\[\s*FR-[^\]]*\]\s*$/i, '').trim() || rawTitle
      current = { title, frs, tasks: [] }
      slices.push(current)
      continue
    }

    const taskMatch = TASK_RE.exec(line)
    if (taskMatch === null || current === null) continue

    const agentMatch = /\[Agent:\s*([^\]]+)\]/i.exec(taskMatch[3])
    const agent = agentMatch === null ? '' : agentMatch[1].trim()
    const title = taskMatch[3]
      .replace(/\[Agent:[^\]]*\]/i, '')
      .trim()
      .replace(/[—–-]\s*$/, '')
      .trim()

    const flag = taskMatch[1].toLowerCase()
    current.tasks.push({
      id: taskMatch[2],
      title,
      agent,
      // `[-]` — задача перенесена на приёмку (ручная проверка): для гейтов
      // она закрыта, иначе build и accept запирают друг друга.
      done: flag === 'x' || flag === '-',
      ...(flag === '-' ? { deferred: true } : {}),
    })
  }

  return { slices }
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
export function checkSpec(specText) {
  const text = String(specText ?? '')
  const problems = []
  const lines = text.split(/\r?\n/)
  const frs = new Map()
  const seen = new Map()
  const FR_HEADING = /^\s{0,3}#{2,6}\s*FR-\d{3}\b/u
  const FR_LINE = /^\s*FR-\d{3}\b/u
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

    // Склеиваем продолжение: до новой строки с AC, заголовка или пустой строки.
    let block = line
    for (let next = index + 1; next < lines.length; next += 1) {
      const candidate = lines[next]
      if (candidate.trim() === '') break
      if (/^\s{0,3}#{1,6}\s/u.test(candidate)) break
      if (/^\s*(?:[-*]\s*\[[ xX]\]\s*)?AC-\d{3}\b/u.test(candidate)) break
      if (FR_HEADING.test(candidate) || FR_LINE.test(candidate)) break
      block += ` ${candidate}`
    }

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

  // Плейсхолдеры <…>, переменные шаблона и заготовки из templates/.
  const placeholder = placeholderProblem(text)
  if (placeholder !== '') problems.push(placeholder)

  return { ok: problems.length === 0, problems }
}

/**
 * Сверить tasks.md со спекой.
 *
 * @param {string} tasksText
 * @param {string} specText
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function checkTasks(tasksText, specText) {
  const problems = []
  const placeholder = placeholderProblem(tasksText)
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

/** Разбить markdown-строку таблицы на ячейки. */
function splitRow(line) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim())
}

/** Строка-разделитель markdown-таблицы: | --- | :---: |. */
function isSeparatorRow(row) {
  return row.length > 0 && row.every((cell) => /^:?-{2,}:?$/.test(cell))
}

/** Выделить все markdown-таблицы: { header, rows } (без строки-разделителя). */
function parseTables(text) {
  const tables = []
  let block = []

  const flush = () => {
    if (block.length >= 2) {
      const rows = block.map(splitRow)
      const separator = rows.findIndex(isSeparatorRow)
      if (separator !== -1) {
        tables.push({
          header: separator > 0 ? rows[separator - 1] : [],
          rows: rows.slice(separator + 1),
        })
      }
    }
    block = []
  }

  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (/^\s*\|.*\|\s*$/.test(line)) {
      block.push(line)
    } else {
      flush()
    }
  }
  flush()
  return tables
}

/** Пустая или шаблонная ячейка: PASS с ней не считается доказанным. */
function isEmptyCell(cell) {
  const value = String(cell ?? '').trim()
  if (value === '') return true
  if (/^<.*>$/.test(value)) return true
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

      if (/\bPASS\b/i.test(status)) {
        const evidence = evidenceIndex === -1 ? '' : row[evidenceIndex] ?? ''
        if (requireEvidence && isEmptyCell(evidence)) problems.push(`${label}: PASS без доказательства`)
      }

      if (/\bFAIL\b/i.test(status)) {
        const description = descriptionIndexes
          .map((index) => row[index] ?? '')
          .find((cell) => !isEmptyCell(cell))
          ?? (evidenceIndex === -1 ? '' : row[evidenceIndex] ?? '')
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
      if (task.done) {
        tasksDone += 1
      } else if (currentTask === null) {
        currentTask = task.id
      }
    }
  }

  return { slicesDone, slicesTotal: slices.length, tasksDone, tasksTotal, currentTask }
}
