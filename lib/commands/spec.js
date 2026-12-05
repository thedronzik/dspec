/**
 * Команды работы со спекой: `/dspec new`, `/dspec quick`, свободный текст
 * (уточнение или новая спека), `/dspec switch` и `/dspec accept` (гейт Г2).
 * Общий запуск этапа (build/verify) живёт здесь же: им пользуется только
 * команда workflow.
 *
 * Тексты ответов перенесены дословно: их сверяют существующие тесты и примеры.
 */

import { existsSync, readFileSync } from 'node:fs'
import { appendFile } from 'node:fs/promises'
import path from 'node:path'

import {
  createSpec,
  listSpecs,
  markSpecCompleted,
  matchSpec,
  readConfig,
  readSessionState,
  reportIsFresh,
  stateForSpec,
  writeSessionState,
} from '../state.js'
import { checksFor } from '../router.js'
import { progress, reportStatuses } from '../checks.js'
import { parseTaskLink, taskLinkSlug } from '../links.js'
import { projectFileRel } from '../project.js'
import { acceptanceNote, gateChoice, gateQuestions, manualTestsPrompt } from '../repair.js'
import { formatSpecQuote } from '../status-ui.js'
import { deliver } from '../deliver.js'
import { buildFixMessage, buildStageMessage, readTemplate, specTopic } from '../stage-message.js'
import { missingAcceptArtifacts, nextCrId, pickBatching } from '../approval.js'
import { repairFlow } from './repair.js'
import { stepCommand } from './status.js'

/** Отправить модели промпт внутреннего шага. */
export async function runStage(commandContext, invocation, { workspace, stage, specDir, specsDir }) {
  const { config, stageFor, nextFor, resolveSession, relativeSpecPath, progressOf, quickOf, sliceCountOf, specStatusAt } = commandContext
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

/** `/dspec new` и `/dspec quick`: каталог спеки и сразу план работ. */
export async function createSpecCommand(commandContext, invocation, { workspace, session, topic, quick = false }) {
  const { config, relativeSpecPath } = commandContext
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

/** `/dspec switch <id>`: переключить активную спеку. */
export async function switchCommand(commandContext, { workspace, session, rest }) {
  const { config } = commandContext
  if (rest === '') return { kind: 'error', text: 'Укажите спеку: /dspec switch 003' }
  const specs = await listSpecs(path.resolve(workspace, config.specsDir))
  const spec = matchSpec(specs, rest)
  if (spec === undefined) return { kind: 'error', text: `Спека "${rest}" не найдена.` }
  await writeSessionState(workspace, config, session.id, session.name, stateForSpec(spec.dir))
  return { kind: 'success', text: `Активная спека: ${spec.dir}. Дальше: /dspec` }
}

/** `/dspec accept [force]`: гейт Г2 и закрытие спеки. */
export async function acceptCommand(commandContext, invocation, { workspace, session, rest }) {
  const { config, specDirOf, stageFor, relativeSpecPath, askUser } = commandContext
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
