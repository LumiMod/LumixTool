import { useEffect } from 'react';
import { CheckCircleFilled, CloseOutlined } from '@ant-design/icons';
import { useCameraModel } from '../cameraModels';
import { useI18n } from '../i18n';

export default function CameraModelSheet({ open, onClose }) {
  const { modelId, models, setModelId } = useCameraModel();
  const { t } = useI18n();

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = event => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return <div
    id="cameraModelSheet"
    className="model-overlay"
    role="dialog"
    aria-modal="true"
    aria-labelledby="cameraModelSheetTitle"
    onClick={onClose}
  >
    <div className="model-sheet" onClick={event => event.stopPropagation()}>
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
