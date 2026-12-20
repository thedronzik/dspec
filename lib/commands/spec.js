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
  deriveStage,
  detachSessionState,
  listSpecs,
  matchSpec,
  migrateSpecState,
  readConfig,
  readSessionState,
  readSpecState,
  stateForSpec,
  writeSessionState,
} from '../state.js'
import { checksFor } from '../router.js'
import { progress, reportStatuses } from '../checks.js'
import { projectFileRel } from '../project.js'
import { acceptanceNote, gateChoice, gateQuestions, manualTestsPrompt } from '../repair.js'
import { deliver } from '../deliver.js'
import { writeHandoff } from '../handoff.js'
import { buildFixMessage } from '../fix-message.js'
import { approvalIsStale, missingAcceptArtifacts, nextCrId } from '../approval.js'
import { repairFlow } from './repair.js'

// Общий запуск этапа вынесен: им пользуются build, plan и new.
export { runStage } from '../run-stage.js'

// Команда создания живёт в отдельном модуле: `spec.js` уже на пределе 400 строк.
export { createSpecCommand } from './new.js'

/** `/dspec switch <id>`: переключить активную спеку; аргументы — контекст + options. */
export async function switchCommand(commandContext, invocationOrOptions, options) {
  const config = commandContext?.config ?? commandContext
  const { workspace, session, rest } = options ?? invocationOrOptions ?? {}
  if (rest === '') return { kind: 'error', text: 'Укажите спеку: /dspec switch 003' }
  return switchToSpec(config, workspace, session, rest)
}

/** `/dspec detach`: отвязать сессию от спеки, не удаляя спеку. */
export async function detachCommand(commandContext, { workspace, session }) {
  const { config } = commandContext
  const state = await readSessionState(workspace, config, session.id, session.createdAt)
  if (typeof state.spec !== 'string' || state.spec === '') {
    return { kind: 'error', text: 'Нет активной спеки: сессия уже отвязана.' }
  }
  const name = session.name || state.session?.name || ''
  await detachSessionState(workspace, config, session.id, name)
  return {
    kind: 'success',
    text: `Сессия отвязана от спеки ${state.spec}. Спека и артефакты сохранены; подключить снова — /dspec switch ${state.spec} или /dspec new <тема>.`,
  }
}

/** Общая реализация переключения: миграция legacy-состояния и указатель. */
async function switchToSpec(config, workspace, session, rest) {
  const specs = await listSpecs(path.resolve(String(workspace ?? ''), config.specsDir))
  const spec = matchSpec(specs, rest)
  if (spec === undefined) return { kind: 'error', text: `Спека "${rest}" не найдена.` }
  const prev = await readSessionState(workspace, config, session.id, session.createdAt)
  const moved = prev.spec !== undefined && prev.spec !== spec.dir
  let handoffNote = ''
  if (moved) {
    const prevDir = path.resolve(workspace, config.specsDir, prev.spec)
    if (existsSync(prevDir)) {
      const prevState = await readSpecState(prevDir)
      await writeHandoff({ specDir: prevDir, specId: prev.spec, stage: deriveStage(prevDir, prevState) })
      handoffNote = ' Handoff прошлой спеки записан в её каталог.'
    }
  }
  const warning = moved
    ? ` История прошлой спеки остаётся в сессии — новые шаги могут стоить дороже.${handoffNote} Чистая смена: новый чат, /dspec switch ${spec.dir} и /dspec handoff.`
    : ''
  // Сначала переносим legacy-состояние целевой спеки: указатель не несёт рабочих полей.
  const specDir = path.resolve(workspace, config.specsDir, spec.dir)
  await migrateSpecState(workspace, config, spec.dir, session.id)
  await writeSessionState(workspace, config, session.id, session.name, stateForSpec(spec.dir))
  const stage = await readSpecState(specDir)
  const stageText = typeof stage.stage === 'string' && stage.stage !== '' ? ` Стадия: ${stage.stage}.` : ''
  return { kind: 'success', text: `Активная спека: ${spec.dir}.${stageText}${warning} Дальше: /dspec` }
}
/** `/dspec accept [force]`: гейт Г2 и закрытие спеки. */
export async function acceptCommand(commandContext, invocation, { workspace, session, rest }) {
  const { config, specDirOf, stageFor, relativeSpecPath, askUser, quickOf } = commandContext
  const state = await readSessionState(workspace, config, session.id, session.createdAt)
  if (state.spec === undefined) return { kind: 'error', text: 'Нет активной спеки. /dspec switch <id>' }
  const specDir = specDirOf(workspace, config.specsDir, state.spec)
  // quick живёт без tasks.md: приёмка не должна требовать его.
  const quick = quickOf(specDir)
  const missingArtifacts = missingAcceptArtifacts(specDir, { quick })
  if (missingArtifacts.length > 0) {
    return { kind: 'error', text: `${state.spec}: приёмка невозможна — нет ${missingArtifacts.join(', ')}. Сначала /dspec build.` }
  }
  const stage = stageFor(specDir, state)
  if (stage === 'review') {
    // FR-002: приёмка закрывает именно одобренный объём; стадия берётся
    // вычисленная, а не сохранённая, иначе `ready` обошло бы отпечаток.
    if (await approvalIsStale(specDir, { ...state, stage })) {
      return {
        kind: 'error',
        text: `${state.spec}: одобрение устарело — артефакты менялись после Г1, приёмка не открыта. Сначала /dspec build. Стадия: ${stage}.`,
      }
    }
    const localConfig = await readConfig(workspace, config.configFile, config)
    const checks = await checksFor(specDir, { requireEvidence: localConfig.evidence !== 'off', quick })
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
    // Приёмка пишет только state.json (FR-001 спеки 026): stage done,
    // acceptedAt и долг незакрытых AC (чтобы release.js не выпустил версию
    // «принято с замечаниями»). Markdown не переписывается — отпечаток Г1 тот же.
    const acceptanceDebt = open.length > 0 ? open : null
    await writeSessionState(workspace, config, session.id, session.name, {
      ...state,
      stage: 'done',
      acceptedAt: new Date().toISOString(),
      acceptanceDebt,
    })
    return { kind: 'success', text: `Гейт Г2 открыт (${state.spec}). Спека закрыта. Отвязать сессию — /dspec detach.` }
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
  const state = await readSessionState(workspace, config, session.id, session.createdAt)
  if (state.spec === undefined) return { kind: 'error', text: 'Нет активной спеки. /dspec switch <id>' }
  const specDir = specDirOf(workspace, config.specsDir, state.spec)
  if (!existsSync(specDir)) return { kind: 'error', text: `Каталог спеки не найден: ${state.spec}` }

  const stage = stageFor(specDir, state)
  // Замечание после работ или приёмки возвращает спеку к Г1: AC-003 спеки 026
  // требует stage: ready в state.json; производная стадия по файлам при этом
  // остаётся draft, пока артефакты не пройдут проверки.
  const reopen = new Set(['working', 'review', 'done'])
  const nextStage = reopen.has(stage) ? 'ready' : stage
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
    // явное удаление: состояние пишется слиянием, и поля вернулись бы.
    // Спека 026 (AC-003): сбрасываются approvalHash, acceptedAt и долг приёмки;
    // markdown статусом не переписывается.
    ...(reopen.has(stage) ? { approvalHash: null, acceptedAt: null, acceptanceDebt: null } : {}),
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
