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
import { readFile, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  createSpec,
  deriveStage,
  listSpecs,
  markSpecCompleted,
  matchSpec,
  readConfig,
  readState,
  writeState,
} from './state.js'
import { buildStep, contextSectionText, checksFor, machineChecks, nextStep, stageWithReport } from './router.js'
import { parseTaskLink, taskLinkSlug } from './links.js'
import { parseSlices, progress, reportStatuses } from './checks.js'

export const name = 'dspec'
export { stageWithReport } from './router.js'
export const inject = ['commands', 'systemPrompt', 'subagents']

const PLUGIN_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

export const DEFAULTS = {
  specsDir: 'context/spec',
  stateFile: '.dspec/state.json',
  configFile: '.dspec/config.json',
  evidence: 'required',
  review: 'advisory',
  reviewMinSlices: 5,
  slicesPerRun: 0,
  // 'slice' — один субагент на слайс (по умолчанию); 'all' — все слайсы одним.
  batching: 'slice',
  regressionSlice: false,
  // Рекомендация модели оркестратора: проверяется в контекстной секции.
  orchestrator: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' },
  // Реализация — фоновым субагентом. Сейчас НЕ работает: сервис субагентов
  // не виден плагину на уровне профиля (ctx.subagents undefined), поэтому фон
  // молча отключается и идёт foreground. Держим false до починки инъекции.
  background: false,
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
  const known = new Set(['new', 'build', 'accept', 'status', 'switch', 'settings', 'quick'])
  if (known.has(head.toLowerCase())) return { command: head.toLowerCase(), rest: tail.join(' ') }
  // Свободный текст — не «новая спека», а тема/замечание: роутер решит,
  // создать новую или уточнить текущую, по наличию активной спеки.
  return { command: 'topic', rest: text }
}

/** Допустимые настройки /dspec settings: ключ → правило значения. */
const SETTINGS_KEYS = {
  review: ['off', 'advisory', 'blocking'],
  evidence: ['required', 'off'],
  slicesPerRun: 'int0',
  regressionSlice: ['true', 'false'],
  'orchestrator.reasoningEffort': ['high', 'low', 'off'],
  batching: ['slice', 'all'],
  reviewMinSlices: 'int0',
}

/**
 * Разобрать аргумент /dspec settings: пусто → показ, key=value → валидация.
 * Чистая функция: возвращает { mode:'show' } | { mode:'set', key, value, patch } | { error }.
 */
export function parseSettingsArg(text) {
  const input = String(text ?? '').trim()
  if (input === '') return { mode: 'show' }
  const idx = input.indexOf('=')
  if (idx === -1) return { error: 'формат: key=value (например review=blocking)' }
  const key = input.slice(0, idx).trim()
  const raw = input.slice(idx + 1).trim()
  const value = raw.toLowerCase()
  if (!(key in SETTINGS_KEYS)) {
    return { error: `неизвестный ключ: ${key}. Допустимые: ${Object.keys(SETTINGS_KEYS).join(', ')}` }
  }
  const rule = SETTINGS_KEYS[key]
  if (Array.isArray(rule)) {
    if (!rule.includes(value)) return { error: `значение ${key} должно быть одно из: ${rule.join(', ')}` }
  } else {
    const number = Number(raw)
    if (!Number.isInteger(number)) return { error: `${key} должно быть целым числом` }
    if (rule === 'int0' && number < 0) return { error: `${key} должно быть >= 0` }
    if (rule === 'int1' && number < 1) return { error: `${key} должно быть >= 1` }
  }

  const patch = {}
  if (key === 'slicesPerRun') patch.slicesPerRun = Number(raw)
  else if (key === 'regressionSlice') patch.regressionSlice = value === 'true'
  else if (key === 'orchestrator.reasoningEffort') patch.orchestrator = { reasoningEffort: value }
  else if (key === 'reviewMinSlices') patch.reviewMinSlices = Number(raw)
  else patch[key] = value
  return { mode: 'set', key, value, patch }
}

/** Текст настроек для /dspec settings. */
export function settingsText(config) {
  const orchestrator = config?.orchestrator ?? {}
  return [
    'Настройки dspec:',
    `  evidence: ${config.evidence}`,
    `  review: ${config.review}`,
    `  reviewMinSlices: ${config.reviewMinSlices}`,
    `  batching: ${config.batching}`,
    `  slicesPerRun: ${config.slicesPerRun}`,
    `  regressionSlice: ${config.regressionSlice}`,
    '',
    'Модели (рекомендации; сам выбор модели — в селекторе UI):',
    `  оркестратор: ${orchestrator.provider ?? '?'}/${orchestrator.model ?? '?'} effort=${orchestrator.reasoningEffort ?? '?'}`,
    '  исполнители: deepseek-flash / off (ревью/тесты — low)',
    '',
    'Изменение: /dspec settings review=blocking · orchestrator.reasoningEffort=high',
  ].join('\n')
}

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
 * и удалить отчёт — он описывает прошлый объём.
 * @returns {Promise<boolean>} true, если одобрение действительно было устаревшим.
 */
export async function invalidateStaleApproval({ workspace, stateFile, specDir, state }) {
  if (!(await approvalIsStale(specDir, state))) return false
  const next = { ...state, stage: 'sliced' }
  delete next.approvalHash
  delete next.acceptedAt
  await rm(path.join(specDir, 'verification-report.md'), { force: true })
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
  quick = false,
  batching = 'slice',
  reviewMinSlices = 5,
  slicesPerRun = 0,
  regressionSlice = false,
  review = 'advisory',
  crs = [],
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
  return `${kernel}\n\n---\n\n${body}\n\n---\nАргументы: ${topic}`
}

/**
 * Сообщение этапа fix: ядро правил + prompts/fix.md с подстановками.
 * Шаблон артефакта не нужен — правка идёт по замечанию.
 */
export async function buildFixMessage({ specDir, specsDir, crId, note }) {
  const [kernel, prompt] = await Promise.all([readPrompt('_kernel.md'), readPrompt('fix.md')])
  const body = prompt
    .replaceAll('{{SPEC_DIR}}', specDir)
    .replaceAll('{{SPECS_DIR}}', specsDir)
    .replaceAll('{{CR_ID}}', crId)
    .replaceAll('{{NOTE}}', note)
  return `${kernel}\n\n---\n\n${body}\n\n---\nАргументы: ${crId} — ${note}`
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
        stateFile: config.stateFile,
        model: context?.modelSelection,
        recommended: config.orchestrator,
      })
    },
  })

  /**
   * Стадия с приоритетом готового отчёта (обёртка над чистой stageWithReport).
   * Синхронная: deriveStage читает файлы без ожидания.
   */
  const stageFor = (specDir, state) =>
    stageWithReport(deriveStage(specDir, state ?? {}), existsSync(path.join(specDir, 'verification-report.md')))

  /** Собрать снимок состояния: спеки, активная спека, стадии. */
  const inspectStatus = async (workspace) => {
    const root = path.resolve(workspace, config.specsDir)
    const specs = await listSpecs(root)
    const state = await readState(workspace, config.stateFile)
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
      hasProject: existsSync(path.join(root, 'PROJECT.md')),
      stage: active === undefined ? undefined : stages.get(active.dir),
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

  /** Подпись стадии: на draft видно, заполнена ли спека. */
  const stageLabel = (specDir, stage) => {
    if (stage !== 'draft') return stage
    return machineChecks(specDir).ok ? 'draft (спека заполнена)' : 'draft (осталось: spec)'
  }

  /** Следующий шаг с поправкой на незаполненный шаблон спеки. */
  const nextFor = (specDir, stage) => nextStepFor(stage, machineChecks(specDir).ok)

  /** Строка прогресса по tasks.md: слайсы, задачи и текущая задача. */
  const progressLine = (specDir) => {
    const file = path.join(specDir, 'tasks.md')
    if (!existsSync(file)) return undefined
    let info
    try {
      info = progress(readFileSync(file, 'utf8'))
    } catch {
      return undefined
    }
    if (info.slicesTotal === 0 && info.tasksTotal === 0) return undefined
    const current = info.currentTask === null ? '' : ` · сейчас ${info.currentTask}`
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
      lines.push(`Проект: PROJECT.md ${info.hasProject ? 'есть' : 'нет — создастся на plan'}`)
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

  /** Отправить модели промпт внутреннего шага. */
  const runStage = async (invocation, { workspace, stage, specDir, specsDir }) => {
    const topic = await specTopic(specDir, path.basename(specDir))
    const localConfig = await readConfig(workspace, config.configFile, config)
    const state = await readState(workspace, config.stateFile)
    const message = await buildStageMessage({
      stage,
      specDir: relativeSpecPath(workspace, specDir),
      topic,
      specsDir,
      workspace,
      quick: state.mode === 'quick' || quickOf(specDir),
      // Маленькая фича дешевле одним субагентом, чем контекстом на каждый слайс.
      batching: pickBatching(localConfig.batching, sliceCountOf(specDir)),
      reviewMinSlices: localConfig.reviewMinSlices,
      slicesPerRun: localConfig.slicesPerRun,
      regressionSlice: localConfig.regressionSlice,
      review: localConfig.review,
      crs: Array.isArray(state.cr) ? state.cr : [],
    })
    return deliver(invocation, message)
  }

  /** `/dspec` без аргумента: статус + следующий шаг по стадии. */
  const continueStatus = async (invocation, workspace) => {
    let info = await inspectStatus(workspace)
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
        await writeState(workspace, config.stateFile, { ...info.state, stage: base })
        info = await inspectStatus(workspace)
      }

      // Готовый отчёт сильнее ветки approved в deriveStage: фиксируем verified
      // в состоянии, чтобы контекстная секция и следующие команды видели одно и то же.
      // Отпечаток не удаляем: build должен заметить ручную правку артефактов.
      if (info.stage === 'verified' && info.state.stage === 'approved') {
        await writeState(workspace, config.stateFile, { ...info.state, stage: 'verified' })
        info = await inspectStatus(workspace)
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

  ctx.commands.register({
    name: 'dspec',
    description: 'Спека: new → build → accept (проверки артефактов, гейты, доказательства)',
    input: { hint: 'new <тема|ТЗ> | <текст> | build | accept | status | switch <id> | settings' },
    async handler(invocation) {
      const workspace = workspaceOf(invocation)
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
              const state = await readState(workspace, config.stateFile)
              await writeState(workspace, config.stateFile, { ...state, spec: existing.dir })
              return {
                kind: 'success',
                text: `Спека по этой задаче уже есть: ${existing.dir}. Сделал активной — /dspec покажет следующий шаг.`,
              }
            }
          }
          const created = await createSpec(workspace, config.specsDir, topic, template, taskLinkSlug(link))
          const createdPath = relativeSpecPath(workspace, created.specDir)
          await writeState(workspace, config.stateFile, {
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
          const state = await readState(workspace, config.stateFile)
          const specDir = state.spec === undefined ? undefined : specDirOf(workspace, config.specsDir, state.spec)
          if (specDir !== undefined && existsSync(specDir)) {
            command = 'fix' // активная спека есть — это замечание/уточнение
          } else {
            return await createSpecCmd(rest)
          }
        }

        // Единственная команда запуска работ: идемпотентна и продолжает с текущей стадии.
        if (command === 'build') {
          const state = await readState(workspace, config.stateFile)
          if (state.spec === undefined) {
            return { kind: 'error', text: 'Нет активной спеки. Создайте: /dspec new <тема/ссылка>' }
          }
          const specDir = specDirOf(workspace, config.specsDir, state.spec)
          // Правка артефактов после одобрения отменяет его: сначала снова проверка.
          const reset = await invalidateStaleApproval({ workspace, stateFile: config.stateFile, specDir, state })
          const current = reset ? await readState(workspace, config.stateFile) : state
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
              return {
                kind: 'error',
                text: [
                  `Запуск не начат (${state.spec}): артефакты не прошли проверки:`,
                  ...problems.map((problem) => `- ${problem}`),
                  'Поправьте артефакты текстом и повторите /dspec build.',
                ].join('\n'),
              }
            }
            const hash = await artifactsHash(specDir)
            await writeState(workspace, config.stateFile, {
              ...current,
              stage: 'approved',
              approvedAt: new Date().toISOString(),
              approvalHash: hash,
            })
          }

          if (step.action === 'verify') {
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
          const state = await readState(workspace, config.stateFile)
          await writeState(workspace, config.stateFile, { ...state, spec: spec.dir })
          return { kind: 'success', text: `Активная спека: ${spec.dir}. Дальше: /dspec` }
        }

        if (command === 'accept') {
          const state = await readState(workspace, config.stateFile)
          if (state.spec === undefined) return { kind: 'error', text: 'Нет активной спеки. /dspec switch <id>' }
          const specDir = specDirOf(workspace, config.specsDir, state.spec)
          const stage = stageFor(specDir, state)
          if (stage === 'verified') {
            const localConfig = await readConfig(workspace, config.configFile, config)
            const checks = await checksFor(specDir, { requireEvidence: localConfig.evidence !== 'off' })
            const problems = [...checks.report.problems, ...checks.coverage.problems]
            if (problems.length > 0) {
              return {
                kind: 'error',
                text: [
                  `Гейт Г2 не открыт (${state.spec}): отчёт не прошёл проверки:`,
                  ...problems.map((problem) => `- ${problem}`),
                  'Таблица AC-статусов в verification-report.md должна иметь колонки:',
                  '  | FR | AC | Проверка | Доказательство | Статус |',
                  'После правки отчёта снова /dspec accept; переделывать работу не нужно.',
                ].join('\n'),
              }
            }
            // Отчёт с FAIL/NOT TESTED закрывает спеку только явным подтверждением.
            const statuses = reportStatuses(readFileSync(path.join(specDir, 'verification-report.md'), 'utf8'))
            const open = [
              ...statuses.fail.map((ac) => `${ac}: FAIL`),
              ...statuses.notTested.map((ac) => `${ac}: NOT TESTED`),
            ]
            const forced = /\b(force|с замечаниями)\b/i.test(rest)
            if (open.length > 0 && !forced) {
              return {
                kind: 'error',
                text: [
                  `Гейт Г2 не открыт (${state.spec}): в отчёте есть незакрытые AC:`,
                  ...open.map((line) => `- ${line}`),
                  'Доведите их до PASS или подтвердите приёмку с замечаниями: /dspec accept force',
                ].join('\n'),
              }
            }
            // Приёмка оставляет след в артефакте: Status: Completed в самой спеке.
            await markSpecCompleted(specDir)
            await writeState(workspace, config.stateFile, {
              ...state,
              stage: 'completed',
              acceptedAt: new Date().toISOString(),
            })
            return { kind: 'success', text: `Гейт Г2 открыт (${state.spec}). Спека закрыта.` }
          }
          return {
            kind: 'error',
            text: `/dspec accept принимает результат только на стадии verified (сейчас ${stage}). Довести работу до проверки — /dspec build.`,
          }
        }

        if (command === 'fix') {
          const note = rest.trim()
          if (note === '') return { kind: 'error', text: 'Опишите замечание обычным текстом: /dspec <что изменить>' }

          const state = await readState(workspace, config.stateFile)
          if (state.spec === undefined) return { kind: 'error', text: 'Нет активной спеки. /dspec switch <id>' }
          const specDir = specDirOf(workspace, config.specsDir, state.spec)
          if (!existsSync(specDir)) return { kind: 'error', text: `Каталог спеки не найден: ${state.spec}` }

          const stage = stageFor(specDir, state)
          // После кода и приёмки правка переоткрывает спеку; до гейта стадия не откатывается.
          const reopen = new Set(['approved', 'implemented', 'verified', 'completed'])
          const nextStage = reopen.has(stage) ? 'reopened' : stage

          // Устаревший отчёт относится к прошлому объёму: verify создаст его заново.
          if (stage === 'verified' || stage === 'completed') {
            await rm(path.join(specDir, 'verification-report.md'), { force: true })
          }

          const crId = nextCrId(state)
          const cr = [
            ...(Array.isArray(state.cr) ? state.cr : []),
            { id: crId, text: note, at: new Date().toISOString() },
          ]
          const nextState = { ...state, stage: nextStage, cr }
          // После переоткрытия старое одобрение недействительно: впереди снова Г1.
          if (nextStage === 'reopened') delete nextState.approvalHash
          await writeState(workspace, config.stateFile, nextState)

          const message = await buildFixMessage({
            specDir: relativeSpecPath(workspace, specDir),
            specsDir: config.specsDir,
            crId,
            note,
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

        if (command === 'settings') {
          const current = await readConfig(workspace, config.configFile, config)
          const parsed = parseSettingsArg(rest)
          if (parsed.mode === 'show') return { kind: 'success', text: settingsText(current) }
          if (parsed.error !== undefined) return { kind: 'error', text: parsed.error }
          // Для вложенных ключей (orchestrator.*) не затираем соседние поля.
          let patch = parsed.patch
          if (patch.orchestrator !== undefined) {
            patch = { ...patch, orchestrator: { ...(current.orchestrator ?? {}), ...patch.orchestrator } }
          }
          const next = await writeConfig(workspace, config.configFile, patch)
          return {
            kind: 'success',
            text: `${parsed.key}=${parsed.value} сохранено в .dspec/config.json.\n\n${settingsText(next)}`,
          }
        }

        return { kind: 'error', text: `Неизвестная команда: ${command}` }
      } catch (error) {
        return { kind: 'error', text: `/dspec: ${error instanceof Error ? error.message : String(error)}` }
      }
    },
  })
}
