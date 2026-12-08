/**
 * Спека 024, FR-002: блок «Чего не хватает» в сообщении этапа `plan`.
 *
 * Блок называет отсутствующие файлы плана и первые проблемы проверок, стоит
 * после формулировки задачи и до переменного хвоста: содержание блока переменное
 * и не должно ломать стабильный префикс (кеш провайдера). Нет причин — нет и
 * блока: сообщение полной спеки прежнее байт в байт.
 */

import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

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

  await test('request.md: модуль разбора запроса и ответ в чате — только у plan', async () => {
    const message = await buildStageMessage({
      ...FIXTURE,
      stage: 'plan',
      topic: 'Задача Planfix 191213',
      requestFile: 'context/spec/001-demo/request.md',
    })
    assert.match(message, /## Текст пользователя к задаче/)
    assert.match(message, /context\/spec\/001-demo\/request\.md/)
    assert.match(message, /ответь по пунктам/)
    // Комментарий к задаче — не только «дополнение»: нужен перекрёстный разбор.
    assert.match(message, /перекрыва/)
    assert.match(message, /подтверждает/)
    // Ядро разрешает отвечать на вопросы пользователя, не выходя за этап.
    assert.match(message, /Вопросы о задаче,\s+плане, оценке/)
    // Без request.md модуль выключен: короткая тема лишних инструкций не тянет.
    assert.doesNotMatch(await buildStageMessage({ ...FIXTURE, stage: 'plan' }), /## Текст пользователя к задаче/)
  })

  await test('plan: инструкция «создай PROJECT.md» только когда файла нет', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-project-block-'))
    try {
      const without = await buildStageMessage({ ...FIXTURE, stage: 'plan', workspace: dir })
      assert.match(without, /создай `PROJECT\.md`/)
      await writeFile(path.join(dir, 'PROJECT.md'), '# Проект\n', 'utf8')
      const withFile = await buildStageMessage({ ...FIXTURE, stage: 'plan', workspace: dir })
      assert.doesNotMatch(withFile, /создай `PROJECT\.md`/)
      assert.match(withFile, /Если `PROJECT\.md` есть/)
      // Остальной plan не изменился по смыслу: шаги и формат ответа на месте.
      assert.match(withFile, /## Формат ответа/)
      assert.match(withFile, /✓ plan: done/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}
