import { useEffect, useRef, useState } from 'react';
import { ZoomInOutlined } from '@ant-design/icons';
import { useI18n } from '../../i18n';
import CameraMenuScreen from './CameraMenuScreen';

const pages = [
  { title: 'wiz.guide.format', caption: 'wiz.guide.formatHint' },
  { title: 'wiz.guide.quality', caption: 'wiz.guide.qualityHint' },
];

export default function MenuGuideArt({ enlarged, setEnlarged }) {
  const { t } = useI18n();
  const [index, setIndex] = useState(0);
  const dialog = useRef(null);
  const page = pages[index];

  useEffect(() => {
    if (enlarged) dialog.current.showModal();
    else if (dialog.current.open) dialog.current.close();
  }, [enlarged]);

  return <section className="sd-guide" aria-label={t('wiz.guide.label')}>
    <div className="sd-guide__pages" role="group" aria-label={t('wiz.guide.label')}>
      {pages.map((item, i) => <button type="button" key={item.title} aria-pressed={i === index}
        onClick={() => setIndex(i)}>{i + 1} · {t(item.title)}</button>)}
      <button type="button" className="sd-guide__zoom" onClick={() => setEnlarged(true)}
        aria-label={t('wiz.guide.zoom', { page: t(page.title) })}><ZoomInOutlined /></button>
    </div>
    <figure>
      <button type="button" className="sd-guide__preview" onClick={() => setEnlarged(true)}
        aria-label={t('wiz.guide.zoom', { page: t(page.title) })}>
        <CameraMenuScreen quality={index === 1} />
      </button>
      <figcaption aria-live="polite">{t(page.caption)}</figcaption>
    </figure>
    <dialog ref={dialog} className="sd-guide__dialog" aria-label={t(page.title)}
      onCancel={event => { event.preventDefault(); setEnlarged(false); }}>
      <header><strong>{t(page.title)}</strong>
        <button type="button" onClick={() => setEnlarged(false)}>{t('wiz.close')}</button></header>
      <div className="sd-guide__detail" tabIndex={0}><CameraMenuScreen quality={index === 1} /></div>
    </dialog>
  </section>;
}
