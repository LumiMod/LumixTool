import { AimOutlined, BgColorsOutlined, DatabaseOutlined, SafetyCertificateOutlined, SoundOutlined, VideoCameraOutlined } from '@ant-design/icons';
import OpenGate from './OpenGate';
import LutDirect from './lut/LutDirect';
import Sounds from './sounds/Sounds';
import Memory from './memory/Memory';
import FirmwareUpdate from './firmware/FirmwareUpdate';
import AfBoost from './af-boost/AfBoost';

export const tools = [
  {
    id: 'af-boost',
    title: '对焦识别增强',
    icon: <AimOutlined />,
    description: '通过 Luminol 流式读取接口从 SD 卡免刷机加载增强对焦模型，并叠加 DFD 稳框防拉风箱。',
    scope: 'SD 流式插件 · DC-S5 2.9',
    offline: true,
    component: AfBoost,
  },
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
    title: '固件安全更新',
    icon: <SafetyCertificateOutlined />,
    description: 'Safe Update 校验固件 .bin 防变砖安全红线，并一键解锁机身固件刷新。',
    scope: '校验 + RAM · DC-S5 2.9',
    offline: true,
    component: FirmwareUpdate,
  },
];
