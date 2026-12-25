/**
 * `/dspec plan` — «пинок» активной спеки: не знать, где остановились, и продолжить.
 *
 * Поведение по стадии (FR спеки 024 переосмыслена):
 *   draft  — довести план до `ready`; если артефакты сломаны, plan-промпт их починит;
 *   ready  — перепроверить; взять в работу (`build`) или дать мнение по спеке;
 *   working — назвать прогресс и команду `/dspec build`, работы не запускать;
 *   review — сообщить, что дальше `/dspec accept`;
 *   done   — сообщить, что спека закрыта.
 *
 * `note` после `plan` — по-прежнему замечание к плану: с ним команда идёт в plan
 * на любой стадии, а не спрашивает «что делаем».
 */

import { existsSync } from 'node:fs'

import { readConfig, readSessionState, specFiles } from './state.js'
import { checksFor, specGaps } from './router.js'
import { progress } from './checks.js'
import { runStage } from './run-stage.js'
import { buildCommand } from './commands/workflow.js'
import { PLAN_REPAIR_FILES, sendRepairPrompt } from './commands/repair.js'

/** Ошибка команды без активной спеки: продолжать нечего (AC-003). */
const NO_ACTIVE_SPEC = 'Нет активной спеки: /dspec plan работает с активной спекой. Создать — /dspec new <тема|ТЗ>, выбрать — /dspec switch <id>.'

/** Сколько проблем проверок попадает в ответ: остальные видны в файлах. */
const PROBLEMS_MAX = 5

/**
 * Чего не хватает для `ready`: отсутствующие файлы плана и первые проблемы
 * проверок — те же источники и порядок, что у блока «Чего не хватает» в
 * сообщении этапа и у отказа build (спека 024).
 *
 * @param {object} files — результат `specFiles`.
 * @returns {{ missing: string[], problems: string[] }}
 */
export function planGaps(files = {}) {
  const gaps = specGaps(files)
  return { missing: gaps.missing, problems: gaps.problems.slice(0, PROBLEMS_MAX) }
}

/** Строка ответа «чего не хватает»: файлы и проверки, без повторов. */
function gapLines(gaps) {
  const lines = gaps.missing.map((file) => `- нет файла ${file}`)
  for (const problem of gaps.problems) lines.push(`- ${problem}`)
  return lines
}

/** Вопрос на готовом плане: взять в работу, дать мнение или остановиться. */
function readyQuestions() {
  return [{
    id: 'ready',
    header: 'План готов',
    question: 'План проходит проверки. Что делаем?',
    options: [
      { label: 'взять в работу', description: 'Запустить /dspec build: Г1, реализация и проверка AC' },
      { label: 'мнение по спеке', description: 'Перечитать артефакты и дать оценку, ничего не меняя' },
      { label: 'остановиться', description: 'Оставить спеку в ready' },
    ],
  }]
}

/** Выбор на готовом плане: 'build' | 'opinion' | 'stop' | undefined (нет ответа). */
function readyChoice(result) {
  const selected = result?.answers?.find((item) => item.id === 'ready')?.selected?.[0]
  if (selected === 'взять в работу') return 'build'
  if (selected === 'мнение по спеке') return 'opinion'
  if (selected === 'остановиться') return 'stop'
  return undefined
}

/** Вопрос на идущих работах: продолжить, только статус или остановиться. */
function workingQuestions() {
  return [{
    id: 'working',
    header: 'Работы идут',
    question: 'Продолжить работы или показать статус?',
    options: [
      { label: 'продолжить работы', description: 'Запустить /dspec build с текущей стадии' },
      { label: 'только статус', description: 'Ничего не менять, назвать прогресс' },
      { label: 'остановиться', description: 'Оставить как есть' },
    ],
  }]
}

/** Выбор на working: 'build' | 'status' | 'stop' | undefined. */
function workingChoice(result) {
  const selected = result?.answers?.find((item) => item.id === 'working')?.selected?.[0]
  if (selected === 'продолжить работы') return 'build'
  if (selected === 'только статус') return 'status'
  if (selected === 'остановиться') return 'stop'
  return undefined
}

/**
 * Отправить этап opinion: перечитать спеку и дать мнение, ничего не меняя.
 * @returns {Promise<{ kind: 'success'|'error', text: string }>}
 */
async function sendOpinion(commandContext, invocation, { workspace, specDir, where }) {
  try {
    const sent = await runStage(commandContext, invocation, {
      workspace,
      stage: 'opinion',
      specDir,
      specsDir: commandContext.config.specsDir,
    })
    return sent === true
      ? { kind: 'success', text: `Мнение по спеке (${where}): промпт отправлен модели.` }
      : { kind: 'error', text: `Мнение по спеке (${where}): промпт не отправлен — напишите модели «выполняй этап opinion».` }
  } catch (error) {
    return { kind: 'error', text: `Мнение по спеке (${where}): этап не собран — ${error instanceof Error ? error.message : String(error)}` }
  }
}

/**
 * `/dspec opinion`: явное мнение по активной спеке, без вопроса и без работ.
 * Раньше это был скрытый fallback `/dspec plan` на ready — команда не называлась.
 */
export async function opinionCommand(commandContext, invocation, { workspace, session }) {
  const { config, specDirOf, relativeSpecPath } = commandContext
  const state = await readSessionState(workspace, config, session.id, session.createdAt)
  if (state.spec === undefined || state.spec === '') {
    return { kind: 'error', text: 'Нет активной спеки: /dspec opinion работает с активной спекой.' }
  }
  const specDir = specDirOf(workspace, config.specsDir, state.spec)
  if (!existsSync(specDir)) return { kind: 'error', text: `Каталог спеки не найден: ${state.spec}. Создать — /dspec new <тема|ТЗ>.` }
  return sendOpinion(commandContext, invocation, { workspace, specDir, where: relativeSpecPath(workspace, specDir) })
}

/**
 * `/dspec plan [замечание]`: пинок активной спеки.
 * Замечание уходит в сообщение этапа как аргумент (`Аргументы: …`) — это не CR
 * и не новая спека: ни `cr`, ни `reportStaleAt`, ни стадия не пишутся.
 */
export async function planCommand(commandContext, invocation, { workspace, session, rest = '' }) {
  const { config, specDirOf, relativeSpecPath, stageFor, quickOf, askUser } = commandContext
  const note = String(rest ?? '').trim()
  const state = await readSessionState(workspace, config, session.id, session.createdAt)
  if (state.spec === undefined || state.spec === '') return { kind: 'error', text: NO_ACTIVE_SPEC }
  const specDir = specDirOf(workspace, config.specsDir, state.spec)
  // Каталог мог исчезнуть: без него плану нечего дописывать, и создавать его
  // команда не должна (AC-003) — только назвать путь.
  if (!existsSync(specDir)) return { kind: 'error', text: `Каталог спеки не найден: ${state.spec}. Создать — /dspec new <тема|ТЗ>.` }

  const where = relativeSpecPath(workspace, specDir)
  const stage = stageFor(specDir, state)
  const files = specFiles(specDir, state)
  const quick = state.mode === 'quick' || quickOf(specDir) || files.quick

  /** Поставить автопроверку после хода модели; новый plan сбрасывает попытку. */
  const scheduleCheck = () => {
    commandContext.planAutocheck?.schedule(session.id, {
      sessionId: session.id,
      agent: invocation?.agent,
      workspace,
      specDir,
      where,
      state: { ...state },
    })
  }

  /** Этап plan: дописать/починить артефакты до ready. */
  const planStage = async () => {
    const current = specFiles(specDir, state)
    const gaps = planGaps(current)
    const targetRepair = note === ''
      && stage === 'draft'
      && current.hasSpec === true
      && current.hasTech === true
      && current.hasTasks === true
      && gaps.missing.length === 0
      && gaps.problems.length > 0
    if (targetRepair) {
      let sent
      try {
        sent = await sendRepairPrompt(invocation, {
          specDirRel: where,
          problems: gaps.problems,
          command: '/dspec plan',
          files: PLAN_REPAIR_FILES,
        })
      } catch (error) {
        return { kind: 'error', text: `Ремонт плана (${where}): этап не собран — ${error instanceof Error ? error.message : String(error)}` }
      }
      if (sent === true) scheduleCheck()
      const lines = [
        `План (${where}): отправлен точечный ремонт.`,
        'Проблемы:',
        ...gaps.problems.map((problem) => `- ${problem}`),
        sent === true
          ? 'После ответа модели проверка повторится автоматически.'
          : 'Промпт не отправлен — напишите модели «выполняй этап plan», и она допишет артефакты.',
      ]
      return sent === true ? { kind: 'success', text: lines.join('\n') } : { kind: 'error', text: lines.join('\n') }
    }
    let sent
    try {
      sent = await runStage(commandContext, invocation, {
        workspace,
        stage: 'plan',
        // Абсолютный путь, как у build: `runStage` читает по нему тему и стадию.
        specDir,
        specsDir: config.specsDir,
        note,
      })
    } catch (error) {
      return { kind: 'error', text: `План (${where}): этап не собран — ${error instanceof Error ? error.message : String(error)}` }
    }
    const lines = [`План (${where})${note === '' ? '' : `; замечание: ${note}`}.`]
    if (gaps.missing.length > 0 || gaps.problems.length > 0) {
      lines.push('Чего не хватает:', ...gapLines(gaps))
    } else {
      lines.push('Артефакты на месте: план дописывается по замечанию или по текущей спеке.')
    }
    lines.push(
      sent === true
        ? 'Промпт этапа plan отправлен модели.'
        : 'Промпт не отправлен — напишите модели «выполняй этап plan», и она допишет артефакты.',
    )
    const text = lines.join('\n')
    if (sent === true) scheduleCheck()
    return sent === true ? { kind: 'success', text } : { kind: 'error', text }
  }

  const opinionStage = () => sendOpinion(commandContext, invocation, { workspace, specDir, where })

  // Замечание — это планирование, даже если спека уже ready.
  if (note !== '' || stage === 'draft') return planStage()

  if (stage === 'ready') {
    // «Перепроверить»: механические проверки, а не доверие сохранённой стадии.
    const localConfig = await readConfig(workspace, config.configFile, config)
    const checks = await checksFor(specDir, { requireEvidence: localConfig.evidence !== 'off', quick })
    if (!checks.spec.ok || !checks.tasks.ok) return planStage()
    const choice = readyChoice(await askUser(invocation, readyQuestions()))
    if (choice === 'stop') return { kind: 'success', text: `План (${where}) готов; ничего не менял.` }
    if (choice === 'build') return buildCommand(commandContext, invocation, { workspace, session })
    if (choice === 'opinion') return opinionStage()
    // Нет ответа/сервиса вопросов — не тратим отдельный вызов модели:
    // называем обе доступные команды и оставляем выбор человеку.
    return {
      kind: 'success',
      text: `План (${where}) проходит проверки. Дальше: /dspec build — взять в работу; /dspec opinion — мнение по спеке.`,
    }
  }

  if (stage === 'working') {
    // «Продолжай» не должно молча запускать дорогой build: спрашиваем. Нет
    // сервиса вопросов — показываем прогресс и команду, а не угадываем.
    const p = progress(files.tasksText)
    const left = p.tasksTotal > 0 ? `задачи ${p.tasksDone}/${p.tasksTotal}; ` : ''
    const choice = workingChoice(await askUser(invocation, workingQuestions()))
    if (choice === 'build') return buildCommand(commandContext, invocation, { workspace, session })
    if (choice === 'stop') return { kind: 'success', text: `Работы (${where}) не трогал.` }
    return { kind: 'success', text: `Работы идут (${where}): ${left}продолжить — /dspec build.` }
  }
  if (stage === 'review') {
    return { kind: 'success', text: `Результат (${where}) проверен: дальше /dspec accept.` }
  }
  if (stage === 'done') {
    return { kind: 'success', text: `Спека (${where}) закрыта.` }
  }
  return { kind: 'error', text: `План (${where}): неизвестная стадия ${stage}.` }
}
