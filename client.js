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
      nav: 'Qoder',
      title: 'Qoder 模型',
      intro: '管理 Qoder 模型在会话中的默认推理等级。',
      settingLabel: '默认推理等级',
      settingHint: '会话未单独选择推理等级时使用。不支持所选等级的模型会沿用模型自身的默认等级。',
      effortNone: 'None',
      effortLow: 'Low',
      effortMedium: 'Medium',
      effortHigh: 'High',
      effortXhigh: 'Extra High',
      effortMax: 'Max',
      defaultSuffix: '（默认）',
      save: '保存',
      saving: '保存中…',
      saved: '已保存',
      saveFailed: '保存失败，你的选择已保留，请重试。',
      reset: '恢复默认',
      loading: '正在加载设置…',
      unavailable: 'Qoder 设置当前不可用：插件未加载。请检查 dsh-connect-qodercli 是否已启用。',
      readOnly: '此设置当前为只读。',
    }

    const en = {
      nav: 'Qoder',
      title: 'Qoder models',
      intro: 'Manage the default reasoning effort for Qoder models in conversations.',
      settingLabel: 'Default reasoning effort',
      settingHint: 'Used when a conversation does not choose a reasoning effort. Models that do not support the selected level keep their own default.',
      effortNone: 'None',
      effortLow: 'Low',
      effortMedium: 'Medium',
      effortHigh: 'High',
      effortXhigh: 'Extra High',
      effortMax: 'Max',
      defaultSuffix: ' (default)',
      save: 'Save',
      saving: 'Saving…',
      saved: 'Saved',
      saveFailed: 'Save failed. Your choice was kept—try again.',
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
        gap: '24px',
        maxWidth: '720px',
        color: 'var(--dsw-alias-label-primary)',
      },
      title: {
        margin: 0,
        fontSize: '16px',
        lineHeight: '24px',
        fontWeight: 500,
        color: 'var(--dsw-alias-label-primary)',
      },
      intro: {
        margin: 0,
        fontSize: '14px',
        lineHeight: '22px',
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
      actions: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
      },
      primaryButton: {
        boxSizing: 'border-box',
        height: '32px',
        padding: '5px 14px',
        border: 'none',
        borderRadius: 'var(--dsw-radius-md)',
        background: 'var(--dsw-alias-button-primary-fill)',
        color: 'var(--dsw-alias-label-primary-foreground)',
        font: 'inherit',
        fontSize: '13px',
        lineHeight: 1.5,
        cursor: 'pointer',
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
      '.dsh-qoder-settings-primary:focus-visible, .dsh-qoder-settings-secondary:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 1px; }',
      '.dsh-qoder-settings-select:disabled { color: var(--dsw-alias-label-tertiary); cursor: default; }',
      '.dsh-qoder-settings-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }',
      '.dsh-qoder-settings-secondary:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }',
      '.dsh-qoder-settings-primary:disabled, .dsh-qoder-settings-secondary:disabled { opacity: 0.4; cursor: default; }',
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
      const snapshot = useConfigSnapshot(props.form)
      const [draft, setDraft] = React.useState(null)
      const [pendingReset, setPendingReset] = React.useState(false)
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
      const selected = pendingReset ? baseLevel : draft === null ? current : draft
      const ready = snapshot.status === 'ready'
      const editable = ready && snapshot.writable && !saving
      const hasOverride = ready && snapshot.user !== null && typeof snapshot.user === 'object'
        && Object.prototype.hasOwnProperty.call(snapshot.user, FIELD)
      const dirty = pendingReset ? hasOverride : selected !== current

      React.useEffect(() => {
        if (draft !== null && draft === current) setDraft(null)
      }, [current, draft])
      React.useEffect(() => {
        if (pendingReset && !hasOverride) setPendingReset(false)
      }, [pendingReset, hasOverride])

      if (!ready) {
        return h('div', { style: styles.section },
          h('style', null, css),
          h('h2', { style: styles.title }, t('title')),
          h('p', { style: styles.intro, role: 'status' },
            snapshot.status === 'loading' ? t('loading') : t('unavailable')),
        )
      }

      const stageReset = () => {
        if (!editable || !hasOverride) return
        setPendingReset(true)
        setDraft(null)
        setNotice('')
      }

      const save = async () => {
        if (!editable || !dirty) return
        setSaving(true)
        setNotice('')
        try {
          const accepted = pendingReset
            ? await props.form.unset(FIELD)
            : await props.form.set(FIELD, selected)
          setNotice(accepted ? 'saved' : 'saveFailed')
          if (accepted) {
            setDraft(null)
            setPendingReset(false)
          }
        } catch {
          setNotice('saveFailed')
        } finally {
          setSaving(false)
        }
      }

      return h('div', { style: styles.section },
        h('style', null, css),
        h('h2', { style: styles.title }, t('title')),
        h('p', { style: styles.intro }, t('intro')),
        snapshot.writable ? null : h('p', { role: 'status', style: styles.hint }, t('readOnly')),
        h('div', { style: styles.card },
          h('div', null,
            h('label', { htmlFor: 'dsh-qoder-default-effort', style: styles.label }, t('settingLabel')),
            h('p', { id: 'dsh-qoder-default-effort-hint', style: styles.hint }, t('settingHint')),
          ),
          h('select', {
            id: 'dsh-qoder-default-effort',
            className: 'dsh-qoder-settings-select',
            value: selected,
            disabled: !editable,
            'aria-describedby': 'dsh-qoder-default-effort-hint',
            style: styles.select,
            onChange: event => {
              setDraft(event.target.value)
              setPendingReset(false)
              setNotice('')
            },
          }, EFFORT_LEVELS.map(level => h('option', { key: level, value: level },
            t(EFFORT_LABEL_KEYS[level]) + (level === baseLevel ? t('defaultSuffix') : '')))),
          h('div', { style: styles.actions },
            h('button', {
              type: 'button',
              className: 'dsh-qoder-settings-primary',
              disabled: !editable || !dirty,
              style: styles.primaryButton,
              onClick: save,
            }, t(saving ? 'saving' : 'save')),
            hasOverride
              ? h('button', {
                type: 'button',
                className: 'dsh-qoder-settings-secondary',
                disabled: !editable || pendingReset,
                style: styles.secondaryButton,
                onClick: stageReset,
              }, t('reset'))
              : null,
          ),
          notice === ''
            ? null
            : h('p', {
              role: 'status',
              style: notice === 'saveFailed' ? styles.error : styles.notice,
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
          ctx.slots.inject('settings.section', () => ctx.slots.register({
            name: 'settings.section',
            id: 'qoder-default-effort',
            order: 30,
            label: () => t('nav'),
            locale: NS,
            inject: () => ({ form }),
          }, QoderSettingsSection))), 'dsh-connect-qodercli: settings section')
      },
    }
  },
})
