/** `/dspec debt` — реестр спек, закрытых с открытыми AC. */

import { collectAcceptanceDebt, debtText } from '../debt.js'

/**
 * @param {{ config: object }} commandContext
 * @param {{ workspace: string }} input
 * @returns {Promise<{ kind: 'success', text: string }>}
 */
export async function debtCommand(commandContext, { workspace }) {
  const { config } = commandContext
  const debt = await collectAcceptanceDebt(workspace, config.specsDir)
  return { kind: 'success', text: debtText(debt) }
}
