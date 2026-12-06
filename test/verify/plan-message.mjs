/**
 * Спека 024, FR-002: блок «Чего не хватает» в сообщении этапа `plan`.
 *
 * Блок называет отсутствующие файлы плана и первые проблемы проверок, стоит
 * после формулировки задачи и до переменного хвоста: содержание блока переменное
 * и не должно ломать стабильный префикс (кеш провайдера). Нет причин — нет и
 * блока: сообщение полной спеки прежнее байт в байт.
 */

import assert from 'node:assert/strict'

import { buildStageMessage } from '../../lib/index.js'
import { specGaps } from '../../lib/router.js'

/** Фикстура сообщений: каталог 001-demo, тема 'Демо'. */
const FIXTURE = { specDir: 'context/spec/001-demo', topic: 'Демо', specsDir: 'context/spec' }

/** Причины в форме `specGaps`: `missing` — нет файлов, `problems` — провал tasks.md. */
const gapsOf = ({ missing = [], problems = [], hasTasks = true } = {}) => specGaps({
  missingPlan: missing,
  specProblems: [],
  tasksProblems: problems,
  hasSpec: true,
  hasTasks,
})

/**
 * Набор тестов: блок «Чего не хватает» сообщения plan.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  await test('AC-001: сообщение plan называет недостающие артефакты и проблемы проверок', async () => {
    const message = await buildStageMessage({
      ...FIXTURE,
      stage: 'plan',
      gaps: gapsOf({ missing: ['technical-considerations.md', 'tasks.md'], hasTasks: false }),
    })
    assert.match(message, /## Чего не хватает/)
    assert.match(message, /- technical-considerations\.md — нет файла/)
    assert.match(message, /- tasks\.md — нет файла/)
    // Блок — после формулировки задачи и до переменного хвоста (кеш префикса).
    const headAt = message.indexOf('## Чего не хватает')
    assert.ok(headAt > 0, 'нет блока «Чего не хватает»')
    assert.ok(message.indexOf('Тема: **Демо**') < headAt, 'блок попал до формулировки задачи')
    assert.ok(message.indexOf('\n---\nАргументы:') > headAt, 'блок попал после «Аргументы»')
    // Отсутствующие файлы идут раньше проблем проверок.
    const failed = await buildStageMessage({ ...FIXTURE, stage: 'plan', gaps: gapsOf({ missing: ['tasks.md'] }) })
    assert.match(failed, /- tasks\.md — нет файла/)
    const check = await buildStageMessage({
      ...FIXTURE,
      stage: 'plan',
      gaps: gapsOf({ problems: ['FR-004 не покрыт ни одним слайсом'] }),
    })
    assert.match(check, /- проверки: tasks\.md: FR-004 не покрыт ни одним слайсом/)
  })

  await test('AC-001: блок стоит после формулировки задачи и до «Аргументов»', async () => {
    // Границы блоков: шапка с темой (переменная строка тела) → блок → хвост.
    const message = await buildStageMessage({
      ...FIXTURE,
      stage: 'plan',
      topic: 'ТЕМА-МЕТКА',
      gaps: gapsOf({ missing: ['tasks.md'] }),
    })
    const topicAt = message.indexOf('Тема: **ТЕМА-МЕТКА**')
    const blockAt = message.indexOf('## Чего не хватает')
    const argsAt = message.indexOf('\n---\nАргументы:')
    assert.ok(topicAt >= 0, 'нет формулировки задачи в сообщении')
    assert.ok(blockAt > topicAt, `блок до формулировки задачи: ${topicAt} ≥ ${blockAt}`)
    assert.ok(argsAt > blockAt, `блок после «Аргументы»: ${blockAt} ≥ ${argsAt}`)
  })

  await test('AC-001: без причин блока нет, у build его нет никогда', async () => {
    const clean = await buildStageMessage({ ...FIXTURE, stage: 'plan', gaps: gapsOf() })
    // Старое сообщение plan без gaps — байт в байт то же, что и с пустыми gaps.
    assert.equal(clean, await buildStageMessage({ ...FIXTURE, stage: 'plan' }))
    assert.doesNotMatch(clean, /## Чего не хватает/)
    // Блок только у этапа plan: у build его не бывает даже с причинами.
    const build = await buildStageMessage({ ...FIXTURE, stage: 'build', gaps: gapsOf({ missing: ['tasks.md'] }) })
    assert.doesNotMatch(build, /## Чего не хватает/)
  })
}
