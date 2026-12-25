/**
 * dspec — спек-машина для DeepSeek Harness.
 *
 * Интерфейс: пять команд цикла и три служебные.
 *   - `/dspec new <тема|ТЗ>`  — каталог спеки, спека, техрешение, задачи;
 *   - `/dspec plan [замечание]` — этап планирования активной спеки (стадия draft);
 *   - `/dspec <текст>`        — правка артефактов по замечанию (CR, сброс одобрения);
 *   - `/dspec build`          — идемпотентный запуск: проверки → Г1 → реализация → проверка;
 *   - `/dspec accept`         — Г2: принять отчёт и закрыть спеку;
 *   - `/dspec`                — статус и следующий шаг;
 *   - `/dspec switch <id>`    — переключить активную спеку;
 *   - `/dspec detach`         — отвязать сессию от активной спеки;
 *   - `/dspec settings [k=v]` — настройки;
 *   - `/dspec discuss [off]`  — режим обсуждения для активной спеки.
 *
 * Зарегистрированы только эти команды; любое другое слово считается обычным
 * текстом. Стадию определяют файлы (deriveStage, lib/state.js): пять стадий
 * `draft` → `ready` → `working` → `review` → `done`, отдельного статуса нет.
 * Плагин код не пишет: делегирование выполняет модель по промптам
 * prompts/build.md и prompts/verify.md.
 *
 * Контекстная секция промпта возвращает активную спеку, стадию и следующий шаг.
 */

import { existsSync } from 'node:fs'

import { contextSectionText } from './router.js'
import { readSessionState } from './state.js'
import { settingsTable } from './settings.js'
import {
  completedMismatchWarning,
  missingAcceptArtifacts,
  approvalIsStale,
  invalidateStaleApproval,
  artifactsHash,
  nextCrId,
  estimateRun,
  pickBatching,
} from './approval.js'
import { MESSAGE_ASSETS, STAGE_ASSETS, buildStageMessage, nextStepFor, specTopic } from './stage-message.js'
import { buildFixMessage } from './fix-message.js'
import { createCommandContext } from './commands/context.js'
import { continueStatus } from './commands/status.js'
import { acceptCommand, createSpecCommand, detachCommand, fixCommand, switchCommand } from './commands/spec.js'
import { handoffCommand } from './commands/handoff.js'
import { debtCommand } from './commands/debt.js'
import { discussCommand } from './discuss.js'
import { opinionCommand, planCommand } from './plan.js'
import { buildCommand } from './commands/workflow.js'
import { attachPlanAutocheck } from './plan-autocheck.js'
import { registerTaskIdentity } from './task-identity.js'
import { projectCommand } from './commands/project.js'
import { settingsCommand } from './commands/settings.js'
import { createPanel, orderSpecs } from './panel.js'

export const name = 'dspec'
export { stageWithReport } from './router.js'
export { draftReasonsFromFiles, missingPlanArtifacts } from './state.js'
export { parseSettingsArg } from './settings.js'
export const inject = ['commands', 'systemPrompt', 'subagents', 'userQuestions']

/** Совместимость: старый вызов settingsText теперь даёт таблицу настроек. */
export const settingsText = (config) => settingsTable(config)

export const DEFAULTS = {
  specsDir: 'context/spec',
  projectFile: 'PROJECT.md',
  stateFile: '.dspec/state.json',
  configFile: '.dspec/config.json',
  evidence: 'required',
  review: 'advisory',
  reviewMinSlices: 5,
  slicesPerRun: 0,
  // 'slice' — один субагент на слайс (по умолчанию); 'all' — все слайсы одним.
  batching: 'slice',
  // Потолок субагентов за один build; 2 — безопасный дефолт (0 — без ограничения).
  maxSubagentsPerRun: 2,
  regressionSlice: false,
  // Пределы PROJECT.md: сверх них — сигнал и предложение refresh.
  projectMaxLines: 60,
  projectMaxBytes: 6144,
  // Рекомендация модели оркестратора: проверяется в контекстной секции.
  orchestrator: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' },
  // Реализация — фоновым субагентом. Сейчас НЕ работает: сервис субагентов
  // не виден плагину на уровне профиля (ctx.subagents undefined), поэтому фон
  // молча отключается и идёт foreground. Держим false до починки инъекции.
  background: false,
}

/** Публичные имена, вынесенные в модули: реэкспорт для прежних импортов. */
export {
  artifactsHash,
  approvalIsStale,
  invalidateStaleApproval,
  nextCrId,
  estimateRun,
  pickBatching,
  missingAcceptArtifacts,
  completedMismatchWarning,
}
export { buildStageMessage, buildFixMessage, nextStepFor, specTopic, STAGE_ASSETS, MESSAGE_ASSETS }
export { orderSpecs }
export { checkResponse, STAGE_BLOCK } from './response.js'
export { deliver } from './deliver.js'

/** Рабочий каталог из invocation, с безопасным фолбэком. */
export function workspaceOf(invocation) {
  const header = invocation?.agent?.session?.header
  for (const candidate of [header?.cwd, header?.workspace, header?.directory, process.cwd()]) {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate
  }
  return process.cwd()
}

/** Разбор строки аргументов: подкоманда + остаток. */
export function parseArgs(rawInput) {
  const text = String(rawInput ?? '').trim()
  if (text === '') return { command: 'status', rest: '' }
  // Хвост режем по ПЕРВОМУ пробельному символу и не склеиваем обратно:
  // `/dspec new <ссылка>\n<многострочное ТЗ>` раньше схлопывался в одну
  // строку, и запрос терял структуру ещё до разбора.
  const split = /\s/u.exec(text)
  const head = split === null ? text : text.slice(0, split.index)
  const rest = split === null ? '' : text.slice(split.index + 1).trim()
  // `plan` — известная команда (FR-003, AC-009): без неё она ушла бы в ветку
  // «неизвестная команда → замечание» и пометила бы отчёт устаревшим.
  const known = new Set(['new', 'plan', 'opinion', 'build', 'accept', 'status', 'switch', 'detach', 'handoff', 'debt', 'settings', 'project', 'quick', 'discuss'])
  if (known.has(head.toLowerCase())) return { command: head.toLowerCase(), rest }
  // Свободный текст — не «новая спека», а тема/замечание: роутер решит,
  // создать новую или уточнить текущую, по наличию активной спеки.
  return { command: 'topic', rest: text }
}

/**
 * Разложить команду по обработчикам: `new`/`quick` и свободный текст ведут
 * к созданию спеки, остальные — к своим модулям.
 */
async function dispatch(commandContext, invocation, { workspace, session, command, rest }) {
  if (['new', 'quick', 'topic', 'build', 'switch', 'detach'].includes(command)) {
    commandContext.planAutocheck?.cancel(session.id)
  }
  if (command === 'status') return continueStatus(commandContext, invocation, workspace)
  if (command === 'new') return createSpecCommand(commandContext, invocation, { workspace, session, topic: rest })
  if (command === 'quick') return createSpecCommand(commandContext, invocation, { workspace, session, topic: rest, quick: true })
  // Свободный текст: уточнение текущей спеки; если её нет — создание новой.
  if (command === 'topic') {
    const state = await readSessionState(workspace, commandContext.config, session.id, session.createdAt)
    const specDir = state.spec === undefined
      ? undefined
      : commandContext.specDirOf(workspace, commandContext.config.specsDir, state.spec)
    if (specDir !== undefined && existsSync(specDir)) {
      // активная спека есть — это замечание/уточнение
      return fixCommand(commandContext, invocation, { workspace, session, rest })
    }
    return createSpecCommand(commandContext, invocation, { workspace, session, topic: rest })
  }
  if (command === 'build') return buildCommand(commandContext, invocation, { workspace, session })
  // Этап планирования активной спеки: рычаг стадии draft (FR-001 спеки 024).
  if (command === 'plan') return planCommand(commandContext, invocation, { workspace, session, rest })
  // Явное мнение по спеке: read-only этап, без вопроса и без работ.
  if (command === 'opinion') return opinionCommand(commandContext, invocation, { workspace, session })
  if (command === 'switch') return switchCommand(commandContext, invocation, { workspace, session, rest })
  if (command === 'detach') return detachCommand(commandContext, { workspace, session })
  if (command === 'handoff') return handoffCommand(commandContext, { workspace, session })
  if (command === 'debt') return debtCommand(commandContext, { workspace })
  if (command === 'accept') return acceptCommand(commandContext, invocation, { workspace, session, rest })
  if (command === 'project') return projectCommand(commandContext, invocation, { workspace, rest })
  if (command === 'settings') return settingsCommand(commandContext, invocation, { workspace, rest })
  // Режим обсуждения текущей спеки: `/dspec discuss` включает, `off` — выключает (FR-004).
  if (command === 'discuss') return discussCommand(commandContext, { workspace, session, rest })
  if (command === 'fix') return fixCommand(commandContext, invocation, { workspace, session, rest })
  return { kind: 'error', text: `Неизвестная команда: ${command}` }
}

export function apply(ctx, rawConfig) {
  const config = { ...DEFAULTS, ...(rawConfig ?? {}) }
  const commandContext = createCommandContext({ ctx, config })
  registerTaskIdentity(ctx, commandContext)
  attachPlanAutocheck(ctx, commandContext)

  // Контекстная секция: после /compact модель снова видит активную спеку;
  // стадию и следующий шаг называет /dspec status — секция остаётся стабильной.
  ctx.systemPrompt.section({
    name: 'dspec:context',
    order: 620,
    text: (context) => {
      const workspace = context?.agent?.session?.header?.cwd
        ?? context?.agent?.session?.header?.workspace
        ?? process.cwd()
      return contextSectionText({
        workspace,
        specsDir: config.specsDir,
        stateFile: commandContext.stateFileOf(workspace, commandContext.sessionInfoOf({ agent: context?.agent })),
        model: context?.modelSelection,
        recommended: config.orchestrator,
      })
    },
  })

  ctx.commands.register({
    name: 'dspec',
    description: 'Спека: new → plan → build → accept (проверки артефактов, гейты, доказательства)',
    input: { hint: 'new <тема|ТЗ> | plan [замечание] | opinion | <текст> | build | accept | status | switch <id> | detach | handoff | debt | settings [spec <к>=<v> | spec reset <к> | <к>=<v>] | discuss [off]' },
    async handler(invocation) {
      const workspace = workspaceOf(invocation)
      await commandContext.applyPendingTask?.(invocation, workspace)
      const session = await commandContext.resolveSession(invocation, workspace)
      if (session === undefined) {
        return { kind: 'error', text: 'Сессия не опознана: несколько сессий с одним именем. Выберите сессию в диалоге или задайте уникальное имя.' }
      }
      const { command, rest } = parseArgs(invocation.rawInput)
      try {
        return await dispatch(commandContext, invocation, { workspace, session, command, rest })
      } catch (error) {
        return { kind: 'error', text: `/dspec: ${error instanceof Error ? error.message : String(error)}` }
      }
    },
  })

  // Панель в web-клиенте читает этот маршрут; без webServer (CLI/TUI) он просто не нужен.
  const { register } = createPanel({ ctx, commandContext })
  ctx.inject(['webServer'], register)
}
