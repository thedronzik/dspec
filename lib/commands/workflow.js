/**
 * `/dspec build` — единственная команда запуска работ: идемпотентна и
 * продолжает с текущей стадии (проверки → Г1 → реализация → проверка).
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { allTasksDone, readSessionState, writeSessionState } from '../state.js'
import { buildStep, checksFor } from '../router.js'
import { artifactsHash, invalidateStaleApproval } from '../approval.js'
import { repairFlow } from './repair.js'
import { runStage } from './spec.js'

/** Обработчик `/dspec build`. */
export async function buildCommand(commandContext, invocation, { workspace, session }) {
  const { config, specDirOf, stageFor, relativeSpecPath, quickOf, stateFileOf } = commandContext
  const state = await readSessionState(workspace, config, session.id)
  if (state.spec === undefined) {
    return { kind: 'error', text: 'Нет активной спеки. Создайте: /dspec new <тема/ссылка>' }
  }
  const specDir = specDirOf(workspace, config.specsDir, state.spec)
  // Правка артефактов после одобрения отменяет его: сначала снова проверка.
  const reset = await invalidateStaleApproval({ workspace, stateFile: stateFileOf(workspace, session), specDir, state })
  const current = reset ? await readSessionState(workspace, config, session.id) : state
  const quick = current.mode === 'quick' || quickOf(specDir)
  const stage = stageFor(specDir, current)
  const step = buildStep(stage, quick)

  if (step.action === 'done') {
    return { kind: 'success', text: `${state.spec}: ${step.text}` }
  }
  if (step.action === 'blocked') {
    return {
      kind: 'error',
      text: `${state.spec}: ${step.text}. Текущая стадия: ${stage}.`,
    }
  }

  if (step.action === 'approve') {
    const checks = await checksFor(specDir)
    const problems = [
      ...checks.spec.problems.map((problem) => `functional-spec.md: ${problem}`),
      ...checks.tasks.problems.map((problem) => `tasks.md: ${problem}`),
    ]
    if (!checks.spec.ok || !checks.tasks.ok) {
      return repairFlow(commandContext, invocation, {
        specDirRel: relativeSpecPath(workspace, specDir),
        problems,
        command: '/dspec build',
      })
    }
    const hash = await artifactsHash(specDir)
    await writeSessionState(workspace, config, session.id, session.name, {
      ...current,
      stage: 'approved',
      approvedAt: new Date().toISOString(),
      approvalHash: hash,
    })
  }

  if (step.action === 'verify') {
    // Проверка идёт только когда работы закрыты: иначе verify-промпт
    // упрётся в открытые задачи и получится круг build ↔ verify.
    const tasksFile = path.join(specDir, 'tasks.md')
    const tasksText = existsSync(tasksFile) ? readFileSync(tasksFile, 'utf8') : ''
    if (allTasksDone(tasksText)) {
      const sent = await runStage(commandContext, invocation, {
        workspace,
        stage: 'verify',
        specDir,
        specsDir: config.specsDir,
      })
      return {
        kind: 'success',
        text: sent
          ? `Продолжаю (${state.spec}): ${step.text}.`
          : 'Промпт проверки не отправлен: напишите «выполняй этап verify».',
      }
    }
  }

  // approve продолжается реализацией в том же ходе: build = approve + implement + verify.
  const sent = await runStage(commandContext, invocation, { workspace, stage: 'build', specDir, specsDir: config.specsDir })
  const prefix = reset ? 'одобрение сброшено (артефакты менялись) и выдано заново. ' : ''
  return {
    kind: 'success',
    text: sent
      ? `Запущено (${state.spec}): ${prefix}${step.text}. Отчёт появится по завершении.`
      : 'Промпт build не отправлен: напишите «выполняй этап build».',
  }
}
