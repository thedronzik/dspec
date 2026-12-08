/**
 * Сообщение этапа fix: ядро правил + `prompts/fix.md` с подстановками.
 * Шаблон артефакта не нужен — правка идёт по замечанию.
 */

import { readPrompt } from './stage-message.js'

/**
 * @param {{ specDir: string, specsDir: string, crId: string, note: string, projectPath?: string }} input
 * @returns {Promise<string>}
 */
export async function buildFixMessage({ specDir, specsDir, crId, note, projectPath = 'PROJECT.md' }) {
  const [kernel, prompt] = await Promise.all([readPrompt('_kernel.md'), readPrompt('fix.md')])
  const body = prompt
    .replaceAll('{{SPEC_DIR}}', specDir)
    .replaceAll('{{SPECS_DIR}}', specsDir)
    .replaceAll('{{CR_ID}}', crId)
    .replaceAll('{{NOTE}}', note)
    .replaceAll('{{PROJECT_FILE}}', projectPath)
  return `${kernel}\n\n---\n\n${body}\n\n---\nАргументы: ${crId} — ${note}`
}
