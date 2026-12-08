/**
 * Состояние и стадии спеки.
 * normalizeStage, пять стадий, сессии, deriveStage, одобрение и done.
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  allTasksDone,
  createSpec,
  deriveStage,
  markSpecCompleted,
  migrateSpecState,
  normalizeStage,
  STAGES,
  stageFromFiles,
  readSessionState,
  readSpecState,
  readState,
  safeSessionId,
  sessionStatePath,
  sessionStates,
  specFiles,
  stateForSpec,
  writeSessionState,
  writeSpecState,
  writeState,
} from '../../lib/state.js'
import {
  approvalIsStale,
  artifactsHash,
  buildStageMessage,
  invalidateStaleApproval,
  nextCrId,
  nextStepFor,
  stageWithReport,
} from '../../lib/index.js'
import { progress } from '../../lib/checks.js'
import { GOOD_SPEC } from './checks.mjs'
import { parseSlices } from '../../lib/markdown.js'

/**
 * Набор тестов: сессии, deriveStage, отпечаток артефактов, одобрение и completed.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({
  test, tmp }) {
    await test('normalizeStage: пять стадий и миграция старых значений', () => {
      // FR-001: один жизненный цикл — ровно пять стадий, никакого статуса.
      assert.deepEqual(STAGES, ['draft', 'ready', 'working', 'review', 'done'])
      assert.equal(normalizeStage('draft'), 'draft')
      assert.equal(normalizeStage('planned'), 'draft')
      assert.equal(normalizeStage('sliced'), 'ready')
      assert.equal(normalizeStage('reopened'), 'ready')
      assert.equal(normalizeStage('approved'), 'working')
      assert.equal(normalizeStage('implemented'), 'working')
      assert.equal(normalizeStage('verified'), 'review')
      assert.equal(normalizeStage('completed'), 'done')
      // Собственные стадии не меняются, неизвестное и пустое — draft.
      for (const stage of STAGES) assert.equal(normalizeStage(stage), stage)
      assert.equal(normalizeStage('нет-такой'), 'draft')
      assert.equal(normalizeStage(undefined), 'draft')
      assert.equal(normalizeStage(''), 'draft')
      // Служебные имена прототипа — не стадии.
      assert.equal(normalizeStage('toString'), 'draft')
    })

    await test('plan: сообщение требует прочитать PROJECT.md', async () => {
      const message = await buildStageMessage({
        stage: 'plan',
        specDir: 'context/spec/001-demo',
        topic: 'Демо',
        specsDir: 'context/spec',
      })
      assert.match(message, /PROJECT\.md/)
      assert.match(message, /прочитай/iu)
    })

  await test('сессии: два id — два независимых файла состояния', async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-sessions-'))
      try {
        const config = { stateFile: '.dspec/state.json' }
        await writeSessionState(dir, config, 'session-a', 'A', { spec: '001-a', stage: 'draft' })
        await writeSessionState(dir, config, 'session-b', 'B', { spec: '002-b', stage: 'ready' })
        const a = await readSessionState(dir, config, 'session-a')
        const b = await readSessionState(dir, config, 'session-b')
        assert.equal(a.spec, '001-a')
        assert.equal(b.spec, '002-b')
        assert.equal(a.session.name, 'A')
        assert.notEqual(sessionStatePath(dir, 'session-a'), sessionStatePath(dir, 'session-b'))
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    })

  await test('сессии: fallback на общий state и безопасный id', async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-sessions-fallback-'))
      try {
        const config = { stateFile: '.dspec/state.json' }
        await writeState(dir, config.stateFile, { spec: '001-legacy', stage: 'draft' })
        const state = await readSessionState(dir, config, 'session-new')
        assert.equal(state.spec, '001-legacy')
        assert.equal((await readSessionState(dir, config, '')).spec, '001-legacy')
        // Чужой общий state новая сессия не наследует; свой id — читается.
        await writeState(dir, config.stateFile, { spec: '002-other', stage: 'ready', session: { id: 'session-other' } })
        assert.deepEqual(await readSessionState(dir, config, 'session-new'), {})
        await writeState(dir, config.stateFile, { spec: '003-own', stage: 'draft', session: { id: 'session-new' } })
        assert.equal((await readSessionState(dir, config, 'session-new')).spec, '003-own')
        assert.equal(safeSessionId('a/b c'), 'a_b_c')
        assert.ok(sessionStatePath(dir, '../x').startsWith(path.join(dir, '.dspec', 'sessions')))
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    })

  await test('сессии: sessionStates видит сохранённые файлы', async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-sessions-list-'))
      try {
        const config = { stateFile: '.dspec/state.json' }
        await writeSessionState(dir, config, 'session-a', 'Alpha', { spec: '001-a', stage: 'draft' })
        await writeSessionState(dir, config, 'session-b', 'Beta', { spec: '002-b', stage: 'draft' })
        const states = await sessionStates(dir)
        assert.deepEqual(states.map((item) => item.state.session.name).sort(), ['Alpha', 'Beta'])
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    })
  await test('FR-007: состояние спеки живёт в её каталоге и переживает переключение', async () => {
      const workspace = path.join(tmp, 'ws-spec-state')
      await mkdir(workspace, { recursive: true })
      const spec = await createSpec(workspace, 'context/spec', 'Состояние', '# {{TOPIC}}')
      const config = { stateFile: '.dspec/state.json', specsDir: 'context/spec' }
      await writeSessionState(workspace, config, 'session-a', 'A', {
        spec: spec.dir,
        stage: 'done',
        acceptedAt: '2026-12-05T10:00:00.000Z',
      })
      assert.equal(existsSync(path.join(spec.specDir, 'state.json')), true)
      const saved = JSON.parse(await readFile(path.join(spec.specDir, 'state.json'), 'utf8'))
      assert.equal(saved.stage, 'done')
      assert.equal(saved.acceptedAt, '2026-12-05T10:00:00.000Z')
      assert.equal(saved.spec, undefined, 'указатель спеки в state.json не дублируется')
      // Переключение другим указателем не затирает отметки.
      await writeSessionState(workspace, config, 'session-b', 'B', { spec: spec.dir })
      const other = await readSessionState(workspace, config, 'session-a')
      assert.equal(other.stage, 'done')
      assert.equal(other.acceptedAt, '2026-12-05T10:00:00.000Z')
      // Битый state.json не роняет чтение: сессия отдаёт указатель.
      await writeFile(path.join(spec.specDir, 'state.json'), '{битый')
      const broken = await readSessionState(workspace, config, 'session-a')
      assert.equal(broken.spec, spec.dir)
      // Миграция: состояние есть только в старом файле сессии.
      await rm(path.join(spec.specDir, 'state.json'))
      const legacy = { spec: spec.dir, stage: 'completed', acceptedAt: '2026-12-01T00:00:00.000Z', session: { id: 'session-c', name: 'C' } }
      const legacyFile = path.join(workspace, '.dspec', 'sessions', 'session-c.json')
      await mkdir(path.dirname(legacyFile), { recursive: true })
      await writeFile(legacyFile, JSON.stringify(legacy))
      const migrated = await readSessionState(workspace, config, 'session-c')
      assert.equal(migrated.acceptedAt, '2026-12-01T00:00:00.000Z')
      assert.equal(existsSync(path.join(spec.specDir, 'state.json')), true)
      // switch мигрирует legacy-состояние до записи нового указателя.
      await rm(path.join(spec.specDir, 'state.json'))
      const secondSpec = await createSpec(workspace, 'context/spec', 'Другая', '# {{TOPIC}}')
      await writeSessionState(workspace, config, 'session-c', 'C', { spec: secondSpec.dir })
      assert.equal(existsSync(path.join(spec.specDir, 'state.json')), true)
      const switched = JSON.parse(await readFile(path.join(spec.specDir, 'state.json'), 'utf8'))
      assert.equal(switched.acceptedAt, '2026-12-01T00:00:00.000Z')
    })

  await test('FR-001: legacy из общего .dspec/state.json переносится в каталог спеки при чтении', async () => {
      const workspace = path.join(tmp, 'ws-legacy-shared')
      const spec = await createSpec(workspace, 'context/spec', 'Общий legacy', '# {{TOPIC}}')
      const config = { stateFile: '.dspec/state.json', specsDir: 'context/spec' }
      // Общий state описывает целевую спеку, сессия — только указатель.
      await writeState(workspace, config.stateFile, { spec: spec.dir, stage: 'approved', approvedAt: '2026-12-02T10:00:00.000Z' })
      await writeSessionState(workspace, config, 'session-now', 'N', { spec: spec.dir })
      const read = await readSessionState(workspace, config, 'session-now')
      assert.equal(read.spec, spec.dir)
      // Старое approved при чтении приведено к working.
      assert.equal(read.stage, 'working')
      const migrated = JSON.parse(await readFile(path.join(spec.specDir, 'state.json'), 'utf8'))
      assert.deepEqual([migrated.stage, migrated.approvedAt], ['working', '2026-12-02T10:00:00.000Z'])
      assert.equal(migrated.spec, undefined, 'указатель спеки в state.json не дублируется')
      assert.equal(migrated.session, undefined)
      // Общий state остаётся источником, а не рабочим файлом.
      assert.equal(JSON.parse(await readFile(path.join(workspace, config.stateFile), 'utf8')).stage, 'approved')
    })

  await test('FR-001: legacy из другой сессии переносится, когда state.json спеки пуст', async () => {
      const workspace = path.join(tmp, 'ws-legacy-sessions')
      await mkdir(path.join(workspace, '.dspec', 'sessions'), { recursive: true })
      const spec = await createSpec(workspace, 'context/spec', 'Чужая сессия', '# {{TOPIC}}')
      const other = await createSpec(workspace, 'context/spec', 'Посторонняя', '# {{TOPIC}}')
      const config = { stateFile: '.dspec/state.json', specsDir: 'context/spec' }
      const sessions = path.join(workspace, '.dspec', 'sessions')
      // Полное состояние целевой спеки живо только в файле другой сессии;
      // файл посторонней сессии описывает другую спеку и не мешает.
      await writeFile(path.join(sessions, 'session-old.json'), JSON.stringify({ spec: spec.dir, stage: 'completed', approvedAt: '2026-11-20T09:00:00.000Z', acceptedAt: '2026-11-25T12:00:00.000Z', session: { id: 'session-old', name: 'Старая' } }))
      await writeFile(path.join(sessions, 'session-other.json'), JSON.stringify({ spec: other.dir, stage: 'ready', session: { id: 'session-other', name: 'Другая' } }))
      // Своя сессия — только указатель, а полное состояние — в чужой сессии.
      await writeSessionState(workspace, config, 'session-now', 'N', stateForSpec(spec.dir))
      assert.equal(JSON.parse(await readFile(path.join(spec.specDir, 'state.json'), 'utf8')).stage, undefined)
      const state = await readSessionState(workspace, config, 'session-now')
      const saved = JSON.parse(await readFile(path.join(spec.specDir, 'state.json'), 'utf8'))
      // completed из чужой сессии мигрирован в done — и в чтении, и на диске.
      assert.deepEqual([state.stage, state.approvedAt, state.acceptedAt], ['done', '2026-11-20T09:00:00.000Z', '2026-11-25T12:00:00.000Z'])
      assert.equal(saved.stage, 'done')
      assert.equal(saved.acceptedAt, '2026-11-25T12:00:00.000Z')
      assert.equal(saved.session, undefined, 'Чужая сессия в состояние не попадает')
    })

    await test('FR-001: старые стадии в файлах состояния нормализуются при чтении', async () => {
      // Пять источников состояния читаются через normalizeStage.
      const workspace = path.join(tmp, 'ws-normalize-read')
      await mkdir(path.join(workspace, '.dspec', 'sessions'), { recursive: true })
      const spec = await createSpec(workspace, 'context/spec', 'Нормализация', '# {{TOPIC}}')
      const config = { stateFile: '.dspec/state.json', specsDir: 'context/spec' }
      // Чужая сессия со старой стадией.
      await writeFile(path.join(workspace, '.dspec', 'sessions', 'old.json'),
        JSON.stringify({ spec: '999-other', stage: 'implemented' }))
      const states = await sessionStates(workspace)
      assert.equal(states.find((item) => item.file.endsWith('old.json')).state.stage, 'working')
      // Общий state.
      await writeState(workspace, config.stateFile, { spec: '999-other', stage: 'verified' })
      assert.equal((await readState(workspace, config.stateFile)).stage, 'review')
      // state.json спеки: чтение и deriveStage.
      await writeFile(path.join(spec.specDir, 'state.json'), JSON.stringify({ stage: 'approved', approvedAt: '2026-12-02T10:00:00.000Z' }))
      await writeFile(path.join(spec.specDir, 'functional-spec.md'), GOOD_SPEC)
      await writeFile(path.join(spec.specDir, 'technical-considerations.md'), '# tech')
      await writeFile(path.join(spec.specDir, 'tasks.md'), '- [ ] **Slice 1: схема и тест [FR-001,FR-002,FR-003]**\n  - [ ] T-001 — тест [Agent: reviewer]\n')
      assert.equal(await deriveStage(spec.specDir, await readSpecState(spec.specDir)), 'working')
      // Запись в файл спеки тоже канонизирует стадию; ready требует готовности
      // артефактов (FR-003) — задачи проходят проверку и покрывают все FR.
      await writeSpecState(spec.specDir, { stage: 'sliced' })
      assert.equal(await deriveStage(spec.specDir, await readSpecState(spec.specDir)), 'ready')
      assert.equal((await readSpecState(spec.specDir)).stage, 'ready', 'старое sliced не дожило до диска')
    })

  await test('FR-001: непустое состояние спеки не перезаписывается указателем', async () => {
      const workspace = path.join(tmp, 'ws-no-overwrite')
      const spec = await createSpec(workspace, 'context/spec', 'Не перезаписать', '# {{TOPIC}}')
      const config = { stateFile: '.dspec/state.json', specsDir: 'context/spec' }
      const file = path.join(spec.specDir, 'state.json')
      const cr = [{ id: 'CR-001', text: 'правка', at: '2026-12-01T08:30:00.000Z' }]
      await writeFile(file, JSON.stringify({ stage: 'verified', approvedAt: '2026-12-01T08:00:00.000Z', mode: 'quick', cr }))
      await writeState(workspace, config.stateFile, { spec: spec.dir, stage: 'draft' })
      // Указатель новой сессии и миграция legacy не сбрасывают рабочие поля.
      await writeSessionState(workspace, config, 'session-new', 'N', stateForSpec(spec.dir))
      await migrateSpecState(workspace, config, spec.dir, 'session-new')
      const saved = JSON.parse(await readFile(file, 'utf8'))
      // Указатель новой сессии и миграция legacy не сбросили рабочие поля:
      // стадия на диске каноническая (verified → review), остальное сохранено.
      assert.deepEqual([saved.stage, saved.approvedAt, saved.mode, saved.cr.length], ['review', '2026-12-01T08:00:00.000Z', 'quick', 1])
      const read = await readSessionState(workspace, config, 'session-new')
      assert.deepEqual([read.stage, read.approvedAt, read.mode], ['review', '2026-12-01T08:00:00.000Z', 'quick'])
      const pointer = JSON.parse(await readFile(path.join(workspace, '.dspec', 'sessions', 'session-new.json'), 'utf8'))
      assert.equal(pointer.spec, spec.dir)
      assert.equal(pointer.stage, undefined, 'в сессии остаётся только указатель')
    })

  await test('цитата этапа берёт стадию спеки, а не имя команды', async () => {
      // Сборка этапа и запуск build после рефакторинга живут в commands/spec.js и commands/workflow.js.
      const source = [
        await readFile(new URL('../../lib/commands/spec.js', import.meta.url), 'utf8'),
        await readFile(new URL('../../lib/commands/workflow.js', import.meta.url), 'utf8'),
        await readFile(new URL('../../lib/run-stage.js', import.meta.url), 'utf8'),
      ].join('\n')
      // Шаг и цитата считаются по стадии спеки: `build`/`verify` — команды, не стадии.
      assert.ok(source.includes('nextFor(specDir, specStage)'), 'шаг считается по стадии спеки')
      assert.ok(source.includes('stage: specStage'), 'цитата строится по стадии спеки')
      // `build` — команда, а не стадия: подпись этапа не превращается в стадию.
      assert.notEqual(nextStepFor('build').step, 'gate1', 'команда build попала в машину стадий')
      // Отдельного статуса в цитате нет: печатается стадия (FR-001).
      assert.equal(/status:\s*scenarioStatus\(/.test(source), false, 'в цитату вернулся сценарный статус')
      // Старых стадий в командах не осталось.
      assert.equal(/'sliced'|'approved'|'implemented'|'verified'|'completed'|'reopened'|'planned'/.test(source), false)
    })
  await test('artifactsHash: правка меняет отпечаток', async () => {
      const workspace = path.join(tmp, 'ws4')
      await mkdir(workspace, { recursive: true })
      const spec = await createSpec(workspace, 'context/spec', 'Отпечаток', '# {{TOPIC}}')
      const before = await artifactsHash(spec.specDir)
      await writeFile(path.join(spec.specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n')
      const after = await artifactsHash(spec.specDir)
      assert.notEqual(before, after)
    })

  await test('nextCrId: нумерация по числу существующих CR', () => {
      assert.equal(nextCrId({}), 'CR-001')
      assert.equal(nextCrId({ cr: [{ id: 'CR-001' }] }), 'CR-002')
      assert.equal(nextCrId({ cr: Array.from({ length: 9 }, (_, index) => ({ id: `CR-00${index + 1}` })) }), 'CR-010')
    })

  await test('одобрение: правка артефактов сбрасывает отпечаток', async () => {
      const workspace = path.join(tmp, 'ws-stale')
      await mkdir(workspace, { recursive: true })
      const spec = await createSpec(workspace, 'context/spec', 'Устаревшее одобрение', '# {{TOPIC}}')
      await writeFile(path.join(spec.specDir, 'functional-spec.md'), GOOD_SPEC)
      await writeFile(path.join(spec.specDir, 'technical-considerations.md'), '# tech')
      const tasksFile = path.join(spec.specDir, 'tasks.md')
      await writeFile(tasksFile, '- [ ] **Slice 1: схема [FR-001]**\n  - [ ] T-001 — тест [Agent: reviewer]\n')
      const hash = await artifactsHash(spec.specDir)
      const state = { spec: spec.dir, stage: 'working', approvalHash: hash }
      assert.equal(await approvalIsStale(spec.specDir, state), false)
      // Стадия working без отпечатка — тоже устаревшее одобрение.
      assert.equal(await approvalIsStale(spec.specDir, { stage: 'working' }), true)
      await writeFile(tasksFile, '- [ ] **Slice 1: схема [FR-001]**\n  - [ ] T-001 — тест [Agent: reviewer]\n  - [ ] T-002 — ещё [Agent: coder]\n')
      assert.equal(await approvalIsStale(spec.specDir, state), true)
      const stateFile = '.dspec/state.json'
      assert.equal(await invalidateStaleApproval({ workspace, stateFile, specDir: spec.specDir, state }), true)
      const saved = JSON.parse(await readFile(path.join(workspace, stateFile), 'utf8'))
      // FR-005: техспека есть, но слайс покрывает не все FR — стадия считается
      // по файлам и даёт draft, а не ready: работы ждут полного плана.
      assert.equal(stageFromFiles({ ...specFiles(spec.specDir), state: { stage: 'draft' } }), 'draft')
      assert.equal('approvalHash' in saved, false)
      assert.equal(await approvalIsStale(spec.specDir, saved), false)
    })

  await test('artifactsHash: галочки не сбрасывают Г1, правка состава — сбрасывает', async () => {
      const workspace = path.join(tmp, 'ws-hash-progress')
      await mkdir(workspace, { recursive: true })
      const spec = await createSpec(workspace, 'context/spec', 'Прогресс и одобрение', '# {{TOPIC}}')
      const tasksFile = path.join(spec.specDir, 'tasks.md')
      const specFile = path.join(spec.specDir, 'functional-spec.md')
      const open = '- [ ] **Slice 1: схема [FR-001]**\n  - [ ] T-001 — миграция [Agent: coder]\n'
      const done = '- [x] **Slice 1: схема [FR-001]**\n  - [x] T-001 — миграция [Agent: coder]\n'
      await writeFile(specFile, '### FR-001 — Схема\n- [ ] AC-001 — When a, then b.\n')
      await writeFile(tasksFile, open)
      const approved = await artifactsHash(spec.specDir)
      await writeFile(tasksFile, done)
      assert.equal(await artifactsHash(spec.specDir), approved, 'прогресс [x] не сбрасывает одобрение')
      // Галочки AC отмечает проверка — это тоже прогресс, а не объём.
      await writeFile(specFile, '### FR-001 — Схема\n- [x] AC-001 — When a, then b.\n')
      assert.equal(await artifactsHash(spec.specDir), approved, 'галочки AC не сбрасывают одобрение')
      await writeFile(tasksFile, `${done}  - [ ] T-002 — тест [Agent: reviewer]\n`)
      assert.notEqual(await artifactsHash(spec.specDir), approved, 'правка состава сбрасывает одобрение')
    })

  await test('FR-002: ручная правка на review отменяет приёмку и метит отчёт устаревшим', async () => {
      const workspace = path.join(tmp, 'ws-stale-verified')
      await mkdir(workspace, { recursive: true })
      const spec = await createSpec(workspace, 'context/spec', 'Поздняя правка', '# {{TOPIC}}')
      await writeFile(path.join(spec.specDir, 'functional-spec.md'), GOOD_SPEC)
      await writeFile(path.join(spec.specDir, 'technical-considerations.md'), '# tech')
      const startTasks = '- [x] **Slice 1: схема и тест [FR-001,FR-002,FR-003]**\n  - [x] T-001 — тест [Agent: reviewer]\n'
      await writeFile(path.join(spec.specDir, 'tasks.md'), startTasks)
      await writeFile(path.join(spec.specDir, 'verification-report.md'), '# Verification Report\n')
      const hash = await artifactsHash(spec.specDir)
      const state = { spec: spec.dir, stage: 'review', approvalHash: hash }
      assert.equal(await approvalIsStale(spec.specDir, state), false)
      // Содержательная правка: новый FR в спеке, слайс в tasks.md его покрывает.
      await writeFile(path.join(spec.specDir, 'functional-spec.md'), `${GOOD_SPEC}\n\n### FR-009 — Новый объём\n- [ ] AC-009 — When вызван, then работает.\n`)
      await writeFile(path.join(spec.specDir, 'tasks.md'), startTasks.replace('[FR-001,FR-002,FR-003]', '[FR-001,FR-002,FR-003,FR-009]'))
      assert.equal(await approvalIsStale(spec.specDir, state), true)
      const stateFile = '.dspec/state.json'
      await writeState(workspace, stateFile, state)
      await invalidateStaleApproval({ workspace, stateFile, specDir: spec.specDir, state })
      // Отчёт остаётся на диске, но помечен устаревшим: verify вернёт свежесть.
      assert.equal(existsSync(path.join(spec.specDir, 'verification-report.md')), true)
      const saved = JSON.parse(await readFile(path.join(workspace, stateFile), 'utf8'))
      assert.equal('approvalHash' in saved, false)
      assert.equal(typeof saved.reportStaleAt, 'string')
      // План полный — правка снова ждёт Г1: стадия по файлам ready, не review.
      assert.equal(await deriveStage(spec.specDir, saved), 'ready')
      // Новее отметки — отчёт снова рабочий: задачи закрыты, стадия review.
      const fresh = { ...saved, reportStaleAt: new Date(Date.now() - 60_000).toISOString() }
      assert.equal(await deriveStage(spec.specDir, fresh), 'review')
    })

  await test('FR-007: сброс одобрения в сессии пишется в каталог спеки', async () => {
      const workspace = path.join(tmp, 'ws-session-reset')
      await mkdir(workspace, { recursive: true })
      const spec = await createSpec(workspace, 'context/spec', 'Сессия', GOOD_SPEC)
      const tasksFile = path.join(spec.specDir, 'tasks.md')
      await writeFile(tasksFile, '- [ ] **Slice 1: x [FR-001]**\n  - [ ] T-001 — тест [Agent: reviewer]\n')
      const hash = await artifactsHash(spec.specDir)
      const state = { spec: spec.dir, stage: 'working', approvalHash: hash, session: { id: 'session-x', name: 'X' } }
      const config = { stateFile: '.dspec/state.json', specsDir: 'context/spec' }
      await writeSessionState(workspace, config, 'session-x', 'X', state)
      // Правка состава артефактов после одобрения.
      await writeFile(tasksFile, '- [ ] **Slice 1: x [FR-001]**\n  - [ ] T-001 — тест [Agent: reviewer]\n  - [ ] T-002 — ещё [Agent: coder]\n')
      const sessionFile = '.dspec/sessions/session-x.json'
      const sessionState = await readSessionState(workspace, config, 'session-x')
      assert.equal(await invalidateStaleApproval({ workspace, stateFile: sessionFile, specDir: spec.specDir, state: sessionState }), true)
      // Техспеки нет — план неполный (FR-005, спека 021). Ни writeSessionState,
      // ни invalidateStaleApproval стадию по файлам не считают: после правки
      // сессия читает ready как слово команды, а работы начнёт build по файлам.
      const saved = JSON.parse(await readFile(path.join(spec.specDir, 'state.json'), 'utf8'))
      assert.equal(saved.stage, 'ready')
      assert.equal(typeof saved.reportStaleAt, 'string')
      const after = await readSessionState(workspace, config, 'session-x')
      assert.equal(after.stage, saved.stage)
      const pointer = JSON.parse(await readFile(path.join(workspace, '.dspec', 'sessions', 'session-x.json'), 'utf8'))
      assert.equal(pointer.stage, undefined, 'в сессии остаётся только указатель')
    })
}
