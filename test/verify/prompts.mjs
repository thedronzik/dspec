/**
 * Промпты этапов: сообщения, настройки прогона и контрольные фразы.
 * buildStageMessage, buildFixMessage, pickBatching, estimateRun, modelWarning, правила.
 * Бюджеты по собранному сообщению — в test/verify/prompts-budget.mjs.
 */

import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  STAGE_ASSETS,
  buildFixMessage,
  buildStageMessage,
  estimateRun,
  nextStepFor,
  pickBatching,
} from '../../lib/index.js'
import { buildStep, modelWarning } from '../../lib/router.js'
import { PROJECT_SECTIONS, checkProjectText } from '../../lib/project.js'
const enc = new TextEncoder()
/** Длина строки в байтах UTF-8: единица бюджетов (не символы). */
const bytes = (text) => enc.encode(text).length

/** Корень репозитория: от него читаются prompts/ и bench/. */
const ROOT = fileURLToPath(new URL('../../', import.meta.url))

/** Фикстура сообщений: каталог 001-demo, тема 'Демо'. */
const FIXTURE = { specDir: 'context/spec/001-demo', topic: 'Демо', specsDir: 'context/spec' }

/**
 * Набор тестов: buildStageMessage, buildFixMessage, pickBatching, estimateRun, modelWarning, правила.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({ test, tmp }) {
  // --- M3: implement и verify ---

  await test('buildStageMessage: build без шаблона и с настройками прогона', async () => {
    const message = await buildStageMessage({
      stage: 'build',
      specDir: 'context/spec/001-demo',
      topic: 'Демо',
      specsDir: 'context/spec',
      slicesPerRun: 2,
      regressionSlice: true,
      review: 'blocking',
    })
    assert.equal(typeof message, 'string')
    assert.match(message, /subagent/)
    assert.match(message, /✓ build: done/)
    assert.match(message, /не больше 2 слайсов/)
    assert.match(message, /Потолок субагентов за запуск: \*\*2\*\* \(0 — без ограничения\)/)
    assert.match(message, /прогони проверки ранее закрытых AC/)
    assert.match(message, /blocking/)
    // Порог делегирования однозначен: иначе модель решает «на глаз» и оставляет
    // работу в основном потоке даже на слайсе из 9 задач.
    assert.match(message, /задач больше 4 \*\*или\*\* файлов больше 3/)
    assert.match(message, /\| FR \| AC \| Проверка \| Доказательство \| Статус \|/)
    assert.doesNotMatch(message, /\{\{[A-Z_]+\}\}/)
    assert.match(message, /001-demo/)
  })
  await test('buildStageMessage: verify встраивает шаблон verification-report', async () => {
    const message = await buildStageMessage({
      stage: 'verify',
      specDir: 'context/spec/001-demo',
      topic: 'Демо',
      specsDir: 'context/spec',
    })
    assert.equal(typeof message, 'string')
    assert.match(message, /verification-report/)
    assert.match(message, /✓ verify: done/)
    assert.doesNotMatch(message, /\{\{TEMPLATE\}\}/)
    assert.doesNotMatch(message, /\{\{ID\}\}|\{\{SLUG\}\}|\{\{DATE\}\}|\{\{TOPIC\}\}/)
    // В шаблоне verification-report законно есть заготовки ({{EVIDENCE}} и т. п.):
    // проверяем только служебные переменные ядра, а не любые {{…}}.
    assert.match(message, /нет \(первичная проверка\)/)
  })

  await test('buildStageMessage: повторная проверка после CR получает список правок', async () => {
    const message = await buildStageMessage({
      stage: 'verify',
      specDir: 'context/spec/001-demo',
      topic: 'Демо',
      specsDir: 'context/spec',
      crs: [{ id: 'CR-001', text: 'сумма без НДС' }],
    })
    assert.match(message, /CR-001: сумма без НДС/)
    assert.doesNotMatch(message, /\{\{TEMPLATE\}\}|\{\{ID\}\}|\{\{SLUG\}\}|\{\{DATE\}\}|\{\{TOPIC\}\}/)
  })

  await test('build-промпт: стартовый todo_write из tasks.md', async () => {
    const message = await buildStageMessage({
      stage: 'build',
      specDir: 'context/spec/001-demo',
      topic: 'Демо',
      specsDir: 'context/spec',
    })
    assert.match(message, /todo_write/)
    assert.match(message, /первый незакрытый — `in_progress`/)
    assert.match(message, /Пункты другой спеки замени/)
    assert.match(message, /пересобери список заново/)
    assert.match(message, /только карточку слайса/)
  })

  await test('pickBatching: до трёх слайсов — одним субагентом', () => {
    assert.equal(pickBatching('slice', 1), 'all')
    assert.equal(pickBatching('slice', 3), 'all')
    assert.equal(pickBatching('slice', 4), 'slice')
    assert.equal(pickBatching('all', 10), 'all')
    assert.equal(pickBatching('slice', 0), 'slice')
  })

  await test('estimateRun: ориентир по слайсам и AC', () => {
    assert.deepEqual(estimateRun({ slices: 0, acs: 0 }), { base: 20000, lowK: 14, highK: 26 })
    const three = estimateRun({ slices: 3, acs: 4 })
    assert.equal(three.base, 77000)
    assert.equal(three.lowK, 54)
    assert.equal(three.highK, 100)
  })

  await test('buildStageMessage: quick даёт блок без слайсов', async () => {
    const message = await buildStageMessage({
      stage: 'build',
      specDir: 'context/spec/001-demo',
      topic: 'Демо',
      specsDir: 'context/spec',
      quick: true,
    })
    assert.match(message, /Режим quick/)
    assert.match(message, /по AC из `functional-spec.md`/)
    assert.doesNotMatch(message, /\{\{[A-Z_]+\}\}/)
  })

  await test('buildStageMessage: оверрайд промпта из .dspec/prompts', async () => {
    const workspace = path.join(tmp, 'ws-override')
    await mkdir(path.join(workspace, '.dspec', 'prompts'), { recursive: true })
    await writeFile(path.join(workspace, '.dspec', 'prompts', 'build.md'), '# Свой этап\n\nОВЕРРАЙД-ТЕКСТ')
    const custom = await buildStageMessage({
      stage: 'build',
      specDir: 'context/spec/001-demo',
      topic: 'Демо',
      specsDir: 'context/spec',
      workspace,
    })
    assert.match(custom, /ОВЕРРАЙД-ТЕКСТ/)
    assert.doesNotMatch(custom, /Этап build: реализация по плану/)

    const packaged = await buildStageMessage({
      stage: 'build',
      specDir: 'context/spec/001-demo',
      topic: 'Демо',
      specsDir: 'context/spec',
      workspace: path.join(tmp, 'ws-no-override'),
    })
    assert.match(packaged, /Этап build: реализация по плану/)
  })

  await test('M4: modelWarning', () => {
    const rec = { provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'high' }
    assert.equal(modelWarning(undefined, rec), '')
    assert.equal(modelWarning({ provider: 'deepseek-official', model: 'deepseek-v4-pro' }, rec), '')
    const warn = modelWarning({ provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' }, rec)
    assert.match(warn, /неоптимальна/)
    assert.match(warn, /deepseek-flash/)
    assert.match(warn, /deepseek-v4-pro/)
    assert.match(warn, /ask_user_question/)
  })

  await test('PROJECT.md: этапы ссылаются на кэш контекста проекта', async () => {
    for (const stage of ['plan', 'build', 'verify']) {
      const message = await buildStageMessage({
        stage,
        specDir: 'context/spec/001-demo',
        topic: 'Демо',
        specsDir: 'context/spec',
      })
      assert.match(message, /PROJECT\.md/, `этап ${stage} должен знать про PROJECT.md`)
    }
  })

  await test('plan-сообщение требует пять разделов PROJECT.md', async () => {
    const message = await buildStageMessage({
      stage: 'plan',
      specDir: 'context/spec/001-demo',
      topic: 'Демо',
      specsDir: 'context/spec',
    })
    for (const section of PROJECT_SECTIONS) {
      assert.match(message, new RegExp(`\\*\\*${section}:\\*\\*`), `нет раздела ${section}`)
    }
    assert.match(message, /не определено/)
  })

  await test('PROJECT.md с «не определено» проходит проверку', () => {
    const text = [
      '# Проект',
      '',
      '- **Стек:** JavaScript, Node.js >=22',
      '- **Проверка:** `npm test`',
      '- **Структура:** `lib/`, `test/`',
      '- **Конвенции:** не определено',
      '- **Не делать:** не определено',
    ].join('\n')
    assert.deepEqual(checkProjectText(text), [])
  })

  await test('build-сообщение: порог делегирования считается на слайс', async () => {
    const message = await buildStageMessage({
      stage: 'build',
      specDir: 'context/spec/001-demo',
      topic: 'Демо',
      specsDir: 'context/spec',
    })
    assert.match(message, /на слайс/)
    assert.match(message, /суммарное/)
    assert.match(message, /7 задач в трёх слайсах/)
  })

  await test('промпты: ключевые маркеры и бюджет', async () => {
    const plan = await buildStageMessage({ stage: 'plan', specDir: 'context/spec/001-demo', topic: 'Демо', specsDir: 'context/spec' })
    const build = await buildStageMessage({ stage: 'build', specDir: 'context/spec/001-demo', topic: 'Демо', specsDir: 'context/spec' })
    const verify = await buildStageMessage({ stage: 'verify', specDir: 'context/spec/001-demo', topic: 'Демо', specsDir: 'context/spec' })
    for (const message of [plan, build, verify]) assert.match(message, /PROJECT\.md/)
    assert.match(plan, /When/iu)
    assert.match(build, /на слайс/)
    assert.match(build, /deepseek-flash/)
    assert.match(verify, /deepseek-flash/)
    // Сумма каталога prompts/ в байтах UTF-8: предел — из baseline (37000).
    const dir = new URL('../../prompts/', import.meta.url)
    let total = 0
    for (const name of await readdir(dir)) total += bytes(await readFile(new URL(name, dir), 'utf8'))
    // Предел — защита от распухания промптов; после сжатия снова ниже HEAD.
    assert.ok(total <= 37000, `prompts ${total} > 37000`)
  })

  await test('промпты: служебная разметка — только {{…}}, угловые скобки подаются как текст', async () => {
    const dir = new URL('../../prompts/', import.meta.url)
    const kernel = await readFile(new URL('_kernel.md', dir), 'utf8')
    const plan = await readFile(new URL('plan.md', dir), 'utf8')
    assert.match(kernel, /заготов/iu, '_kernel.md: нет правила о заготовках')
    assert.match(kernel, /углов/u, '_kernel.md: нет правила об угловых скобках')
    assert.match(kernel, /- \[ \] T-\d+ — [^\n]*\[Agent: coder\]/u, '_kernel.md: пример задачи без угловых скобок')
    // Примеры формата tasks.md — без угловых скобок, чтобы их не приняли за заготовки.
    // (Итоговая строка `■ plan: blocked — нет доступа к Planfix` в конце plan.md — не пример, а текст протокола.)
    const tasks = plan.slice(plan.indexOf('**`tasks.md`**'), plan.indexOf('4. Заведи слайсы'))
    assert.ok(tasks.length > 0, 'plan.md: нет раздела формата tasks.md')
    assert.doesNotMatch(tasks, /<\S[^<>\n]*>/u, 'plan.md: примеры tasks.md снова в угловых скобках')
    assert.match(plan, /- \[ \] \*\*Slice N: [^\n]*\[FR-…\]\*\*/u, 'plan.md: пример слайса')
    assert.match(plan, /- \[ \] T-NNN — [^\n]*\[Agent: coder\]/u, 'plan.md: пример задачи')
  })

  // --- Спека 022: модульные промпты, бюджет по сообщению, порядок ради кеша ---

  /** Запись реестра с выключенным условием: файла нет на диске. Как в prompts-budget.mjs. */
  const offEntry = (name) => ({ name, file: `${name}-нет-такого-файла.md`, position: 'tail', enabled: () => false })

  /**
   * Журнал чтений файлов промптов: подменяем таблицу `promptIO.read`, через
   * которую сборка читает ядро, этапный промпт и модули. Так проверка видит,
   * что файл не открывается вовсе (AC-001), а не только что его строк нет в тексте.
   */
  const spyReads = async (fn) => {
    const { promptIO } = await import('../../lib/stage-message.js')
    const read = []
    const realRead = promptIO.read
    promptIO.read = async (file) => {
      read.push(path.basename(String(file)))
      return realRead(file)
    }
    try { return { result: await fn(), read } } finally { promptIO.read = realRead }
  }

  await test('AC-001: при off файл opinions.md не читается, строк нет (подмена чтения)', async () => {
    const off = await spyReads(() => buildStageMessage({ ...FIXTURE, stage: 'plan', opinions: 'off', specText: '' }))
    assert.equal(off.read.includes('opinions.md'), false, `при off прочитан opinions.md: ${off.read.join(', ')}`)
    assert.doesNotMatch(off.result, /## Режим обсуждения|### Мнения/)
    // Контроль: при on файл читается и строки в сообщении есть.
    const on = await spyReads(() => buildStageMessage({ ...FIXTURE, stage: 'plan', opinions: 'on', specText: '' }))
    assert.equal(on.read.includes('opinions.md'), true, 'при on opinions.md не прочитан')
    assert.match(on.result, /## Режим обсуждения/)
  })

  await test('AC-002: подключённый модуль идёт после этапного промпта и шаблона', async () => {
    const text = await readFile(path.join(ROOT, 'prompts', 'opinions.md'), 'utf8')
    const marker = text.split('\n').find((line) => line.startsWith('Сначала блок'))
    assert.ok(marker !== undefined, 'в opinions.md нет строки-маркера')
    const message = await buildStageMessage({ ...FIXTURE, stage: 'plan', opinions: 'on', specText: '' })
    const kernelAt = message.indexOf('## ПРАВИЛА РЕЗУЛЬТАТА')
    const promptAt = message.indexOf('# Этап plan:')
    const argsAt = message.indexOf('\n---\nАргументы:')
    const moduleAt = message.indexOf(marker.trim())
    assert.ok(kernelAt >= 0 && promptAt > kernelAt, 'ядро и этапный промпт на месте')
    assert.ok(moduleAt > promptAt, 'модуль попал до этапного промпта')
    assert.ok(moduleAt > argsAt, 'модуль попал до «Аргументы:» — он должен быть в хвосте')
    // Модуль идёт первым в своём блоке: перед маркером — заголовок модуля.
    // (Между «Дата:» и модулем переменной части тела уже нет — она до «Аргументы».)
    assert.ok(message.slice(0, moduleAt).includes('\n\n## Режим обсуждения\n\n'), 'нет заголовка модуля перед маркером')
    // Модуль завершает сообщение: после него — только перечень ролей.
    const after = message.slice(message.indexOf('Роли: ') + 'Роли: '.length)
    assert.equal(after.includes('\n\n'), false, 'модуль не последним блоком')
    assert.equal(after.includes('---\n'), false, 'после модуля есть другой блок')
  })

  await test('AC-003: запись реестра с выключенным условием не меняет сообщение ни на байт', async () => {
    const stageMessage = await import('../../lib/stage-message.js')
    for (const stage of ['plan', 'build', 'verify']) {
      const base = await buildStageMessage({ ...FIXTURE, stage })
      // Фикстура второго модуля: выключенное условие и файл, которого нет.
      const withOff = await spyReads(() => buildStageMessage({
        ...FIXTURE,
        stage,
        moduleRegistry: [...stageMessage.MODULE_REGISTRY, offEntry('fixture-off')],
      }))
      assert.equal(withOff.result, base, `${stage}: выключенная запись изменила сообщение`)
      assert.equal(withOff.read.includes('fixture-off-нет-такого-файла.md'), false, `${stage}: файл выключенного модуля прочитан`)
      // Контроль: включённая запись меняет сообщение (файл фикстуры пишется тут же).
      const file = `fixture-on-${stage}-${process.pid}.md`
      const registry = [...stageMessage.MODULE_REGISTRY, { ...offEntry('fixture-on'), file, enabled: () => true }]
      await writeFile(path.join(ROOT, 'prompts', file), 'ФИКСТУРА-МОДУЛЯ-ВКЛЮЧЕНА\n')
      try {
        const withOn = await spyReads(() => buildStageMessage({ ...FIXTURE, stage, moduleRegistry: registry }))
        assert.notEqual(withOn.result, base, `${stage}: включённая запись ничего не добавила`)
        assert.match(withOn.result, /ФИКСТУРА-МОДУЛЯ-ВКЛЮЧЕНА/, `${stage}: текста модуля нет в сообщении`)
        assert.equal(withOn.read.includes(file), true, `${stage}: включённый модуль не прочитан`)
      } finally {
        await rm(path.join(ROOT, 'prompts', file), { force: true })
      }
    }
  })

  await test('AC-008/AC-009: тема, дата и модули — в хвосте после ядра, этапа и шаблона', async () => {
    const date = new Date().toISOString().slice(0, 10)
    // Переменная часть тела: шапка с темой, у verify — блок шаблона отчёта.
    // Каждая часть в исходном порядке строк шаблона; между частями — конец тела.
    const variableParts = {
      plan: [['Тема: **ТЕМА-МЕТКА**']],
      build: [['Тема: **ТЕМА-МЕТКА**']],
      verify: [['Тема: **ТЕМА-МЕТКА**'], ['# Verification Report: ТЕМА-МЕТКА', `- **Date:** ${date}`]],
    }
    // Маркер конца стабильного тела этапа: последняя его строка.
    const bodyEnd = {
      plan: 'За один проход создай',
      build: 'Заверши `✓ build: done`',
      verify: 'Ответ заверши `✓ verify: done`',
    }
    for (const stage of ['plan', 'build', 'verify']) {
      const message = await buildStageMessage({ ...FIXTURE, stage, topic: 'ТЕМА-МЕТКА', specQuote: '> ◆ 001-demo · draft · Демо' })
      // Порядок блоков: ядро < этап < конец стабильного тела < переменные части
      // (каждая строка на своём месте) < «Аргументы» < дата. Все смещения — в ошибке.
      const anchors = [message.indexOf('## ПРАВИЛА РЕЗУЛЬТАТА'), message.indexOf(`# Этап ${stage}:`),
        message.lastIndexOf(bodyEnd[stage]),
        ...variableParts[stage].flatMap((part) => part.map((line) => message.indexOf(line))),
        message.indexOf('\n---\nАргументы: ТЕМА-МЕТКА'), message.indexOf(`\nДата: ${date}`)]
      assert.equal(anchors[0], 0, `${stage}: сообщение не начинается с ядра`)
      for (let index = 0; index < anchors.length - 1; index += 1) {
        assert.ok(anchors[index] >= 0, `${stage}: нет блока №${index} (${anchors.join(', ')})`)
        assert.ok(anchors[index] < anchors[index + 1], `${stage}: порядок ${anchors.join(' ≥ ')}`)
      }
      // Стабильный префикс — всё до первой переменной части: ни значения темы,
      // ни строки даты, ни пустых заготовок.
      const stable = message.slice(0, anchors[2])
      assert.equal(stable.includes('ТЕМА-МЕТКА'), false, `${stage}: тема в стабильной части`)
      assert.equal(stable.includes(`Дата: ${date}`), false, `${stage}: строка даты в стабильной части`)
      assert.doesNotMatch(stable, /\{\{(TOPIC|DATE|TEMPLATE|QUICK)\}\}/, `${stage}: заготовка в префиксе`)
    }
    // Дата одной строкой в каждом сообщении — ровно один раз.
    const plan = await buildStageMessage({ ...FIXTURE, stage: 'plan' })
    assert.equal(plan.split(`Дата: ${date}`).length - 1, 1, 'дата в сообщении не одна')
  })

  await test('AC-009: сообщения с разными темой и датой совпадают до переменного блока', async () => {
    const today = new Date().toISOString().slice(0, 10)
    for (const stage of ['plan', 'build', 'verify']) {
      const first = await buildStageMessage({ ...FIXTURE, stage, topic: 'ТЕМА-МЕТКА-1' })
      const second = await buildStageMessage({ ...FIXTURE, stage, topic: 'ТЕМА-МЕТКА-2-ДЛИННЕЕ' })
      // Граница переменного блока — первая строка с темой: до неё сообщение
      // не зависит ни от темы, ни от дня и совпадает байт в байт.
      const cutFirst = first.indexOf('Тема: **ТЕМА-МЕТКА-1**')
      const prefix = first.slice(0, cutFirst)
      assert.ok(prefix.length > 0, `${stage}: нет шапки с темой или пуст префикс`)
      assert.equal(prefix.includes(today), false, `${stage}: дата в префиксе`)
      assert.equal(prefix, second.slice(0, second.indexOf('Тема: **ТЕМА-МЕТКА-2-ДЛИННЕЕ**')), `${stage}: префикс зависит от темы`)
      // Префикс не обрывается на теме: в нём весь этапный промпт и шаблон.
      assert.ok(prefix.lastIndexOf(`# Этап ${stage}:`) > 0, `${stage}: этапного промпта нет в префиксе`)
    }
  })

  await test('splitVariables: строки с темой и датой вырезаются, остальное — в исходном порядке', async () => {
    const { splitVariables } = await import('../../lib/stage-message.js')
    const lines = ['# Этап', 'Работай: `{{SPEC_DIR}}`.', 'Тема: **{{TOPIC}}**.', 'Дальше — текст', '- **Date:** {{DATE}}']
    const { stable, variable } = splitVariables(lines)
    assert.deepEqual(stable, ['# Этап', 'Работай: `{{SPEC_DIR}}`.', 'Дальше — текст'])
    assert.deepEqual(variable, ['Тема: **{{TOPIC}}**.', '- **Date:** {{DATE}}'])
    // Строки не теряются и не дублируются; порядок внутри частей сохранён выше.
    assert.deepEqual([...stable, ...variable].sort(), [...lines].sort())
  })

  // --- Спека 022: бюджет по собранному сообщению — test/verify/prompts-budget.mjs ---
}
