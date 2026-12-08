/** Handoff и предупреждение при смене спеки: новый чат вместо истории. */

import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { DEFAULTS } from '../../lib/index.js'
import { createCommandContext } from '../../lib/commands/context.js'
import { handoffCommand } from '../../lib/commands/handoff.js'
import { switchCommand } from '../../lib/commands/spec.js'

const SPEC_A = [
  '# Functional Specification: Экспорт',
  '',
  '- **Status:** Draft',
  '',
  '## Why',
  '',
  'Нужен экспорт заказов.',
  '',
  'FR-001 — экспорт.',
  'AC-001 — When вызван, then работает.',
  '- Вопрос? [NEEDS CLARIFICATION: какой формат по умолчанию]',
  '',
].join('\n')

const TASKS_A = [
  '- [ ] **Slice 1: CSV [FR-001]**',
  '  - [ ] T-001 — сделать [Agent: coder]',
  '  - [ ] T-002 — тест [Agent: reviewer]',
  '',
].join('\n')

/** @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx */
export async function run({ test, tmp }) {
  await test('switch: предупреждение оставшейся истории и /dspec handoff', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'dspec-switch-guard-'))
    try {
      for (const [dir, title] of [['001-a', 'A'], ['002-b', 'B']]) {
        const specDir = path.join(workspace, 'context', 'spec', dir)
        await mkdir(specDir, { recursive: true })
        await writeFile(path.join(specDir, 'functional-spec.md'), `# Functional Specification: ${title}\n\n- **Status:** Draft\n`)
      }
      const context = createCommandContext({ ctx: { get: () => undefined }, config: { ...DEFAULTS } })
      const session = { id: 's1', name: 'S1' }
      const first = await switchCommand(context, { workspace, session, rest: '001' })
      assert.equal(first.kind, 'success', first.text)
      assert.doesNotMatch(first.text, /История прошлой спеки/)
      const second = await switchCommand(context, { workspace, session, rest: '002' })
      assert.equal(second.kind, 'success', second.text)
      assert.match(second.text, /История прошлой спеки остаётся/)
      assert.match(second.text, /\/dspec handoff/)
      // Перед уходом со спеки handoff пишется автоматически.
      const auto = await readFile(path.join(workspace, 'context', 'spec', '001-a', 'handoff.md'), 'utf8')
      assert.match(auto, /# Handoff: A/)
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  await test('handoff: карточка спеки пишется в каталог и не тянет историю', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'dspec-handoff-'))
    try {
      const specDir = path.join(workspace, 'context', 'spec', '001-a')
      await mkdir(specDir, { recursive: true })
      await writeFile(path.join(specDir, 'functional-spec.md'), SPEC_A)
      await writeFile(path.join(specDir, 'tasks.md'), TASKS_A)
      const context = createCommandContext({ ctx: { get: () => undefined }, config: { ...DEFAULTS } })
      await switchCommand(context, { workspace, session: { id: 's1', name: 'S1' }, rest: '001' })
      const result = await handoffCommand(context, { workspace, session: { id: 's1', name: 'S1' } })
      assert.equal(result.kind, 'success', result.text)
      assert.match(result.text, /001-a\/handoff\.md/)
      const text = await readFile(path.join(specDir, 'handoff.md'), 'utf8')
      assert.match(text, /# Handoff: Экспорт/)
      assert.match(text, /FR 1, AC 1, слайсов 1/)
      assert.match(text, /Открытые вопросы:\*\* какой формат по умолчанию/)
      assert.match(text, /Историю прошлой сессии не тяни/)
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })
}
