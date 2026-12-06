/**
 * Одобрение объёма: отпечаток артефактов, устаревание, номера CR и оценка
 * запуска. Здесь нет `ctx` и файлов состояния сессии — только файлы спеки
 * и чистые функции, поэтому модуль целиком проверяется тестами без DSH.
 */

import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'

import { normalizeStage, writeStateForSpec } from './state.js'

/** Чего не хватает для приёмки: tasks.md и verification-report.md. */
export function missingAcceptArtifacts(specDir) {
  return ['tasks.md', 'verification-report.md'].filter((name) => !existsSync(path.join(specDir, name)))
}

/** Предупреждение о `done` без артефактов приёмки. */
export function completedMismatchWarning(state, specDir) {
  if (normalizeStage(state?.stage) !== 'done') return ''
  const missing = missingAcceptArtifacts(specDir)
  if (missing.length === 0) return ''
  return `Внимание: stage done, но нет ${missing.join(', ')} — состояние унаследовано; переоткройте спеку правкой (/dspec <замечание>).`
}

/**
 * Текст артефакта для отпечатка.
 *
 * В `tasks.md` галочки `[ ]`/`[x]` — прогресс реализации, а не правка объёма:
 * implement обязан отмечать задачи, не сбрасывая только что пройденный Г1.
 * Так же трактуются галочки AC в `functional-spec.md`: их отмечает проверка.
 * Поэтому состояние чекбоксов в отпечаток не входит; добавление/переименование
 * требований, задач и любая правка текста отпечаток меняют.
 *
 * Строка `- **Status:** …` — метаданные процесса, а не содержание (FR-001):
 * приёмка (`markSpecCompleted`) пишет туда `Completed`, и это не должно
 * инвалидировать одобрение, которое она же и проверяла. `/dspec <замечание>`
 * возвращает `Draft` — эта правка тоже не объём.
 *
 * Снимается только ПЕРВОЕ вхождение (шапка документа), без флага `g`: строка
 * вида `- **Status:** …` в примере или в теле артефакта — уже содержание,
 * и её правка обязана менять отпечаток.
 */
function hashableText(text) {
  return String(text ?? '')
    .replace(/^[ \t]*[-*][ \t]*\*\*Status:\*\*.*(?:\r?\n|$)/mu, '')
    .replace(/^(\s*[-*]\s*)\[[xX]\]/gm, '$1[ ]')
}

/** Отпечаток одобренных артефактов: любая содержательная правка сбрасывает гейт. */
export async function artifactsHash(specDir) {
  const hash = createHash('sha256')
  for (const file of ['functional-spec.md', 'technical-considerations.md', 'tasks.md']) {
    try {
      hash.update(`${file}:`)
      hash.update(hashableText(await readFile(path.join(specDir, file), 'utf8')))
    } catch {
      hash.update(`${file}:missing`)
    }
  }
  return hash.digest('hex').slice(0, 16)
}

/** Стадии, на которых одобрение объёма ещё имеет силу. */
const APPROVAL_STAGES = new Set(['working', 'review', 'done'])

/**
 * Одобрение устарело: объём одобрен, но отпечаток трёх артефактов изменился.
 * Проверяется и во время работ: ручная правка не должна проходить мимо гейта.
 * @returns {Promise<boolean>}
 */
export async function approvalIsStale(specDir, state) {
  if (!APPROVAL_STAGES.has(normalizeStage(state?.stage))) return false
  // Нет сохранённого отпечатка — одобрению не на что опираться, считаем устаревшим.
  return (await artifactsHash(specDir)) !== state.approvalHash
}

/**
 * Вернуть спеку в черновик в самом артефакте: `Status: Draft` вместо
 * `Completed`. Иначе `Status: Completed` держит стадию `done` и после снятия
 * одобрения — панель предупреждала бы «закрыто по артефакту без приёмки» на
 * законно переоткрытой спеке (FR-007). Так же поступает `/dspec <замечание>`.
 * @returns {Promise<boolean>} true, если строка статуса была и изменилась.
 */
async function markSpecDraft(specDir) {
  const file = path.join(specDir, 'functional-spec.md')
  let text
  try {
    text = await readFile(file, 'utf8')
  } catch {
    // Нет файла спеки — менять нечего: стадию и так решает пересчёт по файлам.
    return false
  }
  const next = text.replace(/^- \*\*Status:\*\*.*$/m, '- **Status:** Draft')
  if (next === text) return false
  await writeFile(file, next, 'utf8')
  return true
}

/**
 * Сбросить устаревшее одобрение: вернуть стадию ready, убрать approvalHash
 * и пометить отчёт устаревшим. Сам файл отчёта не удаляется: иначе после
 * правки артефактов пропадает готовое доказательство и спека не доходит до
 * приёмки; стадия опирается только на свежий отчёт (`reportIsFresh`).
 *
 * Поля снимаются через `null` — «явное удаление при слиянии»: состояние
 * пишется поверх прочитанного с диска, и `delete` вернул бы старое значение.
 * @returns {Promise<boolean>} true, если одобрение действительно было устаревшим.
 */
export async function invalidateStaleApproval({ workspace, stateFile, specDir, state }) {
  if (!(await approvalIsStale(specDir, state))) return false
  // Закрытая спека: снимаем и признак приёмки в артефакте, иначе статус
  // `Completed` снова даст `done` уже без отметки принятия (FR-007).
  if (normalizeStage(state?.stage) === 'done') await markSpecDraft(specDir)
  const next = { ...state, stage: 'ready', reportStaleAt: new Date().toISOString(), approvalHash: null, acceptedAt: null }
  await writeStateForSpec(workspace, stateFile, specDir, next)
  return true
}

/** Номер следующего CR: по числу записей state.cr + 1. */
export function nextCrId(state) {
  const count = Array.isArray(state?.cr) ? state.cr.length : 0
  return `CR-${String(count + 1).padStart(3, '0')}`
}

/**
 * Грубая оценка токенов одного `build`: калибруется по замерам.
 * Ориентир для человека перед запуском, а не бюджет.
 *
 * @param {{ slices?: number, acs?: number }} input
 * @returns {{ base: number, lowK: number, highK: number }}
 */
export function estimateRun({ slices = 0, acs = 0 } = {}) {
  const base = 20_000 + 15_000 * Number(slices) + 3_000 * Number(acs)
  return { base, lowK: Math.round((base * 0.7) / 1000), highK: Math.round((base * 1.3) / 1000) }
}

/**
 * Батчинг с поправкой на размер фичи.
 * До трёх слайсов дешевле отдать все одному субагенту: каждый субагент — это
 * отдельный системный промпт, чтения и отчёт, то есть новый контекст.
 *
 * @param {string} configured — значение из настроек ('slice' | 'all').
 * @param {number} sliceCount — сколько слайсов в tasks.md.
 * @returns {string}
 */
export function pickBatching(configured, sliceCount) {
  if (configured === 'all') return 'all'
  const count = Number(sliceCount)
  if (Number.isFinite(count) && count > 0 && count <= 3) return 'all'
  return configured
}
