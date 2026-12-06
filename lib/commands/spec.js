/**
 * Команды работы со спекой: `/dspec new`, `/dspec quick`, свободный текст
 * (уточнение или новая спека), `/dspec switch` и `/dspec accept` (гейт Г2).
 * Общий запуск этапа (build/verify) живёт здесь же: им пользуется только
 * команда workflow.
 *
 * Тексты ответов перенесены дословно: их сверяют существующие тесты и примеры.
 */

import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { appendFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import {
  createSpec,
  deriveStage,
  listSpecs,
  markSpecCompleted,
  matchSpec,
  migrateSpecState,
  readConfig,
  readSessionState,
  readSpecState,
  reportIsFresh,
  specFiles,
  stateForSpec,
  writeSessionState,
} from '../state.js'
import { checksFor, specGaps } from '../router.js'
import { progress, reportStatuses } from '../checks.js'
import { parseTaskLink, taskLinkSlug } from '../links.js'
import { projectFileRel, projectReport, projectState } from '../project.js'
import { acceptanceNote, gateChoice, gateQuestions, manualTestsPrompt } from '../repair.js'
import { formatSpecQuote, gatesFor } from '../status-ui.js'
import { deliver } from '../deliver.js'
import { buildFixMessage, buildStageMessage, readTemplate, specTopic } from '../stage-message.js'
import { effectiveOpinions } from '../opinions.js'
import { approvalIsStale, completedMismatchWarning, missingAcceptArtifacts, nextCrId, pickBatching } from '../approval.js'
import { repairFlow } from './repair.js'
import { stepCommand } from './status.js'

/** Сколько причин помещается в цитату: остальные задачи видны в ответе и /dspec. */
const QUOTE_ERRORS_MAX = 5

/** Проблемы проверок артефактов с префиксом файла: только провалившиеся. */
async function checkErrors(specDir, requireEvidence, quick = false) {
  const checks = await checksFor(specDir, { requireEvidence, quick })
  const files = { spec: 'functional-spec.md', tasks: 'tasks.md', report: 'verification-report.md', coverage: 'verification-report.md' }
  // Провалившаяся проверка отдаёт проблемы с адресом файла; остальные — пусто.
  return Object.entries(files).flatMap(([name, file]) => (checks[name]?.ok === false
    ? (checks[name].problems ?? []).map((problem) => `${file}: ${problem}`)
    : []))
}

/** Причины для строки `errors` цитаты: провалившиеся проверки и предупреждения
 * состояния, без повторов, не больше пяти. Источник тот же, что у build. */
async function quoteErrors(specDir, requireEvidence, warnings, quick = false) {
  const reasons = [...await checkErrors(specDir, requireEvidence, quick), ...warnings]
  const out = reasons.map((reason) => String(reason ?? '').replace(/\s+/gu, ' ').trim()).filter((text) => text !== '')
  return [...new Set(out)].slice(0, QUOTE_ERRORS_MAX)
}

/** Текст спеки для решения об обсуждении; нет файла — пустая строка. */
async function specTextOf(specDir) {
  try {
    return await readFile(path.join(specDir, 'functional-spec.md'), 'utf8')
  } catch {
    return ''
  }
}
/** Чего не хватает для плана: блок только у этапа plan (FR-002 спеки 024).
 * `specDir` уже относительный: путь для чтения собирается от workspace,
 * иначе specFiles увидел бы пустой каталог. */
const runStageGaps = (stage, workspace, specDir, state) => (stage === 'plan' ? specGaps(specFiles(path.resolve(workspace, specDir), state)) : undefined)
/** Отправить модели промпт внутреннего шага. `note` — замечание команды /dspec plan. */
export async function runStage(commandContext, invocation, { workspace, stage, specDir, specsDir, quick: quickFlag, note = '' }) {
  const { config, stageFor, nextFor, resolveSession, relativeSpecPath, quickOf, sliceCountOf } = commandContext
  const topic = await specTopic(specDir, path.basename(specDir))
  const localConfig = await readConfig(workspace, config.configFile, config)
  const session = await resolveSession(invocation, workspace)
  const state = session === undefined ? {} : await readSessionState(workspace, config, session.id)
  // Промпт выбирается по команде (build/verify), стадия и цитата — по состоянию спеки.
  const specStage = stageFor(specDir, state ?? {})
  const step = nextFor(specDir, specStage)
  // Режим quick — одна точка правды для промпта и для проверок цитаты: флаг
  // вызывающего, `state.mode` (`/dspec quick`), маркер в спеке, затем `quickOf`.
  const quick = quickFlag === true || state.mode === 'quick' || quickOf(specDir) || specFiles(specDir).quick
  // Предупреждения для строки отчёта: те же, что показывает панель.
  const warnings = []
  if (await approvalIsStale(specDir, state)) {
    warnings.push('одобрение устарело: артефакты менялись после рабочей стадии — нужен /dspec build')
  }
  const mismatch = completedMismatchWarning(state, specDir)
  if (mismatch !== '') warnings.push(mismatch)
  const projectLine = projectReport(projectState(workspace, config.specsDir, localConfig)).split('\n')[0]
  if (projectLine !== '') warnings.push(projectLine)
  // Ошибки цитаты: провалившиеся проверки и те же предупреждения. Отдельного
  // статуса и прогресса в цитате нет: стадия печатается один раз в строке `◆`.
  const errors = await quoteErrors(specDir, localConfig.evidence !== 'off', warnings, quick)
  const message = await buildStageMessage({
    stage,
    specDir: relativeSpecPath(workspace, specDir),
    topic,
    specsDir,
    workspace,
    projectPath: projectFileRel(workspace, localConfig),
    quick,
    // Маленькая фича дешевле одним субагентом, чем контекстом на каждый слайс.
    batching: pickBatching(localConfig.batching, sliceCountOf(specDir)),
    reviewMinSlices: localConfig.reviewMinSlices,
    slicesPerRun: localConfig.slicesPerRun,
    regressionSlice: localConfig.regressionSlice,
    review: localConfig.review,
    crs: Array.isArray(state.cr) ? state.cr : [],
    // Режим обсуждения: состояние спеки сильнее настройки, только на plan (FR-001).
    specText: await specTextOf(specDir),
    opinions: effectiveOpinions(state, localConfig),
    roles: localConfig.roles ?? 'auto',
    // Этап plan идёт с блоком «Чего не хватает» (FR-002 спеки 024), замечание
    // команды — в хвосте «Аргументы»; состояние команда не читает и не пишет.
    gaps: runStageGaps(stage, workspace, specDir, state),
    note,
    // Команда и короткое пояснение в одной строке «дальше»: отдельного
    // абзаца про следующий шаг в ответе не нужно.
    specQuote: formatSpecQuote({
      spec: path.basename(specDir),
      stage: specStage,
      topic,
      next: stepCommand(step.step),
      action: step.text,
      errors,
      warnings,
      gates: gatesFor({ stage: specStage, state, hasFreshReport: reportIsFresh(specDir, state) }),
    }),
  })
  return deliver(invocation, message)
}

/** `/dspec new` и `/dspec quick`: каталог спеки и сразу план работ. */
export async function createSpecCommand(commandContext, invocation, { workspace, session, topic, quick = false }) {
  const { config, relativeSpecPath, sessionNameFor } = commandContext
  if (String(topic ?? '').trim() === '') {
    return { kind: 'error', text: 'Укажите тему или ссылку на задачу: /dspec new <тема|ТЗ|ссылка>' }
  }
  // Новая сессия без заголовка: имя берём из темы, но сохранённое имя не теряем.
  const previous = await readSessionState(workspace, config, session.id)
  const storedName = typeof previous.session?.name === 'string' ? previous.session.name : ''
  const name = sessionNameFor(session.name || storedName, topic)
  const template = await readTemplate('functional-spec.md')
  const link = parseTaskLink(topic)
  // Повторный new по той же задаче не создаёт вторую спеку: делаем активной существующую.
  if (link !== null) {
    const specs = await listSpecs(path.resolve(workspace, config.specsDir))
    const existing = specs.find((spec) => spec.slug === taskLinkSlug(link))
    if (existing !== undefined) {
      const state = await readSessionState(workspace, config, session.id)
      await writeSessionState(workspace, config, session.id, name, { ...state, spec: existing.dir })
      return {
        kind: 'success',
        text: `Спека по этой задаче уже есть: ${existing.dir}. Сделал активной — /dspec покажет следующий шаг.`,
      }
    }
  }
  const created = await createSpec(workspace, config.specsDir, topic, template, taskLinkSlug(link))
  const createdPath = relativeSpecPath(workspace, created.specDir)
  await writeSessionState(workspace, config, session.id, name, {
    spec: created.dir,
    stage: 'draft',
    createdAt: new Date().toISOString(),
    ...(quick ? { mode: 'quick' } : {}),
    ...(link === null ? {} : { source: link.url === '' ? `${link.provider}:${link.id}` : link.url }),
  })
  const localConfig = await readConfig(workspace, config.configFile, config)
  // Только что созданная спека: FR ещё нет — `auto` включит обсуждение (FR-001).
  const createdState = await readSessionState(workspace, config, session.id)
  const createdSpecText = await specTextOf(created.specDir)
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
    specText: createdSpecText,
    opinions: effectiveOpinions(createdState, localConfig),
    roles: localConfig.roles ?? 'auto',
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

/** `/dspec switch <id>`: переключить активную спеку.
 * Аргументы принимаются в обеих формах: контекст команды + второй объект
 * (как было при жадной деструктуризации) или плоский объект конфига + объект
 * с workspace/session/rest (как передаёт dispatch).
 */
export async function switchCommand(commandContext, invocationOrOptions, options) {
  const config = commandContext?.config ?? commandContext
  const { workspace, session, rest } = options ?? invocationOrOptions ?? {}
  if (rest === '') return { kind: 'error', text: 'Укажите спеку: /dspec switch 003' }
  return switchToSpec(config, workspace, session, rest)
}

/** Общая реализация переключения: миграция legacy-состояния и указатель. */
async function switchToSpec(config, workspace, session, rest) {
  const specs = await listSpecs(path.resolve(String(workspace ?? ''), config.specsDir))
  const spec = matchSpec(specs, rest)
  if (spec === undefined) return { kind: 'error', text: `Спека "${rest}" не найдена.` }
  // Сначала переносим legacy-состояние целевой спеки в её каталог: указатель
  // уже не несёт рабочих полей, и без миграции стадия и одобрение теряются.
  const specDir = path.resolve(workspace, config.specsDir, spec.dir)
  await migrateSpecState(workspace, config, spec.dir, session.id)
  // В каталоге остаются рабочие поля, в сессии — только указатель; непустое
  // состояние спеки не затирается (слияние в writeSessionState).
  await writeSessionState(workspace, config, session.id, session.name, stateForSpec(spec.dir))
  const stage = await readSpecState(specDir)
  const stageText = typeof stage.stage === 'string' && stage.stage !== '' ? ` Стадия: ${stage.stage}.` : ''
  return { kind: 'success', text: `Активная спека: ${spec.dir}.${stageText} Дальше: /dspec` }
}

/** `/dspec accept [force]`: гейт Г2 и закрытие спеки. */
export async function acceptCommand(commandContext, invocation, { workspace, session, rest }) {
  const { config, specDirOf, stageFor, relativeSpecPath, askUser } = commandContext
  const state = await readSessionState(workspace, config, session.id)
  if (state.spec === undefined) return { kind: 'error', text: 'Нет активной спеки. /dspec switch <id>' }
  const specDir = specDirOf(workspace, config.specsDir, state.spec)
  const missingArtifacts = missingAcceptArtifacts(specDir)
  if (missingArtifacts.length > 0) {
    return { kind: 'error', text: `${state.spec}: приёмка невозможна — нет ${missingArtifacts.join(', ')}. Сначала /dspec build.` }
  }
  const stage = stageFor(specDir, state)
  if (stage === 'review') {
    // FR-002: приёмка закрывает именно одобренный объём. Если артефакты
    // поменялись после Г1, закрывать нечего, поэтому проверка идёт до
    // markSpecCompleted: стадия остаётся review, дальше — /dspec build.
    // Стадия берётся вычисленная, а не сохранённая: `approvalIsStale` смотрит
    // `state.stage`, и сохранённое `ready` иначе обошло бы проверку — спека
    // закрылась бы без действующего отпечатка.
    if (await approvalIsStale(specDir, { ...state, stage })) {
      return {
        kind: 'error',
        text: `${state.spec}: одобрение устарело — артефакты менялись после Г1, приёмка не открыта. Сначала /dspec build. Стадия: ${stage}.`,
      }
    }
    const localConfig = await readConfig(workspace, config.configFile, config)
    const checks = await checksFor(specDir, { requireEvidence: localConfig.evidence !== 'off' })
    const problems = [...checks.report.problems, ...checks.coverage.problems]
    if (problems.length > 0) {
      return repairFlow(commandContext, invocation, {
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
          text: [...list, '', 'Дальше: /dspec accept — выбрать «провести ручные проверки»; /dspec accept force — принять с замечаниями; /dspec build — вернуться к работам.'].join('\n'),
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
      stage: 'done',
      acceptedAt: new Date().toISOString(),
    })
    return { kind: 'success', text: `Гейт Г2 открыт (${state.spec}). Спека закрыта.` }
  }
  const tasksFile = path.join(specDir, 'tasks.md')
  const openTask = existsSync(tasksFile) ? progress(readFileSync(tasksFile, 'utf8')).currentTask : null
  return {
    kind: 'error',
    text: openTask === null
      ? `/dspec accept принимает результат только на стадии review (сейчас ${stage}). Довести работу до проверки — /dspec build.`
      : `Не закрыта задача ${openTask}: если проверку может выполнить только человек, отметьте её \`[-]\` — «перенесено на приёмку», и стадия перестанет упираться в неё. Иначе доведите работу в /dspec build.`,
  }
}

/** `/dspec <замечание>`: CR, пометка отчёта устаревшим и промпт этапа fix. */
export async function fixCommand(commandContext, invocation, { workspace, session, rest }) {
  const { config, specDirOf, stageFor, relativeSpecPath } = commandContext
  const note = rest.trim()
  if (note === '') return { kind: 'error', text: 'Опишите замечание обычным текстом: /dspec <что изменить>' }

  const state = await readSessionState(workspace, config, session.id)
  if (state.spec === undefined) return { kind: 'error', text: 'Нет активной спеки. /dspec switch <id>' }
  const specDir = specDirOf(workspace, config.specsDir, state.spec)
  if (!existsSync(specDir)) return { kind: 'error', text: `Каталог спеки не найден: ${state.spec}` }

  const stage = stageFor(specDir, state)
  // Старая закрытая спека не должна снова закрыться по артефакту: снимаем
  // Status: Completed, иначе следующий build/статус вернут done.
  if (stage === 'done') {
    const specFile = path.join(specDir, 'functional-spec.md')
    const text = readFileSync(specFile, 'utf8')
    const draft = text.replace(/^- \*\*Status:\*\*.*$/m, '- **Status:** Draft')
    if (draft !== text) await writeFile(specFile, draft, 'utf8')
  }
  // Замечание после работ или приёмки возвращает спеку к Г1. Отдельной стадии
  // reopened и «ready словом» нет: пока идёт правка, спека — черновик (`draft`;
  // FR-003), а до `ready` её поднимает пересчёт по файлам, когда проверки пройдут
  // и открытых вопросов не останется. Пока шаблон спеки не заполнен, draft и так
  // пересчитывается в draft.
  const reopen = new Set(['working', 'review', 'done'])
  const nextStage = reopen.has(stage) ? 'draft' : stage
  // Отчёт относится к прошлому объёму: помечаем устаревшим, но не удаляем —
  // verify перезапишет файл, а стадия опирается на свежий.
  const staleReportAt = reopen.has(stage) ? new Date().toISOString() : ''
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
    // После правки одобрение недействительно: впереди снова Г1. `null` —
    // явное удаление: состояние пишется слиянием, и отпечаток вернулся бы.
    // `acceptedAt` остаётся: дата приёмки — история, правка её не стирает.
    ...(reopen.has(stage) ? { approvalHash: null } : {}),
  }
  await writeSessionState(workspace, config, session.id, session.name, nextState)

  const message = await buildFixMessage({
    specDir: relativeSpecPath(workspace, specDir),
    specsDir: config.specsDir,
    crId,
    note,
    projectPath: projectFileRel(workspace, config),
  })
  const sent = await deliver(invocation, message)
  // Стадия после записи — снова по файлам, а не по слову в команде (FR-003).
  const nowStage = deriveStage(specDir, nextState)
  const stageText = reopen.has(stage)
    ? `стадия ${nowStage}: после правки снова понадобится одобрение`
    : `стадия ${nowStage}`
  return {
    kind: 'success',
    text: sent
      ? `${crId} принят (${state.spec}, ${stageText}). Промпт этапа fix отправлен модели.`
      : `${crId} записан (${state.spec}, ${stageText}). Отправьте модели вручную: «выполняй этап fix».`,
  }
}
