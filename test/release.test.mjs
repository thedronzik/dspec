import test from 'node:test'
import assert from 'node:assert/strict'

import { acceptanceProblems, bumpVersionBadge, findEntry, parseChangelog, readmeVersionBadge, releaseProblems, versionBadgeProblems } from '../lib/release.js'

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
  assert.match(acceptanceProblems(undefined, completed).join('; '), /нет активной спеки/)
  assert.deepEqual(acceptanceProblems({ spec: '001-demo' }, completed), [])
  assert.match(acceptanceProblems({ spec: '001-demo' }, draft).join('; '), /не принята/)
  assert.match(acceptanceProblems({ spec: '001-demo' }, '').join('; '), /не принята/)
})

test('releaseProblems: новая запись должна быть сверху', () => {
  const stale = '## 1.4.3 — 2026-12-03\n\n- старое.\n\n## 1.5.0 — 2026-12-03\n\n- новое.\n'
  assert.match(releaseProblems(stale, '1.5.0').join('; '), /не сверху/)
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
