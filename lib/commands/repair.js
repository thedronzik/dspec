/**
 * Провал проверок: проблемы + вопрос «как исправляем?».
 * Вынесено отдельно, потому что этих путей два: build (артефакты объёма)
 * и accept (отчёт проверки).
 */

import { deliver } from '../deliver.js'
import { readPrompt } from '../stage-message.js'
import { repairChoice, repairPrompt, repairQuestions, repairText } from '../repair.js'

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
    // Промпт починки — файл, чтобы его можно было переопределить или поправить
    // без релиза; repairPrompt остаётся фолбэком, если файла нет.
    let prompt
    try {
      prompt = (await readPrompt('repair.md'))
        .replaceAll('{{SPEC_DIR}}', specDirRel)
        .replaceAll('{{PROBLEMS}}', problems.map((problem) => `- ${problem}`).join('\n'))
        .replaceAll('{{FILES}}', files ?? 'functional-spec.md, technical-considerations.md, tasks.md')
        .replaceAll('{{COMMAND}}', command)
    } catch {
      prompt = repairPrompt({ specDir: specDirRel, problems, command, files })
    }
    const sent = await deliver(invocation, prompt)
    return {
      kind: 'success',
      text: sent
        ? `${text}\n\nМодель правит артефакты. Когда закончит — снова ${command}.`
        : `${text}\n\nМодель сейчас недоступна: ${command} после правок.`,
    }
  }
  return { kind: 'error', text }
}
