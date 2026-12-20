/**
 * Панель dspec в web-клиенте: снимок состояния спеки и маршруты `/dspec/api`.
 * `GET` — только чтение: без диалогов и записи. Ключи json и их значения не
 * меняются: их разбирает `client.js`; поле `settings` добавлено спекой 018.
 * Снимок отдаёт стадию и не содержит поля статуса (AC-003, спека 026):
 * стадию и решение об приёмке даёт `state.json`, строка `Status:` из
 * markdown читается только как legacy-признак `Status: Completed`.
 * `POST` с `{ sessionId, opinions }` — переключатель режима обсуждения активной
 * спеки (FR-004): пишет только `opinions` в `state.json` спеки этой сессии
 * (FR-006), отвечает новым снимком.
 *
 * `settings` — действующие настройки (спека 018, FR-001): приоритет «спека →
 * `.dspec/config.json` → дефолт плагина», у каждого ключа область `scope`.
 * Попап пишет их командой `/dspec settings`, а не вторым парсером запросов.
 */

import path from 'node:path'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'

import { draftReasonsFromFiles, listSpecs, normalizeStage, readConfig, readSessionState, readSpecState, readState, reportIsFresh, sessionStatePath, setSpecOpinions, specFiles } from './state.js'
import { projectReport, projectState } from './project.js'
import { gatesFor, settingsItem, statusPayload } from './status-ui.js'
import { approvalIsStale, completedMismatchWarning } from './approval.js'
import { opinionsSnapshot } from './discuss.js'
import { readEffectiveSettings, readSettingsLayers } from './settings-scope.js'
import { specTopic } from './stage-message.js'
import { stepCommand } from './commands/status.js'
import { stagesBySpec } from './commands/context.js'
import { reportStatuses } from './checks.js'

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
 * Причина стадии `draft` для панели (FR-006): строка из проверок в
 * фиксированном порядке — открытые вопросы, затем первая проблема `tasks.md`,
 * затем спека и неполный план (AC-016). Порядок даёт `draftReasonsFromFiles`,
 * панель его не переписывает; показываются первые две причины.
 *
 * «Спека не заполнена» идёт раньше причины плана: пустая спека (файла нет или
 * `checkSpec` не прошла) обязательно без техспеки и задач, и «план неполный»
 * здесь — следствие, а не причина. Настоящая причина — сама спека.
 * @param {object} files — результат specFiles.
 * @returns {string} пустая строка, если причина уже названа проверкой.
 */
function draftReasonOf(files) {
  // Спеки нет вовсе — ни одна проверка её проблем не назовёт.
  if (files.hasSpec === false) return 'спека не заполнена'
  const reasons = draftReasonsFromFiles(files)
  // «Спека не заполнена» — только для сáмой спеки: проверка не прошла и своей
  // причины нет (пустой шаблон без вопросов и задач). У спеки с открытым
  // вопросом или с провалом задач причина названа точнее (AC-012…AC-016).
  if (reasons.length === 0 && files.specOk === false) return 'спека не заполнена'
  return reasons.slice(0, 2).join('; ')
}

/**
 * Закрытие без приёмки в state.json (FR-007, спека 026): предупреждение только
 * для legacy-спеки, где `Status: Completed` в артефакте — единственный признак
 * `done` (stage нет, acceptedAt нет). Если `done` записан в state.json или
 * есть acceptedAt строка в markdown не нужна и не читается: предупреждение не
 * показывается. Стадия остаётся `done`: решение не отменяется, а объясняется.
 * @param {{ stage: string, state: object, specStatus?: string }} input
 * @returns {string} пустая строка, если приёмка подтверждена состоянием.
 */
function acceptedByArtifactWarning({ stage, state, specStatus = '' }) {
  if (normalizeStage(stage) !== 'done') return ''
  const acceptedAt = typeof state?.acceptedAt === 'string' ? state.acceptedAt.trim() : ''
  const recordedStage = typeof state?.stage === 'string' ? state.stage.trim() : ''
  if (acceptedAt !== '' || recordedStage !== '' || specStatus !== 'Completed') return ''
  return 'закрыто по артефакту без отметки приёмки: Status: Completed есть, acceptedAt в state.json нет — /dspec accept не записывал решение'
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
  const agentForSession = (sessionId) => {    if (sessionId === '') return undefined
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

  const stateOfSession = async (workspace, sessionId) => (sessionId === ''
    ? await readState(workspace, config.stateFile)
    : await readSessionState(workspace, config, sessionId, agentForSession(sessionId)?.session?.header?.createdAt))

  /**
   * Действующие настройки (спека 018): спека → `.dspec/config.json` → дефолт.
   * Без активной спеки её слой пуст — снимок не падает, значения общие.
   * Конфиг передаётся уже прочитанным: второй раз файл не читается.
   * Форму пункта держит `settingsItem` (спека 025): группа, описание,
   * допустимые значения и место хранения — у каждого ключа (`status-ui.js`).
   */
  const settingsOf = async (workspace, localConfig, specDir) => {
    const layers = await readSettingsLayers(workspace, config, specDir, localConfig)
    return readEffectiveSettings(layers).map(settingsItem)
  }

  const panelPayload = async (workspace, sessionId) => {
    const agent = agentForSession(sessionId)
    const titleName = sessionTitleOf(agent)
    const lastCommand = lastCommandOf(agent)
    const root = path.resolve(workspace, config.specsDir)
    const specs = await listSpecs(root)
    // FR-005 (спека 025): строка списка и снимок активной спеки считают стадию
    // одной функцией и по одному источнику — `deriveStage` по каталогу спеки с
    // её `state.json` (`stagesBySpec`, общий с `/dspec`). Спека 026: решение о
    // `done` берётся из `state.json`; legacy `Status: Completed` — только fallback,
    // если state.json не хранит решения.
    const stages = await stagesBySpec(root, specs)
    const specEntries = []
    for (const spec of specs) {
      const dir = path.join(root, spec.dir)
      // Стадию спеки в списке определяет её state.json, а не строка в артефакте:
      // правка не должна выглядеть завершённой и вытеснять другие. Служебный
      // `Status:` в снимок не попадает: стадия одна из пяти идентификаторов.
      const stage = stages.get(spec.dir)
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
    // Активная спека есть — настройки читаются вместе с её `state.json`.
    const specDir = active === undefined ? undefined : path.join(root, active.dir)
    const settings = await settingsOf(workspace, localConfig, specDir)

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
        // Без спеки — общие значения: всё, что ниже, из `.dspec/config.json`.
        settings,
        specs: panelSpecs,
      }
    }

    const stage = stageFor(specDir, state)
    const next = nextFor(specDir, stage)
    // Файлы читаются один раз: из них и причина `draft`, и неполный план.
    const files = specFiles(specDir, state)
    const reportRel = path.relative(workspace, path.join(specDir, 'verification-report.md')).split(path.sep).join('/')
    const freshReport = reportIsFresh(specDir, state)
    let openStatuses = { fail: [], notTested: [] }
    if (freshReport && stage !== 'done') {
      try {
        openStatuses = reportStatuses(await readFile(path.join(specDir, 'verification-report.md'), 'utf8'))
      } catch {
        // отчёта нет или он не прочитан — открытых AC нет
      }
    }
    const openAcs = openStatuses.fail.length > 0 || openStatuses.notTested.length > 0
    const warnings = []
    // Устаревшее одобрение: отпечаток с артефактами, `Status` в него не входит.
    if (await approvalIsStale(specDir, state)) {
      warnings.push('одобрение устарело: артефакты менялись после рабочей стадии — нужен /dspec build')
    }
    for (const warning of [completedMismatchWarning(state, specDir), acceptedByArtifactWarning({ stage, state, specStatus: files.specStatus })]) {
      if (warning !== '') warnings.push(warning)
    }
    const projectLine = projectReport(projectState(workspace, config.specsDir, localConfig))
    if (projectLine !== '') warnings.push(projectLine)
    if (openAcs) {
      const list = [...openStatuses.fail, ...openStatuses.notTested.map((ac) => `${ac}: NOT TESTED`)]
      warnings.unshift(`⚠️ незакрытые AC: ${list.join(', ')} — вернуть в работу: /dspec <замечание>`)
    }
    return {
      ...statusPayload({
        spec: active.dir,
        topic: await specTopic(specDir, active.slug),
        stage,
        next: stage === 'review' && openAcs ? '/dspec <замечание>' : stepCommand(next.step),
        checks: stage === 'draft' ? draftReasonOf(files) : '',
        progress: progressOf(specDir) ?? {},
        gates: gatesFor({ stage, state, hasFreshReport: freshReport }),
        project: projectLine,
        sessionName,
        lastCommand,
        report: freshReport ? reportRel : '',
        reportStatuses: openStatuses,
        warnings,
      }),
      ...opinions,
      settings,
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
