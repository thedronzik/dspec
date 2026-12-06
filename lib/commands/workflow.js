/**
 * `/dspec build` — единственная команда запуска работ: идемпотентна и
 * продолжает с текущей стадии (проверки → Г1 → реализация → проверка).
 */

import { readSessionState, writeSessionState } from '../state.js'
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

  // Вторая линия гейта (FR-003): стадия working сильнее файлов (решение об объёме
  // принято раньше), но на артефактах, которые сейчас не проходят проверки,
  // работы не начинаются — build отвечает списком проблем и предложением починки.
  if (step.action === 'implement') {
    const checks = await checksFor(specDir, { requireEvidence: commandContext.config?.evidence !== 'off' })
    if (!checks.spec.ok || !checks.tasks.ok) {
      // Следующий build не должен снова пройти тем же путём: пересчитанная
      // стадия запоминается как draft, пока артефакты не исправят.
      await writeSessionState(workspace, config, session.id, session.name, { ...current, stage: 'draft' })
      return repairFlow(commandContext, invocation, {
        specDirRel: relativeSpecPath(workspace, specDir),
        problems: [
          ...checks.spec.problems.map((problem) => `functional-spec.md: ${problem}`),
          ...checks.tasks.problems.map((problem) => `tasks.md: ${problem}`),
        ],
        command: '/dspec build',
        hint: 'Артефакты менялись после одобрения и не проходят проверки: сначала исправьте их',
      })
    }
  }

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
    // Проверки объёма и ошибки хуже пустой работы: build не одобряет объём,
    // который не сходится, и возвращает список проблем с предложением починки.
    const checks = await checksFor(specDir, { requireEvidence: commandContext.config?.evidence !== 'off' })
    if (!checks.spec.ok || !checks.tasks.ok) {
      return repairFlow(commandContext, invocation, {
        specDirRel: relativeSpecPath(workspace, specDir),
        problems: [
          ...checks.spec.problems.map((problem) => `functional-spec.md: ${problem}`),
          ...checks.tasks.problems.map((problem) => `tasks.md: ${problem}`),
        ],
        command: '/dspec build',
      })
    }
    const hash = await artifactsHash(specDir)
    await writeSessionState(workspace, config, session.id, session.name, {
      ...current,
      stage: 'working',
      approvedAt: new Date().toISOString(),
      approvalHash: hash,
    })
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
