/**
 * Идентичность спеки из задачи ЦРМ: модель сообщает ID, название и английский
 * слаг, а dspec в конце хода переименовывает каталог и сессию. Посреди хода
 * каталог не трогаем: в промпте plan ещё указан старый путь для записи файлов.
 */

import { existsSync } from 'node:fs'
import { readdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { httpUrl, normalizeUrl } from './links.js'
import { slugify, taskSlug } from './slug.js'
import { inferTaskIdentity } from './task-data.js'
import {
  readSessionState,
  readSpecState,
  safeSessionId,
  writeSpecState,
} from './state.js'

/** Заголовок сессии: ID задачи и название из ЦРМ. */
export function taskTitle(taskId, title) {
  const id = normalizeTaskId(taskId)
  const name = String(title ?? '').replace(/\s+/gu, ' ').trim()
  if (id === '') return name
  if (name === '') return id
  const text = `${id} - ${name}`
  return text.length > 80 ? `${text.slice(0, 79)}…` : text
}

/** ID задачи, безопасный для имени каталога. */
export function normalizeTaskId(value) {
  const id = String(value ?? '').trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(id)) return ''
  if (id.endsWith('.')) return ''
  return id
}

/** Имя каталога задачи: `<ID ЦРМ>-<английский слаг>`. */
export function taskDirectoryName(taskId, slug) {
  const id = normalizeTaskId(taskId)
  const clean = taskSlug(slug)
  return id === '' || clean === '' ? '' : `${id}-${clean}`
}

/** Временный слаг до ответа модели: из короткого текста пользователя. */
export function provisionalTaskSlug({ title = '', titleIsFallback = false } = {}) {
  if (titleIsFallback) return 'task'
  return slugify(title).slice(0, 32).replace(/-+$/u, '') || 'task'
}

/** Временное читаемое имя до ответа модели: ID и слаг из текста пользователя. */
export function provisionalTaskName(link, input = {}) {
  if (link === null || link === undefined) return ''
  const id = normalizeTaskId(link.id)
  const slug = provisionalTaskSlug(input)
  return id === '' ? `task-${slug === 'task' ? 'item' : slug}` : `${id}-${slug}`
}

/** Найти спеку по той же задаче: метаданные или нормализованный URL. */
export async function findTaskSpec(root, specs, link, source) {
  const wantedUrl = normalizeUrl(source || link?.url)
  const wantedId = normalizeTaskId(link?.id)
  for (const spec of specs) {
    const state = await readSpecState(path.join(root, spec.dir))
    const task = state.task !== null && typeof state.task === 'object' ? state.task : {}
    const taskUrl = normalizeUrl(task.url || state.source)
    if (wantedUrl !== '' && taskUrl !== '' && wantedUrl === taskUrl) return spec
    const taskId = normalizeTaskId(task.id)
    if (wantedId !== '' && taskId !== '' && wantedId === taskId) {
      if (task.provider === undefined || link?.provider === undefined || String(task.provider) === String(link.provider)) return spec
    }
  }
  return undefined
}

/** Уникальное имя каталога: занятое имя не перезаписывается. */
async function uniqueDirName(root, base, oldName = '') {
  let names = []
  try {
    names = await readdir(root)
  } catch {
    names = []
  }
  const taken = new Set(names.map((name) => name.toLowerCase()))
  if (oldName !== '') taken.delete(oldName.toLowerCase())
  let candidate = base
  for (let suffix = 2; taken.has(candidate.toLowerCase()); suffix += 1) candidate = `${base}-${suffix}`
  return candidate
}

/** Проверить аргументы dspec_task и собрать запись для state.json. */
export function pendingTaskFromArgs(args, fallback = {}) {
  if (args === null || typeof args !== 'object') return { error: 'dspec_task: нужны taskId, title и slug' }
  const taskId = normalizeTaskId(args.taskId)
  if (taskId === '') return { error: 'dspec_task: taskId должен быть ID задачи из ЦРМ без пробелов и слэшей' }
  const title = String(args.title ?? '').replace(/\s+/gu, ' ').trim()
  if (title === '') return { error: 'dspec_task: title — точное название задачи из ЦРМ' }
  const rawSlug = String(args.slug ?? '').trim()
  const slug = taskSlug(rawSlug)
  if (slug === '') return { error: 'dspec_task: slug — короткое название на английском, латиницей через дефис' }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(rawSlug.toLowerCase())) {
    return { error: 'dspec_task: slug — только латиница, цифры и дефис, например export-report' }
  }
  const provider = String(args.provider ?? fallback.provider ?? '').trim()
  const url = httpUrl(args.url) || httpUrl(fallback.url)
  return {
    value: {
      ...(provider === '' ? {} : { provider }),
      taskId,
      title,
      slug,
      ...(url === '' ? {} : { url }),
    },
  }
}

/** Запомнить идентичность задачи; применится в конце хода. */
export async function rememberTaskIdentity(workspace, config, sessionId, createdAt, args) {
  const state = await readSessionState(workspace, config, sessionId, createdAt)
  if (typeof state.spec !== 'string' || state.spec === '') {
    return 'dspec_task: нет активной спеки в этой сессии — сначала /dspec new <ссылка на задачу>.'
  }
  const root = path.resolve(workspace, config.specsDir)
  const specDir = path.resolve(root, state.spec)
  if (!existsSync(specDir)) return `dspec_task: каталог спеки не найден: ${state.spec}.`
  const saved = await readSpecState(specDir)
  const savedTask = saved.task !== null && typeof saved.task === 'object' ? saved.task : {}
  const built = pendingTaskFromArgs(args, {
    provider: savedTask.provider,
    url: savedTask.url || saved.source,
  })
  if (built.error !== undefined) return built.error
  await writeSpecState(specDir, { ...saved, pendingTask: built.value })
  return `dspec_task: название и слаг задачи ${built.value.taskId} сохранены; каталог и сессия будут переименованы в конце хода.`
}

/** Обновить указатели всех сессий, которые ссылаются на старый каталог. */
async function updatePointers(workspace, config, oldDir, newDir, sessionId, title) {
  const sessionsDir = path.resolve(workspace, '.dspec', 'sessions')
  let names = []
  try {
    names = await readdir(sessionsDir)
  } catch {
    names = []
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const file = path.join(sessionsDir, name)
    let parsed
    try {
      parsed = JSON.parse(await readFile(file, 'utf8'))
    } catch {
      continue
    }
    if (parsed === null || typeof parsed !== 'object') continue
    const owner = parsed.session?.id === sessionId || name === `${safeSessionId(sessionId)}.json`
    let changed = false
    if (parsed.spec === oldDir) {
      parsed.spec = newDir
      changed = true
    }
    if (owner) {
      const current = parsed.session !== null && typeof parsed.session === 'object' ? parsed.session : {}
      parsed.session = { ...current, id: current.id ?? sessionId, name: title }
      changed = true
    }
    if (changed) await writeFile(file, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8')
  }
  const sharedFile = path.resolve(workspace, config.stateFile ?? '.dspec/state.json')
  if (existsSync(sharedFile)) {
    try {
      const shared = JSON.parse(await readFile(sharedFile, 'utf8'))
      let changed = false
      if (shared?.spec === oldDir) {
        shared.spec = newDir
        changed = true
      }
      if (shared?.session?.id === sessionId) {
        shared.session = { ...shared.session, name: title }
        changed = true
      }
      if (changed) await writeFile(sharedFile, `${JSON.stringify(shared, null, 2)}\n`, 'utf8')
    } catch {
      // общий state необязателен или повреждён
    }
  }
}

/**
 * Применить ожидающую идентичность активной спеки сессии.
 * @returns {Promise<{ok: boolean, oldDir?: string, newDir?: string, title?: string, error?: string}>}
 */
export async function applyPendingTaskIdentity({ ctx, config, workspace, sessionId, session, createdAt = 0, events = [], turn }) {
  if (!workspace || !sessionId) return { ok: false }
  const root = path.resolve(workspace, config.specsDir)
  const state = await readSessionState(workspace, config, sessionId, createdAt)
  const oldDir = typeof state.spec === 'string' ? state.spec : ''
  if (oldDir === '') return { ok: false }
  const oldSpecDir = path.resolve(root, oldDir)
  if (!existsSync(oldSpecDir)) return { ok: false }
  const specState = await readSpecState(oldSpecDir)
  let pending = specState.pendingTask
  if (pending === null || typeof pending !== 'object') {
    // Модель могла не вызвать dspec_task: ID и название ищем в ответах MCP.
    const oldTask = specState.task !== null && typeof specState.task === 'object' ? specState.task : {}
    pending = inferTaskIdentity(events, {
      turn,
      fallback: { taskId: oldTask.id, provider: oldTask.provider, url: oldTask.url || specState.source },
    })
  }
  if (pending === null || typeof pending !== 'object') return { ok: false }
  const base = taskDirectoryName(pending.taskId, pending.slug)
  if (base === '') return { ok: false, error: 'некорректные ID или слаг задачи' }
  const newDir = await uniqueDirName(root, base, oldDir)
  const newSpecDir = path.join(root, newDir)
  if (newDir !== oldDir) {
    try {
      await rename(oldSpecDir, newSpecDir)
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }
  const title = taskTitle(pending.taskId, pending.title)
  const oldTask = specState.task !== null && typeof specState.task === 'object' ? specState.task : {}
  const url = httpUrl(pending.url) || httpUrl(oldTask.url) || httpUrl(specState.source)
  const task = {
    ...(pending.provider || oldTask.provider ? { provider: pending.provider || oldTask.provider } : {}),
    id: normalizeTaskId(pending.taskId),
    title: pending.title,
    ...(url === '' ? {} : { url }),
  }
  try {
    await writeSpecState(newSpecDir, {
      ...specState,
      task,
      slug: taskSlug(pending.slug),
      ...(url === '' ? {} : { source: url }),
      pendingTask: null,
    })
    await updatePointers(workspace, config, oldDir, newDir, sessionId, title)
  } catch (error) {
    // Каталог уже переименован; возвращаем его обратно, чтобы не оставить
    // битый указатель сессии на несуществующий путь.
    if (newDir !== oldDir) await rename(newSpecDir, oldSpecDir).catch(() => {})
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  let titleError = ''
  const titleService = ctx?.get?.('sessionTitle')
  if (session !== undefined && typeof titleService?.rename === 'function') {
    try {
      titleService.rename(session, title)
    } catch (error) {
      titleError = error instanceof Error ? error.message : String(error)
    }
  }
  return { ok: true, oldDir, newDir, title, ...(titleError === '' ? {} : { titleError }) }
}

/** Сессия из invocation/agent: id, cwd, createdAt. */
function sessionOf(value) {
  const session = value?.agent?.session ?? value
  const id = String(session?.header?.id ?? session?.id ?? '')
  const workspace = session?.header?.cwd ?? session?.header?.workspace ?? session?.header?.directory ?? ''
  const createdAt = Number(session?.header?.createdAt ?? session?.createdAt ?? 0) || 0
  return { session, id, workspace, createdAt }
}

/**
 * Зарегистрировать инструмент dspec_task и применение в конце хода.
 * Возвращает контроллер, чтобы команды могли дождаться переименования.
 */
export function registerTaskIdentity(ctx, commandContext) {
  const inflight = new Map()
  const workspaceDefault = () => {
    try {
      return ctx.get?.('workingDirectory')?.defaultDirectory ?? process.cwd()
    } catch {
      return process.cwd()
    }
  }
  const runApply = (sessionId, session, workspace, createdAt = 0, fromTurn = {}) => {
    if (!sessionId) return Promise.resolve({ ok: false })
    const key = String(sessionId)
    const previous = inflight.get(key) ?? Promise.resolve()
    const next = previous.catch(() => {}).then(() => applyPendingTaskIdentity({
      ctx,
      config: commandContext.config,
      workspace: workspace || workspaceDefault(),
      sessionId: key,
      session,
      createdAt,
      events: fromTurn.events,
      turn: fromTurn.turn,
    })).catch(() => ({ ok: false }))
    inflight.set(key, next)
    void next.finally(() => {
      if (inflight.get(key) === next) inflight.delete(key)
    })
    return next
  }
  commandContext.waitTaskIdentity = (sessionId) => inflight.get(String(sessionId ?? '')) ?? Promise.resolve({ ok: false })
  commandContext.applyPendingTask = async (invocation, workspace) => {
    const info = sessionOf(invocation)
    if (!info.id) return { ok: false }
    return runApply(info.id, info.session, workspace || info.workspace || workspaceDefault(), info.createdAt)
  }
  ctx.inject(['tools'], (scope) => {
    if (scope?.tools === undefined || typeof scope.tools.register !== 'function') return
    scope.tools.register({
      name: 'dspec_task',
      resident: true,
      description: 'Сохранить идентичность задачи ЦРМ для активной спеки dspec: ID задачи, точное название и короткий английский слаг. Вызови один раз сразу после чтения задачи через MCP трекера, до записи артефактов. Не вызывай, если задачу прочитать не удалось. Каталог и заголовок сессии dspec переименует в конце хода.',
      parameters: {
        type: 'object',
        properties: {
          provider: { type: 'string', description: 'ЦРМ: домен или название трекера (необязательно)' },
          taskId: { type: 'string', description: 'ID задачи в ЦРМ, например 191213' },
          title: { type: 'string', description: 'Точное название задачи из ЦРМ для заголовка сессии' },
          slug: { type: 'string', description: 'Короткое понятное название на английском, kebab-case: export-report' },
          url: { type: 'string', description: 'Ссылка на задачу в ЦРМ, если её не было в new' },
        },
        required: ['taskId', 'title', 'slug'],
        additionalProperties: false,
      },
      isConcurrencySafe: () => false,
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
      },
      async execute(args, exec) {
        const info = sessionOf(exec)
        const workspace = info.workspace || workspaceDefault()
        if (!info.id) return 'dspec_task: не удалось определить сессию.'
        return rememberTaskIdentity(workspace, commandContext.config, info.id, info.createdAt, args)
      },
    })
  })
  if (typeof ctx.on === 'function') {
    ctx.on('session/event', (session, event) => {
      if (event?.type !== 'turn/end') return
      const info = sessionOf(session)
      if (!info.id) return
      const events = commandContext.eventsOfSession?.(info.session) ?? []
      void runApply(info.id, info.session, info.workspace || workspaceDefault(), info.createdAt, {
        events,
        turn: event.data?.turn,
      })
    })
  }
  return { runApply, wait: commandContext.waitTaskIdentity }
}
