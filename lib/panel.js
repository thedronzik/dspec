/**
 * Панель dspec в web-клиенте: снимок состояния спеки и маршруты `/dspec/api`.
 * `GET` — только чтение: без диалогов и записи. Ключи json и их значения не
 * меняются: их разбирает `client.js`. Снимок отдаёт стадию и не содержит поля
 * статуса (AC-003): документный `Status:` артефакта в панель не попадает.
 * `POST` с `{ sessionId, opinions }` — переключатель режима обсуждения активной
 * спеки (FR-004): пишет только `opinions` в `state.json` спеки этой сессии
 * (FR-006), отвечает новым снимком.
 */

import path from 'node:path'
import { existsSync } from 'node:fs'

import { listSpecs, readConfig, readSessionState, readSpecState, readState, reportIsFresh, sessionStatePath, setSpecOpinions } from './state.js'
import { machineChecks } from './router.js'
import { projectReport, projectState } from './project.js'
import { gatesFor, statusPayload } from './status-ui.js'
import { approvalIsStale, completedMismatchWarning } from './approval.js'
import { opinionsSnapshot } from './discuss.js'
import { specTopic } from './stage-message.js'
import { stepCommand } from './commands/status.js'

/** Предел тела POST: переключатель шлёт несколько десятков байт. */
const BODY_LIMIT = 4096
/** Поле режима в теле POST и его допустимые значения. */
const OPINIONS_FIELD = 'opinions'
const OPINIONS_VALUES = ['on', 'off', 'auto']

/**
 * Список спек для панели: незавершённые по убыванию номера, затем последняя
 * завершённая (тоже по номеру). Чистая функция: без fs, чтобы проверять в тестах.
 */
export function orderSpecs(entries) {
  const list = (Array.isArray(entries) ? entries : [])
    .filter((entry) => entry !== null && typeof entry === 'object')
    .filter((entry) => String(entry.id ?? '').trim() !== '')
  const idOf = (entry) => {
    const value = Number.parseInt(String(entry.id), 10)
    return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY
  }
  const descending = (a, b) => idOf(b) - idOf(a) || String(a.id).localeCompare(String(b.id))
  const unfinished = list.filter((entry) => entry.done !== true).sort(descending)
  const completed = list.filter((entry) => entry.done === true).sort(descending)
  return completed.length === 0 ? unfinished : [...unfinished, completed[0]]
}

/**
 * Снимок для панели и маршрут `/dspec/api`.
 *
 * @param {{ ctx: object, commandContext: object }} input
 * @returns {{ panelPayload: (workspace: string, sessionId: string) => Promise<object> }}
 */
export function createPanel({ ctx, commandContext }) {
  const { config, stageFor, nextFor, progressOf, eventsOfSession, sessionInfoOf } = commandContext

  /**
   * Живой агент по id сессии: нужен панели, чтобы взять рабочий каталог,
   * имя сессии и последнюю команду. Холодная сессия даёт undefined.
   */
  const agentForSession = (sessionId) => {
    if (sessionId === '') return undefined
    try {
      return ctx.get?.('agents')?.get?.(sessionId)
    } catch {
      return undefined
    }
  }

  /** Рабочий каталог сессии: заголовок агента, затем каталог по умолчанию. */
  const workspaceOfSession = (sessionId) => {
    const cwd = agentForSession(sessionId)?.session?.header?.cwd
    if (typeof cwd === 'string' && cwd !== '') return cwd
    try {
      const directory = ctx.get?.('workingDirectory')?.defaultDirectory
      if (typeof directory === 'string' && directory !== '') return directory
    } catch {
      // сервис недоступен — остаётся каталог процесса
    }
    return process.cwd()
  }

  /** Последняя команда журнала: полный текст, без обрезки. */
  const lastCommandOf = (agent) => {
    const events = eventsOfSession(agent?.session)
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]
      if (event?.type !== 'command/run') continue
      const command = typeof event.data?.name === 'string' && event.data.name !== '' ? event.data.name : 'dspec'
      // rawInput включает разделитель: убираем только ведущие пробелы, остальное — дословно.
      const args = typeof event.data?.args === 'string' ? event.data.args.replace(/^\s+/u, '') : ''
      return `/${command}${args === '' ? '' : ` ${args}`}`.trim()
    }
    return ''
  }

  /** Имя сессии для панели: заголовок из projection, если полей сессии нет. */
  const sessionTitleOf = (agent) => {
    const base = sessionInfoOf({ agent }).name
    if (base !== '') return base
    const session = agent?.session
    if (session === undefined) return ''
    try {
      const projections = ctx.get?.('sessionProjections')
      const title = projections?.snapshot?.(session, ['title'])?.values?.title
      if (typeof title === 'string' && title.trim() !== '') return title.trim()
    } catch {
      // проекции недоступны — остаётся пустое имя
    }
    return ''
  }

  /**
   * Снимок панели: только чтение, без диалогов и записи.
   * Кеша между вызовами нет: состояние сессии и каталог спек читаются заново
   * на каждый запрос, поэтому после переключения снимок сразу новый.
   */
  const stageOfSpec = async (dir) => stageFor(dir, await readSpecState(dir))

  const stateOfSession = async (workspace, sessionId) => (sessionId === ''
    ? await readState(workspace, config.stateFile)
    : await readSessionState(workspace, config, sessionId))

  const panelPayload = async (workspace, sessionId) => {
    const agent = agentForSession(sessionId)
    const titleName = sessionTitleOf(agent)
    const lastCommand = lastCommandOf(agent)
    const root = path.resolve(workspace, config.specsDir)
    const specs = await listSpecs(root)
    const specEntries = []
    for (const spec of specs) {
      const dir = path.join(root, spec.dir)
      // Стадию спеки в списке определяет её состояние, а не только артефакт:
      // правка не должна выглядеть завершённой и вытеснять другие.
      // Читается `state.json` самой спеки: снимок панели и список спек
      // показывают одну стадию для одной спеки (AC-003). Документный
      // `Status:` артефакта в снимок не попадает: второй словарь не нужен.
      const stage = await stageOfSpec(dir)
      specEntries.push({
        id: spec.id,
        topic: await specTopic(dir, spec.slug),
        stage,
        done: stage === 'done',
      })
    }
    const panelSpecs = orderSpecs(specEntries)
    const state = await stateOfSession(workspace, sessionId)
    const localConfig = await readConfig(workspace, config.configFile, config)
    // Заголовок DSH может быть пустым (новая сессия) — тогда имя из состояния dspec.
    const storedName = typeof state.session?.name === 'string' ? state.session.name.trim() : ''
    const sessionName = titleName !== '' ? titleName : storedName
    const active = specs.find((spec) => spec.dir === state.spec)
    // Переключатель обсуждения: действующий режим спеки и роли (FR-004, AC-016).
    const opinions = opinionsSnapshot(state, localConfig)

    // Панель не должна мешать работе: любая беда — это поле warnings, а не отказ.
    if (active === undefined) {
      return {
        ...statusPayload({
          spec: '',
          stage: 'draft',
          next: '/dspec new <тема>',
          sessionName,
          lastCommand,
          warnings: ['нет активной спеки'],
        }),
        ...opinions,
        specs: panelSpecs,
      }
    }

    const specDir = path.join(root, active.dir)
    const stage = stageFor(specDir, state)
    const next = nextFor(specDir, stage)
    const reportRel = path.relative(workspace, path.join(specDir, 'verification-report.md')).split(path.sep).join('/')
    const warnings = []
    if (await approvalIsStale(specDir, state)) {
      warnings.push('одобрение устарело: артефакты менялись после рабочей стадии — нужен /dspec build')
    }
    const mismatch = completedMismatchWarning(state, specDir)
    if (mismatch !== '') warnings.push(mismatch)
    const projectLine = projectReport(projectState(workspace, config.specsDir, localConfig))
    if (projectLine !== '') warnings.push(projectLine)

    return {
      ...statusPayload({
        spec: active.dir,
        topic: await specTopic(specDir, active.slug),
        stage,
        next: stepCommand(next.step),
        checks: stage === 'draft' && !machineChecks(specDir).ok ? 'спека не заполнена' : '',
        progress: progressOf(specDir) ?? {},
        gates: gatesFor({ stage, state, hasFreshReport: reportIsFresh(specDir, state) }),
        project: projectLine,
        sessionName,
        lastCommand,
        report: reportIsFresh(specDir, state) ? reportRel : '',
        warnings,
      }),
      ...opinions,
      specs: panelSpecs,
    }
  }

  /** Тело POST целиком: чанки собираются вручную, без express (предел — BODY_LIMIT). */
  const readBody = (req) => new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > BODY_LIMIT) {
        reject(new Error('body-too-large'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })

  /**
   * Разбор тела POST: `{ sessionId, opinions }` — только два поля, ничего
   * лишнего; `opinions` — `on` или `off` (логические значения — для совместимости).
   * `sessionId` обязателен и непуст (FR-006): без него переключатель писал бы
   * режим в общий `.dspec/state.json` или в спеку чужой сессии.
   * @returns {{ ok: true, sessionId: string, opinions: boolean } | { ok: false, error: string }}
   */
  const parseBody = (text) => {
    let body
    try {
      body = JSON.parse(text)
    } catch {
      return { ok: false, error: 'invalid-json' }
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'invalid-body' }
    const extra = Object.keys(body).filter((key) => key !== 'sessionId' && key !== OPINIONS_FIELD)
    if (extra.length > 0) return { ok: false, error: 'unknown-field', allowed: ['sessionId', OPINIONS_FIELD] }
    const sessionId = body.sessionId ?? ''
    if (typeof sessionId !== 'string') return { ok: false, error: 'invalid-sessionId' }
    // Сначала значение режима: ошибка `opinions` остаётся той же, что и раньше,
    // а обязательность id сессии проверяется уже на валидном теле.
    const value = body[OPINIONS_FIELD]
    if (value !== true && value !== false && value !== 'on' && value !== 'off') {
      return { ok: false, error: 'invalid-opinions', allowed: OPINIONS_VALUES }
    }
    // FR-006: без id сессии режим ушёл бы в общий `.dspec/state.json` или
    // в спеку чужой сессии — такой запрос не принимается вовсе.
    if (sessionId.trim() === '') return { ok: false, error: 'missing-sessionId' }
    return { ok: true, sessionId, opinions: value === true || value === 'on' }
  }

  // Панель в web-клиенте читает этот маршрут; без webServer (CLI/TUI) он просто не нужен.
  const register = (scope) => {
    const sendJson = (res, status, body) => {
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      })
      res.end(JSON.stringify(body))
    }
    const route = {
      kind: 'exact',
      path: '/dspec/api',
      handler: async (req, res) => {
        const method = req.method ?? 'GET'
        if (method !== 'GET' && method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'method-not-allowed' })
          return
        }
        try {
          if (method === 'POST') {
            const parsed = parseBody(await readBody(req))
            if (!parsed.ok) {
              sendJson(res, 400, { ok: false, error: parsed.error, ...(parsed.allowed === undefined ? {} : { allowed: parsed.allowed }) })
              return
            }
            const workspace = workspaceOfSession(parsed.sessionId)
            // FR-006: пишем только в спеку этой сессии. Её указатель
            // `.dspec/sessions/<id>.json` — единственный адресат: без него
            // `readSessionState` откатился бы к общему `.dspec/state.json`.
            if (!existsSync(sessionStatePath(workspace, parsed.sessionId))) {
              sendJson(res, 400, { ok: false, error: 'no-active-spec', reason: 'unknown-session' })
              return
            }
            const state = await stateOfSession(workspace, parsed.sessionId)
            const saved = await setSpecOpinions({
              workspace,
              config,
              sessionId: parsed.sessionId,
              // Имя сессии не перезаписывается: переключатель пишет только режим.
              sessionName: typeof state.session?.name === 'string' ? state.session.name : '',
              state,
              options: { [OPINIONS_FIELD]: parsed.opinions },
            })
            if (!saved.ok) {
              sendJson(res, 400, { ok: false, error: saved.error })
              return
            }
            sendJson(res, 200, { ok: true, payload: await panelPayload(workspace, parsed.sessionId) })
            return
          }
          const url = new URL(req.url ?? '/', 'http://localhost')
          const sessionId = url.searchParams.get('sessionId') ?? ''
          const workspace = workspaceOfSession(sessionId)
          sendJson(res, 200, { ok: true, payload: await panelPayload(workspace, sessionId) })
        } catch (error) {
          sendJson(res, 500, { ok: false, error: 'status-failed', message: String(error) })
        }
      },
    }
    scope.effect(() => scope.webServer.register(route), 'dspec: panel status route')
  }

  return { panelPayload, register }
}
