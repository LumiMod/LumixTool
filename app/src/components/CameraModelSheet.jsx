import { useEffect, useRef } from 'react';
import { CheckCircleFilled, CloseOutlined } from '@ant-design/icons';
import { useCameraModel } from '../cameraModels';
import { useI18n } from '../i18n';

const FOCUSABLE_SELECTOR = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export default function CameraModelSheet({ open, onClose }) {
  const { modelId, models, setModelId } = useCameraModel();
  const { t } = useI18n();
  const sheetRef = useRef(null);
  const previousFocusRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return undefined;
    previousFocusRef.current = typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;

    const sheet = sheetRef.current;
    if (sheet) {
      const initialTarget = sheet.querySelector('[role="radio"][aria-checked="true"]')
        || sheet.querySelector(FOCUSABLE_SELECTOR)
        || sheet;
      initialTarget.focus({ preventScroll: true });
    }

    const onKeyDown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const container = sheetRef.current;
      if (!container) return;
      const focusable = Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR));
      if (!focusable.length) {
        event.preventDefault();
        container.focus({ preventScroll: true });
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !container.contains(active)) {
          event.preventDefault();
          last.focus({ preventScroll: true });
        }
      } else if (active === last || !container.contains(active)) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      const previous = previousFocusRef.current;
      previousFocusRef.current = null;
      if (previous && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [open]);

  if (!open) return null;

  return <div
    id="cameraModelSheet"
    className="model-overlay"
    role="dialog"
    aria-modal="true"
    aria-labelledby="cameraModelSheetTitle"
    onClick={onClose}
  >
    <div ref={sheetRef} tabIndex={-1} className="model-sheet" onClick={event => event.stopPropagation()}>
      <div className="model-sheet__head">
        <h2 id="cameraModelSheetTitle">{t('model.sheetTitle')}</h2>
        <button type="button" className="model-sheet__close" aria-label={t('model.close')} onClick={onClose}>
          <CloseOutlined />
        </button>
      </div>
      <div className="model-sheet__list" role="radiogroup" aria-labelledby="cameraModelSheetTitle">
        {models.map(item => {
          const selected = item.id === modelId;
          return <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={selected}
            data-camera-model={item.id}
            className={'model-sheet__item' + (selected ? ' is-active' : '')}
            onClick={() => {
              setModelId(item.id);
              onClose();
            }}
          >
            <img className="model-sheet__thumb" src={item.frontImage} alt="" aria-hidden="true" />
            <span className="model-sheet__copy">
              <span className="model-sheet__top">
                <strong>{item.displayName}</strong>
                <em className="model-sheet__badge">{t('model.fwBadge', { fw: item.firmware })}</em>
              </span>
              <small>{t(item.descKey)}</small>
            </span>
            {selected && <CheckCircleFilled className="model-sheet__check" aria-hidden="true" />}
          </button>;
        })}
      </div>
      <p className="model-sheet__note">{t('model.onlyS5Hint')}</p>
    </div>
  </div>;
}
