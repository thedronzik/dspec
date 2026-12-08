/**
 * Тема спеки из `functional-spec.md`; фолбэк — имя каталога.
 * Вынесено из `stage-message.js`, чтобы сборка сообщения не росла.
 */

import { readFile } from 'node:fs/promises'
import path from 'node:path'

/**
 * @param {string} specDir — абсолютный или относительный каталог спеки.
 * @param {string} [fallback] — значение, если темы в файле нет.
 * @returns {Promise<string>}
 */
export async function specTopic(specDir, fallback = '') {
  try {
    const text = await readFile(path.join(specDir, 'functional-spec.md'), 'utf8')
    const topic = /^- \*\*Topic:\*\*\s*(.+)$/m.exec(text)?.[1]
      ?? /^# Functional Specification:\s*(.+)$/m.exec(text)?.[1]
    if (typeof topic === 'string' && topic.trim() !== '') return topic.trim()
  } catch {
    // спеки ещё нет или она не читается — вернём фолбэк
  }
  return fallback
}
