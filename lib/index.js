/**
 * dspec — спек-машина для DeepSeek Harness.
 *
 * Интерфейс: четыре команды цикла и три служебные.
 *   - `/dspec new <тема|ТЗ>`  — каталог спеки, спека, техрешение, задачи;
 *   - `/dspec <текст>`        — правка артефактов по замечанию (CR, сброс одобрения);
 *   - `/dspec build`          — идемпотентный запуск: проверки → Г1 → реализация → проверка;
 *   - `/dspec accept`         — Г2: принять отчёт и закрыть спеку;
 *   - `/dspec`                — статус и следующий шаг;
 *   - `/dspec switch <id>`    — переключить активную спеку;
 *   - `/dspec settings [k=v]` — настройки.
 *
 * Зарегистрированы только эти команды; любое другое слово считается обычным
 * текстом. Стадию определяют файлы
 * (deriveStage): `[x]` в tasks.md → implemented, verification-report.md →
 * verified. Плагин код не пишет: делегирование выполняет модель по промптам
 * prompts/implement.md и prompts/verify.md.
 *
 * Контекстная секция промпта возвращает активную спеку, стадию и следующий шаг.
 */

import { existsSync, readFileSync } from 'node:fs'
import { appendFile, readFile, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  createSpec,
  deriveStage,
  allTasksDone,
  listSpecs,
  markSpecCompleted,
  matchSpec,
  readConfig,
  readSessionState,
  readState,
  reportIsFresh,
  sessionStatePath,
  sessionStates,
  stateForSpec,
  writeConfig,
  writeSessionState,
  writeState,
} from './state.js'
import { buildStep, contextSectionText, checksFor, machineChecks, nextStep, stageWithReport } from './router.js'
import { parseTaskLink, taskLinkSlug } from './links.js'
import { parseSlices, progress, reportStatuses } from './checks.js'
import {
  applyAnswer,
  parseSettingsArg,
  settingsHint,
  settingsMenu,
  settingsTable,
  settingsValue,
  wizardKeyOptions,
  wizardValueOptions,
} from './settings.js'
import {
  checkProjectText,
  missingProjectPaths,
  projectBudget,
  projectDetails,
  projectFile,
  projectFileRel,
  projectReport,
  projectState,
} from './project.js'
import { acceptanceNote, gateChoice, gateQuestions, manualTestsPrompt, repairChoice, repairPrompt, repairQuestions, repairText } from './repair.js'
import { formatSpecQuote, specStatusOf, statusPayload, UNKNOWN_STATUS } from './status-ui.js'

export const name = 'dspec'
export { stageWithReport } from './router.js'
export { parseSettingsArg } from './settings.js'
export const inject = ['commands', 'systemPrompt', 'subagents', 'userQuestions']

/** Совместимость: старый вызов settingsText теперь даёт таблицу настроек. */
export const settingsText = (config) => settingsTable(config)

const PLUGIN_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

export const DEFAULTS = {
  specsDir: 'context/spec',
  projectFile: 'PROJECT.md',
  stateFile: '.dspec/state.json',
  configFile: '.dspec/config.json',
  evidence: 'required',
  review: 'advisory',
  reviewMinSlices: 5,
  slicesPerRun: 0,
  // 'slice' — один субагент на слайс (по умолчанию); 'all' — все слайсы одним.
  batching: 'slice',
  regressionSlice: false,
  // Пределы PROJECT.md: сверх них — сигнал и предложение refresh.
  projectMaxLines: 60,
  projectMaxBytes: 6144,
  // Рекомендация модели оркестратора: проверяется в контекстной секции.
  orchestrator: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' },
  // Реализация — фоновым субагентом. Сейчас НЕ работает: сервис субагентов
  // не виден плагину на уровне профиля (ctx.subagents undefined), поэтому фон
  // молча отключается и идёт foreground. Держим false до починки инъекции.
  background: false,
}

/** Чего не хватает для приёмки: tasks.md и verification-report.md. */
export function missingAcceptArtifacts(specDir) {
  return ['tasks.md', 'verification-report.md'].filter((name) => !existsSync(path.join(specDir, name)))
}

/** Предупреждение о completed без артефактов приёмки. */
export function completedMismatchWarning(state, specDir) {
  if (state?.stage !== 'completed') return ''
  const missing = missingAcceptArtifacts(specDir)
  if (missing.length === 0) return ''
  return `Внимание: state completed, но нет ${missing.join(', ')} — состояние унаследовано; переоткройте спеку правкой (/dspec <замечание>).`
}

/** Рабочий каталог из invocation, с безопасным фолбэком. */
export function workspaceOf(invocation) {
  const header = invocation?.agent?.session?.header
  for (const candidate of [header?.cwd, header?.workspace, header?.directory, process.cwd()]) {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate
  }
  return process.cwd()
}

/** Разбор строки аргументов: подкоманда + остаток. */
export function parseArgs(rawInput) {
  const text = String(rawInput ?? '').trim()
  if (text === '') return { command: 'status', rest: '' }
  const [head, ...tail] = text.split(/\s+/)
  const known = new Set(['new', 'build', 'accept', 'status', 'switch', 'settings', 'project', 'quick'])
  if (known.has(head.toLowerCase())) return { command: head.toLowerCase(), rest: tail.join(' ') }
  // Свободный текст — не «новая спека», а тема/замечание: роутер решит,
  // создать новую или уточнить текущую, по наличию активной спеки.
  return { command: 'topic', rest: text }
}

/** Настройки и их разбор живут в lib/settings.js; команда только применяет результат. */


async function readTemplate(file) {
  return readFile(path.join(PLUGIN_DIR, 'templates', file), 'utf8')
}

async function readPrompt(file) {
  return readFile(path.join(PLUGIN_DIR, 'prompts', file), 'utf8')
}

/** Промпт этапа: сначала оверрайд в workspace, иначе пакетный. */
async function readStagePrompt(workspace, file) {
  if (typeof workspace === 'string' && workspace !== '') {
    try {
      return await readFile(path.join(workspace, '.dspec', 'prompts', file), 'utf8')
    } catch {
      // оверрайда нет — берём пакетный промпт
    }
  }
  return readPrompt(file)
}

/**
 * Текст артефакта для отпечатка.
 *
 * В `tasks.md` галочки `[ ]`/`[x]` — прогресс реализации, а не правка объёма:
 * implement обязан отмечать задачи, не сбрасывая только что пройденный Г1.
 * Так же трактуются галочки AC в `functional-spec.md`: их отмечает проверка.
 * Поэтому состояние чекбоксов в отпечаток не входит; добавление/переименование
 * требований, задач и любая правка текста отпечаток меняют.
 */
function hashableText(text) {
  return text.replace(/^(\s*[-*]\s*)\[[xX]\]/gm, '$1[ ]')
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
const APPROVAL_STAGES = new Set(['approved', 'implemented', 'verified'])

/**
 * Одобрение устарело: объём одобрен, но отпечаток трёх артефактов изменился.
 * Проверяется и во время работ: ручная правка не должна проходить мимо гейта.
 * @returns {Promise<boolean>}
 */
export async function approvalIsStale(specDir, state) {
  if (!APPROVAL_STAGES.has(state?.stage)) return false
  // Нет сохранённого отпечатка — одобрению не на что опираться, считаем устаревшим.
  return (await artifactsHash(specDir)) !== state.approvalHash
}

/**
 * Сбросить устаревшее одобрение: вернуть стадию sliced, убрать approvalHash
 * и пометить отчёт устаревшим. Сам файл отчёта не удаляется: иначе после
 * правки артефактов пропадает готовое доказательство и спека не доходит до
 * приёмки; стадия опирается только на свежий отчёт (`reportIsFresh`).
 * @returns {Promise<boolean>} true, если одобрение действительно было устаревшим.
 */
export async function invalidateStaleApproval({ workspace, stateFile, specDir, state }) {
  if (!(await approvalIsStale(specDir, state))) return false
  const next = { ...state, stage: 'sliced', reportStaleAt: new Date().toISOString() }
  delete next.approvalHash
  delete next.acceptedAt
  await writeState(workspace, stateFile, next)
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

/** Доставить сообщение модели: сначала фабрика ядра, затем обычный followup. */
export async function deliver(invocation, text) {
  const agent = invocation?.agent
  if (typeof agent?.followup !== 'function') return false
  const content = [{ type: 'text', text }]
  const source = { kind: 'dspec', form: 'command' }
  try {
    const llm = await import('@deepseek-ai/dsh-llm')
    if (typeof llm.createUserMessage === 'function') {
      await agent.followup(llm.createUserMessage({ content, source }))
      return true
    }
  } catch {
    // ядро недоступно из профиля — идём вторым путём
  }
  try {
    await agent.followup({ content, source })
    return true
  } catch {
    return false
  }
}

/**
 * Промпт и (необязательный) шаблон артефакта для каждого внутреннего шага.
 * plan пишет четыре артефакта сам (их структура описана в промпте),
 * build — реализация и проверка одним ходом, verify — отдельная проверка
 * после прерванного хода.
 */
export const STAGE_ASSETS = {
  plan: { prompt: 'plan.md' },
  build: { prompt: 'build.md' },
  verify: { prompt: 'verify.md', template: 'verification-report.md' },
}

/**
 * Следующий шаг по стадии с поправкой на незаполненный шаблон спеки.
 * Чистая функция: нужна и роутеру команды, и тестам без DSH.
 *
 * @param {string} stage — стадия из deriveStage.
 * @param {boolean} specFilled — прошла ли functional-spec.md механические проверки.
 * @returns {{ step: string, text: string }}
 */
export function nextStepFor(stage, specFilled = true) {
  if (stage === 'draft' && !specFilled) {
    return { step: 'spec', text: 'заполнить функциональную спеку (этап spec)' }
  }
  return nextStep(stage)
}

/** Части spec-пути вида `001-slug`: нужны для подстановок в шаблон отчёта. */
function specNameParts(specDir) {
  const match = /^(\d+)-(.+)$/.exec(path.basename(String(specDir ?? '')))
  return { id: match?.[1] ?? '', slug: match?.[2] ?? '' }
}

/**
 * Собрать сообщение этапа: ядро правил + текст этапа + подстановки.
 * Этапы без шаблона (build) получают template = '' — {{TEMPLATE}}
 * вычищается, а не остаётся в промпте.
 */
export async function buildStageMessage({
  stage,
  specDir,
  topic,
  specsDir,
  workspace,
  projectPath = '',
  quick = false,
  batching = 'slice',
  reviewMinSlices = 5,
  slicesPerRun = 0,
  regressionSlice = false,
  review = 'advisory',
  crs = [],
  specQuote = '',
}) {
  const assets = STAGE_ASSETS[stage]
  if (assets === undefined) throw new Error(`этап ${stage} ещё не реализован`)
  const [kernel, prompt, template] = await Promise.all([
    readPrompt('_kernel.md'),
    readStagePrompt(workspace, assets.prompt),
    assets.template === undefined ? Promise.resolve('') : readTemplate(assets.template),
  ])
  // Стадия plan пишет четыре артефакта; шаблоны описаны в самом промпте,
  // чтобы не тащить лишние килобайты в контекст.
  const { id, slug } = specNameParts(specDir)
  // Остановка после N слайсов — иначе работает простая очередь «один слайс за раз».
  const perRun = Number(slicesPerRun)
  const stopRule = Number.isFinite(perRun) && perRun > 0
    ? `не больше ${perRun} слайсов за запуск; после ${perRun}-го остановись и напиши «закрыто ${perRun} слайсов; продолжить — /dspec build»`
    : 'все открытые слайсы за один запуск'
  const regression = regressionSlice
    ? 'да: прогони проверки ранее закрытых AC и отметь их в отчёте'
    : 'не требуется'
  const crContext = crs.length === 0
    ? 'нет (первичная проверка)'
    : crs.map((cr) => `${cr.id}: ${cr.text}`).join('; ')
  const quickBlock = quick
    ? 'Режим quick: `technical-considerations.md` и `tasks.md` отсутствуют. Реализуй и проверяй прямо по AC из `functional-spec.md`; слайсы не ведутся, отчёт — по AC.'
    : ''
  const body = prompt
    // Шаблон вставляется первым: его собственные {{TOPIC}}/{{ID}}/{{DATE}}
    // должны попасть под те же подстановки, что и текст этапа.
    .replaceAll('{{TEMPLATE}}', template)
    .replaceAll('{{SPEC_DIR}}', specDir)
    .replaceAll('{{TOPIC}}', topic)
    .replaceAll('{{SPECS_DIR}}', specsDir)
    .replaceAll('{{ID}}', id)
    .replaceAll('{{SLUG}}', slug)
    .replaceAll('{{BATCHING}}', batching)
    .replaceAll('{{REVIEW_MIN_SLICES}}', String(reviewMinSlices))
    .replaceAll('{{SLICES_STOP}}', stopRule)
    .replaceAll('{{REGRESSION_SLICE}}', regression)
    .replaceAll('{{REVIEW}}', String(review))
    .replaceAll('{{CR_CONTEXT}}', crContext)
    .replaceAll('{{QUICK}}', quickBlock)
    .replaceAll('{{DATE}}', new Date().toISOString().slice(0, 10))
  const projectFileValue = projectPath !== '' ? projectPath : (workspace ? projectFileRel(workspace, { specsDir }) : 'PROJECT.md')
  return `${kernel}\n\n---\n\n${body}\n\n---\nАргументы: ${topic}${specQuote === '' ? '' : `\n\n${specQuote}`}`.replaceAll('{{PROJECT_FILE}}', projectFileValue)
}

/**
 * Сообщение этапа fix: ядро правил + prompts/fix.md с подстановками.
 * Шаблон артефакта не нужен — правка идёт по замечанию.
 */
export async function buildFixMessage({ specDir, specsDir, crId, note, projectPath = 'PROJECT.md' }) {
  const [kernel, prompt] = await Promise.all([readPrompt('_kernel.md'), readPrompt('fix.md')])
  const body = prompt
    .replaceAll('{{SPEC_DIR}}', specDir)
    .replaceAll('{{SPECS_DIR}}', specsDir)
    .replaceAll('{{CR_ID}}', crId)
    .replaceAll('{{NOTE}}', note)
    .replaceAll('{{PROJECT_FILE}}', projectPath)
  return `${kernel}\n\n---\n\n${body}\n\n---\nАргументы: ${crId} — ${note}`
}

/** Статус завершённой спеки в артефакте: `Status: Completed`. */
const COMPLETED_STATUS = 'Completed'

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

/** Тема спеки из functional-spec.md; фолбэк — имя каталога. */
export async function specTopic(specDir, fallback = '') {
  try {
    const text = await readFile(path.join(specDir, 'functional-spec.md'), 'utf8')
    const topic = /^- \*\*Topic:\*\*\s*(.+)$/m.exec(text)?.[1]
      ?? /^# Functional Specification:\s*(.+)$/m.exec(text)?.[1]
    if (typeof topic === 'string' && topic.trim() !== '') return topic.trim()
  } catch {
    // спеки ещё нет или она не читается — вернём фолбэк
  }
  return fallback
}

export function apply(ctx, rawConfig) {
  const config = { ...DEFAULTS, ...(rawConfig ?? {}) }

  // Контекстная секция: после /compact модель снова видит активную спеку и стадию.
  // Callback синхронный, поэтому router читает state.json и файлы через readFileSync.
  ctx.systemPrompt.section({
    name: 'dspec:context',
    order: 620,
    text: (context) => {
      const workspace = context?.agent?.session?.header?.cwd
        ?? context?.agent?.session?.header?.workspace
        ?? process.cwd()
      return contextSectionText({
        workspace,
        specsDir: config.specsDir,
        stateFile: stateFileOf(workspace, sessionInfoOf({ agent: context?.agent })),
        model: context?.modelSelection,
        recommended: config.orchestrator,
      })
    },
  })

  /**
   * Стадия с приоритетом готового отчёта (обёртка над чистой stageWithReport).
   * Синхронная: deriveStage читает файлы без ожидания.
   */
  const stageFor = (specDir, state) => {
    const tasksFile = path.join(specDir, 'tasks.md')
    const tasksText = existsSync(tasksFile) ? readFileSync(tasksFile, 'utf8') : ''
    return stageWithReport(
      deriveStage(specDir, state ?? {}),
      reportIsFresh(specDir, state ?? {}),
      allTasksDone(tasksText),
    )
  }

  /** Собрать снимок состояния: спеки, активная спека, стадии. */
  const inspectStatus = async (invocation, workspace) => {
    const root = path.resolve(workspace, config.specsDir)
    const specs = await listSpecs(root)
    const session = await resolveSession(invocation, workspace)
    const state = session === undefined ? {} : await readSessionState(workspace, config, session.id)
    const localConfig = await readConfig(workspace, config.configFile, config)
    const stages = new Map()
    for (const spec of specs) {
      stages.set(spec.dir, stageFor(path.join(root, spec.dir), state.spec === spec.dir ? state : {}))
    }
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
    return { id, name }
  }

  /** Найти состояние сессии: по id, по имени или спросить при неоднозначности. */
  const resolveSession = async (invocation, workspace) => {
    const { id, name } = sessionInfoOf(invocation)
    if (id === '') return { id: '', name: '' }
    if (existsSync(sessionStatePath(workspace, id))) return { id, name }
    if (name !== '') {
      const matches = (await sessionStates(workspace)).filter((item) => item.state?.session?.name === name)
      if (matches.length === 1) {
        return { id: String(matches[0].state.session?.id ?? id), name }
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
        return { id: String(hit.state.session?.id ?? id), name }
      }
    }
    return { id, name }
  }

  /** Относительный путь файла состояния сессии (или общий state без id). */
  const stateFileOf = (workspace, session) => session.id === ''
    ? config.stateFile
    : path.relative(workspace, sessionStatePath(workspace, session.id)).split(path.sep).join('/')

  /** Подпись стадии: на draft видно, заполнена ли спека. */
  const stageLabel = (specDir, stage) => {
    if (stage !== 'draft') return stage
    return machineChecks(specDir).ok ? 'draft (спека заполнена)' : 'draft (осталось: spec)'
  }

  /** Следующий шаг с поправкой на незаполненный шаблон спеки. */
  const nextFor = (specDir, stage) => nextStepFor(stage, machineChecks(specDir).ok)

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

  /** Строка прогресса по tasks.md: слайсы, задачи и текущая задача. */
  const progressLine = (specDir) => {
    const info = progressOf(specDir)
    if (info === undefined) return undefined
    const current = info.currentTask === '' ? '' : ` · сейчас ${info.currentTask}`
    return `Слайсы ${info.slicesDone}/${info.slicesTotal} · задачи ${info.tasksDone}/${info.tasksTotal}${current}`
  }

  /** Что пользователь может сделать на текущей стадии. */
  const actionsFor = (stage) => {
    const common = [
      '/dspec — статус',
      '/dspec new <тема|ТЗ> — новая спека',
      '/dspec quick <тема> — мелкая правка без техспеки и слайсов',
      '/dspec switch <id> — другая спека',
      '/dspec <текст> — уточнить/исправить эту спеку',
      '/dspec settings [k=v] — настройки',
    ]
    const byStage = {
      draft: ['/dspec <текст> — дописать спеку, техрешение и задачи'],
      planned: ['/dspec <текст> — дописать слайсы и задачи'],
      sliced: ['/dspec build — проверки, одобрение объёма и запуск работ'],
      approved: ['/dspec build — продолжить реализацию'],
      implemented: ['/dspec build — продолжить проверкой'],
      verified: ['/dspec accept — принять результат и закрыть'],
      completed: ['/dspec <замечание> — переоткрыть и поправить'],
      reopened: ['/dspec build — проверить артефакты заново и продолжить'],
    }
    return [...(byStage[stage] ?? []), ...common]
  }

  /** Явная команда для подсказки в статусе. */
  const stepCommand = (step) => ({
    spec: '/dspec <текст>',
    tech: '/dspec <текст>',
    tasks: '/dspec <текст>',
    implement: '/dspec build',
    verify: '/dspec build',
    gate1: '/dspec build',
    gate2: '/dspec accept',
  }[step] ?? '/dspec')

  /** Оценка `build` по текущим слайсам и AC: ориентир перед запуском. */
  const estimateLine = (specDir) => {
    const tasks = existsSync(path.join(specDir, 'tasks.md'))
      ? readFileSync(path.join(specDir, 'tasks.md'), 'utf8')
      : ''
    const spec = existsSync(path.join(specDir, 'functional-spec.md'))
      ? readFileSync(path.join(specDir, 'functional-spec.md'), 'utf8')
      : ''
    const slices = parseSlices(tasks).slices.length
    const acs = new Set(spec.match(/\bAC-\d{3}\b/g) ?? []).size
    if (slices === 0 && acs === 0) return undefined
    const estimate = estimateRun({ slices, acs })
    return `Оценка build: ~${estimate.lowK}–${estimate.highK}k токенов (${slices} слайсов, ${acs} AC)`
  }

  /** Текст статуса по снимку состояния. */
  const statusText = (info) => {
    if (info.specs.length === 0) {
      return 'Спек нет. Создать: /dspec new <тема или ссылка на ТЗ>'
    }
    const lines = [`Спеки в ${config.specsDir}:`]
    for (const spec of info.specs) {
      const specDir = path.join(info.root, spec.dir)
      lines.push(`${info.state.spec === spec.dir ? '*' : ' '} ${spec.dir} — ${stageLabel(specDir, info.stages.get(spec.dir))}`)
    }
    if (info.active !== undefined) {
      const next = nextFor(info.specDir, info.stage)
      lines.push('', `Активная: ${info.active.dir} · стадия ${stageLabel(info.specDir, info.stage)}`)
      const line = progressLine(info.specDir)
      if (line !== undefined) lines.push(line)
      const estimate = estimateLine(info.specDir)
      if (estimate !== undefined) lines.push(estimate)
      lines.push(`Дальше: ${next.text}`)
      lines.push(`Настройки: evidence=${info.localConfig.evidence} review=${info.localConfig.review}`)
      if (info.session?.id) lines.push(`Состояние: ${info.session.name || 'без имени'} · ${info.stateFile}`)
      // Сигнал о PROJECT.md печатается только когда файл отсутствует, устарел,
      // превысил бюджет или отстал от манифеста стека.
      const projectLine = projectReport(info.project)
      if (projectLine !== '') lines.push(projectLine)
      const mismatch = completedMismatchWarning(info.state, info.specDir)
      if (mismatch !== '') lines.push(mismatch)
    }
    lines.push('', 'Что можно сейчас:')
    lines.push(...actionsFor(info.stage).map((action) => `  · ${action}`))
    return lines.join('\n')
  }

  /** Текст гейта: показывает, что проверять и чем одобрять. */
  const gateText = (step, dir) => step === 'gate1'
    ? [
      `Гейт Г1 (${dir}): проверьте functional-spec.md, technical-considerations.md и tasks.md.`,
      'Если объём верный — /dspec build: он проверит артефакты, зафиксирует одобрение и начнёт работу.',
    ].join('\n')
    : [
      `Гейт Г2 (${dir}): проверьте verification-report.md, матрицу сверки и доказательства.`,
      'Если результат принимается — /dspec accept. Без ответа стадия не меняется.',
    ].join('\n')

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

  /** `Status:` из functional-spec.md: читается при каждом обращении, без кэша. */
  const specStatusAt = async (specDir) => {
    try {
      return specStatusOf(await readFile(path.join(specDir, 'functional-spec.md'), 'utf8'))
    } catch {
      return specStatusOf('')
    }
  }

  /** Отправить модели промпт внутреннего шага. */
  const runStage = async (invocation, { workspace, stage, specDir, specsDir }) => {
    const topic = await specTopic(specDir, path.basename(specDir))
    const localConfig = await readConfig(workspace, config.configFile, config)
    const session = await resolveSession(invocation, workspace)
    const state = session === undefined ? {} : await readSessionState(workspace, config, session.id)
    // Промпт выбирается по команде (build/verify), а стадия, шаг и цитата —
    // по состоянию спеки: `build`/`verify` не стадии, у них нет следующего шага.
    const specStage = stageFor(specDir, state ?? {})
    const step = nextFor(specDir, specStage)
    const message = await buildStageMessage({
      stage,
      specDir: relativeSpecPath(workspace, specDir),
      topic,
      specsDir,
      workspace,
      projectPath: projectFileRel(workspace, localConfig),
      quick: state.mode === 'quick' || quickOf(specDir),
      // Маленькая фича дешевле одним субагентом, чем контекстом на каждый слайс.
      batching: pickBatching(localConfig.batching, sliceCountOf(specDir)),
      reviewMinSlices: localConfig.reviewMinSlices,
      slicesPerRun: localConfig.slicesPerRun,
      regressionSlice: localConfig.regressionSlice,
      review: localConfig.review,
      crs: Array.isArray(state.cr) ? state.cr : [],
      // Команда и короткое пояснение в одной строке «дальше»: отдельного
      // абзаца про следующий шаг в ответе не нужно.
      specQuote: formatSpecQuote({
        spec: path.basename(specDir),
        stage: specStage,
        status: await specStatusAt(specDir),
        next: stepCommand(step.step),
        action: step.text,
        progress: progressOf(specDir) ?? {},
        gates: {
          gate1: typeof state.approvedAt === 'string' && state.approvedAt !== '' ? 'approved' : 'pending',
          gate1At: typeof state.approvedAt === 'string' ? state.approvedAt : '',
          gate2: reportIsFresh(specDir, state) ? 'ready' : 'pending',
        },
      }),
    })
    return deliver(invocation, message)
  }

  /** `/dspec` без аргумента: статус + следующий шаг по стадии. */
  const continueStatus = async (invocation, workspace) => {
    const session = await resolveSession(invocation, workspace)
    let info = await inspectStatus(invocation, workspace)
    let stale = false

    if (info.active !== undefined) {
      // Статус — чтение: ничего не сбрасывает, только сообщает об устаревшем одобрении.
      stale = await approvalIsStale(info.specDir, info.state)

      // После правки текстом идём как обычно: стадию снова определяют файлы.
      if (info.stage === 'reopened') {
        const specDir = info.specDir
        const base = !existsSync(path.join(specDir, 'technical-considerations.md'))
          ? 'draft'
          : !existsSync(path.join(specDir, 'tasks.md'))
            ? 'planned'
            : 'sliced'
        await writeSessionState(workspace, config, session.id, session.name, { ...info.state, stage: base })
        info = await inspectStatus(invocation, workspace)
      }

      // Готовый отчёт сильнее ветки approved в deriveStage: фиксируем verified
      // в состоянии, чтобы контекстная секция и следующие команды видели одно и то же.
      // Отпечаток не удаляем: build должен заметить ручную правку артефактов.
      if (info.stage === 'verified' && info.state.stage === 'approved') {
        await writeSessionState(workspace, config, session.id, session.name, { ...info.state, stage: 'verified' })
        info = await inspectStatus(invocation, workspace)
      }
    }

    const staleNote = stale
      ? '\n\nОдобрение устарело: артефакты менялись. Следующий /dspec build проверит объём заново.'
      : ''
    const text = `${statusText(info)}${staleNote}`
    if (info.specs.length === 0 || info.active === undefined) return { kind: 'success', text }

    const next = nextFor(info.specDir, info.stage)
    if (next.step === 'gate1' || next.step === 'gate2') {
      return { kind: 'success', text: `${text}\n\n${gateText(next.step, info.active.dir)}` }
    }
    if (next.step === 'done') {
      return { kind: 'success', text: `${text}\n\n${next.text}.` }
    }
    // Статус без запуска: следующий шаг выполняется явной командой этапа.
    return { kind: 'success', text: `${text}\n\nСледующий шаг: ${next.text} — ${stepCommand(next.step)}` }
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

  /** Вопрос мастера настроек: «менять что-то?» → 'edit' | 'show' | undefined. */
  const settingsGate = async (invocation) => {
    const result = await askUser(invocation, [{
      id: 'change',
      header: 'Настройки',
      question: 'Менять что-то?',
      options: [
        { label: 'только посмотреть', description: 'Оставить настройки как есть' },
        { label: 'выбрать настройку', description: 'Открыть выбор ключа и значения' },
      ],
    }])
    if (result === undefined) return undefined
    const answer = result.answers?.find((item) => item.id === 'change')
    return (answer?.selected ?? []).includes('выбрать настройку') ? 'edit' : 'show'
  }

  /** Мастер: ключ → значение; undefined — отмена или недоступный диалог. */
  const settingsWizard = async (invocation, current) => {
    const keyResult = await askUser(invocation, [{
      id: 'key',
      header: 'Настройки',
      question: 'Какую настройку менять?',
      options: wizardKeyOptions(current),
    }])
    if (keyResult === undefined) return undefined
    const key = keyResult.answers?.find((item) => item.id === 'key')?.selected?.[0]
    if (key === undefined || key === 'ничего не менять') return undefined

    const valueResult = await askUser(invocation, [{
      id: 'value',
      header: 'Настройки',
      question: `Новое значение ${key}`,
      options: wizardValueOptions(current, key),
    }])
    if (valueResult === undefined) return undefined
    const answer = valueResult.answers?.find((item) => item.id === 'value')
    const value = (answer?.custom ?? '').trim() || answer?.selected?.[0]
    if (value === undefined || value === '') return undefined
    return applyAnswer(current, key, value)
  }

  /**
   * Провал проверок: проблемы + вопрос «как исправляем?».
   * «исправить сейчас» доставляет модельному ходу промпт починки; иначе — список
   * правок и точная следующая команда. Отдельного прохода (модель → повтор)
   * нет: пользователь сам повторяет команду, когда правки готовы.
   */
  const repairFlow = async (invocation, { specDirRel, problems, command, hint = '', files }) => {
    const result = await askUser(invocation, repairQuestions())
    const choice = repairChoice(result)
    const text = repairText({ problems, specDir: specDirRel, command, hint })

    if (choice === 'fix') {
      // Промпт починки — файл, чтобы его можно было переопределить или поправить
      // без релиза; repairPrompt остаётся фолбэком, если файла нет.
      let prompt
      try {
        prompt = (await readPrompt('repair.md'))
          .replaceAll('{{SPEC_DIR}}', specDirRel)
          .replaceAll('{{PROBLEMS}}', problems.map((problem) => `- ${problem}`).join('\n'))
          .replaceAll('{{FILES}}', files ?? 'functional-spec.md, technical-considerations.md, tasks.md')
          .replaceAll('{{COMMAND}}', command)
      } catch {
        prompt = repairPrompt({ specDir: specDirRel, problems, command, files })
      }
      const sent = await deliver(invocation, prompt)
      return {
        kind: 'success',
        text: sent
          ? `${text}\n\nМодель правит артефакты. Когда закончит — снова ${command}.`
          : `${text}\n\nМодель сейчас недоступна: ${command} после правок.`,
      }
    }
    return { kind: 'error', text }
  }

  ctx.commands.register({
    name: 'dspec',
    description: 'Спека: new → build → accept (проверки артефактов, гейты, доказательства)',
    input: { hint: 'new <тема|ТЗ> | <текст> | build | accept | status | switch <id> | settings' },
    async handler(invocation) {
      const workspace = workspaceOf(invocation)
      const session = await resolveSession(invocation, workspace)
      if (session === undefined) {
        return { kind: 'error', text: 'Сессия не опознана: несколько сессий с одним именем. Выберите сессию в диалоге или задайте уникальное имя.' }
      }
      let { command, rest } = parseArgs(invocation.rawInput)
      try {
        if (command === 'status') return await continueStatus(invocation, workspace)

        // /dspec new <тема|ссылка на задачу> — создать спеку и сразу план работ.
        // quick — мелкая правка: спека + сразу работы, без техспеки и слайсов.
        const createSpecCmd = async (topic, quick = false) => {
          if (String(topic ?? '').trim() === '') {
            return { kind: 'error', text: 'Укажите тему или ссылку на задачу: /dspec new <тема|ТЗ|ссылка>' }
          }
          const template = await readTemplate('functional-spec.md')
          const link = parseTaskLink(topic)
          // Повторный new по той же задаче не создаёт вторую спеку: делаем активной существующую.
          if (link !== null) {
            const specs = await listSpecs(path.resolve(workspace, config.specsDir))
            const existing = specs.find((spec) => spec.slug === taskLinkSlug(link))
            if (existing !== undefined) {
              const state = await readSessionState(workspace, config, session.id)
              await writeSessionState(workspace, config, session.id, session.name, { ...state, spec: existing.dir })
              return {
                kind: 'success',
                text: `Спека по этой задаче уже есть: ${existing.dir}. Сделал активной — /dspec покажет следующий шаг.`,
              }
            }
          }
          const created = await createSpec(workspace, config.specsDir, topic, template, taskLinkSlug(link))
          const createdPath = relativeSpecPath(workspace, created.specDir)
          await writeSessionState(workspace, config, session.id, session.name, {
            spec: created.dir,
            stage: 'draft',
            createdAt: new Date().toISOString(),
            ...(quick ? { mode: 'quick' } : {}),
            ...(link === null ? {} : { source: link.url === '' ? `${link.provider}:${link.id}` : link.url }),
          })
          const localConfig = await readConfig(workspace, config.configFile, config)
          const message = await buildStageMessage({
            stage: 'plan',
            specDir: createdPath,
            topic,
            specsDir: config.specsDir,
            workspace,
            projectPath: projectFileRel(workspace, localConfig),
            quick,
            batching: localConfig.batching,
            reviewMinSlices: localConfig.reviewMinSlices,
            slicesPerRun: localConfig.slicesPerRun,
            regressionSlice: localConfig.regressionSlice,
            review: localConfig.review,
          })
          const sent = await deliver(invocation, message)
          const sourceNote = link === null ? '' : ` Источник — задача ${link.provider} ${link.id}.`
          const quickNote = quick ? ' Режим quick: без техспеки и слайсов.' : ''
          return {
            kind: 'success',
            text: sent
              ? `Создано: ${createdPath}.${sourceNote}${quickNote} Модель готовит спеку и работы.`
              : `Создано: ${createdPath}.${sourceNote}${quickNote} Напишите «выполняй этап plan», чтобы продолжить.`,
          }
        }

        if (command === 'new') return await createSpecCmd(rest)
        if (command === 'quick') return await createSpecCmd(rest, true)

        // Свободный текст: уточнение текущей спеки; если её нет — создание новой.
        if (command === 'topic') {
          const state = await readSessionState(workspace, config, session.id)
          const specDir = state.spec === undefined ? undefined : specDirOf(workspace, config.specsDir, state.spec)
          if (specDir !== undefined && existsSync(specDir)) {
            command = 'fix' // активная спека есть — это замечание/уточнение
          } else {
            return await createSpecCmd(rest)
          }
        }

        // Единственная команда запуска работ: идемпотентна и продолжает с текущей стадии.
        if (command === 'build') {
          const state = await readSessionState(workspace, config, session.id)
          if (state.spec === undefined) {
            return { kind: 'error', text: 'Нет активной спеки. Создайте: /dspec new <тема/ссылка>' }
          }
          const specDir = specDirOf(workspace, config.specsDir, state.spec)
          // Правка артефактов после одобрения отменяет его: сначала снова проверка.
          const reset = await invalidateStaleApproval({ workspace, stateFile: stateFileOf(workspace, session), specDir, state })
          const current = reset ? await readSessionState(workspace, config, session.id) : state
          const quick = current.mode === 'quick' || quickOf(specDir)
          const stage = stageFor(specDir, current)
          const step = buildStep(stage, quick)

          if (step.action === 'done') {
            return { kind: 'success', text: `${state.spec}: ${step.text}` }
          }
          if (step.action === 'blocked') {
            return {
              kind: 'error',
              text: `${state.spec}: ${step.text}. Текущая стадия: ${stage}.`,
            }
          }

          if (step.action === 'approve') {
            const checks = await checksFor(specDir)
            const problems = [
              ...checks.spec.problems.map((problem) => `functional-spec.md: ${problem}`),
              ...checks.tasks.problems.map((problem) => `tasks.md: ${problem}`),
            ]
            if (!checks.spec.ok || !checks.tasks.ok) {
              return repairFlow(invocation, {
                specDirRel: relativeSpecPath(workspace, specDir),
                problems,
                command: '/dspec build',
              })
            }
            const hash = await artifactsHash(specDir)
            await writeSessionState(workspace, config, session.id, session.name, {
              ...current,
              stage: 'approved',
              approvedAt: new Date().toISOString(),
              approvalHash: hash,
            })
          }

          if (step.action === 'verify') {
            // Проверка идёт только когда работы закрыты: иначе verify-промпт
            // упрётся в открытые задачи и получится круг build ↔ verify.
            const tasksFile = path.join(specDir, 'tasks.md')
            const tasksText = existsSync(tasksFile) ? readFileSync(tasksFile, 'utf8') : ''
            if (allTasksDone(tasksText)) {
              const sent = await runStage(invocation, {
                workspace,
                stage: 'verify',
                specDir,
                specsDir: config.specsDir,
              })
              return {
                kind: 'success',
                text: sent
                  ? `Продолжаю (${state.spec}): ${step.text}.`
                  : 'Промпт проверки не отправлен: напишите «выполняй этап verify».',
              }
            }
          }

          // approve продолжается реализацией в том же ходе: build = approve + implement + verify.
          const sent = await runStage(invocation, { workspace, stage: 'build', specDir, specsDir: config.specsDir })
          const prefix = reset ? 'одобрение сброшено (артефакты менялись) и выдано заново. ' : ''
          return {
            kind: 'success',
            text: sent
              ? `Запущено (${state.spec}): ${prefix}${step.text}. Отчёт появится по завершении.`
              : 'Промпт build не отправлен: напишите «выполняй этап build».',
          }
        }

        if (command === 'switch') {
          if (rest === '') return { kind: 'error', text: 'Укажите спеку: /dspec switch 003' }
          const specs = await listSpecs(path.resolve(workspace, config.specsDir))
          const spec = matchSpec(specs, rest)
          if (spec === undefined) return { kind: 'error', text: `Спека "${rest}" не найдена.` }
          await writeSessionState(workspace, config, session.id, session.name, stateForSpec(spec.dir))
          return { kind: 'success', text: `Активная спека: ${spec.dir}. Дальше: /dspec` }
        }

        if (command === 'accept') {
          const state = await readSessionState(workspace, config, session.id)
          if (state.spec === undefined) return { kind: 'error', text: 'Нет активной спеки. /dspec switch <id>' }
          const specDir = specDirOf(workspace, config.specsDir, state.spec)
          const missingArtifacts = missingAcceptArtifacts(specDir)
          if (missingArtifacts.length > 0) {
            return {
              kind: 'error',
              text: `${state.spec}: приёмка невозможна — нет ${missingArtifacts.join(', ')}. Сначала /dspec build.`,
            }
          }
          const stage = stageFor(specDir, state)
          if (stage === 'verified') {
            const localConfig = await readConfig(workspace, config.configFile, config)
            const checks = await checksFor(specDir, { requireEvidence: localConfig.evidence !== 'off' })
            const problems = [...checks.report.problems, ...checks.coverage.problems]
            if (problems.length > 0) {
              return repairFlow(invocation, {
                specDirRel: relativeSpecPath(workspace, specDir),
                problems,
                command: '/dspec accept',
                files: 'verification-report.md',
                hint: 'Таблица AC-статусов: | FR | AC | Проверка | Доказательство | Статус |. Работу переделывать не нужно.',
              })
            }
            // Отчёт с FAIL/NOT TESTED закрывает спеку только явным подтверждением.
            const statuses = reportStatuses(readFileSync(path.join(specDir, 'verification-report.md'), 'utf8'))
            const open = [
              ...statuses.fail.map((ac) => `${ac}: FAIL`),
              ...statuses.notTested.map((ac) => `${ac}: NOT TESTED`),
            ]
            const forced = /\b(force|с замечаниями)\b/i.test(rest)
            if (open.length > 0 && !forced) {
              const list = [
                `Гейт Г2 не открыт (${state.spec}): в отчёте есть незакрытые AC:`,
                ...open.map((line) => `- ${line}`),
              ]
              const result = await askUser(invocation, gateQuestions())
              const choice = gateChoice(result)

              if (choice === 'manual') {
                const sent = await deliver(invocation, manualTestsPrompt({
                  specDir: relativeSpecPath(workspace, specDir),
                  open,
                }))
                return {
                  kind: 'success',
                  text: sent
                    ? [...list, '', 'Модель задаст вопросы по каждому AC и обновит отчёт. После этого — /dspec accept.'].join('\n')
                    : [...list, '', 'Модель недоступна: проверьте AC вручную и обновите verification-report.md.'].join('\n'),
                }
              }
              if (choice === 'build') {
                return { kind: 'error', text: [...list, '', 'Возврат к работам: /dspec build.'].join('\n') }
              }
              if (choice !== 'accept') {
                // Отмена или недоступный диалог: подсказка с тремя вариантами.
                return {
                  kind: 'error',
                  text: [
                    ...list,
                    '',
                    'Дальше: /dspec accept — выбрать «провести ручные проверки»;',
                    '/dspec accept force — принять с замечаниями; /dspec build — вернуться к работам.',
                  ].join('\n'),
                }
              }
              // «Принять с замечаниями» — идём дальше и оставляем след в отчёте.
              await appendFile(path.join(specDir, 'verification-report.md'), acceptanceNote(open))
            } else if (open.length > 0) {
              // Явный /dspec accept force тоже фиксирует замечания в отчёте.
              await appendFile(path.join(specDir, 'verification-report.md'), acceptanceNote(open))
            }
            // Приёмка оставляет след в артефакте: Status: Completed в самой спеке.
            await markSpecCompleted(specDir)
            await writeSessionState(workspace, config, session.id, session.name, {
              ...state,
              stage: 'completed',
              acceptedAt: new Date().toISOString(),
            })
            return { kind: 'success', text: `Гейт Г2 открыт (${state.spec}). Спека закрыта.` }
          }
          const tasksFile = path.join(specDir, 'tasks.md')
          const openTask = existsSync(tasksFile) ? progress(readFileSync(tasksFile, 'utf8')).currentTask : null
          return {
            kind: 'error',
            text: openTask === null
              ? `/dspec accept принимает результат только на стадии verified (сейчас ${stage}). Довести работу до проверки — /dspec build.`
              : `Не закрыта задача ${openTask}: если проверку может выполнить только человек, отметьте её \`[-]\` — «перенесено на приёмку», и стадия перестанет упираться в неё. Иначе доведите работу в /dspec build.`,
          }
        }

        if (command === 'fix') {
          const note = rest.trim()
          if (note === '') return { kind: 'error', text: 'Опишите замечание обычным текстом: /dspec <что изменить>' }

          const state = await readSessionState(workspace, config, session.id)
          if (state.spec === undefined) return { kind: 'error', text: 'Нет активной спеки. /dspec switch <id>' }
          const specDir = specDirOf(workspace, config.specsDir, state.spec)
          if (!existsSync(specDir)) return { kind: 'error', text: `Каталог спеки не найден: ${state.spec}` }

          const stage = stageFor(specDir, state)
          // После кода и приёмки правка переоткрывает спеку; до гейта стадия не откатывается.
          const reopen = new Set(['approved', 'implemented', 'verified', 'completed'])
          const nextStage = reopen.has(stage) ? 'reopened' : stage

          // Отчёт относится к прошлому объёму: помечаем его устаревшим, но не
          // удаляем — verify перезапишет файл, а стадия опирается на свежий.
          const staleReportAt = stage === 'verified' || stage === 'completed' ? new Date().toISOString() : ''

          const crId = nextCrId(state)
          const cr = [
            ...(Array.isArray(state.cr) ? state.cr : []),
            { id: crId, text: note, at: new Date().toISOString() },
          ]
          const nextState = {
            ...state,
            stage: nextStage,
            cr,
            ...(staleReportAt === '' ? {} : { reportStaleAt: staleReportAt }),
          }
          // После переоткрытия старое одобрение недействительно: впереди снова Г1.
          if (nextStage === 'reopened') delete nextState.approvalHash
          await writeSessionState(workspace, config, session.id, session.name, nextState)

          const message = await buildFixMessage({
            specDir: relativeSpecPath(workspace, specDir),
            specsDir: config.specsDir,
            crId,
            note,
            projectPath: projectFileRel(workspace, config),
          })
          const sent = await deliver(invocation, message)
          const stageText = nextStage === 'reopened'
            ? 'стадия reopened: после правки снова понадобится одобрение'
            : `стадия ${nextStage} сохранена`
          return {
            kind: 'success',
            text: sent
              ? `${crId} принят (${state.spec}, ${stageText}). Промпт этапа fix отправлен модели.`
              : `${crId} записан (${state.spec}, ${stageText}). Отправьте модели вручную: «выполняй этап fix».`,
          }
        }

        if (command === 'project') {
          const localConfig = await readConfig(workspace, config.configFile, config)
          const budget = projectBudget(localConfig)
          const state = projectState(workspace, config.specsDir, localConfig)
          const sub = rest.trim().toLowerCase()

          if (sub === '' || sub === 'show') {
            const lines = [projectDetails(state, budget)]
            if (state.exists) {
              let text = ''
              try {
                text = readFileSync(path.resolve(workspace, projectFileRel(workspace, localConfig)), 'utf8')
              } catch {
                text = ''
              }
              const missing = missingProjectPaths(text, workspace)
              if (missing.unknown) lines.push('Проверка путей: каталог не читается — пропущена.')
              else if (missing.missing.length > 0) lines.push(`Пути, которых нет: ${missing.missing.join(', ')}.`)
              else lines.push(`Проверено путей: ${missing.checked}, все существуют.`)
              const problems = checkProjectText(text, budget)
              if (problems.length > 0) lines.push('', 'Замечания:', ...problems.map((problem) => `- ${problem}`))
            }
            lines.push('', 'Обновить: /dspec project refresh.')
            return { kind: 'success', text: lines.join('\n') }
          }

          if (sub === 'refresh') {
            const template = await readPrompt('project.md')
            const prompt = template
              .replaceAll('{{SPECS_DIR}}', config.specsDir)
              .replaceAll('{{PROJECT_FILE}}', projectFileRel(workspace, localConfig))
              .replaceAll('{{TARGET_LINES}}', String(budget.targetLines))
              .replaceAll('{{TARGET_BYTES}}', String(budget.targetBytes))
              .replaceAll('{{MAX_LINES}}', String(budget.maxLines))
              .replaceAll('{{MAX_BYTES}}', String(budget.maxBytes))
            const sent = await deliver(invocation, prompt)
            return {
              kind: 'success',
              text: sent
                ? `Обновляю ${projectFileRel(workspace, localConfig)} (бюджет ${budget.targetLines} строк / ${budget.targetBytes} Б). Модель пересоберёт файл.`
                : 'Модель недоступна: промпт обновления PROJECT.md не отправлен.',
            }
          }

          return {
            kind: 'error',
            text: [
              'Неизвестная подкоманда project.',
              '  /dspec project — состояние PROJECT.md',
              '  /dspec project refresh — пересобрать PROJECT.md',
            ].join('\n'),
          }
        }

        if (command === 'settings') {
          const current = await readConfig(workspace, config.configFile, config)
          const parsed = parseSettingsArg(rest)

          // Неизвестное слово — меню подкоманд, а не общий отказ.
          if (parsed.error !== undefined) {
            return { kind: 'error', text: [parsed.error, '', settingsMenu()].join('\n') }
          }

          const saveSettings = async (patch) => {
            // Для вложенных ключей (orchestrator.*) не затираем соседние поля.
            let full = patch
            if (patch.orchestrator !== undefined) {
              full = { ...patch, orchestrator: { ...(current.orchestrator ?? {}), ...patch.orchestrator } }
            }
            await writeConfig(workspace, config.configFile, full)
            // writeConfig отдаёт только файл: для таблицы нужны дефолты.
            return readConfig(workspace, config.configFile, config)
          }

          if (parsed.mode === 'set') {
            const before = String(settingsValue(current, parsed.key))
            const next = await saveSettings(parsed.patch)
            return {
              kind: 'success',
              text: `${parsed.key}: ${before} → ${parsed.value}\n\n${settingsTable(next)}`,
            }
          }

          const table = settingsTable(current)
          // `show` — только таблица; пустой аргумент — таблица и вопрос.
          if (parsed.mode === 'show' && rest.trim() !== '') return { kind: 'success', text: table }
          const gate = parsed.mode === 'edit' ? 'edit' : await settingsGate(invocation)
          // Диалог недоступен — таблица и подсказка, команда не падает.
          if (gate === undefined) return { kind: 'success', text: `${table}\n\n${settingsHint()}` }
          if (gate === 'show') return { kind: 'success', text: table }

          const changed = await settingsWizard(invocation, current)
          if (changed === undefined) return { kind: 'success', text: `Изменения отменены.\n\n${table}\n\n${settingsHint()}` }
          if (changed.error !== undefined) return { kind: 'error', text: `${changed.error}\n\n${table}` }

          const next = await saveSettings(changed.patch)
          return {
            kind: 'success',
            text: `${changed.key}: ${changed.before} → ${changed.after}\n\n${settingsTable(next)}`,
          }
        }

        return { kind: 'error', text: `Неизвестная команда: ${command}` }
      } catch (error) {
        return { kind: 'error', text: `/dspec: ${error instanceof Error ? error.message : String(error)}` }
      }
    },
  })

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
   * Статус спеки для панели: только чтение, без диалогов и записи.
   * Кеша между вызовами нет: состояние сессии и каталог спек читаются заново
   * на каждый запрос, поэтому после переключения снимок сразу новый.
   */
  const panelPayload = async (workspace, sessionId) => {
    const agent = agentForSession(sessionId)
    const sessionName = sessionTitleOf(agent)
    const lastCommand = lastCommandOf(agent)
    const root = path.resolve(workspace, config.specsDir)
    const specs = await listSpecs(root)
    const specEntries = []
    for (const spec of specs) {
      const dir = path.join(root, spec.dir)
      const status = await specStatusAt(dir)
      const done = status === COMPLETED_STATUS
      specEntries.push({
        id: spec.id,
        topic: await specTopic(dir, spec.slug),
        stage: done ? 'completed' : stageFor(dir, {}),
        status,
        done,
      })
    }
    const panelSpecs = orderSpecs(specEntries)
    const state = sessionId === ''
      ? await readState(workspace, config.stateFile)
      : await readSessionState(workspace, config, sessionId)
    const active = specs.find((spec) => spec.dir === state.spec)

    // Панель не должна мешать работе: любая беда — это поле warnings, а не отказ.
    if (active === undefined) {
      return {
        ...statusPayload({
          spec: '',
          stage: 'draft',
          status: UNKNOWN_STATUS,
          next: '/dspec new <тема>',
          sessionName,
          lastCommand,
          warnings: ['нет активной спеки'],
        }),
        specs: panelSpecs,
      }
    }

    const specDir = path.join(root, active.dir)
    const stage = stageFor(specDir, state)
    const next = nextFor(specDir, stage)
    const localConfig = await readConfig(workspace, config.configFile, config)
    const reportRel = path.relative(workspace, path.join(specDir, 'verification-report.md')).split(path.sep).join('/')
    const warnings = []
    if (await approvalIsStale(specDir, state)) {
      warnings.push('одобрение устарело: артефакты менялись после approved — нужен /dspec build')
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
        status: await specStatusAt(specDir),
        next: stepCommand(next.step),
        checks: stage === 'draft' && !machineChecks(specDir).ok ? 'спека не заполнена' : '',
        progress: progressOf(specDir) ?? {},
        gates: {
          gate1: state.approvedAt === undefined ? 'pending' : 'approved',
          gate1At: state.approvedAt === undefined ? '' : String(state.approvedAt).slice(0, 10),
          gate2: reportIsFresh(specDir, state) ? 'ready' : 'pending',
        },
        project: projectLine,
        sessionName,
        lastCommand,
        report: reportIsFresh(specDir, state) ? reportRel : '',
        warnings,
      }),
      specs: panelSpecs,
    }
  }

  // Панель в web-клиенте читает этот маршрут; без webServer (CLI/TUI) он просто не нужен.
  ctx.inject(['webServer'], (scope) => {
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
        if ((req.method ?? 'GET') !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'method-not-allowed' })
          return
        }
        try {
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
  })
}
