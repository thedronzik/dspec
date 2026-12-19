import test from 'node:test'
import assert from 'node:assert/strict'

import { acceptanceProblems, acceptedSpecOf, bumpVersionBadge, findEntry, parseChangelog, readmeVersionBadge, releaseAcceptance, releaseEntity, releaseProblems, versionBadgeProblems } from '../lib/release.js'

const CHANGELOG = [
  '# Changelog',
  '',
  '## 1.5.0 — 2026-12-03',
  '',
  '- Настройки: таблица и мастер.',
  '',
  '## 1.4.3 — 2026-12-03',
  '',
  '- Значок и локали.',
].join('\n')

test('parseChangelog: версии, даты и тело', () => {
  const entries = parseChangelog(CHANGELOG)
  assert.equal(entries.length, 2)
  assert.equal(entries[0].version, '1.5.0')
  assert.equal(entries[0].date, '2026-12-03')
  assert.match(entries[0].body, /мастер/)
  assert.match(entries[0].text, /## 1\.5\.0 — 2026-12-03/)
})

test('findEntry: находит запись версии', () => {
  assert.equal(findEntry(CHANGELOG, '1.4.3').version, '1.4.3')
  assert.equal(findEntry(CHANGELOG, '9.9.9'), undefined)
})

test('releaseEntity: тег, заголовок и описание из записи CHANGELOG', () => {
  assert.deepEqual(releaseEntity('1.5.0', findEntry(CHANGELOG, '1.5.0')), {
    tag: 'v1.5.0',
    title: 'v1.5.0',
    notes: '## 1.5.0 — 2026-12-03\n\n- Настройки: таблица и мастер.',
  })
  // Без записи релиз всё равно именуется тегом, но описание пустое.
  assert.deepEqual(releaseEntity('1.6.0'), { tag: 'v1.6.0', title: 'v1.6.0', notes: '' })
})

test('releaseProblems: нет записи / дубль / пустая', () => {
  assert.deepEqual(releaseProblems(CHANGELOG, '1.5.0'), [])
  assert.match(releaseProblems(CHANGELOG, '9.9.9').join('; '), /нет записи/)
  const twice = `${CHANGELOG}\n## 1.4.3 — 2026-12-04\n\n- Ещё раз.\n`
  assert.match(releaseProblems(twice, '1.4.3').join('; '), /2 записи/)
  const empty = '## 1.5.0 — 2026-12-03\n\n## 1.4.3 — 2026-12-03\n\n- x\n'
  assert.match(releaseProblems(empty, '1.5.0').join('; '), /пустая/)
})

test('acceptanceProblems: релиз только после приёмки', () => {
  const draft = '- **Status:** Draft\n'
  const completed = '- **Status:** Completed\n'
  const accepted = '2026-12-19T10:00:00.000Z'
  assert.match(acceptanceProblems(undefined, completed).join('; '), /нет активной спеки/)
  // Решение о приёмке — stage done + acceptedAt в state.json; Status: в markdown не нужен.
  assert.deepEqual(acceptanceProblems({ spec: '001-demo', stage: 'done', acceptedAt: accepted }, ''), [])
  assert.deepEqual(acceptanceProblems({ spec: '001-demo', stage: 'done', acceptedAt: accepted }, draft), [])
  assert.match(acceptanceProblems({ spec: '001-demo' }, draft).join('; '), /не принята/)
  assert.match(acceptanceProblems({ spec: '001-demo' }, '').join('; '), /не принята/)
  // Legacy: стадия done без acceptedAt + Status: Completed принимается как fallback.
  assert.deepEqual(acceptanceProblems({ spec: '001-demo', stage: 'done' }, completed), [])
  assert.match(acceptanceProblems({ spec: '001-demo', stage: 'done' }, draft).join('; '), /не принята/)
  // Legacy: Status: Completed без state-решения принимается как fallback.
  assert.deepEqual(acceptanceProblems({ spec: '010-legacy' }, completed), [])
  assert.deepEqual(acceptanceProblems({ spec: '010-legacy', stage: 'completed' }, completed), [])
  // Явный stage не done перебивает старую строку Status: Completed.
  assert.match(acceptanceProblems({ spec: '026-wip', stage: 'review', acceptedAt: accepted }, completed).join('; '), /не принята/)
  assert.match(acceptanceProblems({ spec: '026-wip', stage: 'working', acceptedAt: accepted }, completed).join('; '), /не принята/)
  // «Принято с замечаниями» — не приёмка для релиза: долг блокирует тег.
  const debt = { spec: '001-demo', stage: 'done', acceptedAt: accepted, acceptanceDebt: ['AC-002: FAIL'] }
  assert.match(acceptanceProblems(debt, completed).join('; '), /принята с замечаниями.*AC-002/)
  assert.deepEqual(acceptanceProblems({ ...debt, acceptanceDebt: [] }, completed), [])
  assert.deepEqual(acceptanceProblems({ ...debt, acceptanceDebt: null }, completed), [])
})

test('releaseProblems: новая запись должна быть сверху', () => {
  const stale = '## 1.4.3 — 2026-12-03\n\n- старое.\n\n## 1.5.0 — 2026-12-03\n\n- новое.\n'
  assert.match(releaseProblems(stale, '1.5.0').join('; '), /не сверху/)
})

test('acceptedSpecOf: принятая спека каталога с самым свежим acceptedAt', () => {
  const specs = [
    // Старая принятая спека — как 010 в общем state.json.
    { id: '010-old', state: { stage: 'done', acceptedAt: '2026-12-05T19:24:12.056Z' } },
    { id: '013-mid', state: { stage: 'done', acceptedAt: '2026-12-05T21:00:00.000Z' } },
    { id: '015-new', state: { stage: 'done', acceptedAt: '2026-12-06T09:00:00.000Z' } },
    // Незавершённые и битые элементы не участвуют в выборе.
    { id: '016-wip', state: { stage: 'review', acceptedAt: '2026-12-06T10:00:00.000Z' } },
    { id: '019-working', state: { stage: 'working', acceptedAt: '2026-12-06T11:00:00.000Z' } },
    { id: '017-noauto', state: { stage: 'done' } },
    { id: '018-ptr', state: { stage: 'done', acceptedAt: '2026-12-01' } },
    { id: '', state: { stage: 'done', acceptedAt: '2026-12-07T00:00:00.000Z' } },
    null,
    'мусор',
  ]
  assert.deepEqual(acceptedSpecOf(specs), { id: '015-new', acceptedAt: '2026-12-06T09:00:00.000Z' })
  // Нет принятых спек — нет выбора: review не считается приёмкой.
  assert.equal(acceptedSpecOf([{ id: '016', state: { stage: 'review' } }]), undefined)
  assert.equal(acceptedSpecOf([]), undefined)
  assert.equal(acceptedSpecOf(undefined), undefined)
  // Старое имя `completed` читается как done и выигрывает по свежести,
  // но проигрывает более новой уже-`done` спеке.
  assert.equal(acceptedSpecOf([
    { id: '010-legacy', state: { stage: 'completed', acceptedAt: '2026-12-06T09:00:00.000Z' } },
  ]).id, '010-legacy')
  // Порядок чтения не влияет: то же самое при обратном обходе.
  assert.equal(acceptedSpecOf([...specs].reverse()).id, '015-new')
  // Равные даты решает номер, порядок тоже не важен.
  const same = '2026-12-06T09:00:00.000Z'
  assert.equal(acceptedSpecOf([
    { id: '014-b', state: { stage: 'done', acceptedAt: same } },
    { id: '016-c', state: { stage: 'done', acceptedAt: same } },
  ]).id, '016-c')
  assert.equal(acceptedSpecOf([
    { id: '016-c', state: { stage: 'done', acceptedAt: same } },
    { id: '014-b', state: { stage: 'done', acceptedAt: same } },
  ]).id, '016-c')
  // Спека без acceptedAt не вытесняет спеку с датой.
  assert.equal(acceptedSpecOf([
    { id: '009-empty', state: { stage: 'done' } },
    { id: '008-dated', state: { stage: 'done', acceptedAt: same } },
  ]).id, '008-dated')
})

test('releaseAcceptance: приёмка проверяется по каталогу спек, а не по общему state', () => {
  const completed = '- **Status:** Completed\n'
  const draft = '- **Status:** Draft\n'
  // Общий state указывает на старую спеку 010; в каталоге принята 015 (stage done).
  const state = { spec: '010-old', stage: 'done' }
  const specs = [
    { id: '010-old', state: { stage: 'done', acceptedAt: '2026-12-05T19:24:12.056Z' }, specText: completed },
    { id: '015-new', state: { stage: 'done', acceptedAt: '2026-12-06T09:00:00.000Z' }, specText: completed },
  ]
  const picked = releaseAcceptance({ state, specText: completed, specs })
  assert.equal(picked.source, 'catalog')
  assert.equal(picked.id, '015-new')
  assert.equal(picked.acceptedAt, '2026-12-06T09:00:00.000Z')
  assert.deepEqual(picked.problems, [])

  // Решение о приёмке 015 — из state.json; отсутствие Status: в markdown гейт не закрывает.
  // А спека в review не принята, даже если в markdown остался старый Status: Completed.
  const broken = releaseAcceptance({
    state,
    specText: completed,
    specs: [
      { id: '010-old', state: { stage: 'done', acceptedAt: '2026-12-05T19:24:12.056Z' }, specText: completed },
      { id: '015-new', state: { stage: 'review', acceptedAt: '2026-12-06T09:00:00.000Z' }, specText: completed },
    ],
  })
  assert.equal(broken.id, '010-old')
  assert.deepEqual(broken.problems, [])

  // Спека в review не принята: приёмочный гейт идёт к активной спеке из state.
  const fallback = releaseAcceptance({
    state: { spec: '016-wip', stage: 'review' },
    specText: draft,
    specs: [{ id: '016-wip', state: { stage: 'review', acceptedAt: '2026-12-06T10:00:00.000Z' }, specText: draft }],
  })
  assert.equal(fallback.source, 'state')
  assert.equal(fallback.id, '016-wip')
  assert.match(fallback.problems.join('; '), /016-wip не принята/)
  // Без state и без каталога — та же ошибка, что и раньше.
  const none = releaseAcceptance({})
  assert.equal(none.source, 'state')
  assert.match(none.problems.join('; '), /нет активной спеки/)
  // В каталоге есть принятая спека — общий state без указателя не мешает.
  const catalogWins = releaseAcceptance({
    state: undefined,
    specs: [{ id: '015-new', state: { stage: 'done', acceptedAt: '2026-12-06T09:00:00.000Z' }, specText: completed }],
  })
  assert.equal(catalogWins.source, 'catalog')
  assert.deepEqual(catalogWins.problems, [])
  // Долг приёмки в состоянии принятой спеки блокирует релиз: «принято с
  // замечаниями» — не то же самое, что приёмка.
  const debt = releaseAcceptance({
    state: undefined,
    specs: [{
      id: '015-new',
      state: { stage: 'done', acceptedAt: '2026-12-06T09:00:00.000Z', acceptanceDebt: ['AC-006: FAIL'] },
      specText: completed,
    }],
  })
  assert.equal(debt.source, 'catalog')
  assert.match(debt.problems.join('; '), /015-new принята с замечаниями.*AC-006/)
  // Состояние done + acceptedAt принимается независимо от строки Status: в артефакте.
  const stateOnly = releaseAcceptance({
    state: undefined,
    specs: [{ id: '015-new', state: { stage: 'done', acceptedAt: '2026-12-06T09:00:00.000Z' }, specText: draft }],
  })
  assert.deepEqual(stateOnly.problems, [])
})

test('bumpVersionBadge: version и changelog в шапке README', () => {
  const readme = [
    '<a href="https://github.com/thedronzik/dspec/releases"><img alt="version" src="https://img.shields.io/badge/version-1.8.2-4d6bfe?style=flat-square"></a>',
    '<a href="CHANGELOG.md"><img alt="changelog" src="https://img.shields.io/badge/changelog-1.8.2-6b7fa8?style=flat-square"></a>',
  ].join('\n')
  assert.equal(readmeVersionBadge(readme), '1.8.2')
  const bumped = bumpVersionBadge(readme, '1.9.0')
  assert.match(bumped, /badge\/version-1\.9\.0-/)
  assert.match(bumped, /badge\/changelog-1\.9\.0-/)
  assert.deepEqual(versionBadgeProblems(bumped, '1.9.0'), [])
  assert.match(versionBadgeProblems(readme, '1.9.0').join('; '), /бейдж version/)
  assert.equal(bumpVersionBadge('без бейджей', '1.9.0'), 'без бейджей')
  assert.equal(readmeVersionBadge('без бейджей'), undefined)
  // Невалидная версия — текст не меняется: опечатка в аргументе не портит шапку.
  assert.equal(bumpVersionBadge(readme, 'release'), readme)
})
