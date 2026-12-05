/**
 * Команды: диалоги accept/settings и починка на битой спеке.
 * apply с userQuestions: build на битой спеке, accept с NOT TESTED, settings show.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { apply, parseSettingsArg, DEFAULTS } from '../../lib/index.js'
import { deriveStage, readSessionState } from '../../lib/state.js'
import { artifactsHash } from '../../lib/approval.js'
import { createCommandContext } from '../../lib/commands/context.js'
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
      await writeFile(path.join(dir, '.dspec', 'state.json'), JSON.stringify({ spec: '001-demo', stage: 'ready' }))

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
    assert.match(prompt, /✓ manual-tests: done/)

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
      await writeFile(path.join(dir, '.dspec', 'state.json'), JSON.stringify({ spec: '001-demo', stage: 'review' }))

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
      // AC-004, AC-005: правка после приёмки возвращает в ready, снимает
      // Status: Completed и помечает отчёт устаревшим (отдельной стадии нет).
      const reopened = await handler({
        rawInput: 'поправить AC-001',
        agent: { session: { header: { cwd: dir } }, followup: async () => true },
      })
      assert.equal(reopened.kind, 'success', reopened.text)
      assert.match(await readFile(path.join(specDir, 'functional-spec.md'), 'utf8'), /Status:\**\s*Draft/)
      const state = JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8'))
      assert.equal(state.stage, 'ready')
      assert.equal('approvalHash' in state, false, 'одобрение сброшено')
      assert.equal(typeof state.reportStaleAt, 'string', 'старый отчёт помечен устаревшим')
      assert.equal(state.cr.length, 1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('FR-001: switch туда-обратно через две сессии сохраняет стадию и одобрение спеки', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-switch-'))
    try {
      const specDir = path.join(dir, 'context', 'spec', '010-closed-demo')
      const otherDir = path.join(dir, 'context', 'spec', '013-other-demo')
      await mkdir(specDir, { recursive: true })
      await mkdir(otherDir, { recursive: true })
      await writeFile(path.join(specDir, 'functional-spec.md'), '# Спека\n\n- **Status:** Completed\n')
      await writeFile(path.join(otherDir, 'functional-spec.md'), '# Спека\n\n- **Status:** Draft\n')
      // Рабочее состояние целевой спеки: закрыта и принята.
      await writeFile(path.join(specDir, 'state.json'), JSON.stringify({
        stage: 'completed',
        approvedAt: '2026-12-01T09:00:00.000Z',
        acceptedAt: '2026-12-03T15:00:00.000Z',
        cr: [{ id: 'CR-001', text: 'правка', at: '2026-12-01T09:30:00.000Z' }],
        mode: 'quick',
      }))
      await mkdir(path.join(dir, '.dspec', 'sessions'), { recursive: true })
      await writeFile(
        path.join(dir, '.dspec', 'sessions', 'session-a.json'),
        JSON.stringify({ spec: '010-closed-demo', session: { id: 'session-a', name: 'A' } }),
      )

      const handlers = {}
      const ctx = {
        get: () => undefined,
        effect: () => () => {},
        on: () => {},
        inject: () => {},
        systemPrompt: { section: () => {} },
        commands: { register: (definition) => { handlers[definition.name] = definition.handler } },
      }
      apply(ctx, {})
      const handler = handlers.dspec
      assert.equal(typeof handler, 'function')
      const agent = (id) => ({ session: { header: { id, cwd: dir } }, followup: async () => true })

      // Переключение на другую спеку и обратно — разными сессиями.
      const toOther = await handler({ rawInput: 'switch 013', agent: agent('session-a') })
      assert.equal(toOther.kind, 'success', toOther.text)
      assert.match(toOther.text, /013-other-demo/)
      const back = await handler({ rawInput: 'switch 010', agent: agent('session-b') })
      assert.equal(back.kind, 'success', back.text)
      assert.match(back.text, /010-closed-demo/)
      const backA = await handler({ rawInput: 'switch 010', agent: agent('session-a') })
      assert.equal(backA.kind, 'success', backA.text)

      // Рабочее состояние целевой спеки пережило переключения.
      const saved = JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8'))
      // Старое completed при чтении мигрировано в done, даты и CR не потеряны.
      assert.equal(saved.stage, 'done')
      assert.equal(saved.approvedAt, '2026-12-01T09:00:00.000Z')
      assert.equal(saved.acceptedAt, '2026-12-03T15:00:00.000Z')
      assert.equal(saved.mode, 'quick')
      assert.equal(saved.cr.length, 1)
      // Чужая спека получила только свой указатель, без чужих одобрений.
      const other = JSON.parse(await readFile(path.join(otherDir, 'state.json'), 'utf8'))
      assert.equal(other.approvedAt, undefined)
      assert.equal(other.acceptedAt, undefined)

      // Панель и /dspec читают то же состояние: стадия и гейты не теряются.
      const config = { stateFile: '.dspec/state.json', specsDir: 'context/spec' }
      const state = await readSessionState(dir, config, 'session-a')
      assert.equal(state.spec, '010-closed-demo')
      assert.equal(state.stage, 'done')
      assert.equal(state.approvedAt, '2026-12-01T09:00:00.000Z')
      assert.equal(state.acceptedAt, '2026-12-03T15:00:00.000Z')
      assert.equal(await deriveStage(specDir, state), 'done')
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

  await test('build после switch: продолжает с сохранённой стадии и доставляет промпт', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-build-switch-'))
    try {
      const specDir = path.join(dir, 'context', 'spec', '001-demo')
      await mkdir(specDir, { recursive: true })
      await writeFile(path.join(specDir, 'functional-spec.md'), [
        '# Спека',
        '### FR-001 — Первое',
        '- [ ] AC-001 — When a, then b.',
      ].join('\n'))
      await writeFile(path.join(specDir, 'technical-considerations.md'), '# Tech\n')
      await writeFile(path.join(specDir, 'tasks.md'), '- [ ] **Slice 1: работа [FR-001]**\n  - [ ] T-001 — работа [Agent: coder]\n')
      // Рабочее состояние живёт в каталоге спеки; сессия — только указатель.
      // Старое approved читается как working: работа идёт, Г1 одобрен.
      await writeFile(path.join(specDir, 'state.json'), JSON.stringify({
        stage: 'approved',
        approvedAt: '2026-12-05T10:00:00.000Z',
        approvalHash: await artifactsHash(specDir),
      }))
      await mkdir(path.join(dir, '.dspec', 'sessions'), { recursive: true })
      await writeFile(path.join(dir, '.dspec', 'sessions', 'sess.json'), JSON.stringify({
        spec: '001-demo',
        session: { id: 'sess', name: 'Переключение' },
      }))

      let handler
      let delivered = ''
      const ctx = {
        get: () => undefined,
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
          session: { header: { id: 'sess', cwd: dir } },
          followup: async (message) => { delivered = JSON.stringify(message); return true },
        },
      })
      assert.equal(out.kind, 'success', out.text)
      assert.match(out.text, /Запущено \(001-demo\)/)
      assert.doesNotMatch(out.text, /одобрение сброшено/, 'сохранённое одобрение не теряется')
      assert.match(delivered, /Этап build/)
      // FR-001, AC-003: в цитате — стадия, отдельного статуса нет; документный
      // `Status: Draft` из шапки артефакта туда не попадает.
      // Сообщение доставляется JSON-строкой: проверяем по экранированному тексту.
      assert.match(delivered, /\\n> \*\*stage\*\* working/)
      assert.doesNotMatch(delivered, /\\n> \*\*status\*\*/)
      assert.match(delivered, /◆ 001-demo · working/)
      // T-006: цитата строится по стадии спеки, без вызова статусов и без спека-статуса.
      const source = await readFile(new URL('../../lib/commands/spec.js', import.meta.url), 'utf8')
      const quoteAt = source.indexOf('specQuote: formatSpecQuote({')
      assert.ok(quoteAt > 0, 'нет цитаты в runStage')
      const quote = source.slice(quoteAt, source.indexOf('})', quoteAt))
      assert.match(quote, /stage: specStage,/)
      assert.equal(/status:/.test(quote), false, 'в цитату вернулась строка статуса')
      assert.equal(/scenario/.test(quote), false, 'в цитату вернулся сценарный статус')
      assert.equal(/specStatusAt/.test(quote), false, 'в строку статуса цитаты попал документный Status')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('new в новой сессии: имя из темы, существующее имя не перезаписывается', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-new-name-'))
    try {
      let handler
      const ctx = {
        get: () => undefined,
        effect: () => () => {},
        on: () => {},
        inject: () => {},
        systemPrompt: { section: () => {} },
        commands: { register: (definition) => { handler = definition.handler } },
      }
      apply(ctx, {})
      // Новая сессия без заголовка: имя должно появиться из темы.
      const out = await handler({
        rawInput: 'new Панель статуса',
        agent: {
          session: { header: { id: 'fresh', cwd: dir } },
          followup: async () => true,
        },
      })
      assert.equal(out.kind, 'success', out.text)
      const pointer = JSON.parse(await readFile(path.join(dir, '.dspec', 'sessions', 'fresh.json'), 'utf8'))
      assert.equal(pointer.session.name, 'Панель статуса')
      // Повторная команда без заголовка не затирает сохранённое имя сессии.
      await handler({
        rawInput: 'switch 001',
        agent: { session: { header: { id: 'fresh', cwd: dir } }, followup: async () => true },
      })
      const afterSwitch = JSON.parse(await readFile(path.join(dir, '.dspec', 'sessions', 'fresh.json'), 'utf8'))
      assert.equal(afterSwitch.session.name, 'Панель статуса')
      // Повторный new без заголовка тоже не перезаписывает сохранённое имя.
      await handler({
        rawInput: 'new Другая тема',
        agent: { session: { header: { id: 'fresh', cwd: dir } }, followup: async () => true },
      })
      const afterNew = JSON.parse(await readFile(path.join(dir, '.dspec', 'sessions', 'fresh.json'), 'utf8'))
      assert.equal(afterNew.session.name, 'Панель статуса')
      // AC-008: сессию находят по сохранённому имени.
      const commandContext = createCommandContext({ ctx: { get: () => undefined }, config: { ...DEFAULTS } })
      const resolved = await commandContext.resolveSession({
        agent: { session: { header: { id: 'unknown-id', title: 'Панель статуса' } } },
      }, dir)
      assert.equal(resolved.id, 'fresh')
      // AC-009: заголовок сессии сильнее темы и не перезаписывается.
      await handler({
        rawInput: 'new Другая тема',
        agent: {
          session: { header: { id: 'named', cwd: dir, title: 'Мой заголовок' } },
          followup: async () => true,
        },
      })
      const named = JSON.parse(await readFile(path.join(dir, '.dspec', 'sessions', 'named.json'), 'utf8'))
      assert.equal(named.session.name, 'Мой заголовок')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}
