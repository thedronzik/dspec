/**
 * Заглушка панели для наборов panel-*: client.js в vm с заглушкой React.
 */
// Панель: client.js грузится в vm с заглушкой React — проверяем чистые функции,
// без DSH, без сети и без рендеринга. Возвращает исходник клиента и объект __panel.
import vm from 'node:vm'
import { readFile } from 'node:fs/promises'

export async function loadPanel() {
  const clientSource = await readFile(new URL('../../client.js', import.meta.url), 'utf8')
  let clientFactory
  const panelSandbox = {
    window: { __ModuleLoader__: { load: (definition) => { clientFactory = definition.factory } } },
    fetch: () => Promise.reject(new Error('сеть в тестах не нужна')),
    setInterval: () => 0,
    clearInterval: () => {},
    document: { addEventListener: () => {}, removeEventListener: () => {} },
    console,
  }
  vm.runInNewContext(clientSource, panelSandbox)
  // Тесты POST подменяют fetch в песочнице: клиент берёт глобал оттуда.
  const setFetch = (impl) => {
    if (impl !== undefined) panelSandbox.fetch = impl
  }
  const reactStub = {
    createElement: () => null,
    useState: () => [null, () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null }),
  }
  // createPortal в тестах возвращает элемент: DOM для проверки не нужен.
  const panelModules = {
    react: reactStub,
    'react-dom': { createPortal: (element) => element },
  }
  const panel = clientFactory((name) => panelModules[name]).__panel
  const tRu = (key) => panel.dictionaries.ru[key] ?? key
  const tEn = (key) => panel.dictionaries.en[key] ?? key
  return { clientSource, panel, tRu, tEn, setFetch }
}
