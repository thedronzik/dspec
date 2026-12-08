/**
 * Общий разбор определений и заявок FR/AC (спека 020, FR-001, FR-003).
 * markdownDefinitions, markdownClaims и вырезание кода до разбора.
 */

import assert from 'node:assert/strict'

import { markdownClaims, markdownDefinitions, withoutCode } from '../../lib/markdown.js'
import { reportStatuses } from '../../lib/checks.js'

/** Номера в стабильном порядке — для deepEqual без зависимости от порядка Set. */
const frsOf = (text) => [...markdownDefinitions(text).frs]
const acsOf = (text) => [...markdownDefinitions(text).acs]

/**
 * Набор тестов: определения и заявки FR/AC только по грамматике определения.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  await test('markdownDefinitions: заголовок и начало строки — определение FR', () => {
    assert.deepEqual(frsOf('### FR-001 — Первое\n#### FR-002 — Второе'), ['FR-001', 'FR-002'])
    // Строка, начинающаяся с номера, — тоже определение, как в checkSpec.
    assert.deepEqual(frsOf('FR-003 — строка без решётки'), ['FR-003'])
    // Название файла с одним `#` и упоминание в середине строки — не определение.
    assert.deepEqual(frsOf('# FR-004 — это название файла'), [])
    assert.deepEqual(frsOf('см. FR-005 выше'), [])
  })

  await test('markdownDefinitions: критерий — пункт чек-листа или строка с AC-NNN', () => {
    const spec = [
      '- [ ] AC-001 — When a, then b.',
      '* [x] AC-002 — When a, then b.',
      'AC-003 — When a, then b.',
      '- заметка AC-004 без номера в начале строки.',
    ].join('\n')
    assert.deepEqual(acsOf(spec), ['AC-001', 'AC-002', 'AC-003'])
  })

  await test('markdownDefinitions: упоминание в прозе и таблице — не определение', () => {
    const spec = [
      'Требование FR-010 упомянуто в тексте, критерий AC-010 — тоже.',
      '',
      '| Спека | FR | AC |',
      '|-------|----|----|',
      '| 016 | FR-011 | AC-011 |',
    ].join('\n')
    assert.deepEqual(frsOf(spec), [])
    assert.deepEqual(acsOf(spec), [])
    assert.deepEqual(markdownClaims(spec), { frs: ['FR-010', 'FR-011'], acs: ['AC-010', 'AC-011'] })
  })

  await test('markdownDefinitions: инлайн-код и код-блок — упоминание, не определение', () => {
    const spec = [
      '### FR-001 — Есть определение',
      '`FR-020 — в инлайн-коде` не определение, `AC-020` тоже.',
      '',
      '```js',
      '### FR-021 — пример в код-блоке',
      'AC-021 — When пример, then пример.',
      '```',
      '',
      '~~~',
      '### FR-022 — другой вид ограды',
      '~~~',
      '',
      '- [ ] AC-001 — When a, then b.',
    ].join('\n')
    assert.deepEqual(frsOf(spec), ['FR-001'])
    assert.deepEqual(acsOf(spec), ['AC-001'])
    // Заявки тоже без кода: в обычном тексте отчёта номер в коде не участвует.
    assert.deepEqual(markdownClaims(spec), { frs: ['FR-001'], acs: ['AC-001'] })
  })

  await test('withoutCode: строки сохраняются, ограда с языком снимается', () => {
    const text = ['a `код` b', '```js', 'внутри', '```', 'после'].join('\n')
    assert.deepEqual(withoutCode(text), ['a  b', '', '', '', 'после'])
    assert.deepEqual(withoutCode(''), [''])
  })

  await test('markdownClaims: дубликаты схлопываются, порядок как в тексте', () => {
    const text = 'FR-003 и AC-002, снова FR-003, затем AC-001 и AC-002.'
    assert.deepEqual(markdownClaims(text), { frs: ['FR-003'], acs: ['AC-002', 'AC-001'] })
    assert.deepEqual(markdownClaims(''), { frs: [], acs: [] })
  })

  await test('markdownDefinitions: пустой и кривой вход не бросает', () => {
    for (const text of ['', undefined, null, 0]) {
      assert.deepEqual(frsOf(text), [])
      assert.deepEqual(acsOf(text), [])
    }
  })

  await test('reportStatuses: колонка «Результат» и статус без заголовка — тот же разбор, что у checkReport', () => {
    const resultColumn = [
      '| AC | Чем проверено | Результат |',
      '|----|---------------|-----------|',
      '| AC-001 | `node --test` | PASS |',
      '| AC-002 | ручная проверка | FAIL |',
      '| AC-003 | нет окружения | NOT TESTED |',
    ].join('\n')
    assert.deepEqual(reportStatuses(resultColumn), { fail: ['AC-002'], notTested: ['AC-003'] })

    const noHeader = [
      '| AC | Пункт |',
      '|----|-------|',
      '| AC-001 | PASS — `node --test` |',
      '| AC-002 | FAIL — ожидали 2, получили 3 |',
    ].join('\n')
    assert.deepEqual(reportStatuses(noHeader), { fail: ['AC-002'], notTested: [] })
  })

  await test('грамматика определений живёт только в lib/markdown.js', async () => {
    const { readFile } = await import('node:fs/promises')
    const checks = await readFile(new URL('../../lib/checks.js', import.meta.url), 'utf8')
    // checkSpec больше не держит своих FR_HEADING/FR_LINE: обе проверки идут
    // через общие frDefinitionOf/acDefinitionOf из markdown.js (FR-003).
    assert.doesNotMatch(checks, /FR_HEADING|FR_LINE\b/, 'в checks.js остались собственные регулярки FR')
    assert.match(checks, /markdownDefinitions/, 'checkSpec/checkTasks берут определения из markdown.js')
    assert.match(checks, /markdownClaims/, 'checkReportCoverage берёт заявки из markdown.js')
  })
}
