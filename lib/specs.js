/**
 * Каталог спек: перечисление `NNN-slug` без служебных папок.
 *
 * Вынесено из `state.js`, чтобы `spec-create.js` не импортировал состояние
 * ради одного `listSpecs` — циклический импорт никому не нужен. `state.js`
 * реэкспортирует обе функции: прежние импорты работают.
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'

export const SPEC_DIR_RE = /^(\d+)-(.+)$/

async function isDir(target) {
  try {
    return (await stat(target)).isDirectory()
  } catch {
    return false
  }
}

/**
 * Спеки в каталоге: служебные (_archive, .git) пропускаются. Внутренний номер
 * и слаг читаются из state.json, а у старых каталогов — из префикса `NNN-`.
 */
export async function listSpecs(root) {
  if (!(await isDir(root))) return []
  const entries = await readdir(root, { withFileTypes: true })
  const specs = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('_') || entry.name.startsWith('.')) continue
    const legacy = SPEC_DIR_RE.exec(entry.name)
    let state = {}
    try {
      const parsed = JSON.parse(await readFile(path.join(root, entry.name, 'state.json'), 'utf8'))
      if (parsed !== null && typeof parsed === 'object') state = parsed
    } catch {
      // state.json необязателен у старых спек
    }
    const id = typeof state.id === 'string' && state.id.trim() !== '' ? state.id.trim() : legacy?.[1]
    if (id === undefined) continue
    const slug = typeof state.slug === 'string' && state.slug.trim() !== '' ? state.slug.trim() : (legacy?.[2] ?? '')
    specs.push({ id, slug, dir: entry.name })
  }
  return specs.sort((a, b) => Number(a.id) - Number(b.id) || a.dir.localeCompare(b.dir))
}
