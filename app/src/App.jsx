import { Alert, Badge, Button, Checkbox, ConfigProvider, Dropdown, Flex, Layout, Menu, Select, Space, Typography, theme } from 'antd';
import { CameraOutlined, CheckOutlined, CloudDownloadOutlined, DownOutlined, ExperimentOutlined, ReloadOutlined, SettingOutlined, UndoOutlined, UsbOutlined } from '@ant-design/icons';
import { useEffect, useMemo, useRef, useState } from 'react';
import './styles.css';
import './components/ConnectionGuide.css';
import './components/CameraButtonGuide.css';
import { useDevice } from './hooks/useDevice';
import { tools } from './tools';
import ConnectionGuide from './components/ConnectionGuide';
import Settings from './components/Settings';
import LanguagePicker from './components/LanguagePicker';
import FactoryRestoreWizard from './tools/restore/FactoryRestoreWizard';
import SdExtensionWizard from './tools/sdext/SdExtensionWizard';
import officialRestore from './official-restore.json';
import { I18nProvider, useI18n } from './i18n';
import { CameraModelProvider, useCameraModel } from './cameraModels';

const { Header, Sider, Content } = Layout;
const { Text, Title } = Typography;

const desktopTheme = {
  token: {
    borderRadius: 8,
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", sans-serif',
  },
  components: {
    Card: { headerHeight: 50, headerFontSize: 16, bodyPadding: 20 },
    Table: { cellPaddingBlockSM: 8 },
  },
};

export default function App({ initialLang = null, initialModel = null } = {}) {
  return <I18nProvider initialLang={initialLang}>
    <CameraModelProvider initialModelId={initialModel}>
      <ConfigProvider theme={desktopTheme}>
        <DesktopApp />
        <LanguagePicker />
      </ConfigProvider>
    </CameraModelProvider>
  </I18nProvider>;
}

const TOOL_I18N = {
  'lut-direct': { title: 'nav.lut', desc: 'nav.lutDesc' },
  'focus-sound': { title: 'nav.sounds', desc: 'nav.soundsDesc' },
  memory: { title: 'nav.memory', desc: 'nav.memoryDesc' },
  'open-gate': { title: 'nav.openGate', desc: 'nav.openGateDesc' },
  'firmware-update': { title: 'nav.firmwareUpdate', desc: 'nav.firmwareUpdateDesc' },
};

function DesktopApp() {
  const { t } = useI18n();
  const { modelId, model: cameraModel, models, setModelId } = useCameraModel();
  const device = useDevice(typeof window !== 'undefined' ? window.api : null);
  const [page, setPage] = useState('connection');
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [sdWizardMode, setSdWizardMode] = useState(null);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const availableTools = useMemo(
    () => tools.filter(tool => cameraModel.desktopTools.includes(tool.id)),
    [cameraModel],
  );
  const workspace = useRef(null);
  useEffect(() => { workspace.current?.scrollTo(0, 0); }, [page]);
  const { token } = theme.useToken();
  const { env, ready, locked, checking, busy, device: camera } = device;
  useEffect(() => {
    if (page !== 'connection' && page !== 'settings' && !availableTools.some(tool => tool.id === page)) {
      setPage('connection');
    }
  }, [page, availableTools]);
  const missing = camera.pythonMissing || (env && !env.python);
  const label = busy ? busy.label : checking || !env ? t('status.checking') : missing ? t('status.needPython') : camera.error ? t('status.error') : ready ? t('status.connected') : t('status.disconnected');
  const statusColor = camera.error && !missing ? token.colorError : ready ? token.colorSuccess : busy || checking ? token.colorInfo : token.colorTextQuaternary;
  const selectedTool = availableTools.find(tool => tool.id === page);
  const toolMeta = selectedTool && TOOL_I18N[selectedTool.id];
  const sdCardIcon = <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
    <path d="M6 3h9l4 4v14H5V4zM8 4v5m3-5v5m3-5v5" />
  </svg>;
  const menuItems = [
    { key: 'connection', id: 'navConnection', icon: <UsbOutlined />, label: t('nav.connection') },
    {
      type: 'group',
      label: t('nav.primary'),
      children: [
        { key: 'luminol-flash', id: 'navLuminol', icon: <CloudDownloadOutlined />, label: t('nav.luminolFlash') },
        { key: 'sd-ext', id: 'navSdExt', icon: sdCardIcon, label: t('nav.sdExt') },
      ],
    },
    {
      type: 'group',
      label: t('nav.experience'),
      children: availableTools.map(tool => ({ key: tool.id, icon: tool.icon, label: TOOL_I18N[tool.id] ? t(TOOL_I18N[tool.id].title) : tool.title, 'data-tool': tool.id })),
    },
    ...(modelId === officialRestore.modelId ? [{ key: 'restore', id: 'navRestore', icon: <UndoOutlined />, label: t('wiz.restore.title') }] : []),
    { type: 'divider' },
    { key: 'settings', id: 'navSettings', icon: <SettingOutlined />, label: t('nav.settings') },
  ];

  return <Layout className="app-shell">
    <Sider width={200} className="desktop-rail">
      <div className="sidebar-content">
        <div className="desktop-brand"><span className="brand-icon" aria-hidden="true"><CameraOutlined /></span><span>Lumix<span className="brand-light">Tool</span></span></div>
        <nav aria-label={t('nav.tools')}><Menu mode="inline" className="rail-menu" inlineIndent={14}
          selectedKeys={[restoreOpen ? 'restore' : sdWizardMode === 'luminol' ? 'luminol-flash' : sdWizardMode === 'sdext' ? 'sd-ext' : page]} items={menuItems}
          onClick={({ key }) => {
            if (key === 'restore') setRestoreOpen(true);
            else if (key === 'luminol-flash') setSdWizardMode('luminol');
            else if (key === 'sd-ext') setSdWizardMode('sdext');
            else setPage(key);
          }} /></nav>
      </div>
    </Sider>
    <Layout className="desktop-main">
      <Header className="device-header">
        <Dropdown
          trigger={['click']}
          placement="bottomLeft"
          disabled={!!busy}
          open={modelMenuOpen}
          onOpenChange={setModelMenuOpen}
          popupRender={() => (
            <div id="cameraModelMenu" className="model-dropdown" role="menu" aria-label={t('model.switchAria')}>
              <div className="model-dropdown__head">{t('model.sheetTitle')}</div>
              {models.map(item => {
                const selected = item.id === modelId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    data-camera-model={item.id}
                    className={'model-dropdown__item' + (selected ? ' is-active' : '')}
                    onClick={() => {
                      setModelId(item.id);
                      setModelMenuOpen(false);
                    }}
                  >
                    <img className="model-dropdown__thumb" src={item.frontImage} alt="" aria-hidden="true" />
                    <span className="model-dropdown__copy">
                      <span className="model-dropdown__top">
                        <strong>{item.displayName}</strong>
                        <span className="model-dropdown__fw">{t('model.fwBadge', { fw: item.firmware })}</span>
                      </span>
                      <span className="model-dropdown__desc">{t(item.descKey)}</span>
                    </span>
                    {selected && <CheckOutlined className="model-dropdown__check" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          )}
        >
          <button
            type="button"
            id="cameraModelSwitcher"
            className={'device-identity device-identity--btn' + (modelMenuOpen ? ' is-open' : '')}
            aria-label={t('model.switchAria')}
            aria-haspopup="menu"
            aria-expanded={modelMenuOpen}
            disabled={!!busy}
          >
            <span className="device-thumbnail" aria-hidden="true" style={{ backgroundImage: `url(${cameraModel.frontImage})` }} />
            <span className="device-identity__text">
              <span className="device-identity__title">
                <Text strong id="deviceModel">{camera.model ? `LUMIX ${camera.model}` : cameraModel.displayName}</Text>
                <DownOutlined className="device-identity__caret" aria-hidden="true" />
              </span>
              {ready && camera.body_version && <Text id="deviceDetail" type="secondary">{t('model.fwBadge', { fw: camera.body_version })}</Text>}
            </span>
          </button>
        </Dropdown>
        <Space><span id="connectionState" className="connection-state" role="status">
          <Badge color={statusColor} text={<span id="connectionLabel">{label}</span>} /></span>
          <Button id="refreshDevice" aria-label={t('status.refresh')} title={t('status.refresh')} icon={<ReloadOutlined />} loading={checking} disabled={locked} onClick={device.refreshDevice} />
        </Space>
      </Header>
      <Content className="workspace" ref={workspace}>
        <div className="page-content">
          {env?.mock && <MockToolbar device={device} />}
          {device.error && <Alert type="error" showIcon title={device.error} className="page-notice" />}
          {selectedTool && <>
            <div className="page-heading"><div><Title level={2}>{toolMeta ? t(toolMeta.title) : selectedTool.title}</Title><Text type="secondary">{toolMeta ? t(toolMeta.desc) : selectedTool.description}</Text></div>
            </div>
          </>}
          {availableTools.map(({ id, component: Tool }) => <section key={id} hidden={page !== id} data-tool-view={id}><Tool device={device} active={page === id} navigate={setPage} /></section>)}
          <section hidden={page !== 'connection'}><ConnectionGuide device={device} navigate={setPage} active={page === 'connection'} /></section>
          <section hidden={page !== 'settings'}><Settings device={device} /></section>
        </div>
      </Content>
      {busy && <div className="operation-strip" role="status">{t('status.keepUsb', { label: busy.label })}</div>}
    </Layout>
    {sdWizardMode && <SdExtensionWizard
      key={sdWizardMode}
      device={camera}
      checking={checking}
      busy={!!busy}
      prepareOnly={sdWizardMode === 'luminol'}
      initialStep={sdWizardMode === 'luminol' ? 4 : 1}
      onClose={() => setSdWizardMode(null)}
      onOpenConnect={() => { setSdWizardMode(null); setPage('connection'); }}
      onRefresh={() => device.refreshDevice()}
      onSetRam={enable => window.api?.setLuminolRam?.(enable)}
      onStage={({ action }) => window.api?.stageFlashUnlock?.({ action, cinema: false, profile: 'luminol' })}
      onVerify={({ action }) => window.api?.verifyFlashUnlock?.({ action, cinema: false, profile: 'luminol' })}
      onCancel={() => window.api?.cancelFlashUnlock?.()}
      onCopySd={(files, cardMethod) => window.api?.copySdPackage?.({ files, cardMethod })}
      onVerifySd={(files, cardMethod) => window.api?.verifySdPackage?.({ files, cardMethod })}
      onListReleases={opts => window.api?.listLuminolReleases?.(opts)}
      onFetchRelease={opts => window.api?.fetchLuminolRelease?.(opts)}
    />}
    {restoreOpen && <FactoryRestoreWizard modelId={modelId} onClose={() => setRestoreOpen(false)}
      onGetOfficialRestore={opts => window.api.getOfficialRestore(opts)}
      onFetchOfficialRestore={opts => window.api.fetchOfficialRestore(opts)}
      onSaveOfficialRestore={opts => window.api.saveOfficialRestore(opts)} />}
  </Layout>;
}

function MockToolbar({ device }) {
  const { env, locked } = device;
  return <Flex className="mock-toolbar" align="center" justify="space-between" gap="middle" wrap>
    <Space><ExperimentOutlined /><Text strong>模拟模式</Text><Text type="secondary">所有操作均在本地模拟</Text></Space>
    <Space wrap><label htmlFor="mockScenario">设备状态</label><Select id="mockScenario" value={env.mockState.scenario} disabled={locked} style={{ width: 170 }}
      onChange={scenario => device.configureMock({ scenario })} options={[
        { value: 'connected', label: '已连接' }, { value: 'disconnected', label: '未连接' },
        { value: 'error', label: '连接异常' }, { value: 'python-missing', label: 'Python 缺失' },
        { value: 'region-not-free', label: '缓存过期（首个区域被占用）' },
        { value: 'unverified', label: '未验证固件（0x0280）' },
      ]} /><label htmlFor="mockDriver">驱动状态</label><Select id="mockDriver" value={env.mockState.driverScenario} disabled={locked} style={{ width: 170 }}
      onChange={driverScenario => device.configureMock({ driverScenario })} options={[
        { value: 'ok', label: '驱动正常' }, { value: 'absent', label: '无服务模式设备' }, { value: 'normal', label: '普通模式 2382' },
        { value: 'missing', label: '未安装驱动' }, { value: 'wrong-driver', label: '错误驱动 libusbK' },
        { value: 'missing-guid', label: '接口 GUID 缺失' }, { value: 'unknown-guid', label: '接口 GUID 未知' },
      ]} /><label htmlFor="mockDriverResult">驱动操作结果</label><Select id="mockDriverResult" value={env.mockState.driverResult} disabled={locked} style={{ width: 150 }}
      onChange={driverResult => device.configureMock({ driverResult })} options={[
        { value: 'success', label: '安装 / 卸载成功' }, { value: 'failure', label: '安装 / 卸载失败' }, { value: 'cancelled', label: '取消 UAC 授权' },
      ]} /><Checkbox id="mockFail" checked={env.mockState.failNext} disabled={locked} onChange={event => device.configureMock({ failNext: event.target.checked })}>下次相机操作失败</Checkbox></Space>
  </Flex>;
}
