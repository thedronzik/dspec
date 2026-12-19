/**
 * Спека 026, Slice 5 (FR-005): факт-first правила в промптах plan/build/verify,
 * гипотезы только на plan и с пометкой; механические проверки доказательств целы.
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import { checkReport } from '../../lib/checks.js'

export async function run({ test }) {
  await test('FR-005: план разрешает гипотезы с пометкой и требует проверки по коду', async () => {
    const plan = await readFile(new URL('../../prompts/plan.md', import.meta.url), 'utf8')
    assert.match(plan, /Гипотезы помечай «гипотеза» и проверяй по коду/)
    assert.match(plan, /непроверенное — не факт/)
    const kernel = await readFile(new URL('../../prompts/_kernel.md', import.meta.url), 'utf8')
    assert.match(kernel, /Гипотезы —\s+на анализе\/plan с пометкой/)
    assert.match(kernel, /не выдумывай файлы, API, конфиг и результаты/)
  })

  await test('FR-005: build и verify запрещают выдумывать файлы, API и вывод', async () => {
    const build = await readFile(new URL('../../prompts/build.md', import.meta.url), 'utf8')
    assert.match(build, /Перед правкой читай реальные файлы и строки/)
    assert.match(build, /не выдумывай файлы, API, конфиг и\s+вывод команд/)
    assert.match(build, /План разошёлся с кодом — `blocked`\/`GAP`, AC не подгоняй/)
    const verify = await readFile(new URL('../../prompts/verify.md', import.meta.url), 'utf8')
    assert.match(verify, /не выдумывай файлы, API и вывод; нет факта — `NOT TESTED`/)
    assert.match(verify, /PASS` — только с непустым доказательством|PASS` без доказательства запрещён/)
  })

  await test('FR-005: механические проверки доказательств не ослаблены', () => {
    const table = (status, evidence) => [
      '| FR | AC | Проверка | Доказательство | Статус |',
      '|---|---|---|---|---|',
      `| FR-001 | AC-001 | тест | ${evidence} | ${status} |`,
    ].join('\n')
    assert.equal(checkReport(table('PASS', '`node test` → OK')).ok, true)
    assert.equal(checkReport(table('PASS', '')).ok, false, 'PASS без доказательства прошёл')
    assert.equal(checkReport(table('FAIL', '')).ok, false, 'FAIL без описания прошёл')
  })

}
