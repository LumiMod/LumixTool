import { useI18n } from '../../i18n';
import { Glyph } from '../../tools/lut/LutMenuPreview';
import './camera-menu.css';

const blue = '#7096ff';
const yellow = '#ffdf2e';
const dark = '#18191e';
const categories = ['camera', 'movie', 'custom', 'wrench', 'user', 'play'];
const wrenchSections = ['frame', 'monitorPhoto', 'wireless', 'custom', 'wrench'];

export const flashMenuPages = [
  { title: 'lumWiz.art.flashPage1Title', caption: 'lumWiz.art.flashPage1Cap' },
  { title: 'lumWiz.art.flashPage2Title', caption: 'lumWiz.art.flashPage2Cap' },
];

export const luminolMenuPages = [
  { title: 'lumWiz.art.manualPage1Title', caption: 'lumWiz.art.manualPage1Cap' },
  { title: 'lumWiz.art.manualPage2Title', caption: 'lumWiz.art.manualPage2Cap' },
];

function Rail({ icons, active, x, y, spacing }) {
  return icons.map((name, i) => (
    <svg key={name} x={x} y={y + spacing * i} width="36" height="36" color={i === active ? blue : '#ebebee'}>
      <Glyph name={name} />
    </svg>
  ));
}

function LcdRow({ x, y, width, height, selected, label, value, muted }) {
  return <g transform={`translate(${x} ${y})`} fill={selected ? dark : muted ? '#9a9aa6' : '#f4f4f5'}>
    {selected && <rect className="sd-usb-selection" width={width} height={height} fill={yellow} />}
    <text x="16" y={height / 2} dy=".35em" fontSize="29" fontWeight={selected ? '700' : '500'}>{label}</text>
    {value && <text x={width - 18} y={height / 2} dy=".35em" textAnchor="end" fontSize="25">{value}</text>}
  </g>;
}

/**
 * Step 6: Authentic 800x480 Panasonic LUMIX S5 LCD menu screens for Firmware Update.
 * Page 0: Setup (Wrench) -> Others -> Version Disp.
 * Page 1: Version Disp. -> Body Ver. 2.9 -> Firmware Update (Ver. 3.0)
 */
export function FlashMenuScreen({ index }) {
  const { t } = useI18n();
  const othersRows = [
    [t('lumWiz.art.rowFormat')],
    [t('lumWiz.art.rowPixel')],
    [t('lumWiz.art.rowSensor')],
    [t('lumWiz.art.rowVersion')],
    [t('lumWiz.art.rowOnlineManual')],
    [t('lumWiz.art.rowReset')],
  ];
  return <svg className="sd-guide__screen" viewBox="0 0 800 480" aria-hidden="true"
    fill="#f4f4f5" fontFamily="system-ui, 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif">
    <rect width="800" height="480" fill={dark} />
    {index === 0 ? <>
      <path d="M79 16v256H7v56h72v134 M155 462V60h629" fill="none" stroke={blue} strokeWidth="3" />
      <Rail icons={categories} active={3} x={30} y={94} spacing={63} />
      <Rail icons={wrenchSections} active={4} x={99} y={68} spacing={61} />
      <text x="158" y="44" fontSize="30" fontWeight="600">{t('lumWiz.art.othersHead')}</text>
      {othersRows.map(([label], i) => (
        <LcdRow key={label} label={label} x={161} y={68 + i * 58} width={620} height={54} selected={i === 3} />
      ))}
    </> : <>
      <text x="34" y="54" fontSize="34" fontWeight="700" fill={blue}>{t('lumWiz.art.rowVersion')}</text>
      <rect x="34" y="80" width="732" height="196" rx="8" fill="#22232c" stroke="#404252" strokeWidth="2" />
      <text x="64" y="138" fontSize="30" fill="#b4b5c2">{t('lumWiz.art.bodyFw')}</text>
      <text x="730" y="138" fontSize="34" fontWeight="700" textAnchor="end" fill="#ffffff">Ver. 2.9</text>
      <line x1="64" y1="168" x2="736" y2="168" stroke="#343644" strokeWidth="2" />
      <text x="64" y="220" fontSize="28" fill="#b4b5c2">{t('lumWiz.art.sdPkgDetected')}</text>
      <text x="730" y="220" fontSize="30" fontWeight="700" textAnchor="end" fill="#5ce08a">S5___V30.BIN (Ver. 3.0)</text>
      <g transform="translate(210 318)">
        <rect className="sd-usb-selection" width="380" height="72" rx="10" fill={yellow} />
        <text x="190" y="47" textAnchor="middle" fontSize="32" fontWeight="700" fill={dark}>
          {t('lumWiz.art.fwUpdateBtn')}
        </text>
      </g>
      <text x="400" y="438" textAnchor="middle" fontSize="22" fill="#9a9aa6">
        {t('lumWiz.art.pressMenuSet')}
      </text>
    </>}
  </svg>;
}

/**
 * Step 7: Authentic 800x480 Panasonic LUMIX S5 LCD screens showing how to open & use Luminol.
 * Page 0: Setup (Wrench) -> Others -> Luminol (replaces Online Manual)
 * Page 1: Luminol In-Camera Control Panel preview
 */
export function LuminolMenuScreen({ index }) {
  const { t } = useI18n();
  const othersRows = [
    [t('lumWiz.art.rowFormat')],
    [t('lumWiz.art.rowPixel')],
    [t('lumWiz.art.rowSensor')],
    [t('lumWiz.art.rowVersion')],
    ['Luminol'],
    [t('lumWiz.art.rowReset')],
  ];
  const panelRows = [
    ['LUT 3D (lut17)', 'ON'],
    ['Video Unlock (v_patch)', '6K / 400M'],
    ['Waveform (wfm)', 'OFF'],
    ['Cinema HUD (cinhud)', 'TOP'],
    ['System Info', 'Ver. 2.0'],
  ];
  return <svg className="sd-guide__screen" viewBox="0 0 800 480" aria-hidden="true"
    fill="#f4f4f5" fontFamily="system-ui, 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif">
    <rect width="800" height="480" fill={dark} />
    {index === 0 ? <>
      <path d="M79 16v256H7v56h72v134 M155 462V60h629" fill="none" stroke={blue} strokeWidth="3" />
      <Rail icons={categories} active={3} x={30} y={94} spacing={63} />
      <Rail icons={wrenchSections} active={4} x={99} y={68} spacing={61} />
      <text x="158" y="44" fontSize="30" fontWeight="600">{t('lumWiz.art.othersHead')}</text>
      {othersRows.map(([label], i) => (
        <LcdRow key={label} label={label} x={161} y={68 + i * 58} width={620} height={54} selected={i === 4} />
      ))}
    </> : <>
      <rect x="0" y="0" width="800" height="68" fill="#232532" />
      <text x="30" y="45" fontSize="32" fontWeight="700" fill={yellow}>Luminol</text>
      <text x="770" y="43" fontSize="22" textAnchor="end" fill="#a8aab8">DC-S5 · SD Hot-Plug</text>
      {panelRows.map(([label, val], i) => (
        <LcdRow key={label} label={label} value={val} x={24} y={84 + i * 64} width={752} height={58} selected={i === 0} />
      ))}
      <text x="400" y="448" textAnchor="middle" fontSize="22" fill="#9a9aa6">
        {t('lumWiz.art.luminolControlHint')}
      </text>
    </>}
  </svg>;
}
