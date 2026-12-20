/**
 * Режим обсуждения в командах и панели: команда `/dspec discuss [off]`,
 * строка режима для `/dspec` и запись `opinions` активной спеки.
 *
 * Живёт отдельно от `lib/commands/spec.js`: там уже собраны все команды спеки,
 * и лимит в 400 строк не оставляет места. Пишется только `opinions`; действующий
 * режим считает `effectiveOpinions` (`lib/opinions.js`): состояние спеки сильнее
 * настройки (FR-001, FR-004).
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { readSessionState, setSpecOpinions } from './state.js'
import { effectiveOpinions, pickRoles } from './opinions.js'

/** Ошибка команды без активной спеки: режим привязан к активной спеке. */
const NO_ACTIVE_SPEC = 'Нет активной спеки. Режим обсуждения ставится для активной спеки: /dspec switch <id>.'

/** Подсказка там, где панели нет (CLI/TUI): та же функция — командой (AC-016). */
const CLI_HINT = 'В CLI/TUI — /dspec discuss (выключить: /dspec discuss off).'

/**
 * `/dspec discuss [off]`: режим обсуждения для активной спеки (FR-004, AC-015).
 * Аргументы принимаются в двух формах: контекст команды + второй объект (как у
 * `switchCommand`) или плоский объект конфига + объект с workspace/session/rest.
 * `setSpecOpinions` пишет только `opinions`: стадия, одобрение и CR сохраняются.
 */
export async function discussCommand(commandContext, invocationOrOptions, options) {
  const context = commandContext?.config === undefined ? undefined : commandContext
  const config = context?.config ?? commandContext
  const { workspace, session, rest = '', state: given } = options ?? invocationOrOptions ?? {}
  const state = given ?? await readSessionState(workspace, config, session.id, session.createdAt)
  if (state.spec === undefined) return { kind: 'error', text: `${NO_ACTIVE_SPEC} Создать — /dspec new <тема>.` }
  const word = String(rest).trim().toLowerCase()
  if (word !== '' && word !== 'off') {
    return {
      kind: 'error',
      text: `Неизвестный аргумент: ${String(rest).trim()}. Включает режим /dspec discuss, выключает — /dspec discuss off.`,
    }
  }
  const enabled = word === ''
  const saved = await setSpecOpinions({
    workspace,
    config,
    sessionId: session.id,
    sessionName: session.name,
    state,
    options: { opinions: enabled },
  })
  if (!saved.ok) return { kind: 'error', text: `Режим обсуждения не записан: ${saved.error}.` }
  // Каталог мог исчезнуть: режим записан, но активной спеки для /dspec уже нет.
  const present = context?.specDirOf === undefined
    ? existsSync(path.resolve(workspace, config.specsDir, state.spec))
    : existsSync(context.specDirOf(workspace, config.specsDir, state.spec))
  const where = present ? state.spec : `${state.spec}, каталога нет`
  return {
    kind: 'success',
    text: enabled
      ? `Обсуждение включено (${where}, роли: ${saved.roles.join(', ')}): следующий plan идёт с директивой мнений. Выключить — /dspec discuss off.`
      : `Обсуждение выключено (${where}): следующий plan идёт без директивы мнений. Включить — /dspec discuss.`,
  }
}

/**
 * Строка режима обсуждения для `/dspec` (AC-013): «вкл (роли: …)» или «выкл».
 * `auto` называется «авто»: этот режим включает директиву не всегда, и «вкл»
 * обещал бы её на каждом плане.
 * @param {'off'|'on'|'auto'} mode — действующий режим (`effectiveOpinions`).
 * @param {string[]} roles — роли из настройки `roles` (`pickRoles`).
 */
export function discussLine(mode, roles = []) {
  if (mode === 'off') return 'обсуждение: выкл'
  return `обсуждение: ${mode === 'auto' ? 'авто' : 'вкл'} (роли: ${(Array.isArray(roles) ? roles : [roles]).join(', ')})`
}

/**
 * Снимок режима обсуждения для панели (FR-004): действующий режим активной
 * спеки — `off`/`on`/`auto` — и роли списком id. Без активной спеки режим `off`
 * и пустые роли: переключателю нечего менять.
 */
export function opinionsSnapshot(state, localConfig) {
  const active = typeof state?.spec === 'string' && state.spec !== ''
  return {
    opinions: active ? effectiveOpinions(state, localConfig) : 'off',
    roles: active ? pickRoles(localConfig?.roles) : [],
  }
}

export { CLI_HINT }
