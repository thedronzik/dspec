/**
 * `/dspec new` и `/dspec quick`: каталог спеки и сразу план работ.
 *
 * Вынесено из `commands/spec.js`, чтобы тот не выходил за предел 400 строк:
 * команда создания — самая длинная в наборе и растёт вместе с разбором запроса.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import {
  createSpec,
  deriveStage,
  listSpecs,
  readSessionState,
  readSpecState,
  writeSessionState,
} from '../state.js'
import { writeHandoff } from '../handoff.js'
import { appendRequestFile } from '../spec-create.js'
import { findTaskSpec, provisionalTaskName, provisionalTaskSlug } from '../task-identity.js'
import { parseSpecInput } from '../topic.js'
import { readTemplate } from '../stage-message.js'
import { runStage } from '../run-stage.js'

/** `/dspec new` и `/dspec quick`: каталог спеки и сразу план работ. */
export async function createSpecCommand(commandContext, invocation, { workspace, session, topic, quick = false }) {
  const { config, relativeSpecPath, sessionNameFor, quickOf } = commandContext
  if (String(topic ?? '').trim() === '') {
    return { kind: 'error', text: 'Укажите тему или ссылку на задачу: /dspec new <тема|ТЗ|ссылка>' }
  }
  // Запрос — это тема + (возможно) длинное ТЗ: в шапку и имя сессии идёт
  // короткая тема, полный текст — в `request.md` для этапа plan.
  const input = parseSpecInput(topic)
  // Новая сессия без заголовка: имя берём из темы, но сохранённое имя не теряем.
  const previous = await readSessionState(workspace, config, session.id, session.createdAt)
  const storedName = typeof previous.session?.name === 'string' ? previous.session.name : ''
  // Для ссылки без короткой темы не подставляем техническую заглушку
  // «Задача <ЦРМ> <ID>» в заголовок сессии: его задаст dspec_task.
  const name = sessionNameFor(session.name || storedName, input.link !== null && input.titleIsFallback ? '' : input.title)
  const template = await readTemplate('functional-spec.md')
  const link = input.link
  // Повторный new по той же задаче не создаёт вторую спеку: делаем активной существующую.
  if (link !== null) {
    const root = path.resolve(workspace, config.specsDir)
    const specs = await listSpecs(root)
    const existing = await findTaskSpec(root, specs, link, input.source)
    if (existing !== undefined) {
      // Текст к уже существующей спеке не теряем: дописываем его в request.md,
      // чтобы /dspec plan мог перечитать комментарий и пересверить задачу.
      const existingDir = path.resolve(workspace, config.specsDir, existing.dir)
      const appended = await appendRequestFile(existingDir, {
        title: input.title,
        // Для существующей спеки сохраняем весь текст после ссылки, даже если
        // он короткий и стал заголовком: это комментарий, а не тема.
        request: input.body,
        source: input.source,
        date: new Date().toISOString().slice(0, 10),
      })
      const state = await readSessionState(workspace, config, session.id, session.createdAt)
      await writeSessionState(workspace, config, session.id, name, { ...state, spec: existing.dir })
      const specState = await readSpecState(existingDir)
      const existingStage = deriveStage(existingDir, specState)
      const hasText = String(input.body ?? '').trim() !== ''
      const added = hasText
        ? (appended === '' ? ' Текст уже был в request.md.' : ' Текст добавлен в request.md.')
        : ''
      // Закрытую или уже принятую работу новый комментарий не перепланирует:
      // это либо возврат к работам, либо отдельная правка, и решает человек.
      if (existingStage === 'working' || existingStage === 'review' || existingStage === 'done') {
        const hint = existingStage === 'working'
          ? 'Работы идут; чтобы изменить объём — /dspec <замечание>.'
          : existingStage === 'review'
            ? 'Спека на приёмке; дальше /dspec accept или /dspec <замечание>.'
            : 'Спека закрыта; правка — /dspec <замечание>.'
        return {
          kind: 'success',
          text: `Спека по этой задаче уже есть: ${existing.dir}. Сделал активной.${added} Стадия ${existingStage}: ${hint} Планирование не запускал.`,
        }
      }
      // Тот же комментарий уже был: нового входа нет, plan не перезапускаем.
      // Если перепланирование всё же нужно, человек скажет `/dspec plan`.
      if (hasText && appended === '') {
        return {
          kind: 'success',
          text: `Спека по этой задаче уже есть: ${existing.dir}. Сделал активной. Текст уже был в request.md. План не перезапускал — при необходимости /dspec plan.`,
        }
      }
      // `new = new + plan`: черновик или готовый план сразу уходит в планирование.
      const sent = await runStage(commandContext, invocation, {
        workspace,
        stage: 'plan',
        specDir: existingDir,
        specsDir: config.specsDir,
        quick: state.mode === 'quick' || quickOf(existingDir),
      })
      return {
        kind: 'success',
        text: sent
          ? `Спека по этой задаче уже есть: ${existing.dir}. Сделал активной.${added} План отправлен модели.`
          : `Спека по этой задаче уже есть: ${existing.dir}. Сделал активной.${added} Напишите «выполняй этап plan».`,
      }
    }
  }
  const provisionalName = link === null ? '' : provisionalTaskName(link, input)
  const provisionalSlug = link === null ? '' : provisionalTaskSlug(input)
  const initialTask = link === null
    ? undefined
    : {
      provider: link.provider,
      ...(link.id === '' ? {} : { id: link.id }),
      ...(input.source === '' ? {} : { url: input.source }),
    }
  const created = await createSpec(workspace, config.specsDir, input.title, template, provisionalSlug, {
    request: input.request,
    source: input.source,
    ...(link === null ? {} : { dirName: provisionalName, task: initialTask }),
  })
  const createdPath = relativeSpecPath(workspace, created.specDir)
  const moved = previous.spec !== undefined && previous.spec !== created.dir
  let handoffNote = ''
  if (moved) {
    const prevDir = path.resolve(workspace, config.specsDir, previous.spec)
    if (existsSync(prevDir)) {
      const prevState = await readSpecState(prevDir)
      await writeHandoff({ specDir: prevDir, specId: previous.spec, stage: deriveStage(prevDir, prevState) })
      handoffNote = ' Handoff прошлой спеки записан в её каталог.'
    }
  }
  await writeSessionState(workspace, config, session.id, name, {
    spec: created.dir,
    stage: 'draft',
    createdAt: new Date().toISOString(),
    ...(quick ? { mode: 'quick' } : {}),
    ...(link === null ? {} : { source: input.source === '' ? `${link.provider}:${link.id}` : input.source }),
  })
  const sent = await runStage(commandContext, invocation, {
    workspace,
    stage: 'plan',
    specDir: created.specDir,
    specsDir: config.specsDir,
    quick,
  })
  const sourceNote = link === null ? '' : ` Источник — задача ${link.provider} ${link.id}.`
  const quickNote = quick ? ' Режим quick: без техспеки и слайсов.' : ''
  const historyNote = moved ? ` История прошлой спеки остаётся в сессии — новые шаги могут стоить дороже.${handoffNote} Чистая смена — новый чат и /dspec handoff.` : ''
  return {
    kind: 'success',
    text: sent
      ? `Создано: ${createdPath}.${sourceNote}${quickNote}${historyNote} Модель готовит спеку и работы.`
      : `Создано: ${createdPath}.${sourceNote}${quickNote}${historyNote} Напишите «выполняй этап plan», чтобы продолжить.`,
  }
}
