/**
 * Контракт ответа: схема блоков, цитата и итоговая строка проверяются
 * механически, а не только просьбой в промпте.
 */

import assert from 'node:assert/strict'

import { checkResponse } from '../../lib/index.js'

/** Валидный ответ build: итог, свой блок, проверка, цитата и done. */
const VALID = [
  '## Итог',
  'Прогресс: слайсы 1/1, задачи 1/1, FR 1, AC 1',
  'Сделано.',
  '',
  '## Изменения',
  '- `lib/x.js`',
  '',
  '## Проверка',
  '| Что проверено | Чем | Факт |',
  '|---|---|---|',
  '| AC-001 | `node test` | OK |',
  '',
  '> ◆ 001-demo · working · Демо',
  '> **gates** Г1',
  '✓ build: done',
].join('\n')

/**
 * Набор тестов: валидный ответ и типовые поломки.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  await test('checkResponse: валидный ответ build проходит', () => {
    assert.deepEqual(checkResponse(VALID, { stage: 'build', progress: 'Прогресс: слайсы 1/1' }), { ok: true, problems: [] })
  })

  await test('checkResponse: нет таблицы проверки, блока этапа и итоговой строки', () => {
    const result = checkResponse('## Итог\n\nСделано.\n\n> ◆ 001-demo · working · Демо', { stage: 'build' })
    assert.equal(result.ok, false)
    assert.match(result.problems.join('; '), /## Изменения/)
    assert.match(result.problems.join('; '), /Что проверено/)
    assert.match(result.problems.join('; '), /build: done/)
  })

  await test('checkResponse: прогресс и заготовки проверяются', () => {
    const noProgress = checkResponse(VALID.replace('Прогресс: слайсы 1/1, задачи 1/1, FR 1, AC 1', 'Прогресс: нет'), { stage: 'build', progress: 'Прогресс: слайсы 1/1' })
    assert.match(noProgress.problems.join('; '), /нет строки/)
    const placeholders = checkResponse(VALID.replace('Сделано.', 'Сделано {{TODO}}.'), { stage: 'build' })
    assert.match(placeholders.problems.join('; '), /заготовки/)
  })
}
