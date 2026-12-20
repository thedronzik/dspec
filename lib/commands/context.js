/**
 * Общий контекст команд: то, что раньше лежало вложенными помощниками внутри
 * `apply`. Обработчики команд получают этот объект и возвращают `{ kind, text }`.
 *
 * Здесь только чтение состояния, стадий и вызовы хоста — тексты ответов живут
 * в модулях команд.
 */

import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import {
  deriveStage,
  listSpecs,
  readConfig,
  readSessionState,
  readSpecState,
  sessionStatePath,
  sessionStates,
  specFiles,
} from '../state.js'
import { machineChecks } from '../router.js'
import { parseSlices, progress } from '../checks.js'
import { projectFileRel, projectState } from '../project.js'
import { specStatusOf } from '../status-ui.js'
import { nextStepFor } from '../stage-message.js'

/**
 * Стадии всех спек каталога по их собственным `state.json` (FR-005 спеки 025):
 * `deriveStage(specDir, readSpecState(specDir))` — ровно тот расчёт, что у снимка
 * активной спеки на панели. Общее состояние сессии сюда не входит: оно несёт
 * лишь указатель, какая спека активна, и может отставать от каталога.
 *
 * @param {string} root — каталог спек.
 * @param {Array<{ dir: string }>} specs — результат listSpecs.
 * @returns {Promise<Map<string, string>>} стадия по каталогу спеки.
 */
export async function stagesBySpec(root, specs) {
  const stages = new Map()
  for (const spec of specs) {
    const specDir = path.join(root, spec.dir)
    stages.set(spec.dir, deriveStage(specDir, await readSpecState(specDir)))
  }
  return stages
}

/**
 * Собрать контекст для обработчиков команд.
 *
 * @param {{ ctx: object, config: object }} input
 */
export function createCommandContext({ ctx, config }) {
  /**
   * Стадия спеки по файлам и её состоянию. deriveStage синхронный: свежий
   * отчёт и закрытые задачи учтены внутри, отдельной надстройки не нужно.
   */
  const stageFor = (specDir, state) => deriveStage(specDir, state ?? {})

  /** Собрать снимок состояния: спеки, активная спека, стадии. */
  const inspectStatus = async (invocation, workspace) => {
    const root = path.resolve(workspace, config.specsDir)
    const specs = await listSpecs(root)
    const session = await resolveSession(invocation, workspace)
    const state = session === undefined ? {} : await readSessionState(workspace, config, session.id, session.createdAt)
    const localConfig = await readConfig(workspace, config.configFile, config)
    // FR-005 (спека 025): стадия каждой строки списка — по каталогу этой спеки
    // (`deriveStage(specDir, readSpecState(specDir))`), как на панели. Общее
    // состояние сессии говорит лишь о том, какая спека активна, и стадию
    // строки не задаёт: иначе одно состояние давало бы разные ответы.
    const stages = await stagesBySpec(root, specs)
    const active = specs.find((spec) => spec.dir === state.spec)
    return {
      root,
      specs,
      state,
      localConfig,
      stages,
      active,
      hasProject: existsSync(path.resolve(workspace, projectFileRel(workspace, config))),
      project: projectState(workspace, config.specsDir, localConfig),
      stage: active === undefined ? undefined : stages.get(active.dir),
      session,
      stateFile: session === undefined ? config.stateFile : stateFileOf(workspace, session),
      specDir: active === undefined ? undefined : path.join(root, active.dir),
    }
  }

  /** Путь спеки для промпта и сообщений: всегда относительно workspace, через `/`. */
  const relativeSpecPath = (workspace, specDir) => path.relative(workspace, specDir).split(path.sep).join('/')

  /**
   * Каталог спеки из state: `../` не должен выводить за пределы каталога спек.
   * @throws если путь выходит из specsDir
   */
  const specDirOf = (workspace, specsDir, spec) => {
    const root = path.resolve(workspace, specsDir)
    const dir = path.resolve(root, spec)
    if (dir !== root && !dir.startsWith(root + path.sep)) {
      throw new Error(`спека «${spec}»: путь вне ${specsDir}`)
    }
    return dir
  }

  /** События журнала сессии: DSH отдаёт их методом, а не полем `events`. */
  const eventsOfSession = (session) => {
    if (Array.isArray(session?.events)) return session.events
    try {
      if (typeof session?.snapshotEvents === 'function') return session.snapshotEvents(0)
      if (typeof session?.ownEvents === 'function') return session.ownEvents()
    } catch {
      // журнал недоступен — работаем без него
    }
    return []
  }

  /** id и имя текущей сессии: состояние и статус привязаны к ним. */
  const sessionInfoOf = (invocation) => {
    const session = invocation?.agent?.session
    const id = String(session?.header?.id ?? session?.id ?? process.env.DSH_SESSION_ID ?? '')
    let name = ''
    for (const candidate of [session?.title, session?.name, session?.header?.title]) {
      if (typeof candidate === 'string' && candidate.trim() !== '') {
        name = candidate.trim()
        break
      }
    }
    if (name === '') {
      const events = eventsOfSession(session)
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index]
        if (event?.type === 'session/title' && typeof event.data?.title === 'string') {
          name = event.data.title.trim()
          break
        }
      }
    }
    const rawCreated = session?.header?.createdAt ?? session?.createdAt
    const createdAt = typeof rawCreated === 'number' && Number.isFinite(rawCreated) ? rawCreated : 0
    return { id, name, createdAt }
  }

  /**
   * Имя сессии для состояния: существующее не меняется, пустое берётся из темы
   * (например, `/dspec new <тема>` в новой сессии без заголовка).
   */
  const sessionNameFor = (name, fallback = '') => {
    const current = String(name ?? '').trim()
    if (current !== '') return current
    const text = String(fallback ?? '').replace(/\s+/gu, ' ').trim()
    if (text === '') return ''
    return text.length > 80 ? `${text.slice(0, 79)}…` : text
  }

  /**
   * Спросить человека через хост-сервис вопросов (тот же, что у ask_user_question).
   * Возвращает ответы или undefined: команда не должна падать из-за диалога.
   */
  const askUser = async (invocation, questions) => {
    const service = ctx.get('userQuestions')
    if (service === undefined || typeof service.ask !== 'function') return undefined
    const attempt = async (agent) => service.ask({
      ...(agent === undefined ? {} : { agent }),
      questions,
    })
    try {
      return await attempt(invocation?.agent)
    } catch {
      try {
        return await attempt(undefined)
      } catch {
        return undefined
      }
    }
  }

  /** Найти состояние сессии: по id, по имени или спросить при неоднозначности. */
  const resolveSession = async (invocation, workspace) => {
    const { id, name, createdAt } = sessionInfoOf(invocation)
    if (id === '') return { id: '', name: '', createdAt }
    if (existsSync(sessionStatePath(workspace, id))) return { id, name, createdAt }
    if (name !== '') {
      const matches = (await sessionStates(workspace)).filter((item) => item.state?.session?.name === name)
      if (matches.length === 1) {
        return { id: String(matches[0].state.session?.id ?? id), name, createdAt }
      }
      if (matches.length > 1) {
        const options = matches.map((item) => ({
          label: `${item.state.session?.id ?? '?'} — ${name}`,
          description: item.state?.spec ?? '(нет спеки)',
        }))
        const answer = await askUser(invocation, [{
          id: 'session',
          header: 'Сессия',
          question: `Несколько сессий с именем «${name}». Чьё состояние открыть?`,
          options,
        }])
        const selected = answer?.answers?.find((item) => item.id === 'session')?.selected?.[0]
        const hit = matches.find((item) => `${item.state.session?.id ?? '?'} — ${name}` === selected)
        if (hit === undefined) return undefined
        return { id: String(hit.state.session?.id ?? id), name, createdAt }
      }
    }
    return { id, name, createdAt }
  }

  /** Относительный путь файла состояния сессии (или общий state без id). */
  const stateFileOf = (workspace, session) => session.id === ''
    ? config.stateFile
    : path.relative(workspace, sessionStatePath(workspace, session.id)).split(path.sep).join('/')

  /**
   * Подпись стадии — само значение стадии: второго словаря статусов нет.
   * Готовность артефактов объясняет, почему `draft` или `ready` (FR-003):
   * открытый вопрос к пользователю держит `draft` так же, как провал проверок.
   */
  const stageLabel = (specDir, stage) => {
    const current = String(stage ?? 'draft')
    if (current !== 'draft' && current !== 'ready') return current
    if (!machineChecks(specDir).ok) return `${current} (осталось: spec)`
    if (openQuestionsOf(specDir)) return `${current} (есть открытые вопросы)`
    if (current === 'ready') return `${current} (build доступен)`
    // Неполный план (FR-001 спеки 023) проверяется раньше провала проверки
    // задач: у не-quick спеки без `tasks.md` или техспеки `tasksOk` тоже false,
    // и подпись назвала бы «проверки не проходят» вместо отсутствующих файлов —
    // по именам файлов и добирается план. Провал `tasks.md`, который лежит на
    // месте, остаётся отдельной причиной ниже.
    const files = specFiles(specDir)
    const missing = Array.isArray(files.missingPlan) ? files.missingPlan : []
    if (missing.length > 0) return `${current} (осталось: ${missing.join(', ')})`
    // Полный план, но проверка задач не прошла — текстовые проблемы tasks.md.
    if (!files.tasksOk) return `${current} (проверки задач не проходят, build недоступен)`
    return `${current} (спека заполнена, работы ещё не спланированы)`
  }

  /** Открытые вопросы к пользователю в спеке: маркеры `[NEEDS CLARIFICATION: …]`. */
  const openQuestionsOf = (specDir) => specFiles(specDir).hasOpenQuestions

  /**
   * Следующий шаг с поправкой на незаполненный шаблон спеки, открытые вопросы
   * и неполный план: в `draft` он говорит, чего не хватает, в `ready` — что
   * build доступен. `missingPlan` пуст у quick и у полного плана.
   */
  const nextFor = (specDir, stage) => nextStepFor(
    stage,
    machineChecks(specDir).ok,
    openQuestionsOf(specDir),
    specFiles(specDir).missingPlan,
  )

  /** Прогресс по tasks.md числами: и для строки статуса, и для панели. */
  const progressOf = (specDir) => {
    const file = path.join(specDir, 'tasks.md')
    if (!existsSync(file)) return undefined
    let info
    try {
      info = progress(readFileSync(file, 'utf8'))
    } catch {
      return undefined
    }
    if (info.slicesTotal === 0 && info.tasksTotal === 0) return undefined
    return {
      slicesDone: info.slicesDone,
      slicesTotal: info.slicesTotal,
      tasksDone: info.tasksDone,
      tasksTotal: info.tasksTotal,
      currentTask: info.currentTask === null ? '' : String(info.currentTask),
    }
  }

  /** `Status:` из functional-spec.md: читается при каждом обращении, без кэша. */
  const specStatusAt = async (specDir) => {
    try {
      return specStatusOf(await readFile(path.join(specDir, 'functional-spec.md'), 'utf8'))
    } catch {
      return specStatusOf('')
    }
  }

  /** Сколько слайсов в tasks.md: нужно для выбора батчинга. */
  const sliceCountOf = (specDir) => {
    const file = path.join(specDir, 'tasks.md')
    if (!existsSync(file)) return 0
    try {
      return parseSlices(readFileSync(file, 'utf8')).slices.length
    } catch {
      return 0
    }
  }

  /** Мелкая правка: маркер `Mode: quick` в спеке (пишет plan). */
  const quickOf = (specDir) => {
    try {
      return /^- \*\*Mode:\*\*\s*quick/mi.test(readFileSync(path.join(specDir, 'functional-spec.md'), 'utf8'))
    } catch {
      return false
    }
  }

  return {
    ctx,
    config,
    stageFor,
    inspectStatus,
    relativeSpecPath,
    specDirOf,
    eventsOfSession,
    sessionInfoOf,
    sessionNameFor,
    askUser,
    resolveSession,
    stateFileOf,
    stageLabel,
    nextFor,
    progressOf,
    specStatusAt,
    sliceCountOf,
    quickOf,
  }
}
