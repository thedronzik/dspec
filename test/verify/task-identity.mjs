/**
 * Задача из ЦРМ: имя каталога `<ID>-<english-slug>`, заголовок сессии
 * `<ID> - <название задачи>`, отложенное переименование и безопасная ссылка.
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  applyPendingTaskIdentity,
  pendingTaskFromArgs,
  provisionalTaskName,
  rememberTaskIdentity,
  taskDirectoryName,
  taskTitle,
} from '../../lib/task-identity.js'
import { listSpecs } from '../../lib/state.js'
import { statusPayload } from '../../lib/status-ui.js'
import { loadPanel } from './panel-stub.mjs'
import { apply, DEFAULTS } from '../../lib/index.js'

const CONFIG = { ...DEFAULTS }
const { panel, tRu } = await loadPanel()

/** Рабочий каталог с активной спекой задачи и указателем сессии. */
async function taskWorkspace(prefix, dir = '191213-task') {
  const workspace = await mkdtemp(path.join(os.tmpdir(), prefix))
  const specDir = path.join(workspace, 'context', 'spec', dir)
  await mkdir(specDir, { recursive: true })
  await mkdir(path.join(workspace, '.dspec', 'sessions'), { recursive: true })
  await writeFile(path.join(specDir, 'functional-spec.md'), '# Functional Specification: Задача crm.com 191213\n')
  await writeFile(path.join(specDir, 'state.json'), JSON.stringify({
    id: '001',
    slug: 'task',
    source: 'https://crm.com/task/191213',
    task: { provider: 'crm.com', id: '191213', url: 'https://crm.com/task/191213' },
  }))
  await writeFile(path.join(workspace, '.dspec', 'sessions', 'sess.json'), JSON.stringify({
    spec: dir,
    session: { id: 'sess', name: '' },
  }))
  return { workspace, specDir }
}

/**
 * Набор тестов идентичности задачи.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  await test('задача: имя каталога и заголовок без номера dspec', () => {
    assert.equal(taskDirectoryName('191213', 'export-report'), '191213-export-report')
    assert.equal(taskDirectoryName('191213', 'Экспорт отчёта'), '')
    assert.equal(taskDirectoryName('../191213', 'export-report'), '')
    assert.equal(taskTitle('191213', 'Экспорт отчёта в XLSX'), '191213 - Экспорт отчёта в XLSX')
    assert.equal(provisionalTaskName({ provider: 'crm.com', id: '191213' }, { titleIsFallback: true }), '191213-task')
    assert.equal(provisionalTaskName({ provider: 'crm.com', id: '191213' }, { title: 'Экспорт отчёта' }), '191213-eksport-otcheta')
    assert.match(pendingTaskFromArgs({ taskId: '191213', title: 'Экспорт', slug: 'Экспорт' }).error ?? '', /английском/)
    assert.equal(pendingTaskFromArgs({ taskId: '191213', title: 'Экспорт', slug: 'export-report' }).value.slug, 'export-report')
  })

  await test('задача: dspec_task сохраняет ожидание, конец хода переименовывает каталог и сессию', async () => {
    const { workspace, specDir } = await taskWorkspace('dspec-task-apply-')
    const renamed = []
    const ctx = { get: (name) => (name === 'sessionTitle' ? { rename: (session, title) => renamed.push([session.id, title]) } : undefined) }
    try {
      const saved = await rememberTaskIdentity(workspace, CONFIG, 'sess', 0, {
        provider: 'crm.com',
        taskId: '191213',
        title: 'Экспорт отчёта в XLSX',
        slug: 'export-report',
      })
      assert.match(saved, /сохранены/)
      // До конца хода каталог ещё старый: модель пишет артефакты по старому пути.
      assert.deepEqual(await readdir(path.join(workspace, 'context', 'spec')), ['191213-task'])
      const live = { id: 'sess', header: { id: 'sess', cwd: workspace } }
      const applied = await applyPendingTaskIdentity({
        ctx,
        config: CONFIG,
        workspace,
        sessionId: 'sess',
        session: live,
      })
      assert.equal(applied.ok, true, applied.error)
      assert.equal(applied.newDir, '191213-export-report')
      assert.deepEqual(await readdir(path.join(workspace, 'context', 'spec')), ['191213-export-report'])
      const pointer = JSON.parse(await readFile(path.join(workspace, '.dspec', 'sessions', 'sess.json'), 'utf8'))
      assert.equal(pointer.spec, '191213-export-report')
      assert.equal(pointer.session.name, '191213 - Экспорт отчёта в XLSX')
      const state = JSON.parse(await readFile(path.join(workspace, 'context', 'spec', '191213-export-report', 'state.json'), 'utf8'))
      assert.equal(state.id, '001', 'внутренний номер dspec потерян')
      assert.equal(state.slug, 'export-report')
      assert.equal(state.task.title, 'Экспорт отчёта в XLSX')
      assert.equal(state.pendingTask, undefined)
      assert.deepEqual(renamed, [['sess', '191213 - Экспорт отчёта в XLSX']])
      assert.equal(specDir.endsWith('191213-task'), true)
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  await test('задача: занятый каталог получает суффикс, чужая спека не перезаписывается', async () => {
    const { workspace } = await taskWorkspace('dspec-task-collision-')
    try {
      const foreign = path.join(workspace, 'context', 'spec', '191213-export-report')
      await mkdir(foreign, { recursive: true })
      await writeFile(path.join(foreign, 'state.json'), JSON.stringify({ id: '002', slug: 'other' }))
      await rememberTaskIdentity(workspace, CONFIG, 'sess', 0, { taskId: '191213', title: 'Экспорт', slug: 'export-report' })
      const applied = await applyPendingTaskIdentity({ ctx: {}, config: CONFIG, workspace, sessionId: 'sess' })
      assert.equal(applied.ok, true, applied.error)
      assert.equal(applied.newDir, '191213-export-report-2')
      assert.equal(JSON.parse(await readFile(path.join(foreign, 'state.json'), 'utf8')).slug, 'other')
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  await test('задача: listSpecs читает внутренний номер из state.json и сохраняет старые каталоги', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'dspec-task-list-'))
    try {
      const root = path.join(workspace, 'context', 'spec')
      await mkdir(path.join(root, '001-legacy'), { recursive: true })
      await mkdir(path.join(root, '191213-export-report'), { recursive: true })
      await writeFile(path.join(root, '191213-export-report', 'state.json'), JSON.stringify({ id: '002', slug: 'export-report' }))
      const specs = await listSpecs(root)
      assert.deepEqual(specs.map((spec) => [spec.id, spec.dir]), [
        ['001', '001-legacy'],
        ['002', '191213-export-report'],
      ])
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  await test('попап: source показывается ссылкой только для http(s)', () => {
    const model = panel.popoverModel(panel.normalizePayload({
      spec: '191213-export-report',
      topic: 'Экспорт',
      source: 'https://crm.com/task/191213',
    }), tRu)
    assert.equal(model.source, 'https://crm.com/task/191213')
    assert.equal(model.hasSpec, true)
    const bad = panel.popoverModel(panel.normalizePayload({
      spec: '191213-export-report',
      source: 'javascript:alert(1)',
    }), tRu)
    assert.equal(bad.source, '')
    assert.equal(panel.normalizePayload({ source: 'file:///etc/passwd' }).source, '')
    assert.equal(statusPayload({ source: 'https://crm.com/task/1' }).source, 'https://crm.com/task/1')
    assert.equal(statusPayload({ source: 'javascript:alert(1)' }).source, '')
  })

  await test('задача: инструмент dspec_task и turn/end из apply меняют каталог и сессию', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-task-apply-host-'))
    let handler
    let tool
    const onEvents = []
    let renameCalls = 0
    const ctx = {
      get: (name) => (name === 'sessionTitle'
        ? { rename: (_session, title) => { renameCalls += 1; assert.equal(title, '191213 - Экспорт отчёта в XLSX') } }
        : undefined),
      effect: () => () => {},
      on: (type, fn) => { if (type === 'session/event') onEvents.push(fn) },
      inject: (names, fn) => {
        if (names.includes('tools')) fn({ tools: { register: (definition) => { tool = definition } } })
      },
      systemPrompt: { section: () => {} },
      commands: { register: (definition) => { handler = definition.handler } },
    }
    apply(ctx, {})
    const live = { id: 'sess', header: { id: 'sess', cwd: dir } }
    const agent = { session: live, followup: async () => true }
    try {
      const out = await handler({ rawInput: 'new https://crm.com/task/191213\nЭкспорт отчёта в XLSX', agent })
      assert.equal(out.kind, 'success', out.text)
      assert.equal(tool?.name, 'dspec_task')
      const saved = await tool.execute({
        provider: 'crm.com',
        taskId: '191213',
        title: 'Экспорт отчёта в XLSX',
        slug: 'export-report',
      }, { agent })
      assert.match(saved, /сохранены/)
      const created = (await readdir(path.join(dir, 'context', 'spec')))[0]
      assert.notEqual(created, '191213-export-report', 'каталог переименован до конца хода')
      for (const listener of onEvents) listener(live, { type: 'turn/end' })
      let applied = false
      for (let index = 0; index < 100 && !applied; index += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10))
        applied = existsSync(path.join(dir, 'context', 'spec', '191213-export-report'))
      }
      assert.equal(applied, true, 'turn/end не переименовал каталог')
      for (let index = 0; index < 100 && renameCalls === 0; index += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      assert.equal(renameCalls, 1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('задача: модель не вызвала dspec_task — идентичность берётся из данных MCP', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-task-mcp-fallback-'))
    let handler
    const onEvents = []
    const renamed = []
    const ctx = {
      get: (name) => (name === 'sessionTitle' ? { rename: (_session, title) => renamed.push(title) } : undefined),
      effect: () => () => {},
      on: (type, fn) => { if (type === 'session/event') onEvents.push(fn) },
      inject: (names, fn) => {
        if (names.includes('tools')) fn({ tools: { register: () => {} } })
      },
      systemPrompt: { section: () => {} },
      commands: { register: (definition) => { handler = definition.handler } },
    }
    apply(ctx, {})
    const live = { id: 'sess', header: { id: 'sess', cwd: dir } }
    const agent = { session: live, followup: async () => true }
    try {
      const out = await handler({ rawInput: 'new https://tracker.example.com/c/AbCdEf12', agent })
      assert.equal(out.kind, 'success', out.text)
      assert.deepEqual(await readdir(path.join(dir, 'context', 'spec')), ['task-item'])
      live.events = [
        { type: 'tool/call', data: { turn: 1, step: 1, callId: 'c1', name: 'mcp__crm__get_task', arguments: '{"url":"https://tracker.example.com/c/AbCdEf12"}' } },
        {
          type: 'tool/result',
          data: {
            turn: 1,
            step: 1,
            message: {
              toolCallId: 'c1',
              role: 'tool',
              content: [{ type: 'text', text: '{"id":"555","title":"Export report","url":"https://tracker.example.com/c/AbCdEf12"}' }],
            },
          },
        },
      ]
      for (const listener of onEvents) listener(live, { type: 'turn/end', data: { turn: 1 } })
      let applied = false
      for (let index = 0; index < 100 && !applied; index += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10))
        applied = existsSync(path.join(dir, 'context', 'spec', '555-export-report'))
      }
      assert.equal(applied, true, 'MCP-данные не переименовали каталог')
      for (let index = 0; index < 100 && renamed.length === 0; index += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      assert.deepEqual(renamed, ['555 - Export report'])
      const state = JSON.parse(await readFile(path.join(dir, 'context', 'spec', '555-export-report', 'state.json'), 'utf8'))
      assert.equal(state.task.id, '555')
      assert.equal(state.task.title, 'Export report')
      assert.equal(state.task.provider, 'tracker.example.com')
      assert.equal(state.slug, 'export-report')
      assert.equal(state.pendingTask, undefined)
      const pointer = JSON.parse(await readFile(path.join(dir, '.dspec', 'sessions', 'sess.json'), 'utf8'))
      assert.equal(pointer.spec, '555-export-report')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}
