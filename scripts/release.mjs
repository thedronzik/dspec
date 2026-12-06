#!/usr/bin/env node
/**
 * Выпуск версии: приёмка → лог изменений → тесты → тег → пуш → GitHub Release.
 *
 * Релиз — не только тег: на GitHub создаётся опубликованный Release с тем же
 * описанием, что у записи CHANGELOG и аннотации тега. Без `gh` с авторизацией
 * скрипт останавливается до тегов и пуша, чтобы не оставить полурелиз.
 *
 *   node scripts/release.mjs <версия> [--dry-run] [--workspace <путь>]
 *
 * Релиз возможен только после `/dspec accept`: у активной спеки должен стоять
 * `Status: Completed`, а в `state.json` — стадия `done`.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import { bumpVersionBadge, findEntry, releaseAcceptance, releaseEntity, releaseProblems } from '../lib/release.js'
import { normalizeState } from '../lib/state.js'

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

// Релиз только после приёмки: пока спека не в стадии done, ничего не выпускаем.
let state
let specText = ''
try {
  state = JSON.parse(readFileSync(path.join(workspace, '.dspec', 'state.json'), 'utf8'))
} catch {
  state = undefined
}
let specsDir = 'context/spec'
try {
  specsDir = JSON.parse(readFileSync(path.join(workspace, '.dspec', 'config.json'), 'utf8')).specsDir ?? specsDir
} catch {
  // конфига нет — каталог спек по умолчанию
}
if (state?.spec !== undefined) {
  try {
    specText = readFileSync(path.join(workspace, specsDir, state.spec, 'functional-spec.md'), 'utf8')
  } catch {
    specText = ''
  }
}

/** Состояние и артефакт каждой спеки каталога: гейт проверяет принятую спеку. */
function readCatalog(root) {
  const specs = []
  let names
  try {
    names = readdirSync(root, { withFileTypes: true })
  } catch {
    return specs
  }
  for (const entry of names) {
    if (!entry.isDirectory()) continue
    const dir = path.join(root, entry.name)
    let specState = {}
    try {
      // Старое значение стадии приводится к пяти: `completed` и `done` — одно.
      specState = normalizeState(JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8')))
    } catch {
      specState = {}
    }
    let text = ''
    try {
      text = readFileSync(path.join(dir, 'functional-spec.md'), 'utf8')
    } catch {
      text = ''
    }
    specs.push({ id: entry.name, state: specState, specText: text })
  }
  return specs
}

const acceptance = releaseAcceptance({ state, specText, specs: readCatalog(path.join(workspace, specsDir)) })
if (acceptance.problems.length > 0) {
  console.error(['релиз остановлен (нет приёмки):', ...acceptance.problems.map((problem) => `- ${problem}`)].join('\n'))
  process.exit(1)
}
if (acceptance.source === 'catalog') {
  console.log(`приёмка: ${acceptance.id} (acceptedAt ${acceptance.acceptedAt})`)
}

const changelog = readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8')
const problems = releaseProblems(changelog, version)
if (problems.length > 0) {
  console.error(['релиз остановлен:', ...problems.map((problem) => `- ${problem}`)].join('\n'))
  process.exit(1)
}

const entry = findEntry(changelog, version)
const entity = releaseEntity(version, entry)
if (dryRun) {
  console.log(`[dry-run] ${entry.text}`)
  console.log(`[dry-run] GitHub Release ${entity.tag}: «${entity.title}», описание — текст записи`)
  process.exit(0)
}

const git = (args) => execFileSync('git', args, { cwd: root, stdio: 'inherit' })
const gh = (args, options = {}) => execFileSync('gh', args, { cwd: root, ...options })

// GitHub Release — часть релиза. Проверяем gh с авторизацией до тестов, тега
// и пуша: иначе тег окажется на origin без сущности релиза.
try {
  gh(['auth', 'status'], { stdio: 'ignore' })
} catch {
  console.error('релиз остановлен: нужен GitHub CLI (gh) с авторизацией — установите gh и выполните gh auth login')
  process.exit(1)
}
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
git(['tag', '-a', '--cleanup=verbatim', '-m', entry.text, entity.tag])
git(['push', 'origin', 'HEAD'])
git(['push', 'origin', entity.tag])

// Сущность релиза — часть выпуска: тег плюс опубликованный GitHub Release
// с тем же описанием, что в CHANGELOG и аннотации тега.
try {
  gh(
    ['release', 'create', entity.tag, '--verify-tag', '--title', entity.title, '--notes-file', '-'],
    { input: entity.notes, stdio: ['pipe', 'inherit', 'inherit'] },
  )
} catch {
  console.error([
    `релиз остановлен: тег ${entity.tag} запушен, но GitHub Release не создан.`,
    `повторите вручную: gh release create ${entity.tag} --verify-tag --title ${entity.title} --notes-file -`,
  ].join('\n'))
  process.exit(1)
}
console.log(`выпущено: ${entity.tag} — git-тег и GitHub Release`)
