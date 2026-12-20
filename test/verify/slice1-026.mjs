/**
 * Спека 026, Slice 1 (FR-001): служебные поля и статус только в state.json.
 * Создание спеки без шапки, accept без правки markdown и без сброса Г1,
 * legacy `Status: Completed`, решение о done из state.json в гейтах и панели.
 *
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { approvalIsStale, artifactsHash, invalidateStaleApproval } from '../../lib/approval.js'
import { acceptanceProblems, acceptedSpecOf, releaseAcceptance } from '../../lib/release.js'
import { deriveStage, readSpecState, specFiles, stageFromFiles, writeSpecState, writeState } from '../../lib/state.js'
import { commandHost, panelHost, workspaceWithSpec } from './accept-stale.mjs'
import { GOOD_SPEC } from './checks.mjs'

const ROOT = new URL('../../', import.meta.url)
const SERVICE_FIELD_RE = /^\s*-\s*\*\*(Status|Created|Spec|Date):\*\*/mu
const DATED_CHANGE_RE = /^\s*-\s*\d{4}-\d{2}-\d{2}\s+—/mu

/** Спека с закрытыми задачами и свежим отчётом — стадия review. */
async function writeReview(dir, specDir) {
  await writeFile(path.join(specDir, 'functional-spec.md'), GOOD_SPEC)
  await writeFile(path.join(specDir, 'technical-considerations.md'), '# tech\n')
  await writeFile(
    path.join(specDir, 'tasks.md'),
    '- [x] **Slice 1: работа и тест [FR-001,FR-002,FR-003]**\n  - [x] T-001 — тест [Agent: reviewer]\n',
  )
  await writeFile(path.join(specDir, 'verification-report.md'), [
    '| FR | AC | Проверка | Доказательство | Статус |',
    '|---|---|---|---|---|',
    '| FR-001 | AC-001 | тест | `node test` → OK | PASS |',
  ].join('\n'))
  await mkdir(path.join(dir, '.dspec', 'sessions'), { recursive: true })
  await writeFile(
    path.join(dir, '.dspec', 'sessions', 's1.json'),
    JSON.stringify({ spec: path.basename(specDir), session: { id: 's1', name: 'S' } }),
  )
}

/** Текст шаблона с подставленными значениями. */
function hydrated(template) {
  return template
    .replaceAll('{{TOPIC}}', 'Демо')
    .replaceAll('{{ID}}', '001')
    .replaceAll('{{SLUG}}', 'demo')
    .replaceAll('{{DATE}}', '2026-12-19')
}

export async function run({ test, tmp }) {
  await test('FR-001: шаблоны без служебных полей и дат Change Log', async () => {
    for (const name of ['functional-spec.md', 'technical-considerations.md', 'verification-report.md']) {
      const text = await readFile(new URL(`templates/${name}`, ROOT), 'utf8')
      assert.doesNotMatch(text, SERVICE_FIELD_RE, `${name}: служебное поле в шаблоне`)
      assert.doesNotMatch(text, DATED_CHANGE_RE, `${name}: дата в Change Log`)
      assert.doesNotMatch(hydrated(text), SERVICE_FIELD_RE, `${name}: служебное поле после подстановки`)
      assert.doesNotMatch(hydrated(text), /\{\{(DATE|ID|SLUG|TOPIC)\}\}/, `${name}: заготовка осталась`)
    }
  })

  await test('AC-001: /dspec new — служебных полей нет, stage и createdAt в state.json', async () => {
    const { dir } = await workspaceWithSpec('dspec-026-new-')
    try {
      const out = await commandHost().run(dir, 'new Экспорт отчёта')
      assert.equal(out.kind, 'success', out.text)
      const specsRoot = path.join(dir, 'context', 'spec')
      const created = (await readdir(specsRoot)).find((name) => name.endsWith('-eksport-otcheta'))
      assert.ok(created !== undefined, `спека не создана: ${(await readdir(specsRoot)).join(', ')}`)
      const specDir = path.join(specsRoot, created)
      const specText = await readFile(path.join(specDir, 'functional-spec.md'), 'utf8')
      assert.match(specText, /^# Functional Specification: Экспорт отчёта$/m)
      assert.doesNotMatch(specText, SERVICE_FIELD_RE, 'в functional-spec.md есть служебное поле')
      assert.doesNotMatch(specText, DATED_CHANGE_RE, 'дата в Change Log')
      const state = await readSpecState(specDir)
      assert.equal(state.stage, 'draft')
      assert.equal(Number.isFinite(Date.parse(state.createdAt ?? '')), true, `createdAt: ${JSON.stringify(state)}`)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-002: accept меняет только state.json; functional-spec.md и отпечаток Г1 прежние', async () => {
    const { dir, specDir } = await workspaceWithSpec('dspec-026-accept-')
    try {
      await writeReview(dir, specDir)
      const file = path.join(specDir, 'functional-spec.md')
      const beforeText = await readFile(file, 'utf8')
      const hash = await artifactsHash(specDir)
      await writeSpecState(specDir, {
        stage: 'review', approvedAt: '2026-12-05T09:00:00.000Z', approvalHash: hash,
      })
      const out = await commandHost().run(dir, 'accept')
      assert.equal(out.kind, 'success', out.text)
      assert.equal(await readFile(file, 'utf8'), beforeText, 'accept переписал functional-spec.md')
      const saved = await readSpecState(specDir)
      assert.equal(saved.stage, 'done')
      assert.equal(typeof saved.acceptedAt, 'string')
      assert.equal(saved.approvalHash, hash)
      assert.equal(await artifactsHash(specDir), hash, 'отпечаток одобрения изменился после accept')
      assert.equal(await approvalIsStale(specDir, saved), false, 'Г1 устарел после приёмки')
      assert.equal(await deriveStage(specDir, saved), 'done')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-003: замечание сбрасывает approvalHash/acceptedAt и не трогает markdown', async () => {
    const { dir, specDir } = await workspaceWithSpec('dspec-026-fix-')
    try {
      await writeReview(dir, specDir)
      const specFile = path.join(specDir, 'functional-spec.md')
      const legacyText = `${GOOD_SPEC}\n\n- **Status:** Completed\n`
      await writeFile(specFile, legacyText)
      await writeSpecState(specDir, {
        stage: 'done', approvedAt: '2026-12-05T09:00:00.000Z', acceptedAt: '2026-12-05T10:00:00.000Z', approvalHash: await artifactsHash(specDir),
      })
      // Без своей сессии хост читает общий .dspec/state.json — он указывает на
      // активную спеку (иначе замечание уходит в чужой state). Отчёт сдвинуты
      // в прошлое: отметка замечания reportStaleAt имеет шаг 1 мс, и на грубой
      // метке времени (FAT) отчёт и отметка попадают в одну мс — стадия после
      // правки зависит от порядка записи. Прошлый отчёт всегда устаревший.
      await writeState(dir, '.dspec/state.json', { spec: '001-demo', stage: 'review' })
      const report = path.join(specDir, 'verification-report.md')
      const past = new Date(Date.now() - 60_000)
      await utimes(report, past, past)
      const out = await commandHost().run(dir, 'поправить AC-001')
      assert.equal(out.kind, 'success', out.text)
      assert.equal(await readFile(specFile, 'utf8'), legacyText, 'замечание переписало markdown статусом')
      const saved = await readSpecState(specDir)
      assert.equal('approvalHash' in saved, false, 'approvalHash не сброшен')
      assert.equal('acceptedAt' in saved, false, 'acceptedAt не сброшен')
      assert.equal(saved.acceptanceDebt, undefined, 'долг приёмки не снят')
      assert.equal(saved.stage, 'ready', 'state.json должен получить stage: ready')
      assert.equal(await deriveStage(specDir, saved), 'ready')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-003: устаревшее одобрение сбрасывается только в state.json', async () => {
    const { dir, specDir } = await workspaceWithSpec('dspec-026-stale-')
    try {
      await writeReview(dir, specDir)
      const specFile = path.join(specDir, 'functional-spec.md')
      const legacyText = `${GOOD_SPEC}\n\n- **Status:** Completed\n`
      await writeFile(specFile, legacyText)
      await writeSpecState(specDir, {
        stage: 'done', approvedAt: '2026-12-05T09:00:00.000Z', acceptedAt: '2026-12-05T10:00:00.000Z', approvalHash: 'deadbeefdeadbeef',
      })
      const reset = await invalidateStaleApproval({
        workspace: dir, stateFile: '.dspec/sessions/s1.json', specDir, state: await readSpecState(specDir),
      })
      assert.equal(reset, true)
      assert.equal(await readFile(specFile, 'utf8'), legacyText, 'invalidateStaleApproval переписал markdown')
      const saved = await readSpecState(specDir)
      assert.equal(saved.stage, 'ready')
      assert.equal('approvalHash' in saved, false)
      assert.equal('acceptedAt' in saved, false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-004: legacy Status: Completed без acceptedAt остаётся done и не переписывается', async () => {
    const dir = path.join(tmp, 'ws-026-legacy')
    await mkdir(path.join(dir, '.dspec', 'sessions'), { recursive: true })
    const specDir = path.join(dir, 'context', 'spec', '010-legacy')
    await mkdir(specDir, { recursive: true })
    const legacyText = `${GOOD_SPEC}\n\n- **Status:** Completed\n`
    const specFile = path.join(specDir, 'functional-spec.md')
    await writeFile(specFile, legacyText)
    assert.equal(stageFromFiles({ specStatus: 'Completed', state: { stage: 'ready' } }), 'done')
    assert.equal(await deriveStage(specDir, {}), 'done')
    assert.equal((await specFiles(specDir, {})).specStatus, 'Completed')
    assert.equal(await readFile(specFile, 'utf8'), legacyText, 'legacy-артефакт переписан')
    // Явный не-done stage без acceptedAt/reportStaleAt не мешает legacy-признаку;
    // релизный гейт трактует такую спеку так же (без расхождения панель/релиз).
    assert.equal(stageFromFiles({ specStatus: 'Completed', state: { stage: 'review' } }), 'done')
    assert.deepEqual(acceptanceProblems({ spec: '010-legacy', stage: 'review' }, '- **Status:** Completed\n'), [])
    // Накопленный acceptedAt без done — не приёмка: решает stage.
    assert.notEqual(await deriveStage(specDir, { stage: 'ready', acceptedAt: '2026-12-05T10:00:00.000Z' }), 'done')
  })

  await test('AC-005: панель и гейты берут done из state.json, а не из Status: в markdown', async () => {
    const { dir, specDir } = await workspaceWithSpec('dspec-026-panel-')
    try {
      await mkdir(path.join(dir, '.dspec', 'sessions'), { recursive: true })
      await writeFile(
        path.join(dir, '.dspec', 'sessions', 's1.json'),
        JSON.stringify({ spec: '001-demo', session: { id: 's1', name: 'S' } }),
      )
      const specFile = path.join(specDir, 'functional-spec.md')
      await writeFile(specFile, GOOD_SPEC)
      await writeFile(path.join(specDir, 'technical-considerations.md'), '# tech\n')
      await writeFile(path.join(specDir, 'tasks.md'), '- [ ] **Slice 1: работа [FR-001,FR-002,FR-003]**\n  - [ ] T-001 — тест [Agent: reviewer]\n')
      const agent = { session: { header: { id: 's1', cwd: dir } } }
      const payload = panelHost(dir, 's1', { s1: agent })
      // Status: Completed в тексте, но state.json уже переоткрыт (reportStaleAt) — не done.
      await writeFile(specFile, `${GOOD_SPEC}\n\n- **Status:** Completed\n`)
      await writeSpecState(specDir, { stage: 'ready', reportStaleAt: '2026-12-19T10:00:00.000Z' })
      const notDone = await payload()
      assert.equal(notDone.stage, 'ready')
      assert.equal(notDone.specs[0].done, false)
      assert.equal(notDone.warnings.some((w) => /закрыто по артефакту/.test(w)), false, 'предупреждение по старому Status:')
      // Legacy-спека без stage и acceptedAt: Status: Completed даёт done и предупреждение.
      await writeFile(path.join(specDir, 'state.json'), '{}\n')
      const legacy = await payload()
      assert.equal(legacy.stage, 'done')
      assert.equal(legacy.warnings.some((w) => /закрыто по артефакту/.test(w)), true)
      // state.json: stage done + acceptedAt, текст без Status: — done.
      await writeFile(specFile, GOOD_SPEC)
      await writeSpecState(specDir, {
        stage: 'done', approvedAt: '2026-12-05T09:00:00.000Z', acceptedAt: '2026-12-05T10:00:00.000Z', approvalHash: await artifactsHash(specDir),
      })
      const done = await payload()
      assert.equal(done.stage, 'done')
      assert.equal(done.specs[0].done, true)
      assert.equal(done.gates.gate1, 'approved')
      assert.equal(done.warnings.some((w) => /закрыто по артефакту/.test(w)), false, `лишнее предупреждение: ${done.warnings.join('; ')}`)
      // Решение о done из state.json, а не из строки в markdown.
      const source = await readFile(new URL('lib/panel.js', ROOT), 'utf8')
      const warning = source.slice(source.indexOf('function acceptedByArtifactWarning'), source.indexOf('function createPanel'))
      const warningCode = warning
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
        .replace(/'(?:[^'\\]|\\.)*'/g, "''")
      assert.equal(/Status:/.test(warningCode), false, 'предупреждение панели снова смотрит на Status:')
      assert.match(warning, /specStatus !== 'Completed'/, 'legacy-признак предупреждения потерян')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-005: релизный гейт решает по state.json; legacy Status: Completed — только fallback', () => {
    const draft = '- **Status:** Draft\n'
    const completed = '- **Status:** Completed\n'
    // Новый контракт: решение — stage/acceptedAt в state.json, строки Status: нет вовсе.
    assert.deepEqual(acceptanceProblems({ spec: '026-modern', stage: 'done', acceptedAt: '2026-12-19T10:00:00.000Z' }, ''), [])
    assert.deepEqual(acceptanceProblems({ spec: '026-modern', stage: 'done', acceptedAt: '2026-12-19T10:00:00.000Z' }, draft), [])
    // Status: Completed в markdown при stage != done приёмкой не считается.
    assert.match(acceptanceProblems({ spec: '026-wip', stage: 'review', acceptedAt: '2026-12-19T10:00:00.000Z' }, completed).join('; '), /не принята/)
    assert.match(acceptanceProblems({ spec: '026-wip', stage: 'working', acceptedAt: '2026-12-19T10:00:00.000Z' }, completed).join('; '), /не принята/)
    // Legacy fallback: acceptedAt нет, stage нет или done/completed — читается Status: Completed.
    assert.deepEqual(acceptanceProblems({ spec: '010-legacy' }, completed), [])
    assert.deepEqual(acceptanceProblems({ spec: '010-legacy', stage: 'completed' }, completed), [])
    assert.deepEqual(acceptanceProblems({ spec: '010-legacy', stage: 'done' }, completed), [])
    assert.match(acceptanceProblems({ spec: '010-legacy' }, draft).join('; '), /не принята/)
    // Каталог спек: принята по state.json — гейт открыт.
    assert.equal(acceptedSpecOf([{ id: '026-modern', state: { stage: 'done', acceptedAt: '2026-12-19T10:00:00.000Z' } }]).id, '026-modern')
    const picked = releaseAcceptance({
      state: undefined,
      specs: [{ id: '026-modern', state: { stage: 'done', acceptedAt: '2026-12-19T10:00:00.000Z' }, specText: '' }],
    })
    assert.equal(picked.source, 'catalog')
    assert.deepEqual(picked.problems, [])
    const active = releaseAcceptance({
      state: { spec: '026-modern', stage: 'done', acceptedAt: '2026-12-19T10:00:00.000Z' },
      specText: '',
      specs: [],
    })
    assert.deepEqual(active.problems, [])
  })
}
