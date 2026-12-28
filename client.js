window.__ModuleLoader__.load({
  id: 'dsh-connect-qodercli',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'settings.qoder'
    const CONFIG_NAMESPACE = 'dsh-connect-qodercli'
    const FIELD = 'defaultEffort'
    const DEFAULT_EFFORT = 'high'
    const EFFORT_LEVELS = ['none', 'low', 'medium', 'high', 'xhigh', 'max']

    const zh = {
      settingLabel: '默认推理等级',
      settingHint: '会话未单独选择推理等级时使用。不支持所选等级的模型会沿用模型自身的默认等级。',
      effortNone: 'None',
      effortLow: 'Low',
      effortMedium: 'Medium',
      effortHigh: 'High',
      effortXhigh: 'Extra High',
      effortMax: 'Max',
      defaultSuffix: '（默认）',
      saving: '保存中…',
      saved: '已保存',
      saveFailed: '保存失败，请重试。',
      reset: '恢复默认',
      loading: '正在加载设置…',
      unavailable: 'Qoder 设置当前不可用：插件未加载。请检查 dsh-connect-qodercli 是否已启用。',
      readOnly: '此设置当前为只读。',
    }

    const en = {
      settingLabel: 'Default reasoning effort',
      settingHint: 'Used when a conversation does not choose a reasoning effort. Models that do not support the selected level keep their own default.',
      effortNone: 'None',
      effortLow: 'Low',
      effortMedium: 'Medium',
      effortHigh: 'High',
      effortXhigh: 'Extra High',
      effortMax: 'Max',
      defaultSuffix: ' (default)',
      saving: 'Saving…',
      saved: 'Saved',
      saveFailed: 'Save failed. Please try again.',
      reset: 'Reset to default',
      loading: 'Loading settings…',
      unavailable: 'Qoder settings are unavailable because the plugin is not loaded. Check that dsh-connect-qodercli is enabled.',
      readOnly: 'This setting is read-only.',
    }

    const EFFORT_LABEL_KEYS = {
      none: 'effortNone',
      low: 'effortLow',
      medium: 'effortMedium',
      high: 'effortHigh',
      xhigh: 'effortXhigh',
      max: 'effortMax',
    }

    const styles = {
      section: {
        display: 'flex',
        flexDirection: 'column',
        gap: '16px',
        maxWidth: '720px',
        color: 'var(--dsw-alias-label-primary)',
      },
      status: {
        margin: 0,
        fontSize: '13px',
        lineHeight: '20px',
        color: 'var(--dsw-alias-label-tertiary)',
      },
      card: {
        border: '0.5px solid var(--dsw-alias-settings-card-stroke)',
        background: 'var(--dsw-alias-settings-card-fill)',
        borderRadius: 'var(--dsw-radius-xl)',
        padding: '16px 18px',
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
      },
      label: {
        display: 'block',
        fontSize: '14px',
        lineHeight: '22px',
        fontWeight: 500,
        color: 'var(--dsw-alias-label-primary)',
      },
      hint: {
        margin: '4px 0 0',
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-tertiary)',
      },
      select: {
        boxSizing: 'border-box',
        width: '280px',
        maxWidth: '100%',
        height: '36px',
        padding: '0 10px',
        border: '1px solid var(--dsw-alias-border-l3)',
        borderRadius: 'var(--dsw-radius-md)',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        fontSize: '14px',
      },
      control: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
      },
      secondaryButton: {
        boxSizing: 'border-box',
        height: '32px',
        padding: '5px 14px',
        border: 'none',
        borderRadius: 'var(--dsw-radius-md)',
        background: 'transparent',
        color: 'var(--dsw-alias-label-secondary)',
        font: 'inherit',
        fontSize: '13px',
        lineHeight: 1.5,
        cursor: 'pointer',
      },
      notice: {
        margin: 0,
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-state-success-primary)',
      },
      error: {
        margin: 0,
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-state-error-primary)',
      },
    }

    const css = [
      '.dsh-qoder-settings-select:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 1px; }',
      '.dsh-qoder-settings-secondary:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 1px; }',
      '.dsh-qoder-settings-select:disabled { color: var(--dsw-alias-label-tertiary); cursor: default; }',
      '.dsh-qoder-settings-secondary:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }',
      '.dsh-qoder-settings-secondary:disabled { opacity: 0.4; cursor: default; }',
    ].join('\n')

    function useConfigSnapshot(form) {
      const [snapshot, setSnapshot] = React.useState(() => form.getSnapshot())
      React.useEffect(() => {
        setSnapshot(form.getSnapshot())
        return form.subscribe(() => setSnapshot(form.getSnapshot()))
      }, [form])
      return snapshot
    }

    function QoderSettingsSection(props) {
      const t = props.t
      const form = props.configForm
      const snapshot = useConfigSnapshot(form)
      const [pending, setPending] = React.useState(null)
      const [saving, setSaving] = React.useState(false)
      const [notice, setNotice] = React.useState('')

      const value = snapshot.value !== null && typeof snapshot.value === 'object'
        ? snapshot.value[FIELD]
        : undefined
      const baseValue = snapshot.base !== null && typeof snapshot.base === 'object'
        ? snapshot.base[FIELD]
        : undefined
      const baseLevel = EFFORT_LEVELS.includes(baseValue) ? baseValue : DEFAULT_EFFORT
      const current = EFFORT_LEVELS.includes(value) ? value : DEFAULT_EFFORT
      const selected = pending === null ? current : pending
      const ready = snapshot.status === 'ready'
      const editable = ready && snapshot.writable && !saving
      const hasOverride = ready && snapshot.user !== null && typeof snapshot.user === 'object'
        && Object.prototype.hasOwnProperty.call(snapshot.user, FIELD)

      if (props.view === 'summary') return null

      if (!ready) {
        return h('section', { 'aria-label': t('settingLabel'), style: styles.section },
          h('style', null, css),
          h('p', { style: styles.status, role: 'status' },
            snapshot.status === 'loading' ? t('loading') : t('unavailable')),
        )
      }

      const commit = async write => {
        setSaving(true)
        setNotice('saving')
        try {
          const accepted = await write()
          setNotice(accepted ? 'saved' : 'saveFailed')
        } catch {
          setNotice('saveFailed')
        } finally {
          setSaving(false)
        }
      }

      const choose = level => {
        if (!editable || level === current) return
        setPending(level)
        void commit(() => form.set(FIELD, level)).then(() => setPending(null))
      }

      const restore = () => {
        if (!editable || !hasOverride) return
        void commit(() => form.unset(FIELD))
      }

      const noticeStyle = notice === 'saveFailed' ? styles.error : notice === 'saved' ? styles.notice : styles.status

      return h('section', { 'aria-label': t('settingLabel'), style: styles.section },
        h('style', null, css),
        snapshot.writable ? null : h('p', { role: 'status', style: styles.status }, t('readOnly')),
        h('div', { style: styles.card },
          h('div', null,
            h('label', { htmlFor: 'dsh-qoder-default-effort', style: styles.label }, t('settingLabel')),
            h('p', { id: 'dsh-qoder-default-effort-hint', style: styles.hint }, t('settingHint')),
          ),
          h('div', { style: styles.control },
            h('select', {
              id: 'dsh-qoder-default-effort',
              className: 'dsh-qoder-settings-select',
              value: selected,
              disabled: !editable,
              'aria-describedby': 'dsh-qoder-default-effort-hint',
              style: styles.select,
              onChange: event => choose(event.target.value),
            }, EFFORT_LEVELS.map(level => h('option', { key: level, value: level },
              t(EFFORT_LABEL_KEYS[level]) + (level === baseLevel ? t('defaultSuffix') : '')))),
            hasOverride
              ? h('button', {
                type: 'button',
                className: 'dsh-qoder-settings-secondary',
                disabled: !editable,
                style: styles.secondaryButton,
                onClick: restore,
              }, t('reset'))
              : null,
          ),
          notice === ''
            ? null
            : h('p', {
              role: 'status',
              style: noticeStyle,
            }, t(notice)),
        ),
      )
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-connect-qodercli: locale dictionaries')
        const t = ctx.locale.bind(NS)
        const form = ctx.configForms.get(CONFIG_NAMESPACE)
        ctx.effect(() => ctx.configForms.whileServed([CONFIG_NAMESPACE], () =>
          ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
            name: 'plugins.bundle.config',
            key: CONFIG_NAMESPACE,
            locale: NS,
            inject: () => ({ configForm: form }),
          }, QoderSettingsSection))), 'dsh-connect-qodercli: plugin settings')
      },
    }
  },
})
