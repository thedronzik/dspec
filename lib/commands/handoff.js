/**
 * `/dspec handoff` — записать карточку спеки для нового чата.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { readSessionState } from '../state.js'
import { writeHandoff } from '../handoff.js'

/**
 * @param {{ config: object, specDirOf: Function, stageFor: Function, relativeSpecPath: Function }} commandContext
 * @param {{ workspace: string, session: object }} input
 * @returns {Promise<{ kind: 'success'|'error', text: string }>}
 */
export async function handoffCommand(commandContext, { workspace, session }) {
  const { config, specDirOf, stageFor, relativeSpecPath } = commandContext
  const state = await readSessionState(workspace, config, session.id, session.createdAt)
  if (state.spec === undefined || state.spec === '') {
    return { kind: 'error', text: 'Нет активной спеки. /dspec switch <id>' }
  }
  const specDir = specDirOf(workspace, config.specsDir, state.spec)
  if (!existsSync(specDir)) {
    return { kind: 'error', text: `Каталог спеки не найден: ${state.spec}` }
  }
  const stage = stageFor(specDir, state)
  await writeHandoff({ specDir, specId: state.spec, stage })
  const where = relativeSpecPath(workspace, specDir)
  return {
    kind: 'success',
    text: `Handoff: ${path.posix.join(where, 'handoff.md')}. Открой новый чат и выполни /dspec switch ${state.spec}; историю прошлой сессии не тяни.`,
  }
}
