/**
 * dspec — спек-машина для DeepSeek Harness.
 *
 * M1: команда /dspec умеет:
 *   - `/dspec <тема>`  — создать каталог спеки и запустить этап spec;
 *   - `/dspec`         — показать статус и выполнить следующий шаг по стадии;
 *   - `/dspec spec`    — только функциональная спека (буква S);
 *   - `/dspec plan`    — техрешение и разбиение на слайсы (буква P);
 *   - `/dspec execute` — только реализация (буква E);
 *   - `/dspec approve` — открыть гейт (Г1 на sliced, Г2 на verified);
 *   - `/dspec switch`  — переключить активную спеку.
 *
 * M2: механические проверки артефактов на гейтах, сброс одобрения при правке
 * трёх файлов, `/dspec fix <замечание>` с нумерацией CR, строка прогресса.
 *
 * M3: этапы implement и verify:
 *   - `/dspec check`     — проверка критериев и отчёт (буква C);
 *   - `/dspec build`     — реализация и проверка одним ходом (E+C);
 *   - `/dspec` на стадиях approved/implemented запускает их автоматически.
 * Стадию после этапов определяют файлы (deriveStage): `[x]` в tasks.md →
 * implemented, verification-report.md → verified. Плагин код не пишет:
 * делегирование и правки выполняет модель по промптам prompts/implement.md
 * и prompts/verify.md.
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
  matchSpec,
  readConfig,
  readState,
  writeState,
} from './state.js'
import { contextSectionText, checksFor, machineChecks, nextStep, stageWithReport } from './router.js'
import { progress } from './checks.js'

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

/**
 * Бэкроним названия: пять букв — пять шагов цикла.
 * Definition-first SPEC: спека как инженерный артефакт, а не заметка в чате.
 */
export const BACKRONYM = {
  D: { letter: 'D', word: 'Define', command: 'define', text: 'определить задачу и рамку' },
  S: { letter: 'S', word: 'Spec', command: 'spec', text: 'написать функциональную спеку' },
  P: { letter: 'P', word: 'Plan', command: 'plan', text: 'техрешение, разбиение на слайсы, план работ' },
  E: { letter: 'E', word: 'Execute', command: 'execute', text: 'реализация по слайсам субагентами' },
  C: { letter: 'C', word: 'Check', command: 'check', text: 'проверить AC и собрать отчёт с доказательствами' },
}

/** Строка «D — Define · S — Spec …» для статуса и настроек. */
export function backronymText() {
  return Object.values(BACKRONYM)
    .map((item) => `${item.letter} — ${item.word} (/${'dspec'} ${item.command})`)
    .join(' · ')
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
  // Буквы бэкронима D-S-P-E-C: define → spec → plan → execute → check.
  // Старые имена (new/build/tech/tasks/implement/verify) остаются алиасами.
  const known = new Set([
    'define',
    'spec',
    'plan',
    'execute',
    'check',
    'approve',
    'accept',
    'status',
    'switch',
    'fix',
    'settings',
    'new',
    'build',
    'tech',
    'tasks',
    'implement',
    'verify',
  ])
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

/**
 * Текст артефакта для отпечатка.
 *
 * В tasks.md галочки `[ ]`/`[x]` — это прогресс реализации, а не правка объёма:
 * implement обязан отмечать задачи, не сбрасывая только что пройденный Г1.
 * Поэтому состояние чекбоксов в отпечаток не входит; добавление/переименование
 * задач и любая правка спеки/техспеки отпечаток меняют.
 */
function hashableText(file, text) {
  if (file !== 'tasks.md') return text
  return text.replace(/^(\s*[-*]\s*)\[[xX]\]/gm, '$1[ ]')
}

/** Отпечаток одобренных артефактов: любая содержательная правка сбрасывает гейт. */
export async function artifactsHash(specDir) {
  const hash = createHash('sha256')
  for (const file of ['functional-spec.md', 'technical-considerations.md', 'tasks.md']) {
    try {
      hash.update(`${file}:`)
      hash.update(hashableText(file, await readFile(path.join(specDir, file), 'utf8')))
    } catch {
      hash.update(`${file}:missing`)
    }
  }
  return hash.digest('hex').slice(0, 16)
}

/**
 * Одобрение устарело: стадия approved, но отпечаток трёх артефактов изменился.
 * @returns {Promise<boolean>}
 */
export async function approvalIsStale(specDir, state) {
  if (state?.stage !== 'approved') return false
  // Нет сохранённого отпечатка — одобрению не на что опираться, считаем устаревшим.
  return (await artifactsHash(specDir)) !== state.approvalHash
}

/**
 * Сбросить устаревшее одобрение: вернуть стадию sliced и убрать approvalHash.
 * @returns {Promise<boolean>} true, если одобрение действительно было устаревшим.
 */
export async function invalidateStaleApproval({ workspace, stateFile, specDir, state }) {
  if (!(await approvalIsStale(specDir, state))) return false
  const next = { ...state, stage: 'sliced' }
  delete next.approvalHash
  await writeState(workspace, stateFile, next)
  return true
}

/** Номер следующего CR: по числу записей state.cr + 1. */
export function nextCrId(state) {
  const count = Array.isArray(state?.cr) ? state.cr.length : 0
  return `CR-${String(count + 1).padStart(3, '0')}`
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
 * У implement шаблона нет: он не создаёт артефакт, а закрывает задачи в tasks.md.
 */
export const STAGE_ASSETS = {
  plan: { prompt: 'plan.md', template: 'plan.md' },
  spec: { prompt: 'spec.md', template: 'functional-spec.md' },
  tech: { prompt: 'tech.md', template: 'technical-considerations.md' },
  tasks: { prompt: 'tasks.md', template: 'tasks.md' },
  implement: { prompt: 'implement.md' },
  verify: { prompt: 'verify.md', template: 'verification-report.md' },
  build: { prompt: 'build.md' },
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
 * Этапы без шаблона (implement) получают template = '' — {{TEMPLATE}}
 * вычищается, а не остаётся в промпте.
 */
export async function buildStageMessage({ stage, specDir, topic, specsDir, batching = 'slice', reviewMinSlices = 5 }) {
  const assets = STAGE_ASSETS[stage]
  if (assets === undefined) throw new Error(`этап ${stage} ещё не реализован`)
  const [kernel, prompt, template] = await Promise.all([
    readPrompt('_kernel.md'),
    readPrompt(assets.prompt),
    assets.template === undefined ? Promise.resolve('') : readTemplate(assets.template),
  ])
  // Стадия plan пишет четыре артефакта; шаблоны описаны в самом промпте,
  // чтобы не тащить лишние килобайты в контекст.
  const extraTemplates = { spec: '', tech: '', tasks: '' }
  const { id, slug } = specNameParts(specDir)
  const body = prompt
    .replaceAll('{{SPEC_DIR}}', specDir)
    .replaceAll('{{TOPIC}}', topic)
    .replaceAll('{{TEMPLATE}}', template)
    .replaceAll('{{TEMPLATE_SPEC}}', extraTemplates.spec)
    .replaceAll('{{TEMPLATE_TECH}}', extraTemplates.tech)
    .replaceAll('{{TEMPLATE_TASKS}}', extraTemplates.tasks)
    .replaceAll('{{SPECS_DIR}}', specsDir)
    .replaceAll('{{ID}}', id)
    .replaceAll('{{SLUG}}', slug)
    .replaceAll('{{BATCHING}}', batching)
    .replaceAll('{{REVIEW_MIN_SLICES}}', String(reviewMinSlices))
    .replaceAll('{{DATE}}', new Date().toISOString().slice(0, 10))
  return `${kernel}\n\n---\n\n${body}\n\n---\nАргументы: ${topic}`
}

/** Частный случай buildStageMessage для этапа spec (совместимость с M0). */
export async function buildSpecMessage({ specDir, topic, specsDir }) {
  return buildStageMessage({ stage: 'spec', specDir, topic, specsDir })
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
   */
  const stageFor = async (specDir, state) => {
    const stage = await deriveStage(specDir, state ?? {})
    return stageWithReport(stage, existsSync(path.join(specDir, 'verification-report.md')))
  }

  /** Собрать снимок состояния: спеки, активная спека, стадии. */
  const inspectStatus = async (workspace) => {
    const root = path.resolve(workspace, config.specsDir)
    const specs = await listSpecs(root)
    const state = await readState(workspace, config.stateFile)
    const localConfig = await readConfig(workspace, config.configFile, config)
    const stages = new Map()
    for (const spec of specs) {
      stages.set(spec.dir, await stageFor(path.join(root, spec.dir), state.spec === spec.dir ? state : {}))
    }
    const active = specs.find((spec) => spec.dir === state.spec)
    return {
      root,
      specs,
      state,
      localConfig,
      stages,
      active,
      stage: active === undefined ? undefined : stages.get(active.dir),
      specDir: active === undefined ? undefined : path.join(root, active.dir),
    }
  }

  /** Путь спеки для промпта и сообщений: всегда относительно workspace, через `/`. */
  const relativeSpecPath = (workspace, specDir) => path.relative(workspace, specDir).split(path.sep).join('/')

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

  /** Число незакрытых задач в tasks.md; undefined, если файла нет или он пуст. */
  const openTasksCount = (specDir) => {
    const file = path.join(specDir, 'tasks.md')
    if (!existsSync(file)) return undefined
    try {
      const info = progress(readFileSync(file, 'utf8'))
      return info.tasksTotal - info.tasksDone
    } catch {
      return undefined
    }
  }

  /** Что пользователь может сделать на текущей стадии. */
  const actionsFor = (stage) => {
    const common = [
      '/dspec — статус',
      '/dspec define <тема|ссылка> — новая спека (D+S+P)',
      '/dspec switch <id> — другая спека',
      '/dspec <текст> — уточнить/исправить эту спеку',
      '/dspec settings [k=v] — настройки',
    ]
    const byStage = {
      draft: ['/dspec — продолжить подготовку спеки и плана', '/dspec <текст> — уточнить'],
      planned: ['/dspec — завершить план работ', '/dspec plan — только техрешение и слайсы'],
      sliced: ['/dspec build — реализация (E) и проверка (C) одним ходом'],
      approved: ['/dspec execute — только реализация', '/dspec build — реализация и проверка'],
      implemented: ['/dspec check — проверка AC и отчёт'],
      verified: ['/dspec accept — принять результат и закрыть'],
      completed: ['/dspec <замечание> — переоткрыть и поправить'],
      reopened: ['/dspec build — продолжить после правки'],
    }
    return [...(byStage[stage] ?? []), ...common]
  }

  /** Явная команда этапа для подсказки в статусе (буквы бэкронима). */
  const stepCommand = (step) => ({
    spec: '/dspec spec',
    tech: '/dspec plan',
    tasks: '/dspec plan',
    implement: '/dspec execute',
    verify: '/dspec check',
    gate1: '/dspec approve',
    gate2: '/dspec accept',
  }[step] ?? '/dspec')

  /** Текст статуса по снимку состояния. */
  const statusText = (info) => {
    if (info.specs.length === 0) {
      return `Спек нет. Создать: /dspec define <тема или ссылка на ТЗ>\n${backronymText()}`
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
      lines.push(`Дальше: ${next.text}`)
      lines.push(`Настройки: evidence=${info.localConfig.evidence} review=${info.localConfig.review}`)
    }
    lines.push('', 'Что можно сейчас:')
    lines.push(...actionsFor(info.stage).map((action) => `  · ${action}`))
    return lines.join('\n')
  }

  /** Текст гейта: показывает, что проверять и чем одобрять. */
  const gateText = (step, dir) => step === 'gate1'
    ? [
      `Гейт Г1 (${dir}): проверьте functional-spec.md, technical-considerations.md и tasks.md.`,
      'Если объём верный — /dspec approve. Без ответа стадия не меняется, код не пишется.',
    ].join('\n')
    : [
      `Гейт Г2 (${dir}): проверьте verification-report.md, матрицу сверки и доказательства.`,
      'Если результат принимается — /dspec accept. Без ответа стадия не меняется.',
    ].join('\n')

  /** Отправить модели промпт внутреннего шага. */
  const runStage = async (invocation, { workspace, stage, specDir, specsDir }) => {
    const topic = await specTopic(specDir, path.basename(specDir))
    const localConfig = await readConfig(workspace, config.configFile, config)
    const message = await buildStageMessage({
      stage,
      specDir: relativeSpecPath(workspace, specDir),
      topic,
      specsDir,
      batching: localConfig.batching,
      reviewMinSlices: localConfig.reviewMinSlices,
    })
    return deliver(invocation, message)
  }

  /** `/dspec` без аргумента: статус + следующий шаг по стадии. */
  const continueStatus = async (invocation, workspace) => {
    let info = await inspectStatus(workspace)

    if (info.active !== undefined) {
      // Одобрение привязано к отпечатку трёх файлов: правка сбрасывает гейт.
      const reset = await invalidateStaleApproval({
        workspace,
        stateFile: config.stateFile,
        specDir: info.specDir,
        state: info.state,
      })
      if (reset) {
        info = await inspectStatus(workspace)
        return {
          kind: 'success',
          text: `${statusText(info)}\n\nодобрение устарело: артефакты изменились, одобрите заново`,
        }
      }

      // После /dspec fix идём как обычно: стадию снова определяют файлы.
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
      if (info.stage === 'verified' && info.state.stage === 'approved') {
        const nextState = { ...info.state, stage: 'verified' }
        delete nextState.approvalHash
        await writeState(workspace, config.stateFile, nextState)
        info = await inspectStatus(workspace)
      }
    }

    const text = statusText(info)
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
    description: 'Definition-first SPEC: define → spec → plan → execute → check',
    input: { hint: 'define <тема|ссылка> | <текст> | spec | plan | build | execute | check | accept | status | switch <id> | settings' },
    async handler(invocation) {
      const workspace = workspaceOf(invocation)
      let { command, rest } = parseArgs(invocation.rawInput)
      try {
        if (command === 'status') return await continueStatus(invocation, workspace)

        // /dspec define <тема|ссылка> — создать спеку и сразу план работ.
        const createSpecCmd = async (topic) => {
          const template = await readTemplate('functional-spec.md')
          const created = await createSpec(workspace, config.specsDir, topic, template)
          const createdPath = relativeSpecPath(workspace, created.specDir)
          await writeState(workspace, config.stateFile, {
            spec: created.dir,
            stage: 'draft',
            createdAt: new Date().toISOString(),
          })
          const localConfig = await readConfig(workspace, config.configFile, config)
          const message = await buildStageMessage({
            stage: 'plan',
            specDir: createdPath,
            topic,
            specsDir: config.specsDir,
            batching: localConfig.batching,
            reviewMinSlices: localConfig.reviewMinSlices,
          })
          const sent = await deliver(invocation, message)
          return {
            kind: 'success',
            text: sent
              ? `Создано: ${createdPath}. Модель готовит спеку и план работ (plan.md).`
              : `Создано: ${createdPath}. Напишите «выполняй этап plan», чтобы продолжить.`,
          }
        }

        // Буква D (и её алиас new): каталог + спека + техрешение + задачи + план за один ход.
        if (command === 'new' || command === 'define') return await createSpecCmd(rest)

        // Свободный текст: уточнение текущей спеки; если её нет — создание новой.
        if (command === 'topic') {
          if (rest === '') {
            return { kind: 'error', text: 'Пустая тема. Создание: /dspec define <тема/ссылка>. Уточнение: /dspec <текст> (при активной спеке).' }
          }
          const state = await readState(workspace, config.stateFile)
          const specDir = state.spec ? path.resolve(workspace, config.specsDir, state.spec) : undefined
          if (state.spec && specDir !== undefined && existsSync(specDir)) {
            command = 'fix' // активная спека есть — это замечание/уточнение
          } else {
            return await createSpecCmd(rest)
          }
        }

        // Гранулярные шаги букв S и P (и старые алиасы tech/tasks).
        const STAGE_CHAINS = {
          spec: ['spec'],
          plan: ['tech', 'tasks'],
          tech: ['tech'],
          tasks: ['tasks'],
        }
        if (STAGE_CHAINS[command] !== undefined) {
          const info = await inspectStatus(workspace)
          if (info.active === undefined) {
            return {
              kind: 'error',
              text: 'Нет активной спеки. Создайте: /dspec define <тема> или выберите: /dspec switch <id>',
            }
          }
          if (command !== 'spec') {
            if (!existsSync(path.join(info.specDir, 'functional-spec.md'))) {
              return {
                kind: 'error',
                text: `Сначала должна появиться functional-spec.md (${info.active.dir}). Текущая стадия: ${info.stage}. Запустить спеку: /dspec spec.`,
              }
            }
            const checks = machineChecks(info.specDir)
            if (!checks.ok) {
              return {
                kind: 'error',
                text: [
                  `Спека не заполнена, шаг ${command} не запускаю:`,
                  ...checks.problems.map((problem) => `- ${problem}`),
                  'Заполните functional-spec.md (/dspec spec) или поправьте спеку свободным текстом.',
                ].join('\n'),
              }
            }
          }
          let sent = false
          for (const stage of STAGE_CHAINS[command]) {
            sent = await runStage(invocation, {
              workspace,
              stage,
              specDir: info.specDir,
              specsDir: config.specsDir,
            })
          }
          return {
            kind: 'success',
            text: sent
              ? `Шаг ${command} отправлен модели (${info.active.dir}, стадия ${info.stage}).`
              : `Промпт шага ${command} не отправлен: отправьте вручную «выполняй этап ${command}».`,
          }
        }

        // Буквы E и E+C: execute — только реализация; build — реализация + проверка.
        if (command === 'build' || command === 'execute') {
          const state = await readState(workspace, config.stateFile)
          if (state.spec === undefined) {
            return { kind: 'error', text: 'Нет активной спеки. Создайте: /dspec define <тема/ссылка>' }
          }
          const specDir = path.resolve(workspace, config.specsDir, state.spec)
          // Правка артефактов после одобрения отменяет его: сначала снова проверка.
          const reset = await invalidateStaleApproval({ workspace, stateFile: config.stateFile, specDir, state })
          if (reset) {
            return { kind: 'error', text: `Запуск отменён (${state.spec}): план изменился после одобрения — /dspec build (или /dspec execute) заново.` }
          }
          const stage = await stageFor(specDir, state)
          if (stage === 'approved') {
            // Уже одобрено и не менялось — запускаем сразу.
          } else if (stage === 'sliced' || stage === 'draft' || stage === 'planned') {
            const checks = await checksFor(specDir)
            const problems = [
              ...checks.spec.problems.map((problem) => `functional-spec.md: ${problem}`),
              ...checks.tasks.problems.map((problem) => `tasks.md: ${problem}`),
            ]
            if (!checks.spec.ok || !checks.tasks.ok) {
              return {
                kind: 'error',
                text: [
                  `Запуск не начат (${state.spec}): план не прошёл проверки:`,
                  ...problems.map((problem) => `- ${problem}`),
                  'Поправьте план или уточните спеку текстом, затем /dspec build (или /dspec execute).',
                ].join('\n'),
              }
            }
            const hash = await artifactsHash(specDir)
            await writeState(workspace, config.stateFile, {
              ...state,
              stage: 'approved',
              approvedAt: new Date().toISOString(),
              approvalHash: hash,
            })
          } else {
            const hints = {
              implemented: 'реализация уже отмечена — /dspec check',
              verified: 'результат проверен — /dspec accept или уточните текстом',
              completed: 'спека закрыта — уточнение текстом откроет её заново',
              reopened: 'спека переоткрыта после правки — /dspec build',
            }
            return { kind: 'error', text: `Запуск сейчас неуместен (стадия ${stage}). ${hints[stage] ?? '/dspec — статус'}` }
          }
          const implStage = command === 'execute' ? 'implement' : 'build'
          const sent = await runStage(invocation, { workspace, stage: implStage, specDir, specsDir: config.specsDir })
          return {
            kind: 'success',
            text: sent
              ? command === 'execute'
                ? `Запущено (${state.spec}): реализация по слайсам. Проверка — /dspec check.`
                : `Запущено (${state.spec}): реализация субагентами и сразу проверка. Отчёт — по завершении.`
              : `Промпт ${implStage} не отправлен: напишите «выполняй этап ${implStage}».`,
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

        if (command === 'approve') {
          const state = await readState(workspace, config.stateFile)
          if (state.spec === undefined) return { kind: 'error', text: 'Нет активной спеки. /dspec switch <id>' }
          const specDir = path.resolve(workspace, config.specsDir, state.spec)

          // Правка артефактов после одобрения отменяет его: сначала снова Г1.
          const stale = await invalidateStaleApproval({
            workspace,
            stateFile: config.stateFile,
            specDir,
            state,
          })
          if (stale) {
            return {
              kind: 'error',
              text: 'одобрение устарело: артефакты изменились, одобрите заново',
            }
          }

          const stage = await stageFor(specDir, state)
          if (stage === 'sliced') {
            const checks = await checksFor(specDir)
            const problems = [
              ...checks.spec.problems.map((problem) => `functional-spec.md: ${problem}`),
              ...checks.tasks.problems.map((problem) => `tasks.md: ${problem}`),
            ]
            if (!checks.spec.ok || !checks.tasks.ok) {
              return {
                kind: 'error',
                text: [
                  `Гейт Г1 не открыт (${state.spec}): механические проверки нашли проблемы:`,
                  ...problems.map((problem) => `- ${problem}`),
                  'Исправьте артефакты и повторите /dspec approve (или уточните спеку свободным текстом).',
                ].join('\n'),
              }
            }
            const hash = await artifactsHash(specDir)
            await writeState(workspace, config.stateFile, {
              ...state,
              stage: 'approved',
              approvedAt: new Date().toISOString(),
              approvalHash: hash,
            })
            return { kind: 'success', text: `Гейт Г1 открыт (${state.spec}): объём одобрен. Дальше: /dspec execute — реализация (или /dspec build — реализация и проверка).` }
          }
          return {
            kind: 'error',
            text: `/dspec approve открывает только Г1 (сейчас стадия ${stage}). Принять готовый результат — /dspec accept.`,
          }
        }

        if (command === 'accept') {
          const state = await readState(workspace, config.stateFile)
          if (state.spec === undefined) return { kind: 'error', text: 'Нет активной спеки. /dspec switch <id>' }
          const specDir = path.resolve(workspace, config.specsDir, state.spec)
          const stage = await stageFor(specDir, state)
          if (stage === 'verified') {
            const checks = await checksFor(specDir)
            if (!checks.report.ok) {
              return {
                kind: 'error',
                text: [
                  `Гейт Г2 не открыт (${state.spec}): отчёт не прошёл проверки:`,
                  ...checks.report.problems.map((problem) => `- ${problem}`),
                  'Исправьте verification-report.md и повторите /dspec accept.',
                ].join('\n'),
              }
            }
            await writeState(workspace, config.stateFile, {
              ...state,
              stage: 'completed',
              acceptedAt: new Date().toISOString(),
            })
            return { kind: 'success', text: `Гейт Г2 открыт (${state.spec}). Спека закрыта.` }
          }
          return {
            kind: 'error',
            text: `/dspec accept принимает результат только на стадии verified (сейчас ${stage}). Одобрить объём — /dspec approve.`,
          }
        }

        if (command === 'implement') {
          const info = await inspectStatus(workspace)
          if (info.active === undefined) {
            return { kind: 'error', text: 'Нет активной спеки. Создайте: /dspec <тема> или выберите: /dspec switch <id>' }
          }
          // Правка артефактов после одобрения отменяет Г1: код без нового approve не пишется.
          const reset = await invalidateStaleApproval({
            workspace,
            stateFile: config.stateFile,
            specDir: info.specDir,
            state: info.state,
          })
          if (reset) {
            return {
              kind: 'error',
              text: `Этап implement не запущен (${info.active.dir}): одобрение устарело — артефакты изменились. Одобрите заново: /dspec approve.`,
            }
          }
          const openTasks = openTasksCount(info.specDir) ?? 0
          const resume = info.stage === 'implemented' && openTasks > 0
          if (info.stage !== 'approved' && !resume) {
            const hints = {
              draft: 'сначала завершите спеку: /dspec',
              planned: 'сначала разбейте работу на слайсы: /dspec',
              sliced: 'сначала пройдите гейт Г1: /dspec approve',
              implemented: 'реализация уже отмечена [x]; дальше проверка: /dspec check',
              verified: 'спека уже проверена; для правок — /dspec fix <замечание>',
              completed: 'спека закрыта; для правок — /dspec fix <замечание>',
              reopened: 'спека переоткрыта: завершите правку, затем /dspec и /dspec approve',
            }
            return {
              kind: 'error',
              text: `Этап implement запускается только на стадии approved (сейчас ${info.stage}). ${hints[info.stage] ?? 'Выполните /dspec, чтобы перейти к нужной стадии'}.`,
            }
          }
          // Реализация — фоновым субагентом: чат остаётся свободным.
          let backgroundError = ''
          if (config.background !== false && typeof ctx.subagents?.startActivation === 'function') {
            try {
              const topic = await specTopic(info.specDir, info.active.dir)
              const message = await buildStageMessage({
                stage: 'implement',
                specDir: relativeSpecPath(workspace, info.specDir),
                topic,
                specsDir: config.specsDir,
              })
              const activation = await ctx.subagents.startActivation({
                provider: 'spawn',
                label: `dspec implement ${info.active.dir}`,
                prompt: message,
                parent: invocation.agent,
                delivery: 'parent',
              })
              return {
                kind: 'success',
                text: `Реализация запущена в фоне (агент ${activation.name ?? ''}). Отчёт придёт по завершении; ход — /dspec.`,
              }
            } catch (error) {
              // служба субагентов недоступна или активация не удалась — фолбэк ниже,
              // но причину показываем, чтобы починить фон.
              backgroundError = error?.message ?? String(error)
            }
          }

          const sent = await runStage(invocation, {
            workspace,
            stage: 'implement',
            specDir: info.specDir,
            specsDir: config.specsDir,
          })
          const stageText = resume ? 'implemented (возобновление)' : 'approved'
          const note = backgroundError === '' ? '' : `\n\n⚠ Фон не сработал (${backgroundError}) — реализация идёт в текущем ходу.`
          return {
            kind: 'success',
            text: sent
              ? `Этап implement отправлен модели (${info.active.dir}, стадия ${stageText}). Плагин код не пишет: реализацию выполняет модель через delegate.${note}`
              : `Промпт этапа implement не отправлен: отправьте вручную «выполняй этап implement».`,
          }
        }

        if (command === 'check' || command === 'verify') {
          const info = await inspectStatus(workspace)
          if (info.active === undefined) {
            return { kind: 'error', text: 'Нет активной спеки. Создайте: /dspec <тема> или выберите: /dspec switch <id>' }
          }
          if (info.stage !== 'implemented') {
            const hints = {
              draft: 'сначала завершите спеку: /dspec',
              planned: 'сначала разбейте работу на слайсы: /dspec',
              sliced: 'сначала пройдите гейт Г1: /dspec approve',
              approved: 'сначала выполните реализацию: /dspec execute (или /dspec build)',
              verified: 'отчёт уже создан; повторная проверка — /dspec fix <замечание>, затем /dspec',
              completed: 'спека закрыта; для правок — /dspec fix <замечание>',
              reopened: 'спека переоткрыта: завершите правку, затем /dspec и /dspec approve',
            }
            return {
              kind: 'error',
              text: `Этап verify запускается только на стадии implemented (сейчас ${info.stage}). ${hints[info.stage] ?? 'Выполните /dspec, чтобы перейти к нужной стадии'}.`,
            }
          }
          const sent = await runStage(invocation, {
            workspace,
            stage: 'verify',
            specDir: info.specDir,
            specsDir: config.specsDir,
          })
          return {
            kind: 'success',
            text: sent
              ? `Этап verify отправлен модели (${info.active.dir}, стадия implemented). Отчёт: verification-report.md.`
              : `Промпт этапа verify не отправлен: отправьте вручную «выполняй этап verify».`,
          }
        }

        if (command === 'fix') {
          const note = rest.trim()
          if (note === '') return { kind: 'error', text: 'Укажите замечание: /dspec fix <что изменить>' }

          const state = await readState(workspace, config.stateFile)
          if (state.spec === undefined) return { kind: 'error', text: 'Нет активной спеки. /dspec switch <id>' }
          const specDir = path.resolve(workspace, config.specsDir, state.spec)
          if (!existsSync(specDir)) return { kind: 'error', text: `Каталог спеки не найден: ${state.spec}` }

          const stage = await stageFor(specDir, state)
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

        if (['reconcile', 'review'].includes(command)) {
          return {
            kind: 'success',
            text: `/${command} выполняется внутри этапа verify (см. prompts/verify.md); отдельной команды нет.`,
          }
        }

        return { kind: 'error', text: `Неизвестная команда: ${command}` }
      } catch (error) {
        return { kind: 'error', text: `/dspec: ${error instanceof Error ? error.message : String(error)}` }
      }
    },
  })
}
