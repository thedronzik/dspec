/**
 * `/dspec plan` — рычаг стадии `draft`: этап планирования для активной спеки
 * (FR-001, FR-003 спеки 024).
 *
 * Команда идемпотентна, как `build`: собирает сообщение этапа `plan` с
 * перечнем недостающих артефактов и проблем проверок и отправляет его модели.
 * Стадию команда не пишет (`deriveStage` пересчитает её по файлам), а аргумент
 * после `plan` — замечание к плану, а не имя новой спеки.
 *
 * Живёт отдельно от `lib/commands/spec.js`: там уже 400 строк — предел
 * проекта, — и команда собрана в отдельном модуле, как раньше `lib/discuss.js`.
 */

import { existsSync } from 'node:fs'

import { readSessionState, specFiles } from './state.js'
import { specGaps } from './router.js'
import { runStage } from './commands/spec.js'

/** Ошибка команды без активной спеки: планировать нечего (AC-003). */
const NO_ACTIVE_SPEC = 'Нет активной спеки: /dspec plan работает с активной спекой. Создать — /dspec new <тема|ТЗ>, выбрать — /dspec switch <id>.'

/** Сколько проблем проверок попадает в ответ: остальные видны в файлах. */
const PROBLEMS_MAX = 5

/**
 * Чего не хватает для `ready`: отсутствующие файлы плана и первые проблемы
 * проверок — те же источники и порядок, что у блока «Чего не хватает» в
 * сообщении этапа и у отказа build (спека 024).
 *
 * @param {object} files — результат `specFiles`.
 * @returns {{ missing: string[], problems: string[] }}
 */
export function planGaps(files = {}) {
  const gaps = specGaps(files)
  return { missing: gaps.missing, problems: gaps.problems.slice(0, PROBLEMS_MAX) }
}

/** Строка ответа «чего не хватает»: файлы и проверки, без повторов. */
function gapLines(gaps) {
  const lines = gaps.missing.map((file) => `- нет файла ${file}`)
  for (const problem of gaps.problems) lines.push(`- ${problem}`)
  return lines
}

/**
 * `/dspec plan [замечание]`: этап планирования для активной спеки (FR-001).
 * Замечание уходит в сообщение этапа как аргумент (`Аргументы: …`) — это не CR
 * и не новая спека: ни `cr`, ни `reportStaleAt`, ни стадия не пишутся.
 */
export async function planCommand(commandContext, invocation, { workspace, session, rest = '' }) {
  const { config, specDirOf, relativeSpecPath } = commandContext
  const note = String(rest ?? '').trim()
  const state = await readSessionState(workspace, config, session.id)
  if (state.spec === undefined || state.spec === '') return { kind: 'error', text: NO_ACTIVE_SPEC }
  const specDir = specDirOf(workspace, config.specsDir, state.spec)
  // Каталог мог исчезнуть: без него плану нечего дописывать, и создавать его
  // команда не должна (AC-003) — только назвать путь.
  if (!existsSync(specDir)) return { kind: 'error', text: `Каталог спеки не найден: ${state.spec}. Создать — /dspec new <тема|ТЗ>.` }

  const gaps = planGaps(specFiles(specDir, state))
  let sent
  try {
    // Цитата этапа не нужна: замечание видно в «Аргументах», а причина — в блоке
    // «Чего не хватает» (FR-002 спеки 024). Стадия только читается.
    sent = await runStage(commandContext, invocation, {
      workspace,
      stage: 'plan',
      // Абсолютный путь, как у build (`workflow.js`): `runStage` читает по нему
      // тему, стадию и проверки, а относительный путь резолвился бы от cwd
      // процесса, а не от workspace. В промпт путь всё равно уходит относительным.
      specDir,
      specsDir: config.specsDir,
      note,
    })
  } catch (error) {
    return { kind: 'error', text: `План (${relativeSpecPath(workspace, specDir)}): этап не собран — ${error instanceof Error ? error.message : String(error)}` }
  }
  const where = relativeSpecPath(workspace, specDir)
  const lines = [`План (${where})${note === '' ? '' : `; замечание: ${note}`}.`]
  if (gaps.missing.length > 0 || gaps.problems.length > 0) {
    lines.push('Чего не хватает:', ...gapLines(gaps))
  } else {
    lines.push('Артефакты на месте: план дописывается по замечанию или по текущей спеке.')
  }
  lines.push(
    sent === true
      ? 'Промпт этапа plan отправлен модели.'
      : 'Промпт не отправлен — напишите модели «выполняй этап plan», и она допишет артефакты.',
  )
  const text = lines.join('\n')
  // Доставка — булево (deliver): промпт не ушёл — это ошибка команды.
  return sent === true ? { kind: 'success', text } : { kind: 'error', text }
}
