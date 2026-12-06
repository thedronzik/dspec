/**
 * FR-005: стадия строки списка спек совпадает со стадией после переключения.
 *
 * Тест-воспроизведение бага (спека 025, §8 техспеки): в списке переключателя
 * спека 022 показана как `ready`, а после переключения панель показывает `done`.
 * Здесь сначала доказывается причина, затем — само требование: список берёт
 * стадию из каталога спеки (`deriveStage(specDir, readSpecState(specDir))`),
 * а не из общего состояния сессии.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { apply, DEFAULTS } from '../../lib/index.js'
import { createCommandContext } from '../../lib/commands/context.js'
import { deriveStage, listSpecs, readSpecState, specFiles, STAGES, writeSpecState } from '../../lib/state.js'

const SPECS_DIR = 'context/spec'

/** Подделка DSH: запоминает маршрут панели и обработчик команды, отдаёт снимок. */
function hostOf(workspace) {
  const host = {}
  apply({
    get: (name) => (name === 'workingDirectory' ? { defaultDirectory: workspace } : undefined),
    effect: () => () => {},
    on: () => {},
    inject: (deps, callback) => callback({ webServer: { register: (value) => { host.route = value; return () => {} } }, effect: (fn) => fn() }),
    systemPrompt: { section: () => {} },
    commands: { register: (value) => { host.command = value.handler } },
  }, {})
  host.request = async (url = '/dspec/api') => {
    const chunks = []
    await host.route.handler({ method: 'GET', url }, {
      writeHead: (status, headers) => chunks.push({ status, headers }),
      end: (body) => chunks.push(JSON.parse(body)),
    })
    return chunks[1]
  }
  /** `/dspec` без аргумента: текст ответа команды (список спек и их стадии). */
  host.status = (sessionId = '') => host.command({
    rawInput: '',
    agent: { session: { header: { id: sessionId, cwd: workspace, title: 'сессия' } } },
  })
  return host
}

/** Команда-контекст так же, как его строит apply: тот же createCommandContext. */
function contextOf(workspace) {
  return createCommandContext({
    ctx: { get: (name) => (name === 'workingDirectory' ? { defaultDirectory: workspace } : undefined) },
    config: { ...DEFAULTS },
  })
}

const SPEC_TEXT = (status) => [
  '# Functional Specification: демо',
  '',
  '- **Topic:** Демо',
  `- **Status:** ${status}`,
  '',
  '## 1. Requirements',
  '',
  'FR-001 — требование.',
  'AC-001 — When да, then нет.',
  '',
].join('\n')

const TASKS_OPEN = '- [ ] **Slice 1: работа [FR-001]**\n  - [ ] T-001 — работа [Agent: coder]\n  - [ ] T-002 — тест [Agent: reviewer]\n'
const TASKS_DONE = '- [x] **Slice 1: работа [FR-001]**\n  - [x] T-001 — работа [Agent: coder]\n  - [x] T-002 — тест [Agent: reviewer]\n'
const REPORT = '# Verification Report\n\n| FR | AC | Проверка | Доказательство | Статус |\n|---|---|---|---|---|\n| FR-001 | AC-001 | тест | `node` → OK | PASS |\n'

/** Записать спеку в каталог с заданными артефактами и state.json. */
async function writeSpec(workspace, dir, { status = 'Draft', tasks = TASKS_OPEN, tech = false, report = false, state = {} } = {}) {
  const specDir = path.join(workspace, SPECS_DIR, dir)
  await mkdir(specDir, { recursive: true })
  await writeFile(path.join(specDir, 'functional-spec.md'), SPEC_TEXT(status), 'utf8')
  await writeFile(path.join(specDir, 'tasks.md'), tasks, 'utf8')
  if (tech) await writeFile(path.join(specDir, 'technical-considerations.md'), '# tech\n', 'utf8')
  if (report) await writeFile(path.join(specDir, 'verification-report.md'), REPORT, 'utf8')
  if (Object.keys(state).length > 0) await writeSpecState(specDir, state)
  return specDir
}

/** Указатель сессии: спека и — как в старых файлах — рабочая стадия. */
async function writeSession(workspace, id, state) {
  await mkdir(path.join(workspace, '.dspec', 'sessions'), { recursive: true })
  await writeFile(path.join(workspace, '.dspec', 'sessions', `${id}.json`), `${JSON.stringify(state, null, 2)}\n`, 'utf8')
}

/** Строка списка спек в снимке /dspec/api. */
async function panelRow(workspace, sessionId, id) {
  const payload = (await hostOf(workspace).request(`/dspec/api?sessionId=${sessionId}`)).payload
  return { payload, row: payload.specs.find((entry) => entry.id === id) }
}

/**
 * Набор тестов FR-005: причина расхождения и требование списка.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({ test, tmp }) {
  await test('FR-005 §8/AC-015, AC-016: причина — строка списка брала стадию из общего состояния, а не из каталога спеки', async () => {
    const workspace = await mkdtemp(path.join(tmp, 'ws-fr005-cause-'))
    try {
      // Мир пользователя: спека 022 принята (`Status: Completed`), 023 живёт
      // рядом. В общем `.dspec/state.json` — старая запись про 022 со стадией
      // `ready` (так было до приёмки), а указателя сессии нет вовсе.
      await writeSpec(workspace, '022-adopted', { status: 'Completed' })
      await writeSpec(workspace, '023-other', { status: 'Draft' })
      await mkdir(path.join(workspace, '.dspec'), { recursive: true })
      await writeFile(path.join(workspace, '.dspec', 'state.json'), JSON.stringify({
        spec: '022-adopted',
        stage: 'ready',
        approvedAt: '2026-12-05T10:00:00.000Z',
      }, null, 2), 'utf8')

      const specDir = path.join(workspace, SPECS_DIR, '022-adopted')
      // Один источник стадии: каталог спеки со своим state.json.
      assert.equal(deriveStage(specDir, await readSpecState(specDir)), 'done',
        'каталог спеки 022 даёт done (Status: Completed)')

      // Кандидат 1 техспеки — «строка списка строится из общего состояния» —
      // доказан красным прогоном до правки: тот же /dspec показывал здесь
      // «* 022-adopted — ready (build доступен)», а панель — done. После правки
      // список берёт стадию из каталога спеки, как и панель.
      const status = await hostOf(workspace).status()
      assert.match(status.text, /^\* 022-adopted — done$/m,
        `/dspec для 022 берёт стадию не из каталога:\n${status.text.split('\n').slice(0, 3).join('\n')}`)
      assert.doesNotMatch(status.text, /022-adopted — ready/, 'чужое общее состояние дало ready в списке')
      // Панель для той же строки считает каталог спеки: один ответ на один вопрос.
      const { row } = await panelRow(workspace, '', '022')
      assert.equal(row.stage, 'done', 'панель для той же строки считает каталог спеки')
      // Кандидат 2 техспеки — «стадия для списка считается без state.json каталога»:
      // спека, закрытая только состоянием, при пустом state возвращается в ready.
      const closed = await writeSpec(workspace, '024-closed-by-state', { status: 'Draft', tech: true, tasks: TASKS_OPEN })
      await writeSpecState(closed, { stage: 'done', acceptedAt: '2026-12-05T09:00:00.000Z' })
      assert.equal(deriveStage(closed, await readSpecState(closed)), 'done')
      assert.equal(deriveStage(closed, {}), 'ready', 'без state.json каталога стадия ломается')

      // Кандидат 3 — «стадия кешируется от прошлого снимка»: снимок читает диск
      // на каждый запрос, после переключения стадия сразу новая, кеша нет.
      await writeSession(workspace, 'session-1', { spec: '023-other', session: { id: 'session-1', name: 'с' } })
      const host = hostOf(workspace)
      const first = (await host.request('/dspec/api?sessionId=session-1')).payload
      await writeSession(workspace, 'session-1', { spec: '022-adopted', session: { id: 'session-1', name: 'с' } })
      const second = (await host.request('/dspec/api?sessionId=session-1')).payload
      assert.equal(first.spec, '023-other')
      assert.equal(second.spec, '022-adopted')
      assert.equal(second.stage, 'done', 'после переключения стадия done')
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  await test('FR-005/AC-015: Status: Completed — done и в списке, и после переключения (регресс бага)', async () => {
    const workspace = await mkdtemp(path.join(tmp, 'ws-fr005-completed-'))
    try {
      await writeSpec(workspace, '022-adopted', { status: 'Completed' })
      await writeSpec(workspace, '023-other', { status: 'Draft', tech: true, tasks: TASKS_OPEN })
      await writeSession(workspace, 'session-1', { spec: '023-other', session: { id: 'session-1', name: 'с' } })
      const before = await panelRow(workspace, 'session-1', '022')
      assert.ok(before.row !== undefined, '022 нет в списке')
      assert.equal(before.row.stage, 'done', `в списке 022 показана как ${before.row.stage}`)
      assert.equal(before.row.done, true)
      // Переключение на 022: следующий снимок — та же стадия, что в строке.
      await writeSession(workspace, 'session-1', { spec: '022-adopted', session: { id: 'session-1', name: 'с' } })
      const after = (await hostOf(workspace).request('/dspec/api?sessionId=session-1')).payload
      assert.equal(after.spec, '022-adopted')
      assert.equal(after.stage, 'done')
      assert.equal(before.row.stage, after.stage, 'список и панель показывают одну стадию')
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  await test('FR-005/AC-014: пять стадий — строка списка совпадает со стадией после переключения', async () => {
    const workspace = await mkdtemp(path.join(tmp, 'ws-fr005-five-'))
    try {
      await mkdir(path.join(workspace, '.dspec'), { recursive: true })
      const cases = [
        ['001-draft', { status: 'Draft' }],
        ['002-ready', { status: 'Draft', tech: true, tasks: TASKS_OPEN }],
        ['003-working', { status: 'Draft', tech: true, tasks: TASKS_OPEN, state: { stage: 'working', approvedAt: '2026-12-06T09:00:00.000Z' } }],
        ['004-review', { status: 'Draft', tech: true, tasks: TASKS_DONE, report: true, state: { stage: 'working', approvedAt: '2026-12-06T09:00:00.000Z' } }],
        ['005-done', { status: 'Completed' }],
      ]
      for (const [dir, options] of cases) await writeSpec(workspace, dir, options)
      // Все пять стадий покрыты: иначе сравнение ниже ничего не доказывает.
      for (const [index, [dir]] of cases.entries()) {
        const specDir = path.join(workspace, SPECS_DIR, dir)
        assert.equal(deriveStage(specDir, await readSpecState(specDir)), STAGES[index],
          `${dir}: ожидалась ${STAGES[index]}, каталог даёт ${deriveStage(specDir, await readSpecState(specDir))}`)
        const sessionId = `session-${index + 1}`
        await writeSession(workspace, sessionId, { spec: dir, session: { id: sessionId, name: 'с' } })
        const { payload, row } = await panelRow(workspace, sessionId, dir.slice(0, 3))
        assert.ok(row !== undefined, `${dir}: строки списка нет`)
        assert.equal(row.stage, STAGES[index], `${dir}: строка списка ${row.stage}`)
        assert.equal(row.stage, payload.stage, `${dir}: строка списка — ${row.stage}, панель — ${payload.stage}`)
        assert.equal(row.done, STAGES[index] === 'done', `${dir}: признак завершения`)
      }
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  await test('FR-005/AC-016: чужое общее состояние стадию в списке не меняет, /dspec — тоже', async () => {
    const workspace = await mkdtemp(path.join(tmp, 'ws-fr005-foreign-'))
    try {
      // Общий `.dspec/state.json` — старая запись про 022 со стадией ready.
      await mkdir(path.join(workspace, '.dspec'), { recursive: true })
      await writeFile(path.join(workspace, '.dspec', 'state.json'), JSON.stringify({
        spec: '022-adopted',
        stage: 'ready',
        approvedAt: '2026-12-05T10:00:00.000Z',
      }, null, 2), 'utf8')
      await writeSpec(workspace, '022-adopted', { status: 'Completed' })
      await writeSpec(workspace, '023-other', { status: 'Draft', tech: true, tasks: TASKS_OPEN })
      // Сессии нет — общее состояние читается как состояние сессии.
      const host = hostOf(workspace)
      const { payload, row } = await panelRow(workspace, 'session-new', '022')
      assert.equal(row.stage, 'done', `чужое общее состояние сделало строку ${row.stage}`)
      const specDir = path.join(workspace, SPECS_DIR, '022-adopted')
      assert.equal(row.stage, deriveStage(specDir, {}), 'стадия строки — deriveStage по каталогу спеки')
      // Спека без своего state.json и без Status: Completed — ready.
      assert.equal(payload.specs.find((entry) => entry.id === '023').stage, 'ready')
      // /dspec: стадия каждой строки — по её каталогу, чужое состояние не влияет.
      const info = await contextOf(workspace).inspectStatus({}, workspace)
      for (const spec of info.specs) {
        const dir = path.join(workspace, SPECS_DIR, spec.dir)
        assert.equal(info.stages.get(spec.dir), deriveStage(dir, await readSpecState(dir)), `${spec.dir}: /dspec взял чужую стадию`)
      }
      const status = await host.status()
      assert.match(status.text, /022-adopted — done/, `/dspec показал чужую стадию:\n${status.text.split('\n').slice(0, 4).join('\n')}`)
      // Порядок списка — по признаку done.
      assert.deepEqual(payload.specs.map((entry) => entry.id), ['023', '022'])
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  await test('FR-005: панель и /dspec считают стадию одной функцией и одним источником', async () => {
    const workspace = await mkdtemp(path.join(tmp, 'ws-fr005-one-'))
    try {
      await writeSpec(workspace, '001-a', { status: 'Completed' })
      await writeSpec(workspace, '002-b', { status: 'Draft', tech: true, tasks: TASKS_OPEN })
      await writeSpecState(path.join(workspace, SPECS_DIR, '002-b'), { stage: 'working', approvedAt: '2026-12-06T09:00:00.000Z' })
      await writeSession(workspace, 'session-x', { spec: '002-b', session: { id: 'session-x', name: 'с' } })
      const info = await contextOf(workspace).inspectStatus({ agent: { session: { header: { id: 'session-x', cwd: workspace } } } }, workspace)
      for (const spec of info.specs) {
        const specDir = path.join(workspace, SPECS_DIR, spec.dir)
        assert.equal(info.stages.get(spec.dir), deriveStage(specDir, await readSpecState(specDir)), `${spec.dir}: /dspec`)
      }
      const payload = (await hostOf(workspace).request('/dspec/api?sessionId=session-x')).payload
      const dirs = await listSpecs(path.join(workspace, SPECS_DIR))
      for (const row of payload.specs) {
        const dir = path.join(workspace, SPECS_DIR, dirs.find((spec) => spec.id === row.id).dir)
        assert.equal(row.stage, deriveStage(dir, await readSpecState(dir)), `${row.id}: панель`)
        assert.equal(row.stage, info.stages.get(dirs.find((spec) => spec.id === row.id).dir), `${row.id}: панель и /dspec`)
      }
      // В строке списка только то, что показывает переключатель.
      assert.deepEqual(Object.keys(payload.specs[0]).sort(), ['done', 'id', 'stage', 'topic'])
      // Сама спека читается файлами каталога, а не из снимка.
      assert.equal(typeof specFiles, 'function')
      assert.match(await readFile(new URL('../../lib/panel.js', import.meta.url), 'utf8'), /deriveStage/)
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })
}
