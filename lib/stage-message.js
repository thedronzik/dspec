/**
 * Промпты и шаблоны этапов: чтение файлов пакета (с оверрайдом из
 * `.dspec/prompts` в workspace) и сборка сообщений для модели.
 * Тексты не меняются: они сверяются тестами по маркерам, бюджету и порядку
 * блоков. Переменные части (тема, аргументы, дата, модули) — только в хвосте:
 * стабильный префикс сообщения не зависит от дня и остаётся в кеше провайдера.
 */

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { nextStep } from './router.js'
import { progressLine } from './progress-line.js'
import { projectFileRel } from './project.js'
import { ROLE_IDS, pickRoles, rolesLine, shouldDiscuss } from './opinions.js'
import { requestSignals, requestSignalsBlock } from './request-analysis.js'
import { projectCreateBlock } from './project-block.js'

export const PLUGIN_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

/**
 * Чтение файла пакета. Таблица мутабельная: тесты подменяют `read` и
 * доказывают, что выключенный модуль не читается с диска (AC-001, спека 022).
 */
export const promptIO = {
  read: (file) => readFile(file, 'utf8'),
}

/** Шаблон артефакта из пакета: `functional-spec.md` читается при создании спеки. */
export async function readTemplate(file) {
  return promptIO.read(path.join(PLUGIN_DIR, 'templates', file))
}

/** Пакетный промпт `prompts/<file>`; оверрайд workspace сюда не смотрит. */
export async function readPrompt(file) {
  return promptIO.read(path.join(PLUGIN_DIR, 'prompts', file))
}

/** Промпт этапа: сначала оверрайд в workspace, иначе пакетный. */
async function readStagePrompt(workspace, file) {
  if (typeof workspace === 'string' && workspace !== '') {
    try {
      return await promptIO.read(path.join(workspace, '.dspec', 'prompts', file))
    } catch {
      // оверрайда нет — берём пакетный промпт
    }
  }
  return readPrompt(file)
}

/**
 * Промпт и (необязательный) шаблон артефакта для каждого внутреннего шага.
 * plan пишет четыре артефакта сам (их структура описана в промпте),
 * build — реализация и проверка одним ходом, verify — отдельная проверка
 * после прерванного хода.
 */
export const MESSAGE_ASSETS = {
  plan: { prompt: 'plan.md' },
  build: { prompt: 'build.md' },
  verify: { prompt: 'verify.md', template: 'verification-report.md' },
  // Не стадия жизненного цикла, а read-only действие `/dspec opinion`:
  // перечитать спеку и дать мнение, не меняя артефакты.
  opinion: { prompt: 'opinion.md' },
}

// Прежнее имя: реестр сообщений, а не стадий жизненного цикла. Пять стадий
// живут в state.js (STAGES), и `opinion` в них не входит.
export const STAGE_ASSETS = MESSAGE_ASSETS

/**
 * Реестр подключаемых модулей: единственное место, где описаны модули и их
 * условия. Новый модуль — запись здесь, а не правка сборки.
 *
 * Поля записи:
 *   name     — короткое имя модуля (для тестов и ошибок);
 *   file     — файл в prompts/ (через оверрайд `.dspec/prompts` не ищется);
 *   position — место в сообщении: `tail` — после стабильного префикса;
 *   enabled  — чистая функция `(ctx) => boolean`; `false` — файл не читается;
 *   render   — необязательная подстановка в тексте модуля поверх переменных хвоста.
 */
export const MODULE_REGISTRY = [
  {
    // Сырой запрос пользователя: подключается только там, где он есть и где
    // его нужно разобрать (plan). Для короткой темы файла нет — и модуля нет.
    name: 'request',
    file: 'request.md',
    position: 'tail',
    enabled: ({ stage, requestFile }) => stage === 'plan' && typeof requestFile === 'string' && requestFile !== '',
  },
  {
    name: 'opinions',
    file: 'opinions.md',
    position: 'tail',
    // Режим обсуждения решает `shouldDiscuss`: при off и на build/verify — false.
    enabled: ({ stage, specText, opinions }) => shouldDiscuss({ stage, specText, opinions }),
    render: (text, { roles }) => text.replaceAll('{{ROLES}}', rolesLine(pickRoles(roles, ROLE_IDS))),
  },
]

/**
 * Подставить заготовки `{{ИМЯ}}` значениями из `values`. Общая функция для
 * стабильной части (только постоянные значения) и переменного хвоста.
 */
export function substitute(text, values) {
  let out = text
  for (const [name, value] of Object.entries(values)) out = out.replaceAll(`{{${name}}}`, String(value))
  return out
}

/**
 * Тексты включённых модулей по реестру: только условие, без чтения файла.
 * Выключенный модуль не читается с диска вовсе (AC-001).
 */
function activeModules(registry, context) {
  const active = []
  for (const entry of Array.isArray(registry) ? registry : []) {
    if (entry?.position !== 'tail') continue
    try {
      if (entry.enabled(context) === true) active.push(entry)
    } catch {
      // условие упало — модуль не подключается, сообщение собирается без него
    }
  }
  return active
}

/**
 * Следующий шаг по стадии с поправкой на незаполненный шаблон спеки.
 * Чистая функция: нужна и роутеру команды, и тестам без DSH.
 *
 * В `draft` шаг называет причину, по которой стадия черновик: незаполненная
 * спека, открытый вопрос к пользователю или провал прочих проверок (FR-003).
 * Неполный план — это недостающая техспека или `tasks.md` (FR-001 спеки 023):
 * у не-quick спеки без них следующий шаг — добрать план, а не `/dspec build`.
 * Порядок прежний: вопросы и незаполненная спека объясняются раньше плана.
 *
 * @param {string} stage — стадия из deriveStage.
 * @param {boolean} specFilled — прошла ли functional-spec.md механические проверки.
 * @param {boolean} [hasQuestions] — есть ли открытые маркеры `[NEEDS CLARIFICATION: …]`.
 * @param {string[]} [missingPlan] — имена отсутствующих артефактов плана;
 *   пусто (по умолчанию) — прежний текст без перечисления.
 * @param {string} [step] — внутренний шаг (`nextStepFor(...).step`); необязательный,
 *   чтобы подсказка выше могла назвать команду стадии (`stepCommand`).
 * @returns {{ step: string, text: string }}
 */
export function nextStepFor(stage, specFilled = true, hasQuestions = false, missingPlan = [], step = 'spec') {
  if (stage === 'draft' && hasQuestions === true) {
    return { step: 'spec', text: 'ответить на открытые вопросы и снять маркеры [NEEDS CLARIFICATION: …]' }
  }
  if (stage === 'draft' && !specFilled) {
    return { step: 'spec', text: 'заполнить функциональную спеку (этап spec)' }
  }
  // Пустой список — причины плана нет: шаг всё равно говорит, что делать,
  // и называет рычаг стадии draft — `/dspec plan` (FR-003 спеки 024), а не
  // `/dspec new`: он создаёт новую спеку, а не дописывает эту.
  const missing = Array.isArray(missingPlan) ? missingPlan.filter((file) => typeof file === 'string' && file !== '') : []
  if (stage === 'draft' && missing.length > 0) {
    return {
      step,
      text: `добрать план: нет ${missing.join(', ')} — /dspec plan, build на draft работы не начинает`,
    }
  }
  if (stage === 'draft') {
    return { step, text: 'дописать артефакты так, чтобы проверки прошли: /dspec plan, build на draft работы не начинает' }
  }
  return nextStep(stage)
}

/** Части spec-пути вида `001-slug`: нужны для подстановок в шаблон отчёта. */
function specNameParts(specDir) {
  const match = /^(\d+)-(.+)$/.exec(path.basename(String(specDir ?? '')))
  return { id: match?.[1] ?? '', slug: match?.[2] ?? '' }
}

/** Заготовки, значение которых меняется от запуска к запуску: тема и день. */
const VARIABLE_MARKERS = ['{{TOPIC}}', '{{DATE}}']

/**
 * Разбиение тела этапного промпта (этап + подставленный шаблон) на стабильные
 * и переменные строки.
 *
 * Строки с `{{TOPIC}}` или `{{DATE}}` — это шапка этапа («Тема: **{{TOPIC}}**.»),
 * шапка бланка отчёта (`# Verification Report: {{TOPIC}}` с подписью даты) и
 * пример формата артефакта. Они уезжают в переменную часть: иначе разный день
 * и тема меняют начало сообщения (AC-009). Строка вырезается целиком, а не
 * режет тело: остальной промпт и шаблон остаются в префиксе байт в байт, а
 * тема не оказывается внутри промпта (AC-008).
 *
 * @param {string[]} lines — строки тела.
 * @returns {{ stable: string[], variable: string[] }} строки в исходном порядке.
 */
export function splitVariables(lines) {
  const stable = []
  const variable = []
  for (const line of lines) {
    const isVariable = VARIABLE_MARKERS.some((marker) => line.includes(marker))
    ;(isVariable ? variable : stable).push(line)
  }
  return { stable, variable }
}

/** Ядро, этапный промпт и шаблон пакета: исходные тексты префикса. */
async function readStableStage(stage, workspace) {
  const assets = STAGE_ASSETS[stage]
  if (assets === undefined) throw new Error(`этап ${stage} ещё не реализован`)
  const [kernel, prompt, template] = await Promise.all([
    readPrompt('_kernel.md'),
    readStagePrompt(workspace, assets.prompt),
    assets.template === undefined ? Promise.resolve('') : readTemplate(assets.template),
  ])
  // Шаблон встаёт на место {{TEMPLATE}}: его шапка — те же переменные строки.
  return { kernel, body: prompt.replaceAll('{{TEMPLATE}}', template) }
}

/**
 * Значения для стабильной части сообщения: тема, дата и режим вычищаются —
 * их место в переменном хвосте, а не в префиксе (FR-003, AC-009).
 */
function stableValues(values) {
  return { ...values, TOPIC: '', DATE: '', QUICK: '' }
}

/**
 * Значения для переменного хвоста: тема и дата на своих местах; `{{QUICK}}`
 * в шаблоне вычищается (текст режима уже стоит первым в хвосте).
 */
function tailValues(values) {
  return { ...stableValues(values), ...values }
}

/**
 * Блок «Чего не хватает» сообщения `plan` (FR-002 спеки 024): отсутствующие
 * файлы плана и первые проблемы проверок. Стоит после формулировки задачи и до
 * переменного хвоста — содержание меняется от запуска к запуску и не должно
 * ломать стабильный префикс (кеш провайдера). Нет причин — нет и блока: у
 * полной спеки сообщение прежнее байт в байт.
 *
 * @param {object} [gaps] — результат `specGaps` (`lib/router.js`).
 * @returns {string}
 */
function gapsBlock(gaps) {
  const missing = Array.isArray(gaps?.missing) ? gaps.missing.filter((file) => typeof file === 'string' && file !== '') : []
  const problems = Array.isArray(gaps?.problems) ? gaps.problems.filter((text) => typeof text === 'string' && text !== '') : []
  if (missing.length === 0 && problems.length === 0) return ''
  return [
    '## Чего не хватает',
    ...missing.map((file) => `- ${file} — нет файла`),
    ...problems.map((problem) => `- проверки: ${problem}`),
  ].join('\n')
}

/**
 * Собрать сообщение этапа: стабильный префикс + переменный хвост.
 *
 * Порядок (FR-003): ядро, этапный промпт (с шаблоном), затем хвост —
 * «Аргументы: тема», цитата этапа, дата, в конце — модули из реестра.
 * Тема и дата подставляются в хвост, а не в тело этапного промпта: разный
 * день не меняет префикс (AC-008, AC-009).
 *
 * `specText` — текст functional-spec.md, `opinions` — действующий режим
 * обсуждения (`effectiveOpinions`), `roles` — настройка ролей, `gaps` — чего
 * не хватает в спеке (`specGaps`): блок ставится только у этапа plan.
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
  maxSubagents = 2,
  regressionSlice = false,
  review = 'advisory',
  crs = [],
  specQuote = '',
  specText = '',
  opinions = 'off',
  roles = 'auto',
  gaps = undefined,
  // Относительный путь к request.md: есть только у спеки из длинного запроса.
  requestFile = '',
  // Готовый разбор маркеров (для тестов): без него request.md читается с диска.
  requestMarkers = undefined,
  // Замечание команды `/dspec plan`: добавляется к строке «Аргументы» в хвосте,
  // то есть после стабильного префикса и блока «Чего не хватает» (спека 024).
  note = '',
  moduleRegistry = MODULE_REGISTRY,
}) {
  let stageText
  try {
    stageText = await readStableStage(stage, workspace)
  } catch (error) {
    // Конвенция плагина: сообщить, а не бросить — этап получит причину блокировки.
    return `Не прочитать промпт этапа ${stage}: ${error instanceof Error ? error.message : String(error)}`
  }
  // Стабильный префикс: ядро + этапный промпт + шаблон без переменных строк.
  // Тема и дата сюда не попадают — они уходят в переменную часть (FR-003, AC-008).
  const { stable, variable } = splitVariables(stageText.body.split('\n'))
  const bodyHead = stable.join('\n')
  // Переменные строки тела в исходном порядке: шапка темы, бланк отчёта.
  const bodyTail = variable.join('\n')
  const projectFile = projectPath !== '' ? projectPath : (workspace ? projectFileRel(workspace, { specsDir }) : 'PROJECT.md')
  // Инструкция «создай PROJECT.md» нужна только когда файла нет. В проекте с
  // готовым PROJECT.md это сотни символов на каждом plan — и без потери смысла.
  const projectExists = typeof workspace === 'string' && workspace !== '' && existsSync(path.resolve(workspace, projectFile))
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
  // Всё переменное — в хвосте: тема, дата, аргументы, пути и модули.
  const values = {
    SPEC_DIR: specDir,
    SPECS_DIR: specsDir,
    ID: id,
    SLUG: slug,
    BATCHING: batching,
    REVIEW_MIN_SLICES: String(reviewMinSlices),
    SLICES_STOP: stopRule,
    MAX_SUBAGENTS: String(maxSubagents),
    REGRESSION_SLICE: regression,
    REVIEW: String(review),
    CR_CONTEXT: crContext,
    QUICK: quickBlock,
    PROJECT_FILE: projectFile,
    PROJECT_CREATE: projectExists ? '' : projectCreateBlock(projectFile),
    REQUEST_FILE: requestFile,
    TOPIC: topic,
    DATE: new Date().toISOString().slice(0, 10),
  }
  // Префикс байт в байт между запусками: подставляются постоянные для этапа
  // значения, тема и дата вычищаются.
  const prefix = substitute(`${stageText.kernel}\n\n---\n\n${bodyHead}`, stableValues(values))
  // Читаются только включённые модули: условие проверено до чтения (AC-001).
  const context = { stage, specText, opinions, roles, specDir, specsDir, requestFile }
  const enabled = activeModules(moduleRegistry, context)
  const texts = await Promise.all(enabled.map((entry) => readPrompt(entry.file)))
  const modules = texts.map((text, index) => {
    const value = substitute(text, values)
    const { render } = enabled[index]
    return typeof render === 'function' ? render(value, context) : value
  })
  // Модули — самым последним блоком, после ядра, этапного промпта и цитаты.
  const modulesTail = modules.map((text) => `\n\n---\n\n${text}`).join('')
  // Переменная часть: строки тела с темой и датой (`bodyTail`), «Аргументы»
  // (тема), цитата этапа, дата, модули. В quick-режиме блок режима встаёт
  // первым — на месте `{{QUICK}}` из шапки этапа. Строки тела получают все
  // значения хвоста: в них тот же контракт заготовок, что и у этапа.
  // Блок «Чего не хватает» — только у этапа plan и только когда есть причины:
  // он переменный, поэтому идёт после стабильного тела, перед «Аргументами».
  const gapsPart = stage === 'plan' ? gapsBlock(gaps) : ''
  const gapsText = gapsPart === '' ? '' : `\n\n${gapsPart}`
  // Явные маркеры перекрытия из request.md: список R-* превращает кросс-анализ
  // из «модель сама заметит» в проверяемый пункт, который обязан попасть в
  // Change Log (см. checks.js и request-analysis.js).
  let markers = requestMarkers
  if (markers === undefined && stage === 'plan' && requestFile !== '' && typeof workspace === 'string' && workspace !== '') {
    const text = await readFile(path.resolve(workspace, requestFile), 'utf8').catch(() => '')
    markers = requestSignals(text)
  }
  const signalsPart = stage === 'plan' && markers !== undefined ? requestSignalsBlock(markers) : ''
  const signalsText = signalsPart === '' ? '' : `\n\n${signalsPart}`
  const rest = bodyTail === '' ? '' : `\n\n${substitute(bodyTail, values)}`
  const quickPart = quickBlock === '' ? '' : `${quickBlock}\n\n`
  // Готовая строка прогресса: модель вставляет её в `## Итог`, а не считает
  // по файлам на глаз (производный вид, как `N/Total` в AWOS).
  const statusLine = await progressLine({ workspace, specDir, specText, quick })
  const statusPart = statusLine === '' ? '' : `\nПрогресс: ${statusLine}`
  const tail = `\n\n---\nАргументы: ${topic}${note === '' ? '' : ` (замечание к плану: ${note})`}${specQuote === '' ? '' : `\n\n${specQuote}`}\nДата: ${values.DATE}${statusPart}${modulesTail}`
  // Одна подстановка на всё сообщение: в хвосте заготовок не остаётся, а
  // служебная заготовка ядра (`{{…}}` в правиле 16) остаётся текстом.
  return substitute(`${prefix}${quickPart}${rest}${gapsText}${signalsText}${tail}`, tailValues(values))
}

// Тема спеки вынесена: реэкспорт сохраняет прежние импорты из stage-message.
export { specTopic } from './spec-topic.js'
