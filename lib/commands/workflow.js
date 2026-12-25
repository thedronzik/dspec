/**
 * `/dspec build` — единственная команда запуска работ: идемпотентна и
 * продолжает с текущей стадии (проверки → Г1 → реализация → проверка).
 */

import { normalizeStage, readSpecState, readSessionState, specFiles, writeSessionState } from '../state.js'
import { buildStep, checksFor, commandForStage } from '../router.js'
import { artifactsHash, invalidateStaleApproval } from '../approval.js'
import { repairFlow } from './repair.js'
import { runStage } from './spec.js'

/**
 * Состояние одобрения: стадия, дата и отпечаток текущих артефактов.
 *
 * Отметка `reportStaleAt` при одобрении снимается (AC-008): она относится к
 * прошлому объёму, а отчёт этого прогона пишется уже после одобрения. Иначе
 * отчёт, записанный в ту же миллисекунду, что и отметка, выглядел бы устаревшим,
 * и закрытые задачи навсегда застревали бы в `working`.
 *
 * Снимается через `null`: состояние пишется слиянием с диском, и `delete`
 * вернул бы старую отметку из прочитанного файла (`writeSpecState` снимает
 * ключ со значением `null` уже после слияния).
 */
function approvalState(state, hash, at = new Date().toISOString()) {
  return { ...state, approvedAt: at, approvalHash: hash, reportStaleAt: null }
}

/** Сверить одобрение с текущими артефактами и, если разошлось, записать новое. */
async function reconcileApproval({ workspace, config, session, specDir, current }) {
  const saved = await readSpecState(specDir)
  // done — решение человека: служебная правка отпечатка его не трогает.
  if (normalizeStage(saved.stage) === 'done') return false
  const hash = await artifactsHash(specDir)
  if (hash === current.approvalHash) return false
  const at = typeof current.approvedAt === 'string' && current.approvedAt !== ''
    ? current.approvedAt
    : new Date().toISOString()
  await writeSessionState(workspace, config, session.id, session.name, {
    ...current,
    ...saved,
    ...approvalState({}, hash, at),
    stage: saved.stage ?? current.stage,
  })
  return true
}

/** Обработчик `/dspec build`. */
export async function buildCommand(commandContext, invocation, { workspace, session }) {
  const { config, specDirOf, stageFor, relativeSpecPath, quickOf, stateFileOf } = commandContext
  commandContext.planAutocheck?.cancel(session.id)
  const state = await readSessionState(workspace, config, session.id, session.createdAt)
  if (state.spec === undefined) {
    return { kind: 'error', text: 'Нет активной спеки. Создайте: /dspec new <тема/ссылка>' }
  }
  const specDir = specDirOf(workspace, config.specsDir, state.spec)
  // Правка артефактов после одобрения отменяет его: сначала снова проверка.
  const reset = await invalidateStaleApproval({ workspace, stateFile: stateFileOf(workspace, session), specDir, state })
  const current = reset ? await readSessionState(workspace, config, session.id, session.createdAt) : state
  const files = specFiles(specDir, current)
  const quick = current.mode === 'quick' || quickOf(specDir) || files.quick
  const stage = stageFor(specDir, current)
  const step = buildStep(stage, quick, files.missingPlan)
  const requireEvidence = commandContext.config?.evidence !== 'off'

  // Вторая линия гейта (FR-003): стадия working сильнее файлов (решение об объёме
  // принято раньше), но на артефактах, которые сейчас не проходят проверки,
  // работы не начинаются — build отвечает списком проблем и предложением починки.
  if (step.action === 'implement') {
    const checks = await checksFor(specDir, { requireEvidence, quick })
    const problems = [
      ...checks.spec.problems.map((problem) => `functional-spec.md: ${problem}`),
      ...checks.tasks.problems.map((problem) => `tasks.md: ${problem}`),
    ]
    if (problems.length > 0) {
      // Следующий build не должен снова пройти тем же путём: пересчитанная
      // стадия запоминается как draft, пока артефакты не исправят.
      await writeSessionState(workspace, config, session.id, session.name, { ...current, stage: 'draft' })
      return repairFlow(commandContext, invocation, {
        specDirRel: relativeSpecPath(workspace, specDir),
        problems,
        command: '/dspec build',
        hint: 'Артефакты менялись после одобрения и не проходят проверки: сначала исправьте их',
      })
    }
  }

  if (step.action === 'done') {
    return { kind: 'success', text: `${state.spec}: ${step.text}` }
  }
  if (step.action === 'blocked') {
    // FR-005, AC-010: у не-quick спеки нет техспеки или tasks.md — работы не
    // начинаются, а ответ называет недостающие артефакты вместе с прочими
    // проблемами. Рычаг draft — `/dspec plan` (AC-007 спеки 024): починка
    // зовёт именно его, а не повторный build, который снова откажет.
    const plan = commandForStage('draft')
    if (files.missingPlan.length > 0) {
      const problems = [
        ...files.missingPlan.map((file) => `нет файла ${file}`),
        ...files.specProblems.map((problem) => `functional-spec.md: ${problem}`),
        ...files.tasksProblems.map((problem) => `tasks.md: ${problem}`),
      ]
      return repairFlow(commandContext, invocation, {
        specDirRel: relativeSpecPath(workspace, specDir),
        problems,
        command: plan,
        hint: `План неполный: работы идут только по спеке, техрешению и задачам — допишите их через ${plan}`,
      })
    }
    return {
      kind: 'error',
      text: `${state.spec}: ${step.text}. Текущая стадия: ${stage}.`,
    }
  }

  if (step.action === 'approve') {
    // Проверки объёма и ошибки хуже пустой работы: build не одобряет объём,
    // который не сходится, и возвращает список проблем с предложением починки.
    const checks = await checksFor(specDir, { requireEvidence, quick })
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
    await writeSessionState(workspace, config, session.id, session.name, {
      ...approvalState(current, await artifactsHash(specDir)),
      stage: 'working',
    })
  } else {
    // Идемпотентность (AC-007): отпечаток разошёлся без новой стадии —
    // одобрение обновляется под текущие артефакты, из review в working
    // спека не уходит и прогон ничего не откатывает.
    await reconcileApproval({ workspace, config, session, specDir, current })
  }

  // approve продолжается реализацией в том же ходе: build = approve + implement + verify.
  const sent = await runStage(commandContext, invocation, { workspace, stage: 'build', specDir, specsDir: config.specsDir, quick })
  const prefix = reset ? 'одобрение сброшено (артефакты менялись) и выдано заново. ' : ''
  return {
    kind: 'success',
    text: sent
      ? `Запущено (${state.spec}): ${prefix}${step.text}. Отчёт появится по завершении.`
      : 'Промпт build не отправлен: напишите «выполняй этап build».',
  }
}
