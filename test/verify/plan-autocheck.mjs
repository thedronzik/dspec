/**
 * Спека 028: точечный ремонт плана и один авторемонт после хода модели.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { apply } from '../../lib/index.js'
import { checkSpec } from '../../lib/checks.js'
import { createPlanAutocheck, planAutocheckStep } from '../../lib/plan-autocheck.js'
import { buildStageMessage } from '../../lib/stage-message.js'

const SPEC = '# Functional Specification: Экспорт\n\n### FR-001 — Экспорт\n- [ ] AC-001 — When нажата кнопка, then файл сохранён.\n'
const BAD_TASKS = '- [ ] **Slice 1: экспорт [FR-001]**\n  - [ ] T-001 — Реализовать экспорт [Agent: coder]\n'
const GOOD_TASKS = `${BAD_TASKS}  - [ ] T-002 — Тест: проверить экспорт [Agent: coder]\n`

function promptText(message) {
  if (typeof message === 'string') return message
  const content = Array.isArray(message?.content) ? message.content : []
  return content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('\n')
}

async function waitFor(predicate, label) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  throw new Error(`не дождались: ${label}`)
}

async function workspaceWithActive(prefix, files = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  const specDir = path.join(dir, 'context', 'spec', '001-demo')
  await mkdir(specDir, { recursive: true })
  await mkdir(path.join(dir, '.dspec', 'sessions'), { recursive: true })
  await writeFile(path.join(specDir, 'functional-spec.md'), files.spec ?? SPEC)
  if (files.tasks !== undefined) await writeFile(path.join(specDir, 'tasks.md'), files.tasks)
  if (files.tech !== false) await writeFile(path.join(specDir, 'technical-considerations.md'), '# Tech\n')
  await writeFile(path.join(dir, '.dspec', 'sessions', 'sess.json'), JSON.stringify({ spec: '001-demo' }))
  return { dir, specDir }
}

function hostFor(dir) {
  let handler
  const listeners = new Map()
  const delivered = []
  const ctx = {
    get: (name) => (name === 'userQuestions'
      ? { ask: async () => { throw new Error('вопрос пользователю не должен задаваться') } }
      : undefined),
    effect: () => () => {},
    on: (name, listener) => { listeners.set(name, listener); return () => listeners.delete(name) },
    inject: () => {},
    systemPrompt: { section: () => {} },
    commands: { register: (definition) => { handler = definition.handler } },
  }
  apply(ctx, {})
  const agent = {
    session: { header: { id: 'sess', cwd: dir } },
    followup: async (message) => { delivered.push(message); return true },
  }
  return {
    run: (rawInput) => handler({ rawInput, agent }),
    delivered,
    emit: (name, ...args) => listeners.get(name)?.(...args),
  }
}

/**
 * Набор тестов чистой логики и интеграции plan.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  await test('AC-002: plan-промпт содержит явный критерий и пример тест-задачи', async () => {
    const message = await buildStageMessage({ stage: 'plan', specDir: 'context/spec/001-demo', topic: 'Демо', specsDir: 'context/spec' })
    assert.match(message, /`\[Agent: reviewer\]` или название с «тест»\/«test» либо начинающееся с «Тест», «Проверить», «Проверка»/)
    assert.match(message, /T-002 — Проверить на тестовом контуре: миграция \[Agent: coder\]/)
  })

  await test('AC-007/AC-008: plan требует задавать продуктовые вопросы, маркер держит draft', async () => {
    const message = await buildStageMessage({ stage: 'plan', specDir: 'context/spec/001-demo', topic: 'Демо', specsDir: 'context/spec' })
    assert.match(message, /не следуют из задачи/)
    assert.match(message, /ask_user_question/)
    assert.match(message, /\[NEEDS CLARIFICATION: …\]/)
    const clean = '# Functional Specification: Демо\n\n### FR-001 — Демо\n- [ ] AC-001 — When да, then нет.\n'
    assert.equal(checkSpec(clean).ok, true)
    const open = checkSpec(`${clean}\n[NEEDS CLARIFICATION: какой лимит?]\n`)
    assert.equal(open.ok, false)
    assert.ok(open.problems.some((problem) => /открытые вопросы/.test(problem)))
  })

  await test('AC-006: переходы pass/repair/stop и лимит одного авторемонта', () => {
    assert.deepEqual(planAutocheckStep({ ok: true, attempts: 0 }), { action: 'pass', attempts: 0 })
    assert.deepEqual(planAutocheckStep({ ok: false, attempts: 0 }), { action: 'repair', attempts: 1 })
    assert.deepEqual(planAutocheckStep({ ok: false, attempts: 1 }), { action: 'stop', attempts: 1 })
  })

  await test('AC-005/AC-006: контроллер сам ремонтирует один раз и останавливается', async () => {
    let result = { ok: false, problems: ['слайс без тест-задачи'] }
    const repairs = []
    const reports = []
    const auto = createPlanAutocheck({
      check: async () => result,
      repair: async (task, problems) => { repairs.push(problems); return true },
      report: async (task, problems) => { reports.push(problems) },
    })
    auto.schedule('sess', { agent: {}, specDir: 'x' })
    const first = await auto.handleTurnEnd('sess')
    assert.equal(first.action, 'repair')
    assert.equal(repairs.length, 1)
    result = { ok: true, problems: [] }
    const passed = await auto.handleTurnEnd('sess')
    assert.equal(passed.action, 'pass')
    assert.equal(auto.size(), 0)

    result = { ok: false, problems: ['осталось'] }
    auto.schedule('sess', { agent: {}, specDir: 'x' })
    assert.equal((await auto.handleTurnEnd('sess')).action, 'repair')
    assert.equal((await auto.handleTurnEnd('sess')).action, 'stop')
    assert.equal(repairs.length, 2)
    assert.deepEqual(reports, [['осталось']])
    assert.equal((await auto.handleTurnEnd('sess')).action, 'none')
    assert.equal(auto.size(), 0)

    auto.schedule('sess', { agent: {}, specDir: 'x' })
    assert.equal(auto.peek('sess').attempts, 0, 'новый plan не сбросил счётчик')
    auto.cancel('sess')
    assert.equal(auto.size(), 0)
  })

  await test('AC-003: план с существующими файлами и одной механической проблемой шлёт точечный ремонт', async () => {
    const { dir } = await workspaceWithActive('dspec-028-repair-', { tasks: BAD_TASKS })
    try {
      const host = hostFor(dir)
      const out = await host.run('plan')
      assert.equal(out.kind, 'success', out.text)
      assert.match(out.text, /отправлен точечный ремонт/)
      assert.match(out.text, /без тест-задачи/)
      assert.doesNotMatch(out.text, /Чего не хватает/)
      assert.equal(host.delivered.length, 1)
      const prompt = promptText(host.delivered[0])
      assert.match(prompt, /# Починка артефактов/)
      assert.match(prompt, /слайс «экспорт» без тест-задачи/)
      assert.doesNotMatch(prompt, /# Этап plan/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-004: без файлов или с замечанием план остаётся полным', async () => {
    const missing = await workspaceWithActive('dspec-028-missing-', { tasks: undefined })
    try {
      const host = hostFor(missing.dir)
      const out = await host.run('plan')
      assert.equal(out.kind, 'success', out.text)
      assert.match(out.text, /Чего не хватает/)
      assert.match(promptText(host.delivered[0]), /# Этап plan/)
    } finally {
      await rm(missing.dir, { recursive: true, force: true })
    }
    const note = await workspaceWithActive('dspec-028-note-', { tasks: BAD_TASKS })
    try {
      const host = hostFor(note.dir)
      const out = await host.run('plan исправить')
      assert.equal(out.kind, 'success', out.text)
      const prompt = promptText(host.delivered[0])
      assert.match(prompt, /# Этап plan/)
      assert.match(prompt, /замечание к плану: исправить/)
    } finally {
      await rm(note.dir, { recursive: true, force: true })
    }
  })

  await test('AC-005: после хода модели проблема запускает один авторемонт, затем ready', async () => {
    const { dir, specDir } = await workspaceWithActive('dspec-028-auto-', { tasks: BAD_TASKS })
    try {
      const host = hostFor(dir)
      await host.run('plan')
      assert.equal(host.delivered.length, 1)
      host.emit('session/event', { id: 'sess' }, { type: 'turn/end' })
      await waitFor(() => host.delivered.length === 2, 'автоматический ремонт не отправлен')
      assert.match(promptText(host.delivered[1]), /# Починка артефактов/)
      await writeFile(path.join(specDir, 'tasks.md'), GOOD_TASKS)
      host.emit('session/event', { id: 'sess' }, { type: 'turn/end' })
      await new Promise((resolve) => setTimeout(resolve, 10))
      assert.equal(host.delivered.length, 2, 'после успеха отправлен лишний промпт')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-006: после одного авторемонта цикл останавливается, новый plan сбрасывает лимит', async () => {
    const { dir } = await workspaceWithActive('dspec-028-stop-', { tasks: BAD_TASKS })
    try {
      const host = hostFor(dir)
      await host.run('plan')
      host.emit('session/event', { id: 'sess' }, { type: 'turn/end' })
      await waitFor(() => host.delivered.length === 2, 'авторемонт не отправлен')
      host.emit('session/event', { id: 'sess' }, { type: 'turn/end' })
      await waitFor(() => host.delivered.length === 3, 'итоговое сообщение о проблемах не отправлено')
      assert.match(promptText(host.delivered[2]), /не прошли после автоматического ремонта/)
      host.emit('session/event', { id: 'sess' }, { type: 'turn/end' })
      await new Promise((resolve) => setTimeout(resolve, 10))
      assert.equal(host.delivered.length, 3, 'цикл не остановился')
      await host.run('plan')
      assert.equal(host.delivered.length, 4)
      host.emit('session/event', { id: 'sess' }, { type: 'turn/end' })
      await waitFor(() => host.delivered.length === 5, 'новый plan не сбросил лимит')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}
