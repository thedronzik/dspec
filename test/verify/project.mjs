/**
 * PROJECT.md: разделы, бюджет, свежесть и отпечаток.
 * projectState, checkProjectText, missingProjectPaths, projectFile и artifactsHash.
 */

import assert from 'node:assert/strict'
import { existsSync, utimesSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { artifactsHash, buildStageMessage } from '../../lib/index.js'
import {
  checkProjectText,
  legacyProjectFile,
  missingProjectPaths,
  projectFile,
  projectReport,
  projectState,
} from '../../lib/project.js'

/**
 * Набор тестов: projectState, checkProjectText, missingProjectPaths, projectFile и artifactsHash.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({ test, tmp }) {
  await test('projectState: отсутствует, в бюджете и сверх предела', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-project-'))
    try {
      await mkdir(path.join(dir, 'context', 'spec'), { recursive: true })
      assert.equal(projectState(dir, 'context/spec', {}).level, 'missing')

      const file = projectFile(dir)
      await writeFile(file, [
        '# Проект',
        '- **Стек:** Node 22',
        '- **Проверка:** `node test/verify.mjs`',
        '- **Структура:** `lib/`, `test/`',
        '- **Конвенции:** ES-модули',
        '- **Не делать:** не трогать `node_modules`',
      ].join('\n'))
      const ok = projectState(dir, 'context/spec', {})
      assert.equal(ok.exists, true)
      assert.notEqual(ok.level, 'missing')
      assert.equal(projectReport({ ...ok, level: 'ok' }), '')

      const over = projectState(dir, 'context/spec', { projectMaxLines: 2, projectMaxBytes: 2 })
      assert.equal(over.level, 'over')
      assert.match(projectReport(over), /сверх бюджета/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('checkProjectText и missingProjectPaths: плейсхолдеры и битые пути', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-paths-'))
    try {
      await mkdir(path.join(dir, 'context', 'spec'), { recursive: true })
      await mkdir(path.join(dir, 'lib'), { recursive: true })
      await writeFile(path.join(dir, 'lib', 'index.js'), '// код')
      const text = [
        '# Проект',
        '- **Стек:** {{STACK}}',
        '- **Проверка:** `lib/index.js`',
        '- **Структура:** `lib/index.js`, `lib/nope.js`',
        '- **Конвенции:** —',
        '- **Не делать:** —',
      ].join('\n')
      const problems = checkProjectText(text)
      assert.ok(problems.some((problem) => /заготовки/.test(problem)), problems.join('; '))
      // Угловые скобки — обычный текст, заготовкой не считаются.
      const angle = text.replace('{{STACK}}', '<язык>')
      assert.deepEqual(checkProjectText(angle), [])
      // Корректный раздел «Стек» не должен считаться отсутствующим.
      assert.ok(!problems.some((problem) => /нет раздела/.test(problem)), problems.join('; '))
      const missing = missingProjectPaths(text, dir)
      assert.deepEqual(missing.missing, ['lib/nope.js'])
      assert.equal(missing.checked, 2)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

    await test('projectFile: корень по умолчанию и свой путь', () => {
    assert.equal(projectFile('/ws'), path.resolve('/ws', 'PROJECT.md'))
    assert.equal(projectFile('/ws', { projectFile: 'docs/PROJECT.md' }), path.resolve('/ws', 'docs/PROJECT.md'))
  })

  await test('projectState: старый PROJECT.md как fallback', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-legacy-'))
    try {
      await mkdir(path.join(dir, 'context', 'spec'), { recursive: true })
      await writeFile(legacyProjectFile(dir, 'context/spec'), '# Проект\n- **Стек:** x\n')
      const state = projectState(dir, 'context/spec', {})
      assert.equal(state.exists, true)
      assert.equal(state.legacy, true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('PROJECT.md описывает фактический код', async () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
    const text = await readFile(path.join(root, 'PROJECT.md'), 'utf8')
    const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
    assert.ok(text.includes(pkg.version), `PROJECT.md должен содержать версию ${pkg.version}`)
    assert.ok(text.includes(pkg.scripts.test), 'PROJECT.md должен содержать фактическую команду npm test')
    const problems = checkProjectText(text)
    assert.deepEqual(problems, [], `checkProjectText: ${problems.join('; ')}`)
    const paths = [...text.matchAll(/`(lib\/[^`]+\.js)`/g)].map((match) => match[1])
    assert.ok(paths.length >= 5, 'в PROJECT.md перечислены модули lib/')
    const missing = paths.filter((rel) => !existsSync(path.join(root, rel)))
    assert.deepEqual(missing, [], `в PROJECT.md пути, которых нет: ${missing.join(', ')}`)
  })

  await test('plan: PROJECT.md из корня, а не из specsDir', async () => {
    const message = await buildStageMessage({
      stage: 'plan',
      specDir: 'context/spec/001-demo',
      topic: 'Демо',
      specsDir: 'docs/specs',
    })
    assert.match(message, /PROJECT\.md/)
    assert.doesNotMatch(message, /docs\/specs\/PROJECT\.md/)
  })
}

