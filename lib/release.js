/**
 * Лог изменений релиза: разбор `CHANGELOG.md` и проверка записи версии.
 *
 * Правило: каждая публикация оставляет запись в CHANGELOG.md, аннотация
 * git-тега и описание GitHub Release содержат тот же текст.
 * Скрипт `scripts/release.mjs` это проверяет и создаёт сущность релиза.
 */

import { normalizeStage } from './state.js'

const ENTRY = /^##\s+(\d+\.\d+\.\d+)\s+—\s+(\d{4}-\d{2}-\d{2})\s*$/gmu

/**
 * Все записи CHANGELOG: версия, дата и тело до следующего заголовка.
 * @returns {Array<{ version: string, date: string, body: string, text: string }>}
 */
export function parseChangelog(text) {
  const source = String(text ?? '')
  const matches = [...source.matchAll(ENTRY)]
  return matches.map((match, index) => {
    const start = match.index ?? 0
    const end = index + 1 < matches.length ? (matches[index + 1].index ?? source.length) : source.length
    const body = source.slice(start + match[0].length, end).trim()
    return {
      version: match[1],
      date: match[2],
      body,
      text: `## ${match[1]} — ${match[2]}\n\n${body}`,
    }
  })
}

/**
 * Запись для версии или undefined.
 * @returns {{ version: string, date: string, body: string, text: string } | undefined}
 */
export function findEntry(text, version) {
  return parseChangelog(text).find((entry) => entry.version === version)
}

/**
 * Сущность релиза на хостинге: тег, заголовок и описание из записи CHANGELOG.
 * Релиз публикуется сразу (не черновик): тег уже на origin.
 *
 * @param {string} version
 * @param {{ text?: string } | undefined} entry
 * @returns {{ tag: string, title: string, notes: string }}
 */
export function releaseEntity(version, entry) {
  const tag = `v${version}`
  return { tag, title: tag, notes: String(entry?.text ?? '').trim() }
}

/**
 * Проблемы приёмки: релиз выпускается только после `/dspec accept` — решение
 * в `state.json` каталога спеки (FR-001 спеки 026): `stage: done` и `acceptedAt`.
 * Legacy: спека без stage и без acceptedAt, но с `Status: Completed` в
 * `functional-spec.md` (старые спеки до спеки 026) считается принятой —
 * fallback только для них. Строка `Status:` в markdown больше не ставится
 * и не требуется для новых спек; другие stage её не перебивает.
 * @returns {string[]}
 */
export function acceptanceProblems(state, specText, specStatus = '') {
  if (state === undefined || state === null || state.spec === undefined) {
    return ['нет активной спеки: релиз возможен только после /dspec accept']
  }
  const recordedStage = typeof state.stage === 'string' ? state.stage.trim() : ''
  const legacyText = specStatus !== ''
    ? specStatus
    : (/^-\s+\*\*Status:\*\*\s*(.+)$/mu.exec(String(specText ?? ''))?.[1] ?? '').trim()
  const acceptedAt = typeof state.acceptedAt === 'string' ? state.acceptedAt.trim() : ''
  // Решение из state.json: stage done + acceptedAt (приёмка без даты — не приёмка).
  // Старое имя completed приходит уже нормализованным (normalizeState) или читается тут.
  const stage = normalizeStage(state.stage)
  const byState = recordedStage !== '' && stage === 'done' && acceptedAt !== ''
  // Legacy fallback — только старый формат: ни stage, ни acceptedAt не записаны,
  // а в артефакте ещё стоит Status: Completed.
  const reopened = typeof state.reportStaleAt === 'string' && state.reportStaleAt.trim() !== ''
  const byLegacy = acceptedAt === '' && !reopened && legacyText === 'Completed'
  if (!byState && !byLegacy) {
    return [`спека ${state.spec} не принята (нет stage done и acceptedAt в state.json): сначала /dspec accept`]
  }
  // «Принято с замечаниями» — не приёмка для релиза: незакрытые AC записаны
  // долгом в состояние спеки. Без этой проверки FAIL/NOT TESTED уходили в тег.
  const debt = Array.isArray(state.acceptanceDebt)
    ? state.acceptanceDebt.filter((item) => typeof item === 'string' && item.trim() !== '')
    : []
  if (debt.length > 0) {
    return [`спека ${state.spec} принята с замечаниями (${debt.join(', ')}): закройте долг и повторите /dspec accept`]
  }
  return []
}

/** Миллисекунды из ISO-даты; пустая или битая дата — -Infinity (спека не свежая). */
function timeOf(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text === '') return Number.NEGATIVE_INFINITY
  const time = Date.parse(text)
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY
}

/**
 * Принятая спека из каталога спек: `stage === 'done'` и самый свежий
 * `acceptedAt`. Общий `.dspec/state.json` указывает на старую спеку и после
 * переключения сессий проверяет не тот артефакт — поэтому гейт релиза смотрит
 * на каталог. Чистая функция: состояния и тексты спек приходят снаружи.
 *
 * Спека 026 (FR-001): принятой считается только спека с решением в своём
 * `state.json` — `stage` в `done` (старое `completed` нормализуется) и
 * непустой `acceptedAt`; одна строка `Status: Completed` в markdown приёмкой
 * не считается и в каталоге не выбирается.
 *
 * @param {Array<{ id?: string, state?: object, specText?: string }>} specs
 * @returns {{ id: string, acceptedAt: string } | undefined} принятая спека или undefined
 */
export function acceptedSpecOf(specs) {
  let best
  let bestAt = Number.NEGATIVE_INFINITY
  for (const item of Array.isArray(specs) ? specs : []) {
    if (item === null || typeof item !== 'object') continue
    const id = String(item.id ?? '').trim()
    const state = item.state !== null && typeof item.state === 'object' ? item.state : {}
    if (id === '' || normalizeStage(state.stage) !== 'done') continue
    const acceptedAt = typeof state.acceptedAt === 'string' ? state.acceptedAt.trim() : ''
    const at = timeOf(acceptedAt)
    if (acceptedAt === '' || at === Number.NEGATIVE_INFINITY) continue
    // Равные даты разрешаются номером: результат не зависит от порядка чтения.
    if (at < bestAt) continue
    if (at === bestAt && best !== undefined && best.id >= id) continue
    best = { id, acceptedAt }
    bestAt = at
  }
  return best
}

/**
 * Принятая спека каталога выбирается по `state.json` её каталога: `stage: done`
 * (старое `completed` нормализуется) и самый свежий `acceptedAt`. Если такая
 * есть — проверяется её `state.json` (`stage`/`acceptedAt`, долг приёмки),
 * markdown-строка `Status: Completed` нужна только legacy-спеке без state.
 * Если таких нет — прежнее поведение: активная спека из общего state.
 *
 * @param {{ state?: object, specText?: string,
 *   specs?: Array<{ id?: string, state?: object, specText?: string }> }} input
 * @returns {{ id: string, acceptedAt: string, source: 'catalog'|'state', problems: string[] }}
 */
export function releaseAcceptance({ state, specText = '', specs = [] } = {}) {
  const accepted = acceptedSpecOf(specs)
  if (accepted !== undefined) {
    const entry = (Array.isArray(specs) ? specs : [])
      .find((item) => item !== null && typeof item === 'object' && String(item.id ?? '').trim() === accepted.id)
    return {
      id: accepted.id,
      acceptedAt: accepted.acceptedAt,
      source: 'catalog',
      problems: acceptanceProblems(
        { ...(entry?.state ?? {}), spec: accepted.id },
        entry?.specText,
        entry?.specText === undefined ? (typeof entry?.state?.specStatus === 'string' ? entry.state.specStatus : '') : '',
      ),
    }
  }
  const active = state !== undefined && state !== null && state.spec !== undefined
  return {
    id: active ? String(state.spec) : '',
    acceptedAt: '',
    source: 'state',
    problems: acceptanceProblems(state, specText),
  }
}

/**
 * Проблемы релиза: нет записи, дубль версии, пустое тело.
 * @returns {string[]}
 */
export function releaseProblems(text, version) {
  const problems = []
  const entries = parseChangelog(text)
  const same = entries.filter((entry) => entry.version === version)
  if (same.length === 0) problems.push(`в CHANGELOG.md нет записи для ${version}`)
  if (same.length > 1) problems.push(`в CHANGELOG.md ${same.length} записи для ${version}: оставьте одну`)
  if (same.length === 1 && same[0].body.trim() === '') problems.push(`запись ${version} пустая`)
  if (same.length === 1 && entries[0]?.version !== version) {
    problems.push(`запись ${version} не сверху: первой идёт ${entries[0]?.version ?? '—'}`)
  }
  return problems
}

/** Бейджи версии и changelog в шапке README: номер версии живёт в ссылке shields. */
const BADGE_VERSION = /(https:\/\/img\.shields\.io\/badge\/(?:version|changelog)-)(\d+\.\d+\.\d+)(-)/gu

/** Версия из бейджа `version` шапки README: `undefined`, если бейджа нет. */
export function readmeVersionBadge(text) {
  const match = /img\.shields\.io\/badge\/version-(\d+\.\d+\.\d+)-/u.exec(String(text ?? ''))
  return match === null ? undefined : match[1]
}

/**
 * Подставить версию в бейджи `version` и `changelog` шапки README.
 * Без бейджей текст остаётся как есть.
 * @returns {string}
 */
export function bumpVersionBadge(text, version) {
  const source = String(text ?? '')
  if (!/^\d+\.\d+\.\d+$/u.test(String(version ?? ''))) return source
  return source.replace(BADGE_VERSION, (match, head, old, tail) => `${head}${version}${tail}`)
}

/**
 * Проблемы бейджа: отсутствует или отстаёт от версии релиза.
 * @returns {string[]}
 */
export function versionBadgeProblems(text, version) {
  const current = readmeVersionBadge(text)
  if (current === undefined) {
    return ['в шапке README нет бейджа version: добавьте shields-бейдж version-<версия>']
  }
  if (current !== version) {
    return [`бейдж version в README — ${current}, а релиз просит ${version}`]
  }
  return []
}
