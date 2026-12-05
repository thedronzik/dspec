/**
 * Шаблоны templates/*.md: заготовки {{ИМЯ}}, а не угловые скобки.
 * Заготовка в угловых скобках неотличима от текста и остаётся в артефакте;
 * {{ИМЯ}} с латинским именем заглавными ловит checks.js.
 */

import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const TEMPLATES_DIR = fileURLToPath(new URL('../../templates/', import.meta.url))

/** Фрагмент в угловых скобках, например `<роль>` или `<язык, фреймворк>`. */
const ANGLE_RE = /<\S[^<>\n]*>/u
/** Заготовка шаблона: двойные фигурные скобки, латинское имя, заглавные. */
const PLACEHOLDER_RE = /\{\{[A-Z][A-Z_0-9]*\}\}/u

/** Имена, на которые рассчитывают промпты и lib/checks.js. */
const EXPECTED = {
  'functional-spec.md': ['FR_NAME', 'WHEN', 'THEN'],
  'tasks.md': ['AGENT_ROLE', 'SLICE_RESULT'],
  'project.md': ['STACK', 'CHECK_COMMAND'],
  'verification-report.md': ['EVIDENCE', 'FINDING'],
}

/**
 * Набор тестов: в шаблонах нет угловых скобок и есть заготовки {{ИМЯ}}.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  const files = (await readdir(TEMPLATES_DIR)).filter((name) => name.endsWith('.md')).sort()

  await test('templates: в каталоге есть шаблоны', () => {
    assert.ok(files.length > 0, 'в templates/ нет ни одного *.md')
  })

  for (const name of files) {
    await test(`templates/${name}: нет заготовок в угловых скобках`, async () => {
      const text = await readFile(path.join(TEMPLATES_DIR, name), 'utf8')
      const found = text.split(/\r?\n/)
        .flatMap((line, index) => (ANGLE_RE.test(line) ? [`строка ${index + 1}: ${line.trim()}`] : []))
      assert.deepEqual(found, [], `угловые скобки: ${found.join('; ')}`)
    })

    await test(`templates/${name}: есть заготовки {{ИМЯ}}`, async () => {
      const text = await readFile(path.join(TEMPLATES_DIR, name), 'utf8')
      assert.match(text, PLACEHOLDER_RE, 'нет ни одной заготовки {{ИМЯ}}')
    })
  }

  for (const [name, expected] of Object.entries(EXPECTED)) {
    await test(`templates/${name}: ожидаемые имена заготовок`, async () => {
      const text = await readFile(path.join(TEMPLATES_DIR, name), 'utf8')
      const missing = expected.filter((key) => !text.includes(`{{${key}}}`))
      assert.deepEqual(missing, [], `нет заготовок: ${missing.join(', ')}`)
    })
  }
}
