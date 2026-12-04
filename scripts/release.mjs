#!/usr/bin/env node
/**
 * Выпуск версии: приёмка → лог изменений → тесты → тег с текстом записи → пуш.
 *
 *   node scripts/release.mjs <версия> [--dry-run] [--workspace <путь>]
 *
 * Релиз возможен только после `/dspec accept`: у активной спеки должен стоять
 * `Status: Completed`. Без записи в CHANGELOG.md тег не ставится.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import { acceptanceProblems, bumpVersionBadge, findEntry, releaseProblems } from '../lib/release.js'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')

const workspaceFlag = args.indexOf('--workspace')
if (workspaceFlag !== -1 && (args[workspaceFlag + 1] === undefined || args[workspaceFlag + 1].startsWith('--'))) {
  console.error('использование: node scripts/release.mjs <версия> [--dry-run] [--workspace <путь>]')
  process.exit(1)
}
const workspace = workspaceFlag === -1
  ? findWorkspace(root)
  : path.resolve(args[workspaceFlag + 1])
const version = args.find((arg, index) => !arg.startsWith('--') && !(workspaceFlag !== -1 && index === workspaceFlag + 1))

if (version === undefined) {
  console.error('использование: node scripts/release.mjs <версия> [--dry-run] [--workspace <путь>]')
  process.exit(1)
}

/** Рабочая папка с .dspec: сам репозиторий или его родитель. */
function findWorkspace(start) {
  for (const candidate of [start, path.dirname(start)]) {
    if (existsSync(path.join(candidate, '.dspec', 'state.json'))) return candidate
  }
  return start
}

const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
if (manifest.version !== version) {
  console.error(`версия в package.json — ${manifest.version}, а релиз просит ${version}`)
  process.exit(1)
}

// Релиз только после приёмки: пока спека не Completed, ничего не выпускаем.
let state
let specText = ''
try {
  state = JSON.parse(readFileSync(path.join(workspace, '.dspec', 'state.json'), 'utf8'))
} catch {
  state = undefined
}
if (state?.spec !== undefined) {
  let specsDir = 'context/spec'
  try {
    specsDir = JSON.parse(readFileSync(path.join(workspace, '.dspec', 'config.json'), 'utf8')).specsDir ?? specsDir
  } catch {
    // конфига нет — каталог спек по умолчанию
  }
  try {
    specText = readFileSync(path.join(workspace, specsDir, state.spec, 'functional-spec.md'), 'utf8')
  } catch {
    specText = ''
  }
}
const notAccepted = acceptanceProblems(state, specText)
if (notAccepted.length > 0) {
  console.error(['релиз остановлен (нет приёмки):', ...notAccepted.map((problem) => `- ${problem}`)].join('\n'))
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

// Бейдж версии в шапке README — единственное место, где номер версии дублируется.
// Синхронизируем его здесь, чтобы бейдж не отставал от релиза.
const readmeFile = path.join(root, 'README.md')
const readme = readFileSync(readmeFile, 'utf8')
const bumped = bumpVersionBadge(readme, version)
if (bumped !== readme) {
  writeFileSync(readmeFile, bumped)
  git(['add', 'README.md'])
  git(['commit', '-m', `release: бейдж версии ${version}`])
  console.log(`бейдж README: ${version}`)
}

// --cleanup=verbatim: иначе git вырезает строки записи, начинающиеся с «#»,
// и аннотация тега перестаёт совпадать с записью CHANGELOG.
git(['tag', '-a', '--cleanup=verbatim', '-m', entry.text, `v${version}`])
git(['push', 'origin', 'HEAD'])
git(['push', 'origin', `v${version}`])
console.log(`выпущено: v${version}`)
