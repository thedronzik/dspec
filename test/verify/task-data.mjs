/**
 * Запасное чтение идентичности задачи из данных MCP-трекера, когда модель
 * не вызвала dspec_task: Jira/Linear/Bitrix-подобные ответы, шум и чужие ходы.
 */

import assert from 'node:assert/strict'

import { inferTaskIdentity, taskDataFromText } from '../../lib/task-data.js'

function mcpTurn(name, text, { turn = 1, callId = 'c1' } = {}) {
  return [
    { type: 'tool/call', data: { turn, step: 1, callId, name, arguments: '{}' } },
    {
      type: 'tool/result',
      data: { turn, step: 1, message: { toolCallId: callId, role: 'tool', content: [{ type: 'text', text }] } },
    },
  ]
}

export async function run({ test }) {
  await test('taskDataFromText: JSON-поля task/issue/key и title/summary', () => {
    assert.deepEqual(taskDataFromText('{"key":"ABC-123","fields":{"summary":"Fix login"}}'), {
      taskId: 'ABC-123',
      title: 'Fix login',
      url: '',
    })
    assert.deepEqual(taskDataFromText('{"identifier":"ENG-42","title":"Fix login","url":"https://linear.app/acme/issue/ENG-42/fix-login"}'), {
      taskId: 'ENG-42',
      title: 'Fix login',
      url: 'https://linear.app/acme/issue/ENG-42/fix-login',
    })
    assert.deepEqual(taskDataFromText('```json\n{"result":{"task":{"id":"777","title":"Сделать отчёт"}}}\n```'), {
      taskId: '777',
      title: 'Сделать отчёт',
      url: '',
    })
  })

  await test('taskDataFromText: текст, code fence, ID из URL и пустые данные', () => {
    assert.deepEqual(taskDataFromText('Task ID: 1234\nTitle: Export report'), {
      taskId: '1234',
      title: 'Export report',
      url: '',
    })
    assert.deepEqual(taskDataFromText('{"url":"https://crm.com/task/1234","title":"Экспорт"}'), {
      taskId: '1234',
      title: 'Экспорт',
      url: 'https://crm.com/task/1234',
    })
    assert.deepEqual(taskDataFromText('Задача https://crm.com/task/1234 — Экспорт'), {
      taskId: '1234',
      title: '',
      url: 'https://crm.com/task/1234',
    })
    assert.equal(taskDataFromText(''), null)
    assert.equal(taskDataFromText('просто текст без данных задачи'), null)
  })

  await test('inferTaskIdentity: ответы MCP Jira/Linear/Bitrix и запасной ID из ссылки', () => {
    const jira = inferTaskIdentity(mcpTurn('mcp__jira__get_issue', '{"key":"ABC-123","fields":{"summary":"Fix login"}}'), {
      turn: 1,
      fallback: { provider: 'jira.acme.com', url: 'https://jira.acme.com/browse/ABC-123' },
    })
    assert.equal(jira?.taskId, 'ABC-123')
    assert.equal(jira?.title, 'Fix login')
    assert.equal(jira?.slug, 'fix-login')
    assert.equal(jira?.provider, 'jira.acme.com')

    const linear = inferTaskIdentity(mcpTurn('mcp__linear__getIssue', '{"identifier":"ENG-42","title":"Fix login","url":"https://linear.app/acme/issue/ENG-42/fix-login"}'), { turn: 1 })
    assert.equal(linear?.taskId, 'ENG-42')
    assert.equal(linear?.provider, 'linear.app')

    const bitrix = inferTaskIdentity(mcpTurn('mcp__bitrix24__get_task', '{"result":{"task":{"id":"777","title":"Сделать отчёт"}}}'), {
      turn: 1,
      fallback: { provider: 'bitrix.example.com', url: 'https://bitrix.example.com/company/tasks/task/view/777/' },
    })
    assert.equal(bitrix?.taskId, '777')
    assert.equal(bitrix?.title, 'Сделать отчёт')
    assert.equal(bitrix?.slug, 'sdelat-otchet')
    assert.equal(bitrix?.provider, 'bitrix.example.com')

    const urlOnly = inferTaskIdentity(mcpTurn('mcp__crm__get_task', '{"title":"Экспорт"}'), {
      turn: 1,
      fallback: { taskId: '1234', provider: 'crm.com', url: 'https://crm.com/task/1234' },
    })
    assert.equal(urlOnly?.taskId, '1234')
    assert.equal(urlOnly?.title, 'Экспорт')
  })

  await test('inferTaskIdentity: только MCP текущего хода, без шума комментариев', () => {
    const events = [
      ...mcpTurn('mcp__crm__get_task', '{"id":"555","title":"Real task"}', { callId: 'task' }),
      ...mcpTurn('mcp__crm__get_comments', '{"id":"user-1","name":"Ivan"}', { callId: 'comments' }),
    ]
    const picked = inferTaskIdentity(events, { turn: 1 })
    assert.equal(picked?.taskId, '555')
    assert.equal(picked?.title, 'Real task')
    assert.equal(inferTaskIdentity(mcpTurn('mcp__crm__get_comments', '{"id":"user-1","name":"Ivan"}'), { turn: 1 }), null)
    assert.equal(inferTaskIdentity(mcpTurn('mcp__crm__get_task', '{"id":"555","title":"Real task"}', { turn: 2 }), { turn: 1 }), null)
    assert.equal(inferTaskIdentity(mcpTurn('bash', '{"id":"555","title":"Not MCP"}'), { turn: 1 }), null)
    assert.equal(inferTaskIdentity([], { turn: 1 }), null)
  })
}
