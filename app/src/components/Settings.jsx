import { useState } from 'react';
import { Alert, Button, Descriptions, Input, Segmented, Typography } from 'antd';
import { FolderOpenOutlined, GithubOutlined } from '@ant-design/icons';
import { LANGUAGES, useI18n } from '../i18n';

export default function Settings({ device }) {
  const { lang, setLang, t } = useI18n();
  const [feedback, setFeedback] = useState(null);
  const [starError, setStarError] = useState('');
  const { env, locked } = device;
  const appVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.5.1';

  async function choosePython() {
    const result = await device.pickPython();
    if (result) setFeedback(result);
  }
  async function openGithub() {
    setStarError('');
    try {
      const result = await device.api?.openGithub?.();
      if (result && result.ok === false) setStarError(result.error || t('support.error'));
    } catch (error) {
      setStarError(error.message || String(error));
    }
  }
  return <div className="desktop-settings">
    <div className="page-heading"><Typography.Title level={2}>{t('settings.title')}</Typography.Title></div>
    <section className="settings-group" aria-labelledby="settings-language-title">
      <h3 id="settings-language-title">{t('settings.langTitle')}</h3>
      <Segmented id="settingsLang" aria-labelledby="settings-language-title" value={lang} onChange={setLang}
        options={LANGUAGES.map(item => ({ label: item.label, value: item.code }))} />
    </section>

    <section className="settings-group" aria-labelledby="settings-python-title">
      <h3 id="settings-python-title">{t('settings.pythonTitle')}</h3>
      <p>{env?.mock ? t('settings.runModeMock') : t('settings.pythonDesc')}</p>
      <div className="settings-path">
        <Input id="pythonPath" aria-label={t('settings.pythonPath')} readOnly value={env?.python || ''} placeholder={t('settings.pythonNotFound')} />
        <Button id="pickPython" type={env && !env.python && !env.mock ? 'primary' : 'default'}
          icon={<FolderOpenOutlined />} disabled={locked || env?.mock} loading={device.configuring && !env?.mock}
          onClick={choosePython}>{t('settings.pythonPick')}</Button>
      </div>
      {feedback && <Alert id="settingsFeedback" showIcon type={feedback.ok ? 'success' : 'error'} title={feedback.ok ? t('settings.pythonSaved') : feedback.error} />}
    </section>

    <section className="settings-group" aria-labelledby="settings-about-title">
      <div className="settings-about-heading"><h3 id="settings-about-title">{t('settings.aboutTitle')}</h3><span>v{appVersion}</span></div>
      <Button id="btnSettingsStar" icon={<GithubOutlined />} title={t('support.title')} onClick={openGithub}>{t('support.btn')}</Button>
      {starError && <Alert showIcon type="error" title={starError} />}
      <details className="connection-details"><summary>{t('desktop.connect.details')}</summary>
        <Descriptions size="small" column={1} items={[
          { key: 'camera', label: t('settings.supportCamera'), children: t('settings.supportCameraVal') },
          { key: 'mode', label: t('settings.runMode'), children: env?.mock ? t('settings.runModeMock') : t('settings.runModeLocal') },
          { key: 'platform', label: t('settings.platform'), children: env?.platform === 'darwin' ? 'macOS · IOKit' : env?.platform === 'win32' ? 'Windows · WinUSB' : (env?.platform || '—') },
          { key: 'theme', label: t('settings.theme'), children: t('settings.themeVal') },
          { key: 'data', label: t('settings.dataDir'), children: <Typography.Text className="break-text">{env?.userData || '…'}</Typography.Text> },
          { key: 'updates', label: t('settings.otaTitle'), children: t('settings.otaTag') },
        ]} />
      </details>
    </section>
  </div>;
}
