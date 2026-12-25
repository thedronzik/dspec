/**
 * Провал проверок: проблемы + вопрос «как исправляем?».
 * Вынесено отдельно, потому что этих путей два: build (артефакты объёма)
 * и accept (отчёт проверки).
 */

import { deliver } from '../deliver.js'
import { readPrompt } from '../stage-message.js'
import { repairChoice, repairPrompt, repairQuestions, repairText } from '../repair.js'

/** Файлы, которые можно править точечным ремонтом плана. */
export const PLAN_REPAIR_FILES = 'functional-spec.md, technical-considerations.md, tasks.md'

/** Текст ремонтного промпта: файл пакета, иначе встроенный фолбэк. */
export async function repairPromptText({ specDirRel, problems, command, files = PLAN_REPAIR_FILES }) {
  try {
    return (await readPrompt('repair.md'))
      .replaceAll('{{SPEC_DIR}}', specDirRel)
      .replaceAll('{{PROBLEMS}}', problems.map((problem) => `- ${problem}`).join('\n'))
      .replaceAll('{{FILES}}', files)
      .replaceAll('{{COMMAND}}', command)
  } catch {
    return repairPrompt({ specDir: specDirRel, problems, command, files })
  }
}

/** Доставить точечный ремонт модели без вопроса пользователю. */
export async function sendRepairPrompt(invocation, options) {
  return deliver(invocation, await repairPromptText(options))
}

/**
 * Провал проверок: проблемы + вопрос «как исправляем?».
 * «исправить сейчас» доставляет модельному ходу промпт починки; иначе — список
 * правок и точная следующая команда. Отдельного прохода (модель → повтор)
 * нет: пользователь сам повторяет команду, когда правки готовы.
 */
export async function repairFlow(commandContext, invocation, { specDirRel, problems, command, hint = '', files }) {
  const { askUser } = commandContext
  const result = await askUser(invocation, repairQuestions())
  const choice = repairChoice(result)
  const text = repairText({ problems, specDir: specDirRel, command, hint })

  if (choice === 'fix') {
    const sent = await sendRepairPrompt(invocation, { specDirRel, problems, command, files })
    return {
      kind: 'success',
      text: sent
        ? `${text}\n\nМодель правит артефакты. Когда закончит — снова ${command}.`
        : `${text}\n\nМодель сейчас недоступна: ${command} после правок.`,
    }
  }
  return { kind: 'error', text }
}
