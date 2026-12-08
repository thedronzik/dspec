/**
 * Долг приёмки: спеки, закрытые с замечаниями. Реестр нужен, чтобы долг
 * не терялся после `/dspec accept` и не возвращался следующей спекой.
 */

import path from 'node:path'

import { listSpecs, readSpecState } from './state.js'

/**
 * Собрать долг по каталогу спек.
 * @param {string} workspace
 * @param {string} specsDir
 * @returns {Promise<Array<{ spec: string, acs: string[], acceptedAt: string }>>}
 */
export async function collectAcceptanceDebt(workspace, specsDir) {
  const root = path.resolve(workspace, specsDir)
  const specs = await listSpecs(root)
  const debt = []
  for (const spec of specs) {
    const state = await readSpecState(path.join(root, spec.dir))
    const acs = Array.isArray(state.acceptanceDebt)
      ? state.acceptanceDebt.filter((ac) => typeof ac === 'string' && ac !== '')
      : []
    if (acs.length > 0) {
      debt.push({ spec: spec.dir, acs, acceptedAt: typeof state.acceptedAt === 'string' ? state.acceptedAt : '' })
    }
  }
  return debt
}

/** Текст реестра: одна строка на спеку, с датой и списком AC. */
export function debtText(debt) {
  if (debt.length === 0) return 'Долга приёмки нет: все спеки закрыты без открытых AC.'
  const lines = [`Долг приёмки: ${debt.length} спек(и).`, '']
  for (const entry of debt) {
    const date = entry.acceptedAt === '' ? '' : ` · принято ${entry.acceptedAt.slice(0, 10)}`
    lines.push(`- \`${entry.spec}\`${date}: ${entry.acs.join(', ')}`)
  }
  lines.push('', 'Закрыть долг — отдельной follow-up-спекой: /dspec new Закрыть долг <id>.')
  return lines.join('\n')
}
