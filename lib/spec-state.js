/**
 * Файлы состояния спеки и сессии: пути, безопасный id и чтение/запись.
 * Стадия одна — одно из пяти значений: при чтении и записи она нормализуется,
 * чтобы старое имя (`verified`) не дожило до диска и не попало в команды.
 */

import { existsSync } from 'node:fs'
import { readdir, readFile, writeFile, rename } from 'node:fs/promises'
import path from 'node:path'

import { normalizeState, normalizeStage, readState, writeState } from './state.js'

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
