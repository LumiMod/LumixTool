/* Stage 2 pure-RAM SD Sound Pack Loader for Panasonic DC-S5 (MC801 FW 2.9).
 *
 * Designed to be compact (< 1.5 KiB) so after Stage 1 & Stage 2 pure-RAM
 * verification it can be packaged directly into a 2 KiB postboot2 loader in Stage 3.
 *
 * Behavior on first sound play (hooked at 0x8647994C):
 *   1. Checks one-shot RAM flag at 0x8F7F0000 (immediately returns on subsequent calls).
 *   2. Verifies body version == 0x0290 at 0x863B0000.
 *   3. Searches Slot 1 (drive 0) then Slot 2 (drive 1) for:
 *        "LUMIXTOOL\\SOUNDS.BIN"  (and fallback "\\LUMIXTOOL\\SOUNDS.BIN" / "LMXTSND.BIN")
 *      If absent -> zero writes, camera stays 100% stock.
 *   4. Reads the entire LMXTSND1 pack into 0x0F000000 (max 7 MiB: 0x0F000000..0x0F700000).
 *   5. Validates magic "LMXTSND1", format version 1, fw_version 0x0290, entry_count 1..28,
 *      total_bytes bounds, full IEEE CRC32 of [0x20..total_bytes), and per-entry bounds
 *      (including >= 2048 B zero tail).
 *   6. Cleans D-cache on loaded PCM range so Audio DMA sees fresh bytes.
 *   7. Retargets each listed slot in sound table 0x86E35100 (+0x04 VA, +0x14 pcm_bytes)
 *      after verifying slot_id matches live table entry +0x00.
 *   8. Replays displaced 0x8647994C prologue and branches to 0x86479954 so even the
 *      very first beep plays the newly loaded custom sound!
 *
 * Diagnostic status at 0x8F7F0000 (12 x u32):
 *   [0] magic       0x534E4401 (running) -> 0x534E4402 (done)
 *   [1] status      0=ok, 1=bad_fw, 2=not_found, 3=hdr_read_err, 4=bad_hdr,
 *                   5=body_read_err, 6=bad_crc, 7=bad_entry
 *   [2] drive_idx   0 or 1
 *   [3] path_idx    0..3
 *   [4] open_rc
 *   [5] read_rc
 *   [6] total_bytes
 *   [7] bytes_read
 *   [8] crc_expected
 *   [9] crc_actual
 *   [10] patched_count
 *   [11] last_slot_id
 */
#include <stdint.h>

typedef int32_t (*fs_get_drive_t)(uint32_t drive_idx, uint32_t *out_handle);
typedef int32_t (*fs_open_t)(uint32_t drive_handle, uint32_t *out_fd, const char *path,
                             uint32_t access, uint32_t disp, uint32_t extra);
typedef int32_t (*fs_read_t)(uint32_t fd, uint32_t buf_va, uint32_t size,
                             uint32_t *out_read, uint32_t a4, uint32_t a5);
typedef int32_t (*fs_close_t)(uint32_t fd, uint32_t flags);

#define FS_GET_DRIVE_FN ((fs_get_drive_t)0x065D3E77u)
#define FS_OPEN_FN      ((fs_open_t)0x065D36AFu)
#define FS_READ_FN      ((fs_read_t)0x065D376Du)
#define FS_CLOSE_FN     ((fs_close_t)0x065D3723u)

#define BODY_VER_ADDR   ((volatile uint16_t *)0x863B0000u)
#define SOUND_TBL_PHYS  0x86E35100u
#define SOUND_TBL_VA    0x06E35100u
#define PACK_VA         0x0F000000u
#define PACK_PHYS       0x8F000000u
#define PACK_MAX_BYTES  0x00700000u  /* 7 MiB ceiling, keeping 0x8F700000..0x8F800000 free */
#define LOG_PHYS        ((volatile uint32_t *)0x8F7F0000u)
#define IO_VAR_VA       0x0F7F0100u
#define IO_VAR_PHYS     ((volatile uint32_t *)0x8F7F0100u)

#define HDR_MAGIC_0     0x54584D4Cu  /* "LMXT" */
#define HDR_MAGIC_1     0x31444E53u  /* "SND1" */
#define HDR_SIZE        32u
#define ENTRY_SIZE      24u
#define MAX_SLOTS       28u
#define MAX_PCM_BYTES   (3u * 44100u * 2u)
#define MIN_TAIL_BYTES  2048u

static inline void dcache_clean_inv_range(uint32_t va, uint32_t len) {
    uint32_t p = va & ~63u;
    uint32_t end = va + len;
    while (p < end) {
        __asm__ volatile ("mcr p15, 0, %0, c7, c14, 1" :: "r"(p) : "memory");
        p += 64u;
    }
    __asm__ volatile ("dsb" ::: "memory");
}

static inline void dcache_clean_range(uint32_t va, uint32_t len) {
    uint32_t p = va & ~63u;
    uint32_t end = va + len;
    while (p < end) {
        __asm__ volatile ("mcr p15, 0, %0, c7, c10, 1" :: "r"(p) : "memory");
        p += 64u;
    }
    __asm__ volatile ("dsb" ::: "memory");
}

static uint32_t crc32_ieee(const uint8_t *data, uint32_t len) {
    uint32_t crc = 0xFFFFFFFFu;
    for (uint32_t i = 0; i < len; i++) {
        crc ^= data[i];
        for (uint32_t b = 0; b < 8; b++) {
            uint32_t mask = (uint32_t)-(int32_t)(crc & 1u);
            crc = (crc >> 1) ^ (0xEDB88320u & mask);
        }
    }
    return ~crc;
}

static const char *const k_pack_paths[4] = {
    "LUMIXTOOL\\SOUNDS.BIN",
    "\\LUMIXTOOL\\SOUNDS.BIN",
    "LMXTSND.BIN",
    "\\LMXTSND.BIN",
};

void sd_sound_loader_once(void) {
    volatile uint32_t *log = LOG_PHYS;
    if (log[0] == 0x534E4402u) return;

    log[0] = 0x534E4401u;
    for (uint32_t i = 1; i < 12; i++) log[i] = 0u;

    if (*BODY_VER_ADDR != 0x0290u) {
        log[1] = 1u;
        log[0] = 0x534E4402u;
        return;
    }

    uint32_t fd = 0u;
    int opened = 0;
    for (uint32_t d = 0; d < 2 && !opened; d++) {
        IO_VAR_PHYS[0] = 0u;
        dcache_clean_inv_range(IO_VAR_VA, 64u);
        int32_t drc = FS_GET_DRIVE_FN(d, (uint32_t *)IO_VAR_VA);
        dcache_clean_inv_range(IO_VAR_VA, 64u);
        uint32_t h = IO_VAR_PHYS[0];
        if (drc != 0 || h == 0u) continue;

        for (uint32_t p = 0; p < 4 && !opened; p++) {
            IO_VAR_PHYS[1] = 0u;
            dcache_clean_inv_range(IO_VAR_VA, 64u);
            const char *path_va = (const char *)((uint32_t)k_pack_paths[p] & ~0x80000000u);
            int32_t orc = FS_OPEN_FN(h, (uint32_t *)(IO_VAR_VA + 4u), path_va, 0u, 2u, 0u);
            dcache_clean_inv_range(IO_VAR_VA, 64u);
            log[4] = (uint32_t)orc;
            if (orc == 0) {
                fd = IO_VAR_PHYS[1];
                log[2] = d;
                log[3] = p;
                opened = 1;
            }
        }
    }

    if (!opened) {
        log[1] = 2u; /* not found: silent stock fallback */
        log[0] = 0x534E4402u;
        return;
    }

    /* Read 32-byte header first */
    IO_VAR_PHYS[2] = 0u;
    dcache_clean_inv_range(IO_VAR_VA, 64u);
    dcache_clean_inv_range(PACK_VA, 64u);
    int32_t rrc = FS_READ_FN(fd, PACK_VA, HDR_SIZE, (uint32_t *)(IO_VAR_VA + 8u), 0u, 0u);
    dcache_clean_inv_range(IO_VAR_VA, 64u);
    dcache_clean_inv_range(PACK_VA, 64u);
    log[5] = (uint32_t)rrc;
    uint32_t got = IO_VAR_PHYS[2];
    if (rrc != 0 || got != HDR_SIZE) {
        FS_CLOSE_FN(fd, 0u);
        log[1] = 3u;
        log[7] = got;
        log[0] = 0x534E4402u;
        return;
    }

    volatile uint32_t *hdr = (volatile uint32_t *)PACK_PHYS;
    uint32_t magic0      = hdr[0];
    uint32_t magic1      = hdr[1];
    uint32_t ver         = hdr[2];
    uint32_t fw_ver      = hdr[3];
    uint32_t entry_count = hdr[4];
    uint32_t total_bytes = hdr[5];
    uint32_t crc_exp     = hdr[6];

    log[6] = total_bytes;
    log[8] = crc_exp;

    uint32_t min_size = HDR_SIZE + entry_count * ENTRY_SIZE;
    if (magic0 != HDR_MAGIC_0 || magic1 != HDR_MAGIC_1 || ver != 1u || fw_ver != 0x0290u ||
        entry_count == 0u || entry_count > MAX_SLOTS ||
        total_bytes <= min_size || total_bytes > PACK_MAX_BYTES) {
        FS_CLOSE_FN(fd, 0u);
        log[1] = 4u;
        log[0] = 0x534E4402u;
        return;
    }

    /* Read remainder of pack directly into PACK_VA + HDR_SIZE */
    uint32_t rem = total_bytes - HDR_SIZE;
    uint32_t off = HDR_SIZE;
    while (rem > 0u) {
        uint32_t chunk = rem > 0x10000u ? 0x10000u : rem;
        IO_VAR_PHYS[2] = 0u;
        dcache_clean_inv_range(IO_VAR_VA, 64u);
        dcache_clean_inv_range(PACK_VA + off, chunk);
        rrc = FS_READ_FN(fd, PACK_VA + off, chunk, (uint32_t *)(IO_VAR_VA + 8u), 0u, 0u);
        dcache_clean_inv_range(IO_VAR_VA, 64u);
        uint32_t n = IO_VAR_PHYS[2];
        log[5] = (uint32_t)rrc;
        if (rrc != 0 || n == 0u) break;
        off += n;
        rem -= n;
    }
    FS_CLOSE_FN(fd, 0u);
    log[7] = off;

    if (rem != 0u) {
        log[1] = 5u;
        log[0] = 0x534E4402u;
        return;
    }

    /* Ensure cached VA and physical RAM are coherent before CRC & Audio DMA */
    dcache_clean_inv_range(PACK_VA, total_bytes);

    uint32_t crc_act = crc32_ieee((const uint8_t *)(PACK_VA + HDR_SIZE), total_bytes - HDR_SIZE);
    log[9] = crc_act;
    if (crc_act != crc_exp) {
        log[1] = 6u;
        log[0] = 0x534E4402u;
        return;
    }

    /* Pre-validate every entry before touching the sound table */
    const uint32_t *entries = (const uint32_t *)(PACK_VA + HDR_SIZE);
    for (uint32_t i = 0; i < entry_count; i++) {
        uint32_t slot_id   = entries[i * 6u + 0u];
        uint32_t data_off  = entries[i * 6u + 1u];
        uint32_t pcm_bytes = entries[i * 6u + 2u];
        uint32_t tail_bytes = entries[i * 6u + 3u];
        if (slot_id >= MAX_SLOTS || (data_off & 3u) != 0u || data_off < min_size ||
            pcm_bytes < 2u || pcm_bytes > MAX_PCM_BYTES || (pcm_bytes & 1u) != 0u ||
            tail_bytes < MIN_TAIL_BYTES || data_off + pcm_bytes + tail_bytes > total_bytes) {
            log[1] = 7u;
            log[11] = slot_id;
            log[0] = 0x534E4402u;
            return;
        }
        volatile uint32_t *slot = (volatile uint32_t *)(SOUND_TBL_PHYS + slot_id * 32u);
        if (slot[0] != slot_id) {
            log[1] = 7u;
            log[11] = slot_id;
            log[0] = 0x534E4402u;
            return;
        }
    }

    /* Flush PCM & trailing zero guards to DRAM for Audio DMA */
    dcache_clean_range(PACK_VA, total_bytes);

    /* Apply sound table retargets */
    uint32_t patched = 0u;
    for (uint32_t i = 0; i < entry_count; i++) {
        uint32_t slot_id   = entries[i * 6u + 0u];
        uint32_t data_off  = entries[i * 6u + 1u];
        uint32_t pcm_bytes = entries[i * 6u + 2u];
        volatile uint32_t *slot_va = (volatile uint32_t *)(SOUND_TBL_VA + slot_id * 32u);
        slot_va[1] = PACK_VA + data_off; /* +0x04: virtual PCM address */
        slot_va[5] = pcm_bytes;          /* +0x14: PCM byte length */
        dcache_clean_range(SOUND_TBL_VA + slot_id * 32u, 32u);
        patched++;
        log[11] = slot_id;
    }

    log[10] = patched;
    log[1] = 0u;
    log[0] = 0x534E4402u;
}

__attribute__((naked, section(".text.entry")))
void _start(void) {
    __asm__ volatile (
        "push {r0, r1, r2, r3, ip, lr}\n"
        "bl   sd_sound_loader_once\n"
        "pop  {r0, r1, r2, r3, ip, lr}\n"
        /* Replay displaced 8 bytes of 0x8647994C (f0b5 91b0 0d46 0446) */
        "push {r4, r5, r6, r7, lr}\n"
        "sub  sp, #0x44\n"
        "mov  r5, r1\n"
        "mov  r4, r0\n"
        "b.w  0x86479954\n"
    );
}
