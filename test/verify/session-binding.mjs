/**
 * Привязка сессии к спеке: legacy-общий state не захватывает новые сессии,
 * /dspec detach отвязывает только свою сессию и не трогает спеку.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { apply } from '../../lib/index.js'
import {
  createSpec,
  readSessionState,
  readSpecState,
  sessionStatePath,
  stateForSpec,
  writeSessionState,
  writeSpecState,
  writeState,
} from '../../lib/state.js'
import { panelHost } from './accept-stale.mjs'

export async function run({ test }) {
  await test('legacy state без session.id не привязывает новую сессию', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-legacy-binding-'))
    try {
      const config = { stateFile: '.dspec/state.json', specsDir: 'context/spec' }
      const spec = await createSpec(dir, config.specsDir, 'Старая', '# {{TOPIC}}')
      await writeState(dir, config.stateFile, {
        spec: spec.dir, stage: 'draft', createdAt: '2026-12-02T18:01:07.439Z', source: 'https://example.test/191174',
      })
      assert.equal((await readSessionState(dir, config, '')).spec, spec.dir)
      // Новая сессия создана позже legacy-записи — активной спеки у неё нет.
      const fresh = Date.parse('2026-12-20T11:00:00Z')
      assert.deepEqual(await readSessionState(dir, config, 'session-new', fresh), {})
      const panel = await panelHost(dir, 'session-new', {
        'session-new': { session: { header: { id: 'session-new', cwd: dir, createdAt: fresh } }, followup: async () => true },
      })()
      assert.equal(panel.spec, '')
      assert.equal(panel.warnings[0], 'нет активной спеки')
      // Старая сессия, существовавшая до записи, fallback сохраняет.
      assert.equal((await readSessionState(dir, config, 'session-old', Date.parse('2026-12-01T00:00:00Z'))).spec, spec.dir)
      // Указатели сессий уже есть — legacy без владельца не достаётся и новой без даты.
      await mkdir(path.join(dir, '.dspec', 'sessions'), { recursive: true })
      await writeFile(sessionStatePath(dir, 'session-old'), JSON.stringify({ spec: spec.dir }))
      assert.deepEqual(await readSessionState(dir, config, 'session-new'), {})
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('detach: сессия отвязывается, спека и другие сессии целы', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-detach-'))
    try {
      const config = { stateFile: '.dspec/state.json', specsDir: 'context/spec' }
      const spec = await createSpec(dir, config.specsDir, 'Отвязать', '# {{TOPIC}}')
      await writeSpecState(spec.specDir, { stage: 'working', approvedAt: '2026-12-01T09:00:00.000Z' })
      await writeSessionState(dir, config, 'session-a', 'A', stateForSpec(spec.dir))
      await writeSessionState(dir, config, 'session-b', 'B', stateForSpec(spec.dir))
      let handler
      apply({
        get: () => undefined,
        effect: () => () => {},
        on: () => {},
        inject: () => {},
        systemPrompt: { section: () => {} },
        commands: { register: (definition) => { handler = definition.handler } },
      }, {})
      const agent = (id) => ({ session: { header: { id, cwd: dir } }, followup: async () => true })
      const out = await handler({ rawInput: 'detach', agent: agent('session-a') })
      assert.equal(out.kind, 'success', out.text)
      assert.match(out.text, /отвязана/)
      assert.equal((await readSessionState(dir, config, 'session-a')).spec, undefined)
      assert.equal((await readSessionState(dir, config, 'session-a')).session.name, 'A')
      const pointer = JSON.parse(await readFile(sessionStatePath(dir, 'session-a'), 'utf8'))
      assert.equal('spec' in pointer, false, 'в указателе остался spec')
      assert.equal((await readSpecState(spec.specDir)).stage, 'working')
      assert.equal((await readSessionState(dir, config, 'session-b')).spec, spec.dir)
      assert.equal((await handler({ rawInput: 'detach', agent: agent('session-a') })).kind, 'error')
      await handler({ rawInput: `switch ${spec.id}`, agent: agent('session-a') })
      assert.equal((await readSessionState(dir, config, 'session-a')).spec, spec.dir)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}
