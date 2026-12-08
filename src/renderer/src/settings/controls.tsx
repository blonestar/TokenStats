import React, { useId, useState } from 'react'

export function useSaveError(): { error: string | null; save: (action: () => Promise<unknown>, message: string) => Promise<void> } {
  const [error, setError] = useState<string | null>(null)
  const save = async (action: () => Promise<unknown>, message: string): Promise<void> => {
    setError(null)
    try {
      await action()
    } catch {
      setError(message)
    }
  }
  return { error, save }
}

export function SettingsSection({ title, description, actions, error, danger = false, children }: { title: string; description: string; actions?: React.ReactNode; error?: string | null; danger?: boolean; children: React.ReactNode }): React.JSX.Element {
  const titleId = useId()
  return <section className={`settings-section${danger ? ' is-danger' : ''}`} aria-labelledby={titleId}>
    <header className="settings-section-header">
      <div><h2 id={titleId}>{title}</h2><p>{description}</p></div>
      {actions && <div className="settings-section-actions">{actions}</div>}
    </header>
    {error && <p className="settings-error" role="alert">{error}</p>}
    {children}
  </section>
}

export function SettingRow({ title, description, nested = false, disabled = false, control }: { title: string; description: string; nested?: boolean; disabled?: boolean; control: (id: string) => React.ReactNode }): React.JSX.Element {
  const id = useId()
  return <div className={`setting-row${nested ? ' is-nested' : ''}${disabled ? ' is-disabled' : ''}`}>
    <div className="setting-row-text"><label htmlFor={id}>{title}</label><p>{description}</p></div>
    <div className="setting-row-control">{control(id)}</div>
  </div>
}

export function Switch({ id, checked, disabled = false, label, onChange }: { id?: string; checked: boolean; disabled?: boolean; label?: string; onChange: (checked: boolean) => void }): React.JSX.Element {
  return <input id={id} className="switch" type="checkbox" role="switch" checked={checked} disabled={disabled} aria-label={label} onChange={(event) => onChange(event.target.checked)} />
}
