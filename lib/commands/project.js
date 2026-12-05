/**
 * `/dspec project` — состояние PROJECT.md (кэш контекста команды) и его
 * пересборка промптом `prompts/project.md`. Сам файл плагин не пишет:
 * содержимое готовит модель по промпту.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'

import { readConfig } from '../state.js'
import {
  checkProjectText,
  missingProjectPaths,
  projectBudget,
  projectDetails,
  projectFileRel,
  projectState,
} from '../project.js'
import { deliver } from '../deliver.js'
import { readPrompt } from '../stage-message.js'

/** Обработчик `/dspec project [refresh]`. */
export async function projectCommand(commandContext, invocation, { workspace, rest }) {
  const { config } = commandContext
  const localConfig = await readConfig(workspace, config.configFile, config)
  const budget = projectBudget(localConfig)
  const state = projectState(workspace, config.specsDir, localConfig)
  const sub = rest.trim().toLowerCase()

  if (sub === '' || sub === 'show') {
    const lines = [projectDetails(state, budget)]
    if (state.exists) {
      let text = ''
      try {
        text = readFileSync(path.resolve(workspace, projectFileRel(workspace, localConfig)), 'utf8')
      } catch {
        text = ''
      }
      const missing = missingProjectPaths(text, workspace)
      if (missing.unknown) lines.push('Проверка путей: каталог не читается — пропущена.')
      else if (missing.missing.length > 0) lines.push(`Пути, которых нет: ${missing.missing.join(', ')}.`)
      else lines.push(`Проверено путей: ${missing.checked}, все существуют.`)
      const problems = checkProjectText(text, budget)
      if (problems.length > 0) lines.push('', 'Замечания:', ...problems.map((problem) => `- ${problem}`))
    }
    lines.push('', 'Обновить: /dspec project refresh.')
    return { kind: 'success', text: lines.join('\n') }
  }

  if (sub === 'refresh') {
    const template = await readPrompt('project.md')
    const prompt = template
      .replaceAll('{{SPECS_DIR}}', config.specsDir)
      .replaceAll('{{PROJECT_FILE}}', projectFileRel(workspace, localConfig))
      .replaceAll('{{TARGET_LINES}}', String(budget.targetLines))
      .replaceAll('{{TARGET_BYTES}}', String(budget.targetBytes))
      .replaceAll('{{MAX_LINES}}', String(budget.maxLines))
      .replaceAll('{{MAX_BYTES}}', String(budget.maxBytes))
    const sent = await deliver(invocation, prompt)
    return {
      kind: 'success',
      text: sent
        ? `Обновляю ${projectFileRel(workspace, localConfig)} (бюджет ${budget.targetLines} строк / ${budget.targetBytes} Б). Модель пересоберёт файл.`
        : 'Модель недоступна: промпт обновления PROJECT.md не отправлен.',
    }
  }

  return {
    kind: 'error',
    text: [
      'Неизвестная подкоманда project.',
      '  /dspec project — состояние PROJECT.md',
      '  /dspec project refresh — пересобрать PROJECT.md',
    ].join('\n'),
  }
}
