/* Stage 1 pure-RAM probe for Panasonic DC-S5 (MC801 FW 2.9) main-core SD file APIs.
 *
 * ZERO Flash writes. Loaded to 0x86370000 and hooked at 0x8647994C via:
 *   python tools/load_program.py push payloads/fs_probe.bin
 *
 * Trigger: half-press shutter (plays focus beep -> enters _start once, then replays
 * the original 0x8647994C prologue so the beep still works normally).
 *
 * What it tests (read-only):
 *   1. FS_GetDriveHandle (0x065D3E76) on drive 0 (Slot 1) and drive 1 (Slot 2)
 *   2. FS_Open  (0x065D36AE) with 4 path candidates:
 *        [0] "LUMIX_TEST.BIN"
 *        [1] "\\LUMIX_TEST.BIN"
 *        [2] "LUMIXTOOL\\LUMIX_TEST.BIN"
 *        [3] "\\LUMIXTOOL\\LUMIX_TEST.BIN"
 *   3. FS_Read  (0x065D376C) into 0x0F304000 (16 bytes) + D-cache maintenance
 *   4. FS_Close (0x065D3722)
 *
 * Result block at physical 0x8F300020 (16 x u32 = 64 bytes):
 *   [0]  magic       0xF5010001 (entered) -> 0xF5010002 (done)
 *   [1]  drive0_rc   return code of FS_GetDriveHandle(0, &h0)
 *   [2]  drive0_h    h0
 *   [3]  drive1_rc   return code of FS_GetDriveHandle(1, &h1)
 *   [4]  drive1_h    h1
 *   [5]  win_drive   0 or 1 if FS_Open succeeded, else 0xFFFFFFFF
 *   [6]  win_path    0..3 if FS_Open succeeded, else 0xFFFFFFFF
 *   [7]  open_rc_0   last open rc on path[0] (or winning rc = 0)
 *   [8]  open_rc_1   last open rc on path[1]
 *   [9]  read_rc     return code of FS_Read (or 0xFFFFFFFF if not reached)
 *   [10] bytes_read  bytes read reported by FS_Read
 *   [11] close_rc    return code of FS_Close (or 0xFFFFFFFF if not reached)
 *   [12..15]         first 16 bytes read from LUMIX_TEST.BIN (expected "LUMIX_SD_OK_V29!")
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

#define LOG_PHYS        ((volatile uint32_t *)0x8F300020u)
#define BUF_VA          0x0F304000u
#define BUF_PHYS        ((volatile uint32_t *)0x8F304000u)
#define BUF_CACHED      ((volatile uint32_t *)0x0F304000u)
#define VAR_VA          0x0F303800u
#define VAR_PHYS        ((volatile uint32_t *)0x8F303800u)

static inline void dcache_clean_inv_line(uint32_t va) {
    __asm__ volatile ("mcr p15, 0, %0, c7, c14, 1" :: "r"(va & ~63u) : "memory");
    __asm__ volatile ("dsb" ::: "memory");
}

static const char *const k_paths[4] = {
    "LUMIX_TEST.BIN",
    "\\LUMIX_TEST.BIN",
    "LUMIXTOOL\\LUMIX_TEST.BIN",
    "\\LUMIXTOOL\\LUMIX_TEST.BIN",
};

void fs_probe_once(void) {
    volatile uint32_t *log = LOG_PHYS;
    /* One-shot guard: run only once per push (reset 0x8F300020 to 0 to re-run). */
    if (log[0] == 0xF5010002u) return;

    log[0] = 0xF5010001u;
    for (uint32_t i = 1; i < 16; i++) log[i] = 0xFFFFFFFFu;
    for (uint32_t i = 0; i < 4; i++) {
        BUF_PHYS[i] = 0u;
        BUF_CACHED[i] = 0u;
    }
    dcache_clean_inv_line(BUF_VA);

    uint32_t handles[2] = {0u, 0u};
    int32_t drc[2] = {-1, -1};

    for (uint32_t d = 0; d < 2; d++) {
        VAR_PHYS[0] = 0u;
        dcache_clean_inv_line(VAR_VA);
        drc[d] = FS_GET_DRIVE_FN(d, (uint32_t *)VAR_VA);
        dcache_clean_inv_line(VAR_VA);
        handles[d] = VAR_PHYS[0];
    }
    log[1] = (uint32_t)drc[0];
    log[2] = handles[0];
    log[3] = (uint32_t)drc[1];
    log[4] = handles[1];

    uint32_t fd = 0u;
    int opened = 0;
    for (uint32_t d = 0; d < 2 && !opened; d++) {
        if (drc[d] != 0 || handles[d] == 0u) continue;
        for (uint32_t p = 0; p < 4 && !opened; p++) {
            VAR_PHYS[1] = 0u;
            dcache_clean_inv_line(VAR_VA);
            /* Pass path in VA space (linked at 0x86370000 -> VA = addr - 0x80000000). */
            const char *path_va = (const char *)((uint32_t)k_paths[p] & ~0x80000000u);
            int32_t orc = FS_OPEN_FN(handles[d], (uint32_t *)(VAR_VA + 4u), path_va, 0u, 2u, 0u);
            dcache_clean_inv_line(VAR_VA);
            if (p == 0) log[7] = (uint32_t)orc;
            if (p == 1) log[8] = (uint32_t)orc;
            if (orc == 0) {
                fd = VAR_PHYS[1];
                log[5] = d;
                log[6] = p;
                opened = 1;
            }
        }
    }

    if (opened) {
        VAR_PHYS[2] = 0u;
        dcache_clean_inv_line(VAR_VA);
        int32_t rrc = FS_READ_FN(fd, BUF_VA, 16u, (uint32_t *)(VAR_VA + 8u), 0u, 0u);
        dcache_clean_inv_line(VAR_VA);
        dcache_clean_inv_line(BUF_VA);
        log[9] = (uint32_t)rrc;
        log[10] = VAR_PHYS[2];

        int32_t crc = FS_CLOSE_FN(fd, 0u);
        log[11] = (uint32_t)crc;

        for (uint32_t i = 0; i < 4; i++) {
            uint32_t v = BUF_PHYS[i];
            if (v == 0u) v = BUF_CACHED[i];
            log[12 + i] = v;
        }
    }

    log[0] = 0xF5010002u;
}

__attribute__((naked, section(".text.entry")))
void _start(void) {
    __asm__ volatile (
        "push {r0, r1, r2, r3, ip, lr}\n"
        "bl   fs_probe_once\n"
        "pop  {r0, r1, r2, r3, ip, lr}\n"
        /* Replay displaced 8 bytes of 0x8647994C (f0b5 91b0 0d46 0446) */
        "push {r4, r5, r6, r7, lr}\n"
        "sub  sp, #0x44\n"
        "mov  r5, r1\n"
        "mov  r4, r0\n"
        "b.w  0x86479954\n"
    );
}
