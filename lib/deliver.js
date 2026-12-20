/**
 * Доставка сообщения модели.
 *
 * Живёт отдельным модулем: от него зависит и команда `build`, и починка
 * артефактов, а импорт через `lib/index.js` создал бы цикл (index импортирует
 * обработчики команд). `lib/index.js` реэкспортирует имя для прежних вызовов.
 */

/** Доставить сообщение модели: сначала фабрика ядра, затем обычный followup. */
export async function deliver(invocation, text) {
  const agent = invocation?.agent
  if (typeof agent?.followup !== 'function') return false
  const content = [{ type: 'text', text }]
  const source = { kind: 'dspec', form: 'command' }
  try {
    const llm = await import('@deepseek-ai/dsh-llm')
    if (typeof llm.createUserMessage === 'function') {
      await agent.followup(llm.createUserMessage({ content, source }))
      return true
    }
  } catch {
    // ядро недоступно из профиля — идём вторым путём
  }
  try {
    await agent.followup({ role: 'user', content, source })
    return true
  } catch {
    return false
  }
}
