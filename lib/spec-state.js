/**
 * Файлы состояния спеки и сессии: пути, безопасный id и чтение/запись.
 * Стадия одна — одно из пяти значений: при чтении и записи она нормализуется,
 * чтобы старое имя (`verified`) не дожило до диска и не попало в команды.
 */

import { existsSync } from 'node:fs'
import { readdir, readFile, writeFile, rename } from 'node:fs/promises'
import path from 'node:path'

import { normalizeState, normalizeStage, readState, writeState } from './state.js'
import { effectiveOpinions, pickRoles } from './opinions.js'

/** Безопасное имя файла состояния сессии. */
export function safeSessionId(sessionId) {
  const safe = String(sessionId ?? '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120)
  return safe === '' || safe === '.' || safe === '..' ? 'default' : safe
}

/** Путь файла состояния сессии. */
export function sessionStatePath(workspace, sessionId) {
  return path.resolve(workspace, '.dspec', 'sessions', `${safeSessionId(sessionId)}.json`)
}

/** Все сохранённые состояния сессий: [{ file, state }]. */
export async function sessionStates(workspace) {
  const dir = path.resolve(workspace, '.dspec', 'sessions')
  let names = []
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  const out = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const file = path.join(dir, name)
    try {
      out.push({ file, state: normalizeState(JSON.parse(await readFile(file, 'utf8'))) })
    } catch {
      // битый файл пропускаем
    }
  }
  return out
}

/**
 * Общий state для конкретной сессии: чужой не наследуется, иначе новая сессия
 * показывает активную спеку предыдущей. Запись без `session.id` — legacy,
 * она по-прежнему читается как fallback.
 */
export async function sharedStateForSession(workspace, config, sessionId) {
  const shared = await readState(workspace, config.stateFile)
  const owner = typeof shared?.session?.id === 'string' ? shared.session.id : ''
  return owner !== '' && owner !== sessionId ? {} : shared
}

/** Файл состояния в каталоге спеки: переживает переключение и потерю сессии. */
export function specStatePath(specDir) {
  return path.join(specDir, 'state.json')
}

/** Прочитать состояние из каталога спеки; битый файл — пустое состояние. */
export async function readSpecState(specDir) {
  const file = specStatePath(specDir)
  if (!existsSync(file)) return {}
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    return parsed !== null && typeof parsed === 'object' ? normalizeState(parsed) : {}
  } catch {
    return {}
  }
}

/** Атомарно записать состояние в каталог спеки (временный файл и rename). */
export async function writeSpecState(specDir, state) {
  const patch = { ...state }
  delete patch.spec
  delete patch.session
  // В файл пишется только каноническая стадия: старые значения не доживают до диска.
  if ('stage' in patch) patch.stage = normalizeStage(patch.stage)
  const file = specStatePath(specDir)
  const tmp = `${file}.tmp`
  await writeFile(tmp, `${JSON.stringify(patch, null, 2)}\n`, 'utf8')
  await rename(tmp, file)
}

/** Записать состояние спеки и указатель: в каталог, в сессию или общий state. */
export async function writeStateForSpec(workspace, stateFile, specDir, state) {
  if (specDir !== undefined && specDir !== '' && existsSync(specDir)) {
    const existing = await readSpecState(specDir)
    await writeSpecState(specDir, { ...existing, ...state })
    const isSession = String(stateFile).split(/[\\/]/u).includes('sessions')
    if (isSession) {
      const pointer = { spec: state.spec, session: { id: state.session?.id ?? '', name: state.session?.name ?? '' } }
      await writeState(workspace, stateFile, pointer)
      return
    }
  }
  await writeState(workspace, stateFile, state)
}

/** Настройки с диска: `.dspec/config.json` поверх переданных значений. */
async function readConfigFromDisk(workspace, config) {
  let local = {}
  try {
    local = JSON.parse(await readFile(path.resolve(workspace, config.configFile ?? '.dspec/config.json'), 'utf8'))
  } catch {
    local = {}
  }
  return { ...config, ...(local !== null && typeof local === 'object' ? local : {}) }
}

/** Допустимые значения параметра `opinions` режима обсуждения. */
const OPINIONS_VALUES = ['on', 'off', 'auto']

/**
 * Режим обсуждения для спеки (FR-004): `/dspec discuss [off]` и `POST /dspec/api`.
 *
 * Пишется только `options.opinions` активной спеки; остальные поля состояния
 * (стадия, одобрение, CR, отметки времени) сохраняются слиянием с диском в
 * `writeStateForSpec`, а в сессии остаётся указатель. Аргумент обязан быть
 * логическим: `state.opinions` — канонический признак режима спеки, а словарь
 * `on|off|auto` — язык настроек, и мешать их в файле нельзя.
 *
 * @param {{ workspace: string, config: object, sessionId: string, sessionName?: string,
 *   state: object, options: { opinions: boolean } }} input
 * @returns {Promise<{ ok: true, state: object, mode: 'on'|'off'|'auto', roles: string[] }
 *   | { ok: false, error: string, allowed?: string[] }>}
 */
export async function setSpecOpinions({ workspace, config, sessionId, sessionName = '', state, options }) {
  const value = options?.opinions
  const extra = Object.keys(options ?? {}).filter((key) => key !== 'opinions')
  if (extra.length > 0) {
    return { ok: false, error: 'unknown-field', allowed: ['opinions'] }
  }
  if (typeof value !== 'boolean') return { ok: false, error: 'invalid-opinions', allowed: OPINIONS_VALUES }
  const spec = typeof state?.spec === 'string' ? state.spec : ''
  if (spec === '') return { ok: false, error: 'no-active-spec' }
  const next = { ...state, opinions: value }
  // Имя сессии — то, что уже записано в состоянии: переключатель его не затирает.
  const name = sessionName !== '' ? sessionName : String(state?.session?.name ?? '')
  // Слияние с диском и указатель сессии — так же, как у остальных команд:
  // без id сессии состояние пишется в общий `.dspec/state.json`.
  // Каталог спеки в рабочем каталоге: путь вне `specsDir` — ошибка, а не запись.
  const specDir = path.resolve(workspace, config.specsDir ?? 'context/spec', spec)
  const stateFile = sessionId === ''
    ? config.stateFile
    : path.relative(workspace, sessionStatePath(workspace, sessionId)).split(path.sep).join('/')
  await writeStateForSpec(workspace, stateFile, specDir, { ...next, session: { id: sessionId, name } })
  // Действующий режим считает та же функция, что и сообщение этапа; роли берутся
  // из настройки `roles`. Конфиг нужен только для ответа команды.
  const localConfig = await readConfigFromDisk(workspace, config)
  return { ok: true, state: next, mode: effectiveOpinions(next, localConfig), roles: pickRoles(localConfig.roles) }
}
