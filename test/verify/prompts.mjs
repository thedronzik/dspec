/**
 * Промпты этапов: сообщения, настройки прогона и контрольные фразы.
 * buildStageMessage, buildFixMessage, pickBatching, estimateRun, modelWarning, правила.
 */

import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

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
    assert.match(message, /прогони проверки ранее закрытых AC/)
    assert.match(message, /blocking/)
    // Порог делегирования однозначен: иначе модель решает «на глаз» и оставляет
    // работу в основном потоке даже на слайсе из 9 задач.
    assert.match(message, /задач больше 4 \*\*или\*\* файлов больше 3/)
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
    const dir = new URL('../../prompts/', import.meta.url)
    let total = 0
    for (const name of await readdir(dir)) total += (await readFile(new URL(name, dir))).length
    // Предел — защита от распухания промптов; поднят на правило переноса ручных
    // проверок (`[-]`), формат цитаты-сводки и перечень пяти стадий в _kernel.md.
    assert.ok(total <= 34600, `prompts ${total} > 34600`)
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
}
