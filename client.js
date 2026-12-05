/**
 * Клиентская половина dspec: строка статуса спеки над композером и попап.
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
    /** Основная кнопка по стадии: единственное действие, подсвеченное заливкой. */
    const PRIMARY_BY_STAGE = {
      sliced: 'build',
      approved: 'build',
      implemented: 'build',
      reopened: 'build',
      verified: 'accept',
    }

    const ru = {
      'collapsed.none': 'нет активной спеки',
      'collapsed.noData': 'нет данных',
      'collapsed.hint': 'dspec: показать панель',
      'label.topic': 'тема',
      'label.status': 'Status',
      'label.progress': 'прогресс',
      'label.gates': 'Гейты',
      'label.gate1': 'Г1',
      'label.gate2': 'Г2',
      'label.checks': 'проверки',
      'label.project': 'PROJECT.md',
      'label.session': 'сессия',
      'label.empty': 'нет',
      'gate.approved': 'одобрен',
      'gate.notApproved': 'не одобрен',
      'gate.reportReady': 'отчёт готов',
      'gate.notOpen': 'не открыт',
      'warnings': 'Предупреждения',
      'warnings.more': 'ещё',
      'action.build': 'build',
      'action.accept': 'accept',
      'action.status': 'status',
      'action.report': 'отчёт',
      'action.refresh': 'refresh PROJECT.md',
      'action.close': 'закрыть',
      'tone.ok': 'всё в порядке',
      'tone.warn': 'есть предупреждения',
      'tone.error': 'нет данных',
    }

    const en = {
      'collapsed.none': 'no active spec',
      'collapsed.noData': 'no data',
      'collapsed.hint': 'dspec: show the panel',
      'label.topic': 'topic',
      'label.status': 'Status',
      'label.progress': 'progress',
      'label.gates': 'Gates',
      'label.gate1': 'G1',
      'label.gate2': 'G2',
      'label.checks': 'checks',
      'label.project': 'PROJECT.md',
      'label.session': 'session',
      'label.empty': 'none',
      'gate.approved': 'approved',
      'gate.notApproved': 'not approved',
      'gate.reportReady': 'report ready',
      'gate.notOpen': 'not open',
      'warnings': 'Warnings',
      'warnings.more': 'more',
      'action.build': 'build',
      'action.accept': 'accept',
      'action.status': 'status',
      'action.report': 'report',
      'action.refresh': 'refresh PROJECT.md',
      'action.close': 'close',
      'tone.ok': 'all good',
      'tone.warn': 'has warnings',
      'tone.error': 'no data',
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

    /** Короткий номер спеки: `007-praki-…` → `007`, `demo` → `demo`. */
    function specShort(spec) {
      const text = String(spec ?? '')
      if (text === '') return ''
      const head = text.split('-')[0]
      return head === '' ? text : head
    }

    /** Снимок всегда полный: панель не падает на пропавшем поле. */
    function normalizePayload(raw) {
      const source = raw !== null && typeof raw === 'object' ? raw : {}
      const progress = source.progress !== null && typeof source.progress === 'object' ? source.progress : {}
      const gates = source.gates !== null && typeof source.gates === 'object' ? source.gates : {}
      return {
        spec: typeof source.spec === 'string' ? source.spec : '',
        topic: typeof source.topic === 'string' ? source.topic : '',
        stage: typeof source.stage === 'string' && source.stage !== '' ? source.stage : 'draft',
        status: typeof source.status === 'string' ? source.status : '',
        next: typeof source.next === 'string' ? source.next : '',
        checks: typeof source.checks === 'string' ? source.checks : '',
        progress: {
          slicesDone: Number(progress.slicesDone ?? 0),
          slicesTotal: Number(progress.slicesTotal ?? 0),
          tasksDone: Number(progress.tasksDone ?? 0),
          tasksTotal: Number(progress.tasksTotal ?? 0),
          currentTask: typeof progress.currentTask === 'string' ? progress.currentTask : '',
        },
        gates: {
          gate1: gates.gate1 === 'approved' ? 'approved' : 'pending',
          gate1At: typeof gates.gate1At === 'string' ? gates.gate1At : '',
          gate2: gates.gate2 === 'ready' ? 'ready' : 'pending',
        },
        project: typeof source.project === 'string' ? source.project : '',
        sessionName: typeof source.sessionName === 'string' ? source.sessionName : '',
        lastCommand: typeof source.lastCommand === 'string' ? source.lastCommand : '',
        report: typeof source.report === 'string' ? source.report : '',
        warnings: Array.isArray(source.warnings) ? source.warnings.filter((item) => typeof item === 'string') : [],
      }
    }

    /** Свёрнутая строка: `dspec · 007 · Draft` (+ метка при сбое опроса). */
    function summaryText(payload, t, stale = false) {
      const hasSpec = payload !== null && payload !== undefined && payload.spec !== ''
      if (!hasSpec) return `dspec · ${stale ? t('collapsed.noData') : t('collapsed.none')}`
      const parts = ['dspec', specShort(payload.spec)]
      if (payload.status !== '') parts.push(payload.status)
      if (stale) parts.push(t('collapsed.noData'))
      return parts.join(' · ')
    }

    /** Значения гейтов словами и значками: и в панели, и в тестах. */
    function gateText(gates, t) {
      const source = gates ?? {}
      const approved = source.gate1 === 'approved'
      const ready = source.gate2 === 'ready'
      return {
        gate1: {
          icon: approved ? '✓' : '—',
          text: approved ? `${t('gate.approved')} ${source.gate1At}`.trim() : t('gate.notApproved'),
          tone: approved ? 'ok' : 'pending',
        },
        gate2: {
          icon: ready ? '✓' : '—',
          text: ready ? t('gate.reportReady') : t('gate.notOpen'),
          tone: ready ? 'ok' : 'pending',
        },
      }
    }

    /** Данные попапа: то, что видно, без React и без файлов. */
    function popoverModel(payload, t, stale = false) {
      const data = normalizePayload(payload)
      const hasSpec = data.spec !== ''
      const gates = gateText(data.gates, t)
      const warnings = data.warnings.slice(0, 2)
      const primary = PRIMARY_BY_STAGE[data.stage] ?? 'status'
      const actions = [
        { key: 'build', label: t('action.build'), line: '/dspec build' },
        { key: 'accept', label: t('action.accept'), line: '/dspec accept' },
        { key: 'status', label: t('action.status'), line: '/dspec' },
        { key: 'refresh', label: t('action.refresh'), line: '/dspec project refresh' },
      ]
      if (data.report !== '') {
        actions.push({ key: 'report', label: t('action.report'), line: `@${data.report}` })
      }
      return {
        header: {
          name: 'dspec',
          id: hasSpec ? specShort(data.spec) : '',
          status: data.status,
          tone: stale ? 'error' : data.warnings.length > 0 ? 'warn' : 'ok',
          stale,
        },
        hasSpec,
        warnings: { items: warnings, more: Math.max(0, data.warnings.length - warnings.length) },
        topic: data.topic,
        checks: data.checks,
        progress: data.progress.tasksTotal > 0
          ? {
            done: data.progress.tasksDone,
            total: data.progress.tasksTotal,
            text: `${data.progress.tasksDone}/${data.progress.tasksTotal}`,
            current: data.progress.currentTask,
            ratio: Math.max(0, Math.min(1, data.progress.tasksDone / data.progress.tasksTotal)),
          }
          : null,
        gates: [
          { key: 'gate1', label: t('label.gate1'), icon: gates.gate1.icon, text: gates.gate1.text, tone: gates.gate1.tone },
          { key: 'gate2', label: t('label.gate2'), icon: gates.gate2.icon, text: gates.gate2.text, tone: gates.gate2.tone },
        ],
        context: [
          { key: 'project', label: t('label.project'), value: data.project === '' ? t('label.empty') : data.project },
          { key: 'session', label: t('label.session'), value: data.sessionName === '' ? t('label.empty') : data.sessionName },
        ],
        actions: actions.map((action) => ({ ...action, primary: action.key === primary })),
      }
    }

    const styles = {
      wrapper: { position: 'relative' },
      bar: {
        borderTop: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-secondary)',
        font: '11px/1.45 ui-sans-serif, system-ui, sans-serif',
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
        overflow: 'hidden',
        padding: '2px 0',
        textAlign: 'left',
        whiteSpace: 'nowrap',
        width: '100%',
      },
      name: { color: 'var(--dsw-alias-label-primary)', fontWeight: 600 },
      summary: { overflow: 'hidden', textOverflow: 'ellipsis' },
      dot: { borderRadius: '50%', display: 'inline-block', height: '7px', width: '7px' },
      popover: {
        position: 'absolute',
        bottom: '100%',
        left: 0,
        right: 'auto',
        zIndex: 30,
        width: '360px',
        minWidth: '320px',
        maxWidth: '92vw',
        marginBottom: '6px',
        maxHeight: '60vh',
        overflowY: 'auto',
        background: 'var(--dsw-alias-bg-layer-1)',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: '8px',
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.18)',
        font: '11px/1.45 ui-sans-serif, system-ui, sans-serif',
        padding: '8px 10px',
        whiteSpace: 'normal',
      },
      popoverHead: { alignItems: 'center', display: 'flex', gap: '6px', marginBottom: '4px' },
      close: {
        background: 'transparent',
        border: 'none',
        color: 'inherit',
        cursor: 'pointer',
        font: 'inherit',
        marginLeft: 'auto',
        padding: '0 2px',
      },
      group: { marginTop: '6px' },
      groupTitle: {
        color: 'var(--dsw-alias-label-tertiary)',
        fontSize: '11px',
        fontWeight: 500,
        marginBottom: '2px',
      },
      divider: {
        borderTop: '0.5px solid var(--dsw-alias-border-l1)',
        marginTop: '6px',
        paddingTop: '6px',
      },
      row: {
        alignItems: 'center',
        display: 'grid',
        gap: '8px',
        gridTemplateColumns: 'minmax(92px, 38%) 1fr',
        minHeight: '22px',
      },
      key: { color: 'var(--dsw-alias-label-tertiary)', fontSize: '11px' },
      value: {
        color: 'var(--dsw-alias-label-primary)',
        fontSize: '11px',
        fontVariantNumeric: 'tabular-nums',
        minWidth: 0,
        overflow: 'hidden',
        textAlign: 'right',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      barOuter: {
        background: 'var(--dsw-alias-bg-layer-2)',
        borderRadius: '2px',
        display: 'inline-block',
        height: '4px',
        overflow: 'hidden',
        verticalAlign: 'middle',
        width: '64px',
      },
      barInner: { background: 'var(--dsw-alias-brand-primary)', height: '100%' },
      chip: {
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: '999px',
        display: 'inline-flex',
        fontSize: '11px',
        gap: '4px',
        marginRight: '6px',
        padding: '0 6px',
      },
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
      buttonPrimary: {
        background: 'var(--dsw-alias-brand-primary)',
        border: '1px solid var(--dsw-alias-brand-primary)',
        color: 'var(--dsw-alias-bg-layer-1)',
        borderRadius: '6px',
        cursor: 'pointer',
        font: 'inherit',
        padding: '2px 8px',
      },
      warn: { color: 'var(--dsw-alias-state-warn-primary)', marginTop: '6px' },
      error: { color: 'var(--dsw-alias-state-error-primary)', marginTop: '6px' },
      checks: { color: 'var(--dsw-alias-state-warn-primary)' },
    }

    const TONE_COLOR = {
      ok: 'var(--dsw-alias-state-success-primary, #2f9e44)',
      warn: 'var(--dsw-alias-state-warn-primary)',
      error: 'var(--dsw-alias-state-error-primary)',
    }

    /** Строка группы: подпись слева, значение справа в табличной колонке. */
    function Row({ name, value, title }) {
      return h('div', { style: styles.row },
        h('span', { style: styles.key }, name),
        h('span', { style: styles.value, title: title ?? undefined }, value))
    }

    /** Попап: шапка, предупреждения, сводка, гейты, контекст и кнопки. */
    function Popover({ model, view, t, run, close }) {
      const sections = []
      if (model.warnings.items.length > 0) {
        sections.push(h('div', { key: 'warn', style: styles.warn },
          h('div', { style: styles.groupTitle }, t('warnings')),
          ...model.warnings.items.map((warning, index) => h('div', { key: `w${index}` }, warning)),
          model.warnings.more > 0
            ? h('div', null, `${t('warnings.more')} ${model.warnings.more}`)
            : null))
      }
      if (model.hasSpec) {
        const facts = [
          h(Row, {
            key: 'topic',
            name: t('label.topic'),
            value: model.topic === '' ? t('label.empty') : model.topic,
            title: model.topic,
          }),
        ]
        if (model.checks !== '') facts.push(h(Row, { key: 'checks', name: t('label.checks'), value: model.checks }))
        if (model.progress !== null) {
          const current = model.progress.current === '' ? '' : ` · ${model.progress.current}`
          facts.push(h(Row, {
            key: 'progress',
            name: t('label.progress'),
            value: h('span', null,
              h('span', { style: styles.barOuter },
                h('span', { style: { ...styles.barInner, display: 'block', width: `${Math.round(model.progress.ratio * 100)}%` } })),
              h('span', null, ` ${model.progress.text}${current}`)),
          }))
        }
        sections.push(h('div', { key: 'facts', style: styles.group }, ...facts))
        sections.push(h('div', { key: 'gates', style: { ...styles.group, ...styles.divider } },
          h('div', { style: styles.groupTitle }, t('label.gates')),
          ...model.gates.map((gate) => h(Row, {
            key: gate.key,
            name: gate.label,
            value: h('span', null,
              h('span', { style: { color: TONE_COLOR[gate.tone], marginRight: '4px' } }, gate.icon),
              h('span', null, gate.text)),
          }))))
        sections.push(h('div', { key: 'context', style: { ...styles.group, ...styles.divider } },
          ...model.context.map((item) => h(Row, {
            key: item.key,
            name: item.label,
            value: item.value,
            title: item.value,
          }))))
      }
      if (view.error !== '' && !model.hasSpec) {
        sections.push(h('div', { key: 'error', style: styles.error }, view.error))
      }
      return h('div', {
        role: 'dialog',
        'aria-label': 'dspec',
        style: styles.popover,
      },
      h('div', { style: styles.popoverHead },
        h('span', { style: styles.name }, 'dspec'),
        h('span', null, model.header.id === '' ? t('collapsed.none') : `· ${model.header.id}`),
        model.header.status !== '' ? h('span', null, `· ${model.header.status}`) : null,
        h('span', { style: { ...styles.dot, background: TONE_COLOR[model.header.tone] } }),
        h('button', { type: 'button', style: styles.close, 'aria-label': t('action.close'), onClick: close }, '×')),
      ...sections,
      h('div', { style: styles.actions },
        ...model.actions.map((action) => h('button', {
          key: action.key,
          type: 'button',
          style: action.primary ? styles.buttonPrimary : styles.button,
          onClick: () => run(action.line),
        }, action.label))))
    }

    /** Панель: свёрнутая строка, попап над композером. */
    function SpecBar({ sessionId, inputActions, t }) {
      const [open, setOpen] = React.useState(false)
      const [view, setView] = React.useState({ payload: null, stale: false, error: '' })
      const rootRef = React.useRef(null)
      const headRef = React.useRef(null)

      React.useEffect(() => {
        const controller = new AbortController()
        let alive = true
        const load = async () => {
          try {
            const payload = await fetchStatus(sessionId ?? '', controller.signal)
            if (alive) setView({ payload, stale: false, error: '' })
          } catch (error) {
            if (!alive || controller.signal.aborted) return
            setView((previous) => ({
              payload: previous.payload,
              stale: true,
              error: String(error?.message ?? error),
            }))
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

      React.useEffect(() => {
        if (!open) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape') {
            setOpen(false)
            headRef.current?.focus()
          }
        }
        const onPointer = (event) => {
          if (rootRef.current !== null && !rootRef.current.contains(event.target)) setOpen(false)
        }
        document.addEventListener('keydown', onKey)
        document.addEventListener('pointerdown', onPointer)
        return () => {
          document.removeEventListener('keydown', onKey)
          document.removeEventListener('pointerdown', onPointer)
        }
      }, [open])

      const model = popoverModel(view.payload, t, view.stale)
      const line = summaryText(view.payload, t, view.stale)

      // Действие кладёт строку в композер и отправляет её обычным путём:
      // разбор команды остаётся целиком на стороне DSH.
      const run = (value) => {
        if (inputActions === undefined) return
        inputActions.setDraft(value)
        inputActions.submit()
      }
      const close = () => {
        setOpen(false)
        headRef.current?.focus()
      }

      return h('div', { ref: rootRef, style: styles.wrapper },
        h('div', { style: styles.bar },
          h('button', {
            ref: headRef,
            type: 'button',
            style: styles.head,
            'aria-expanded': open,
            'aria-haspopup': 'dialog',
            title: t('collapsed.hint'),
            onClick: () => setOpen(!open),
          },
          h('span', { style: { ...styles.dot, background: TONE_COLOR[model.header.tone] } }),
          h('span', { style: styles.summary }, line))),
        open ? h(Popover, { model, view, t, run, close }) : null)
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
      // Чистые функции для тестов: без React, без DSH и без сети.
      __panel: { specShort, normalizePayload, summaryText, gateText, popoverModel, styles, dictionaries: { ru, en } },
    }
  },
})
