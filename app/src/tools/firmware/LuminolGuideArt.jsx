import { useI18n } from '../../i18n';

/**
 * Step 1 & Step 5: Illustrated DC-S5 hardware guide for entering USB Service Mode
 * (Single dial + AF-ON + PLAY + Power ON + USB-C), using app palette tokens only.
 */
export function ArtServiceMode({ connected = false }) {
  const { t } = useI18n();
  return <svg className="wiz-art" viewBox="0 0 360 198" role="img" aria-label={t('lumWiz.art.serviceModeAria')}>
    <defs>
      <linearGradient id="sm-bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="var(--ui-surface)" />
        <stop offset="1" stopColor="var(--ui-fill)" />
      </linearGradient>
    </defs>
    <rect width="360" height="198" rx="18" fill="url(#sm-bg)" />
    <g transform="translate(56 20)">
      <rect x="18" y="0" width="38" height="12" rx="4" fill="var(--ui-gray-800)" stroke="var(--ui-accent)" strokeWidth="1.8" />
      <rect x="92" y="0" width="56" height="18" rx="6" fill="var(--ui-gray-900)" stroke="var(--ui-gray-700)" strokeWidth="1.5" />
      <rect x="8" y="12" width="232" height="142" rx="18" fill="var(--ui-gray-800)" stroke="var(--ui-gray-950)" strokeWidth="2" />
      <rect x="22" y="28" width="136" height="104" rx="7" fill="var(--ui-gray-950)" stroke="var(--ui-gray-700)" strokeWidth="1.8" />
      <text x="90" y="72" textAnchor="middle" fontSize="11" fontWeight="700" fill={connected ? 'var(--ui-white)' : 'var(--ui-accent)'}>
        {connected ? 'SERVICE MODE' : 'AF-ON + ▶ + ON'}
      </text>
      <text x="90" y="92" textAnchor="middle" fontSize="8.5" fill="var(--ui-gray-400)">
        {connected ? 'USB 04DA:2370 OK' : 'USB-C → PC / OTG'}
      </text>
      <circle cx="176" cy="40" r="12" fill="var(--ui-accent)" opacity="0.25" />
      <circle cx="176" cy="40" r="8.5" fill="var(--ui-accent)" stroke="var(--ui-white)" strokeWidth="1.4" />
      <text x="176" y="42.5" textAnchor="middle" fontSize="5.2" fontWeight="800" fill="var(--ui-white)">AF-ON</text>
      <rect x="196" y="10" width="24" height="10" rx="4" fill="var(--ui-accent)" stroke="var(--ui-white)" strokeWidth="1.2" />
      <circle cx="196" cy="96" r="24" fill="var(--ui-gray-900)" stroke="var(--ui-gray-600)" strokeWidth="1.5" />
      <circle cx="196" cy="96" r="11" fill="var(--ui-gray-950)" stroke="var(--ui-gray-500)" strokeWidth="1.2" />
      <circle cx="176" cy="134" r="12" fill="var(--ui-accent)" opacity="0.25" />
      <rect x="167" y="127" width="18" height="14" rx="4" fill="var(--ui-accent)" stroke="var(--ui-white)" strokeWidth="1.4" />
      <text x="176" y="137" textAnchor="middle" fontSize="7.5" fontWeight="800" fill="var(--ui-white)">▶</text>
    </g>
    <g transform="translate(10 168)">
      <rect width="108" height="22" rx="11" fill="var(--ui-surface)" stroke="var(--ui-line)" />
      <text x="54" y="14.5" textAnchor="middle" fontSize="9.2" fontWeight="700" fill="var(--ui-text)">{t('lumWiz.art.pillSingle')}</text>
    </g>
    <g transform="translate(124 168)">
      <rect width="116" height="22" rx="11" fill="var(--ui-surface)" stroke="var(--ui-accent)" />
      <text x="58" y="14.5" textAnchor="middle" fontSize="9.2" fontWeight="700" fill="var(--ui-accent)">{t('lumWiz.art.pillHold')}</text>
    </g>
    <g transform="translate(246 168)">
      <rect width="104" height="22" rx="11" fill="var(--ui-surface)" stroke="var(--ui-line)" />
      <text x="52" y="14.5" textAnchor="middle" fontSize="9.2" fontWeight="700" fill="var(--ui-text)">{t('lumWiz.art.pillUsb')}</text>
    </g>
  </svg>;
}

/**
 * Step 2: Visual comparison diagram of Non-Network Base vs Network Enhanced architecture.
 */
export function ArtFirmwareCompare({ selected = 'base' }) {
  const { t } = useI18n();
  const isNet = selected === 'net';
  return <svg className="wiz-art" viewBox="0 0 360 118" role="img" aria-label={t('lumWiz.s2.title')}>
    <rect width="360" height="118" rx="16" fill="var(--ui-surface)" />
    <g transform="translate(12 12)">
      <rect width="162" height="94" rx="12" fill={isNet ? 'var(--ui-bg)' : 'var(--ui-selected)'}
        stroke={isNet ? 'var(--ui-line)' : 'var(--ui-accent)'} strokeWidth={isNet ? '1.2' : '2'} />
      <text x="12" y="23" fontSize="11" fontWeight="750" fill="var(--ui-text)">DEVKIT_BASE</text>
      <rect x="12" y="34" width="138" height="22" rx="6" fill="var(--ui-fill)" />
      <text x="81" y="48.5" textAnchor="middle" fontSize="9.5" fontWeight="650" fill="var(--ui-text)">47/48 Stock + Stage-1</text>
      <rect x="12" y="62" width="138" height="22" rx="6" fill="var(--ui-surface)" stroke="var(--ui-line)" />
      <text x="81" y="76.5" textAnchor="middle" fontSize="9" fill="var(--ui-muted)">LUT · 6K · WFM · HUD · SFX</text>
    </g>
    <g transform="translate(186 12)">
      <rect width="162" height="94" rx="12" fill={isNet ? 'var(--ui-selected)' : 'var(--ui-bg)'}
        stroke={isNet ? 'var(--ui-accent)' : 'var(--ui-line)'} strokeWidth={isNet ? '2' : '1.2'} />
      <text x="12" y="23" fontSize="11" fontWeight="750" fill="var(--ui-text)">DEVKIT_NET</text>
      <rect x="12" y="34" width="138" height="22" rx="6" fill="var(--ui-fill)" />
      <text x="81" y="48.5" textAnchor="middle" fontSize="9.5" fontWeight="650" fill="var(--ui-text)">Base + CPU3 s5netd</text>
      <rect x="12" y="62" width="138" height="22" rx="6" fill="var(--ui-surface)" stroke={isNet ? 'var(--ui-accent)' : 'var(--ui-line)'} />
      <text x="81" y="76.5" textAnchor="middle" fontSize="9" fontWeight="650" fill={isNet ? 'var(--ui-accent)' : 'var(--ui-muted)'}>+ LUMIX Lab · 5GHz Wi-Fi</text>
    </g>
  </svg>;
}

/**
 * Step 3 (Reader mode) & Step 4: Visual SD card layout diagram.
 */
export function ArtSdCardLayout({ skipFirmware = false, pluginCount = 2 }) {
  const { t } = useI18n();
  return <svg className="wiz-art" viewBox="0 0 360 142" role="img" aria-label={t('lumWiz.art.sdLayoutAria')}>
    <rect width="360" height="142" rx="16" fill="var(--ui-surface)" />
    <g transform="translate(22 18)">
      <path d="M12 0 H74 L86 14 V104 Q86 110 80 110 H6 Q0 110 0 104 V12 Q0 0 12 0 Z"
        fill="var(--ui-gray-800)" stroke="var(--ui-accent)" strokeWidth="2" />
      <rect x="10" y="34" width="66" height="62" rx="5" fill="var(--ui-gray-950)" />
      <text x="43" y="56" textAnchor="middle" fontSize="10" fontWeight="800" fill="var(--ui-white)">SD SLOT 1</text>
      <text x="43" y="72" textAnchor="middle" fontSize="8" fill="var(--ui-gray-400)">FAT32 / exFAT</text>
      <text x="43" y="88" textAnchor="middle" fontSize="8" fontWeight="700" fill="var(--ui-accent)">8.3 CLEAN</text>
    </g>
    <path d="M120 73 H146 M140 67 L147 73 L140 79" fill="none" stroke="var(--ui-accent)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    <g transform="translate(158 14)">
      <rect width="182" height="114" rx="12" fill="var(--ui-bg)" stroke="var(--ui-line)" strokeWidth="1.5" />
      <text x="14" y="24" fontSize="10.5" fontWeight="700" fill="var(--ui-muted)">{t('lumWiz.art.sdRootLabel')}</text>
      {!skipFirmware && <g transform="translate(14 34)">
        <rect width="154" height="22" rx="6" fill="var(--ui-selected)" />
        <text x="8" y="14.5" fontSize="10" fontWeight="700" fill="var(--ui-text)">S5___V30.BIN (~90 MB)</text>
      </g>}
      <g transform={`translate(14 ${skipFirmware ? 36 : 62})`}>
        <rect width="154" height="20" rx="6" fill="var(--ui-fill)" />
        <text x="8" y="13.5" fontSize="10" fontWeight="600" fill="var(--ui-text)">S5_DK.BIN (Core)</text>
      </g>
      <g transform={`translate(14 ${skipFirmware ? 62 : 86})`}>
        <rect width="154" height="20" rx="6" fill="var(--ui-fill)" />
        <text x="8" y="13.5" fontSize="10" fontWeight="600" fill="var(--ui-text)">MODS\LIST.TXT + {pluginCount} *.s5p</text>
      </g>
    </g>
  </svg>;
}
