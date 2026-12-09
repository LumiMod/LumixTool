import { BgColorsOutlined, DatabaseOutlined, SafetyCertificateOutlined, SoundOutlined, VideoCameraOutlined } from '@ant-design/icons';
import OpenGate from './OpenGate';
import LutDirect from './lut/LutDirect';
import Sounds from './sounds/Sounds';
import Memory from './memory/Memory';
import FirmwareUpdate from './firmware/FirmwareUpdate';

export const tools = [
  {
    id: 'lut-direct',
    title: '实时 LUT 直出',
    icon: <BgColorsOutlined />,
    description: '拍摄时将选定的 LUT 应用到 JPEG 照片。',
    scope: 'DC-S5 · 固件 2.9',
    offline: true,
    component: LutDirect,
  },
  {
    id: 'focus-sound',
    title: '音效替换',
    icon: <SoundOutlined />,
    description: '管理 28 项相机音效，逐项替换或批量定位触发动作。',
    scope: 'DC-S5 专属',
    component: Sounds,
  },
  {
    id: 'memory',
    title: '内存诊断与备份',
    icon: <DatabaseOutlined />,
    description: '只读备份设备校准区 EEPROM、导出任意 RAM 内存 Dump，或扫描音效暂存区。',
    scope: '只读 · DC-S5',
    component: Memory,
  },
  {
    id: 'open-gate',
    title: '片门全开',
    icon: <VideoCameraOutlined />,
    description: '解锁 6K/5.9K（置顶保留原厂）、实时 HDMI、不限时录制与 Cinema Mode，支持纯 RAM 或可选 Flash 持久化。',
    scope: 'RAM / 可选 Flash · DC-S5',
    component: OpenGate,
  },
  {
    id: 'firmware-update',
    title: '一键安装 Luminol',
    icon: <SafetyCertificateOutlined />,
    description: '内置最新 Luminol Release，7 步引导完成检测、选固件、选插件、拷贝校验、解锁刷机与使用说明。',
    scope: '一键安装 · DC-S5 2.9',
    offline: true,
    component: FirmwareUpdate,
  },
];
