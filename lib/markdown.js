/**
 * Разбор markdown-артефактов dspec: задачи (tasks.md) и таблицы.
 *
 * Единственное место, где живут парсеры строк и таблиц: `checks.js`, `state.js`
 * и всё остальное только пользуются результатом. Здесь нет fs и состояния —
 * одинаковый результат в роутере, гейтах и тестах, и ни одна функция не бросает
 * исключение на пустом или кривом входе.
 */

/** Номера требований FR-NNN в тексте. */
export const FR_RE = /\bFR-\d{3}\b/g
/** Номера критериев AC-NNN в тексте. */
export const AC_RE = /\bAC-\d{3}\b/g
/** Заголовок слайса: `- [ ] **Slice 1: название [FR-001]**`. */
export const SLICE_RE = /^\s*[-*]\s*\[([ xX-])\]\s*\*\*\s*Slice\s+(\d+)\s*:\s*(.*?)\*\*\s*$/
/** Задача: `- [ ] T-001 — что сделать`. */
export const TASK_RE = /^\s*[-*]\s*\[([ xX-])\]\s*(T-\d{3})\s*[—–-]\s*(.*)$/
/** Пункт чек-листа с номером задачи — строки задач для allTasksDone. */
const TASK_LINE_RE = /^\s*[-*]\s*\[([ xX-])\]\s*(T-\d{3})\b/

/** Все уникальные совпадения регулярки в тексте (регулярка должна быть с флагом g). */
export function allMatches(text, re) {
  const found = []
  for (const match of String(text ?? '').matchAll(re)) {
    if (!found.includes(match[0])) found.push(match[0])
  }
  return found
}

/**
 * Строки задач tasks.md — общий источник для `parseSlices` и `allTasksDone`.
 *
 * Задача видна и тогда, когда слайса ещё нет (quick-режим: `- [ ] T-001 — …`
 * без заголовка `Slice N`): гейты не должны терять такие пункты.
 *
 * @param {string} tasksText
 * @returns {Array<{ flag: string, id: string, rest: string, slice: number | null }>}
 */
export function taskLines(tasksText) {
  const tasks = []
  let slice = null
  let index = 0

  for (const line of String(tasksText ?? '').split(/\r?\n/)) {
    if (SLICE_RE.test(line)) {
      slice = index
      index += 1
      continue
    }
    const match = TASK_LINE_RE.exec(line)
    if (match === null) continue
    tasks.push({ flag: match[1], id: match[2], rest: line, slice })
  }

  return tasks
}

/**
 * Задачи списка: пункт с номером задачи `T-NNN` в любом флаге (`[ ]`, `[x]`, `[-]`).
 * Пустой файл без пунктов задач даёт `[]` — «готово» решает вызывающий.
 *
 * @param {string} tasksText
 * @returns {Array<{ id: string, flag: string, done: boolean, deferred: boolean }>}
 */
export function parseTasks(tasksText) {
  return taskLines(tasksText).map(({ id, flag }) => ({
    id,
    flag,
    // `[-]` — задача перенесена на приёмку: для гейтов она закрыта.
    done: /^[xX-]$/.test(flag),
    deferred: flag === '-',
  }))
}

/**
 * Открытый чекбокс в любом месте файла: `- [ ]`.
 * Шире `parseTasks`: держит гейт и открытый заголовок слайса, и заметка —
 * так же, как прежняя регулярка `allTasksDone` до выноса разбора.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function hasOpenCheckbox(text) {
  return /^\s*[-*]\s*\[ \]/m.test(String(text ?? ''))
}

/**
 * Разобрать tasks.md на слайсы и задачи.
 *
 * Формат:
 *   - [ ] **Slice 1: название [FR-001,FR-002]**
 *     - [ ] T-001 — что сделать [Agent: coder]
 * Поддерживаются и `[x]`. Задачи без заголовка слайса (quick-режим) в `slices`
 * не попадают — их видят `parseTasks`/`taskLines`.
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

/** Разбить markdown-строку таблицы на ячейки. */
export function splitRow(line) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim())
}

/** Строка-разделитель markdown-таблицы: | --- | :---: |. */
export function isSeparatorRow(row) {
  return row.length > 0 && row.every((cell) => /^:?-{2,}:?$/.test(cell))
}

/** Выделить все markdown-таблицы: { header, rows } (без строки-разделителя). */
export function parseTables(text) {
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
