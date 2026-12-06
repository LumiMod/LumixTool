import { useEffect, useRef, useState } from 'react';
import { Alert, Button } from 'antd';
import { ArrowLeftOutlined, CheckOutlined, UsbOutlined } from '@ant-design/icons';
import DriverSetup, { DriverResult, DriverStatus } from './DriverSetup';
import { needsDriverSetup } from './driverState.mjs';
import CameraButtonGuide from './CameraButtonGuide';
import { useCameraModel } from '../cameraModels';
import { useI18n } from '../i18n';

const steps = ['desktop.connect.prepare', 'desktop.connect.usb', 'desktop.connect.done'];

export default function ConnectionGuide({ device, navigate, active }) {
  const { t } = useI18n();
  const { model: cameraModel } = useCameraModel();
  const { driver, ready, checking, locked, device: camera } = device;
  const [manualPage, setManualPage] = useState(null);
  const [tested, setTested] = useState(false);
  const detected = driver?.present === true;
  const unsupported = driver?.supported === false;
  const page = manualPage === 'prepare' ? 0 : ready ? 2
    : manualPage === 'usb' || detected || unsupported ? 1 : 0;
  const requiresDriver = driver?.driverRequired !== false;
  const needsInstall = needsDriverSetup(driver);
  const driverPanel = needsInstall || unsupported;
  const missingPython = driver?.ok && (camera.pythonMissing || (device.env && !device.env.python));
  const pending = checking || device.driverChecking;
  const heading = useRef(null);
  const previousPage = useRef(page);
  useEffect(() => {
    if (active && previousPage.current !== page) heading.current?.focus({ preventScroll: true });
    previousPage.current = page;
  }, [active, page]);

  useEffect(() => {
    if (!active || !driver?.supported || page === 1) return;
    const timer = setInterval(() => { void device.refreshDriver(); }, 5000);
    return () => clearInterval(timer);
  }, [active, driver?.supported, device.refreshDriver, page]);

  async function detect() {
    setTested(true);
    await device.refreshDevice();
  }

  function showStep(next) {
    setManualPage(next);
    setTested(false);
  }

  return <div className="connection-guide">
    <h2 className="connection-heading" ref={heading} tabIndex={-1}>{t('nav.connection')}</h2>
    <ol className="connection-progress" aria-label={t('nav.connection')}>
      {steps.map((key, index) => <li key={key} aria-current={index === page ? 'step' : undefined}>
        <span aria-hidden="true">{index < page ? <CheckOutlined /> : index + 1}</span>{t(key)}
      </li>)}
    </ol>
    {page === 0 && <>
      {driver?.normalPresent && <Alert showIcon type="info" title={t('desktop.connect.normalStart')} />}
      <CameraButtonGuide active={active}>
        <Button type="primary" onClick={() => showStep('usb')}>{t('desktop.connect.cameraOn')}</Button>
      </CameraButtonGuide>
      <p className="connection-note">{t('desktop.connect.sleep')}</p>
    </>}
    {page === 1 && <section className="connection-sheet">
      <h3>{t(unsupported ? 'desktop.connect.windows' : needsInstall ? 'desktop.connect.install'
        : detected ? 'desktop.connect.detect' : 'desktop.connect.plug')}</h3>
      {driverPanel ? <>
        <DriverStatus driver={driver} />
        <DriverResult device={device} />
        <DriverSetup device={device} />
      </> : <>
        <p className="guide-instruction">{t(detected ? 'desktop.connect.recognized' : 'desktop.connect.plugDetail')}</p>
        <div aria-live="polite">
          {pending ? <p className="guide-instruction">{t('wiz.s1.checking')}</p>
            : driver?.normalPresent && !detected ? <Alert type="warning" showIcon title={t('desktop.connect.wrongMode')} description={t('desktop.connect.restartGuide')} />
            : detected && !driver.ok ? <DriverStatus driver={driver} />
            : missingPython ? <Alert type="warning" showIcon title={t('status.needPython')} />
            : tested || driver?.error || (detected && camera.error) ? <Alert type="info" showIcon
                title={t(detected ? 'desktop.connect.waiting' : driver?.error ? 'desktop.connect.scanError' : 'desktop.connect.notFound')}
                description={driver?.error || (detected && camera.error) || t(detected ? 'desktop.connect.inUse' : 'desktop.connect.retry')} /> : null}
        </div>
        <div className="connection-actions">
          {missingPython ? <Button type="primary" onClick={() => navigate('settings')}>{t('desktop.connect.python')}</Button>
            : <Button id="verifyDevice" type="primary" disabled={locked} loading={pending} icon={<UsbOutlined />}
                onClick={detect}>{t(tested ? 'wiz.s1.recheck' : 'desktop.connect.detect')}</Button>}
        </div>
        <details className="connection-details"><summary>{t(requiresDriver ? 'desktop.connect.driver' : 'desktop.connect.usbStatus')}</summary>
          {(!detected || driver.ok) && <DriverStatus driver={driver} />}
          {requiresDriver && <><DriverResult device={device} /><DriverSetup device={device} maintenanceOnly /></>}
        </details>
      </>}
      <Button type="text" className="guide-back" icon={<ArrowLeftOutlined />} onClick={() => showStep('prepare')}>{t('desktop.connect.viewStart')}</Button>
    </section>}
    {page === 2 && <section className="connection-sheet">
      <h3 className="connection-success"><CheckOutlined />{t('status.connectedModel', { model: camera.model || cameraModel.shortName })}</h3>
      <p className="guide-instruction">{t('desktop.connect.chooseTool')}</p>
      <div className="connection-actions">
        <Button id="verifyDevice" type="primary" disabled={device.actionLocked} onClick={() => navigate('focus-sound')}>{t('nav.sounds')}</Button>
        <Button disabled={device.actionLocked} onClick={() => navigate('lut-direct')}>{t('nav.lut')}</Button>
      </div>
      <p className="connection-note">{t('desktop.connect.sleep')}</p>
      <details className="connection-details"><summary>{t(requiresDriver ? 'desktop.connect.driver' : 'desktop.connect.usbStatus')}</summary>
        <DriverStatus driver={driver} />
        {requiresDriver && <><DriverResult device={device} /><DriverSetup device={device} maintenanceOnly /></>}
        <Button type="link" onClick={() => showStep('prepare')}>{t('desktop.connect.viewStart')}</Button>
      </details>
    </section>}
  </div>;
}
