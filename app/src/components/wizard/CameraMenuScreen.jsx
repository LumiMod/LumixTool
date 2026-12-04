import { Glyph } from '../../tools/lut/LutMenuPreview';

const red = '#ff3745';
const yellow = '#ffe52d';
const ink = '#191a22';
const categories = ['camera', 'movie', 'custom', 'wrench', 'user', 'play'];
const sections = ['image', 'image', 'film', 'film', 'focus', 'mic', 'more'];
const rows = [
  ['视频图像区域', 'FULL'], ['录制质量'], ['慢速和快速设置'], ['切换NTSC/PAL', 'NTSC'],
  ['录制文件格式', 'MP4'], ['时间码'], ['亮度级别', '0-255'], ['变形 (4:3)', 'OFF'],
];
const qualities = [
  ['4K', '10bit', '100M', '60p'], ['4K', '8bit', '100M', '30p'], ['4K', '10bit', '72M', '30p'],
  ['4K', '8bit', '100M', '24p'], ['4K', '10bit', '72M', '24p'], ['FHD', '8bit', '28M', '60p'],
];
const details = ['MP4,Full-frame', '3840x2160(16:9),29.97p', '图像感应器输出 29.97p', '420/8bit/LongGOP', '100Mbps', 'AAC', '可用慢速和快速'];

const sectionIcons = {
  film: <g fill="none" stroke="currentColor" strokeWidth="1.6">
    <path d="M2 3h20v18H2z M5 3v18m14-18v18M5 6h14M5 18h14" />
    <path d="M2 5h3m-3 4h3m-3 4h3m-3 4h3m14-12h3m-3 4h3m-3 4h3m-3 4h3" />
  </g>,
  focus: <><path d="M1 9V4h5m12 0h5v5m0 6v5h-5m-12 0H1v-5" fill="none" stroke="currentColor" strokeWidth="1.6" />
    <text x="12" y="14" fill="currentColor" fontSize="6.6" textAnchor="middle">FOCUS</text></>,
  mic: <g fill="currentColor"><rect x="8" y="2" width="8" height="14" rx="4" />
    <path d="M5 10v2a7 7 0 0 0 14 0v-2m-7 9v3m-4 0h8" fill="none" stroke="currentColor" strokeWidth="2" /></g>,
  more: <g fill="currentColor"><rect x="2" y="4" width="20" height="11" rx="1" />
    {[5, 12, 19].map(x => <circle key={x} cx={x} cy="20" r="2.5" />)}</g>,
};

function RailIcon({ name, x, y, active }) {
  return <svg x={x} y={y} width="40" height="40" viewBox="0 0 24 24" color={active ? red : '#f3f3f6'}>
    {sectionIcons[name] || <Glyph name={name} />}
  </svg>;
}

function QualityBadge({ x, y, values, selected = false }) {
  return <g transform={`translate(${x} ${y})`} fill={selected ? ink : '#fff'}>
    <path d="M0 0h92v40H0z M0 20h92 M46 0v40" stroke={selected ? ink : '#fff'} strokeWidth="1.6" fill="none" />
    {values.map((value, i) => <text key={i} x={i % 2 === 0 ? 23 : 69} y={i < 2 ? 16 : 36}
      textAnchor="middle" fontSize="17" fontWeight="600">{value}</text>)}
  </g>;
}

function FormatMenu() {
  return <>
    <path d="M87 6v130H9v66h78v270 M169 472V53h618" stroke={red} strokeWidth="3" fill="none" />
    {categories.map((name, i) => <RailIcon key={name} name={name} x={37} y={89 + 58 * i} active={i === 1} />)}
    {sections.map((name, i) => <RailIcon key={i} name={name} x={109} y={55 + 55 * i} active={i === 2} />)}
    <text x="170" y="43" fontSize="30" fontWeight="600">图像格式 1</text>
    {rows.map(([label, value], i) => {
      const top = 62 + i * 51;
      const active = i === 1;
      const muted = [2, 5, 6, 7].includes(i);
      return <g key={label} fill={active ? ink : muted ? '#acacb7' : '#f7f7f8'}>
        <rect x="175" y={top} width="612" height="51" fill={active ? yellow : i % 2 === 0 ? '#292a34' : '#20212b'} />
        <text x="191" y={top + 36} fontSize="32">{label}</text>
        {active ? <QualityBadge x={684} y={top + 5} values={qualities[1]} selected />
          : value && <text x="773" y={top + 36} textAnchor="end" fontSize="30">{value}</text>}
      </g>;
    })}
  </>;
}

function QualityMenu() {
  return <>
    <text x="21" y="46" fill={red} fontSize="36" fontWeight="700">录制质量</text>
    <text x="774" y="46" textAnchor="end" fontSize="33">1/2</text>
    <rect x="18" y="63" width="509" height="345" fill="#1d1e27" stroke="#cecdd6" strokeWidth="2" />
    {details.map((line, i) => <text key={line} x="34" y={102 + i * 43} fontSize="31" fontWeight="600">{line}</text>)}
    {qualities.map((values, i) => <g key={values.join('-')}>
      {i === 1 && <rect x="531" y="120" width="194" height="55" fill={yellow} />}
      <QualityBadge x={581} y={69 + i * 58} values={values} selected={i === 1} />
    </g>)}
    <rect x="753" y="66" width="18" height="382" rx="9" fill="#272832" stroke="#d4d3dc" strokeWidth="2" />
    <rect x="758" y="72" width="8" height="187" rx="4" fill="#e6e6eb" />
    <g transform="translate(23 420)" fill="none" stroke="#e8e8ed">
      <rect width="61" height="44" rx="7" strokeWidth="2" />
      <path d="M17 17h20q10 0 10 7t-10 7H21m4-21-9 7 9 7" strokeWidth="4" strokeLinejoin="round" />
    </g>
  </>;
}

export default function CameraMenuScreen({ quality }) {
  return <svg className="sd-guide__screen" viewBox="0 0 800 480" aria-hidden="true" fill="#f7f7fa"
    fontFamily="'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif">
    <rect width="800" height="480" fill={ink} />
    {quality ? <QualityMenu /> : <FormatMenu />}
  </svg>;
}
