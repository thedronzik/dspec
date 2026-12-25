/**
 * `/dspec new` по уже существующей спеке: комментарий не теряется, но
 * working/review/done не перепланируются молча. Раньше new всегда отправлял
 * plan и мог переписать закрытые артефакты.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { apply } from '../../lib/index.js'
import { deriveStage } from '../../lib/state.js'
import { GOOD_SPEC } from './checks.mjs'

/** Подделка DSH: обработчик `dspec` и доставленные сообщения. */
function host() {
  let handler
  const delivered = []
  apply({
    get: () => undefined,
    effect: () => () => {},
    on: () => {},
    inject: () => {},
    systemPrompt: { section: () => {} },
    commands: { register: (definition) => { handler = definition.handler } },
  }, {})
  const agent = (dir) => ({
    session: { header: { id: 'sess', cwd: dir } },
    followup: async (message) => { delivered.push(message); return true },
  })
  return { run: (dir, rawInput) => handler({ rawInput, agent: agent(dir) }), delivered }
}

/** Существующая спека задачи ЦРМ с указанной стадией и текстом. */
async function existingSpec(prefix, { stage = 'draft', status = 'Draft', request = '' } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  const specDir = path.join(dir, 'context', 'spec', '001-crm-191213')
  await mkdir(specDir, { recursive: true })
  await mkdir(path.join(dir, '.dspec', 'sessions'), { recursive: true })
  const spec = GOOD_SPEC.replace('- **Status:** Draft', `- **Status:** ${status}`)
  await writeFile(path.join(specDir, 'functional-spec.md'), spec)
  await writeFile(path.join(specDir, 'tasks.md'), '- [x] **Slice 1: работа и тест [FR-001,FR-002,FR-003]**\n  - [x] T-001 — тест [Agent: reviewer]\n')
  await writeFile(path.join(specDir, 'technical-considerations.md'), '# tech\n')
  await writeFile(path.join(specDir, 'state.json'), JSON.stringify({
    stage,
    source: 'https://crm.com/task/191213',
    task: { provider: 'crm.com', id: '191213', url: 'https://crm.com/task/191213' },
  }))
  if (request !== '') await writeFile(path.join(specDir, 'request.md'), `# Текст\n\n${request}\n`)
  await writeFile(path.join(dir, '.dspec', 'sessions', 'sess.json'), JSON.stringify({ spec: '001-crm-191213' }))
  return { dir, specDir }
}

/** Текст доставленного сообщения. */
function promptText(message) {
  if (typeof message === 'string') return message
  return (message?.content ?? []).map((part) => (typeof part?.text === 'string' ? part.text : '')).join('\n')
}

/**
 * Набор тестов: guard new по стадии.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  for (const stage of ['working', 'review', 'done']) {
    await test(`new на ${stage}: комментарий сохранён, планирование не запущено`, async () => {
      const { dir, specDir } = await existingSpec(`dspec-new-${stage}-`, {
        stage,
        status: stage === 'done' ? 'Completed' : 'Draft',
      })
      try {
        const before = await readFile(path.join(specDir, 'functional-spec.md'), 'utf8')
        const hostStub = host()
        const out = await hostStub.run(dir, 'new https://crm.com/task/191213\nНовый комментарий: вместо старого — новый объём')
        assert.equal(out.kind, 'success', out.text)
        assert.match(out.text, /Планирование не запускал/)
        assert.equal(hostStub.delivered.length, 0, `${stage}: отправлен plan`)
        assert.equal(await readFile(path.join(specDir, 'functional-spec.md'), 'utf8'), before, `${stage}: переписан артефакт`)
        assert.match(await readFile(path.join(specDir, 'request.md'), 'utf8'), /Новый комментарий/)
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    })
  }

  await test('new на draft: комментарий сохранён и plan отправлен', async () => {
    const { dir, specDir } = await existingSpec('dspec-new-draft-')
    try {
      const hostStub = host()
      const out = await hostStub.run(dir, 'new https://crm.com/task/191213\nУточнение: поле обязательно')
      assert.equal(out.kind, 'success', out.text)
      assert.equal(hostStub.delivered.length, 1, 'plan не отправлен')
      assert.match(promptText(hostStub.delivered[0]), /# Этап plan/)
      assert.match(await readFile(path.join(specDir, 'request.md'), 'utf8'), /поле обязательно/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('new: тот же комментарий не дублируется в request.md', async () => {
    const { dir, specDir } = await existingSpec('dspec-new-dup-')
    try {
      const comment = 'Повтор: это не нужно, вместо этого — другое'
      const hostStub = host()
      await hostStub.run(dir, `new https://crm.com/task/191213\n${comment}`)
      const out = await hostStub.run(dir, `new https://crm.com/task/191213\n${comment}`)
      assert.equal(out.kind, 'success', out.text)
      assert.match(out.text, /Текст уже был/)
      // Нового входа нет — второй plan не отправляем.
      assert.equal(hostStub.delivered.length, 1, 'дубль комментария перезапустил plan')
      const text = await readFile(path.join(specDir, 'request.md'), 'utf8')
      assert.equal((text.match(/Повтор: это не нужно/g) ?? []).length, 1, 'комментарий продублирован')
      // Стадия не сломана: спека осталась draft.
      assert.equal(await deriveStage(specDir, {}), 'draft')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}
