/** Реестр долга приёмки: спеки, закрытые с открытыми AC. */

import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { collectAcceptanceDebt, debtText } from '../../lib/debt.js'
import { debtCommand } from '../../lib/commands/debt.js'

/** @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx */
export async function run({ test }) {
  await test('debt: собирает acceptanceDebt и не трогает закрытые без долга', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'dspec-debt-'))
    try {
      const root = path.join(workspace, 'context', 'spec')
      const withDebt = path.join(root, '001-a')
      const clean = path.join(root, '002-b')
      await mkdir(withDebt, { recursive: true })
      await mkdir(clean, { recursive: true })
      await writeFile(path.join(withDebt, 'state.json'), JSON.stringify({
        acceptanceDebt: ['AC-001', 'AC-002'],
        acceptedAt: '2026-12-07T10:00:00.000Z',
      }))
      await writeFile(path.join(clean, 'state.json'), JSON.stringify({ acceptanceDebt: null }))
      const debt = await collectAcceptanceDebt(workspace, 'context/spec')
      assert.deepEqual(debt.map((entry) => entry.spec), ['001-a'])
      assert.deepEqual(debt[0].acs, ['AC-001', 'AC-002'])
      const text = debtText(debt)
      assert.match(text, /001-a/)
      assert.match(text, /AC-001, AC-002/)
      assert.match(text, /\/dspec new/)
      const out = await debtCommand({ config: { specsDir: 'context/spec' } }, { workspace })
      assert.equal(out.kind, 'success')
      assert.match(out.text, /001-a/)
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  await test('debt: пустой реестр говорит, что долга нет', () => {
    assert.match(debtText([]), /Долга приёмки нет/)
  })
}
