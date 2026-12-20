/**
 * Отправка модели промпта внутреннего этапа: plan / build / verify / opinion.
 *
 * Вынесено из `commands/spec.js`, чтобы команда создания (`new`) и команда
 * `plan` собирали сообщение теми же руками, что `build`, а не дублировали
 * настройки, цитату и блок «Чего не хватает».
 */

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { readConfig, readSessionState, reportIsFresh, specFiles } from './state.js'
import { checksFor, specGaps } from './router.js'
import { buildStageMessage, specTopic } from './stage-message.js'
import { projectFileRel, projectReport, projectState } from './project.js'
import { formatSpecQuote, gatesFor } from './status-ui.js'
import { deliver } from './deliver.js'
import { effectiveOpinions } from './opinions.js'
import { approvalIsStale, completedMismatchWarning, pickBatching, pickMaxSubagents } from './approval.js'
import { stepCommand } from './commands/status.js'
import { reportStatuses } from './checks.js'

/** Текст спеки для решения об обсуждении; нет файла — пустая строка. */
async function specTextOf(specDir) {
  try {
    return await readFile(path.join(specDir, 'functional-spec.md'), 'utf8')
  } catch {
    return ''
  }
}

/** Чего не хватает для плана: блок только у этапа plan. */
const runStageGaps = (stage, workspace, specDir, state) =>
  (stage === 'plan' ? specGaps(specFiles(path.resolve(workspace, specDir), state)) : undefined)

/** Проблемы проверок артефактов с префиксом файла: только провалившиеся. */
async function checkErrors(specDir, requireEvidence, quick = false) {
  const checks = await checksFor(specDir, { requireEvidence, quick })
  const files = { spec: 'functional-spec.md', tasks: 'tasks.md', report: 'verification-report.md', coverage: 'verification-report.md' }
  return Object.entries(files).flatMap(([name, file]) => (checks[name]?.ok === false
    ? (checks[name].problems ?? []).map((problem) => `${file}: ${problem}`)
    : []))
}

/** Причины для строки `errors` цитаты: проверки и предупреждения, не больше пяти. */
async function quoteErrors(specDir, requireEvidence, warnings, quick = false) {
  const reasons = [...await checkErrors(specDir, requireEvidence, quick), ...warnings]
  const out = reasons.map((reason) => String(reason ?? '').replace(/\s+/gu, ' ').trim()).filter((text) => text !== '')
  return [...new Set(out)].slice(0, 5)
}

/**
 * Отправить модели промпт внутреннего шага. `note` — замечание `/dspec plan`.
 * @returns {Promise<boolean>} доставлено ли сообщение.
 */
export async function runStage(commandContext, invocation, { workspace, stage, specDir, specsDir, quick: quickFlag, note = '' }) {
  const { config, stageFor, nextFor, resolveSession, relativeSpecPath, quickOf, sliceCountOf } = commandContext
  const topic = await specTopic(specDir, path.basename(specDir))
  const localConfig = await readConfig(workspace, config.configFile, config)
  const session = await resolveSession(invocation, workspace)
  const state = session === undefined ? {} : await readSessionState(workspace, config, session.id, session.createdAt)
  const specStage = stageFor(specDir, state ?? {})
  const step = nextFor(specDir, specStage)
  const quick = quickFlag === true || state.mode === 'quick' || quickOf(specDir) || specFiles(specDir).quick
  const warnings = []
  if (await approvalIsStale(specDir, state)) {
    warnings.push('одобрение устарело: артефакты менялись после рабочей стадии — нужен /dspec build')
  }
  const mismatch = completedMismatchWarning(state, specDir)
  if (mismatch !== '') warnings.push(mismatch)
  const projectLine = projectReport(projectState(workspace, config.specsDir, localConfig)).split('\n')[0]
  if (projectLine !== '') warnings.push(projectLine)
  const errors = await quoteErrors(specDir, localConfig.evidence !== 'off', warnings, quick)
  let reportOpen = { fail: [], notTested: [] }
  try {
    reportOpen = reportStatuses(await readFile(path.join(specDir, 'verification-report.md'), 'utf8'))
  } catch {
    // отчёта нет — предложение приёмки не меняется
  }
  const openLabels = [...reportOpen.fail, ...reportOpen.notTested.map((ac) => `${ac}: NOT TESTED`)]
  const openBlocked = specStage === 'review' && openLabels.length > 0
  const tasksText = await readFile(path.join(specDir, 'tasks.md'), 'utf8').catch(() => '')
  const requestFile = existsSync(path.join(specDir, 'request.md'))
    ? relativeSpecPath(workspace, path.join(specDir, 'request.md'))
    : ''
  const message = await buildStageMessage({
    stage,
    specDir: relativeSpecPath(workspace, specDir),
    topic,
    requestFile,
    specsDir,
    workspace,
    projectPath: projectFileRel(workspace, localConfig),
    quick,
    batching: pickBatching(localConfig.batching, sliceCountOf(specDir)),
    reviewMinSlices: localConfig.reviewMinSlices,
    slicesPerRun: localConfig.slicesPerRun,
    maxSubagents: pickMaxSubagents(localConfig.maxSubagentsPerRun, tasksText),
    regressionSlice: localConfig.regressionSlice,
    review: localConfig.review,
    crs: Array.isArray(state.cr) ? state.cr : [],
    specText: await specTextOf(specDir),
    opinions: effectiveOpinions(state, localConfig),
    roles: localConfig.roles ?? 'auto',
    gaps: runStageGaps(stage, workspace, specDir, state),
    note,
    specQuote: formatSpecQuote({
      spec: path.basename(specDir),
      stage: specStage,
      topic,
      next: openBlocked ? 'вернуть в работу: /dspec <замечание>' : stepCommand(step.step),
      action: openBlocked ? `⚠️ **Вернуть в работу:** исправить ${openLabels.join(', ')}` : step.text,
      errors,
      warnings,
      gates: gatesFor({ stage: specStage, state, hasFreshReport: reportIsFresh(specDir, state) }),
    }),
  })
  return deliver(invocation, message)
}
