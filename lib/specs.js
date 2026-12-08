/**
 * Каталог спек: перечисление `NNN-slug` без служебных папок.
 *
 * Вынесено из `state.js`, чтобы `spec-create.js` не импортировал состояние
 * ради одного `listSpecs` — циклический импорт никому не нужен. `state.js`
 * реэкспортирует обе функции: прежние импорты работают.
 */

import { readdir, stat } from 'node:fs/promises'

export const SPEC_DIR_RE = /^(\d+)-(.+)$/

async function isDir(target) {
  try {
    return (await stat(target)).isDirectory()
  } catch {
    return false
  }
}

/** Спеки в каталоге: служебные (_archive, .git) пропускаются. */
export async function listSpecs(root) {
  if (!(await isDir(root))) return []
  const entries = await readdir(root, { withFileTypes: true })
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_') && !entry.name.startsWith('.'))
    .map((entry) => ({ entry, match: SPEC_DIR_RE.exec(entry.name) }))
    .filter(({ match }) => match !== null)
    .map(({ match }) => ({ id: match[1], slug: match[2], dir: match[0] }))
    .sort((a, b) => Number(a.id) - Number(b.id) || a.dir.localeCompare(b.dir))
}
