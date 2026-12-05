/**
 * Самопроверка тестов: раннер короткий, наборы лежат в test/verify/.
 * Прежние проверки lib/, package.json и client.js живут в своих наборах;
 * здесь — форма самого test/.
 */

import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

function lines(text) {
  const all = text.split('\n')
  return all.at(-1) === '' ? all.length - 1 : all.length
}

/**
 * Набор тестов: форма test/ после разбиения verify.mjs на наборы.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  await test('test/verify.mjs: раннер не длиннее 400 строк, наборы в test/verify/', async () => {
    const runner = path.join(root, 'test', 'verify.mjs')
    const count = lines(await readFile(runner, 'utf8'))
    assert.ok(count <= 400, `test/verify.mjs: ${count} строк, лимит 400`)

    const setsDir = path.join(root, 'test', 'verify')
    const sets = (await readdir(setsDir)).filter((name) => name.endsWith('.mjs'))
    const names = sets.filter((name) => name !== 'panel-stub.mjs').sort()
    assert.ok(names.length >= 5, `наборов ${names.length}, ожидалось не меньше 5: ${names.join(', ')}`)
    assert.ok(names.includes('self.mjs'), 'в test/verify/ нет self.mjs')

    // Каждый набор экспортирует run, иначе раннер молча теряет тесты.
    for (const name of names) {
      const source = await readFile(path.join(setsDir, name), 'utf8')
      assert.match(source, /export async function run\(/, `${name}: нет export async function run(`)
      assert.ok(lines(source) <= 400, `${name}: ${lines(source)} строк, лимит 400`)
    }
  })
}
