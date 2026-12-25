/**
 * Раннер тестов dspec: без DSH и без модели.
 * Наборы лежат в test/verify/*.mjs и экспортируют run({ test, tmp }).
 * Проверяем то, что легко сломать: транслит, нумерацию, создание каталога,
 * разбор аргументов, стадии, роутер, механические проверки, контекст промпта,
 * сборку промптов implement/verify и цитату этапа (test/verify/quote.mjs).
 */

import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { run as runSlug } from './verify/slug.mjs'
import { run as runSpecFiles } from './verify/spec-files.mjs'
import { run as runState } from './verify/state.mjs'
import { run as runStages } from './verify/stages.mjs'
import { run as runRouter } from './verify/router.mjs'
import { run as runChecks } from './verify/checks.mjs'
import { run as runMarkdown } from './verify/markdown.mjs'
import { run as runTasksParse } from './verify/tasks-parse.mjs'
import { run as runTemplates } from './verify/templates.mjs'
import { run as runLibContract } from './verify/lib-contract.mjs'
import { run as runPrompts } from './verify/prompts.mjs'
import { run as runPromptsBudget } from './verify/prompts-budget.mjs'
import { run as runBudget } from './verify/budget.mjs'
import { run as runProject } from './verify/project.mjs'
import { run as runSettings } from './verify/settings.mjs'
import { run as runSettingsPanel } from './verify/settings-panel.mjs'
import { run as runSettingsPopover } from './verify/settings-popover.mjs'
import { run as runSettingsVisual } from './verify/settings-visual.mjs'
import { run as runSettingsRedesign } from './verify/settings-redesign.mjs'
import { run as runSettingsLayout } from './verify/settings-layout.mjs'
import { run as runSettingsRedesign2 } from './verify/settings-redesign2.mjs'
import { run as runSettingsTooltips } from './verify/settings-tooltips.mjs'
import { run as runSettingsCase } from './verify/settings-case.mjs'
import { run as runSettingsLiveDom } from './verify/settings-live-dom.mjs'
import { run as runSettingsColumns } from './verify/settings-columns.mjs'
import { run as runSettingsRowFr022 } from './verify/settings-row-fr022.mjs'
import { run as runCommands } from './verify/commands.mjs'
import { run as runHandoff } from './verify/handoff.mjs'
import { run as runDebt } from './verify/debt.mjs'
import { run as runAcceptStale } from './verify/accept-stale.mjs'
import { run as runAcceptStaleReview } from './verify/accept-stale-review.mjs'
import { run as runPlanGate } from './verify/plan-gate.mjs'
import { run as runPlanCommand } from './verify/plan-command.mjs'
import { run as runPlanMessage } from './verify/plan-message.mjs'
import { run as runPlanAutocheck } from './verify/plan-autocheck.mjs'
import { run as runNewGuard } from './verify/new-guard.mjs'
import { run as runRequest } from './verify/request.mjs'
import { run as runResponse } from './verify/response.mjs'
import { run as runQuote } from './verify/quote.mjs'
import { run as runOpinions } from './verify/opinions.mjs'
import { run as runDiscuss } from './verify/discuss.mjs'
import { run as runPanelHost } from './verify/panel-host.mjs'
import { run as runPanelPost } from './verify/panel-post.mjs'
import { run as runPanel } from './verify/panel.mjs'
import { run as runPanelModel } from './verify/panel-model.mjs'
import { run as runPanelStages } from './verify/panel-stages.mjs'
import { run as runSpecListStage } from './verify/spec-list-stage.mjs'
import { run as runSelf } from './verify/self.mjs'
import { run as runSlice1026 } from './verify/slice1-026.mjs'
import { run as runSlice2026 } from './verify/slice2-026.mjs'
import { run as runSlice3026 } from './verify/slice3-026.mjs'
import { run as runSlice4026 } from './verify/slice4-026.mjs'
import { run as runSlice5026 } from './verify/slice5-026.mjs'
import { run as runSessionBinding } from './verify/session-binding.mjs'
import { run as runTaskIdentity } from './verify/task-identity.mjs'
import { run as runTaskData } from './verify/task-data.mjs'

let passed = 0
const failures = []

async function test(label, fn) {
  try {
    await fn()
    passed += 1
  } catch (error) {
    failures.push(`${label}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

const tmp = await mkdtemp(path.join(os.tmpdir(), 'dspec-test-'))

await runSlug({ test, tmp })
await runSpecFiles({ test, tmp })
await runState({ test, tmp })
await runStages({ test, tmp })
await runRouter({ test, tmp })
await runChecks({ test, tmp })
await runMarkdown({ test })
await runTasksParse({ test, tmp })
await runTemplates({ test, tmp })
await runLibContract({ test, tmp })
await runPrompts({ test, tmp })
await runPromptsBudget({ test, tmp })
await runBudget({ test, tmp })
await runProject({ test, tmp })
await runSettings({ test, tmp })
await runSettingsPanel({ test })
await runSettingsPopover({ test })
await runSettingsVisual({ test })
await runSettingsRedesign({ test })
await runSettingsLayout({ test })
await runSettingsRedesign2({ test })
await runSettingsTooltips({ test })
await runSettingsCase({ test })
await runSettingsLiveDom({ test })
await runSettingsColumns({ test })
await runSettingsRowFr022({ test })
await runCommands({ test, tmp })
await runHandoff({ test, tmp })
await runDebt({ test, tmp })
await runAcceptStale({ test, tmp })
await runAcceptStaleReview({ test, tmp })
await runPlanGate({ test, tmp })
await runPlanCommand({ test, tmp })
await runPlanMessage({ test, tmp })
await runPlanAutocheck({ test, tmp })
await runNewGuard({ test, tmp })
await runRequest({ test, tmp })
await runResponse({ test })
await runQuote({ test })
await runOpinions({ test, tmp })
await runDiscuss({ test, tmp })
await runPanelHost({ test, tmp })
await runPanelPost({ test, tmp })
await runPanel({ test, tmp })
await runPanelModel({ test, tmp })
await runPanelStages({ test })
await runSpecListStage({ test, tmp })
await runSelf({ test, tmp })
await runSlice1026({ test, tmp })
await runSlice2026({ test, tmp })
await runSlice3026({ test })
await runSlice4026({ test })
await runSlice5026({ test })
await runSessionBinding({ test })
await runTaskIdentity({ test })
await runTaskData({ test })

await rm(tmp, { recursive: true, force: true })

if (failures.length > 0) {
  console.error(`FAILED ${failures.length}, passed ${passed}`)
  for (const failure of failures) console.error(` - ${failure}`)
  process.exit(1)
}
console.log(`OK: ${passed} тестов`)
