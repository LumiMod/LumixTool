'use strict';

/**
 * Panasonic Lumix DC-S5 (MC801) Official V2.9 Safe Update & Anti-Brick Verifier.
 *
 * Pure Node.js implementation (zero external dependencies):
 *   - Stage 1: Full UPD container header lock (fmt_ver==0x200, MC801 16B, valid BCD,
 *              hdr[0x20..0x23]==0x00010004 calibration preservation & no full-NAND erase,
 *              crc_alg=3, enc_alg=3, data_off/len, outer CRC32, count==48, zero padding)
 *   - Stage 2: All 48 components immutable metadata lock (name[12]/rel_off/size/flash_addr/enc/rsv),
 *              5-round AES-128-CBC decrypt, SHA-256, 23 un-unlockable hard-locked partitions
 *              (BOOT/HW_CAL/HW_MCU/PERSIST_DB), 24 default-strict restricted partitions
 *              (explicit allowPartitions whitelist), and 9 runtime magic/LOAD header checks
 *   - Stage 3: 03_program.bin 5 updater guards, 47 protected core regions (1.97 MB),
 *              stock V2.9 vs custom switch validation, 0x0681E9DE==0xE009 lens-bug rejection,
 *              and optional third-party in-camera gate fingerprint recognition (info by default;
 *              requireGate opt-in)
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const EXPECTED_MODEL = 'MC801';
const EXPECTED_FILE_SIZE = 90238464;
const MAX_READ_SIZE = 200 * 1024 * 1024;
const TABLE_BASE = 0x2EC;
const ENTRY_SIZE = 0x5C;
const DATA_BASE = 0x200;
const COMPONENT_COUNT = 48;
const PROG_BASE_LOW = 0x06280000;
const GATE_CAVE_VA = 0x070F8000;
const GATE_CAVE_LIMIT_VA = 0x070FA000;
const AES5_KEY = Buffer.from('194364775255595d04e48de2b15e5c2c', 'hex');

const STOCK_HDR_A_28B = Buffer.from('5550440000020000000200004d433830310000000000000000000000', 'hex');
const STOCK_HDR_B_32B = Buffer.from('0400010050141007000000000300000000000000030000000002000000ec6005', 'hex');
const EXPECTED_FIRST_REL_OFF = 0x00001400;
const EXPECTED_DATA_TOTAL_LEN = 0x0560D800;

const KNOWN_GATES = [
  { id: 'v2',        size: 5144, sha256: 'ef2559ce686d67843234b2c1ea8f4ebaf6a0fe452d1588df4466b4073b4951e1', legacy: false },
  { id: 'v1-legacy', size: 1340, sha256: '7633946aebd3b5dc166708b5920f52f97b685f8ba005a208f469c83fb3a990f1', legacy: true  },
];

const HARD_LOCK_TYPES = new Set(['BOOT', 'HW_CAL', 'HW_MCU', 'PERSIST_DB']);

const V29_STOCK_COMPONENTS = [
  { idx:  0, name: 'loader1',     relOff: 0x00001400, bytes:     4096, flashAddr: 0x00000000, enc: 3, lock: 'BOOT',       sha256: 'e009d688fb152a70d90fb4df88705b29f441e3dc50c57e4ea1fddf1a49c19d32' },
  { idx:  1, name: 'loader2',     relOff: 0x00002400, bytes:    38912, flashAddr: 0x00001000, enc: 3, lock: 'BOOT',       sha256: '4a925f2e019310a9a8f2029df652cc7a5e93be5fb8ee4b6b29c6c6d3805cea85' },
  { idx:  2, name: 'loader3',     relOff: 0x0000BC00, bytes:    49152, flashAddr: 0x0000A800, enc: 3, lock: 'BOOT',       sha256: '67d44d7c2bb2091b7a56ca5118345e0ee604e6b2c6c31769cd6de06ae752d838' },
  { idx:  3, name: 'program',     relOff: 0x00017C00, bytes: 16674816, flashAddr: 0x00080000, enc: 3, lock: 'CORE',       sha256: 'fc496d62a91f6e9b1b84807183bb805bc546c9105d2938546b58a66ad9d132fe' },
  { idx:  4, name: 'storage',     relOff: 0x00FFEC00, bytes:        0, flashAddr: 0x01240000, enc: 2, lock: 'BOOT',       sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' },
  { idx:  5, name: 'postboot1',   relOff: 0x00FFEC00, bytes:  4718592, flashAddr: 0x01240000, enc: 3, lock: 'RESTRICTED', sha256: 'e14b32e80c50d52e39edd6f7b725aba34b9f0a4ee12ad38987593f5cc8a8ec5f' },
  { idx:  6, name: 'postboot2',   relOff: 0x0147EC00, bytes:   131072, flashAddr: 0x016C0000, enc: 3, lock: 'HW_CAL',     sha256: '76a627dc813626668f242f3da0001e9c7df6cb6983a68093951b42d4b8a81284' },
  { idx:  7, name: 'postboot3',   relOff: 0x0149EC00, bytes:  8257536, flashAddr: 0x016E0000, enc: 3, lock: 'RESTRICTED', sha256: '435f3b6a4f2f3368107885025dc698acc333f6f048875727bed25b93d49b4dbc' },
  { idx:  8, name: 'postboot4',   relOff: 0x01C7EC00, bytes:   131072, flashAddr: 0x01EC0000, enc: 3, lock: 'HW_CAL',     sha256: 'a328d5508102bdb141469c4b6a6dc84b584f14dfbc34cfde54d5837a4f42f444' },
  { idx:  9, name: 'postboot5',   relOff: 0x01C9EC00, bytes:   917504, flashAddr: 0x01EE0000, enc: 3, lock: 'RESTRICTED', sha256: '8912a67ac38cba6edd4f15810322dd0142f3497c20cb077dbfaa203001896286' },
  { idx: 10, name: 'dram_sleep',  relOff: 0x01D7EC00, bytes:     6144, flashAddr: 0x01FC0000, enc: 3, lock: 'HW_CAL',     sha256: 'd2bc9022b49fd9bfd908e5e95039604ab925d143b568ffc2964ed0355681bbee' },
  { idx: 11, name: 'eep_ow_a',    relOff: 0x01D80400, bytes:   131072, flashAddr: 0x01FE0000, enc: 3, lock: 'HW_CAL',     sha256: '6c4be51bd4c8fb00919ba3460313f31ea2f69bbc107ec4ce5f26ec1ab44ed013' },
  { idx: 12, name: 'eep_ow_b',    relOff: 0x01DA0400, bytes:   131072, flashAddr: 0x02000000, enc: 3, lock: 'HW_CAL',     sha256: '6c4be51bd4c8fb00919ba3460313f31ea2f69bbc107ec4ce5f26ec1ab44ed013' },
  { idx: 13, name: 'eep_adj',     relOff: 0x01DC0400, bytes:   131072, flashAddr: 0x02020000, enc: 3, lock: 'HW_CAL',     sha256: '3a611abac2442339574ace1c359b801de15ba2c0c5cde42ed4471597505d204b' },
  { idx: 14, name: 'eep_fix',     relOff: 0x01DE0400, bytes:   131072, flashAddr: 0x02040000, enc: 3, lock: 'HW_CAL',     sha256: '725b5876e98704a75d0395cb97bf7e68d4e1a2ef5014b30ea5990792074e5d04' },
  { idx: 15, name: 'eep_act_a',   relOff: 0x01E00400, bytes:     2048, flashAddr: 0x02060000, enc: 3, lock: 'HW_CAL',     sha256: '59aa79d1fdaa9ed58e3eb53b3bad24ca7301ad21fd2f967af4ec8a7c518ecf4a' },
  { idx: 16, name: 'eep_act_b',   relOff: 0x01E00C00, bytes:     2048, flashAddr: 0x02080000, enc: 3, lock: 'HW_CAL',     sha256: '59aa79d1fdaa9ed58e3eb53b3bad24ca7301ad21fd2f967af4ec8a7c518ecf4a' },
  { idx: 17, name: 'history',     relOff: 0x01E01400, bytes:   262144, flashAddr: 0x020A0000, enc: 2, lock: 'PERSIST_DB', sha256: '8a39d2abd3999ab73c34db2476849cddf303ce389b35826850f9a700589b4a90' },
  { idx: 18, name: 'lens_hist',   relOff: 0x01E41400, bytes:   393216, flashAddr: 0x020E0000, enc: 2, lock: 'PERSIST_DB', sha256: 'a6619f482fee91a315f76cdcd8705d39b6ce11077c435ccc696142e130c27762' },
  { idx: 19, name: 'music',       relOff: 0x01EA1400, bytes:  3538944, flashAddr: 0x02140000, enc: 3, lock: 'RESTRICTED', sha256: '5dcc34ae10f9d7be2150752d7fbf4e7bae58d585ea3b3eeff93e985cf557c723' },
  { idx: 20, name: 'osdover',     relOff: 0x02201400, bytes: 10485760, flashAddr: 0x024A0000, enc: 3, lock: 'RESTRICTED', sha256: 'f0305598ea9cac9ba916e5a8a6d0c4f62aad590f181b1908937676743ac15ab8' },
  { idx: 21, name: 'osddata',     relOff: 0x02C01400, bytes: 11010048, flashAddr: 0x02EA0000, enc: 3, lock: 'RESTRICTED', sha256: '9581b1d535c8f3eb20f5f51d7d33c4c5e4106a3024c0ba7bf2b231a480e29f5b' },
  { idx: 22, name: 'fileinfo',    relOff: 0x03681400, bytes:   917504, flashAddr: 0x03920000, enc: 2, lock: 'PERSIST_DB', sha256: '03cdeacb6a286652f8b3a2e4a6d6a3f81d4952762eb12b1659338722c7ab4a5b' },
  { idx: 23, name: 'ninsho_db',   relOff: 0x03761400, bytes:   655360, flashAddr: 0x03A00000, enc: 2, lock: 'PERSIST_DB', sha256: 'ff6335069b6e140eb47149d847aea80bf7e2b06bd80ae9708aa382efb3ae21ee' },
  { idx: 24, name: 'koutei_kao',  relOff: 0x03801400, bytes:   114688, flashAddr: 0x03AA0000, enc: 3, lock: 'HW_CAL',     sha256: '0fb19aef2e26fbb568abce93c300cb41b2754c6e309726c880fd11c2a1f7776d' },
  { idx: 25, name: 'wifi_info',   relOff: 0x0381D400, bytes:   131072, flashAddr: 0x03AC0000, enc: 2, lock: 'PERSIST_DB', sha256: 'fa43239bcee7b97ca62f007cc68487560a39e19f74f3dde7486db3f98df8e471' },
  { idx: 26, name: 'menu_save',   relOff: 0x0383D400, bytes:   131072, flashAddr: 0x03AE0000, enc: 2, lock: 'PERSIST_DB', sha256: 'b5a41c3758763bbec72769fab4a2533bf2db0b6312d93d25a695f9e4b9e02260' },
  { idx: 27, name: 'zboot',       relOff: 0x0385D400, bytes:     2048, flashAddr: 0x03B00000, enc: 3, lock: 'HW_CAL',     sha256: '014dad699b15c269e9905ccfbffe1f73963bbef1301298ba230bb9cf8b34fd9f' },
  { idx: 28, name: 'dtb',         relOff: 0x0385DC00, bytes:     4096, flashAddr: 0x03B00800, enc: 3, lock: 'HW_CAL',     sha256: 'f1a4d16edaadbda1940fa95994acd5d69a3e90f5c25daaa68c7151535df8e188' },
  { idx: 29, name: 'zimage',      relOff: 0x0385EC00, bytes:  2621440, flashAddr: 0x03B20000, enc: 3, lock: 'RESTRICTED', sha256: '72b6633d7f20009c5067af6faa5549d52a581c4a55915695e616d666220f7ef0' },
  { idx: 30, name: 'rootfs1',     relOff: 0x03ADEC00, bytes:  3145728, flashAddr: 0x03DA0000, enc: 3, lock: 'RESTRICTED', sha256: '4a41552e007d5048e32c542899324935c762ae8583b818712cb78b028ba49bf0' },
  { idx: 31, name: 'rootfs2',     relOff: 0x03DDEC00, bytes: 10485760, flashAddr: 0x040A0000, enc: 3, lock: 'RESTRICTED', sha256: '4121e7d7503c68d108453ece3016553f5d1ec90cf7bcc79aaf5e3b4234147215' },
  { idx: 32, name: 'usbcharge',   relOff: 0x047DEC00, bytes:   131072, flashAddr: 0x04AA0000, enc: 3, lock: 'HW_MCU',     sha256: 'fc6d177cdc31bd35c45e964617eda6c630423657c89794bccaaff2cbd31a89a7' },
  { idx: 33, name: 'ipu_data',    relOff: 0x047FEC00, bytes:   262144, flashAddr: 0x04AC0000, enc: 3, lock: 'RESTRICTED', sha256: '8a39d2abd3999ab73c34db2476849cddf303ce389b35826850f9a700589b4a90' },
  { idx: 34, name: 'ipu_code',    relOff: 0x0483EC00, bytes:    65536, flashAddr: 0x04B00000, enc: 3, lock: 'RESTRICTED', sha256: 'c8958782feff19752e0b81122b79f742d06d102343f08a2101fa4e8b1e2f572c' },
  { idx: 35, name: 'rc_data',     relOff: 0x0484EC00, bytes:   262144, flashAddr: 0x04B20000, enc: 3, lock: 'RESTRICTED', sha256: '736424438c98bbe9fde213cc237c09aff94003fa1b62bf39d80bf7a854eda718' },
  { idx: 36, name: 'rc_code',     relOff: 0x0488EC00, bytes:    65536, flashAddr: 0x04B60000, enc: 3, lock: 'RESTRICTED', sha256: 'fc306a4463c9784a2f8f7f16f473bacc6f75ae0f49a69357c8d6c2cd805918c2' },
  { idx: 37, name: 'nr_data',     relOff: 0x0489EC00, bytes:   262144, flashAddr: 0x04B80000, enc: 3, lock: 'RESTRICTED', sha256: 'e235e38856489970ba0cff0a6128391b7e56aa0f13f65ca06d2f2ce9b96ac76a' },
  { idx: 38, name: 'nr_code',     relOff: 0x048DEC00, bytes:    65536, flashAddr: 0x04BC0000, enc: 3, lock: 'RESTRICTED', sha256: '2553aa1d7cc21e0750d81b0c671abbf361acd35d69d96b9d2f6ba47c52c434cf' },
  { idx: 39, name: 'hm_c_prog',   relOff: 0x048EEC00, bytes:    65536, flashAddr: 0x04BE0000, enc: 3, lock: 'RESTRICTED', sha256: '06e44fbb2c38f7b389ff71a85dd66ebf06ad1138e2fd8f4aebf3bfc6a97a0d47' },
  { idx: 40, name: 'hm_d_prog',   relOff: 0x048FEC00, bytes:   262144, flashAddr: 0x04C00000, enc: 3, lock: 'RESTRICTED', sha256: 'dc4064303a8eab1bd7f374aa8d8df52834ace9873dce1f1087458ff2ff75beaf' },
  { idx: 41, name: 'hm_c_ddr',    relOff: 0x0493EC00, bytes:  3145728, flashAddr: 0x04C40000, enc: 3, lock: 'RESTRICTED', sha256: 'b26f3b3d07c411f1b7e641b03aec415f8ae2068edd8746b8ac71d50db143415f' },
  { idx: 42, name: 'hm_d_ddr',    relOff: 0x04C3EC00, bytes:  1048576, flashAddr: 0x04F40000, enc: 3, lock: 'RESTRICTED', sha256: 'e9688a52f4371814874321f244516d809d36d8fa16f1895b26a6e0224de734e2' },
  { idx: 43, name: 'hm_d_nw',     relOff: 0x04D3EC00, bytes:  4194304, flashAddr: 0x05040000, enc: 3, lock: 'RESTRICTED', sha256: 'd74e1f38fa7ce7a40ed49e6ffc3fd65bae70ae77eb9d37add2f896abc52897d6' },
  { idx: 44, name: 'hm_d_nw_sng', relOff: 0x0513EC00, bytes:  4194304, flashAddr: 0x05440000, enc: 3, lock: 'RESTRICTED', sha256: 'b510989f1e12fd1e6a2efbc5306b125289cb796c48e5ffefe7e4d4ce26390a50' },
  { idx: 45, name: 'hr_c_prog',   relOff: 0x0553EC00, bytes:    65536, flashAddr: 0x05840000, enc: 3, lock: 'RESTRICTED', sha256: '79ea2664e742c6a0bc7005052473c7c4f04292eaafab625b2774ffad0e8db9aa' },
  { idx: 46, name: 'hr_d_prog',   relOff: 0x0554EC00, bytes:   262144, flashAddr: 0x05860000, enc: 3, lock: 'RESTRICTED', sha256: '805be6894a099e740c4aac0931db28f2fcfa0f105b0bc3fe448c0354174cc586' },
  { idx: 47, name: 'hr_c_ddr',    relOff: 0x0558EC00, bytes:   524288, flashAddr: 0x058A0000, enc: 3, lock: 'RESTRICTED', sha256: 'd4478e26b8b7b385f5f1483bba7d4a89a51005be45c07d280ba270b9996963c6' },
];

const HARD_LOCK_COUNT = V29_STOCK_COMPONENTS.filter(c => HARD_LOCK_TYPES.has(c.lock)).length;
const V29_ENC2_INDICES = new Set([4, 17, 18, 22, 23, 25, 26]);

const V29_PARTITION_MAGIC_CHECKS = new Map([
  [5,  { label: 'postboot1 28B LOAD header',   off: 0x00, bytes: Buffer.from('4c4f414414d01c0b34543c0b0070140b14d01c0b50de5b07643e6407', 'hex') }],
  [7,  { label: 'postboot3 28B LOAD header',   off: 0x00, bytes: Buffer.from('4c4f414424423d0b605bfa0b00903c0b24423d0bc4c69e07e8789f07', 'hex') }],
  [9,  { label: 'postboot5 28B LOAD header',   off: 0x00, bytes: Buffer.from('4c4f41448471120c7454220c00b0110c8471120cd03dfb0754fffb07', 'hex') }],
  [20, { label: 'osdover "FDL Font\\0" header', off: 0x00, bytes: Buffer.from('46444c20466f6e7400', 'hex') }],
  [29, { label: 'zimage ARM zImage magic (0x016F2818)', off: 0x24, bytes: Buffer.from('18286f01', 'hex') }],
  [30, { label: 'rootfs1 SquashFS "hsqs" magic', off: 0x00, bytes: Buffer.from('68737173', 'hex') }],
  [31, { label: 'rootfs2 SquashFS "hsqs" magic', off: 0x00, bytes: Buffer.from('68737173', 'hex') }],
  [43, { label: 'hm_d_nw "CDNN" magic',        off: 0x00, bytes: Buffer.from('43444e4e', 'hex') }],
  [44, { label: 'hm_d_nw_sng "CDNN" magic',    off: 0x00, bytes: Buffer.from('43444e4e', 'hex') }],
]);

const V29_PROTECTED_PROGRAM_REGIONS = [
  { name: 'rtos_boot_vectors_early',          lo: 0x06280000, hi: 0x063C88AE, sha256: 'a4320a7152d698d4dcc61cdfb3dec2fc5675ad5051d3039e6e1ddd29831c9161' },
  { name: 'uiTSK001_early_boot_ch4_gate',     lo: 0x063C88AE, hi: 0x063C9000, sha256: '137c96a01c6e09720d259618590d78a5b26926213ce7b27960ae1d187f7c3c13' },
  { name: 'ch4_sd_mount_and_flash_launcher',  lo: 0x063CA778, hi: 0x063CA960, sha256: '1f48102f066cd81dd740361f9ace91139219bdae73d629d2b84b9f98f913432e' },
  { name: 'nand_emmc_ll_driver',              lo: 0x06403540, hi: 0x06407820, sha256: '4efd122bc2826f6fa11273f20a70b9b9209f4676303fc02b8d0e59e7a43ad893' },
  { name: 'cpu_cache_maint_driver',           lo: 0x0640FDC8, hi: 0x064100B4, sha256: 'b499e7c8c47821ee7723b170682533165af6d255d527d54048e2d990f089fe16' },
  { name: 'sdmmc_host_ctrl_driver',           lo: 0x06415B30, hi: 0x0641BA00, sha256: '64a055938d629b231ec31e1a4a4aeea67d67b26511d94fdf997f3f921999717d' },
  { name: 'sdmmc_host_ctrl_driver_ext',       lo: 0x0641DC4E, hi: 0x06423400, sha256: '748bf906226df7372a182185c4b8528359395105b94250eafa689d7a8d6ca50a' },
  { name: 'fs_parse_path_and_read',           lo: 0x06426004, hi: 0x06433350, sha256: '95678cc28f0cc15e57b036427a7ef1e49eb40e500d7d8e98a4a9cae96baacb08' },
  { name: 'ev124_ev125_sync_api',             lo: 0x06469E08, hi: 0x06469F28, sha256: '54d25214dd69547b4b00cbd9a922407994beaa217bf1af13701ac3e1b899519a' },
  { name: 'ch4_kept_alive_uart_tasks',        lo: 0x0648F380, hi: 0x0648F620, sha256: '8eb811482ad553482f522c21ffe905353f5dad83431b647253672f0d707a4b24' },
  { name: 'ch4_gpio_adc_hw_sense',            lo: 0x06500780, hi: 0x06500820, sha256: 'ecd4c160d23dd0316216ecd0e1acc8d2b5c8248198e1fa0ad11daded7ed41356' },
  { name: 'rtos_sus_tsk_api',                 lo: 0x06535968, hi: 0x06535A00, sha256: 'b4d0c06c33d3f8b76e6a46980f25250ec8037eb34c1c4f2ce94720106118e95b' },
  { name: 'ch4_dial_key_sd_and_ev125_prod',   lo: 0x065439C0, hi: 0x06549620, sha256: '7a8221f7ca6ffe386a462c6c187138bcfaf05916cd85bcfdcf752d5375c72a11' },
  { name: 'ch4_early_key_helpers',            lo: 0x06549D20, hi: 0x06549E80, sha256: '5cf4065819f81996f8a5101ca94eaa5158e52c1fb7b5cd7a22955fdb485113e5' },
  { name: 'sd_file_exists_api',               lo: 0x065C6C60, hi: 0x065C6CE0, sha256: 'f5c618efb0e2f7fa34febbef68b39f0e3b149fce52abb7dc86ba03398e4c458b' },
  { name: 'sd_mount_unmount_api',             lo: 0x065D2F20, hi: 0x065D4480, sha256: '5730a2f549ad23dd37898de7f500863b01eae09885def9e1abec11e322a569ff' },
  { name: 'irq_c_dispatcher',                 lo: 0x065DD080, hi: 0x065DD180, sha256: '710abde900a53087b162bed8fb33edabc76d1af30e1cd1ff0ad9379492b634a3' },
  { name: 'hw_reset_power_ctrl',              lo: 0x066806C0, hi: 0x06680740, sha256: '4f30b415e7dfcb3f59515100b20992f8ccf7c102de6849150b213082b494259e' },
  { name: 'libc_strcmp_arm',                  lo: 0x066BDD24, hi: 0x066BDDF0, sha256: '8998df176f4806967bba838608d14d83a5c074bbde72e2dd678278a53d6eb002' },
  { name: 'libc_mem_cache_rtos_helpers',      lo: 0x066C1A60, hi: 0x066C2670, sha256: 'c19c075284a19a10b8a6dd98d0e8d39255d23599076ada20984d7ad68c833cdb' },
  { name: 'libc_memcmp',                      lo: 0x0672D660, hi: 0x0672D6C0, sha256: '2ed209dd9134ce533d532d258fb3ed35ab71974e942a9a255627d9b3a67f791d' },
  { name: 'fs_close_and_open_fat_exfat',      lo: 0x067DA140, hi: 0x067DC2A0, sha256: '0fb0581d9e6383ddf31aa9af82463dadaa8b5f596eabc392497ff21157c4531a' },
  { name: 'model_id_mc801_getter',            lo: 0x067FF130, hi: 0x067FF180, sha256: 'f6a3843e1847b8d627cbebbda7a8af77e649a31ffd29ed1723c9e350237d8888' },
  { name: 'nand_block_io_wrapper',            lo: 0x068096DA, hi: 0x06809B30, sha256: 'e1875715cd1ad2e16b390b4238221e90a38ea5212796ccb5b62304f89b540bb9' },
  { name: 'menu_service_update_pre_switch',   lo: 0x0681E84E, hi: 0x0681E9A2, sha256: 'f3e3f3cd2db76530d79099983f3e855696d731a10f59667080d4fe5c3fa98448' },
  { name: 'menu_service_update_mid',          lo: 0x0681E9A4, hi: 0x0681E9DE, sha256: '3b53846a3e314f6dbc109128851fb867b13fb165d0e6eb589b57cb09408e9457' },
  { name: 'menu_service_update_post',         lo: 0x0681E9E0, hi: 0x0681EA00, sha256: '4bafa470fbb70ba1ba079912d6f6472aa2c333044397b8247179d1dd55ecef21' },
  { name: 'eeprom_cal_nvram_manager',         lo: 0x06832104, hi: 0x06832650, sha256: '0d1ed3026744336d88cc9f799b3a92bcad2e134c92ee1ea3aae399c651a0e57a' },
  { name: 'outer_crc32_core',                 lo: 0x06844438, hi: 0x068444CC, sha256: '81f3e239844941a027a492ccd1e5a7055c6c7a3a5dedaa949a2a8e3fceea73c9' },
  { name: 'crypto_stream_crc_aes_wrap',       lo: 0x06854F7C, hi: 0x06855660, sha256: '9a80b9016aa9ae2749a0496f890bdebe9676bea0bfcd959c4955ec828b4eebbf' },
  { name: 'nand_hal_and_led_ctrl',            lo: 0x068604FE, hi: 0x06860A90, sha256: 'f4cdd0529d70699670af6477879b103f421141b9447da4c26fee2786e9121fed' },
  { name: 'nand_updater_core_engine',         lo: 0x06867476, hi: 0x06867D12, sha256: '4e41fe527c47264b7353e61a9e03c08d827db01e44f4d67d334b4b766b7980ae' },
  { name: 'upd_hdr_usbcharge_eepfix_post',    lo: 0x06867D14, hi: 0x06867EC0, sha256: '3aec4e436ff49d801d3805dd5b795d0a65f4120444ff3fd814aae777ea9ba5dd' },
  { name: 'hw_reboot_caller',                 lo: 0x06878F60, hi: 0x06878FC0, sha256: 'b29a0914d9def7fc4d9b46cd8d6e3bd657d9860a117992643a5bed65c4c21c92' },
  { name: 'aes5_ecdsa_core_cipher',           lo: 0x068C0400, hi: 0x068C0928, sha256: 'eb7259b27fcbd7cb2878a18924018d7c3fac00193bc9ccb06bb5cdf750b9ed50' },
  { name: 'sha256_engine_and_phase_c_merge',  lo: 0x068C3264, hi: 0x068C38EC, sha256: '8ee849d3ce09cd2a3fe923a2a9f7bddd895934252bfec541a7a558f2bc08085b' },
  { name: 'upd_open_verify_pre_dispatch',     lo: 0x068C697C, hi: 0x068C704E, sha256: '5cf0b6b6ee81afbb3e95de26fb5a06a6a9cb9034007e0f8cdd82678f36ed80bf' },
  { name: 'pkg_verify_sha256_loop_full',      lo: 0x068C7098, hi: 0x068C7274, sha256: 'e6561e2b9a998de33ff19326d1f640e60129d468feb440e919a1253d760d9988' },
  { name: 'pkg_verify_post_commit_helpers',   lo: 0x068C7278, hi: 0x068C7388, sha256: '1c817df3135026adfb1416c073a541dd0bfd5e8a4e8fca74c0271815590980ba' },
  { name: 'arm32_rtos_kernel_irq_smp',        lo: 0x068E4684, hi: 0x068F9CFC, sha256: '6592e67d318cc367be40dc18a612bd30bef80b290306f80768252c2a3fc17f9a' },
  { name: 'rodata_eeprom_magic_table',        lo: 0x06F0D9D8, hi: 0x06F0DCF0, sha256: 'b1628d3e264c6fc3cc2703a6f7f72f8ebee0c7c8fff1f696da4b994e49404f81' },
  { name: 'rodata_rtos_id_tables',            lo: 0x06F48EB0, hi: 0x06F49900, sha256: '6095e7253109e129210dd7a37fdb55c683c1e1b90d9038a46fc8fcaaea0b05e6' },
  { name: 'rodata_aes_sbox_vtable',           lo: 0x06F503DC, hi: 0x06F50654, sha256: '6e55c5ad0ca27d2b07f8fd3d244180301d987bff0c5109ac16aa3aa7116b7c7c' },
  { name: 'rodata_crc32_sha256_pb_tbl',       lo: 0x06F526B0, hi: 0x06F52D70, sha256: 'f615ecc661d594c8f38e080a599233fc55e623ab924e7480fc2d61c469185e4d' },
  { name: 'rodata_ecdsa_keys_nand_map',       lo: 0x06F53700, hi: 0x06F538C0, sha256: '1d207a2ae65f1e9e93f5f2d0f5b6e28982d9b6490b53cb064924dde5c92b74ed' },
  { name: 'data_init_pre_vidtbl',             lo: 0x070879B8, hi: 0x07089500, sha256: '615f12da909dd55ea2b9ef413ba8416cb469e3e829b02fab610ee3726a34ded8' },
  { name: 'data_init_post_vidtbl',            lo: 0x07089800, hi: 0x070DC95C, sha256: 'ce176f9a65d896ed2bd4a40282ce1716bf2b65b00f0e0ddc34589192fc557a09' },
];

const V29_UPDATER_GUARDS = [
  [0x0681E9A0, 0x2901, 'ui_ver_flag_cmp_r1_1'],
  [0x06867D0A, 0x8BA0, 'upd_ver_ldrh_r0_1c'],
  [0x06867D10, 0x4281, 'upd_ver_cmp_r1_r0'],
  [0x068C704A, 0x8B40, 'pkg_tbl_flag_ldrh_1a'],
  [0x068C704C, 0x2801, 'pkg_tbl_flag_cmp_1'],
];

const SWITCH_STOCK = {
  ecdsa: 0xD021,
  uiBtn: 0xD100,
  updVer: 0xDA0B,
  subVer: 0xD009,
};

const SWITCH_UNLOCKED = {
  ecdsa: 0xE023,
  uiBtn: 0xBF00,
  updVer: 0xBF00,
  subVer: 0xE00A,
};

// ---------------------------------------------------------------------------
// Localized report strings (zh / en / ja)
// ---------------------------------------------------------------------------
const MSG = {
  zh: {
    stage1: '阶段 1 · 官方 UPD 容器全字段结构、校准保活标志、组件计数与外层 CRC32',
    stage2: '阶段 2 · 全 48 分区元数据硬锁、AES-5 解密、23 硬红线分区与默认严锁',
    stage3: '阶段 3 · 03_program.bin 47 处核心保护区、策略开关与可选机内门禁识别',
    wlUnknown: '白名单指定了未知分区名: "{name}"',
    wlHardLock: '禁止通过白名单解锁硬红线分区: [{idx}] {name} ({lock})！',
    wlCore: '白名单仅用于 24 个受限分区，[{idx}] {name} 默认允许受控修改，无需加入白名单',
    sizeBad: '文件大小错误: {got} B（S5 V2.9 必须严格为 {exp} B）',
    sizeOk: '容器大小精确匹配官方 V2.9 ({exp} B)',
    hdrMismatch: '外层 0x000..0x040 与内层 0x2A0..0x2E0 UPD 头不一致（相机 0x068C702E 将拒绝）',
    hdrMatch: '外层/内层 0x40 字节 UPD 头逐字节一致',
    hdrABad: '外层头 0x000..0x01B 偏离官方 V2.9！magic="{magic}", hdr_size={hdrSz}, fmt_ver={fmtVer}, model="{model}"',
    hdrAOk: '外层头 0x000..0x01B 精确匹配（UPD\\0, hdr_size=0x200, fmt_ver=0x200, MC801 全 16B）',
    verMismatch: '4 处 BCD 版本号不一致: {list}',
    verInvalid: '容器 BCD 版本号非法: {bcd}（必须非零且每 4 位均为 0..9 合法 BCD）',
    verHigher: '容器 BCD 版本 {bcd} ({text})，官方 V2.9 机身与已解锁机身均可识别',
    verSameOrLower: '容器 BCD 版本 {bcd} ({text} <= V2.9)，适用于通道 4 恢复或已解锁版本限制的机身',
    hdr20Bad: '高危头标志 hdr[0x20..0x23]={val}（必须严格为 0x00010004！u_type={uType}!=4 会破坏 Phase C 校准/持久库保活，bit17={forceErase} 会触发 0x068096DA 整片 NAND 擦除）',
    hdr20Ok: '校准保活与擦除标志 hdr[0x20..0x23]=0x00010004 严格匹配（u_type=4 保活生效，bit17 整片擦除=0）',
    hdrBBad: '外层头 0x024..0x03F 偏离官方 V2.9（crc_alg={crcAlg}, rsv30={rsv30}, enc_alg={encAlg}, data_off={dataOff}, payload_len={payloadLen}）',
    hdrBOk: '外层头 0x024..0x03F 全字段精确匹配（crc_alg=3, enc_alg=3, data_off=0x200, payload_len=0x0560EC00）',
    crcBad: '外层 CRC32 不匹配: 头部={stored}, 实算={calc}（文件已损坏）',
    crcOk: '外层 CRC32 校验通过 ({calc})',
    padOuterBad: '外层头保留填充区 0x044..0x1FF 存在非零字节（不在 CRC32 保护范围内）',
    padOuterOk: '外层头填充区 0x044..0x1FF 全零正常',
    tblHdrBad: '内层表头 0x2E0..0x2EB 异常: first_rel={firstRel}, total_len={totalLen}, count={count}（必须为 0x1400 / 0x0560D800 / 48）',
    tblHdrOk: '内层表头 0x2E0..0x2EB 精确匹配（first_rel=0x1400, total=0x0560D800, count=48）',
    padTailBad: '组件表尾部填充区 0x142C..0x1600 存在非零字节（禁止藏匿额外组件记录）',
    padTailOk: '组件表尾部填充区 0x142C..0x1600 全零正常',
    compNameBad: '组件 [{idx}] 12B 名称槽偏离官方 V2.9: got={got}（应为 "{name}"+NUL）',
    compRelBad: '组件 [{idx}] {name} 容器偏移 rel_off 偏离官方 V2.9: got={got}, expected={exp}（禁止重叠/错位）',
    compSizeBad: '组件 [{idx}] {name} 大小偏离官方 V2.9: got={got}, expected={exp}',
    compFlashBad: '硬红线触发：组件 [{idx}] {name} NAND 写入地址 flash_addr 被篡改！got={got}, expected={exp}（可能直接覆写机身校准/引导 NAND！）',
    compEncBad: '组件 [{idx}] {name} 加密类型偏离官方 V2.9: enc={got}（应为 {exp}）',
    compRsvBad: '组件 [{idx}] {name} 保留字段 rsv[16] 非零',
    compShaBad: '组件 [{idx}] {name} 解密明文 SHA-256 与容器表不符（实机 0x068C71B4 必报 0x80000066 拒刷）',
    compMagicBad: '运行期头魔数损坏 [{idx}] {name} ({label})！got={got}',
    modBoot: '硬红线触发：引导/布局锚点分区 [{idx}] {name} 被修改！该分区损坏可能导致不可逆硬砖或全盘偏移！',
    modMcu: '硬红线触发：外部充电 MCU 固件 [{idx}] {name} 被修改！更新器会在写 NAND 前直接烧录外部 STM32 芯片，损坏无法靠通道 4 救回！',
    modCal: '硬红线触发：底层校准/引导/设备树分区 [{idx}] {name} 被修改！（严禁改动 dram_sleep / eep_* / koutei_kao / zboot / dtb / postboot2,4）',
    modPersist: '硬红线触发：机身与用户持久库 [{idx}] {name} 被修改！（严禁改动 history / lens_hist / fileinfo / ninsho_db / wifi_info / menu_save）',
    modRestrAllowed: '受限分区 [{idx}] {name} 已被修改（已通过显式白名单放行，且运行期头校验通过）',
    modRestrBlocked: '默认严格锁定拦截：受限分区 [{idx}] {name} 被修改！（未加入显式允许分区白名单）',
    metaAllOk: '48/48 组件不可变元数据（name[12] / rel_off / size / flash_addr / enc / rsv[16]）与官方 V2.9 100% 一致',
    shaAllOk: '48/48 组件 AES-5 解密明文 SHA-256 与容器描述表 100% 匹配',
    magicAllOk: '全部 {ok}/{total} 项运行期头魔数/LOAD 段表完好',
    hardLockAllOk: '全部 {count} 个不可解锁硬红线分区（引导/布局锚点/EEPROM 校准/6 持久库/外部充电 MCU/DTB/空桩）校验完整且 0 字节差异',
    compSummaryNone: '无（100% 纯官方 V2.9）',
    compSummary: '与官方 V2.9 完全一致组件: {stock}/48；已变更组件: {list}',
    guardBad: '更新器结构守卫失配 {name} @ {va}: got={got}, expected={exp}',
    guardAllOk: '全部 {count} 处官方 V2.9 更新器结构守卫完整',
    protBad: '核心保护区被篡改 [{name}] ({lo}..{hi})！got={got}...',
    protAllOk: '全部 {ok}/{total} 个官方 V2.9 核心保护区 ({bytes} B) 0 字节差异：早启动、RTOS 内核/IRQ、事件 125、Phase C 校准保活、加解密/NAND/SD 驱动及 .data 核心 100% 完好',
    gateStockInfo: '0x068C7274 为官方原厂直通指令 41 98 64 23（未安装外部第三方机内门禁；通用防变砖校验不强依赖外部门禁）',
    gateStockFail: '缺少第三方机内硬门禁：0x068C7274 为官方原厂直通指令 41 98 64 23（已启用强检门禁选项 requireGate）',
    gateCaveDirty: '0x070F8000..0x070FA000 保留槽存在非 0xFF 数据（疑似残留载荷或空洞碰撞）',
    gateBadTarget: '0x068C7274 跳转目标非法: {tgt}（仅允许跳转至保留槽 {cave}）',
    gateUnknownPayload: '0x068C7274 跳转至 0x070F8000，但该载荷 SHA-256 与已知外部门禁指纹不匹配（疑似载荷损坏或空洞碰撞）',
    gateTailDirty: '0x070F8000 门禁保留槽尾部 {lo}..{hi} 存在非 0xFF 杂项数据（疑似空洞碰撞）',
    gateLegacyWarn: '检测到已知旧版第三方机内门禁 [{id}] @ {tgt} ({size} B，外部预编译二进制，建议核对来源或升级 v2)',
    gateMatchPass: '识别到已知第三方机内门禁 [{id}] @ {tgt} ({size} B，SHA-256 匹配且保留槽尾部干净；注：该门禁来自外部工具 lumix-s5-safe-updater)',
    gateIllegalOp: '0x068C7274 处指令非法: {hex}（仅允许官方直通 41986423 或合法 B.W 0x070F8000）',
    stockV29Warn: '未解锁固件警告：识别为 100% 纯官方原厂 V2.9 镜像（ECDSA 0xD021 / 菜单版本 0xD100 / 底层版本 0xDA0B 均为官方未解锁状态；适用于原厂恢复，刷入后会恢复官方验签与版本限制，后续刷自制固件需重新通过 RAM 解锁）',
    swEcdsaOk: '验签开关已解限: 0x068C704E=0xE023（已关闭 ECDSA 验签并强制保留逐组件 SHA-256）',
    swEcdsaStockWarn: 'ECDSA 验签保持原厂 0x068C704E=0xD021（防变砖校验不受影响，但刷入后若再次刷非官方固件需重新通过 RAM 解锁）',
    swEcdsaBad: '验签开关指令非法: 0x068C704E={raw}（禁止使用 0xE021 跳过 SHA-256 或损坏指令；仅允许 0xE023 或原厂 0xD021）',
    swUiOk: '菜单版本放行已解限: 0x0681E9A2=0xBF00（恒置 r0=0x33，支持同版/降级/升级识别）',
    swUiStockWarn: '菜单版本检查保持原厂 0x0681E9A2=0xD100（刷入后菜单仅识别高于当前版本的固件，同版重刷需靠通道 4 或更高版本号）',
    swUiBad: '菜单版本放行指令非法: 0x0681E9A2={raw}（仅允许解限 0xBF00 或原厂 0xD100）',
    swUpdOk: '底层版本递增限制已解限: 0x06867D12=0xBF00（保留 MC801 机型校验，支持自由升降级/同版重刷）',
    swUpdStockWarn: '底层版本递增限制保持原厂 0x06867D12=0xDA0B（刷入后降级或同版重刷受限）',
    swUpdBad: '底层版本开关指令非法: 0x06867D12={raw}（仅允许解限 0xBF00 或原厂 0xDA0B）',
    swSubOk: '镜头/附件子固件开关正常: 0x0681E9DE={raw}',
    swSubBad: '镜头/附件子固件开关非法: 0x0681E9DE={raw}（仅允许官方 0xD009 或合法修复值 0xE00A；0xE009 等异常值会破坏镜头更新）',
    errNoFile: '请选择要校验的固件文件。',
    errNotFound: '找不到固件文件：{path}',
    errNotRegular: '所选路径不是有效文件。',
    errTooLarge: '文件过大 ({size} B)，请选择不超过 200 MB 的固件文件。',
  },
  en: {
    stage1: 'Stage 1 · Official UPD Container Header Lock, Calibration Flags, Component Count & Outer CRC32',
    stage2: 'Stage 2 · All 48 Components Metadata Lock, AES-5 Decryption, 23 Hard-Locked Partitions & Default-Strict Policy',
    stage3: 'Stage 3 · 03_program.bin 47 Core Protected Regions, Switch Policy & Optional In-Camera Gate Detection',
    wlUnknown: 'Unknown partition name in whitelist: "{name}"',
    wlHardLock: 'Cannot whitelist un-unlockable hard-locked partition: [{idx}] {name} ({lock})!',
    wlCore: 'Whitelist is only for the 24 restricted partitions; [{idx}] {name} allows controlled edits by default',
    sizeBad: 'Invalid file size: {got} B (S5 V2.9 must be strictly {exp} B)',
    sizeOk: 'Container size matches official V2.9 exactly ({exp} B)',
    hdrMismatch: 'Outer 0x000..0x040 and inner 0x2A0..0x2E0 UPD headers do not match (camera 0x068C702E will reject)',
    hdrMatch: 'Outer and inner 0x40-byte UPD headers match byte-for-byte',
    hdrABad: 'Outer header 0x000..0x01B deviates from official V2.9! magic="{magic}", hdr_size={hdrSz}, fmt_ver={fmtVer}, model="{model}"',
    hdrAOk: 'Outer header 0x000..0x01B matches exactly (UPD\\0, hdr_size=0x200, fmt_ver=0x200, MC801 16B)',
    verMismatch: '4 BCD version fields do not match: {list}',
    verInvalid: 'Invalid container BCD version: {bcd} (must be non-zero with each nibble 0..9)',
    verHigher: 'Container BCD version {bcd} ({text}) — recognized by both stock V2.9 and version-unlocked cameras',
    verSameOrLower: 'Container BCD version {bcd} ({text} <= V2.9) — for Channel 4 recovery or version-unlocked cameras',
    hdr20Bad: 'Dangerous header flags hdr[0x20..0x23]={val} (must be strictly 0x00010004! u_type={uType}!=4 breaks Phase C calibration/persist preservation; bit17={forceErase} triggers full NAND erase at 0x068096DA)',
    hdr20Ok: 'Calibration preservation & erase flags hdr[0x20..0x23]=0x00010004 verified (u_type=4 preserve ON, bit17 full-erase=0)',
    hdrBBad: 'Outer header 0x024..0x03F deviates from official V2.9 (crc_alg={crcAlg}, rsv30={rsv30}, enc_alg={encAlg}, data_off={dataOff}, payload_len={payloadLen})',
    hdrBOk: 'Outer header 0x024..0x03F matches exactly (crc_alg=3, enc_alg=3, data_off=0x200, payload_len=0x0560EC00)',
    crcBad: 'Outer CRC32 mismatch: header={stored}, computed={calc} (file is corrupted)',
    crcOk: 'Outer CRC32 verified ({calc})',
    padOuterBad: 'Non-zero bytes in outer header reserved padding 0x044..0x1FF (outside CRC32 coverage)',
    padOuterOk: 'Outer header padding 0x044..0x1FF is all zeros',
    tblHdrBad: 'Invalid inner table header 0x2E0..0x2EB: first_rel={firstRel}, total_len={totalLen}, count={count} (must be 0x1400 / 0x0560D800 / 48)',
    tblHdrOk: 'Inner table header 0x2E0..0x2EB matches exactly (first_rel=0x1400, total=0x0560D800, count=48)',
    padTailBad: 'Non-zero bytes in component table tail padding 0x142C..0x1600 (hidden records forbidden)',
    padTailOk: 'Component table tail padding 0x142C..0x1600 is all zeros',
    compNameBad: 'Component [{idx}] 12B name deviates from official V2.9: got={got} (expected "{name}"+NUL)',
    compRelBad: 'Component [{idx}] {name} rel_off deviates from official V2.9: got={got}, expected={exp}',
    compSizeBad: 'Component [{idx}] {name} size deviates from official V2.9: got={got}, expected={exp}',
    compFlashBad: 'HARD REDLINE: Component [{idx}] {name} NAND flash_addr tampered! got={got}, expected={exp} (risk of overwriting calibration/boot NAND!)',
    compEncBad: 'Component [{idx}] {name} encryption flag deviates from official V2.9: enc={got} (expected {exp})',
    compRsvBad: 'Component [{idx}] {name} reserved field rsv[16] is non-zero',
    compShaBad: 'Component [{idx}] {name} decrypted SHA-256 mismatches table entry (camera 0x068C71B4 will reject with 0x80000066)',
    compMagicBad: 'Runtime header magic corrupted in [{idx}] {name} ({label})! got={got}',
    modBoot: 'HARD REDLINE: Boot/layout anchor partition [{idx}] {name} modified! Damage can cause permanent hard-brick!',
    modMcu: 'HARD REDLINE: External USB-charge MCU firmware [{idx}] {name} modified! Flashes external STM32 before NAND; Channel 4 cannot recover!',
    modCal: 'HARD REDLINE: Calibration/boot/DTB partition [{idx}] {name} modified! (dram_sleep / eep_* / koutei_kao / zboot / dtb / postboot2,4 are locked)',
    modPersist: 'HARD REDLINE: Persistent body/user database [{idx}] {name} modified! (history / lens_hist / fileinfo / ninsho_db / wifi_info / menu_save are locked)',
    modRestrAllowed: 'Restricted partition [{idx}] {name} modified (explicitly whitelisted and runtime header check passed)',
    modRestrBlocked: 'Default-strict block: Restricted partition [{idx}] {name} modified without explicit whitelist permission',
    metaAllOk: '48/48 component immutable metadata fields (name[12] / rel_off / size / flash_addr / enc / rsv[16]) match official V2.9 100%',
    shaAllOk: '48/48 components AES-5 decrypted SHA-256 match container table 100%',
    magicAllOk: 'All {ok}/{total} runtime header magic / LOAD tables intact',
    hardLockAllOk: 'All {count} un-unlockable hard-locked partitions (boot/anchors/EEPROM cal/6 persist DBs/charge MCU/DTB) verified with 0-byte diff',
    compSummaryNone: 'none (100% pure official V2.9)',
    compSummary: 'Stock V2.9 components: {stock}/48; Modified: {list}',
    guardBad: 'Updater structural guard mismatch {name} @ {va}: got={got}, expected={exp}',
    guardAllOk: 'All {count} official V2.9 updater structural guards intact',
    protBad: 'Core protected region tampered [{name}] ({lo}..{hi})! got={got}...',
    protAllOk: 'All {ok}/{total} official V2.9 core protected regions ({bytes} B) have 0-byte diff (early boot, RTOS/IRQ, Event 125, Phase C cal preservation, crypto/NAND/SD drivers & .data intact)',
    gateStockInfo: '0x068C7274 is stock pass-through 41 98 64 23 (no external third-party in-camera gate; not required for generic anti-brick verification)',
    gateStockFail: 'Missing external in-camera gate: 0x068C7274 is stock pass-through 41 98 64 23 (requireGate option enabled)',
    gateCaveDirty: 'Reserved cave 0x070F8000..0x070FA000 contains non-0xFF bytes (possible residual payload or cave collision)',
    gateBadTarget: 'Illegal branch target from 0x068C7274: {tgt} (only reserved cave {cave} is allowed)',
    gateUnknownPayload: '0x068C7274 branches to 0x070F8000, but payload SHA-256 does not match any known gate fingerprint (corrupted payload or cave collision)',
    gateTailDirty: 'Non-0xFF trailing bytes in gate cave {lo}..{hi} (possible cave collision)',
    gateLegacyWarn: 'Detected known legacy external gate [{id}] @ {tgt} ({size} B, prebuilt external binary; verify provenance or upgrade to v2)',
    gateMatchPass: 'Recognized external third-party in-camera gate [{id}] @ {tgt} ({size} B, SHA-256 matched & clean cave tail; from external lumix-s5-safe-updater)',
    gateIllegalOp: 'Illegal instruction at 0x068C7274: {hex} (only stock 41986423 or valid B.W 0x070F8000 allowed)',
    stockV29Warn: 'Un-unlocked firmware warning: recognized as 100% pure official V2.9 firmware (stock ECDSA 0xD021 / UI 0xD100 / updater 0xDA0B remain locked; suitable for factory recovery, but flashing restores official signature and version enforcement)',
    swEcdsaOk: 'Signature switch unlocked: 0x068C704E=0xE023 (ECDSA disabled, per-component SHA-256 enforced)',
    swEcdsaStockWarn: 'ECDSA verification remains stock (0x068C704E=0xD021): anti-brick safe, but future unsigned updates will require RAM unlock again',
    swEcdsaBad: 'Invalid signature switch opcode: 0x068C704E={raw} (0xE021 skips SHA-256 and is forbidden; only 0xE023 or stock 0xD021 allowed)',
    swUiOk: 'Menu version switch unlocked: 0x0681E9A2=0xBF00 (allows same-version / downgrade recognition)',
    swUiStockWarn: 'Menu version check remains stock (0x0681E9A2=0xD100): camera menu will only accept higher versions',
    swUiBad: 'Invalid menu version switch opcode: 0x0681E9A2={raw} (only 0xBF00 or stock 0xD100 allowed)',
    swUpdOk: 'Updater version switch unlocked: 0x06867D12=0xBF00 (keeps MC801 model check, allows same-version / downgrade)',
    swUpdStockWarn: 'Updater version increment check remains stock (0x06867D12=0xDA0B): downgrade / same-version reflash restricted',
    swUpdBad: 'Invalid updater version switch opcode: 0x06867D12={raw} (only 0xBF00 or stock 0xDA0B allowed)',
    swSubOk: 'Lens/accessory sub-firmware switch OK: 0x0681E9DE={raw}',
    swSubBad: 'Invalid lens/accessory sub-firmware switch: 0x0681E9DE={raw} (only stock 0xD009 or 0xE00A allowed; 0xE009 breaks lens updates)',
    errNoFile: 'Please select a firmware file to verify.',
    errNotFound: 'Firmware file not found: {path}',
    errNotRegular: 'Selected path is not a valid file.',
    errTooLarge: 'File too large ({size} B). Please select a firmware file under 200 MB.',
  },
  ja: {
    stage1: '段階 1 · 公式 UPD コンテナ全項目・校正保持フラグ・コンポーネント数・外層 CRC32',
    stage2: '段階 2 · 全 48 分割メタデータ固定・AES-5 復号・23 必須保護領域・既定厳格ロック',
    stage3: '段階 3 · 03_program.bin 47 コア保護領域・スイッチ検証・任意の機内ゲート認識',
    wlUnknown: 'ホワイトリストに不明なパーティション名があります: "{name}"',
    wlHardLock: '必須保護領域はホワイトリストで解除できません: [{idx}] {name} ({lock})',
    wlCore: 'ホワイトリストは 24 個の制限領域専用です（[{idx}] {name} は既定で制御付き変更可）',
    sizeBad: 'ファイルサイズ不一致: {got} B（S5 V2.9 は厳密に {exp} B である必要があります）',
    sizeOk: 'コンテナサイズが公式 V2.9 ({exp} B) と完全一致',
    hdrMismatch: '外層 0x000..0x040 と内層 0x2A0..0x2E0 の UPD ヘッダが不一致（実機 0x068C702E で拒否）',
    hdrMatch: '外層・内層 0x40 バイト UPD ヘッダが完全一致',
    hdrABad: '外層ヘッダ 0x000..0x01B が公式 V2.9 から逸脱！magic="{magic}", hdr_size={hdrSz}, fmt_ver={fmtVer}, model="{model}"',
    hdrAOk: '外層ヘッダ 0x000..0x01B が完全一致（UPD\\0, hdr_size=0x200, fmt_ver=0x200, MC801 16B）',
    verMismatch: '4 箇所の BCD バージョンが不一致: {list}',
    verInvalid: 'コンテナ BCD バージョンが不正: {bcd}（0 以外かつ各桁 0..9 が必須）',
    verHigher: 'コンテナ BCD バージョン {bcd} ({text})：公式 V2.9・解除済み機の双方で認識可能',
    verSameOrLower: 'コンテナ BCD バージョン {bcd} ({text} <= V2.9)：チャネル 4 復旧またはバージョン解除機向け',
    hdr20Bad: '危険なヘッダフラグ hdr[0x20..0x23]={val}（厳密に 0x00010004 が必須！u_type={uType}!=4 は校正保持を破壊し、bit17={forceErase} は全 NAND 消去を誘発）',
    hdr20Ok: '校正保持・消去フラグ hdr[0x20..0x23]=0x00010004 が完全一致（u_type=4 保持有効、bit17 全消去=0）',
    hdrBBad: '外層ヘッダ 0x024..0x03F が公式 V2.9 から逸脱（crc_alg={crcAlg}, rsv30={rsv30}, enc_alg={encAlg}, data_off={dataOff}, payload_len={payloadLen}）',
    hdrBOk: '外層ヘッダ 0x024..0x03F 全項目が完全一致（crc_alg=3, enc_alg=3, data_off=0x200, payload_len=0x0560EC00）',
    crcBad: '外層 CRC32 不一致: ヘッダ={stored}, 実測={calc}（ファイル破損）',
    crcOk: '外層 CRC32 検証合格 ({calc})',
    padOuterBad: '外層ヘッダ予約領域 0x044..0x1FF に非ゼロバイトあり（CRC32 保護範囲外）',
    padOuterOk: '外層ヘッダ予約領域 0x044..0x1FF はすべてゼロ',
    tblHdrBad: '内層テーブルヘッダ 0x2E0..0x2EB 異常: first_rel={firstRel}, total_len={totalLen}, count={count}（0x1400 / 0x0560D800 / 48 が必須）',
    tblHdrOk: '内層テーブルヘッダ 0x2E0..0x2EB が完全一致（first_rel=0x1400, total=0x0560D800, count=48）',
    padTailBad: 'コンポーネント表末尾パディング 0x142C..0x1600 に非ゼロバイトあり',
    padTailOk: 'コンポーネント表末尾パディング 0x142C..0x1600 はすべてゼロ',
    compNameBad: 'コンポーネント [{idx}] 12B 名称が公式 V2.9 から逸脱: got={got}（期待 "{name}"+NUL）',
    compRelBad: 'コンポーネント [{idx}] {name} rel_off が公式 V2.9 から逸脱: got={got}, expected={exp}',
    compSizeBad: 'コンポーネント [{idx}] {name} サイズが公式 V2.9 から逸脱: got={got}, expected={exp}',
    compFlashBad: '絶対禁止：コンポーネント [{idx}] {name} の NAND 書込先 flash_addr が改変されています！got={got}, expected={exp}',
    compEncBad: 'コンポーネント [{idx}] {name} 暗号化種別が公式 V2.9 から逸脱: enc={got}（期待 {exp}）',
    compRsvBad: 'コンポーネント [{idx}] {name} 予約フィールド rsv[16] が非ゼロ',
    compShaBad: 'コンポーネント [{idx}] {name} 復号平文 SHA-256 がテーブルと不一致（実機 0x068C71B4 で 0x80000066 エラー）',
    compMagicBad: '実行時ヘッダマジック破損 [{idx}] {name} ({label})！got={got}',
    modBoot: '絶対禁止：ブート/レイアウト領域 [{idx}] {name} が変更されています！復旧不能な文鎮化の恐れがあります！',
    modMcu: '絶対禁止：外部充電 MCU ファーム [{idx}] {name} が変更されています！NAND 書込前に外部 STM32 へ焼込まれチャネル 4 で復旧できません！',
    modCal: '絶対禁止：校正/ブート/DTB 領域 [{idx}] {name} が変更されています！',
    modPersist: '絶対禁止：機体・ユーザー永続 DB [{idx}] {name} が変更されています！',
    modRestrAllowed: '制限領域 [{idx}] {name} が変更されています（明示ホワイトリスト許可・実行時ヘッダ正常）',
    modRestrBlocked: '既定厳格ロック：制限領域 [{idx}] {name} がホワイトリスト未許可のまま変更されています！',
    metaAllOk: '48/48 コンポーネントの不変メタデータ（name[12] / rel_off / size / flash_addr / enc / rsv[16]）が公式 V2.9 と 100% 一致',
    shaAllOk: '48/48 コンポーネントの AES-5 復号平文 SHA-256 がコンテナ表と 100% 一致',
    magicAllOk: '全 {ok}/{total} 項目の実行時ヘッダマジック / LOAD テーブル正常',
    hardLockAllOk: '全 {count} 個の必須保護領域（ブート/校正/永続 DB/充電 MCU/DTB）が検証合格・0 バイト差分',
    compSummaryNone: 'なし（100% 純公式 V2.9）',
    compSummary: '公式 V2.9 完全一致: {stock}/48；変更あり: {list}',
    guardBad: 'アップデータ構造ガード不一致 {name} @ {va}: got={got}, expected={exp}',
    guardAllOk: '全 {count} 箇所の公式 V2.9 アップデータ構造ガード正常',
    protBad: 'コア保護領域が改変されています [{name}] ({lo}..{hi})！got={got}...',
    protAllOk: '全 {ok}/{total} 個の公式 V2.9 コア保護領域 ({bytes} B) が 0 バイト差分（起動・RTOS/IRQ・イベント 125・Phase C 校正保持・暗号/NAND/SD ドライバ・.data 完全）',
    gateStockInfo: '0x068C7274 は公式直通命令 41 98 64 23（外部サードパーティ機内ゲート未導入；汎用文鎮化防止検証は外部ゲートを必須としません）',
    gateStockFail: '外部機内ゲート未導入：0x068C7274 は公式直通命令 41 98 64 23（requireGate オプション有効）',
    gateCaveDirty: '予約領域 0x070F8000..0x070FA000 に 0xFF 以外のデータが存在します（残留データまたは領域衝突の可能性）',
    gateBadTarget: '0x068C7274 の分岐先が不正: {tgt}（予約領域 {cave} のみ許可）',
    gateUnknownPayload: '0x068C7274 が 0x070F8000 へ分岐していますが、既知ゲート指紋と SHA-256 が一致しません（破損または衝突）',
    gateTailDirty: '0x070F8000 ゲート予約領域の末尾 {lo}..{hi} に非 0xFF データあり',
    gateLegacyWarn: '既知の旧版外部ゲート [{id}] @ {tgt} ({size} B) を検出（外部ビルド済バイナリ；出所確認または v2 推奨）',
    gateMatchPass: '既知の外部機内ゲート [{id}] @ {tgt} ({size} B、SHA-256 一致・末尾正常；外部ツール lumix-s5-safe-updater 由来)',
    gateIllegalOp: '0x068C7274 の命令が不正: {hex}（公式 41986423 または正当な B.W 0x070F8000 のみ許可）',
    stockV29Warn: '未解除ファーム警告：100% 純公式 V2.9 ファームウェアです（ECDSA 0xD021 / UI 0xD100 / 更新 0xDA0B がすべて標準ロック状態；公式復旧に利用可能ですが、書き込み後は公式署名検証とバージョン制限に戻ります）',
    swEcdsaOk: '署名スイッチ解除済み: 0x068C704E=0xE023（ECDSA 無効化、コンポーネント別 SHA-256 維持）',
    swEcdsaStockWarn: 'ECDSA 検証は公式 0x068C704E=0xD021 のまま（安全に更新可能ですが、次回の非公式更新時は再度 RAM 解除が必要です）',
    swEcdsaBad: '署名スイッチ命令が不正: 0x068C704E={raw}（SHA-256 をスキップする 0xE021 や破損命令は禁止；0xE023 または公式 0xD021 のみ許可）',
    swUiOk: 'メニューバージョン制限解除済み: 0x0681E9A2=0xBF00（同版・ダウングレード認識可）',
    swUiStockWarn: 'メニューバージョン判定は公式 0x0681E9A2=0xD100 のまま（上位バージョンのみ認識）',
    swUiBad: 'メニューバージョン命令が不正: 0x0681E9A2={raw}（0xBF00 または公式 0xD100 のみ許可）',
    swUpdOk: 'アップデータバージョン制限解除済み: 0x06867D12=0xBF00（MC801 機種検証維持・自由昇降級可）',
    swUpdStockWarn: 'アップデータバージョン制限は公式 0x06867D12=0xDA0B のまま（同版再書込・ダウングレード制限あり）',
    swUpdBad: 'アップデータバージョン命令が不正: 0x06867D12={raw}（0xBF00 または公式 0xDA0B のみ許可）',
    swSubOk: 'レンズ/アクセサリ子ファームスイッチ正常: 0x0681E9DE={raw}',
    swSubBad: 'レンズ/アクセサリ子ファームスイッチ不正: 0x0681E9DE={raw}（公式 0xD009 または 0xE00A のみ許可；0xE009 はレンズ更新を破壊）',
    errNoFile: '検証するファームウェアファイルを選択してください。',
    errNotFound: 'ファームウェアファイルが見つかりません：{path}',
    errNotRegular: '選択されたパスは有効なファイルではありません。',
    errTooLarge: 'ファイルサイズが大きすぎます ({size} B)。200 MB 以下のファイルを選択してください。',
  },
};

function tr(lang, key, params) {
  const dict = MSG[lang] || MSG.zh;
  let text = dict[key] ?? MSG.zh[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}

// ---------------------------------------------------------------------------
// 5-Round AES-128-CBC T-Table decryption (matches Panasonic hardware decrypt)
// ---------------------------------------------------------------------------
const SBOX = new Uint8Array([
  0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,
  0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,
  0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,
  0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,
  0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,
  0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,
  0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,
  0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,
  0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,
  0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,
  0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,
  0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,
  0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,
  0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,
  0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,
  0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16,
]);
const INV_SBOX = new Uint8Array(256);
for (let i = 0; i < 256; i++) INV_SBOX[SBOX[i]] = i;
const RCON = [0x01, 0x02, 0x04, 0x08, 0x10];

function xtime(a) { return ((a << 1) ^ ((a & 0x80) ? 0x1b : 0)) & 0xff; }
function gmul(a, b) {
  let r = 0;
  for (let i = 0; i < 8; i++) {
    if (b & 1) r ^= a;
    a = xtime(a);
    b >>= 1;
  }
  return r;
}

const Td0 = new Uint32Array(256);
const Td1 = new Uint32Array(256);
const Td2 = new Uint32Array(256);
const Td3 = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  const inv = INV_SBOX[i];
  const e = gmul(inv, 0x0e), b = gmul(inv, 0x0b), d = gmul(inv, 0x0d), n = gmul(inv, 0x09);
  Td0[i] = ((e << 24) | (n << 16) | (d << 8) | b) >>> 0;
  Td1[i] = ((b << 24) | (e << 16) | (n << 8) | d) >>> 0;
  Td2[i] = ((d << 24) | (b << 16) | (e << 8) | n) >>> 0;
  Td3[i] = ((n << 24) | (d << 16) | (b << 8) | e) >>> 0;
}

function invMixWord(w) {
  const b0 = (w >>> 24) & 0xff, b1 = (w >>> 16) & 0xff, b2 = (w >>> 8) & 0xff, b3 = w & 0xff;
  return (((gmul(b0, 14) ^ gmul(b1, 11) ^ gmul(b2, 13) ^ gmul(b3, 9)) << 24) |
          ((gmul(b0, 9) ^ gmul(b1, 14) ^ gmul(b2, 11) ^ gmul(b3, 13)) << 16) |
          ((gmul(b0, 13) ^ gmul(b1, 9) ^ gmul(b2, 14) ^ gmul(b3, 11)) << 8) |
          (gmul(b0, 11) ^ gmul(b1, 13) ^ gmul(b2, 9) ^ gmul(b3, 14))) >>> 0;
}

function buildDecKeys5(keyBuf) {
  const rk = new Uint32Array(24);
  for (let i = 0; i < 4; i++) rk[i] = keyBuf.readUInt32BE(i * 4);
  for (let r = 0; r < 5; r++) {
    let t = rk[r * 4 + 3];
    t = ((SBOX[(t >>> 16) & 0xff] << 24) | (SBOX[(t >>> 8) & 0xff] << 16) | (SBOX[t & 0xff] << 8) | SBOX[(t >>> 24) & 0xff]) >>> 0;
    t = (t ^ (RCON[r] << 24)) >>> 0;
    rk[(r + 1) * 4 + 0] = (rk[r * 4 + 0] ^ t) >>> 0;
    rk[(r + 1) * 4 + 1] = (rk[r * 4 + 1] ^ rk[(r + 1) * 4 + 0]) >>> 0;
    rk[(r + 1) * 4 + 2] = (rk[r * 4 + 2] ^ rk[(r + 1) * 4 + 1]) >>> 0;
    rk[(r + 1) * 4 + 3] = (rk[r * 4 + 3] ^ rk[(r + 1) * 4 + 2]) >>> 0;
  }
  const drk = new Uint32Array(24);
  for (let i = 0; i < 4; i++) drk[i] = rk[20 + i];
  for (let r = 1; r <= 4; r++) {
    for (let i = 0; i < 4; i++) drk[r * 4 + i] = invMixWord(rk[(5 - r) * 4 + i]);
  }
  for (let i = 0; i < 4; i++) drk[20 + i] = rk[i];
  return drk;
}

const DEC_KEYS = buildDecKeys5(AES5_KEY);

function decryptAes5Cbc(raw, offset, size, ivBuf) {
  const out = Buffer.allocUnsafe(size);
  let p0 = ivBuf.readUInt32BE(0), p1 = ivBuf.readUInt32BE(4), p2 = ivBuf.readUInt32BE(8), p3 = ivBuf.readUInt32BE(12);
  for (let pos = 0; pos < size; pos += 16) {
    const o = offset + pos;
    const c0 = raw.readUInt32BE(o), c1 = raw.readUInt32BE(o + 4), c2 = raw.readUInt32BE(o + 8), c3 = raw.readUInt32BE(o + 12);
    let s0 = (c0 ^ DEC_KEYS[0]) >>> 0, s1 = (c1 ^ DEC_KEYS[1]) >>> 0, s2 = (c2 ^ DEC_KEYS[2]) >>> 0, s3 = (c3 ^ DEC_KEYS[3]) >>> 0;
    for (let r = 1; r <= 4; r++) {
      const b = r * 4;
      const t0 = (Td0[s0 >>> 24] ^ Td1[(s3 >>> 16) & 0xff] ^ Td2[(s2 >>> 8) & 0xff] ^ Td3[s1 & 0xff] ^ DEC_KEYS[b]) >>> 0;
      const t1 = (Td0[s1 >>> 24] ^ Td1[(s0 >>> 16) & 0xff] ^ Td2[(s3 >>> 8) & 0xff] ^ Td3[s2 & 0xff] ^ DEC_KEYS[b + 1]) >>> 0;
      const t2 = (Td0[s2 >>> 24] ^ Td1[(s1 >>> 16) & 0xff] ^ Td2[(s0 >>> 8) & 0xff] ^ Td3[s3 & 0xff] ^ DEC_KEYS[b + 2]) >>> 0;
      const t3 = (Td0[s3 >>> 24] ^ Td1[(s2 >>> 16) & 0xff] ^ Td2[(s1 >>> 8) & 0xff] ^ Td3[s0 & 0xff] ^ DEC_KEYS[b + 3]) >>> 0;
      s0 = t0; s1 = t1; s2 = t2; s3 = t3;
    }
    out.writeUInt32BE((((INV_SBOX[s0 >>> 24] << 24) | (INV_SBOX[(s3 >>> 16) & 0xff] << 16) | (INV_SBOX[(s2 >>> 8) & 0xff] << 8) | INV_SBOX[s1 & 0xff]) ^ DEC_KEYS[20] ^ p0) >>> 0, pos);
    out.writeUInt32BE((((INV_SBOX[s1 >>> 24] << 24) | (INV_SBOX[(s0 >>> 16) & 0xff] << 16) | (INV_SBOX[(s3 >>> 8) & 0xff] << 8) | INV_SBOX[s2 & 0xff]) ^ DEC_KEYS[21] ^ p1) >>> 0, pos + 4);
    out.writeUInt32BE((((INV_SBOX[s2 >>> 24] << 24) | (INV_SBOX[(s1 >>> 16) & 0xff] << 16) | (INV_SBOX[(s0 >>> 8) & 0xff] << 8) | INV_SBOX[s3 & 0xff]) ^ DEC_KEYS[22] ^ p2) >>> 0, pos + 8);
    out.writeUInt32BE((((INV_SBOX[s3 >>> 24] << 24) | (INV_SBOX[(s2 >>> 16) & 0xff] << 16) | (INV_SBOX[(s1 >>> 8) & 0xff] << 8) | INV_SBOX[s0 & 0xff]) ^ DEC_KEYS[23] ^ p3) >>> 0, pos + 12);
    p0 = c0; p1 = c1; p2 = c2; p3 = c3;
  }
  return out;
}

let crcTable = null;
function computeCrc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      crcTable[i] = c >>> 0;
    }
  }
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) crc = crcTable[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  return (~crc) >>> 0;
}

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
const hex32 = v => '0x' + (v >>> 0).toString(16).toUpperCase().padStart(8, '0');
const hex16 = v => '0x' + (v & 0xFFFF).toString(16).toUpperCase().padStart(4, '0');
const yieldEventLoop = () => new Promise(resolve => setImmediate(resolve));

function isAllByte(buf, byteVal) {
  for (let i = 0; i < buf.length; i++) if (buf[i] !== byteVal) return false;
  return true;
}
const isAllZero = buf => isAllByte(buf, 0);

function isValidBcd16(v) {
  if (v <= 0 || v > 0x9999) return false;
  for (let shift = 0; shift < 16; shift += 4) {
    if (((v >> shift) & 0xF) > 9) return false;
  }
  return true;
}

function formatBcd16(v) {
  const n3 = (v >> 12) & 0xF, n2 = (v >> 8) & 0xF, n1 = (v >> 4) & 0xF, n0 = v & 0xF;
  const maj = n3 ? `${n3}${n2}` : `${n2}`;
  return `V${maj}.${n1}${n0 ? '.' + n0 : ''}`;
}

function decodeThumbBranchW(va, hw1, hw2) {
  if ((hw1 & 0xF800) !== 0xF000 || (hw2 & 0xD000) !== 0x9000) return null;
  const s = (hw1 >> 10) & 1, j1 = (hw2 >> 13) & 1, j2 = (hw2 >> 11) & 1;
  const i1 = (1 ^ s ^ j1) & 1, i2 = (1 ^ s ^ j2) & 1;
  let disp = (s << 24) | (i1 << 23) | (i2 << 22) | ((hw1 & 0x3FF) << 12) | ((hw2 & 0x7FF) << 1);
  if (s) disp -= (1 << 25);
  return (va + 4 + disp) >>> 0;
}

function inspectProgramStage(progPlain, {
  requireGate = false,
  requireUnlockSwitches = false,
  allComponentsStock = false,
  lang = 'zh',
  record,
  summary,
}) {
  const t = (key, params) => tr(lang, key, params);

  let guardOk = true;
  for (const [va, expU16, gname] of V29_UPDATER_GUARDS) {
    const got = progPlain.readUInt16LE(va - PROG_BASE_LOW);
    if (got !== expU16) {
      record(2, 'fail', t('guardBad', { name: gname, va: hex32(va), got: hex16(got), exp: hex16(expU16) }));
      guardOk = false;
    }
  }
  if (guardOk) record(2, 'pass', t('guardAllOk', { count: V29_UPDATER_GUARDS.length }));

  let protectedOk = 0;
  let protectedBytes = 0;
  for (const reg of V29_PROTECTED_PROGRAM_REGIONS) {
    const slice = progPlain.subarray(reg.lo - PROG_BASE_LOW, reg.hi - PROG_BASE_LOW);
    protectedBytes += slice.length;
    const got = sha256(slice);
    if (got !== reg.sha256) {
      record(2, 'fail', t('protBad', { name: reg.name, lo: hex32(reg.lo), hi: hex32(reg.hi), got: got.slice(0, 16) }));
    } else {
      protectedOk++;
    }
  }
  summary.protectedRegionsOk = protectedOk;
  summary.protectedBytes = protectedBytes;
  if (protectedOk === V29_PROTECTED_PROGRAM_REGIONS.length) {
    record(2, 'pass', t('protAllOk', {
      ok: protectedOk,
      total: V29_PROTECTED_PROGRAM_REGIONS.length,
      bytes: protectedBytes.toLocaleString(),
    }));
  }

  const gateOff = 0x068C7274 - PROG_BASE_LOW;
  const caveStartOff = GATE_CAVE_VA - PROG_BASE_LOW;
  const caveEndOff = GATE_CAVE_LIMIT_VA - PROG_BASE_LOW;
  const gateHex = progPlain.subarray(gateOff, gateOff + 4).toString('hex');
  const caveIsAllFF = isAllByte(progPlain.subarray(caveStartOff, caveEndOff), 0xFF);

  if (gateHex === '41986423') {
    if (requireGate) {
      record(2, 'fail', t('gateStockFail'));
    } else {
      record(2, 'info', t('gateStockInfo'));
    }
    if (!caveIsAllFF) {
      record(2, 'warn', t('gateCaveDirty'));
    }
  } else {
    const hw1 = progPlain.readUInt16LE(gateOff);
    const hw2 = progPlain.readUInt16LE(gateOff + 2);
    const tgt = decodeThumbBranchW(0x068C7274, hw1, hw2);
    if (tgt === null) {
      record(2, 'fail', t('gateIllegalOp', { hex: gateHex }));
    } else if (tgt !== GATE_CAVE_VA) {
      record(2, 'fail', t('gateBadTarget', { tgt: hex32(tgt), cave: hex32(GATE_CAVE_VA) }));
    } else {
      const matchedGate = KNOWN_GATES.find(g => (
        caveStartOff + g.size <= progPlain.length &&
        sha256(progPlain.subarray(caveStartOff, caveStartOff + g.size)) === g.sha256
      ));
      if (!matchedGate) {
        record(2, 'fail', t('gateUnknownPayload'));
      } else if (!isAllByte(progPlain.subarray(caveStartOff + matchedGate.size, caveEndOff), 0xFF)) {
        record(2, 'fail', t('gateTailDirty', { lo: hex32(GATE_CAVE_VA + matchedGate.size), hi: hex32(GATE_CAVE_LIMIT_VA) }));
      } else {
        summary.hasInCameraGate = true;
        summary.inCameraGateTarget = hex32(tgt);
        summary.inCameraGateId = matchedGate.id;
        if (matchedGate.legacy) {
          record(2, 'warn', t('gateLegacyWarn', { id: matchedGate.id, tgt: hex32(tgt), size: matchedGate.size }));
        } else {
          record(2, 'pass', t('gateMatchPass', { id: matchedGate.id, tgt: hex32(tgt), size: matchedGate.size }));
        }
      }
    }
  }

  const u16At = va => progPlain.readUInt16LE(va - PROG_BASE_LOW);
  const vEcdsa = u16At(0x068C704E);
  const vUiBtn = u16At(0x0681E9A2);
  const vUpdVer = u16At(0x06867D12);
  const vSubVer = u16At(0x0681E9DE);

  const ecdsaState = vEcdsa === SWITCH_UNLOCKED.ecdsa ? 'unlocked' : vEcdsa === SWITCH_STOCK.ecdsa ? 'stock' : 'invalid';
  const uiBtnState = vUiBtn === SWITCH_UNLOCKED.uiBtn ? 'unlocked' : vUiBtn === SWITCH_STOCK.uiBtn ? 'stock' : 'invalid';
  const updVerState = vUpdVer === SWITCH_UNLOCKED.updVer ? 'unlocked' : vUpdVer === SWITCH_STOCK.updVer ? 'stock' : 'invalid';
  const subVerState = vSubVer === SWITCH_UNLOCKED.subVer ? 'unlocked' : vSubVer === SWITCH_STOCK.subVer ? 'stock' : 'invalid';

  const isPureStockProgram = allComponentsStock
    && (!summary.versionBcd || summary.versionBcd === '0x0290')
    && gateHex === '41986423'
    && caveIsAllFF
    && ecdsaState === 'stock'
    && uiBtnState === 'stock'
    && updVerState === 'stock'
    && subVerState === 'stock';

  summary.isStockV29 = isPureStockProgram;
  summary.switches = {
    ecdsa: {
      addr: '0x068C704E',
      raw: hex16(vEcdsa),
      expected: '0xE023',
      stock: '0xD021',
      state: ecdsaState,
      ok: ecdsaState === 'unlocked' || (ecdsaState === 'stock' && !requireUnlockSwitches),
    },
    uiBtn: {
      addr: '0x0681E9A2',
      raw: hex16(vUiBtn),
      expected: '0xBF00',
      stock: '0xD100',
      state: uiBtnState,
      ok: uiBtnState === 'unlocked' || (uiBtnState === 'stock' && !requireUnlockSwitches),
    },
    updVer: {
      addr: '0x06867D12',
      raw: hex16(vUpdVer),
      expected: '0xBF00',
      stock: '0xDA0B',
      state: updVerState,
      ok: updVerState === 'unlocked' || (updVerState === 'stock' && !requireUnlockSwitches),
    },
    subVer: {
      addr: '0x0681E9DE',
      raw: hex16(vSubVer),
      allowed: ['0xD009', '0xE00A'],
      state: subVerState,
      ok: subVerState !== 'invalid',
    },
  };

  if (isPureStockProgram) {
    record(2, requireUnlockSwitches ? 'fail' : 'warn', t('stockV29Warn'));
    record(2, 'pass', t('swSubOk', { raw: hex16(vSubVer) }));
    return;
  }

  if (ecdsaState === 'unlocked') {
    record(2, 'pass', t('swEcdsaOk'));
  } else if (ecdsaState === 'stock') {
    record(2, requireUnlockSwitches ? 'fail' : 'warn', t('swEcdsaStockWarn'));
  } else {
    record(2, 'fail', t('swEcdsaBad', { raw: hex16(vEcdsa) }));
  }

  if (uiBtnState === 'unlocked') {
    record(2, 'pass', t('swUiOk'));
  } else if (uiBtnState === 'stock') {
    record(2, requireUnlockSwitches ? 'fail' : 'warn', t('swUiStockWarn'));
  } else {
    record(2, 'fail', t('swUiBad', { raw: hex16(vUiBtn) }));
  }

  if (updVerState === 'unlocked') {
    record(2, 'pass', t('swUpdOk'));
  } else if (updVerState === 'stock') {
    record(2, requireUnlockSwitches ? 'fail' : 'warn', t('swUpdStockWarn'));
  } else {
    record(2, 'fail', t('swUpdBad', { raw: hex16(vUpdVer) }));
  }

  if (subVerState === 'invalid') {
    record(2, 'fail', t('swSubBad', { raw: hex16(vSubVer) }));
  } else {
    record(2, 'pass', t('swSubOk', { raw: hex16(vSubVer) }));
  }
}

async function verifyFirmwareBuffer(
  raw,
  {
    strict = false,
    requireGate = false,
    requireUnlockSwitches = false,
    allowPartitions = [],
    lang = 'zh',
    fileName = '',
    filePath = '',
  } = {},
) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  const t0 = Date.now();
  const fileSha256 = sha256(buf);
  const t = (key, params) => tr(lang, key, params);
  const allowSet = new Set(
    (Array.isArray(allowPartitions) ? allowPartitions : [])
      .map(s => String(s || '').trim())
      .filter(Boolean),
  );

  const stages = [
    { id: 'container', title: t('stage1'), checks: [] },
    { id: 'components', title: t('stage2'), checks: [] },
    { id: 'program', title: t('stage3'), checks: [] },
  ];

  const failures = [];
  const warnings = [];
  let passCount = 0;
  let infoCount = 0;

  function record(stageIdx, status, message) {
    stages[stageIdx].checks.push({ status, message });
    if (status === 'fail') failures.push(message);
    else if (status === 'warn') warnings.push(message);
    else if (status === 'pass') passCount++;
    else infoCount++;
  }

  const summary = {
    model: '',
    versionBcd: null,
    versionText: '',
    crc32: null,
    stockCount: 0,
    totalComponents: COMPONENT_COUNT,
    modifiedComponents: [],
    isStockV29: false,
    imageKind: 'unsafe',
    hasInCameraGate: false,
    inCameraGateTarget: null,
    inCameraGateId: null,
    requireGate: !!requireGate,
    allowNoGate: !requireGate,
    allowPartitions: [...allowSet],
    switches: { ecdsa: null, uiBtn: null, updVer: null, subVer: null },
    protectedRegionsOk: 0,
    protectedRegionsTotal: V29_PROTECTED_PROGRAM_REGIONS.length,
    protectedBytes: 0,
  };

  function buildResult() {
    const elapsedMs = Date.now() - t0;
    const failed = failures.length > 0 || (strict && warnings.length > 0);
    summary.imageKind = failed
      ? 'unsafe'
      : summary.isStockV29
        ? 'stock-v29'
        : summary.hasInCameraGate
          ? 'custom-gated'
          : 'custom-safe';
    return {
      ok: true,
      safe: !failed,
      strict: !!strict,
      requireGate: !!requireGate,
      allowNoGate: !requireGate,
      verdict: failed ? 'DO_NOT_FLASH' : 'SAFE_TO_FLASH',
      elapsedMs,
      file: {
        path: filePath,
        name: fileName || (filePath ? path.basename(filePath) : ''),
        size: buf.length,
        expectedSize: EXPECTED_FILE_SIZE,
        sha256: fileSha256,
      },
      summary: {
        ...summary,
        failCount: failures.length,
        warnCount: warnings.length,
        infoCount,
        passCount,
      },
      stages: stages.filter(stage => stage.checks.length > 0),
      failures,
      warnings,
    };
  }

  const compByName = new Map(V29_STOCK_COMPONENTS.map(c => [c.name, c]));
  for (const pname of allowSet) {
    const spec = compByName.get(pname);
    if (!spec) {
      record(1, 'fail', t('wlUnknown', { name: pname }));
    } else if (HARD_LOCK_TYPES.has(spec.lock)) {
      record(1, 'fail', t('wlHardLock', { idx: spec.idx, name: spec.name, lock: spec.lock }));
    } else if (spec.lock === 'CORE') {
      record(1, 'fail', t('wlCore', { idx: spec.idx, name: spec.name }));
    }
  }

  // -------------------------------------------------------------------------
  // Stage 1: Full UPD Container Header Lock, Calibration Flags & Outer CRC32
  // -------------------------------------------------------------------------
  if (buf.length !== EXPECTED_FILE_SIZE) {
    record(0, 'fail', t('sizeBad', { got: buf.length.toLocaleString(), exp: EXPECTED_FILE_SIZE.toLocaleString() }));
    return buildResult();
  }
  record(0, 'pass', t('sizeOk', { exp: EXPECTED_FILE_SIZE.toLocaleString() }));

  if (!buf.subarray(0x000, 0x040).equals(buf.subarray(0x2A0, 0x2E0))) {
    record(0, 'fail', t('hdrMismatch'));
  } else {
    record(0, 'pass', t('hdrMatch'));
  }

  const model = buf.subarray(0x00C, 0x01C).toString('ascii').split('\0')[0];
  summary.model = model;
  if (!buf.subarray(0x000, 0x01C).equals(STOCK_HDR_A_28B)) {
    const magic = buf.subarray(0, 4).toString('ascii');
    const hdrSz = buf.readUInt32LE(0x04);
    const fmtVer = buf.readUInt32LE(0x08);
    record(0, 'fail', t('hdrABad', { magic, hdrSz: hex32(hdrSz), fmtVer: hex32(fmtVer), model }));
  } else {
    record(0, 'pass', t('hdrAOk'));
  }

  const verFields = [0x01C, 0x01E, 0x2BC, 0x2BE].map(o => buf.readUInt16LE(o));
  if (new Set(verFields).size !== 1) {
    record(0, 'fail', t('verMismatch', { list: verFields.map(hex16).join(', ') }));
  } else {
    const v = verFields[0];
    summary.versionBcd = hex16(v);
    if (!isValidBcd16(v)) {
      summary.versionText = 'INVALID';
      record(0, 'fail', t('verInvalid', { bcd: hex16(v) }));
    } else {
      summary.versionText = formatBcd16(v);
      if (v > 0x0290) {
        record(0, 'pass', t('verHigher', { bcd: hex16(v), text: summary.versionText }));
      } else {
        record(0, 'info', t('verSameOrLower', { bcd: hex16(v), text: summary.versionText }));
      }
    }
  }

  const hdr20u32 = buf.readUInt32LE(0x20);
  if (hdr20u32 !== 0x00010004) {
    const uType = hdr20u32 & 0x0F;
    const forceErase = (hdr20u32 >>> 17) & 1;
    record(0, 'fail', t('hdr20Bad', { val: hex32(hdr20u32), uType, forceErase }));
  } else {
    record(0, 'pass', t('hdr20Ok'));
  }

  if (!buf.subarray(0x024, 0x040).equals(STOCK_HDR_B_32B.subarray(4))) {
    record(0, 'fail', t('hdrBBad', {
      crcAlg: buf.readUInt32LE(0x2C),
      rsv30: buf.readUInt32LE(0x30),
      encAlg: buf.readUInt32LE(0x34),
      dataOff: hex32(buf.readUInt32LE(0x38)),
      payloadLen: hex32(buf.readUInt32LE(0x3C)),
    }));
  } else {
    record(0, 'pass', t('hdrBOk'));
  }

  const storedCrc = buf.readUInt32LE(0x40);
  const calcCrc = computeCrc32(buf.subarray(0x200));
  summary.crc32 = hex32(calcCrc);
  if (storedCrc !== calcCrc) {
    record(0, 'fail', t('crcBad', { stored: hex32(storedCrc), calc: hex32(calcCrc) }));
  } else {
    record(0, 'pass', t('crcOk', { calc: hex32(calcCrc) }));
  }

  if (!isAllZero(buf.subarray(0x044, 0x200))) {
    record(0, 'fail', t('padOuterBad'));
  } else {
    record(0, 'pass', t('padOuterOk'));
  }

  const firstRelOff = buf.readUInt32LE(0x2E0);
  const dataTotalLen = buf.readUInt32LE(0x2E4);
  const entryCount = buf.readUInt32LE(0x2E8);
  if (firstRelOff !== EXPECTED_FIRST_REL_OFF || dataTotalLen !== EXPECTED_DATA_TOTAL_LEN || entryCount !== COMPONENT_COUNT) {
    record(0, 'fail', t('tblHdrBad', { firstRel: hex32(firstRelOff), totalLen: hex32(dataTotalLen), count: entryCount }));
  } else {
    record(0, 'pass', t('tblHdrOk'));
  }

  if (!isAllZero(buf.subarray(0x142C, 0x1600))) {
    record(0, 'fail', t('padTailBad'));
  } else {
    record(0, 'pass', t('padTailOk'));
  }

  await yieldEventLoop();

  // -------------------------------------------------------------------------
  // Stage 2: All 48 Components Metadata Lock, Decrypt, SHA-256 & Strict Locks
  // -------------------------------------------------------------------------
  let stockCount = 0;
  let shaTableOk = 0;
  let metaOk = 0;
  let magicOk = 0;
  let hardLockOk = 0;
  const modified = [];
  let progPlain = null;

  for (let i = 0; i < COMPONENT_COUNT; i++) {
    const spec = V29_STOCK_COMPONENTS[i];
    const o = TABLE_BASE + i * ENTRY_SIZE;
    const rawNameBuf = buf.subarray(o, o + 12);
    const expNameBuf = Buffer.alloc(12, 0);
    expNameBuf.write(spec.name, 0, 'ascii');
    const relOff = buf.readUInt32LE(o + 0x0C);
    const size = buf.readUInt32LE(o + 0x10);
    const flashAddr = buf.readUInt32LE(o + 0x14);
    const enc = buf.readUInt32LE(o + 0x18);
    const tblSha = buf.subarray(o + 0x1C, o + 0x3C).toString('hex');
    const iv = buf.subarray(o + 0x3C, o + 0x4C);
    const rsv = buf.subarray(o + 0x4C, o + 0x5C);
    const off = relOff + DATA_BASE;

    let entryMetaGood = true;
    if (!rawNameBuf.equals(expNameBuf)) {
      record(1, 'fail', t('compNameBad', { idx: i, got: rawNameBuf.toString('hex'), name: spec.name }));
      entryMetaGood = false;
    }
    if (relOff !== spec.relOff) {
      record(1, 'fail', t('compRelBad', { idx: i, name: spec.name, got: hex32(relOff), exp: hex32(spec.relOff) }));
      entryMetaGood = false;
    }
    if (size !== spec.bytes) {
      record(1, 'fail', t('compSizeBad', { idx: i, name: spec.name, got: size, exp: spec.bytes }));
      entryMetaGood = false;
    }
    if (flashAddr !== spec.flashAddr) {
      record(1, 'fail', t('compFlashBad', { idx: i, name: spec.name, got: hex32(flashAddr), exp: hex32(spec.flashAddr) }));
      entryMetaGood = false;
    }
    if (enc !== spec.enc) {
      record(1, 'fail', t('compEncBad', { idx: i, name: spec.name, got: enc, exp: spec.enc }));
      entryMetaGood = false;
    }
    if (!isAllZero(rsv)) {
      record(1, 'fail', t('compRsvBad', { idx: i, name: spec.name }));
      entryMetaGood = false;
    }
    if (!entryMetaGood) continue;
    metaOk++;

    const plain = (enc === 3 && size > 0) ? decryptAes5Cbc(buf, off, size, iv) : buf.subarray(off, off + size);
    const gotSha = sha256(plain);

    if (gotSha !== tblSha) {
      record(1, 'fail', t('compShaBad', { idx: i, name: spec.name }));
      continue;
    }
    shaTableOk++;

    const magicSpec = V29_PARTITION_MAGIC_CHECKS.get(i);
    if (magicSpec) {
      const slice = plain.subarray(magicSpec.off, magicSpec.off + magicSpec.bytes.length);
      if (!slice.equals(magicSpec.bytes)) {
        record(1, 'fail', t('compMagicBad', { idx: i, name: spec.name, label: magicSpec.label, got: slice.toString('hex') }));
      } else {
        magicOk++;
      }
    }

    if (i === 3) progPlain = plain;

    if (gotSha === spec.sha256) {
      stockCount++;
      if (HARD_LOCK_TYPES.has(spec.lock)) hardLockOk++;
    } else {
      modified.push({ idx: i, name: spec.name, lock: spec.lock, sha256: gotSha });
      if (spec.lock === 'BOOT') {
        record(1, 'fail', t('modBoot', { idx: i, name: spec.name }));
      } else if (spec.lock === 'HW_MCU') {
        record(1, 'fail', t('modMcu', { idx: i, name: spec.name }));
      } else if (spec.lock === 'HW_CAL') {
        record(1, 'fail', t('modCal', { idx: i, name: spec.name }));
      } else if (spec.lock === 'PERSIST_DB') {
        record(1, 'fail', t('modPersist', { idx: i, name: spec.name }));
      } else if (spec.lock === 'RESTRICTED') {
        if (allowSet.has(spec.name)) {
          record(1, 'info', t('modRestrAllowed', { idx: i, name: spec.name }));
        } else {
          record(1, 'fail', t('modRestrBlocked', { idx: i, name: spec.name }));
        }
      }
    }

    if (size >= 1048576) await yieldEventLoop();
  }

  summary.stockCount = stockCount;
  summary.modifiedComponents = modified;

  if (metaOk === COMPONENT_COUNT) {
    record(1, 'pass', t('metaAllOk'));
  }
  if (shaTableOk === COMPONENT_COUNT) {
    record(1, 'pass', t('shaAllOk'));
  }
  if (magicOk === V29_PARTITION_MAGIC_CHECKS.size) {
    record(1, 'pass', t('magicAllOk', { ok: magicOk, total: V29_PARTITION_MAGIC_CHECKS.size }));
  }
  if (hardLockOk === HARD_LOCK_COUNT) {
    record(1, 'pass', t('hardLockAllOk', { count: HARD_LOCK_COUNT }));
  }
  record(1, 'info', t('compSummary', {
    stock: stockCount,
    list: modified.length === 0 ? t('compSummaryNone') : modified.map(m => `[${m.idx}]${m.name}`).join(', '),
  }));

  // -------------------------------------------------------------------------
  // Stage 3: 03_program.bin 47 Protected Regions, Gate & Switch Policy
  // -------------------------------------------------------------------------
  if (progPlain) {
    const allComponentsStock = failures.length === 0
      && metaOk === COMPONENT_COUNT
      && shaTableOk === COMPONENT_COUNT
      && magicOk === V29_PARTITION_MAGIC_CHECKS.size
      && stockCount === COMPONENT_COUNT
      && modified.length === 0;
    inspectProgramStage(progPlain, {
      requireGate,
      requireUnlockSwitches,
      allComponentsStock,
      lang,
      record,
      summary,
    });
  }

  return buildResult();
}

async function verifyFirmwareFile(
  filePath,
  {
    strict = false,
    requireGate = false,
    requireUnlockSwitches = false,
    allowPartitions = [],
    lang = 'zh',
  } = {},
) {
  const t = (key, params) => tr(lang, key, params);
  if (typeof filePath !== 'string' || !filePath.trim()) {
    return { ok: false, error: t('errNoFile') };
  }
  const resolved = path.resolve(filePath);
  let stat;
  try {
    stat = await fs.promises.stat(resolved);
  } catch {
    return { ok: false, error: t('errNotFound', { path: resolved }) };
  }
  if (!stat.isFile()) {
    return { ok: false, error: t('errNotRegular') };
  }
  if (stat.size > MAX_READ_SIZE) {
    return { ok: false, error: t('errTooLarge', { size: stat.size.toLocaleString() }) };
  }
  const raw = await fs.promises.readFile(resolved);
  return verifyFirmwareBuffer(raw, {
    strict,
    requireGate,
    requireUnlockSwitches,
    allowPartitions,
    lang,
    fileName: path.basename(resolved),
    filePath: resolved,
  });
}

module.exports = {
  EXPECTED_MODEL,
  EXPECTED_FILE_SIZE,
  COMPONENT_COUNT,
  HARD_LOCK_COUNT,
  STOCK_HDR_A_28B,
  STOCK_HDR_B_32B,
  KNOWN_GATES,
  HARD_LOCK_TYPES,
  V29_STOCK_COMPONENTS,
  V29_ENC2_INDICES,
  V29_PARTITION_MAGIC_CHECKS,
  V29_PROTECTED_PROGRAM_REGIONS,
  V29_UPDATER_GUARDS,
  SWITCH_STOCK,
  SWITCH_UNLOCKED,
  decryptAes5Cbc,
  computeCrc32,
  decodeThumbBranchW,
  inspectProgramStage,
  verifyFirmwareBuffer,
  verifyFirmwareFile,
};
