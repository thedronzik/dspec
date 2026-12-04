/**
 * Клиентская половина dspec: панель статуса спеки над композером.
 *
 * Данные считает host (маршрут `/dspec/api`): клиент не читает файлы и не
 * складывает события сессии. Действия панели не отправляют команды напрямую —
 * они кладут строку в композер через `inputActions` и запускают обычную
 * отправку, поэтому работает тот же разбор `/dspec`, что и при ручном вводе.
 */
window.__ModuleLoader__.load({
  id: '@thedronzik/dspec',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Пространство локали и путь маршрута статуса. */
    const NS = 'dspec'
    const API_PATH = '/dspec/api'
    /** Как часто панель перезапрашивает статус, пока открыта сессия. */
    const POLL_MS = 4000

    const ru = {
      'collapsed.none': 'нет активной спеки',
      'collapsed.noData': 'нет данных',
      'collapsed.hint': 'dspec: показать панель',
      'label.spec': 'Спека',
      'label.work': 'Работы',
      'label.gates': 'Гейты',
      'label.context': 'Контекст',
      'label.command': 'Команда',
      'label.stage': 'стадия',
      'label.status': 'Status',
      'label.topic': 'тема',
      'label.project': 'PROJECT.md',
      'label.session': 'сессия',
      'label.gate1': 'Г1',
      'label.gate2': 'Г2',
      'label.empty': 'нет',
      'action.build': 'build',
      'action.accept': 'accept',
      'action.status': 'status',
      'action.report': 'отчёт',
      'action.refresh': 'refresh PROJECT.md',
      'action.expandCommand': 'показать целиком',
      'action.collapseCommand': 'свернуть',
      'warnings': 'Предупреждения',
    }

    const en = {
      'collapsed.none': 'no active spec',
      'collapsed.noData': 'no data',
      'collapsed.hint': 'dspec: show the panel',
      'label.spec': 'Spec',
      'label.work': 'Work',
      'label.gates': 'Gates',
      'label.context': 'Context',
      'label.command': 'Command',
      'label.stage': 'stage',
      'label.status': 'Status',
      'label.topic': 'topic',
      'label.project': 'PROJECT.md',
      'label.session': 'session',
      'label.gate1': 'G1',
      'label.gate2': 'G2',
      'label.empty': 'none',
      'action.build': 'build',
      'action.accept': 'accept',
      'action.status': 'status',
      'action.report': 'report',
      'action.refresh': 'refresh PROJECT.md',
      'action.expandCommand': 'show full',
      'action.collapseCommand': 'collapse',
      'warnings': 'Warnings',
    }

    /** Запрос статуса: ошибка и отсутствие payload — не исключение для панели. */
    async function fetchStatus(sessionId, signal) {
      const query = sessionId === '' ? '' : `?sessionId=${encodeURIComponent(sessionId)}`
      const response = await fetch(`${API_PATH}${query}`, { cache: 'no-store', signal })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const body = await response.json()
      if (body === null || typeof body !== 'object' || body.ok !== true) {
        throw new Error(typeof body?.error === 'string' ? body.error : 'status-unavailable')
      }
      return body.payload ?? null
    }

    /** Прогресс строкой: `слайсы 1/3 · задачи 2/7 · сейчас T-004`. */
    function progressText(progress) {
      if (progress === undefined || progress === null) return ''
      const out = []
      if (progress.slicesTotal > 0) out.push(`слайсы ${progress.slicesDone}/${progress.slicesTotal}`)
      if (progress.tasksTotal > 0) out.push(`задачи ${progress.tasksDone}/${progress.tasksTotal}`)
      if (typeof progress.currentTask === 'string' && progress.currentTask !== '') {
        out.push(`сейчас ${progress.currentTask}`)
      }
      return out.join(' · ')
    }

    const styles = {
      bar: {
        borderTop: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-secondary)',
        font: '12px/1.5 ui-sans-serif, system-ui, sans-serif',
        padding: '4px 10px',
      },
      head: {
        alignItems: 'center',
        background: 'transparent',
        border: 'none',
        color: 'inherit',
        cursor: 'pointer',
        display: 'flex',
        font: 'inherit',
        gap: '6px',
        padding: '2px 0',
        textAlign: 'left',
        width: '100%',
      },
      diamond: { color: 'var(--dsw-alias-brand-primary)' },
      strong: { color: 'var(--dsw-alias-label-primary)' },
      group: { marginTop: '6px' },
      groupTitle: {
        color: 'var(--dsw-alias-label-primary)',
        fontWeight: 600,
        marginBottom: '2px',
      },
      row: { display: 'flex', gap: '6px' },
      key: { minWidth: '72px', opacity: 0.75 },
      actions: { display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '8px' },
      button: {
        background: 'var(--dsw-alias-bg-layer-2)',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: '6px',
        color: 'var(--dsw-alias-label-primary)',
        cursor: 'pointer',
        font: 'inherit',
        padding: '2px 8px',
      },
      warn: { color: 'var(--dsw-alias-state-warn-primary)', marginTop: '6px' },
      command: {
        background: 'var(--dsw-alias-bg-layer-2)',
        borderRadius: '6px',
        margin: '2px 0 0',
        overflowX: 'auto',
        padding: '4px 6px',
        whiteSpace: 'pre-wrap',
      },
    }

    /** Строка группы: подпись и значение. */
    function Row({ name, value, t }) {
      return h('div', { style: styles.row },
        h('span', { style: styles.key }, t(name)),
        h('span', null, value))
    }

    /** Панель: свёрнутая строка, по щелчку — группы и действия. */
    function SpecBar({ sessionId, inputActions, t }) {
      const [open, setOpen] = React.useState(false)
      const [fullCommand, setFullCommand] = React.useState(false)
      const [view, setView] = React.useState({ phase: 'loading', payload: null, error: '' })

      React.useEffect(() => {
        const controller = new AbortController()
        let alive = true
        const load = async () => {
          try {
            const payload = await fetchStatus(sessionId ?? '', controller.signal)
            if (alive) setView({ phase: 'ready', payload, error: '' })
          } catch (error) {
            if (!alive || controller.signal.aborted) return
            setView({ phase: 'error', payload: null, error: String(error?.message ?? error) })
          }
        }
        void load()
        const timer = setInterval(load, POLL_MS)
        return () => {
          alive = false
          clearInterval(timer)
          controller.abort()
        }
      }, [sessionId])

      const payload = view.payload
      const hasSpec = payload !== null && typeof payload.spec === 'string' && payload.spec !== ''
      const summary = hasSpec
        ? [payload.spec, payload.stage, payload.next].filter((part) => part !== '').join(' · ')
        : view.phase === 'error' ? t('collapsed.noData') : t('collapsed.none')

      // Действие кладёт строку в композер и отправляет её обычным путём:
      // разбор команды остаётся целиком на стороне DSH.
      const run = (line) => {
        if (inputActions === undefined) return
        inputActions.setDraft(line)
        inputActions.submit()
      }

      const head = h('button', {
        type: 'button',
        style: styles.head,
        'aria-expanded': open,
        title: t('collapsed.hint'),
        onClick: () => setOpen(!open),
      },
      h('span', { style: styles.diamond }, open ? '▾ ◆' : '▸ ◆'),
      h('span', null, summary),
      view.phase === 'error' && hasSpec
        ? h('span', { style: { color: 'var(--dsw-alias-state-error-primary)' } }, ` · ${t('collapsed.noData')}`)
        : null)

      if (!open) return h('div', { style: styles.bar }, head)

      const groups = []
      if (payload !== null) {
        const specLines = [
          h(Row, { key: 'topic', name: 'label.topic', value: payload.topic || t('label.empty'), t }),
          h(Row, { key: 'stage', name: 'label.stage', value: payload.stage, t }),
          h(Row, { key: 'status', name: 'label.status', value: payload.status, t }),
        ]
        if (payload.checks !== '') specLines.push(h(Row, { key: 'checks', name: 'label.stage', value: payload.checks, t }))
        groups.push(h('div', { key: 'spec', style: styles.group },
          h('div', { style: styles.groupTitle }, t('label.spec')),
          specLines))

        const work = progressText(payload.progress)
        groups.push(h('div', { key: 'work', style: styles.group },
          h('div', { style: styles.groupTitle }, t('label.work')),
          h('div', null, work === '' ? t('label.empty') : work)))

        groups.push(h('div', { key: 'gates', style: styles.group },
          h('div', { style: styles.groupTitle }, t('label.gates')),
          h(Row, { name: 'label.gate1', value: payload.gates.gate1, t }),
          h(Row, { name: 'label.gate2', value: payload.gates.gate2, t })))

        groups.push(h('div', { key: 'context', style: styles.group },
          h('div', { style: styles.groupTitle }, t('label.context')),
          h(Row, {
            name: 'label.project',
            value: payload.project === '' ? t('label.empty') : payload.project,
            t,
          }),
          h(Row, {
            name: 'label.session',
            value: payload.sessionName === '' ? t('label.empty') : payload.sessionName,
            t,
          })))

        const command = payload.lastCommand === '' ? t('label.empty') : payload.lastCommand
        const shown = fullCommand || payload.lastCommand.length <= 60
          ? command
          : `${command.slice(0, 60)}…`
        const commandLines = [h('pre', { key: 'cmd', style: styles.command }, shown)]
        if (payload.lastCommand.length > 60) {
          commandLines.push(h('button', {
            key: 'toggle',
            type: 'button',
            style: { ...styles.button, marginTop: '4px' },
            onClick: () => setFullCommand(!fullCommand),
          }, fullCommand ? t('action.collapseCommand') : t('action.expandCommand')))
        }
        groups.push(h('div', { key: 'command', style: styles.group },
          h('div', { style: styles.groupTitle }, t('label.command')),
          commandLines))

        if (Array.isArray(payload.warnings) && payload.warnings.length > 0) {
          groups.push(h('div', { key: 'warnings', style: styles.warn },
            h('div', { style: styles.groupTitle }, t('warnings')),
            ...payload.warnings.map((warning, index) => h('div', { key: `w${index}` }, warning))))
        }
      } else if (view.phase === 'error') {
        groups.push(h('div', { key: 'error', style: styles.warn }, view.error))
      }

      const actions = [
        h('button', { key: 'build', type: 'button', style: styles.button, onClick: () => run('/dspec build') }, t('action.build')),
        h('button', { key: 'accept', type: 'button', style: styles.button, onClick: () => run('/dspec accept') }, t('action.accept')),
        h('button', { key: 'status', type: 'button', style: styles.button, onClick: () => run('/dspec') }, t('action.status')),
        h('button', { key: 'refresh', type: 'button', style: styles.button, onClick: () => run('/dspec project refresh') }, t('action.refresh')),
      ]
      if (payload !== null && typeof payload.report === 'string' && payload.report !== '') {
        actions.push(h('button', {
          key: 'report',
          type: 'button',
          style: styles.button,
          onClick: () => run(`@${payload.report}`),
        }, t('action.report')))
      }

      return h('div', { style: styles.bar }, head, ...groups,
        h('div', { style: styles.actions }, ...actions))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { ru, en }), 'dspec-panel: dictionaries')
        const t = ctx.locale.bind(NS)
        // Замыкание: t доступен компоненту без лишних props слота.
        const Panel = (props) => h(SpecBar, { ...props, t })
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'dspec-status',
          order: 6,
        }, Panel))
      },
    }
  },
})
