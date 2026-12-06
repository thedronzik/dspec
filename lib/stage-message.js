/**
 * Промпты и шаблоны этапов: чтение файлов пакета (с оверрайдом из
 * `.dspec/prompts` в workspace) и сборка сообщений для модели.
 * Тексты не меняются: они сверяются тестами по маркерам и бюджету.
 */

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { nextStep } from './router.js'
import { projectFileRel } from './project.js'
import { ROLE_IDS, pickRoles, rolesLine, shouldDiscuss } from './opinions.js'

export const PLUGIN_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

async function readTemplate(file) {
  return readFile(path.join(PLUGIN_DIR, 'templates', file), 'utf8')
}

/** Шаблон артефакта из пакета: `functional-spec.md` читается при создании спеки. */
export { readTemplate }

/** Тема спеки из functional-spec.md; фолбэк — имя каталога. */

/** Пакетный промпт `prompts/<file>`; оверрайд workspace сюда не смотрит. */
export async function readPrompt(file) {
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
 * В `draft` шаг называет причину, по которой стадия черновик: незаполненная
 * спека, открытый вопрос к пользователю или провал прочих проверок (FR-003).
 *
 * @param {string} stage — стадия из deriveStage.
 * @param {boolean} specFilled — прошла ли functional-spec.md механические проверки.
 * @param {boolean} [hasQuestions] — есть ли открытые маркеры `[NEEDS CLARIFICATION: …]`.
 * @returns {{ step: string, text: string }}
 */
export function nextStepFor(stage, specFilled = true, hasQuestions = false) {
  if (stage === 'draft' && hasQuestions === true) {
    return { step: 'spec', text: 'ответить на открытые вопросы и снять маркеры [NEEDS CLARIFICATION: …]' }
  }
  if (stage === 'draft' && !specFilled) {
    return { step: 'spec', text: 'заполнить функциональную спеку (этап spec)' }
  }
  if (stage === 'draft') {
    return { step: 'spec', text: 'дописать артефакты так, чтобы проверки прошли: build на draft работы не начинает' }
  }
  return nextStep(stage)
}

/** Части spec-пути вида `001-slug`: нужны для подстановок в шаблон отчёта. */
function specNameParts(specDir) {
  const match = /^(\d+)-(.+)$/.exec(path.basename(String(specDir ?? '')))
  return { id: match?.[1] ?? '', slug: match?.[2] ?? '' }
}

/**
 * Блок мнений специалистов: `prompts/opinions.md` с перечнем ролей.
 * Читается только когда `shouldDiscuss` решил, что режим нужен: при `off`
 * (и на `build`/`verify`) файл не открывается вовсе (AC-012).
 */
async function opinionsBlock(roles) {
  const text = await readPrompt('opinions.md')
  return text.replaceAll('{{ROLES}}', rolesLine(pickRoles(roles, ROLE_IDS)))
}

/**
 * Собрать сообщение этапа: ядро правил + текст этапа + подстановки.
 * Этапы без шаблона (build) получают template = '' — {{TEMPLATE}}
 * вычищается, а не остаётся в промпте.
 *
 * `specText` — текст functional-spec.md, `opinions` — действующий режим
 * обсуждения (`effectiveOpinions`), `roles` — настройка ролей. Блок мнений
 * добавляется только по `shouldDiscuss` и самым последним.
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
  specText = '',
  opinions = 'off',
  roles = 'auto',
}) {
  const assets = STAGE_ASSETS[stage]
  if (assets === undefined) throw new Error(`этап ${stage} ещё не реализован`)
  const discuss = shouldDiscuss({ stage, specText, opinions })
  const [kernel, prompt, template, opinionsText] = await Promise.all([
    readPrompt('_kernel.md'),
    readStagePrompt(workspace, assets.prompt),
    assets.template === undefined ? Promise.resolve('') : readTemplate(assets.template),
    // Директиву читаем только при включённом режиме: при off файл не трогаем.
    discuss ? opinionsBlock(roles) : Promise.resolve(''),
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
  // Директива мнений идёт самым последним блоком — после ядра, этапного промпта
  // и цитаты: стабильный префикс сообщения не меняется (AC-014, §7 техспеки).
  const opinionsPart = opinionsText === '' ? '' : `\n\n---\n\n${opinionsText}`
  return `${kernel}\n\n---\n\n${body}\n\n---\nАргументы: ${topic}${specQuote === '' ? '' : `\n\n${specQuote}`}${opinionsPart}`.replaceAll('{{PROJECT_FILE}}', projectFileValue)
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
