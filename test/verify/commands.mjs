/**
 * Команды: диалоги accept/settings и починка на битой спеке.
 * apply с userQuestions: build на битой спеке, accept с NOT TESTED, settings show.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { apply, parseSettingsArg } from '../../lib/index.js'
import { acceptanceNote, gateChoice, gateQuestions, manualTestsPrompt } from '../../lib/repair.js'

/**
 * Набор тестов: apply с userQuestions: build на битой спеке, accept с NOT TESTED, settings show.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({ test }) {
  await test('build на битой спеке: проблемы и предложение починки', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-build-'))
    try {
      const specDir = path.join(dir, 'context', 'spec', '001-demo')
      await mkdir(specDir, { recursive: true })
      await writeFile(path.join(specDir, 'functional-spec.md'), [
        '# Спека',
        '### FR-001 — Первое',
        '- [ ] AC-001 — без формы критерия.',
      ].join('\n'))
      await writeFile(path.join(specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n  - [ ] T-001 — y [Agent: coder]\n')
      await mkdir(path.join(dir, '.dspec'), { recursive: true })
      await writeFile(path.join(dir, '.dspec', 'state.json'), JSON.stringify({ spec: '001-demo', stage: 'sliced' }))

      let handler
      let delivered = ''
      const ctx = {
        get: (name) => (name === 'userQuestions'
          ? { ask: async () => ({ answers: [{ id: 'repair', selected: ['исправить сейчас'] }] }) }
          : undefined),
        effect: () => () => {},
        on: () => {},
        inject: () => {},
        systemPrompt: { section: () => {} },
        commands: { register: (definition) => { handler = definition.handler } },
      }
      apply(ctx, {})

      const out = await handler({
        rawInput: 'build',
        agent: {
          session: { header: { cwd: dir } },
          followup: async (message) => {
            delivered = JSON.stringify(message)
            return true
          },
        },
      })
      assert.equal(out.kind, 'success', out.text)
      assert.match(out.text, /AC-001: нет формы When/)
      assert.match(out.text, /снова \/dspec build/)
      assert.match(delivered, /Починка артефактов/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('gateQuestions/gateChoice/manualTestsPrompt: варианты приёмки', () => {
    const questions = gateQuestions()
    assert.equal(questions[0].id, 'gate')
    assert.deepEqual(questions[0].options.map((option) => option.label), [
      'провести ручные проверки',
      'принять с замечаниями',
      'вернуться к работам',
      'отмена',
    ])
    const answer = (label) => ({ answers: [{ id: 'gate', selected: [label] }] })
    assert.equal(gateChoice(answer('провести ручные проверки')), 'manual')
    assert.equal(gateChoice(answer('принять с замечаниями')), 'accept')
    assert.equal(gateChoice(answer('вернуться к работам')), 'build')
    assert.equal(gateChoice(answer('отмена')), undefined)
    assert.equal(gateChoice(undefined), undefined)

    const prompt = manualTestsPrompt({ specDir: 'context/spec/001-demo', open: ['AC-019: NOT TESTED'] })
    assert.match(prompt, /AC-019/)
    assert.match(prompt, /ask_user_question/)
    assert.match(prompt, /DSPEC_DONE: manual-tests/)

    assert.match(acceptanceNote(['AC-019: NOT TESTED'], new Date('2026-12-03T10:00:00Z')), /Принято с замечаниями: AC-019: NOT TESTED, 2026-12-03/)
  })

  await test('accept с NOT TESTED: диалог и «принять с замечаниями»', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-accept-'))
    try {
      const specDir = path.join(dir, 'context', 'spec', '001-demo')
      await mkdir(specDir, { recursive: true })
      await writeFile(path.join(specDir, 'functional-spec.md'), [
        '# Спека',
        '- **Status:** Draft',
        '### FR-001 — Первое',
        '- [ ] AC-001 — When a, then b.',
        '- [ ] AC-002 — When c, then d.',
      ].join('\n'))
      await writeFile(path.join(specDir, 'tasks.md'), '- [x] **Slice 1: x [FR-001]**\n  - [x] T-001 — y [Agent: coder]\n')
      await writeFile(path.join(specDir, 'verification-report.md'), [
        '# Verification Report',
        '| FR | AC | Проверка | Доказательство | Статус |',
        '|---|---|---|---|---|',
        '| FR-001 | AC-001 | тест | `node test` → OK | PASS |',
        '| FR-001 | AC-002 | глазами | — | NOT TESTED |',
      ].join('\n'))
      await mkdir(path.join(dir, '.dspec'), { recursive: true })
      await writeFile(path.join(dir, '.dspec', 'state.json'), JSON.stringify({ spec: '001-demo', stage: 'verified' }))

      let handler
      const ctx = {
        get: (name) => (name === 'userQuestions'
          ? { ask: async () => ({ answers: [{ id: 'gate', selected: ['принять с замечаниями'] }] }) }
          : undefined),
        effect: () => () => {},
        on: () => {},
        inject: () => {},
        systemPrompt: { section: () => {} },
        commands: { register: (definition) => { handler = definition.handler } },
      }
      apply(ctx, {})
      const out = await handler({
        rawInput: 'accept',
        agent: { session: { header: { cwd: dir } }, followup: async () => true },
      })
      assert.equal(out.kind, 'success', out.text)
      assert.match(out.text, /Спека закрыта/)
      const spec = await readFile(path.join(specDir, 'functional-spec.md'), 'utf8')
      assert.match(spec, /Status:\**\s*Completed/)
      const report = await readFile(path.join(specDir, 'verification-report.md'), 'utf8')
      assert.match(report, /Принято с замечаниями.*AC-002/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('settings show не спрашивает, пустой settings спрашивает; таблица с дефолтами', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-settings-'))
    try {
      let asks = 0
      let handler
      const ctx = {
        get: (name) => (name === 'userQuestions'
          ? { ask: async () => { asks += 1; return { answers: [{ id: 'change', selected: ['только посмотреть'] }] } } }
          : undefined),
        effect: () => () => {},
        on: () => {},
        inject: () => {},
        systemPrompt: { section: () => {} },
        commands: { register: (definition) => { handler = definition.handler } },
      }
      apply(ctx, {})
      const agent = { session: { header: { cwd: dir } }, followup: async () => true }

      const shown = await handler({ rawInput: 'settings show', agent })
      assert.equal(shown.kind, 'success')
      assert.equal(asks, 0, 'show не должен спрашивать')

      const asked = await handler({ rawInput: 'settings', agent })
      assert.equal(asked.kind, 'success')
      assert.equal(asks, 1, 'пустой settings должен спросить')

      const saved = await handler({ rawInput: 'settings review=blocking', agent })
      assert.match(saved.text, /\| evidence \| required \|/, 'таблица должна показывать дефолты')
      assert.match(saved.text, /review: advisory → blocking/)
      assert.ok(parseSettingsArg('constructor=5').error !== undefined, 'наследуемые ключи запрещены')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}
