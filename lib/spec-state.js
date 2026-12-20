/**
 * Файлы состояния спеки и сессии: пути, безопасный id, чтение/запись и
 * перенос legacy-состояния из сессий в каталог спеки.
 * Стадия одна — одно из пяти значений: при чтении и записи она нормализуется,
 * чтобы старое имя (`verified`) не дожило до диска и не попало в команды.
 */

import { existsSync } from 'node:fs'
import { readdir, readFile, writeFile, mkdir, rename, stat } from 'node:fs/promises'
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
 * Общий state для конкретной сессии: наследуется только запись с тем же
 * `session.id`. Legacy без владельца отдаётся только старой установке без
 * файлов сессий: если запись старше создания сессии или сессии уже пишут
 * указатели, новая сессия её не получает.
 */
export async function sharedStateForSession(workspace, config, sessionId, sessionCreatedAt) {
  const shared = await readState(workspace, config.stateFile)
  const owner = typeof shared?.session?.id === 'string' ? shared.session.id : ''
  if (owner !== '') return owner === sessionId ? shared : {}
  try {
    const names = await readdir(path.resolve(workspace, '.dspec', 'sessions'))
    if (names.some((name) => name.endsWith('.json'))) return {}
  } catch {
    // каталога сессий ещё нет — возможна старая установка с одним state
  }
  const created = Number(sessionCreatedAt)
  if (Number.isFinite(created) && created > 0 && Object.keys(shared).length > 0) {
    let legacyTime = Date.parse(String(shared.createdAt ?? ''))
    if (!Number.isFinite(legacyTime)) {
      try {
        legacyTime = (await stat(path.resolve(workspace, config.stateFile))).mtimeMs
      } catch {
        legacyTime = NaN
      }
    }
    if (Number.isFinite(legacyTime) && legacyTime < created) return {}
  }
  return shared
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
  // `null` — явное удаление поля при слиянии: состояние пишется поверх
  // прочитанного с диска (`{ ...existing, ...state }`), и простое `delete key`
  // в команде вернуло бы старое значение из `existing`. Поэтому команда ставит
  // `null`, а ключ снимается уже после слияния — `null` на диск не попадает.
  for (const key of Object.keys(patch)) if (patch[key] === null) delete patch[key]
  // В файл пишется только каноническая стадия: старые значения не доживают до диска.
  if ('stage' in patch) patch.stage = normalizeStage(patch.stage)
  const file = specStatePath(specDir)
  const tmp = `${file}.tmp`
  await writeFile(tmp, `${JSON.stringify(patch, null, 2)}\n`, 'utf8')
  await rename(tmp, file)
}

/** `null` — явное удаление поля при слиянии: на диск `null` не попадает. */
function withoutRemoved(state) {
  const patch = { ...(state ?? {}) }
  for (const key of Object.keys(patch)) if (patch[key] === null) delete patch[key]
  return patch
}

/** Записать состояние спеки и указатель: в каталог, в сессию или общий state. */
export async function writeStateForSpec(workspace, stateFile, specDir, state) {
  // Надгробия снимаются и здесь: без этого `null` утекли бы в общий state
  // (`writeState` ниже), а поля спеки — в файл указателя этой же записи.
  const patch = withoutRemoved(state)
  if (specDir !== undefined && specDir !== '' && existsSync(specDir)) {
    const existing = await readSpecState(specDir)
    await writeSpecState(specDir, { ...existing, ...state })
    const isSession = String(stateFile).split(/[\\/]/u).includes('sessions')
    if (isSession) {
      const pointer = { spec: patch.spec, session: { id: patch.session?.id ?? '', name: patch.session?.name ?? '' } }
      await writeState(workspace, stateFile, pointer)
      return
    }
  }
  await writeState(workspace, stateFile, patch)
}

/** Каталог спеки из состояния: undefined, если каталога нет. */
function specDirOfState(workspace, config, spec) {
  if (typeof spec !== 'string' || spec === '') return undefined
  const dir = path.resolve(workspace, config.specsDir ?? 'context/spec', spec)
  return existsSync(dir) ? dir : undefined
}
/** Рабочие поля состояния спеки: по ним legacy отличается от одного указателя. */
const WORKING_STATE_FIELDS = ['stage', 'approvedAt', 'acceptedAt']

/**
 * Состояние хранит работу по спеке, а не только указатель `{ spec, session }`.
 * Проверяется для пяти стадий, поэтому `stage: 'draft'` — тоже рабочие данные:
 * иначе явное «черновик» терялось бы как пустой указатель (`'draft'` истинен).
 */
export function hasWorkingState(state) {
  if (state === null || typeof state !== 'object') return false
  return WORKING_STATE_FIELDS.some((field) => state[field] !== undefined && state[field] !== '' && state[field] !== null)
}
/** Рабочие поля состояния (без `spec`/`session`): только их и можно переносить. */
function workingFieldsOf(state) {
  const patch = { ...(state ?? {}) }
  delete patch.spec
  delete patch.session
  return patch
}
/** Поля общего `.dspec/state.json`, присваиваемые спеке со связанной сессией. */
const SHARED_STATE_FIELDS = ['cr', 'mode', 'createdAt', 'source']
/**
 * Миграция legacy-состояния целевой спеки в `<specDir>/state.json`: источники —
 * своя сессия, прочие `.dspec/sessions/*.json` и общий `.dspec/state.json`.
 * Берём записи с тем же `spec` и рабочими полями; общий state идёт последним.
 * Пишем при пустом `state.json` спеки и атомарно: непустое не перезаписываем.
 */
export async function migrateSpecState(workspace, config, spec, sessionId = '') {
  const specDir = specDirOfState(workspace, config, spec)
  if (specDir === undefined) return {}
  const saved = await readSpecState(specDir)
  if (hasWorkingState(saved)) return saved
  const own = sessionId === '' ? undefined : sessionStatePath(workspace, sessionId)
  const ownRel = own === undefined ? '' : path.relative(workspace, own).split(path.sep).join('/')
  const others = (await sessionStates(workspace))
    .filter((item) => own === undefined || path.resolve(item.file) !== own)
    .map((item) => item.state)
  const shared = config.stateFile === undefined || config.stateFile === '' ? {} : await readState(workspace, config.stateFile)
  const candidates = [...(ownRel === '' ? [] : [await readState(workspace, ownRel)]), ...others, shared]
  const legacy = candidates.find((state) => state?.spec === spec && hasWorkingState(state))
  if (legacy === undefined) return saved
  const patch = { ...saved, ...workingFieldsOf(legacy) }
  // Общий state принадлежит другой спеке — её режим и CR чужим не переносим.
  if (legacy !== shared) for (const field of SHARED_STATE_FIELDS) {
    if (shared.spec === spec && field in shared && !(field in patch)) patch[field] = shared[field]
  }
  await writeSpecState(specDir, patch)
  return patch
}
/** Прочитать состояние сессии; при отсутствии — общий state, если он её. */
export async function readSessionState(workspace, config, sessionId, sessionCreatedAt) {
  if (!sessionId) return readState(workspace, config.stateFile)
  const ownRel = path.relative(workspace, sessionStatePath(workspace, sessionId)).split(path.sep).join('/')
  const own = await readState(workspace, ownRel)
  // Новая сессия без своего файла не наследует чужую спеку из общего state.
  if (Object.keys(own).length === 0) return sharedStateForSession(workspace, config, sessionId, sessionCreatedAt)
  const specDir = specDirOfState(workspace, config, own.spec)
  if (specDir === undefined) return own
  let saved = await readSpecState(specDir)
  const migrated = hasWorkingState(saved) ? undefined : await migrateSpecState(workspace, config, own.spec, sessionId)
  if (migrated !== undefined) {
    // Миграция: старое состояние жило в файле сессии (полное, а не указатель),
    // в другой сессии или в общем state — переносим в каталог спеки.
    saved = hasWorkingState(migrated)
      ? { ...saved, ...migrated }
      : (hasWorkingState(own) ? { ...saved, ...workingFieldsOf(own) } : saved)
    if (hasWorkingState(saved)) await writeSpecState(specDir, saved)
  } else if (hasWorkingState(own)) {
    // Битый state.json спеки: полный файл сессии восстанавливает рабочие поля.
    await writeSpecState(specDir, { ...workingFieldsOf(own), ...saved })
  }
  // Слияние: рабочие поля спеки не теряют approvedAt/acceptedAt/cr/mode.
  return normalizeState({ ...own, ...saved })
}
/** Записать состояние сессии; без id — общий state. */
export async function writeSessionState(workspace, config, sessionId, name, state) {
  if (!sessionId) return writeState(workspace, config.stateFile, state)
  // Перед переключением мигрируем старое состояние из файла сессии в каталог спеки.
  const ownRel = path.relative(workspace, sessionStatePath(workspace, sessionId)).split(path.sep).join('/')
  const legacy = await readState(workspace, ownRel)
  const legacyDir = specDirOfState(workspace, config, legacy.spec)
  if (legacyDir !== undefined && Object.keys(legacy).length > 0) {
    if (Object.keys(await readSpecState(legacyDir)).length === 0) await writeSpecState(legacyDir, legacy)
  }
  const specDir = specDirOfState(workspace, config, state.spec)
  const file = sessionStatePath(workspace, sessionId)
  await mkdir(path.dirname(file), { recursive: true })
  // Пустое имя не затирает уже сохранённое: сессия без заголовка не теряет имя dspec.
  const storedName = String(state?.session?.name ?? legacy?.session?.name ?? '')
  const finalName = typeof name === 'string' && name.trim() !== '' ? name : storedName
  if (specDir !== undefined) {
    // Рабочие поля — в каталог спеки (слияние, чтобы переключение не затирало
    // уже сохранённые отметки), в сессии остаётся только указатель.
    const existing = await readSpecState(specDir)
    await writeSpecState(specDir, { ...existing, ...state })
    const pointer = { spec: state.spec, session: { id: sessionId, name: finalName } }
    await writeFile(file, `${JSON.stringify(pointer, null, 2)}\n`, 'utf8')
    return
  }
  const next = { ...state, session: { id: sessionId, name: finalName } }
  await writeFile(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
}

/**
 * Отвязать сессию от активной спеки: указатель остаётся без `spec`, поэтому
 * сессия не наследует общий state и не теряет имя. Артефакты и state.json
 * спеки не меняются.
 */
export async function detachSessionState(workspace, config, sessionId, name = '') {
  const current = await readSessionState(workspace, config, sessionId)
  const finalName = String(name ?? '').trim() || String(current.session?.name ?? '')
  if (!sessionId) {
    const next = { ...current }
    delete next.spec
    if (finalName !== '') next.session = { ...(next.session ?? {}), name: finalName }
    await writeState(workspace, config.stateFile, next)
    return
  }
  const file = sessionStatePath(workspace, sessionId)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify({ session: { id: sessionId, name: finalName } }, null, 2)}\n`, 'utf8')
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
