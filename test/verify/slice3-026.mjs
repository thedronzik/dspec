/**
 * Спека 026, Slice 3 (FR-003): финальная цитата — карточка из списка пунктов
 * (каждое уведомление с новой строки), алерт возврата в работу, пустые не
 * выводятся; формат остаётся Markdown без HTML и кастомных компонентов.
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import { formatSpecQuote } from '../../lib/status-ui.js'

export async function run({ test }) {
  await test('FR-003: цитата — карточка-список, каждое уведомление отдельным пунктом', () => {
    const quote = formatSpecQuote({
      spec: '026-card',
      stage: 'review',
      topic: 'карточка цитаты',
      next: '/dspec build',
      action: 'проверить артефакты',
      gates: { gate1: 'approved', gate1At: '2026-12-19', gate2: 'pending' },
      errors: ['первая', 'вторая'],
      warnings: ['риск'],
    })
    const lines = quote.split('\n')
    assert.equal(lines.length, 5)
    assert.ok(lines.every((line) => line.startsWith('> - ')), 'каждый пункт — элемент списка в цитате')
    assert.match(lines[0], /^> - \*\*◆ 026-card · review · карточка цитаты\*\*$/)
    assert.match(lines[1], /^> - ⛔ \*\*errors:\*\* 2 — первая \(\+1\)$/)
    assert.match(lines[2], /^> - 🚦 \*\*gates:\*\* G1 approved 2026-12-19 · G2 not open$/)
    assert.match(lines[3], /^> - ▶ \*\*next:\*\* \/dspec build — проверить артефакты$/)
    assert.match(lines[4], /^> - ⚠️ \*\*warnings:\*\* риск$/)
    assert.ok(!quote.includes('<'), 'цитата без HTML и кастомных элементов')
  })

  await test('FR-003: пустые уведомления не выводятся', () => {
    assert.equal(formatSpecQuote({ spec: '026-x', stage: 'draft' }), '> - **◆ 026-x · draft**')
    assert.equal(formatSpecQuote({ spec: '026-x', stage: 'ready', topic: '  ', errors: [] }), '> - **◆ 026-x · ready**')
    const onlyGates = formatSpecQuote({ gates: { gate1: 'pending', gate2: 'pending' } })
    assert.equal(onlyGates.split('\n').length, 2)
    assert.doesNotMatch(onlyGates, /errors|warnings|next/)
  })

  await test('FR-003: возврат в работу — алерт ⚠️ и жирный, next последним из шагов', () => {
    const quote = formatSpecQuote({
      spec: '026-fail',
      stage: 'review',
      next: 'вернуть в работу: /dspec <замечание>',
      action: '⚠️ **Вернуть в работу:** исправить AC-008: FAIL',
      gates: { gate1: 'approved', gate1At: '2026-12-19', gate2: 'pending' },
      warnings: ['риск'],
      note: '✓ build: done',
    })
    assert.match(quote, /^> - ⚠️ \*\*next:\*\* вернуть в работу: \/dspec <замечание> — ⚠️ \*\*Вернуть в работу:\*\* исправить AC-008: FAIL$/m)
    // Алертный next — последний пункт, после warnings; без алерта его нет.
    const lines = quote.split('\n')
    assert.ok(lines.findIndex((line) => line.includes('**next:**')) > lines.findIndex((line) => line.includes('**gates:**')))
    assert.ok(lines.findIndex((line) => line.includes('**next:**')) > lines.findIndex((line) => line.includes('**warnings:**')))
    assert.ok(lines[lines.length - 1].includes('**next:**'), 'алертный next — последняя строка даже при note')
    assert.ok(lines.findIndex((line) => line.includes('**next:**')) > lines.findIndex((line) => line.includes('✓ build: done')))
    assert.doesNotMatch(formatSpecQuote({ spec: '026-ok', stage: 'review', next: '/dspec accept' }), /⚠️ \*\*next/)
  })

  await test('FR-003: правило цитаты в _kernel.md описывает карточку-список', async () => {
    const kernel = await readFile(new URL('../../prompts/_kernel.md', import.meta.url), 'utf8')
    assert.match(kernel, /> - \*\*подпись:\*\*/)
    assert.match(kernel, /⛔ errors/)
    assert.match(kernel, /⚠️[^\n]*возврат/i)
    // Богатый интерфейс остаётся в панели: светофор и кнопки на месте.
    const client = await readFile(new URL('../../client.js', import.meta.url), 'utf8')
    assert.match(client, /STAGE_TONE/)
    assert.match(client, /action\.accept/)
  })
}
