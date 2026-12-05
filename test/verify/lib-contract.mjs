/**
 * Контракт сборки lib и пакета: публичные экспорты, лимит строк, exports.
 * Эти проверки пережили разбиение lib на модули; здесь они и живут.
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

function countLines(text) {
  const lines = text.split('\n')
  return lines.at(-1) === '' ? lines.length - 1 : lines.length
}

/**
 * Набор тестов: фиксированный список экспортов lib и контракт package.json.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  await test('lib/index.js: фиксированный список публичных экспортов', async () => {
    const module = await import('../../lib/index.js')
    assert.deepEqual(Object.keys(module).sort(), [
      'DEFAULTS',
      'STAGE_ASSETS',
      'apply',
      'approvalIsStale',
      'artifactsHash',
      'buildFixMessage',
      'buildStageMessage',
      'completedMismatchWarning',
      'deliver',
      'estimateRun',
      'inject',
      'invalidateStaleApproval',
      'missingAcceptArtifacts',
      'name',
      'nextCrId',
      'nextStepFor',
      'orderSpecs',
      'parseArgs',
      'parseSettingsArg',
      'pickBatching',
      'settingsText',
      'specTopic',
      'stageWithReport',
      'workspaceOf',
    ])
    // Имена, которые импортирует этот файл: пропажа любого ломает тесты выше,
    // но отдельная проверка называет виновника коротко.
    for (const required of ['name', 'inject', 'apply', 'settingsText', 'DEFAULTS']) {
      assert.ok(required in module, `lib/index.js экспортирует ${required}`)
    }
  })

  await test('lib: ни один файл не длиннее 400 строк', async () => {
    const libDir = path.join(root, 'lib')
    const names = []
    const walk = async (dir, prefix) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) await walk(path.join(dir, entry.name), `${prefix}${entry.name}/`)
        else if (entry.name.endsWith('.js')) names.push(`${prefix}${entry.name}`)
      }
    }
    await walk(libDir, '')
    assert.ok(names.length >= 15, `ожидалось не меньше 15 модулей, найдено ${names.length}`)
    for (const name of names.sort()) {
      const count = countLines(await readFile(path.join(libDir, name), 'utf8'))
      assert.ok(count <= 400, `${name}: ${count} строк (лимит 400)`)
    }
    // Разбиение состоялось: точка входа — регистрация и реэкспорт, а не всё подряд.
    const indexCount = countLines(await readFile(path.join(libDir, 'index.js'), 'utf8'))
    assert.ok(indexCount <= 250, `index.js: ${indexCount} строк (цель 250)`)
  })

  await test('package.json: exports и client.js на месте после разбиения lib', async () => {
    const manifest = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))
    // Ключи exports прежние: рефакторинг lib не меняет контракт пакета.
    assert.deepEqual(manifest.exports, {
      '.': './lib/index.js',
      './client': './client.js',
      './cordis.patch.yml': './cordis.patch.yml',
      './locale/*.json': './locale/*.json',
      './icon': './icon-ui.png',
      './icon.png': './icon.png',
      './package.json': './package.json',
    })
    assert.equal(manifest.main, 'lib/index.js')

    const client = await readFile(new URL('../../client.js', import.meta.url), 'utf8')
    assert.ok(client.length > 10_000, 'client.js не пуст и не урезан')
    // AC-003: при разбиении lib клиентский бандл не менялся — пин по sha256.
    const digest = createHash('sha256').update(client).digest('hex')
    assert.equal(digest, '710c6dccaab4d761d1626fd6b826dab9315f3cf7e922eaa0e1f2fe0b716c56af', 'client.js изменён при разбиении lib')
    assert.ok(client.startsWith('/**'), 'client.js начинается с шапки комментария')
    assert.match(client, /__ModuleLoader__\.load\(\{/)
    assert.match(client, /convenience|dspec/, 'client.js содержит код панели dspec')
    // Панель не тянет хост-модули из lib: это отдельный бандл клиента.
    assert.ok(!/from '\.\/lib\/index\.js'/.test(client), 'client.js не импортирует lib/index.js')
  })
}
