/**
 * Автопроверка плана после хода модели: одна повторная попытка точечного
 * ремонта в той же сессии. Новых агентов, сессий и handoff не создаёт.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { readSessionState, specFiles } from './state.js'
import { planGaps } from './plan.js'
import { PLAN_REPAIR_FILES, sendRepairPrompt } from './commands/repair.js'
import { deliver } from './deliver.js'

/** Больше одного авторемонта на один запуск plan не делаем. */
export const MAX_PLAN_REPAIRS = 1

/**
 * Решение по результату проверки: pass | repair | stop.
 * `attempts` — сколько авторемонтов уже отправлено.
 */
export function planAutocheckStep({ ok = false, attempts = 0, maxAttempts = MAX_PLAN_REPAIRS } = {}) {
  const used = Number.isFinite(Number(attempts)) ? Math.max(0, Number(attempts)) : 0
  const limit = Number.isFinite(Number(maxAttempts)) ? Math.max(0, Number(maxAttempts)) : MAX_PLAN_REPAIRS
  if (ok === true) return { action: 'pass', attempts: used }
  if (used < limit) return { action: 'repair', attempts: used + 1 }
  return { action: 'stop', attempts: used }
}

/**
 * Контроллер ожиданий проверки по ключу сессии. Зависимости передаются
 * функциями, чтобы тестировать переходы без DSH и модели.
 */
export function createPlanAutocheck({ check, repair, report, maxAttempts = MAX_PLAN_REPAIRS } = {}) {
  const pending = new Map()

  const schedule = (key, task) => {
    if (key === undefined || key === null || key === '') return false
    pending.set(String(key), {
      ...task,
      attempts: 0,
      maxAttempts: Number.isFinite(Number(task?.maxAttempts)) ? Number(task.maxAttempts) : maxAttempts,
      busy: false,
    })
    return true
  }

  const cancel = (key) => {
    if (key === undefined || key === null) return false
    return pending.delete(String(key))
  }

  const cancelAgent = (agent) => {
    let removed = false
    for (const [key, task] of pending) {
      if (task?.agent === agent) {
        pending.delete(key)
        removed = true
      }
    }
    return removed
  }

  const handleTurnEnd = async (key) => {
    const id = String(key ?? '')
    const task = pending.get(id)
    if (task === undefined || task.busy === true) return { action: 'none', attempts: 0, problems: [] }
    task.busy = true
    try {
      let checked
      try {
        checked = await check(task)
      } catch (error) {
        pending.delete(id)
        return { action: 'stop', attempts: task.attempts, problems: [error instanceof Error ? error.message : String(error)] }
      }
      const problems = Array.isArray(checked?.problems) ? checked.problems : []
      const step = planAutocheckStep({ ok: checked?.ok === true, attempts: task.attempts, maxAttempts: task.maxAttempts })
      task.attempts = step.attempts
      if (step.action === 'pass') {
        pending.delete(id)
        return { action: 'pass', attempts: step.attempts, problems: [] }
      }
      if (step.action === 'repair') {
        let sent = false
        try {
          sent = (await repair(task, problems)) === true
        } catch {
          sent = false
        }
        if (sent) return { action: 'repair', attempts: step.attempts, problems }
        pending.delete(id)
        try {
          await report(task, problems)
        } catch {
          // Сообщение о провале — вспомогательное: проверка уже остановлена.
        }
        return { action: 'stop', attempts: step.attempts, problems }
      }
      pending.delete(id)
      try {
        await report(task, problems)
      } catch {
        // Сообщение о провале — вспомогательное: проверка уже остановлена.
      }
      return { action: 'stop', attempts: step.attempts, problems }
    } finally {
      if (pending.get(id) === task) task.busy = false
    }
  }

  return {
    schedule,
    cancel,
    cancelAgent,
    handleTurnEnd,
    peek: (key) => pending.get(String(key ?? '')),
    size: () => pending.size,
  }
}

/** Подключить автопроверку к хосту и контексту команд. */
export function attachPlanAutocheck(ctx, commandContext) {
  const autocheck = createPlanAutocheck({
    check: async (task) => {
      // Идентичность задачи могла переименовать каталог в конце этого же хода.
      // Дожидаемся применения и берём актуальный путь из указателя сессии.
      await commandContext.waitTaskIdentity?.(task.sessionId)
      if (task.workspace && task.sessionId) {
        const state = await readSessionState(task.workspace, commandContext.config, task.sessionId)
        if (typeof state.spec === 'string' && state.spec !== '') {
          const next = path.resolve(task.workspace, commandContext.config.specsDir, state.spec)
          if (existsSync(next)) {
            task.specDir = next
            task.where = path.relative(task.workspace, next).split(path.sep).join('/')
          }
        }
      }
      const gaps = planGaps(specFiles(task.specDir, task.state ?? {}))
      return {
        ok: gaps.missing.length === 0 && gaps.problems.length === 0,
        problems: [
          ...gaps.missing.map((file) => `нет файла ${file}`),
          ...gaps.problems,
        ],
      }
    },
    repair: async (task, problems) => sendRepairPrompt(
      { agent: task.agent },
      { specDirRel: task.where, problems, command: '/dspec plan', files: PLAN_REPAIR_FILES },
    ),
    report: async (task, problems) => deliver(
      { agent: task.agent },
      [
        'Проверки плана не прошли после автоматического ремонта. Артефакты больше не правь;',
        'сообщи пользователю эти проблемы и остановись:',
        ...problems.map((problem) => `- ${problem}`),
      ].join('\n'),
    ),
  })
  commandContext.planAutocheck = autocheck
  if (typeof ctx?.on === 'function') {
    ctx.on('session/event', (session, event) => {
      if (event?.type !== 'turn/end') return
      const id = session?.id ?? session?.header?.id
      if (id !== undefined && id !== null && id !== '') void autocheck.handleTurnEnd(id)
    })
    ctx.on('agent/disposed', (payload) => autocheck.cancelAgent(payload?.agent))
    ctx.on('session/disposed', (session) => {
      const id = session?.id ?? session?.header?.id
      if (id !== undefined && id !== null && id !== '') autocheck.cancel(id)
    })
  }
  return autocheck
}
