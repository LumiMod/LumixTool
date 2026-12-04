import { ArrowLeftOutlined, QuestionCircleOutlined } from '@ant-design/icons';
import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import './wizard.css';

/**
 * Full-screen step wizard scaffold used by 一键SD扩展 and 恢复原厂.
 * Rendered through a portal on document.body so no transformed mobile-shell
 * ancestor can trap the fixed full-screen sheet.
 */
export default function Wizard({
  title,
  subtitle,
  step,
  total,
  onClose,
  backDisabled = false,
  backLabel,
  onHelp,
  helpLabel,
  badge,
  children,
  footer,
}) {
  const body = useRef(null);
  useLayoutEffect(() => { body.current.scrollTop = 0; }, [step]);

  return createPortal(<div className="wiz-screen" role="dialog" aria-modal="true" aria-label={title}>
    <div className="wiz-sheet">
      <header className="wiz-top">
        <button type="button" className="wiz-icon-btn" onClick={onClose} disabled={backDisabled} aria-label={backLabel || title}>
          <ArrowLeftOutlined />
        </button>
        <div className="wiz-top__title">
          <strong>{title}</strong>
          {subtitle && <small>{subtitle}</small>}
        </div>
        {onHelp
          ? <button type="button" className="wiz-icon-btn" onClick={onHelp} aria-label={helpLabel || title}>
              <QuestionCircleOutlined />
            </button>
          : <span className="wiz-icon-btn is-ghost" aria-hidden="true" />}
      </header>
      {total > 1 && <div className="wiz-progress" role="group" aria-label={step + '/' + total}>
        <div className="wiz-progress__track"><span style={{ width: Math.round((step / total) * 100) + '%' }} /></div>
        <span className="wiz-progress__label">{step}/{total}</span>
      </div>}
      <div className="wiz-body" ref={body}>
        {badge}
        {children}
      </div>
      <footer className="wiz-foot">{footer}</footer>
    </div>
  </div>, document.body);
}

export function ResultBar({ tone = 'ok', title, children, icon }) {
  const cls = tone === 'ok' ? 'is-ok' : tone === 'warn' ? 'is-warn' : tone === 'error' ? 'is-error' : '';
  return <div className={'wiz-result ' + cls} role="status">
    {icon}
    <div className="wiz-result__body">
      {title && <strong>{title}</strong>}
      {children != null && <span>{children}</span>}
    </div>
  </div>;
}

export function Modal({ title, children, primary, secondary, onPrimary, onSecondary }) {
  return createPortal(<div className="wiz-modal-mask" role="presentation" onClick={onSecondary}>
    <div className="wiz-modal" role="dialog" aria-modal="true" onClick={event => event.stopPropagation()}>
      <h3>{title}</h3>
      {children}
      <div className="wiz-foot" style={{ padding: 0, background: 'none' }}>
        {primary && <button type="button" className="wiz-primary" onClick={onPrimary}>{primary}</button>}
        {secondary && <button type="button" className="wiz-secondary" onClick={onSecondary}>{secondary}</button>}
      </div>
    </div>
  </div>, document.body);
}
