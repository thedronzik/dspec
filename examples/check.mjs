/**
 * Проверка примеров: expected/ в кейсах должен быть валидным артефактом dspec.
 * Без DSH и без модели — только структура файлов.
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

async function isDir(target) {
  try {
    return (await stat(target)).isDirectory()
  } catch {
    return false
  }
}

async function casesWithExpected() {
  const root = path.join(HERE, 'cases')
  const entries = await readdir(root, { withFileTypes: true })
  const result = []
  for (const entry of entries.filter((item) => item.isDirectory())) {
    const expected = path.join(root, entry.name, 'expected')
    if (await isDir(expected)) result.push({ name: entry.name, expected })
  }
  return result
}

const failures = []
let checked = 0

for (const item of await casesWithExpected()) {
  const files = await readdir(item.expected)
  const specFile = files.includes('functional-spec.md') ? path.join(item.expected, 'functional-spec.md') : undefined
  if (specFile === undefined) {
    failures.push(`${item.name}: expected/ без functional-spec.md`)
    continue
  }
  const spec = await readFile(specFile, 'utf8')
  checked += 1
  if (!/FR-\d{3}/.test(spec)) failures.push(`${item.name}: в спеке нет FR-NNN`)
  if (!/AC-\d{3}/.test(spec)) failures.push(`${item.name}: в спеке нет AC-NNN`)
  if (!/When .+, then .+/i.test(spec)) failures.push(`${item.name}: AC без формы «When …, then …»`)

  if (files.includes('tasks.md')) {
    const tasks = await readFile(path.join(item.expected, 'tasks.md'), 'utf8')
    if (!/\*\*Slice \d+: .+\[FR-\d{3}\]/.test(tasks)) failures.push(`${item.name}: слайс без ссылки на FR`)
    if (!/\[Agent: \w+\]/.test(tasks)) failures.push(`${item.name}: задача без роли`)
  }

  if (files.includes('verification-report.md')) {
    const report = await readFile(path.join(item.expected, 'verification-report.md'), 'utf8')
    if (/PASS/.test(report) && !/Доказательство/i.test(report) && !/\|.*\|/.test(report)) {
      failures.push(`${item.name}: PASS без таблицы доказательств`)
    }
  }
}

if (failures.length > 0) {
  console.error(`FAILED ${failures.length}`)
  for (const failure of failures) console.error(` - ${failure}`)
  process.exit(1)
}
console.log(`OK: проверено кейсов — ${checked}`)
