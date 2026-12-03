#!/usr/bin/env node
/**
 * Выпуск версии: проверка лога изменений → тесты → тег с текстом записи → пуш.
 *
 *   node scripts/release.mjs <версия> [--dry-run]
 *
 * Без записи в CHANGELOG.md для этой версии скрипт падает и ничего не тегирует.
 */

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import { findEntry, releaseProblems } from '../lib/release.js'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const version = args.find((arg) => !arg.startsWith('--'))

if (version === undefined) {
  console.error('использование: node scripts/release.mjs <версия> [--dry-run]')
  process.exit(1)
}

const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
if (manifest.version !== version) {
  console.error(`версия в package.json — ${manifest.version}, а релиз просит ${version}`)
  process.exit(1)
}

const changelog = readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8')
const problems = releaseProblems(changelog, version)
if (problems.length > 0) {
  console.error(['релиз остановлен:', ...problems.map((problem) => `- ${problem}`)].join('\n'))
  process.exit(1)
}

const entry = findEntry(changelog, version)
if (dryRun) {
  console.log(`[dry-run] ${entry.text}`)
  process.exit(0)
}

const git = (args) => execFileSync('git', args, { cwd: root, stdio: 'inherit' })
// Тесты обязательны: без зелёного набора версия не выпускается.
const node = (args) => execFileSync(process.execPath, args, {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
})
node(['test/verify.mjs'])
node(['--test', 'test/release.test.mjs'])

git(['tag', '-a', `v${version}`, '-m', entry.text])
git(['push', 'origin', 'HEAD'])
git(['push', 'origin', `v${version}`])
console.log(`выпущено: v${version}`)
