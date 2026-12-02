package tools.lumix.mobile;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.text.NumberFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.zip.CRC32;

/**
 * Panasonic Lumix DC-S5 (MC801) Official V2.9 Safe Update & Anti-Brick Verifier (Android Native).
 *
 * Mirrors app/firmware-safety.js 1:1 while streaming the 90 MiB UPD container in a single forward pass
 * (~17 MiB peak heap) so verification runs quickly and never OOMs on mobile devices.
 */
public final class FirmwareSafety {
    public static final String EXPECTED_MODEL = "MC801";
    public static final int EXPECTED_FILE_SIZE = 90238464;
    public static final long MAX_READ_SIZE = 200L * 1024L * 1024L;
    public static final int TABLE_BASE = 0x2EC;
    public static final int ENTRY_SIZE = 0x5C;
    public static final int DATA_BASE = 0x200;
    public static final int HEADER_PREFIX_SIZE = 0x1600;
    public static final int COMPONENT_COUNT = 48;
    public static final long PROG_BASE_LOW = 0x06280000L;
    public static final long GATE_CAVE_VA = 0x070F8000L;
    public static final long GATE_CAVE_LIMIT_VA = 0x070FA000L;
    public static final long EXPECTED_FIRST_REL_OFF = 0x00001400L;
    public static final long EXPECTED_DATA_TOTAL_LEN = 0x0560D800L;

    public static final int SWITCH_STOCK_ECDSA = 0xD021;
    public static final int SWITCH_STOCK_UI_BTN = 0xD100;
    public static final int SWITCH_STOCK_UPD_VER = 0xDA0B;
    public static final int SWITCH_STOCK_SUB_VER = 0xD009;

    public static final int SWITCH_UNLOCKED_ECDSA = 0xE023;
    public static final int SWITCH_UNLOCKED_UI_BTN = 0xBF00;
    public static final int SWITCH_UNLOCKED_UPD_VER = 0xBF00;
    public static final int SWITCH_UNLOCKED_SUB_VER = 0xE00A;

    private static final byte[] AES5_KEY = LumixProtocol.fromHex("194364775255595d04e48de2b15e5c2c");
    private static final byte[] STOCK_HDR_A_28B = LumixProtocol.fromHex("5550440000020000000200004d433830310000000000000000000000");
    private static final byte[] STOCK_HDR_B_32B = LumixProtocol.fromHex("0400010050141007000000000300000000000000030000000002000000ec6005");

    private static final Set<String> HARD_LOCK_TYPES = new HashSet<>(Arrays.asList("BOOT", "HW_CAL", "HW_MCU", "PERSIST_DB"));

    public static final class GateSpec {
        public final String id;
        public final int size;
        public final String sha256;
        public final boolean legacy;

        GateSpec(String id, int size, String sha256, boolean legacy) {
            this.id = id;
            this.size = size;
            this.sha256 = sha256;
            this.legacy = legacy;
        }
    }

    public static final GateSpec[] KNOWN_GATES = {
            new GateSpec("v2", 5144, "ef2559ce686d67843234b2c1ea8f4ebaf6a0fe452d1588df4466b4073b4951e1", false),
            new GateSpec("v1-legacy", 1340, "7633946aebd3b5dc166708b5920f52f97b685f8ba005a208f469c83fb3a990f1", true),
    };

    public static final class ComponentSpec {
        public final int idx;
        public final String name;
        public final long relOff;
        public final int bytes;
        public final long flashAddr;
        public final int enc;
        public final String lock;
        public final String sha256;

        ComponentSpec(int idx, String name, long relOff, int bytes, long flashAddr, int enc, String lock, String sha256) {
            this.idx = idx;
            this.name = name;
            this.relOff = relOff;
            this.bytes = bytes;
            this.flashAddr = flashAddr;
            this.enc = enc;
            this.lock = lock;
            this.sha256 = sha256;
        }
    }

    public static final ComponentSpec[] V29_STOCK_COMPONENTS = {
            new ComponentSpec(0,  "loader1",     0x00001400L,     4096, 0x00000000L, 3, "BOOT",       "e009d688fb152a70d90fb4df88705b29f441e3dc50c57e4ea1fddf1a49c19d32"),
            new ComponentSpec(1,  "loader2",     0x00002400L,    38912, 0x00001000L, 3, "BOOT",       "4a925f2e019310a9a8f2029df652cc7a5e93be5fb8ee4b6b29c6c6d3805cea85"),
            new ComponentSpec(2,  "loader3",     0x0000BC00L,    49152, 0x0000A800L, 3, "BOOT",       "67d44d7c2bb2091b7a56ca5118345e0ee604e6b2c6c31769cd6de06ae752d838"),
            new ComponentSpec(3,  "program",     0x00017C00L, 16674816, 0x00080000L, 3, "CORE",       "fc496d62a91f6e9b1b84807183bb805bc546c9105d2938546b58a66ad9d132fe"),
            new ComponentSpec(4,  "storage",     0x00FFEC00L,        0, 0x01240000L, 2, "BOOT",       "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
            new ComponentSpec(5,  "postboot1",   0x00FFEC00L,  4718592, 0x01240000L, 3, "RESTRICTED", "e14b32e80c50d52e39edd6f7b725aba34b9f0a4ee12ad38987593f5cc8a8ec5f"),
            new ComponentSpec(6,  "postboot2",   0x0147EC00L,   131072, 0x016C0000L, 3, "HW_CAL",     "76a627dc813626668f242f3da0001e9c7df6cb6983a68093951b42d4b8a81284"),
            new ComponentSpec(7,  "postboot3",   0x0149EC00L,  8257536, 0x016E0000L, 3, "RESTRICTED", "435f3b6a4f2f3368107885025dc698acc333f6f048875727bed25b93d49b4dbc"),
            new ComponentSpec(8,  "postboot4",   0x01C7EC00L,   131072, 0x01EC0000L, 3, "HW_CAL",     "a328d5508102bdb141469c4b6a6dc84b584f14dfbc34cfde54d5837a4f42f444"),
            new ComponentSpec(9,  "postboot5",   0x01C9EC00L,   917504, 0x01EE0000L, 3, "RESTRICTED", "8912a67ac38cba6edd4f15810322dd0142f3497c20cb077dbfaa203001896286"),
            new ComponentSpec(10, "dram_sleep",  0x01D7EC00L,     6144, 0x01FC0000L, 3, "HW_CAL",     "d2bc9022b49fd9bfd908e5e95039604ab925d143b568ffc2964ed0355681bbee"),
            new ComponentSpec(11, "eep_ow_a",    0x01D80400L,   131072, 0x01FE0000L, 3, "HW_CAL",     "6c4be51bd4c8fb00919ba3460313f31ea2f69bbc107ec4ce5f26ec1ab44ed013"),
            new ComponentSpec(12, "eep_ow_b",    0x01DA0400L,   131072, 0x02000000L, 3, "HW_CAL",     "6c4be51bd4c8fb00919ba3460313f31ea2f69bbc107ec4ce5f26ec1ab44ed013"),
            new ComponentSpec(13, "eep_adj",     0x01DC0400L,   131072, 0x02020000L, 3, "HW_CAL",     "3a611abac2442339574ace1c359b801de15ba2c0c5cde42ed4471597505d204b"),
            new ComponentSpec(14, "eep_fix",     0x01DE0400L,   131072, 0x02040000L, 3, "HW_CAL",     "725b5876e98704a75d0395cb97bf7e68d4e1a2ef5014b30ea5990792074e5d04"),
            new ComponentSpec(15, "eep_act_a",   0x01E00400L,     2048, 0x02060000L, 3, "HW_CAL",     "59aa79d1fdaa9ed58e3eb53b3bad24ca7301ad21fd2f967af4ec8a7c518ecf4a"),
            new ComponentSpec(16, "eep_act_b",   0x01E00C00L,     2048, 0x02080000L, 3, "HW_CAL",     "59aa79d1fdaa9ed58e3eb53b3bad24ca7301ad21fd2f967af4ec8a7c518ecf4a"),
            new ComponentSpec(17, "history",     0x01E01400L,   262144, 0x020A0000L, 2, "PERSIST_DB", "8a39d2abd3999ab73c34db2476849cddf303ce389b35826850f9a700589b4a90"),
            new ComponentSpec(18, "lens_hist",   0x01E41400L,   393216, 0x020E0000L, 2, "PERSIST_DB", "a6619f482fee91a315f76cdcd8705d39b6ce11077c435ccc696142e130c27762"),
            new ComponentSpec(19, "music",       0x01EA1400L,  3538944, 0x02140000L, 3, "RESTRICTED", "5dcc34ae10f9d7be2150752d7fbf4e7bae58d585ea3b3eeff93e985cf557c723"),
            new ComponentSpec(20, "osdover",     0x02201400L, 10485760, 0x024A0000L, 3, "RESTRICTED", "f0305598ea9cac9ba916e5a8a6d0c4f62aad590f181b1908937676743ac15ab8"),
            new ComponentSpec(21, "osddata",     0x02C01400L, 11010048, 0x02EA0000L, 3, "RESTRICTED", "9581b1d535c8f3eb20f5f51d7d33c4c5e4106a3024c0ba7bf2b231a480e29f5b"),
            new ComponentSpec(22, "fileinfo",    0x03681400L,   917504, 0x03920000L, 2, "PERSIST_DB", "03cdeacb6a286652f8b3a2e4a6d6a3f81d4952762eb12b1659338722c7ab4a5b"),
            new ComponentSpec(23, "ninsho_db",   0x03761400L,   655360, 0x03A00000L, 2, "PERSIST_DB", "ff6335069b6e140eb47149d847aea80bf7e2b06bd80ae9708aa382efb3ae21ee"),
            new ComponentSpec(24, "koutei_kao",  0x03801400L,   114688, 0x03AA0000L, 3, "HW_CAL",     "0fb19aef2e26fbb568abce93c300cb41b2754c6e309726c880fd11c2a1f7776d"),
            new ComponentSpec(25, "wifi_info",   0x0381D400L,   131072, 0x03AC0000L, 2, "PERSIST_DB", "fa43239bcee7b97ca62f007cc68487560a39e19f74f3dde7486db3f98df8e471"),
            new ComponentSpec(26, "menu_save",   0x0383D400L,   131072, 0x03AE0000L, 2, "PERSIST_DB", "b5a41c3758763bbec72769fab4a2533bf2db0b6312d93d25a695f9e4b9e02260"),
            new ComponentSpec(27, "zboot",       0x0385D400L,     2048, 0x03B00000L, 3, "HW_CAL",     "014dad699b15c269e9905ccfbffe1f73963bbef1301298ba230bb9cf8b34fd9f"),
            new ComponentSpec(28, "dtb",         0x0385DC00L,     4096, 0x03B00800L, 3, "HW_CAL",     "f1a4d16edaadbda1940fa95994acd5d69a3e90f5c25daaa68c7151535df8e188"),
            new ComponentSpec(29, "zimage",      0x0385EC00L,  2621440, 0x03B20000L, 3, "RESTRICTED", "72b6633d7f20009c5067af6faa5549d52a581c4a55915695e616d666220f7ef0"),
            new ComponentSpec(30, "rootfs1",     0x03ADEC00L,  3145728, 0x03DA0000L, 3, "RESTRICTED", "4a41552e007d5048e32c542899324935c762ae8583b818712cb78b028ba49bf0"),
            new ComponentSpec(31, "rootfs2",     0x03DDEC00L, 10485760, 0x040A0000L, 3, "RESTRICTED", "4121e7d7503c68d108453ece3016553f5d1ec90cf7bcc79aaf5e3b4234147215"),
            new ComponentSpec(32, "usbcharge",   0x047DEC00L,   131072, 0x04AA0000L, 3, "HW_MCU",     "fc6d177cdc31bd35c45e964617eda6c630423657c89794bccaaff2cbd31a89a7"),
            new ComponentSpec(33, "ipu_data",    0x047FEC00L,   262144, 0x04AC0000L, 3, "RESTRICTED", "8a39d2abd3999ab73c34db2476849cddf303ce389b35826850f9a700589b4a90"),
            new ComponentSpec(34, "ipu_code",    0x0483EC00L,    65536, 0x04B00000L, 3, "RESTRICTED", "c8958782feff19752e0b81122b79f742d06d102343f08a2101fa4e8b1e2f572c"),
            new ComponentSpec(35, "rc_data",     0x0484EC00L,   262144, 0x04B20000L, 3, "RESTRICTED", "736424438c98bbe9fde213cc237c09aff94003fa1b62bf39d80bf7a854eda718"),
            new ComponentSpec(36, "rc_code",     0x0488EC00L,    65536, 0x04B60000L, 3, "RESTRICTED", "fc306a4463c9784a2f8f7f16f473bacc6f75ae0f49a69357c8d6c2cd805918c2"),
            new ComponentSpec(37, "nr_data",     0x0489EC00L,   262144, 0x04B80000L, 3, "RESTRICTED", "e235e38856489970ba0cff0a6128391b7e56aa0f13f65ca06d2f2ce9b96ac76a"),
            new ComponentSpec(38, "nr_code",     0x048DEC00L,    65536, 0x04BC0000L, 3, "RESTRICTED", "2553aa1d7cc21e0750d81b0c671abbf361acd35d69d96b9d2f6ba47c52c434cf"),
            new ComponentSpec(39, "hm_c_prog",   0x048EEC00L,    65536, 0x04BE0000L, 3, "RESTRICTED", "06e44fbb2c38f7b389ff71a85dd66ebf06ad1138e2fd8f4aebf3bfc6a97a0d47"),
            new ComponentSpec(40, "hm_d_prog",   0x048FEC00L,   262144, 0x04C00000L, 3, "RESTRICTED", "dc4064303a8eab1bd7f374aa8d8df52834ace9873dce1f1087458ff2ff75beaf"),
            new ComponentSpec(41, "hm_c_ddr",    0x0493EC00L,  3145728, 0x04C40000L, 3, "RESTRICTED", "b26f3b3d07c411f1b7e641b03aec415f8ae2068edd8746b8ac71d50db143415f"),
            new ComponentSpec(42, "hm_d_ddr",    0x04C3EC00L,  1048576, 0x04F40000L, 3, "RESTRICTED", "e9688a52f4371814874321f244516d809d36d8fa16f1895b26a6e0224de734e2"),
            new ComponentSpec(43, "hm_d_nw",     0x04D3EC00L,  4194304, 0x05040000L, 3, "RESTRICTED", "d74e1f38fa7ce7a40ed49e6ffc3fd65bae70ae77eb9d37add2f896abc52897d6"),
            new ComponentSpec(44, "hm_d_nw_sng", 0x0513EC00L,  4194304, 0x05440000L, 3, "RESTRICTED", "b510989f1e12fd1e6a2efbc5306b125289cb796c48e5ffefe7e4d4ce26390a50"),
            new ComponentSpec(45, "hr_c_prog",   0x0553EC00L,    65536, 0x05840000L, 3, "RESTRICTED", "79ea2664e742c6a0bc7005052473c7c4f04292eaafab625b2774ffad0e8db9aa"),
            new ComponentSpec(46, "hr_d_prog",   0x0554EC00L,   262144, 0x05860000L, 3, "RESTRICTED", "805be6894a099e740c4aac0931db28f2fcfa0f105b0bc3fe448c0354174cc586"),
            new ComponentSpec(47, "hr_c_ddr",    0x0558EC00L,   524288, 0x058A0000L, 3, "RESTRICTED", "d4478e26b8b7b385f5f1483bba7d4a89a51005be45c07d280ba270b9996963c6"),
    };

    public static final int HARD_LOCK_COUNT;
    private static final Map<String, ComponentSpec> COMP_BY_NAME = new HashMap<>();

    static {
        int hard = 0;
        for (ComponentSpec c : V29_STOCK_COMPONENTS) {
            if (HARD_LOCK_TYPES.contains(c.lock)) hard++;
            COMP_BY_NAME.put(c.name, c);
        }
        HARD_LOCK_COUNT = hard;
    }

    private static final class MagicSpec {
        final String label;
        final int off;
        final byte[] bytes;

        MagicSpec(String label, int off, String hex) {
            this.label = label;
            this.off = off;
            this.bytes = LumixProtocol.fromHex(hex);
        }
    }

    private static final Map<Integer, MagicSpec> V29_PARTITION_MAGIC_CHECKS = new HashMap<>();

    static {
        V29_PARTITION_MAGIC_CHECKS.put(5,  new MagicSpec("postboot1 28B LOAD header", 0x00, "4c4f414414d01c0b34543c0b0070140b14d01c0b50de5b07643e6407"));
        V29_PARTITION_MAGIC_CHECKS.put(7,  new MagicSpec("postboot3 28B LOAD header", 0x00, "4c4f414424423d0b605bfa0b00903c0b24423d0bc4c69e07e8789f07"));
        V29_PARTITION_MAGIC_CHECKS.put(9,  new MagicSpec("postboot5 28B LOAD header", 0x00, "4c4f41448471120c7454220c00b0110c8471120cd03dfb0754fffb07"));
        V29_PARTITION_MAGIC_CHECKS.put(20, new MagicSpec("osdover \"FDL Font\\0\" header", 0x00, "46444c20466f6e7400"));
        V29_PARTITION_MAGIC_CHECKS.put(29, new MagicSpec("zimage ARM zImage magic (0x016F2818)", 0x24, "18286f01"));
        V29_PARTITION_MAGIC_CHECKS.put(30, new MagicSpec("rootfs1 SquashFS \"hsqs\" magic", 0x00, "68737173"));
        V29_PARTITION_MAGIC_CHECKS.put(31, new MagicSpec("rootfs2 SquashFS \"hsqs\" magic", 0x00, "68737173"));
        V29_PARTITION_MAGIC_CHECKS.put(43, new MagicSpec("hm_d_nw \"CDNN\" magic", 0x00, "43444e4e"));
        V29_PARTITION_MAGIC_CHECKS.put(44, new MagicSpec("hm_d_nw_sng \"CDNN\" magic", 0x00, "43444e4e"));
    }

    private static final class ProtectedRegion {
        final String name;
        final long lo;
        final long hi;
        final String sha256;

        ProtectedRegion(String name, long lo, long hi, String sha256) {
            this.name = name;
            this.lo = lo;
            this.hi = hi;
            this.sha256 = sha256;
        }
    }

    private static final ProtectedRegion[] V29_PROTECTED_PROGRAM_REGIONS = {
            new ProtectedRegion("rtos_boot_vectors_early",         0x06280000L, 0x063C88AEL, "a4320a7152d698d4dcc61cdfb3dec2fc5675ad5051d3039e6e1ddd29831c9161"),
            new ProtectedRegion("uiTSK001_early_boot_ch4_gate",    0x063C88AEL, 0x063C9000L, "137c96a01c6e09720d259618590d78a5b26926213ce7b27960ae1d187f7c3c13"),
            new ProtectedRegion("ch4_sd_mount_and_flash_launcher", 0x063CA778L, 0x063CA960L, "1f48102f066cd81dd740361f9ace91139219bdae73d629d2b84b9f98f913432e"),
            new ProtectedRegion("nand_emmc_ll_driver",             0x06403540L, 0x06407820L, "4efd122bc2826f6fa11273f20a70b9b9209f4676303fc02b8d0e59e7a43ad893"),
            new ProtectedRegion("cpu_cache_maint_driver",          0x0640FDC8L, 0x064100B4L, "b499e7c8c47821ee7723b170682533165af6d255d527d54048e2d990f089fe16"),
            new ProtectedRegion("sdmmc_host_ctrl_driver",          0x06415B30L, 0x0641BA00L, "64a055938d629b231ec31e1a4a4aeea67d67b26511d94fdf997f3f921999717d"),
            new ProtectedRegion("sdmmc_host_ctrl_driver_ext",      0x0641DC4EL, 0x06423400L, "748bf906226df7372a182185c4b8528359395105b94250eafa689d7a8d6ca50a"),
            new ProtectedRegion("fs_parse_path_and_read",          0x06426004L, 0x06433350L, "95678cc28f0cc15e57b036427a7ef1e49eb40e500d7d8e98a4a9cae96baacb08"),
            new ProtectedRegion("ev124_ev125_sync_api",            0x06469E08L, 0x06469F28L, "54d25214dd69547b4b00cbd9a922407994beaa217bf1af13701ac3e1b899519a"),
            new ProtectedRegion("ch4_kept_alive_uart_tasks",       0x0648F380L, 0x0648F620L, "8eb811482ad553482f522c21ffe905353f5dad83431b647253672f0d707a4b24"),
            new ProtectedRegion("ch4_gpio_adc_hw_sense",           0x06500780L, 0x06500820L, "ecd4c160d23dd0316216ecd0e1acc8d2b5c8248198e1fa0ad11daded7ed41356"),
            new ProtectedRegion("rtos_sus_tsk_api",                0x06535968L, 0x06535A00L, "b4d0c06c33d3f8b76e6a46980f25250ec8037eb34c1c4f2ce94720106118e95b"),
            new ProtectedRegion("ch4_dial_key_sd_and_ev125_prod",  0x065439C0L, 0x06549620L, "7a8221f7ca6ffe386a462c6c187138bcfaf05916cd85bcfdcf752d5375c72a11"),
            new ProtectedRegion("ch4_early_key_helpers",           0x06549D20L, 0x06549E80L, "5cf4065819f81996f8a5101ca94eaa5158e52c1fb7b5cd7a22955fdb485113e5"),
            new ProtectedRegion("sd_file_exists_api",              0x065C6C60L, 0x065C6CE0L, "f5c618efb0e2f7fa34febbef68b39f0e3b149fce52abb7dc86ba03398e4c458b"),
            new ProtectedRegion("sd_mount_unmount_api",            0x065D2F20L, 0x065D4480L, "5730a2f549ad23dd37898de7f500863b01eae09885def9e1abec11e322a569ff"),
            new ProtectedRegion("irq_c_dispatcher",                0x065DD080L, 0x065DD180L, "710abde900a53087b162bed8fb33edabc76d1af30e1cd1ff0ad9379492b634a3"),
            new ProtectedRegion("hw_reset_power_ctrl",             0x066806C0L, 0x06680740L, "4f30b415e7dfcb3f59515100b20992f8ccf7c102de6849150b213082b494259e"),
            new ProtectedRegion("libc_strcmp_arm",                 0x066BDD24L, 0x066BDDF0L, "8998df176f4806967bba838608d14d83a5c074bbde72e2dd678278a53d6eb002"),
            new ProtectedRegion("libc_mem_cache_rtos_helpers",     0x066C1A60L, 0x066C2670L, "c19c075284a19a10b8a6dd98d0e8d39255d23599076ada20984d7ad68c833cdb"),
            new ProtectedRegion("libc_memcmp",                     0x0672D660L, 0x0672D6C0L, "2ed209dd9134ce533d532d258fb3ed35ab71974e942a9a255627d9b3a67f791d"),
            new ProtectedRegion("fs_close_and_open_fat_exfat",     0x067DA140L, 0x067DC2A0L, "0fb0581d9e6383ddf31aa9af82463dadaa8b5f596eabc392497ff21157c4531a"),
            new ProtectedRegion("model_id_mc801_getter",           0x067FF130L, 0x067FF180L, "f6a3843e1847b8d627cbebbda7a8af77e649a31ffd29ed1723c9e350237d8888"),
            new ProtectedRegion("nand_block_io_wrapper",           0x068096DAL, 0x06809B30L, "e1875715cd1ad2e16b390b4238221e90a38ea5212796ccb5b62304f89b540bb9"),
            new ProtectedRegion("menu_service_update_pre_switch",  0x0681E84EL, 0x0681E9A2L, "f3e3f3cd2db76530d79099983f3e855696d731a10f59667080d4fe5c3fa98448"),
            new ProtectedRegion("menu_service_update_mid",         0x0681E9A4L, 0x0681E9DEL, "3b53846a3e314f6dbc109128851fb867b13fb165d0e6eb589b57cb09408e9457"),
            new ProtectedRegion("menu_service_update_post",        0x0681E9E0L, 0x0681EA00L, "4bafa470fbb70ba1ba079912d6f6472aa2c333044397b8247179d1dd55ecef21"),
            new ProtectedRegion("eeprom_cal_nvram_manager",        0x06832104L, 0x06832650L, "0d1ed3026744336d88cc9f799b3a92bcad2e134c92ee1ea3aae399c651a0e57a"),
            new ProtectedRegion("outer_crc32_core",                0x06844438L, 0x068444CCL, "81f3e239844941a027a492ccd1e5a7055c6c7a3a5dedaa949a2a8e3fceea73c9"),
            new ProtectedRegion("crypto_stream_crc_aes_wrap",      0x06854F7CL, 0x06855660L, "9a80b9016aa9ae2749a0496f890bdebe9676bea0bfcd959c4955ec828b4eebbf"),
            new ProtectedRegion("nand_hal_and_led_ctrl",           0x068604FEL, 0x06860A90L, "f4cdd0529d70699670af6477879b103f421141b9447da4c26fee2786e9121fed"),
            new ProtectedRegion("nand_updater_core_engine",        0x06867476L, 0x06867D12L, "4e41fe527c47264b7353e61a9e03c08d827db01e44f4d67d334b4b766b7980ae"),
            new ProtectedRegion("upd_hdr_usbcharge_eepfix_post",   0x06867D14L, 0x06867EC0L, "3aec4e436ff49d801d3805dd5b795d0a65f4120444ff3fd814aae777ea9ba5dd"),
            new ProtectedRegion("hw_reboot_caller",                0x06878F60L, 0x06878FC0L, "b29a0914d9def7fc4d9b46cd8d6e3bd657d9860a117992643a5bed65c4c21c92"),
            new ProtectedRegion("aes5_ecdsa_core_cipher",          0x068C0400L, 0x068C0928L, "eb7259b27fcbd7cb2878a18924018d7c3fac00193bc9ccb06bb5cdf750b9ed50"),
            new ProtectedRegion("sha256_engine_and_phase_c_merge", 0x068C3264L, 0x068C38ECL, "8ee849d3ce09cd2a3fe923a2a9f7bddd895934252bfec541a7a558f2bc08085b"),
            new ProtectedRegion("upd_open_verify_pre_dispatch",    0x068C697CL, 0x068C704EL, "5cf0b6b6ee81afbb3e95de26fb5a06a6a9cb9034007e0f8cdd82678f36ed80bf"),
            new ProtectedRegion("pkg_verify_sha256_loop_full",     0x068C7098L, 0x068C7274L, "e6561e2b9a998de33ff19326d1f640e60129d468feb440e919a1253d760d9988"),
            new ProtectedRegion("pkg_verify_post_commit_helpers",  0x068C7278L, 0x068C7388L, "1c817df3135026adfb1416c073a541dd0bfd5e8a4e8fca74c0271815590980ba"),
            new ProtectedRegion("arm32_rtos_kernel_irq_smp",       0x068E4684L, 0x068F9CFCL, "6592e67d318cc367be40dc18a612bd30bef80b290306f80768252c2a3fc17f9a"),
            new ProtectedRegion("rodata_eeprom_magic_table",       0x06F0D9D8L, 0x06F0DCF0L, "b1628d3e264c6fc3cc2703a6f7f72f8ebee0c7c8fff1f696da4b994e49404f81"),
            new ProtectedRegion("rodata_rtos_id_tables",           0x06F48EB0L, 0x06F49900L, "6095e7253109e129210dd7a37fdb55c683c1e1b90d9038a46fc8fcaaea0b05e6"),
            new ProtectedRegion("rodata_aes_sbox_vtable",          0x06F503DCL, 0x06F50654L, "6e55c5ad0ca27d2b07f8fd3d244180301d987bff0c5109ac16aa3aa7116b7c7c"),
            new ProtectedRegion("rodata_crc32_sha256_pb_tbl",      0x06F526B0L, 0x06F52D70L, "f615ecc661d594c8f38e080a599233fc55e623ab924e7480fc2d61c469185e4d"),
            new ProtectedRegion("rodata_ecdsa_keys_nand_map",      0x06F53700L, 0x06F538C0L, "1d207a2ae65f1e9e93f5f2d0f5b6e28982d9b6490b53cb064924dde5c92b74ed"),
            new ProtectedRegion("data_init_pre_vidtbl",            0x070879B8L, 0x07089500L, "615f12da909dd55ea2b9ef413ba8416cb469e3e829b02fab610ee3726a34ded8"),
            new ProtectedRegion("data_init_post_vidtbl",           0x07089800L, 0x070DC95CL, "ce176f9a65d896ed2bd4a40282ce1716bf2b65b00f0e0ddc34589192fc557a09"),
    };

    private static final class GuardSpec {
        final long va;
        final int expectedU16;
        final String name;

        GuardSpec(long va, int expectedU16, String name) {
            this.va = va;
            this.expectedU16 = expectedU16;
            this.name = name;
        }
    }

    private static final GuardSpec[] V29_UPDATER_GUARDS = {
            new GuardSpec(0x0681E9A0L, 0x2901, "ui_ver_flag_cmp_r1_1"),
            new GuardSpec(0x06867D0AL, 0x8BA0, "upd_ver_ldrh_r0_1c"),
            new GuardSpec(0x06867D10L, 0x4281, "upd_ver_cmp_r1_r0"),
            new GuardSpec(0x068C704AL, 0x8B40, "pkg_tbl_flag_ldrh_1a"),
            new GuardSpec(0x068C704CL, 0x2801, "pkg_tbl_flag_cmp_1"),
    };

    // -------------------------------------------------------------------------
    // 5-Round AES-128-CBC T-Table decryption (matches Panasonic hardware)
    // -------------------------------------------------------------------------
    private static final int[] SBOX = {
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
    };
    private static final int[] INV_SBOX = new int[256];
    private static final int[] RCON = {0x01, 0x02, 0x04, 0x08, 0x10};
    private static final int[] TD0 = new int[256];
    private static final int[] TD1 = new int[256];
    private static final int[] TD2 = new int[256];
    private static final int[] TD3 = new int[256];
    private static final int[] DEC_KEYS;

    static {
        for (int i = 0; i < 256; i++) INV_SBOX[SBOX[i]] = i;
        for (int i = 0; i < 256; i++) {
            int inv = INV_SBOX[i];
            int e = gmul(inv, 0x0e), b = gmul(inv, 0x0b), d = gmul(inv, 0x0d), n = gmul(inv, 0x09);
            TD0[i] = (e << 24) | (n << 16) | (d << 8) | b;
            TD1[i] = (b << 24) | (e << 16) | (n << 8) | d;
            TD2[i] = (d << 24) | (b << 16) | (e << 8) | n;
            TD3[i] = (n << 24) | (d << 16) | (b << 8) | e;
        }
        DEC_KEYS = buildDecKeys5(AES5_KEY);
    }

    private static int xtime(int a) {
        return ((a << 1) ^ ((a & 0x80) != 0 ? 0x1b : 0)) & 0xff;
    }

    private static int gmul(int a, int b) {
        int r = 0;
        for (int i = 0; i < 8; i++) {
            if ((b & 1) != 0) r ^= a;
            a = xtime(a);
            b >>>= 1;
        }
        return r;
    }

    private static int invMixWord(int w) {
        int b0 = (w >>> 24) & 0xff, b1 = (w >>> 16) & 0xff, b2 = (w >>> 8) & 0xff, b3 = w & 0xff;
        return ((gmul(b0, 14) ^ gmul(b1, 11) ^ gmul(b2, 13) ^ gmul(b3, 9)) << 24)
                | ((gmul(b0, 9) ^ gmul(b1, 14) ^ gmul(b2, 11) ^ gmul(b3, 13)) << 16)
                | ((gmul(b0, 13) ^ gmul(b1, 9) ^ gmul(b2, 14) ^ gmul(b3, 11)) << 8)
                | (gmul(b0, 11) ^ gmul(b1, 13) ^ gmul(b2, 9) ^ gmul(b3, 14));
    }

    private static int readU32BE(byte[] buf, int off) {
        return ((buf[off] & 0xff) << 24)
                | ((buf[off + 1] & 0xff) << 16)
                | ((buf[off + 2] & 0xff) << 8)
                | (buf[off + 3] & 0xff);
    }

    private static void writeU32BE(byte[] buf, int off, int v) {
        buf[off] = (byte) (v >>> 24);
        buf[off + 1] = (byte) (v >>> 16);
        buf[off + 2] = (byte) (v >>> 8);
        buf[off + 3] = (byte) v;
    }

    private static int readU16LE(byte[] buf, int off) {
        return (buf[off] & 0xff) | ((buf[off + 1] & 0xff) << 8);
    }

    private static long readU32LE(byte[] buf, int off) {
        return LumixProtocol.u32LE(buf, off);
    }

    private static int[] buildDecKeys5(byte[] keyBuf) {
        int[] rk = new int[24];
        for (int i = 0; i < 4; i++) rk[i] = readU32BE(keyBuf, i * 4);
        for (int r = 0; r < 5; r++) {
            int t = rk[r * 4 + 3];
            t = (SBOX[(t >>> 16) & 0xff] << 24) | (SBOX[(t >>> 8) & 0xff] << 16)
                    | (SBOX[t & 0xff] << 8) | SBOX[(t >>> 24) & 0xff];
            t ^= (RCON[r] << 24);
            rk[(r + 1) * 4] = rk[r * 4] ^ t;
            rk[(r + 1) * 4 + 1] = rk[r * 4 + 1] ^ rk[(r + 1) * 4];
            rk[(r + 1) * 4 + 2] = rk[r * 4 + 2] ^ rk[(r + 1) * 4 + 1];
            rk[(r + 1) * 4 + 3] = rk[r * 4 + 3] ^ rk[(r + 1) * 4 + 2];
        }
        int[] drk = new int[24];
        for (int i = 0; i < 4; i++) drk[i] = rk[20 + i];
        for (int r = 1; r <= 4; r++) {
            for (int i = 0; i < 4; i++) drk[r * 4 + i] = invMixWord(rk[(5 - r) * 4 + i]);
        }
        for (int i = 0; i < 4; i++) drk[20 + i] = rk[i];
        return drk;
    }

    public static byte[] decryptAes5Cbc(byte[] raw, int offset, int size, byte[] ivBuf) {
        byte[] out = new byte[size];
        int p0 = readU32BE(ivBuf, 0), p1 = readU32BE(ivBuf, 4), p2 = readU32BE(ivBuf, 8), p3 = readU32BE(ivBuf, 12);
        for (int pos = 0; pos < size; pos += 16) {
            int o = offset + pos;
            int c0 = readU32BE(raw, o), c1 = readU32BE(raw, o + 4), c2 = readU32BE(raw, o + 8), c3 = readU32BE(raw, o + 12);
            int s0 = c0 ^ DEC_KEYS[0], s1 = c1 ^ DEC_KEYS[1], s2 = c2 ^ DEC_KEYS[2], s3 = c3 ^ DEC_KEYS[3];
            for (int r = 1; r <= 4; r++) {
                int b = r * 4;
                int t0 = TD0[(s0 >>> 24) & 0xff] ^ TD1[(s3 >>> 16) & 0xff] ^ TD2[(s2 >>> 8) & 0xff] ^ TD3[s1 & 0xff] ^ DEC_KEYS[b];
                int t1 = TD0[(s1 >>> 24) & 0xff] ^ TD1[(s0 >>> 16) & 0xff] ^ TD2[(s3 >>> 8) & 0xff] ^ TD3[s2 & 0xff] ^ DEC_KEYS[b + 1];
                int t2 = TD0[(s2 >>> 24) & 0xff] ^ TD1[(s1 >>> 16) & 0xff] ^ TD2[(s0 >>> 8) & 0xff] ^ TD3[s3 & 0xff] ^ DEC_KEYS[b + 2];
                int t3 = TD0[(s3 >>> 24) & 0xff] ^ TD1[(s2 >>> 16) & 0xff] ^ TD2[(s1 >>> 8) & 0xff] ^ TD3[s0 & 0xff] ^ DEC_KEYS[b + 3];
                s0 = t0; s1 = t1; s2 = t2; s3 = t3;
            }
            writeU32BE(out, pos,      ((INV_SBOX[(s0 >>> 24) & 0xff] << 24) | (INV_SBOX[(s3 >>> 16) & 0xff] << 16) | (INV_SBOX[(s2 >>> 8) & 0xff] << 8) | INV_SBOX[s1 & 0xff]) ^ DEC_KEYS[20] ^ p0);
            writeU32BE(out, pos + 4,  ((INV_SBOX[(s1 >>> 24) & 0xff] << 24) | (INV_SBOX[(s0 >>> 16) & 0xff] << 16) | (INV_SBOX[(s3 >>> 8) & 0xff] << 8) | INV_SBOX[s2 & 0xff]) ^ DEC_KEYS[21] ^ p1);
            writeU32BE(out, pos + 8,  ((INV_SBOX[(s2 >>> 24) & 0xff] << 24) | (INV_SBOX[(s1 >>> 16) & 0xff] << 16) | (INV_SBOX[(s0 >>> 8) & 0xff] << 8) | INV_SBOX[s3 & 0xff]) ^ DEC_KEYS[22] ^ p2);
            writeU32BE(out, pos + 12, ((INV_SBOX[(s3 >>> 24) & 0xff] << 24) | (INV_SBOX[(s2 >>> 16) & 0xff] << 16) | (INV_SBOX[(s1 >>> 8) & 0xff] << 8) | INV_SBOX[s0 & 0xff]) ^ DEC_KEYS[23] ^ p3);
            p0 = c0; p1 = c1; p2 = c2; p3 = c3;
        }
        return out;
    }

    public static long computeCrc32(byte[] buf, int off, int len) {
        CRC32 crc = new CRC32();
        crc.update(buf, off, len);
        return crc.getValue() & 0xFFFFFFFFL;
    }

    public static Long decodeThumbBranchW(long va, int hw1, int hw2) {
        if ((hw1 & 0xF800) != 0xF000 || (hw2 & 0xD000) != 0x9000) return null;
        int s = (hw1 >>> 10) & 1;
        int j1 = (hw2 >>> 13) & 1;
        int j2 = (hw2 >>> 11) & 1;
        int i1 = (1 ^ s ^ j1) & 1;
        int i2 = (1 ^ s ^ j2) & 1;
        int disp = (s << 24) | (i1 << 23) | (i2 << 22) | ((hw1 & 0x3FF) << 12) | ((hw2 & 0x7FF) << 1);
        if (s != 0) disp -= (1 << 25);
        return (va + 4L + disp) & 0xFFFFFFFFL;
    }

    private static boolean isValidBcd16(int v) {
        if (v <= 0 || v > 0x9999) return false;
        for (int shift = 0; shift < 16; shift += 4) {
            if (((v >>> shift) & 0xF) > 9) return false;
        }
        return true;
    }

    private static String formatBcd16(int v) {
        int n3 = (v >>> 12) & 0xF, n2 = (v >>> 8) & 0xF, n1 = (v >>> 4) & 0xF, n0 = v & 0xF;
        String maj = n3 != 0 ? ("" + n3 + n2) : ("" + n2);
        return "V" + maj + "." + n1 + (n0 != 0 ? "." + n0 : "");
    }

    private static boolean isAllByte(byte[] buf, int off, int len, int val) {
        byte target = (byte) val;
        for (int i = off; i < off + len; i++) {
            if (buf[i] != target) return false;
        }
        return true;
    }

    private static boolean regionEquals(byte[] a, int aOff, byte[] b, int bOff, int len) {
        for (int i = 0; i < len; i++) {
            if (a[aOff + i] != b[bOff + i]) return false;
        }
        return true;
    }

    private static String sha256Hex(byte[] buf, int off, int len) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        md.update(buf, off, len);
        return LumixProtocol.toHex(md.digest());
    }

    private static String fmtNum(long n) {
        return NumberFormat.getIntegerInstance(Locale.US).format(n);
    }

    // -------------------------------------------------------------------------
    // Localized report strings (zh / en / ja)
    // -------------------------------------------------------------------------
    private static final Map<String, Map<String, String>> MSG = new HashMap<>();

    static {
        Map<String, String> zh = new HashMap<>();
        zh.put("stage1", "阶段 1 · 官方 UPD 容器全字段结构、校准保活标志、组件计数与外层 CRC32");
        zh.put("stage2", "阶段 2 · 全 48 分区元数据硬锁、AES-5 解密、23 硬红线分区与默认严锁");
        zh.put("stage3", "阶段 3 · 03_program.bin 47 处核心保护区、策略开关与可选机内门禁识别");
        zh.put("wlUnknown", "白名单指定了未知分区名: \"{name}\"");
        zh.put("wlHardLock", "禁止通过白名单解锁硬红线分区: [{idx}] {name} ({lock})！");
        zh.put("wlCore", "白名单仅用于 24 个受限分区，[{idx}] {name} 默认允许受控修改，无需加入白名单");
        zh.put("sizeBad", "文件大小错误: {got} B（S5 V2.9 必须严格为 {exp} B）");
        zh.put("sizeOk", "容器大小精确匹配官方 V2.9 ({exp} B)");
        zh.put("hdrMismatch", "外层 0x000..0x040 与内层 0x2A0..0x2E0 UPD 头不一致（相机 0x068C702E 将拒绝）");
        zh.put("hdrMatch", "外层/内层 0x40 字节 UPD 头逐字节一致");
        zh.put("hdrABad", "外层头 0x000..0x01B 偏离官方 V2.9！magic=\"{magic}\", hdr_size={hdrSz}, fmt_ver={fmtVer}, model=\"{model}\"");
        zh.put("hdrAOk", "外层头 0x000..0x01B 精确匹配（UPD\\0, hdr_size=0x200, fmt_ver=0x200, MC801 全 16B）");
        zh.put("verMismatch", "4 处 BCD 版本号不一致: {list}");
        zh.put("verInvalid", "容器 BCD 版本号非法: {bcd}（必须非零且每 4 位均为 0..9 合法 BCD）");
        zh.put("verHigher", "容器 BCD 版本 {bcd} ({text})，官方 V2.9 机身与已解锁机身均可识别");
        zh.put("verSameOrLower", "容器 BCD 版本 {bcd} ({text} <= V2.9)，适用于通道 4 恢复或已解锁版本限制的机身");
        zh.put("hdr20Bad", "高危头标志 hdr[0x20..0x23]={val}（必须严格为 0x00010004！u_type={uType}!=4 会破坏 Phase C 校准/持久库保活，bit17={forceErase} 会触发 0x068096DA 整片 NAND 擦除）");
        zh.put("hdr20Ok", "校准保活与擦除标志 hdr[0x20..0x23]=0x00010004 严格匹配（u_type=4 保活生效，bit17 整片擦除=0）");
        zh.put("hdrBBad", "外层头 0x024..0x03F 偏离官方 V2.9（crc_alg={crcAlg}, rsv30={rsv30}, enc_alg={encAlg}, data_off={dataOff}, payload_len={payloadLen}）");
        zh.put("hdrBOk", "外层头 0x024..0x03F 全字段精确匹配（crc_alg=3, enc_alg=3, data_off=0x200, payload_len=0x0560EC00）");
        zh.put("crcBad", "外层 CRC32 不匹配: 头部={stored}, 实算={calc}（文件已损坏）");
        zh.put("crcOk", "外层 CRC32 校验通过 ({calc})");
        zh.put("padOuterBad", "外层头保留填充区 0x044..0x1FF 存在非零字节（不在 CRC32 保护范围内）");
        zh.put("padOuterOk", "外层头填充区 0x044..0x1FF 全零正常");
        zh.put("tblHdrBad", "内层表头 0x2E0..0x2EB 异常: first_rel={firstRel}, total_len={totalLen}, count={count}（必须为 0x1400 / 0x0560D800 / 48）");
        zh.put("tblHdrOk", "内层表头 0x2E0..0x2EB 精确匹配（first_rel=0x1400, total=0x0560D800, count=48）");
        zh.put("padTailBad", "组件表尾部填充区 0x142C..0x1600 存在非零字节（禁止藏匿额外组件记录）");
        zh.put("padTailOk", "组件表尾部填充区 0x142C..0x1600 全零正常");
        zh.put("compNameBad", "组件 [{idx}] 12B 名称槽偏离官方 V2.9: got={got}（应为 \"{name}\"+NUL）");
        zh.put("compRelBad", "组件 [{idx}] {name} 容器偏移 rel_off 偏离官方 V2.9: got={got}, expected={exp}（禁止重叠/错位）");
        zh.put("compSizeBad", "组件 [{idx}] {name} 大小偏离官方 V2.9: got={got}, expected={exp}");
        zh.put("compFlashBad", "硬红线触发：组件 [{idx}] {name} NAND 写入地址 flash_addr 被篡改！got={got}, expected={exp}（可能直接覆写机身校准/引导 NAND！）");
        zh.put("compEncBad", "组件 [{idx}] {name} 加密类型偏离官方 V2.9: enc={got}（应为 {exp}）");
        zh.put("compRsvBad", "组件 [{idx}] {name} 保留字段 rsv[16] 非零");
        zh.put("compShaBad", "组件 [{idx}] {name} 解密明文 SHA-256 与容器表不符（实机 0x068C71B4 必报 0x80000066 拒刷）");
        zh.put("compMagicBad", "运行期头魔数损坏 [{idx}] {name} ({label})！got={got}");
        zh.put("modBoot", "硬红线触发：引导/布局锚点分区 [{idx}] {name} 被修改！该分区损坏可能导致不可逆硬砖或全盘偏移！");
        zh.put("modMcu", "硬红线触发：外部充电 MCU 固件 [{idx}] {name} 被修改！更新器会在写 NAND 前直接烧录外部 STM32 芯片，损坏无法靠通道 4 救回！");
        zh.put("modCal", "硬红线触发：底层校准/引导/设备树分区 [{idx}] {name} 被修改！（严禁改动 dram_sleep / eep_* / koutei_kao / zboot / dtb / postboot2,4）");
        zh.put("modPersist", "硬红线触发：机身与用户持久库 [{idx}] {name} 被修改！（严禁改动 history / lens_hist / fileinfo / ninsho_db / wifi_info / menu_save）");
        zh.put("modRestrAllowed", "受限分区 [{idx}] {name} 已被修改（已通过显式白名单放行，且运行期头校验通过）");
        zh.put("modRestrBlocked", "默认严格锁定拦截：受限分区 [{idx}] {name} 被修改！（未加入显式允许分区白名单）");
        zh.put("metaAllOk", "48/48 组件不可变元数据（name[12] / rel_off / size / flash_addr / enc / rsv[16]）与官方 V2.9 100% 一致");
        zh.put("shaAllOk", "48/48 组件 AES-5 解密明文 SHA-256 与容器描述表 100% 匹配");
        zh.put("magicAllOk", "全部 {ok}/{total} 项运行期头魔数/LOAD 段表完好");
        zh.put("hardLockAllOk", "全部 {count} 个不可解锁硬红线分区（引导/布局锚点/EEPROM 校准/6 持久库/外部充电 MCU/DTB/空桩）校验完整且 0 字节差异");
        zh.put("compSummaryNone", "无（100% 纯官方 V2.9）");
        zh.put("compSummary", "与官方 V2.9 完全一致组件: {stock}/48；已变更组件: {list}");
        zh.put("guardBad", "更新器结构守卫失配 {name} @ {va}: got={got}, expected={exp}");
        zh.put("guardAllOk", "全部 {count} 处官方 V2.9 更新器结构守卫完整");
        zh.put("protBad", "核心保护区被篡改 [{name}] ({lo}..{hi})！got={got}...");
        zh.put("protAllOk", "全部 {ok}/{total} 个官方 V2.9 核心保护区 ({bytes} B) 0 字节差异：早启动、RTOS 内核/IRQ、事件 125、Phase C 校准保活、加解密/NAND/SD 驱动及 .data 核心 100% 完好");
        zh.put("gateStockInfo", "0x068C7274 为官方原厂直通指令 41 98 64 23（未安装外部第三方机内门禁；通用防变砖校验不强依赖外部门禁）");
        zh.put("gateStockFail", "缺少第三方机内硬门禁：0x068C7274 为官方原厂直通指令 41 98 64 23（已启用强检门禁选项 requireGate）");
        zh.put("gateCaveDirty", "0x070F8000..0x070FA000 保留槽存在非 0xFF 数据（疑似残留载荷或空洞碰撞）");
        zh.put("gateBadTarget", "0x068C7274 跳转目标非法: {tgt}（仅允许跳转至保留槽 {cave}）");
        zh.put("gateUnknownPayload", "0x068C7274 跳转至 0x070F8000，但该载荷 SHA-256 与已知外部门禁指纹不匹配（疑似载荷损坏或空洞碰撞）");
        zh.put("gateTailDirty", "0x070F8000 门禁保留槽尾部 {lo}..{hi} 存在非 0xFF 杂项数据（疑似空洞碰撞）");
        zh.put("gateLegacyWarn", "检测到已知旧版第三方机内门禁 [{id}] @ {tgt} ({size} B，外部预编译二进制，建议核对来源或升级 v2)");
        zh.put("gateMatchPass", "识别到已知第三方机内门禁 [{id}] @ {tgt} ({size} B，SHA-256 匹配且保留槽尾部干净；注：该门禁来自外部工具 lumix-s5-safe-updater)");
        zh.put("gateIllegalOp", "0x068C7274 处指令非法: {hex}（仅允许官方直通 41986423 或合法 B.W 0x070F8000）");
        zh.put("stockV29Warn", "未解锁固件警告：识别为 100% 纯官方原厂 V2.9 镜像（ECDSA 0xD021 / 菜单版本 0xD100 / 底层版本 0xDA0B 均为官方未解锁状态；适用于原厂恢复，刷入后会恢复官方验签与版本限制，后续刷自制固件需重新通过 RAM 解锁）");
        zh.put("swEcdsaOk", "验签开关已解限: 0x068C704E=0xE023（已关闭 ECDSA 验签并强制保留逐组件 SHA-256）");
        zh.put("swEcdsaStockWarn", "ECDSA 验签保持原厂 0x068C704E=0xD021（防变砖校验不受影响，但刷入后若再次刷非官方固件需重新通过 RAM 解锁）");
        zh.put("swEcdsaBad", "验签开关指令非法: 0x068C704E={raw}（禁止使用 0xE021 跳过 SHA-256 或损坏指令；仅允许 0xE023 或原厂 0xD021）");
        zh.put("swUiOk", "菜单版本放行已解限: 0x0681E9A2=0xBF00（恒置 r0=0x33，支持同版/降级/升级识别）");
        zh.put("swUiStockWarn", "菜单版本检查保持原厂 0x0681E9A2=0xD100（刷入后菜单仅识别高于当前版本的固件，同版重刷需靠通道 4 或更高版本号）");
        zh.put("swUiBad", "菜单版本放行指令非法: 0x0681E9A2={raw}（仅允许解限 0xBF00 或原厂 0xD100）");
        zh.put("swUpdOk", "底层版本递增限制已解限: 0x06867D12=0xBF00（保留 MC801 机型校验，支持自由升降级/同版重刷）");
        zh.put("swUpdStockWarn", "底层版本递增限制保持原厂 0x06867D12=0xDA0B（刷入后降级或同版重刷受限）");
        zh.put("swUpdBad", "底层版本开关指令非法: 0x06867D12={raw}（仅允许解限 0xBF00 或原厂 0xDA0B）");
        zh.put("swSubOk", "镜头/附件子固件开关正常: 0x0681E9DE={raw}");
        zh.put("swSubBad", "镜头/附件子固件开关非法: 0x0681E9DE={raw}（仅允许官方 0xD009 或合法修复值 0xE00A；0xE009 等异常值会破坏镜头更新）");
        zh.put("errTooLarge", "文件过大 ({size} B)，请选择不超过 200 MB 的固件文件。");
        MSG.put("zh", zh);

        Map<String, String> en = new HashMap<>();
        en.put("stage1", "Stage 1 · Official UPD Container Header Lock, Calibration Flags, Component Count & Outer CRC32");
        en.put("stage2", "Stage 2 · All 48 Components Metadata Lock, AES-5 Decryption, 23 Hard-Locked Partitions & Default-Strict Policy");
        en.put("stage3", "Stage 3 · 03_program.bin 47 Core Protected Regions, Switch Policy & Optional In-Camera Gate Detection");
        en.put("wlUnknown", "Unknown partition name in whitelist: \"{name}\"");
        en.put("wlHardLock", "Cannot whitelist un-unlockable hard-locked partition: [{idx}] {name} ({lock})!");
        en.put("wlCore", "Whitelist is only for the 24 restricted partitions; [{idx}] {name} allows controlled edits by default");
        en.put("sizeBad", "Invalid file size: {got} B (S5 V2.9 must be strictly {exp} B)");
        en.put("sizeOk", "Container size matches official V2.9 exactly ({exp} B)");
        en.put("hdrMismatch", "Outer 0x000..0x040 and inner 0x2A0..0x2E0 UPD headers do not match (camera 0x068C702E will reject)");
        en.put("hdrMatch", "Outer and inner 0x40-byte UPD headers match byte-for-byte");
        en.put("hdrABad", "Outer header 0x000..0x01B deviates from official V2.9! magic=\"{magic}\", hdr_size={hdrSz}, fmt_ver={fmtVer}, model=\"{model}\"");
        en.put("hdrAOk", "Outer header 0x000..0x01B matches exactly (UPD\\0, hdr_size=0x200, fmt_ver=0x200, MC801 16B)");
        en.put("verMismatch", "4 BCD version fields do not match: {list}");
        en.put("verInvalid", "Invalid container BCD version: {bcd} (must be non-zero with each nibble 0..9)");
        en.put("verHigher", "Container BCD version {bcd} ({text}) — recognized by both stock V2.9 and version-unlocked cameras");
        en.put("verSameOrLower", "Container BCD version {bcd} ({text} <= V2.9) — for Channel 4 recovery or version-unlocked cameras");
        en.put("hdr20Bad", "Dangerous header flags hdr[0x20..0x23]={val} (must be strictly 0x00010004! u_type={uType}!=4 breaks Phase C calibration/persist preservation; bit17={forceErase} triggers full NAND erase at 0x068096DA)");
        en.put("hdr20Ok", "Calibration preservation & erase flags hdr[0x20..0x23]=0x00010004 verified (u_type=4 preserve ON, bit17 full-erase=0)");
        en.put("hdrBBad", "Outer header 0x024..0x03F deviates from official V2.9 (crc_alg={crcAlg}, rsv30={rsv30}, enc_alg={encAlg}, data_off={dataOff}, payload_len={payloadLen})");
        en.put("hdrBOk", "Outer header 0x024..0x03F matches exactly (crc_alg=3, enc_alg=3, data_off=0x200, payload_len=0x0560EC00)");
        en.put("crcBad", "Outer CRC32 mismatch: header={stored}, computed={calc} (file is corrupted)");
        en.put("crcOk", "Outer CRC32 verified ({calc})");
        en.put("padOuterBad", "Non-zero bytes in outer header reserved padding 0x044..0x1FF (outside CRC32 coverage)");
        en.put("padOuterOk", "Outer header padding 0x044..0x1FF is all zeros");
        en.put("tblHdrBad", "Invalid inner table header 0x2E0..0x2EB: first_rel={firstRel}, total_len={totalLen}, count={count} (must be 0x1400 / 0x0560D800 / 48)");
        en.put("tblHdrOk", "Inner table header 0x2E0..0x2EB matches exactly (first_rel=0x1400, total=0x0560D800, count=48)");
        en.put("padTailBad", "Non-zero bytes in component table tail padding 0x142C..0x1600 (hidden records forbidden)");
        en.put("padTailOk", "Component table tail padding 0x142C..0x1600 is all zeros");
        en.put("compNameBad", "Component [{idx}] 12B name deviates from official V2.9: got={got} (expected \"{name}\"+NUL)");
        en.put("compRelBad", "Component [{idx}] {name} rel_off deviates from official V2.9: got={got}, expected={exp}");
        en.put("compSizeBad", "Component [{idx}] {name} size deviates from official V2.9: got={got}, expected={exp}");
        en.put("compFlashBad", "HARD REDLINE: Component [{idx}] {name} NAND flash_addr tampered! got={got}, expected={exp} (risk of overwriting calibration/boot NAND!)");
        en.put("compEncBad", "Component [{idx}] {name} encryption flag deviates from official V2.9: enc={got} (expected {exp})");
        en.put("compRsvBad", "Component [{idx}] {name} reserved field rsv[16] is non-zero");
        en.put("compShaBad", "Component [{idx}] {name} decrypted SHA-256 mismatches table entry (camera 0x068C71B4 will reject with 0x80000066)");
        en.put("compMagicBad", "Runtime header magic corrupted in [{idx}] {name} ({label})! got={got}");
        en.put("modBoot", "HARD REDLINE: Boot/layout anchor partition [{idx}] {name} modified! Damage can cause permanent hard-brick!");
        en.put("modMcu", "HARD REDLINE: External USB-charge MCU firmware [{idx}] {name} modified! Flashes external STM32 before NAND; Channel 4 cannot recover!");
        en.put("modCal", "HARD REDLINE: Calibration/boot/DTB partition [{idx}] {name} modified! (dram_sleep / eep_* / koutei_kao / zboot / dtb / postboot2,4 are locked)");
        en.put("modPersist", "HARD REDLINE: Persistent body/user database [{idx}] {name} modified! (history / lens_hist / fileinfo / ninsho_db / wifi_info / menu_save are locked)");
        en.put("modRestrAllowed", "Restricted partition [{idx}] {name} modified (explicitly whitelisted and runtime header check passed)");
        en.put("modRestrBlocked", "Default-strict block: Restricted partition [{idx}] {name} modified without explicit whitelist permission");
        en.put("metaAllOk", "48/48 component immutable metadata fields (name[12] / rel_off / size / flash_addr / enc / rsv[16]) match official V2.9 100%");
        en.put("shaAllOk", "48/48 components AES-5 decrypted SHA-256 match container table 100%");
        en.put("magicAllOk", "All {ok}/{total} runtime header magic / LOAD tables intact");
        en.put("hardLockAllOk", "All {count} un-unlockable hard-locked partitions (boot/anchors/EEPROM cal/6 persist DBs/charge MCU/DTB) verified with 0-byte diff");
        en.put("compSummaryNone", "none (100% pure official V2.9)");
        en.put("compSummary", "Stock V2.9 components: {stock}/48; Modified: {list}");
        en.put("guardBad", "Updater structural guard mismatch {name} @ {va}: got={got}, expected={exp}");
        en.put("guardAllOk", "All {count} official V2.9 updater structural guards intact");
        en.put("protBad", "Core protected region tampered [{name}] ({lo}..{hi})! got={got}...");
        en.put("protAllOk", "All {ok}/{total} official V2.9 core protected regions ({bytes} B) have 0-byte diff (early boot, RTOS/IRQ, Event 125, Phase C cal preservation, crypto/NAND/SD drivers & .data intact)");
        en.put("gateStockInfo", "0x068C7274 is stock pass-through 41 98 64 23 (no external third-party in-camera gate; not required for generic anti-brick verification)");
        en.put("gateStockFail", "Missing external in-camera gate: 0x068C7274 is stock pass-through 41 98 64 23 (requireGate option enabled)");
        en.put("gateCaveDirty", "Reserved cave 0x070F8000..0x070FA000 contains non-0xFF bytes (possible residual payload or cave collision)");
        en.put("gateBadTarget", "Illegal branch target from 0x068C7274: {tgt} (only reserved cave {cave} is allowed)");
        en.put("gateUnknownPayload", "0x068C7274 branches to 0x070F8000, but payload SHA-256 does not match any known gate fingerprint (corrupted payload or cave collision)");
        en.put("gateTailDirty", "Non-0xFF trailing bytes in gate cave {lo}..{hi} (possible cave collision)");
        en.put("gateLegacyWarn", "Detected known legacy external gate [{id}] @ {tgt} ({size} B, prebuilt external binary; verify provenance or upgrade to v2)");
        en.put("gateMatchPass", "Recognized external third-party in-camera gate [{id}] @ {tgt} ({size} B, SHA-256 matched & clean cave tail; from external lumix-s5-safe-updater)");
        en.put("gateIllegalOp", "Illegal instruction at 0x068C7274: {hex} (only stock 41986423 or valid B.W 0x070F8000 allowed)");
        en.put("stockV29Warn", "Un-unlocked firmware warning: recognized as 100% pure official V2.9 firmware (stock ECDSA 0xD021 / UI 0xD100 / updater 0xDA0B remain locked; suitable for factory recovery, but flashing restores official signature and version enforcement)");
        en.put("swEcdsaOk", "Signature switch unlocked: 0x068C704E=0xE023 (ECDSA disabled, per-component SHA-256 enforced)");
        en.put("swEcdsaStockWarn", "ECDSA verification remains stock (0x068C704E=0xD021): anti-brick safe, but future unsigned updates will require RAM unlock again");
        en.put("swEcdsaBad", "Invalid signature switch opcode: 0x068C704E={raw} (0xE021 skips SHA-256 and is forbidden; only 0xE023 or stock 0xD021 allowed)");
        en.put("swUiOk", "Menu version switch unlocked: 0x0681E9A2=0xBF00 (allows same-version / downgrade recognition)");
        en.put("swUiStockWarn", "Menu version check remains stock (0x0681E9A2=0xD100): camera menu will only accept higher versions");
        en.put("swUiBad", "Invalid menu version switch opcode: 0x0681E9A2={raw} (only 0xBF00 or stock 0xD100 allowed)");
        en.put("swUpdOk", "Updater version switch unlocked: 0x06867D12=0xBF00 (keeps MC801 model check, allows same-version / downgrade)");
        en.put("swUpdStockWarn", "Updater version increment check remains stock (0x06867D12=0xDA0B): downgrade / same-version reflash restricted");
        en.put("swUpdBad", "Invalid updater version switch opcode: 0x06867D12={raw} (only 0xBF00 or stock 0xDA0B allowed)");
        en.put("swSubOk", "Lens/accessory sub-firmware switch OK: 0x0681E9DE={raw}");
        en.put("swSubBad", "Invalid lens/accessory sub-firmware switch: 0x0681E9DE={raw} (only stock 0xD009 or 0xE00A allowed; 0xE009 breaks lens updates)");
        en.put("errTooLarge", "File too large ({size} B). Please select a firmware file under 200 MB.");
        MSG.put("en", en);

        Map<String, String> ja = new HashMap<>();
        ja.put("stage1", "段階 1 · 公式 UPD コンテナ全項目・校正保持フラグ・コンポーネント数・外層 CRC32");
        ja.put("stage2", "段階 2 · 全 48 分割メタデータ固定・AES-5 復号・23 必須保護領域・既定厳格ロック");
        ja.put("stage3", "段階 3 · 03_program.bin 47 コア保護領域・スイッチ検証・任意の機内ゲート認識");
        ja.put("wlUnknown", "ホワイトリストに不明なパーティション名があります: \"{name}\"");
        ja.put("wlHardLock", "必須保護領域はホワイトリストで解除できません: [{idx}] {name} ({lock})");
        ja.put("wlCore", "ホワイトリストは 24 個の制限領域専用です（[{idx}] {name} は既定で制御付き変更可）");
        ja.put("sizeBad", "ファイルサイズ不一致: {got} B（S5 V2.9 は厳密に {exp} B である必要があります）");
        ja.put("sizeOk", "コンテナサイズが公式 V2.9 ({exp} B) と完全一致");
        ja.put("hdrMismatch", "外層 0x000..0x040 と内層 0x2A0..0x2E0 の UPD ヘッダが不一致（実機 0x068C702E で拒否）");
        ja.put("hdrMatch", "外層・内層 0x40 バイト UPD ヘッダが完全一致");
        ja.put("hdrABad", "外層ヘッダ 0x000..0x01B が公式 V2.9 から逸脱！magic=\"{magic}\", hdr_size={hdrSz}, fmt_ver={fmtVer}, model=\"{model}\"");
        ja.put("hdrAOk", "外層ヘッダ 0x000..0x01B が完全一致（UPD\\0, hdr_size=0x200, fmt_ver=0x200, MC801 16B）");
        ja.put("verMismatch", "4 箇所の BCD バージョンが不一致: {list}");
        ja.put("verInvalid", "コンテナ BCD バージョンが不正: {bcd}（0 以外かつ各桁 0..9 が必須）");
        ja.put("verHigher", "コンテナ BCD バージョン {bcd} ({text})：公式 V2.9・解除済み機の双方で認識可能");
        ja.put("verSameOrLower", "コンテナ BCD バージョン {bcd} ({text} <= V2.9)：チャネル 4 復旧またはバージョン解除機向け");
        ja.put("hdr20Bad", "危険なヘッダフラグ hdr[0x20..0x23]={val}（厳密に 0x00010004 が必須！u_type={uType}!=4 は校正保持を破壊し、bit17={forceErase} は全 NAND 消去を誘発）");
        ja.put("hdr20Ok", "校正保持・消去フラグ hdr[0x20..0x23]=0x00010004 が完全一致（u_type=4 保持有効、bit17 全消去=0）");
        ja.put("hdrBBad", "外層ヘッダ 0x024..0x03F が公式 V2.9 から逸脱（crc_alg={crcAlg}, rsv30={rsv30}, enc_alg={encAlg}, data_off={dataOff}, payload_len={payloadLen}）");
        ja.put("hdrBOk", "外層ヘッダ 0x024..0x03F 全項目が完全一致（crc_alg=3, enc_alg=3, data_off=0x200, payload_len=0x0560EC00）");
        ja.put("crcBad", "外層 CRC32 不一致: ヘッダ={stored}, 実測={calc}（ファイル破損）");
        ja.put("crcOk", "外層 CRC32 検証合格 ({calc})");
        ja.put("padOuterBad", "外層ヘッダ予約領域 0x044..0x1FF に非ゼロバイトあり（CRC32 保護範囲外）");
        ja.put("padOuterOk", "外層ヘッダ予約領域 0x044..0x1FF はすべてゼロ");
        ja.put("tblHdrBad", "内層テーブルヘッダ 0x2E0..0x2EB 異常: first_rel={firstRel}, total_len={totalLen}, count={count}（0x1400 / 0x0560D800 / 48 が必須）");
        ja.put("tblHdrOk", "内層テーブルヘッダ 0x2E0..0x2EB が完全一致（first_rel=0x1400, total=0x0560D800, count=48）");
        ja.put("padTailBad", "コンポーネント表末尾パディング 0x142C..0x1600 に非ゼロバイトあり");
        ja.put("padTailOk", "コンポーネント表末尾パディング 0x142C..0x1600 はすべてゼロ");
        ja.put("compNameBad", "コンポーネント [{idx}] 12B 名称が公式 V2.9 から逸脱: got={got}（期待 \"{name}\"+NUL）");
        ja.put("compRelBad", "コンポーネント [{idx}] {name} rel_off が公式 V2.9 から逸脱: got={got}, expected={exp}");
        ja.put("compSizeBad", "コンポーネント [{idx}] {name} サイズが公式 V2.9 から逸脱: got={got}, expected={exp}");
        ja.put("compFlashBad", "絶対禁止：コンポーネント [{idx}] {name} の NAND 書込先 flash_addr が改変されています！got={got}, expected={exp}");
        ja.put("compEncBad", "コンポーネント [{idx}] {name} 暗号化種別が公式 V2.9 から逸脱: enc={got}（期待 {exp}）");
        ja.put("compRsvBad", "コンポーネント [{idx}] {name} 予約フィールド rsv[16] が非ゼロ");
        ja.put("compShaBad", "コンポーネント [{idx}] {name} 復号平文 SHA-256 がテーブルと不一致（実機 0x068C71B4 で 0x80000066 エラー）");
        ja.put("compMagicBad", "実行時ヘッダマジック破損 [{idx}] {name} ({label})！got={got}");
        ja.put("modBoot", "絶対禁止：ブート/レイアウト領域 [{idx}] {name} が変更されています！復旧不能な文鎮化の恐れがあります！");
        ja.put("modMcu", "絶対禁止：外部充電 MCU ファーム [{idx}] {name} が変更されています！NAND 書込前に外部 STM32 へ焼込まれチャネル 4 で復旧できません！");
        ja.put("modCal", "絶対禁止：校正/ブート/DTB 領域 [{idx}] {name} が変更されています！");
        ja.put("modPersist", "絶対禁止：機体・ユーザー永続 DB [{idx}] {name} が変更されています！");
        ja.put("modRestrAllowed", "制限領域 [{idx}] {name} が変更されています（明示ホワイトリスト許可・実行時ヘッダ正常）");
        ja.put("modRestrBlocked", "既定厳格ロック：制限領域 [{idx}] {name} がホワイトリスト未許可のまま変更されています！");
        ja.put("metaAllOk", "48/48 コンポーネントの不変メタデータ（name[12] / rel_off / size / flash_addr / enc / rsv[16]）が公式 V2.9 と 100% 一致");
        ja.put("shaAllOk", "48/48 コンポーネントの AES-5 復号平文 SHA-256 がコンテナ表と 100% 一致");
        ja.put("magicAllOk", "全 {ok}/{total} 項目の実行時ヘッダマジック / LOAD テーブル正常");
        ja.put("hardLockAllOk", "全 {count} 個の必須保護領域（ブート/校正/永続 DB/充電 MCU/DTB）が検証合格・0 バイト差分");
        ja.put("compSummaryNone", "なし（100% 純公式 V2.9）");
        ja.put("compSummary", "公式 V2.9 完全一致: {stock}/48；変更あり: {list}");
        ja.put("guardBad", "アップデータ構造ガード不一致 {name} @ {va}: got={got}, expected={exp}");
        ja.put("guardAllOk", "全 {count} 箇所の公式 V2.9 アップデータ構造ガード正常");
        ja.put("protBad", "コア保護領域が改変されています [{name}] ({lo}..{hi})！got={got}...");
        ja.put("protAllOk", "全 {ok}/{total} 個の公式 V2.9 コア保護領域 ({bytes} B) が 0 バイト差分（起動・RTOS/IRQ・イベント 125・Phase C 校正保持・暗号/NAND/SD ドライバ・.data 完全）");
        ja.put("gateStockInfo", "0x068C7274 は公式直通命令 41 98 64 23（外部サードパーティ機内ゲート未導入；汎用文鎮化防止検証は外部ゲートを必須としません）");
        ja.put("gateStockFail", "外部機内ゲート未導入：0x068C7274 は公式直通命令 41 98 64 23（requireGate オプション有効）");
        ja.put("gateCaveDirty", "予約領域 0x070F8000..0x070FA000 に 0xFF 以外のデータが存在します（残留データまたは領域衝突の可能性）");
        ja.put("gateBadTarget", "0x068C7274 の分岐先が不正: {tgt}（予約領域 {cave} のみ許可）");
        ja.put("gateUnknownPayload", "0x068C7274 が 0x070F8000 へ分岐していますが、既知ゲート指紋と SHA-256 が一致しません（破損または衝突）");
        ja.put("gateTailDirty", "0x070F8000 ゲート予約領域の末尾 {lo}..{hi} に非 0xFF データあり");
        ja.put("gateLegacyWarn", "既知の旧版外部ゲート [{id}] @ {tgt} ({size} B) を検出（外部ビルド済バイナリ；出所確認または v2 推奨）");
        ja.put("gateMatchPass", "既知の外部機内ゲート [{id}] @ {tgt} ({size} B、SHA-256 一致・末尾正常；外部ツール lumix-s5-safe-updater 由来)");
        ja.put("gateIllegalOp", "0x068C7274 の命令が不正: {hex}（公式 41986423 または正当な B.W 0x070F8000 のみ許可）");
        ja.put("stockV29Warn", "未解除ファーム警告：100% 純公式 V2.9 ファームウェアです（ECDSA 0xD021 / UI 0xD100 / 更新 0xDA0B がすべて標準ロック状態；公式復旧に利用可能ですが、書き込み後は公式署名検証とバージョン制限に戻ります）");
        ja.put("swEcdsaOk", "署名スイッチ解除済み: 0x068C704E=0xE023（ECDSA 無効化、コンポーネント別 SHA-256 維持）");
        ja.put("swEcdsaStockWarn", "ECDSA 検証は公式 0x068C704E=0xD021 のまま（安全に更新可能ですが、次回の非公式更新時は再度 RAM 解除が必要です）");
        ja.put("swEcdsaBad", "署名スイッチ命令が不正: 0x068C704E={raw}（SHA-256 をスキップする 0xE021 や破損命令は禁止；0xE023 または公式 0xD021 のみ許可）");
        ja.put("swUiOk", "メニューバージョン制限解除済み: 0x0681E9A2=0xBF00（同版・ダウングレード認識可）");
        ja.put("swUiStockWarn", "メニューバージョン判定は公式 0x0681E9A2=0xD100 のまま（上位バージョンのみ認識）");
        ja.put("swUiBad", "メニューバージョン命令が不正: 0x0681E9A2={raw}（0xBF00 または公式 0xD100 のみ許可）");
        ja.put("swUpdOk", "アップデータバージョン制限解除済み: 0x06867D12=0xBF00（MC801 機種検証維持・自由昇降級可）");
        ja.put("swUpdStockWarn", "アップデータバージョン制限は公式 0x06867D12=0xDA0B のまま（同版再書込・ダウングレード制限あり）");
        ja.put("swUpdBad", "アップデータバージョン命令が不正: 0x06867D12={raw}（0xBF00 または公式 0xDA0B のみ許可）");
        ja.put("swSubOk", "レンズ/アクセサリ子ファームスイッチ正常: 0x0681E9DE={raw}");
        ja.put("swSubBad", "レンズ/アクセサリ子ファームスイッチ不正: 0x0681E9DE={raw}（公式 0xD009 または 0xE00A のみ許可；0xE009 はレンズ更新を破壊）");
        ja.put("errTooLarge", "ファイルサイズが大きすぎます ({size} B)。200 MB 以下のファイルを選択してください。");
        MSG.put("ja", ja);
    }

    private static String tr(String lang, String key, Object... kv) {
        Map<String, String> dict = MSG.get(lang);
        if (dict == null) dict = MSG.get("zh");
        String text = dict.get(key);
        if (text == null) text = MSG.get("zh").get(key);
        if (text == null) text = key;
        for (int i = 0; i + 1 < kv.length; i += 2) {
            text = text.replace("{" + kv[i] + "}", String.valueOf(kv[i + 1]));
        }
        return text;
    }

    public static final class Options {
        public boolean strict = false;
        public boolean requireGate = false;
        public boolean requireUnlockSwitches = false;
        public List<String> allowPartitions = Collections.emptyList();
        public String lang = "zh";
        public String fileName = "";
        public String filePath = "";
    }

    private static final class CheckItem {
        final String status;
        final String message;

        CheckItem(String status, String message) {
            this.status = status;
            this.message = message;
        }
    }

    private static final class Recorder {
        final List<List<CheckItem>> stages = Arrays.asList(new ArrayList<>(), new ArrayList<>(), new ArrayList<>());
        final List<String> failures = new ArrayList<>();
        final List<String> warnings = new ArrayList<>();
        int passCount = 0;
        int infoCount = 0;

        void record(int stageIdx, String status, String message) {
            stages.get(stageIdx).add(new CheckItem(status, message));
            if ("fail".equals(status)) failures.add(message);
            else if ("warn".equals(status)) warnings.add(message);
            else if ("pass".equals(status)) passCount++;
            else infoCount++;
        }

        void insertAt(int stageIdx, int pos, String status, String message) {
            stages.get(stageIdx).add(Math.min(pos, stages.get(stageIdx).size()), new CheckItem(status, message));
            if ("fail".equals(status)) failures.add(message);
            else if ("warn".equals(status)) warnings.add(message);
            else if ("pass".equals(status)) passCount++;
            else infoCount++;
        }
    }

    private static final class HashingStream {
        final InputStream in;
        final MessageDigest fileSha;
        final CRC32 outerCrc = new CRC32();
        long pos = 0;

        HashingStream(InputStream in) throws Exception {
            this.in = in;
            this.fileSha = MessageDigest.getInstance("SHA-256");
        }

        int readInto(byte[] dst, int off, int len) throws Exception {
            int total = 0;
            while (total < len) {
                int n = in.read(dst, off + total, len - total);
                if (n < 0) break;
                if (n == 0) continue;
                updateDigests(dst, off + total, n);
                total += n;
            }
            return total;
        }

        void skipBytes(long count) throws Exception {
            byte[] scratch = new byte[65536];
            long rem = count;
            while (rem > 0) {
                int want = (int) Math.min(scratch.length, rem);
                int n = readInto(scratch, 0, want);
                if (n <= 0) break;
                rem -= n;
            }
        }

        void drainToEnd(long maxBytes) throws Exception {
            byte[] scratch = new byte[65536];
            while (true) {
                int n = in.read(scratch, 0, scratch.length);
                if (n < 0) break;
                if (n == 0) continue;
                updateDigests(scratch, 0, n);
                if (pos > maxBytes) {
                    throw new IllegalStateException("TOO_LARGE:" + pos);
                }
            }
        }

        private void updateDigests(byte[] buf, int off, int len) {
            fileSha.update(buf, off, len);
            long chunkEnd = pos + len;
            if (chunkEnd > DATA_BASE) {
                int crcStart = pos >= DATA_BASE ? off : (int) (off + (DATA_BASE - pos));
                int crcLen = len - (crcStart - off);
                if (crcLen > 0) outerCrc.update(buf, crcStart, crcLen);
            }
            pos = chunkEnd;
        }
    }

    private FirmwareSafety() {}

    public static JSONObject verifyBytes(byte[] raw, Options opts) throws Exception {
        return verifyStream(new ByteArrayInputStream(raw), raw.length, opts);
    }

    /**
     * Streams and verifies a DC-S5 V2.9 firmware container in a single forward pass.
     *
     * @param input     open InputStream positioned at byte 0
     * @param knownSize file size in bytes if known from metadata, or -1 if unknown
     * @param opts      verification options (null uses defaults)
     */
    public static JSONObject verifyStream(InputStream input, long knownSize, Options opts) throws Exception {
        if (opts == null) opts = new Options();
        String lang = opts.lang != null ? opts.lang : "zh";
        long t0 = System.currentTimeMillis();

        if (knownSize > MAX_READ_SIZE) {
            JSONObject err = new JSONObject();
            err.put("ok", false);
            err.put("error", tr(lang, "errTooLarge", "size", fmtNum(knownSize)));
            return err;
        }

        Set<String> allowSet = new HashSet<>();
        if (opts.allowPartitions != null) {
            for (String p : opts.allowPartitions) {
                if (p != null && !p.trim().isEmpty()) allowSet.add(p.trim());
            }
        }

        Recorder rec = new Recorder();
        JSONObject summary = new JSONObject();
        summary.put("model", "");
        summary.put("versionBcd", JSONObject.NULL);
        summary.put("versionText", "");
        summary.put("crc32", JSONObject.NULL);
        summary.put("stockCount", 0);
        summary.put("totalComponents", COMPONENT_COUNT);
        summary.put("modifiedComponents", new JSONArray());
        summary.put("isStockV29", false);
        summary.put("imageKind", "unsafe");
        summary.put("hasInCameraGate", false);
        summary.put("inCameraGateTarget", JSONObject.NULL);
        summary.put("inCameraGateId", JSONObject.NULL);
        summary.put("requireGate", opts.requireGate);
        summary.put("allowNoGate", !opts.requireGate);
        summary.put("allowPartitions", new JSONArray(allowSet));
        JSONObject emptySwitches = new JSONObject();
        emptySwitches.put("ecdsa", JSONObject.NULL);
        emptySwitches.put("uiBtn", JSONObject.NULL);
        emptySwitches.put("updVer", JSONObject.NULL);
        emptySwitches.put("subVer", JSONObject.NULL);
        summary.put("switches", emptySwitches);
        summary.put("protectedRegionsOk", 0);
        summary.put("protectedRegionsTotal", V29_PROTECTED_PROGRAM_REGIONS.length);
        summary.put("protectedBytes", 0);

        // Validate allowPartitions whitelist
        for (String pname : allowSet) {
            ComponentSpec spec = COMP_BY_NAME.get(pname);
            if (spec == null) {
                rec.record(1, "fail", tr(lang, "wlUnknown", "name", pname));
            } else if (HARD_LOCK_TYPES.contains(spec.lock)) {
                rec.record(1, "fail", tr(lang, "wlHardLock", "idx", spec.idx, "name", spec.name, "lock", spec.lock));
            } else if ("CORE".equals(spec.lock)) {
                rec.record(1, "fail", tr(lang, "wlCore", "idx", spec.idx, "name", spec.name));
            }
        }

        HashingStream hs = new HashingStream(input);

        // If knownSize is known and != EXPECTED_FILE_SIZE, hash stream and bail early like desktop
        if (knownSize >= 0 && knownSize != EXPECTED_FILE_SIZE) {
            try {
                hs.drainToEnd(MAX_READ_SIZE);
            } catch (IllegalStateException over) {
                JSONObject err = new JSONObject();
                err.put("ok", false);
                err.put("error", tr(lang, "errTooLarge", "size", fmtNum(hs.pos)));
                return err;
            }
            rec.record(0, "fail", tr(lang, "sizeBad", "got", fmtNum(hs.pos), "exp", fmtNum(EXPECTED_FILE_SIZE)));
            return buildResult(t0, opts, lang, hs.pos, LumixProtocol.toHex(hs.fileSha.digest()), summary, rec);
        }

        // Read header + component table prefix (0x1600 bytes)
        byte[] hdr = new byte[HEADER_PREFIX_SIZE];
        int hdrRead = hs.readInto(hdr, 0, HEADER_PREFIX_SIZE);
        if (hdrRead < HEADER_PREFIX_SIZE) {
            rec.record(0, "fail", tr(lang, "sizeBad", "got", fmtNum(hs.pos), "exp", fmtNum(EXPECTED_FILE_SIZE)));
            return buildResult(t0, opts, lang, hs.pos, LumixProtocol.toHex(hs.fileSha.digest()), summary, rec);
        }

        // Stage 1 checks (header prefix; outer CRC32 will be inserted after streaming to EOF)
        rec.record(0, "pass", tr(lang, "sizeOk", "exp", fmtNum(EXPECTED_FILE_SIZE)));

        if (!regionEquals(hdr, 0x000, hdr, 0x2A0, 0x040)) {
            rec.record(0, "fail", tr(lang, "hdrMismatch"));
        } else {
            rec.record(0, "pass", tr(lang, "hdrMatch"));
        }

        String modelRaw = new String(hdr, 0x00C, 16, StandardCharsets.US_ASCII);
        int nulIdx = modelRaw.indexOf('\0');
        String model = nulIdx >= 0 ? modelRaw.substring(0, nulIdx) : modelRaw;
        summary.put("model", model);

        if (!regionEquals(hdr, 0x000, STOCK_HDR_A_28B, 0, 0x01C)) {
            String magic = new String(hdr, 0, 4, StandardCharsets.US_ASCII);
            long hdrSz = readU32LE(hdr, 0x04);
            long fmtVer = readU32LE(hdr, 0x08);
            rec.record(0, "fail", tr(lang, "hdrABad", "magic", magic, "hdrSz", LumixProtocol.hexAddr(hdrSz),
                    "fmtVer", LumixProtocol.hexAddr(fmtVer), "model", model));
        } else {
            rec.record(0, "pass", tr(lang, "hdrAOk"));
        }

        int[] verOffsets = {0x01C, 0x01E, 0x2BC, 0x2BE};
        int[] verFields = new int[4];
        Set<Integer> verSet = new HashSet<>();
        for (int i = 0; i < 4; i++) {
            verFields[i] = readU16LE(hdr, verOffsets[i]);
            verSet.add(verFields[i]);
        }
        if (verSet.size() != 1) {
            StringBuilder list = new StringBuilder();
            for (int i = 0; i < 4; i++) {
                if (i > 0) list.append(", ");
                list.append(LumixProtocol.hexWord(verFields[i]));
            }
            rec.record(0, "fail", tr(lang, "verMismatch", "list", list.toString()));
        } else {
            int v = verFields[0];
            summary.put("versionBcd", LumixProtocol.hexWord(v));
            if (!isValidBcd16(v)) {
                summary.put("versionText", "INVALID");
                rec.record(0, "fail", tr(lang, "verInvalid", "bcd", LumixProtocol.hexWord(v)));
            } else {
                String vText = formatBcd16(v);
                summary.put("versionText", vText);
                if (v > 0x0290) {
                    rec.record(0, "pass", tr(lang, "verHigher", "bcd", LumixProtocol.hexWord(v), "text", vText));
                } else {
                    rec.record(0, "info", tr(lang, "verSameOrLower", "bcd", LumixProtocol.hexWord(v), "text", vText));
                }
            }
        }

        long hdr20u32 = readU32LE(hdr, 0x20);
        if (hdr20u32 != 0x00010004L) {
            long uType = hdr20u32 & 0x0FL;
            long forceErase = (hdr20u32 >>> 17) & 1L;
            rec.record(0, "fail", tr(lang, "hdr20Bad", "val", LumixProtocol.hexAddr(hdr20u32),
                    "uType", uType, "forceErase", forceErase));
        } else {
            rec.record(0, "pass", tr(lang, "hdr20Ok"));
        }

        if (!regionEquals(hdr, 0x024, STOCK_HDR_B_32B, 4, 0x01C)) {
            rec.record(0, "fail", tr(lang, "hdrBBad",
                    "crcAlg", readU32LE(hdr, 0x2C),
                    "rsv30", readU32LE(hdr, 0x30),
                    "encAlg", readU32LE(hdr, 0x34),
                    "dataOff", LumixProtocol.hexAddr(readU32LE(hdr, 0x38)),
                    "payloadLen", LumixProtocol.hexAddr(readU32LE(hdr, 0x3C))));
        } else {
            rec.record(0, "pass", tr(lang, "hdrBOk"));
        }

        long storedCrc = readU32LE(hdr, 0x40);
        int crcInsertPos = rec.stages.get(0).size();

        if (!isAllByte(hdr, 0x044, 0x200 - 0x044, 0)) {
            rec.record(0, "fail", tr(lang, "padOuterBad"));
        } else {
            rec.record(0, "pass", tr(lang, "padOuterOk"));
        }

        long firstRelOff = readU32LE(hdr, 0x2E0);
        long dataTotalLen = readU32LE(hdr, 0x2E4);
        long entryCount = readU32LE(hdr, 0x2E8);
        if (firstRelOff != EXPECTED_FIRST_REL_OFF || dataTotalLen != EXPECTED_DATA_TOTAL_LEN || entryCount != COMPONENT_COUNT) {
            rec.record(0, "fail", tr(lang, "tblHdrBad",
                    "firstRel", LumixProtocol.hexAddr(firstRelOff),
                    "totalLen", LumixProtocol.hexAddr(dataTotalLen),
                    "count", entryCount));
        } else {
            rec.record(0, "pass", tr(lang, "tblHdrOk"));
        }

        if (!isAllByte(hdr, 0x142C, 0x1600 - 0x142C, 0)) {
            rec.record(0, "fail", tr(lang, "padTailBad"));
        } else {
            rec.record(0, "pass", tr(lang, "padTailOk"));
        }

        // Stage 2: Stream all 48 components in strictly contiguous offset order
        int stockCount = 0;
        int shaTableOk = 0;
        int metaOk = 0;
        int magicOk = 0;
        int hardLockOk = 0;
        JSONArray modified = new JSONArray();
        List<String> modifiedNames = new ArrayList<>();
        byte[] progPlain = null;
        boolean truncated = false;

        for (int i = 0; i < COMPONENT_COUNT; i++) {
            ComponentSpec spec = V29_STOCK_COMPONENTS[i];
            int o = TABLE_BASE + i * ENTRY_SIZE;
            byte[] expNameBuf = new byte[12];
            byte[] nameAscii = spec.name.getBytes(StandardCharsets.US_ASCII);
            System.arraycopy(nameAscii, 0, expNameBuf, 0, Math.min(12, nameAscii.length));

            long relOff = readU32LE(hdr, o + 0x0C);
            long size = readU32LE(hdr, o + 0x10);
            long flashAddr = readU32LE(hdr, o + 0x14);
            long enc = readU32LE(hdr, o + 0x18);
            String tblSha = LumixProtocol.toHex(Arrays.copyOfRange(hdr, o + 0x1C, o + 0x3C));
            byte[] iv = Arrays.copyOfRange(hdr, o + 0x3C, o + 0x4C);

            boolean entryMetaGood = true;
            if (!regionEquals(hdr, o, expNameBuf, 0, 12)) {
                rec.record(1, "fail", tr(lang, "compNameBad", "idx", i,
                        "got", LumixProtocol.toHex(Arrays.copyOfRange(hdr, o, o + 12)), "name", spec.name));
                entryMetaGood = false;
            }
            if (relOff != spec.relOff) {
                rec.record(1, "fail", tr(lang, "compRelBad", "idx", i, "name", spec.name,
                        "got", LumixProtocol.hexAddr(relOff), "exp", LumixProtocol.hexAddr(spec.relOff)));
                entryMetaGood = false;
            }
            if (size != spec.bytes) {
                rec.record(1, "fail", tr(lang, "compSizeBad", "idx", i, "name", spec.name,
                        "got", size, "exp", spec.bytes));
                entryMetaGood = false;
            }
            if (flashAddr != spec.flashAddr) {
                rec.record(1, "fail", tr(lang, "compFlashBad", "idx", i, "name", spec.name,
                        "got", LumixProtocol.hexAddr(flashAddr), "exp", LumixProtocol.hexAddr(spec.flashAddr)));
                entryMetaGood = false;
            }
            if (enc != spec.enc) {
                rec.record(1, "fail", tr(lang, "compEncBad", "idx", i, "name", spec.name,
                        "got", enc, "exp", spec.enc));
                entryMetaGood = false;
            }
            if (!isAllByte(hdr, o + 0x4C, 16, 0)) {
                rec.record(1, "fail", tr(lang, "compRsvBad", "idx", i, "name", spec.name));
                entryMetaGood = false;
            }

            // Advance stream over this component's official slice
            long expectedFileOff = spec.relOff + DATA_BASE;
            if (hs.pos < expectedFileOff) {
                hs.skipBytes(expectedFileOff - hs.pos);
            }

            if (!entryMetaGood) {
                if (spec.bytes > 0) hs.skipBytes(spec.bytes);
                continue;
            }
            metaOk++;

            byte[] compRaw = new byte[spec.bytes];
            int gotBytes = spec.bytes > 0 ? hs.readInto(compRaw, 0, spec.bytes) : 0;
            if (gotBytes < spec.bytes) {
                truncated = true;
                break;
            }

            byte[] plain = (enc == 3 && spec.bytes > 0) ? decryptAes5Cbc(compRaw, 0, spec.bytes, iv) : compRaw;
            String gotSha = sha256Hex(plain, 0, plain.length);

            if (!gotSha.equals(tblSha)) {
                rec.record(1, "fail", tr(lang, "compShaBad", "idx", i, "name", spec.name));
                continue;
            }
            shaTableOk++;

            MagicSpec magicSpec = V29_PARTITION_MAGIC_CHECKS.get(i);
            if (magicSpec != null) {
                if (plain.length < magicSpec.off + magicSpec.bytes.length
                        || !regionEquals(plain, magicSpec.off, magicSpec.bytes, 0, magicSpec.bytes.length)) {
                    byte[] gotSlice = Arrays.copyOfRange(plain, Math.min(magicSpec.off, plain.length),
                            Math.min(magicSpec.off + magicSpec.bytes.length, plain.length));
                    rec.record(1, "fail", tr(lang, "compMagicBad", "idx", i, "name", spec.name,
                            "label", magicSpec.label, "got", LumixProtocol.toHex(gotSlice)));
                } else {
                    magicOk++;
                }
            }

            if (i == 3) progPlain = plain;

            if (gotSha.equals(spec.sha256)) {
                stockCount++;
                if (HARD_LOCK_TYPES.contains(spec.lock)) hardLockOk++;
            } else {
                JSONObject modObj = new JSONObject();
                modObj.put("idx", i);
                modObj.put("name", spec.name);
                modObj.put("lock", spec.lock);
                modObj.put("sha256", gotSha);
                modified.put(modObj);
                modifiedNames.add("[" + i + "]" + spec.name);

                if ("BOOT".equals(spec.lock)) {
                    rec.record(1, "fail", tr(lang, "modBoot", "idx", i, "name", spec.name));
                } else if ("HW_MCU".equals(spec.lock)) {
                    rec.record(1, "fail", tr(lang, "modMcu", "idx", i, "name", spec.name));
                } else if ("HW_CAL".equals(spec.lock)) {
                    rec.record(1, "fail", tr(lang, "modCal", "idx", i, "name", spec.name));
                } else if ("PERSIST_DB".equals(spec.lock)) {
                    rec.record(1, "fail", tr(lang, "modPersist", "idx", i, "name", spec.name));
                } else if ("RESTRICTED".equals(spec.lock)) {
                    if (allowSet.contains(spec.name)) {
                        rec.record(1, "info", tr(lang, "modRestrAllowed", "idx", i, "name", spec.name));
                    } else {
                        rec.record(1, "fail", tr(lang, "modRestrBlocked", "idx", i, "name", spec.name));
                    }
                }
            }
        }

        // Drain any remaining bytes if the file was larger than EXPECTED_FILE_SIZE
        try {
            hs.drainToEnd(MAX_READ_SIZE);
        } catch (IllegalStateException over) {
            JSONObject err = new JSONObject();
            err.put("ok", false);
            err.put("error", tr(lang, "errTooLarge", "size", fmtNum(hs.pos)));
            return err;
        }

        String fileSha256 = LumixProtocol.toHex(hs.fileSha.digest());

        // If stream size turned out not to match EXPECTED_FILE_SIZE (when knownSize was -1)
        if (truncated || hs.pos != EXPECTED_FILE_SIZE) {
            Recorder sizeRec = new Recorder();
            sizeRec.record(0, "fail", tr(lang, "sizeBad", "got", fmtNum(hs.pos), "exp", fmtNum(EXPECTED_FILE_SIZE)));
            return buildResult(t0, opts, lang, hs.pos, fileSha256, summary, sizeRec);
        }

        // Finalize outer CRC32 check in Stage 1
        long calcCrc = hs.outerCrc.getValue() & 0xFFFFFFFFL;
        summary.put("crc32", LumixProtocol.hexAddr(calcCrc));
        if (storedCrc != calcCrc) {
            rec.insertAt(0, crcInsertPos, "fail", tr(lang, "crcBad",
                    "stored", LumixProtocol.hexAddr(storedCrc), "calc", LumixProtocol.hexAddr(calcCrc)));
        } else {
            rec.insertAt(0, crcInsertPos, "pass", tr(lang, "crcOk", "calc", LumixProtocol.hexAddr(calcCrc)));
        }

        summary.put("stockCount", stockCount);
        summary.put("modifiedComponents", modified);

        if (metaOk == COMPONENT_COUNT) rec.record(1, "pass", tr(lang, "metaAllOk"));
        if (shaTableOk == COMPONENT_COUNT) rec.record(1, "pass", tr(lang, "shaAllOk"));
        if (magicOk == V29_PARTITION_MAGIC_CHECKS.size()) {
            rec.record(1, "pass", tr(lang, "magicAllOk", "ok", magicOk, "total", V29_PARTITION_MAGIC_CHECKS.size()));
        }
        if (hardLockOk == HARD_LOCK_COUNT) {
            rec.record(1, "pass", tr(lang, "hardLockAllOk", "count", HARD_LOCK_COUNT));
        }
        rec.record(1, "info", tr(lang, "compSummary",
                "stock", stockCount,
                "list", modifiedNames.isEmpty() ? tr(lang, "compSummaryNone") : String.join(", ", modifiedNames)));

        // Stage 3: 03_program.bin 47 Protected Regions, Gate & Switch Policy
        if (progPlain != null) {
            boolean allComponentsStock = rec.failures.isEmpty()
                    && metaOk == COMPONENT_COUNT
                    && shaTableOk == COMPONENT_COUNT
                    && magicOk == V29_PARTITION_MAGIC_CHECKS.size()
                    && stockCount == COMPONENT_COUNT
                    && modified.length() == 0;
            inspectProgramStage(progPlain, opts.requireGate, opts.requireUnlockSwitches,
                    allComponentsStock, lang, rec, summary);
        }

        return buildResult(t0, opts, lang, hs.pos, fileSha256, summary, rec);
    }

    private static void inspectProgramStage(byte[] progPlain, boolean requireGate, boolean requireUnlockSwitches,
                                            boolean allComponentsStock, String lang,
                                            Recorder rec, JSONObject summary) throws Exception {
        boolean guardOk = true;
        for (GuardSpec g : V29_UPDATER_GUARDS) {
            int got = readU16LE(progPlain, (int) (g.va - PROG_BASE_LOW));
            if (got != g.expectedU16) {
                rec.record(2, "fail", tr(lang, "guardBad", "name", g.name,
                        "va", LumixProtocol.hexAddr(g.va), "got", LumixProtocol.hexWord(got),
                        "exp", LumixProtocol.hexWord(g.expectedU16)));
                guardOk = false;
            }
        }
        if (guardOk) rec.record(2, "pass", tr(lang, "guardAllOk", "count", V29_UPDATER_GUARDS.length));

        int protectedOk = 0;
        long protectedBytes = 0;
        for (ProtectedRegion reg : V29_PROTECTED_PROGRAM_REGIONS) {
            int off = (int) (reg.lo - PROG_BASE_LOW);
            int len = (int) (reg.hi - reg.lo);
            protectedBytes += len;
            String got = sha256Hex(progPlain, off, len);
            if (!got.equals(reg.sha256)) {
                rec.record(2, "fail", tr(lang, "protBad", "name", reg.name,
                        "lo", LumixProtocol.hexAddr(reg.lo), "hi", LumixProtocol.hexAddr(reg.hi),
                        "got", got.substring(0, 16)));
            } else {
                protectedOk++;
            }
        }
        summary.put("protectedRegionsOk", protectedOk);
        summary.put("protectedBytes", protectedBytes);
        if (protectedOk == V29_PROTECTED_PROGRAM_REGIONS.length) {
            rec.record(2, "pass", tr(lang, "protAllOk", "ok", protectedOk,
                    "total", V29_PROTECTED_PROGRAM_REGIONS.length, "bytes", fmtNum(protectedBytes)));
        }

        int gateOff = (int) (0x068C7274L - PROG_BASE_LOW);
        int caveStartOff = (int) (GATE_CAVE_VA - PROG_BASE_LOW);
        int caveEndOff = (int) (GATE_CAVE_LIMIT_VA - PROG_BASE_LOW);
        String gateHex = LumixProtocol.toHex(Arrays.copyOfRange(progPlain, gateOff, gateOff + 4));
        boolean caveIsAllFF = isAllByte(progPlain, caveStartOff, caveEndOff - caveStartOff, 0xFF);

        if ("41986423".equals(gateHex)) {
            if (requireGate) rec.record(2, "fail", tr(lang, "gateStockFail"));
            else rec.record(2, "info", tr(lang, "gateStockInfo"));
            if (!caveIsAllFF) rec.record(2, "warn", tr(lang, "gateCaveDirty"));
        } else {
            int hw1 = readU16LE(progPlain, gateOff);
            int hw2 = readU16LE(progPlain, gateOff + 2);
            Long tgt = decodeThumbBranchW(0x068C7274L, hw1, hw2);
            if (tgt == null) {
                rec.record(2, "fail", tr(lang, "gateIllegalOp", "hex", gateHex));
            } else if (tgt != GATE_CAVE_VA) {
                rec.record(2, "fail", tr(lang, "gateBadTarget", "tgt", LumixProtocol.hexAddr(tgt),
                        "cave", LumixProtocol.hexAddr(GATE_CAVE_VA)));
            } else {
                GateSpec matchedGate = null;
                for (GateSpec g : KNOWN_GATES) {
                    if (caveStartOff + g.size <= progPlain.length
                            && sha256Hex(progPlain, caveStartOff, g.size).equals(g.sha256)) {
                        matchedGate = g;
                        break;
                    }
                }
                if (matchedGate == null) {
                    rec.record(2, "fail", tr(lang, "gateUnknownPayload"));
                } else if (!isAllByte(progPlain, caveStartOff + matchedGate.size,
                        caveEndOff - (caveStartOff + matchedGate.size), 0xFF)) {
                    rec.record(2, "fail", tr(lang, "gateTailDirty",
                            "lo", LumixProtocol.hexAddr(GATE_CAVE_VA + matchedGate.size),
                            "hi", LumixProtocol.hexAddr(GATE_CAVE_LIMIT_VA)));
                } else {
                    summary.put("hasInCameraGate", true);
                    summary.put("inCameraGateTarget", LumixProtocol.hexAddr(tgt));
                    summary.put("inCameraGateId", matchedGate.id);
                    if (matchedGate.legacy) {
                        rec.record(2, "warn", tr(lang, "gateLegacyWarn", "id", matchedGate.id,
                                "tgt", LumixProtocol.hexAddr(tgt), "size", matchedGate.size));
                    } else {
                        rec.record(2, "pass", tr(lang, "gateMatchPass", "id", matchedGate.id,
                                "tgt", LumixProtocol.hexAddr(tgt), "size", matchedGate.size));
                    }
                }
            }
        }

        int vEcdsa = readU16LE(progPlain, (int) (0x068C704EL - PROG_BASE_LOW));
        int vUiBtn = readU16LE(progPlain, (int) (0x0681E9A2L - PROG_BASE_LOW));
        int vUpdVer = readU16LE(progPlain, (int) (0x06867D12L - PROG_BASE_LOW));
        int vSubVer = readU16LE(progPlain, (int) (0x0681E9DEL - PROG_BASE_LOW));

        String ecdsaState = vEcdsa == SWITCH_UNLOCKED_ECDSA ? "unlocked" : vEcdsa == SWITCH_STOCK_ECDSA ? "stock" : "invalid";
        String uiBtnState = vUiBtn == SWITCH_UNLOCKED_UI_BTN ? "unlocked" : vUiBtn == SWITCH_STOCK_UI_BTN ? "stock" : "invalid";
        String updVerState = vUpdVer == SWITCH_UNLOCKED_UPD_VER ? "unlocked" : vUpdVer == SWITCH_STOCK_UPD_VER ? "stock" : "invalid";
        String subVerState = vSubVer == SWITCH_UNLOCKED_SUB_VER ? "unlocked" : vSubVer == SWITCH_STOCK_SUB_VER ? "stock" : "invalid";

        String verBcd = summary.isNull("versionBcd") ? null : summary.optString("versionBcd", null);
        boolean isPureStockProgram = allComponentsStock
                && (verBcd == null || "0x0290".equals(verBcd))
                && "41986423".equals(gateHex)
                && caveIsAllFF
                && "stock".equals(ecdsaState)
                && "stock".equals(uiBtnState)
                && "stock".equals(updVerState)
                && "stock".equals(subVerState);

        summary.put("isStockV29", isPureStockProgram);
        JSONObject switches = new JSONObject();
        switches.put("ecdsa", makeSwitch("0x068C704E", vEcdsa, "0xE023", "0xD021", ecdsaState,
                "unlocked".equals(ecdsaState) || ("stock".equals(ecdsaState) && !requireUnlockSwitches)));
        switches.put("uiBtn", makeSwitch("0x0681E9A2", vUiBtn, "0xBF00", "0xD100", uiBtnState,
                "unlocked".equals(uiBtnState) || ("stock".equals(uiBtnState) && !requireUnlockSwitches)));
        switches.put("updVer", makeSwitch("0x06867D12", vUpdVer, "0xBF00", "0xDA0B", updVerState,
                "unlocked".equals(updVerState) || ("stock".equals(updVerState) && !requireUnlockSwitches)));
        JSONObject subObj = new JSONObject();
        subObj.put("addr", "0x0681E9DE");
        subObj.put("raw", LumixProtocol.hexWord(vSubVer));
        subObj.put("allowed", new JSONArray(Arrays.asList("0xD009", "0xE00A")));
        subObj.put("state", subVerState);
        subObj.put("ok", !"invalid".equals(subVerState));
        switches.put("subVer", subObj);
        summary.put("switches", switches);

        if (isPureStockProgram) {
            rec.record(2, requireUnlockSwitches ? "fail" : "warn", tr(lang, "stockV29Warn"));
            rec.record(2, "pass", tr(lang, "swSubOk", "raw", LumixProtocol.hexWord(vSubVer)));
            return;
        }

        if ("unlocked".equals(ecdsaState)) rec.record(2, "pass", tr(lang, "swEcdsaOk"));
        else if ("stock".equals(ecdsaState)) rec.record(2, requireUnlockSwitches ? "fail" : "warn", tr(lang, "swEcdsaStockWarn"));
        else rec.record(2, "fail", tr(lang, "swEcdsaBad", "raw", LumixProtocol.hexWord(vEcdsa)));

        if ("unlocked".equals(uiBtnState)) rec.record(2, "pass", tr(lang, "swUiOk"));
        else if ("stock".equals(uiBtnState)) rec.record(2, requireUnlockSwitches ? "fail" : "warn", tr(lang, "swUiStockWarn"));
        else rec.record(2, "fail", tr(lang, "swUiBad", "raw", LumixProtocol.hexWord(vUiBtn)));

        if ("unlocked".equals(updVerState)) rec.record(2, "pass", tr(lang, "swUpdOk"));
        else if ("stock".equals(updVerState)) rec.record(2, requireUnlockSwitches ? "fail" : "warn", tr(lang, "swUpdStockWarn"));
        else rec.record(2, "fail", tr(lang, "swUpdBad", "raw", LumixProtocol.hexWord(vUpdVer)));

        if ("invalid".equals(subVerState)) rec.record(2, "fail", tr(lang, "swSubBad", "raw", LumixProtocol.hexWord(vSubVer)));
        else rec.record(2, "pass", tr(lang, "swSubOk", "raw", LumixProtocol.hexWord(vSubVer)));
    }

    private static JSONObject makeSwitch(String addr, int rawVal, String expected, String stock, String state, boolean ok) throws Exception {
        JSONObject obj = new JSONObject();
        obj.put("addr", addr);
        obj.put("raw", LumixProtocol.hexWord(rawVal));
        obj.put("expected", expected);
        obj.put("stock", stock);
        obj.put("state", state);
        obj.put("ok", ok);
        return obj;
    }

    private static JSONObject buildResult(long t0, Options opts, String lang, long size, String fileSha256,
                                          JSONObject summary, Recorder rec) throws Exception {
        long elapsedMs = System.currentTimeMillis() - t0;
        boolean failed = !rec.failures.isEmpty() || (opts.strict && !rec.warnings.isEmpty());
        String imageKind = failed
                ? "unsafe"
                : summary.optBoolean("isStockV29", false)
                ? "stock-v29"
                : summary.optBoolean("hasInCameraGate", false)
                ? "custom-gated"
                : "custom-safe";
        summary.put("imageKind", imageKind);
        summary.put("failCount", rec.failures.size());
        summary.put("warnCount", rec.warnings.size());
        summary.put("infoCount", rec.infoCount);
        summary.put("passCount", rec.passCount);

        String[] stageIds = {"container", "components", "program"};
        String[] stageTitleKeys = {"stage1", "stage2", "stage3"};
        JSONArray stagesArr = new JSONArray();
        for (int i = 0; i < 3; i++) {
            List<CheckItem> list = rec.stages.get(i);
            if (list.isEmpty()) continue;
            JSONObject st = new JSONObject();
            st.put("id", stageIds[i]);
            st.put("title", tr(lang, stageTitleKeys[i]));
            JSONArray checksArr = new JSONArray();
            for (CheckItem item : list) {
                JSONObject c = new JSONObject();
                c.put("status", item.status);
                c.put("message", item.message);
                checksArr.put(c);
            }
            st.put("checks", checksArr);
            stagesArr.put(st);
        }

        JSONObject fileObj = new JSONObject();
        fileObj.put("path", opts.filePath != null ? opts.filePath : "");
        fileObj.put("name", opts.fileName != null ? opts.fileName : "");
        fileObj.put("size", size);
        fileObj.put("expectedSize", EXPECTED_FILE_SIZE);
        fileObj.put("sha256", fileSha256);

        JSONObject res = new JSONObject();
        res.put("ok", true);
        res.put("safe", !failed);
        res.put("strict", opts.strict);
        res.put("requireGate", opts.requireGate);
        res.put("allowNoGate", !opts.requireGate);
        res.put("verdict", failed ? "DO_NOT_FLASH" : "SAFE_TO_FLASH");
        res.put("elapsedMs", elapsedMs);
        res.put("file", fileObj);
        res.put("summary", summary);
        res.put("stages", stagesArr);
        res.put("failures", new JSONArray(rec.failures));
        res.put("warnings", new JSONArray(rec.warnings));
        return res;
    }

    /**
     * Streams a verified firmware image from source to destination while checking size and SHA-256.
     * Flushes (and syncs when backed by a FileOutputStream) before returning.
     */
    public static JSONObject copyStreamVerified(InputStream in, OutputStream out, long expectedSize,
                                                String expectedSha256,
                                                LumixProtocol.ProgressListener listener) throws Exception {
        if (in == null || out == null) {
            throw new IllegalArgumentException("输入或输出流无效");
        }
        if (expectedSha256 == null || !expectedSha256.matches("^[0-9a-fA-F]{64}$")) {
            throw new IllegalArgumentException("缺少有效的固件 SHA-256 校验值，请先完成安全检测。");
        }
        long t0 = System.currentTimeMillis();
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] buf = new byte[65536];
        long copied = 0;
        long total = expectedSize > 0 ? expectedSize : EXPECTED_FILE_SIZE;
        int totalKib = (int) Math.max(1L, total / 1024L);
        long lastReported = 0;
        int n;
        while ((n = in.read(buf)) >= 0) {
            if (n == 0) continue;
            if (copied + n > MAX_READ_SIZE) {
                throw new Exception("固件文件超出安全大小限制，已中止拷贝。");
            }
            out.write(buf, 0, n);
            md.update(buf, 0, n);
            copied += n;
            if (listener != null && (copied - lastReported >= 512L * 1024L || copied >= total)) {
                lastReported = copied;
                int doneKib = (int) Math.min(totalKib, copied / 1024L);
                listener.onProgress(doneKib, totalKib);
            }
        }
        out.flush();
        if (out instanceof FileOutputStream) {
            try {
                ((FileOutputStream) out).getFD().sync();
            } catch (Exception ignored) {}
        }
        String actualSha = LumixProtocol.toHex(md.digest());
        if (expectedSize > 0 && copied != expectedSize) {
            throw new Exception("拷贝字节数与已校验固件不一致，请重新校验后再拷贝。");
        }
        if (!actualSha.equalsIgnoreCase(expectedSha256)) {
            throw new Exception("源文件在拷贝期间发生变化（SHA-256 不一致），已取消保存。");
        }
        if (listener != null) {
            listener.onProgress(totalKib, totalKib);
        }
        JSONObject res = new JSONObject();
        res.put("ok", true);
        res.put("bytes", copied);
        res.put("sha256", actualSha);
        res.put("elapsedMs", System.currentTimeMillis() - t0);
        return res;
    }
}
